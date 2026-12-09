const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const { createTrainingRouter } = require('./training');

function createMockPool({
  batches = [],
  courses = [],
  applications = [],
  preferences = [],
  assignments = [],
  accessByUserId = {},
} = {}) {
  const state = {
    batches: batches.map((batch) => ({ ...batch })),
    courses: courses.map((course) => ({ ...course })),
    applications: applications.map((application) => ({ ...application })),
    preferences: preferences.map((preference) => ({ ...preference })),
    assignments: assignments.map((assignment) => ({ ...assignment })),
    accessByUserId: { ...accessByUserId },
    begun: 0,
    commits: 0,
    rollbacks: 0,
  };

  async function execute(statement, params = []) {
    const sql = statement.replace(/\s+/g, ' ').trim();
    if (
      sql.startsWith(
        'SELECT staff_role AS staffRole, viewing_revoked AS revoked FROM training_user_access',
      )
    ) {
      const record = state.accessByUserId[params[0]];
      return [record ? [{ ...record }] : []];
    }
    if (sql.includes('FROM training_batches WHERE slug = ?')) {
      const batch = state.batches.find((item) => item.slug === params[0]);
      return [
        batch
          ? [
              {
                id: batch.id,
                slug: batch.slug,
                title: batch.title,
                opensAt: batch.opensAt,
                closesAt: batch.closesAt,
                publishedAt: batch.publishedAt,
                revision: batch.revision,
              },
            ]
          : [],
      ];
    }
    if (
      sql.startsWith(
        'SELECT id, title, teacher, offered, capacity FROM training_courses WHERE batch_id = ?',
      )
    ) {
      return [
        state.courses.filter((item) => item.batchId === params[0]).map((item) => ({ ...item })),
      ];
    }
    if (sql.includes('FROM training_applications WHERE batch_id = ? ORDER BY id')) {
      const includeDetails = sql.includes('full_name AS fullName');
      const includeLexue = sql.includes('is_lexue AS isLexue');
      return [
        state.applications
          .filter((item) => item.batchId === params[0])
          .map((item) => {
            if (!includeDetails) return { id: item.id };
            const row = {
              id: item.id,
              fullName: item.fullName,
              studentId: item.studentId,
              email: item.email,
              introduction: item.introduction,
              signature: item.signature,
              submittedAt: item.submittedAt,
            };
            if (includeLexue) row.isLexue = item.isLexue;
            return row;
          }),
      ];
    }
    if (
      sql.startsWith(
        'SELECT application_id AS applicationId, course_id AS courseId, decision FROM training_preferences WHERE batch_id = ?',
      )
    ) {
      return [
        state.preferences
          .filter((item) => item.batchId === params[0])
          .map((item) => ({
            applicationId: item.applicationId,
            courseId: item.courseId,
            decision: item.decision ?? null,
          })),
      ];
    }
    if (
      sql.startsWith('SELECT publication_signature AS signature FROM training_batches WHERE id = ?')
    ) {
      const batch = state.batches.find((item) => item.id === params[0]);
      return [[{ signature: batch?.publicationSignature ?? null }]];
    }
    if (
      sql.startsWith(
        'DELETE a FROM training_assignments a JOIN training_applications p ON p.id = a.application_id WHERE p.batch_id = ?',
      )
    ) {
      const batchAppIds = new Set(
        state.applications.filter((item) => item.batchId === params[0]).map((item) => item.id),
      );
      const before = state.assignments.length;
      state.assignments = state.assignments.filter((item) => !batchAppIds.has(item.applicationId));
      return [{ affectedRows: before - state.assignments.length }];
    }
    if (
      sql.includes(
        'FROM training_assignments a JOIN training_applications p ON p.id = a.application_id',
      )
    ) {
      const batchAppIds = new Set(
        state.applications.filter((item) => item.batchId === params[0]).map((item) => item.id),
      );
      return [
        state.assignments
          .filter((item) => batchAppIds.has(item.applicationId))
          .map((item) => ({
            applicationId: item.applicationId,
            courseId: item.courseId,
          })),
      ];
    }
    if (
      sql.startsWith(
        'UPDATE training_batches SET opens_at = ?, closes_at = ?, published_at = NULL, published_by = NULL, publication_signature = NULL, revision = revision + 1 WHERE id = ?',
      )
    ) {
      const [opensAt, closesAt, id] = params;
      const batch = state.batches.find((item) => item.id === id);
      if (!batch) return [{ affectedRows: 0 }];
      batch.opensAt = opensAt;
      batch.closesAt = closesAt;
      batch.publishedAt = null;
      batch.publishedBy = null;
      batch.publicationSignature = null;
      batch.revision += 1;
      return [{ affectedRows: 1 }];
    }
    if (
      sql.startsWith(
        'UPDATE training_batches SET opens_at = ?, closes_at = ?, revision = revision + 1 WHERE id = ?',
      )
    ) {
      const [opensAt, closesAt, id] = params;
      const batch = state.batches.find((item) => item.id === id);
      if (!batch) return [{ affectedRows: 0 }];
      batch.opensAt = opensAt;
      batch.closesAt = closesAt;
      batch.revision += 1;
      return [{ affectedRows: 1 }];
    }
    if (
      sql.startsWith(
        'UPDATE training_batches SET closes_at = ?, revision = revision + 1 WHERE id = ?',
      )
    ) {
      const [closesAt, id] = params;
      const batch = state.batches.find((item) => item.id === id);
      if (!batch) return [{ affectedRows: 0 }];
      batch.closesAt = closesAt;
      batch.revision += 1;
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL in mockPool: ${sql}`);
  }

  return {
    state,
    execute,
    async getConnection() {
      return {
        execute,
        async beginTransaction() {
          state.begun += 1;
        },
        async commit() {
          state.commits += 1;
        },
        async rollback() {
          state.rollbacks += 1;
        },
        release() {},
      };
    },
  };
}

async function withServer(
  { batches, courses, applications, preferences, assignments, accessByUserId, user },
  runTest,
) {
  let activeUser = user;
  const pool = createMockPool({
    batches,
    courses,
    applications,
    preferences,
    assignments,
    accessByUserId,
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/training',
    createTrainingRouter({
      pool,
      requireAuth: async () => activeUser,
      notifications: { notifyInApp: async () => {} },
    }),
  );

  const server = http.createServer(app);
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/training`;

  async function request(pathname, { method = 'GET', body } = {}) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  }

  try {
    await runTest({
      pool,
      request,
      setUser(nextUser) {
        activeUser = nextUser;
      },
    });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }
}

test('PUT /batches/:slug/deadline requires minister or admin permission', async () => {
  const now = Date.now();
  const batch = {
    id: 1,
    slug: 'batch-open',
    title: '2026秋',
    opensAt: now - 3600_000,
    closesAt: now + 3600_000,
    publishedAt: null,
    revision: 2,
  };
  await withServer(
    {
      batches: [batch],
      accessByUserId: {
        1: null,
        2: { staffRole: 'member', revoked: 0 },
        3: { staffRole: 'minister', revoked: 0 },
      },
      user: { id: 1, is_admin: 0 },
    },
    async ({ pool, request, setUser }) => {
      const nextClose = now + 7200_000;
      const studentRes = await request('/batches/batch-open/deadline', {
        method: 'PUT',
        body: { closesAt: nextClose },
      });
      assert.equal(studentRes.status, 403);

      setUser({ id: 2, is_admin: 0 });
      const memberRes = await request('/batches/batch-open/deadline', {
        method: 'PUT',
        body: { closesAt: nextClose },
      });
      assert.equal(memberRes.status, 403);
      assert.equal(pool.state.batches[0].closesAt, batch.closesAt);

      setUser({ id: 3, is_admin: 0 });
      const ministerRes = await request('/batches/batch-open/deadline', {
        method: 'PUT',
        body: { closesAt: nextClose },
      });
      assert.equal(ministerRes.status, 200);
      assert.equal(ministerRes.data.closesAt, nextClose);
      assert.equal(ministerRes.data.phase, 'open');
      assert.equal(pool.state.batches[0].revision, 3);

      setUser({ id: 99, is_admin: 1 });
      const adminClose = now + 10800_000;
      const adminRes = await request('/batches/batch-open/deadline', {
        method: 'PUT',
        body: { closesAt: adminClose },
      });
      assert.equal(adminRes.status, 200);
      assert.equal(adminRes.data.closesAt, adminClose);
      assert.equal(pool.state.batches[0].revision, 4);
    },
  );
});

test('PUT /batches/:slug/deadline validates closesAt, batch existence, and phase rules', async () => {
  const now = Date.now();
  await withServer(
    {
      batches: [
        {
          id: 1,
          slug: 'upcoming-batch',
          title: '未开始批次',
          opensAt: now + 3600_000,
          closesAt: now + 7200_000,
          publishedAt: null,
          revision: 0,
        },
        {
          id: 2,
          slug: 'open-batch',
          title: '进行中批次',
          opensAt: now - 3600_000,
          closesAt: now + 7200_000,
          publishedAt: null,
          revision: 1,
        },
        {
          id: 3,
          slug: 'published-batch',
          title: '已发布批次',
          opensAt: now - 7200_000,
          closesAt: now - 3600_000,
          publishedAt: now - 1800_000,
          revision: 5,
        },
      ],
      accessByUserId: { 10: { staffRole: 'minister', revoked: 0 } },
      user: { id: 10, is_admin: 0 },
    },
    async ({ pool, request }) => {
      for (const badBody of [
        {},
        { closesAt: '2026-12-10' },
        { closesAt: 100 },
        { closesAt: null },
      ]) {
        const res = await request('/batches/open-batch/deadline', {
          method: 'PUT',
          body: badBody,
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.message, '请选择有效的报名截止时间');
      }

      const missingRes = await request('/batches/does-not-exist/deadline', {
        method: 'PUT',
        body: { closesAt: now + 3600_000 },
      });
      assert.equal(missingRes.status, 404);

      const rollbacksBefore = pool.state.rollbacks;
      const beforeOpenRes = await request('/batches/upcoming-batch/deadline', {
        method: 'PUT',
        body: { closesAt: now + 3600_000 },
      });
      assert.equal(beforeOpenRes.status, 400);
      assert.equal(beforeOpenRes.data.message, '截止时间必须晚于开始时间和当前时间');
      assert.equal(pool.state.rollbacks, rollbacksBefore + 1);

      const pastRes = await request('/batches/open-batch/deadline', {
        method: 'PUT',
        body: { closesAt: now - 1000 },
      });
      assert.equal(pastRes.status, 400);
      assert.equal(pastRes.data.message, '截止时间必须晚于开始时间和当前时间');
      assert.equal(pool.state.rollbacks, rollbacksBefore + 2);

      const publishedRes = await request('/batches/published-batch/deadline', {
        method: 'PUT',
        body: { closesAt: now + 3600_000 },
      });
      assert.equal(publishedRes.status, 409);
      assert.equal(publishedRes.data.message, '录取已发布，无法修改报名截止时间');
      assert.equal(pool.state.batches[2].revision, 5);
    },
  );
});

test('PUT /batches/:slug/deadline updates upcoming, open, closed batches and is idempotent', async () => {
  const now = Date.now();
  const upcomingClose = now + 7200_000;
  const openClose = now + 7200_000;
  await withServer(
    {
      batches: [
        {
          id: 1,
          slug: 'upcoming-batch',
          title: '即将开始',
          opensAt: now + 3600_000,
          closesAt: upcomingClose,
          publishedAt: null,
          revision: 0,
        },
        {
          id: 2,
          slug: 'open-batch',
          title: '报名中',
          opensAt: now - 3600_000,
          closesAt: openClose,
          publishedAt: null,
          revision: 1,
        },
        {
          id: 3,
          slug: 'closed-batch',
          title: '已截止未发布',
          opensAt: now - 7200_000,
          closesAt: now - 1800_000,
          publishedAt: null,
          revision: 4,
        },
      ],
      accessByUserId: { 10: { staffRole: 'minister', revoked: 0 } },
      user: { id: 10, is_admin: 0 },
    },
    async ({ pool, request }) => {
      const nextUpcomingClose = now + 10800_000;
      const upcomingRes = await request('/batches/upcoming-batch/deadline', {
        method: 'PUT',
        body: { closesAt: nextUpcomingClose },
      });
      assert.equal(upcomingRes.status, 200);
      assert.equal(upcomingRes.data.phase, 'upcoming');
      assert.equal(pool.state.batches[0].closesAt, nextUpcomingClose);
      assert.equal(pool.state.batches[0].revision, 1);

      const shorterOpenClose = now + 1800_000;
      const shortenRes = await request('/batches/open-batch/deadline', {
        method: 'PUT',
        body: { closesAt: shorterOpenClose },
      });
      assert.equal(shortenRes.status, 200);
      assert.equal(shortenRes.data.phase, 'open');
      assert.equal(pool.state.batches[1].closesAt, shorterOpenClose);
      assert.equal(pool.state.batches[1].revision, 2);

      const idempotentRes = await request('/batches/open-batch/deadline', {
        method: 'PUT',
        body: { closesAt: shorterOpenClose },
      });
      assert.equal(idempotentRes.status, 200);
      assert.equal(pool.state.batches[1].revision, 2);

      const reopenClose = now + 5400_000;
      const reopenRes = await request('/batches/closed-batch/deadline', {
        method: 'PUT',
        body: { closesAt: reopenClose },
      });
      assert.equal(reopenRes.status, 200);
      assert.equal(reopenRes.data.closesAt, reopenClose);
      assert.equal(reopenRes.data.phase, 'open');
      assert.equal(pool.state.batches[2].closesAt, reopenClose);
      assert.equal(pool.state.batches[2].revision, 5);
    },
  );
});

test('public/training.js exposes deadline, applicant review, and status editing UI', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'training.js'), 'utf8');
  assert.match(source, /data-edit-deadline="/);
  assert.match(source, /function openDeadlineDialog\(batch\)/);
  assert.match(source, /`\$\{batchEndpoint\(batch\.slug\)\}\/deadline`, 'PUT'/);
  assert.match(source, /查看已提交人员/);
  assert.match(source, /修改发布状态/);
  assert.match(source, /data-edit-status="/);
  assert.match(source, /id="training-edit-status"/);
  assert.match(source, /function openStatusDialog\(batch, onUpdated = renderManagement\)/);
  assert.match(source, /`\$\{batchEndpoint\(batch\.slug\)\}\/status`, 'PUT'/);
  assert.match(source, /await renderManagement\(\);/);
});

test('GET /batches/:slug/review allows minister and admin to view applicants in all phases', async () => {
  const now = Date.now();
  await withServer(
    {
      batches: [
        {
          id: 1,
          slug: 'upcoming-batch',
          title: '尚未开始',
          opensAt: now + 3600_000,
          closesAt: now + 7200_000,
          publishedAt: null,
          revision: 0,
        },
        {
          id: 2,
          slug: 'open-batch',
          title: '正在报名',
          opensAt: now - 3600_000,
          closesAt: now + 3600_000,
          publishedAt: null,
          revision: 1,
        },
        {
          id: 3,
          slug: 'closed-batch',
          title: '已截止',
          opensAt: now - 7200_000,
          closesAt: now - 1800_000,
          publishedAt: null,
          revision: 2,
        },
        {
          id: 4,
          slug: 'published-batch',
          title: '已发布',
          opensAt: now - 10800_000,
          closesAt: now - 7200_000,
          publishedAt: now - 3600_000,
          publicationSignature: {
            fullName: '管理员',
            strokes: [
              [
                [0, 0],
                [10, 10],
              ],
            ],
          },
          revision: 3,
        },
      ],
      courses: [
        { id: 11, batchId: 2, title: '电路分析', teacher: '张老师', offered: 1, capacity: 2 },
        { id: 12, batchId: 4, title: '模电', teacher: '李老师', offered: 1, capacity: 1 },
      ],
      applications: [
        {
          id: 21,
          batchId: 2,
          fullName: '张三',
          studentId: '2024010001',
          email: 'san@example.edu',
          introduction: '认真负责',
          signature: [
            [
              [1, 1],
              [8, 8],
            ],
          ],
          submittedAt: now - 600_000,
          isLexue: 1,
        },
        {
          id: 22,
          batchId: 4,
          fullName: '李四',
          studentId: '2024010002',
          email: 'si@example.edu',
          introduction: '有经验',
          signature: [
            [
              [2, 2],
              [9, 9],
            ],
          ],
          submittedAt: now - 8000_000,
          isLexue: 0,
        },
      ],
      preferences: [
        { batchId: 2, applicationId: 21, courseId: 11, decision: null },
        { batchId: 4, applicationId: 22, courseId: 12, decision: 'accept' },
      ],
      assignments: [{ applicationId: 22, courseId: 12 }],
      accessByUserId: {
        1: null,
        2: { staffRole: 'member', revoked: 0 },
        3: { staffRole: 'minister', revoked: 0 },
      },
      user: { id: 1, is_admin: 0 },
    },
    async ({ request, setUser }) => {
      assert.equal((await request('/batches/open-batch/review')).status, 403);
      setUser({ id: 2, is_admin: 0 });
      assert.equal((await request('/batches/open-batch/review')).status, 403);

      setUser({ id: 3, is_admin: 0 });
      const upcomingRes = await request('/batches/upcoming-batch/review');
      assert.equal(upcomingRes.status, 200);
      assert.equal(upcomingRes.data.phase, 'upcoming');
      assert.equal(upcomingRes.data.published, null);

      const openRes = await request('/batches/open-batch/review');
      assert.equal(openRes.status, 200);
      assert.equal(openRes.data.phase, 'open');
      assert.equal(openRes.data.applications.length, 1);
      assert.equal(openRes.data.applications[0].fullName, '张三');
      assert.equal(openRes.data.applications[0].submittedAt, now - 600_000);
      assert.equal(openRes.data.applications[0].isLexue, undefined);

      // Scheduling mutation remains locked until registration closes.
      const scheduleWhileOpenRes = await request('/batches/open-batch/schedule', {
        method: 'POST',
        body: { revision: 1, choices: {} },
      });
      assert.equal(scheduleWhileOpenRes.status, 409);

      const closedRes = await request('/batches/closed-batch/review');
      assert.equal(closedRes.status, 200);
      assert.equal(closedRes.data.phase, 'closed');

      setUser({ id: 99, is_admin: 1 });
      const publishedRes = await request('/batches/published-batch/review');
      assert.equal(publishedRes.status, 200);
      assert.equal(publishedRes.data.phase, 'published');
      assert.equal(publishedRes.data.applications[0].isLexue, 0);
      assert.equal(publishedRes.data.published.assignments.length, 1);
    },
  );
});

test('PUT /batches/:slug/status validates transitions, clears published assignments safely, and is idempotent', async () => {
  const now = Date.now();
  await withServer(
    {
      batches: [
        {
          id: 1,
          slug: 'upcoming-batch',
          title: '即将开始',
          opensAt: now + 3600_000,
          closesAt: now + 7200_000,
          publishedAt: null,
          revision: 0,
        },
        {
          id: 2,
          slug: 'open-batch',
          title: '正在报名',
          opensAt: now - 3600_000,
          closesAt: now + 3600_000,
          publishedAt: null,
          revision: 1,
        },
        {
          id: 3,
          slug: 'published-batch',
          title: '已发布A',
          opensAt: now - 10800_000,
          closesAt: now - 7200_000,
          publishedAt: now - 3600_000,
          publishedBy: 99,
          publicationSignature: {
            fullName: '管理员',
            strokes: [
              [
                [0, 0],
                [5, 5],
              ],
            ],
          },
          revision: 4,
        },
        {
          id: 4,
          slug: 'published-reopen',
          title: '已发布B',
          opensAt: now - 10800_000,
          closesAt: now - 7200_000,
          publishedAt: now - 3600_000,
          publishedBy: 99,
          publicationSignature: {
            fullName: '管理员',
            strokes: [
              [
                [0, 0],
                [5, 5],
              ],
            ],
          },
          revision: 7,
        },
      ],
      applications: [
        { id: 101, batchId: 3 },
        { id: 102, batchId: 4 },
      ],
      assignments: [
        { applicationId: 101, courseId: 1 },
        { applicationId: 102, courseId: 2 },
      ],
      accessByUserId: {
        1: null,
        2: { staffRole: 'member', revoked: 0 },
        3: { staffRole: 'minister', revoked: 0 },
      },
      user: { id: 1, is_admin: 0 },
    },
    async ({ pool, request, setUser }) => {
      assert.equal(
        (await request('/batches/open-batch/status', { method: 'PUT', body: { status: 'closed' } }))
          .status,
        403,
      );
      setUser({ id: 2, is_admin: 0 });
      assert.equal(
        (await request('/batches/open-batch/status', { method: 'PUT', body: { status: 'closed' } }))
          .status,
        403,
      );

      setUser({ id: 3, is_admin: 0 });
      const badStatus = await request('/batches/open-batch/status', {
        method: 'PUT',
        body: { status: 'published' },
      });
      assert.equal(badStatus.status, 400);

      // upcoming -> open
      const openUpcoming = await request('/batches/upcoming-batch/status', {
        method: 'PUT',
        body: { status: 'open' },
      });
      assert.equal(openUpcoming.status, 200);
      assert.equal(openUpcoming.data.phase, 'open');
      assert.ok(pool.state.batches[0].opensAt <= Date.now());
      assert.equal(pool.state.batches[0].revision, 1);

      // open -> closed, then idempotent closed -> closed
      const closeOpen = await request('/batches/open-batch/status', {
        method: 'PUT',
        body: { status: 'closed' },
      });
      assert.equal(closeOpen.status, 200);
      assert.equal(closeOpen.data.phase, 'closed');
      assert.equal(pool.state.batches[1].revision, 2);

      const idempotentClose = await request('/batches/open-batch/status', {
        method: 'PUT',
        body: { status: 'closed' },
      });
      assert.equal(idempotentClose.status, 200);
      assert.equal(idempotentClose.data.phase, 'closed');
      assert.equal(pool.state.batches[1].revision, 2);

      // closed -> open rejects past deadline, then succeeds with future deadline
      const badReopen = await request('/batches/open-batch/status', {
        method: 'PUT',
        body: { status: 'open', closesAt: now - 5000 },
      });
      assert.equal(badReopen.status, 400);

      const nextClose = now + 10800_000;
      const reopenClosed = await request('/batches/open-batch/status', {
        method: 'PUT',
        body: { status: 'open', closesAt: nextClose },
      });
      assert.equal(reopenClosed.status, 200);
      assert.equal(reopenClosed.data.phase, 'open');
      assert.equal(reopenClosed.data.closesAt, nextClose);
      assert.equal(pool.state.batches[1].revision, 3);

      // published -> closed deletes only this batch's assignments and clears publication metadata
      setUser({ id: 99, is_admin: 1 });
      const withdrawToClosed = await request('/batches/published-batch/status', {
        method: 'PUT',
        body: { status: 'closed' },
      });
      assert.equal(withdrawToClosed.status, 200);
      assert.equal(withdrawToClosed.data.phase, 'closed');
      assert.equal(pool.state.batches[2].publishedAt, null);
      assert.equal(pool.state.batches[2].publishedBy, null);
      assert.equal(pool.state.batches[2].publicationSignature, null);
      assert.equal(pool.state.batches[2].revision, 5);
      assert.deepEqual(pool.state.assignments, [{ applicationId: 102, courseId: 2 }]);

      // published -> open with new future deadline
      const reopenPublished = await request('/batches/published-reopen/status', {
        method: 'PUT',
        body: { status: 'open', closesAt: nextClose },
      });
      assert.equal(reopenPublished.status, 200);
      assert.equal(reopenPublished.data.phase, 'open');
      assert.equal(pool.state.batches[3].publishedAt, null);
      assert.equal(pool.state.batches[3].closesAt, nextClose);
      assert.equal(pool.state.batches[3].revision, 8);
      assert.deepEqual(pool.state.assignments, []);
    },
  );
});
