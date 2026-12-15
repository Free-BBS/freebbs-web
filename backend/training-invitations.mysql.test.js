const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const mysql = require('mysql2/promise');
const { isolatedMysqlConfig, assertIsolatedMysql } = require('./test-helpers/isolated-mysql');
const { createTrainingRouter, ensureTrainingTables } = require('./training');
const {
  createNotificationService,
  ensureNotificationTables,
  renderNotificationEmail,
} = require('./notifications');

test(
  'lecturer invitations, admission and publication use the same course permissions',
  {
    skip: !process.env.FREEBBS_TEST_MYSQL_SOCKET,
  },
  async (t) => {
    const options = isolatedMysqlConfig();
    const admin = await mysql.createConnection(options);
    await assertIsolatedMysql(admin);
    const database = `freebbs_training_test_${crypto.randomBytes(8).toString('hex')}`;
    await admin.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    const pool = mysql.createPool({ ...options, database });
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP DATABASE \`${database}\``);
      await admin.end();
    });
    await pool.query(`CREATE TABLE users (id BIGINT PRIMARY KEY, username VARCHAR(64), full_name VARCHAR(64),
    student_id VARCHAR(10), email VARCHAR(128), is_admin BOOLEAN DEFAULT FALSE)`);
    await pool.query(`INSERT INTO users (id, username, full_name, student_id, email) VALUES
    (1, 'minister', '部长', '01', 'minister@example.org'), (2, 'guest', '同学', '02', 'guest@example.org'),
    (3, 'member', '部员', '03', 'member@example.org'), (4, 'other', '其他同学', '04', NULL)`);
    await ensureNotificationTables(pool);
    await ensureTrainingTables(pool);
    await ensureTrainingTables(pool);
    await pool.query(
      "INSERT INTO training_user_access (user_id, staff_role) VALUES (1,'minister'),(3,'member')",
    );
    const app = express();
    const sent = [];
    const notifications = createNotificationService({
      pool,
      sendEmail: async (item) => sent.push(item),
    });
    app.use(express.json());
    app.use(
      '/api/training',
      createTrainingRouter({
        pool,
        notifications,
        requireAuth: async (request) =>
          (
            await pool.execute('SELECT * FROM users WHERE id = ?', [request.get('x-test-user')])
          )[0][0],
      }),
    );
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const request = async (user, path, method = 'GET', body = undefined, status = 200) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/training${path}`, {
        method,
        headers: { 'x-test-user': String(user), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
      return data;
    };
    const { slug } = await request(
      1,
      '/batches',
      'POST',
      {
        title: '期末',
        opensAt: Date.now() - 60000,
        closesAt: Date.now() + 3600000,
        courses: ['甲', '乙', '丙', '丁', '戊'].map((title) => ({ title, capacity: 1 })),
      },
      201,
    );
    const base = `/batches/${slug}`;
    const review = () => request(1, `${base}/review`);
    const revision = async () => (await review()).batch.revision;
    const invite = async (course, userId, status = 201) =>
      request(
        1,
        `${base}/courses/${course}/invitations`,
        'POST',
        { revision: await revision(), userId },
        status,
      );
    const confirm = (user, id, status) =>
      request(user, `/invitations/${id}/confirm`, 'POST', {}, status);
    await request(3, '/lecturer-candidates?q=guest', 'GET', undefined, 403);
    const search = await request(1, '/lecturer-candidates?q=02');
    assert.deepEqual(search.users, [
      { id: 2, fullName: '同学', username: 'guest', unavailable: '' },
    ]);
    await request(3, `${base}/courses/1/invitations`, 'POST', { userId: 2, revision: 0 }, 403);
    await invite(1, 4, 409);
    await invite(1, 2);
    await invite(1, 2, 409);
    await invite(1, 3, 409);
    await notifications.processOutbox();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].email, 'guest@example.org');
    const email = renderNotificationEmail(sent[0], new URL('https://example.org'));
    assert.equal(email.url, 'https://example.org/training?invitation=1');
    assert.match(email.html, /确认授课/);
    await request(2, '/invitations/1');
    await request(2, '/courses/1', 'GET', undefined, 404);
    await confirm(3, 1, 404);
    await Promise.all([confirm(2, 1), confirm(2, 1)]);
    assert.equal((await request(2, '/courses/1?manage=1')).canEdit, true);
    assert.equal((await request(4, '/courses/1')).canEdit, false);
    assert.deepEqual((await request(2, '/?mine=1')).batches[0].assignedCourseIds, [1]);
    await invite(2, 3);
    const apply = (preferences, status) =>
      request(
        2,
        `${base}/applications`,
        'POST',
        {
          preferences,
          introduction: '自我介绍',
          isLexue: false,
          signature: [
            [
              [1, 1],
              [90, 90],
            ],
          ],
        },
        status,
      );
    await apply([1], 409);
    await apply([2, 3, 4], 201);
    await confirm(3, 2, 404);
    await invite(2, 3, 409);
    for (const course of [2, 3]) {
      await request(1, `${base}/courses/${course}/lecturers`, 'PUT', {
        revision: await revision(),
        applicationIds: [1],
      });
    }
    await request(1, `${base}/status`, 'PUT', { status: 'closed' });
    await request(1, `${base}/publish`, 'POST', { revision: await revision() });
    assert.deepEqual(
      (await request(2, base)).application.assignedCourses.map((c) => c.id),
      [2, 3, 4],
    );
    assert.deepEqual(
      (await request(2, '/?mine=1')).batches[0].courses.map((c) => c.id),
      [1, 2, 3, 4],
    );
    await invite(5, 2);
    await confirm(2, 3);
    await request(1, `${base}/invitations/3`, 'DELETE', { revision: await revision() });
    await confirm(2, 3, 404);
    await request(2, '/courses/5', 'GET', undefined, 404);
    await request(1, `${base}/status`, 'PUT', { status: 'closed' });
    await confirm(2, 1, 404);
    assert.deepEqual((await request(2, '/')).batches[0].courses, []);
  },
);
