const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { once } = require('node:events');
const {
  validateBatch,
  prepareFirstLogin,
  PENDING,
  createTeacherObserverRouter,
} = require('./teacher-observers');
const { readOverview } = require('./teacher-overview');
const password = crypto.randomBytes(24).toString('base64url');
const digest = crypto.createHash('sha256').update(password).digest('hex');
const user = { id: 2, role: 'teacher', is_admin: 0, password_hash: PENDING };
test('batch strips forged permissions and rejects duplicates and oversized batches', () => {
  const item = { username: 'ee_teacher_abcd12_01', digest };
  assert.deepEqual(validateBatch({ accounts: [{ ...item, role: 'admin', isAdmin: true }] }), [
    item,
  ]);
  for (const accounts of [
    [],
    [item, item],
    [item, { ...item, username: 'ee_teacher_abcd12_02' }],
    Array(16).fill(item),
    [{ ...item, digest: 'x' }],
  ]) {
    assert.throws(() => validateBatch({ accounts }), { status: 400 });
  }
});
test('initial password expires, is role bound, and cannot be replayed', async () => {
  let used = false;
  const db = {
    execute: async (sql, args) => {
      assert.ok(sql.includes('expires_at>UTC_TIMESTAMP()'));
      assert.ok(!args.includes(password));
      if (sql.startsWith('SELECT')) return [!used && args[1] === digest ? [{ user_id: 2 }] : []];
      const affectedRows = used ? 0 : 2;
      used = true;
      return [{ affectedRows }];
    },
  };
  await assert.rejects(prepareFirstLogin(db, { ...user, role: 'student' }, password), {
    status: 401,
  });
  await assert.rejects(prepareFirstLogin(db, user, password), { code: 'teacher_setup' });
  await assert.rejects(prepareFirstLogin(db, user, password, password), { status: 400 });
  const activate = await prepareFirstLogin(db, user, password, 'replacement password');
  await activate();
  await assert.rejects(activate(), { status: 401 });
  await assert.rejects(prepareFirstLogin(db, user, password), { status: 401 });
});
test('aggregate view emits only allowlisted fields and masks small cohorts', async () => {
  const row = {
    id: 17,
    user_id: 8,
    email: 'private',
    answers: 'hidden',
    name: '信号',
    title: '讲座',
    active: 4,
    students: 74,
    learners: 3,
    participants: 1,
    points: 7,
    documents: 5,
    registrations: 6,
  };
  const db = {
    execute: async (sql) => (sql.startsWith('SELECT UTC') ? [[{ since: new Date() }]] : [[row]]),
  };
  assert.deepEqual(await readOverview(db, 7), {
    days: 7,
    students: 74,
    active: null,
    courses: [{ name: '信号', learners: null, points: 7, documents: 5 }],
    boards: [],
    events: [{ title: '讲座', registrations: null }],
  });
  await assert.rejects(readOverview(db, 365));
});
test('ordinary teacher and revoked teacher cannot see aggregates; observer cannot provision', async (t) => {
  let enabled = false;
  const pool = { execute: async () => [enabled ? [{ user_id: 2 }] : []] };
  const app = express();
  app.use(
    createTeacherObserverRouter({
      pool,
      requireAuth: async (req) => ({ ...user, role: req.headers['test-role'] || 'teacher' }),
      requireAdmin: async (req, res) => {
        res.sendStatus(403);
        return null;
      },
      overview: async () => ({ courses: [] }),
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const call = async (path, options) =>
    fetch('http://127.0.0.1:' + server.address().port + path, options);
  assert.equal((await call('/overview')).status, 403);
  enabled = true;
  assert.equal((await call('/overview', { headers: { 'test-role': 'student' } })).status, 403);
  assert.equal((await call('/overview?days=15')).status, 400);
  assert.equal((await call('/manage', { method: 'POST' })).status, 403);
  const response = await call('/overview');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  enabled = false;
  assert.equal((await call('/overview')).status, 403);
});
