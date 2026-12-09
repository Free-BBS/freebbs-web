const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const { createTrainingRouter } = require('./training');

function createMockPool({ batches = [], accessByUserId = {} } = {}) {
  const state = {
    batches: batches.map((batch) => ({ ...batch })),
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

async function withServer({ batches, accessByUserId, user }, runTest) {
  let activeUser = user;
  const pool = createMockPool({ batches, accessByUserId });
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

test('public/training.js exposes deadline editing UI for unpublished batches', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'training.js'), 'utf8');
  assert.match(source, /data-edit-deadline="/);
  assert.match(source, /function openDeadlineDialog\(batch\)/);
  assert.match(source, /`\$\{batchEndpoint\(batch\.slug\)\}\/deadline`, 'PUT'/);
  assert.match(source, /await renderManagement\(\);/);
});
