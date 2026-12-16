const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const { createHash } = require('node:crypto');
const { PDFDocument, PDFName, decodePDFRawStream } = require('pdf-lib');
const { createTrainingRouter } = require('./training');
const { createHandoutProcessor } = require('./training-handouts');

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
    materials: [],
    feedback: [],
    notices: [],
    begun: 0,
    commits: 0,
    rollbacks: 0,
  };

  async function execute(statement, params = []) {
    const sql = statement.replace(/\s+/g, ' ').trim();
    if (sql.startsWith('SELECT i.id, i.course_id AS courseId')) return [[]];
    if (sql.startsWith('DELETE FROM training_lecturer_invitations')) return [{ affectedRows: 0 }];
    if (
      sql.startsWith(
        'SELECT staff_role AS staffRole, viewing_revoked AS revoked FROM training_user_access',
      )
    ) {
      const record = state.accessByUserId[params[0]];
      return [record ? [{ ...record }] : []];
    }
    if (sql.includes('FROM training_batches ORDER BY opens_at DESC, id DESC')) {
      return [state.batches.map((batch) => ({ ...batch }))];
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
      sql.startsWith('SELECT c.id, c.batch_id AS batchId, c.title, c.teacher, c.starts_at') &&
      sql.includes('WHERE c.id = ?')
    ) {
      return [
        state.courses.filter(
          (course) =>
            course.id === params[0] &&
            (params[1] || state.assignments.some((item) => item.courseId === course.id)),
        ),
      ];
    }
    if (sql.startsWith('SELECT 1 FROM training_assignments a JOIN training_applications')) {
      return [
        state.assignments.filter(
          (item) =>
            item.courseId === params[0] &&
            state.applications.some(
              (app) => app.id === item.applicationId && app.userId === params[1],
            ),
        ),
      ];
    }
    if (sql.includes('FROM training_materials WHERE course_id = ?')) {
      return [state.materials.filter((item) => item.courseId === params[0])];
    }
    if (sql.startsWith('SELECT 1 FROM training_feedback WHERE course_id = ? AND user_id = ?')) {
      return [
        state.feedback.filter((item) => item.courseId === params[0] && item.userId === params[1]),
      ];
    }
    if (sql.startsWith('INSERT INTO training_feedback ')) {
      state.feedback.push({ courseId: params[0], userId: params[1] });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT 1 FROM community_notifications')) {
      return [
        state.notices.filter(
          (notice) =>
            notice.ids.includes(params[0]) && notice.eventKey.startsWith('training-admission:'),
        ),
      ];
    }
    if (sql.includes('FROM training_courses c JOIN training_batches b ON b.id = c.batch_id')) {
      return [
        state.courses.filter(
          (course) => params[0] || state.assignments.some((item) => item.courseId === course.id),
        ),
      ];
    }
    if (sql.startsWith('SELECT a.course_id AS courseId, p.full_name AS fullName')) {
      return [
        state.assignments.map((item) => ({
          courseId: item.courseId,
          fullName: state.applications.find((app) => app.id === item.applicationId)?.fullName,
        })),
      ];
    }
    if (
      sql.startsWith(
        'SELECT id, title FROM training_courses WHERE batch_id = ? AND offered = 1 ORDER BY id',
      )
    ) {
      return [
        state.courses
          .filter((item) => item.batchId === params[0] && item.offered)
          .map(({ id, title }) => ({ id, title })),
      ];
    }
    if (
      sql.startsWith(
        'SELECT id, title_key AS titleKey, offered FROM training_courses WHERE batch_id = ?',
      )
    ) {
      return [
        state.courses
          .filter((item) => item.batchId === params[0])
          .map(({ id, titleKey, title, offered }) => ({
            id,
            titleKey: titleKey ?? title.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' '),
            offered,
          })),
      ];
    }
    if (
      sql.startsWith(
        'INSERT INTO training_courses (batch_id, title, title_key, feedback_questions) VALUES (?, ?, ?, ?)',
      )
    ) {
      const [batchId, title, titleKey] = params;
      const nextId = state.courses.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      state.courses.push({
        id: nextId,
        batchId,
        title,
        titleKey,
        teacher: '',
        offered: 0,
        capacity: 0,
      });
      return [{ insertId: nextId }];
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
    if (sql.startsWith('SELECT p.batch_id AS batchId, a.course_id AS assignedCourseId')) {
      return [
        state.applications
          .filter((item) => item.userId === params[0])
          .flatMap((item) => {
            const matches = state.assignments.filter((a) => a.applicationId === item.id);
            return (matches.length ? matches : [{}]).map((a) => ({
              batchId: item.batchId,
              applied: 1,
              assignedCourseId: a.courseId,
            }));
          }),
      ];
    }
    if (sql.startsWith('SELECT id FROM training_applications WHERE batch_id = ? AND user_id = ?')) {
      return [
        state.applications
          .filter((item) => item.batchId === params[0] && item.userId === params[1])
          .map((item) => ({ id: item.id })),
      ];
    }
    if (sql.includes('FROM training_applications a LEFT JOIN training_assignments ta')) {
      const app = state.applications.find(
        (item) => item.batchId === params[0] && item.userId === params[1],
      );
      if (!app) return [[]];
      const assignment = state.assignments.find((item) => item.applicationId === app.id);
      const assignedCourse = assignment
        ? (state.courses.find((course) => course.id === assignment.courseId)?.title ?? null)
        : null;
      return [
        [
          {
            id: app.id,
            submittedAt: app.submittedAt,
            introduction: app.introduction,
            isLexue: app.isLexue,
            signature: app.signature,
            assignedCourse,
            assignedCourseId: assignment?.courseId,
          },
        ],
      ];
    }
    if (sql.includes('FROM training_preferences p JOIN training_courses c ON c.id = p.course_id')) {
      return [
        state.preferences
          .filter((item) => item.applicationId === params[0])
          .sort((a, b) => (a.preferenceRank ?? 0) - (b.preferenceRank ?? 0))
          .map((item) => {
            const course = state.courses.find((c) => c.id === item.courseId);
            return {
              courseId: item.courseId,
              title: course?.title ?? '',
              offered: course?.offered ?? 0,
            };
          }),
      ];
    }
    if (sql.includes('FROM training_applications WHERE batch_id = ? ORDER BY id')) {
      const includeDetails = sql.includes('full_name AS fullName');
      const includeLexue = sql.includes('is_lexue AS isLexue');
      return [
        state.applications
          .filter((item) => item.batchId === params[0])
          .map((item) => {
            if (!includeDetails) return { id: item.id, userId: item.userId };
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
      if (sql.includes('b.published_at IS NOT NULL')) {
        return [[]];
      }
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
        'UPDATE training_applications SET full_name = ?, student_id = ?, email = ?, introduction = ?, is_lexue = ?, signature = ?, submitted_at = ? WHERE id = ?',
      )
    ) {
      const [fullName, studentId, email, introduction, isLexue, sig, submittedAt, id] = params;
      const app = state.applications.find((item) => item.id === id);
      if (!app) return [{ affectedRows: 0 }];
      app.fullName = fullName;
      app.studentId = studentId;
      app.email = email;
      app.introduction = introduction;
      app.isLexue = isLexue;
      app.signature = sig;
      app.submittedAt = submittedAt;
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT 1 FROM training_assignments WHERE application_id = ?')) {
      return [state.assignments.filter((item) => item.applicationId === params[0])];
    }
    if (sql.startsWith('INSERT INTO training_assignments (application_id, course_id)')) {
      const [applicationId, courseId] = params;
      assert.ok(
        !state.assignments.some(
          (a) => a.applicationId === applicationId && a.courseId === courseId,
        ),
      );
      state.assignments.push({ applicationId, courseId });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM training_assignments WHERE application_id = ?')) {
      state.assignments = state.assignments.filter(
        (item) => item.applicationId !== params[0] || item.courseId !== params[1],
      );
      return [{ affectedRows: 1 }];
    }
    if (
      sql.startsWith('UPDATE training_batches SET publication_signature = ?') ||
      sql.startsWith('UPDATE training_batches SET published_at = ?')
    ) {
      const batch = state.batches.find((b) => b.id === params.at(-1));
      batch.revision += 1;
      batch.publicationSignature = JSON.parse(params.at(-2));
      if (params.length === 4) [batch.publishedAt, batch.publishedBy] = params;
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM training_preferences WHERE application_id = ?')) {
      const before = state.preferences.length;
      state.preferences = state.preferences.filter((item) => item.applicationId !== params[0]);
      return [{ affectedRows: before - state.preferences.length }];
    }
    if (
      sql.startsWith(
        'INSERT INTO training_preferences (batch_id, application_id, course_id, preference_rank) VALUES (?, ?, ?, ?)',
      )
    ) {
      const [batchId, applicationId, courseId, preferenceRank] = params;
      state.preferences.push({
        batchId,
        applicationId,
        courseId,
        preferenceRank,
        decision: null,
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE training_batches SET revision = revision + 1 WHERE id = ?')) {
      const batch = state.batches.find((item) => item.id === params[0]);
      if (!batch) return [{ affectedRows: 0 }];
      batch.revision += 1;
      return [{ affectedRows: 1 }];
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
  const { notices } = pool.state;
  const app = express();
  app.use(express.json());
  app.use(
    '/api/training',
    createTrainingRouter({
      pool,
      requireAuth: async () => activeUser,
      notifications: {
        notifyInApp: async (db, ids, notice) => {
          notices.push({ ids, ...notice });
        },
      },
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
    const data = response.headers.get('content-type')?.startsWith('application/pdf')
      ? Buffer.from(await response.arrayBuffer())
      : await response.json().catch(() => null);
    return { status: response.status, data };
  }

  try {
    await runTest({
      notices,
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

test('signature JSON columns are normalized to arrays and submitted applications can be edited while open', async () => {
  const now = Date.now();
  const sampleStrokes = [
    [
      [10, 10],
      [120, 80],
    ],
  ];
  const updatedStrokes = [
    [
      [20, 20],
      [200, 140],
    ],
  ];
  await withServer(
    {
      batches: [
        {
          id: 1,
          slug: 'open-batch',
          title: '2026冬',
          opensAt: now - 3600_000,
          closesAt: now + 7200_000,
          publishedAt: null,
          revision: 2,
        },
        {
          id: 2,
          slug: 'closed-batch',
          title: '已截止批次',
          opensAt: now - 7200_000,
          closesAt: now - 3600_000,
          publishedAt: null,
          revision: 3,
        },
        {
          id: 3,
          slug: 'published-batch',
          title: '已发布批次',
          opensAt: now - 10800_000,
          closesAt: now - 7200_000,
          publishedAt: now - 1800_000,
          publicationSignature: JSON.stringify({
            fullName: '管理员',
            strokes: JSON.stringify(sampleStrokes),
          }),
          revision: 5,
        },
      ],
      courses: [
        { id: 11, batchId: 1, title: '电路原理', teacher: '张老师', offered: 1, capacity: 2 },
        { id: 12, batchId: 1, title: '信号与系统', teacher: '王老师', offered: 1, capacity: 2 },
      ],
      applications: [
        {
          id: 50,
          batchId: 1,
          userId: 7,
          fullName: '同学A',
          studentId: '2024010007',
          email: 'a@example.edu',
          introduction: '最初简介',
          signature: JSON.stringify(sampleStrokes),
          submittedAt: now - 1000_000,
          isLexue: 1,
        },
        {
          id: 51,
          batchId: 2,
          userId: 7,
          fullName: '同学A',
          studentId: '2024010007',
          email: 'a@example.edu',
          introduction: '已截止不能改',
          signature: JSON.stringify(sampleStrokes),
          submittedAt: now - 5000_000,
          isLexue: 0,
        },
        {
          id: 52,
          batchId: 3,
          userId: 8,
          fullName: '同学B',
          studentId: '2024010008',
          email: 'b@example.edu',
          introduction: '已发布签名字符串',
          signature: JSON.stringify(JSON.stringify(sampleStrokes)),
          submittedAt: now - 9000_000,
          isLexue: 1,
        },
      ],
      preferences: [
        { batchId: 1, applicationId: 50, courseId: 11, preferenceRank: 1, decision: null },
        { batchId: 2, applicationId: 51, courseId: 11, preferenceRank: 1, decision: null },
      ],
      accessByUserId: {
        7: null,
        9: { staffRole: 'minister', revoked: 0 },
      },
      user: {
        id: 7,
        full_name: '同学A',
        student_id: '2024010007',
        email: 'a@example.edu',
        is_admin: 0,
      },
    },
    async ({ pool, request, setUser }) => {
      // Directory indicates hasApplied for the user
      const dirRes = await request('/');
      assert.equal(dirRes.status, 200);
      assert.equal(dirRes.data.batches.find((b) => b.slug === 'open-batch').hasApplied, true);

      // Batch detail returns parsed signature array and editable fields
      const detailRes = await request('/batches/open-batch');
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.data.application.introduction, '最初简介');
      assert.equal(detailRes.data.application.isLexue, true);
      assert.deepEqual(detailRes.data.application.signature, sampleStrokes);
      assert.deepEqual(detailRes.data.application.preferences, [
        { courseId: 11, title: '电路原理', offered: true },
      ]);

      // Rejects editing closed batch or duplicate preferences
      const closedPut = await request('/batches/closed-batch/applications', {
        method: 'PUT',
        body: {
          introduction: '试图修改',
          isLexue: false,
          preferences: [11],
          signature: updatedStrokes,
        },
      });
      assert.equal(closedPut.status, 409);

      const dupPut = await request('/batches/open-batch/applications', {
        method: 'PUT',
        body: {
          introduction: '重复科目',
          isLexue: false,
          preferences: [11, 11],
          signature: updatedStrokes,
        },
      });
      assert.equal(dupPut.status, 400);

      // Missing application returns 404
      setUser({
        id: 88,
        full_name: '未报名',
        student_id: '2024010088',
        email: '88@example.edu',
        is_admin: 0,
      });
      const notFoundPut = await request('/batches/open-batch/applications', {
        method: 'PUT',
        body: {
          introduction: '从未提交',
          isLexue: false,
          preferences: [11],
          signature: updatedStrokes,
        },
      });
      assert.equal(notFoundPut.status, 404);

      // Submitted user updates preferences (including custom subject), intro, lexue, and signature
      setUser({
        id: 7,
        full_name: '同学A',
        student_id: '2024010007',
        email: 'a@example.edu',
        is_admin: 0,
      });
      const updateRes = await request('/batches/open-batch/applications', {
        method: 'PUT',
        body: {
          introduction: '更新后的自我介绍',
          isLexue: false,
          preferences: [12, '数电自选课'],
          signature: updatedStrokes,
        },
      });
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.data.message, '报名内容已更新');
      assert.equal(pool.state.batches[0].revision, 3);

      const afterDetail = await request('/batches/open-batch');
      assert.equal(afterDetail.data.application.introduction, '更新后的自我介绍');
      assert.equal(afterDetail.data.application.isLexue, false);
      assert.deepEqual(afterDetail.data.application.signature, updatedStrokes);
      assert.equal(afterDetail.data.application.preferences.length, 2);
      assert.equal(afterDetail.data.application.preferences[0].title, '信号与系统');
      assert.equal(afterDetail.data.application.preferences[1].title, '数电自选课');
      assert.equal(afterDetail.data.application.preferences[1].offered, false);

      // Minister review normalizes stringified & double-stringified JSON signatures to arrays
      setUser({ id: 9, is_admin: 0 });
      const reviewRes = await request('/batches/published-batch/review');
      assert.equal(reviewRes.status, 200);
      assert.ok(Array.isArray(reviewRes.data.applications[0].signature));
      assert.deepEqual(reviewRes.data.applications[0].signature, sampleStrokes);
      assert.ok(Array.isArray(reviewRes.data.published.signature.strokes));
      assert.deepEqual(reviewRes.data.published.signature.strokes, sampleStrokes);
    },
  );
});

test('public/training.js normalizes signature strokes and supports editing submitted applications', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'training.js'), 'utf8');
  assert.match(source, /function normalizeStrokes\(value\)/);
  assert.match(source, /修改填写内容/);
  assert.match(source, /hasApplied/);
  assert.match(source, /保存修改/);
  assert.match(source, /editing \? 'PUT' : 'POST'/);
});

test('signature-free early publication affects one course, supports withdrawal, and survives final scheduling', async () => {
  const now = Date.now();
  const signature = [
    [
      [0, 0],
      [100, 80],
    ],
  ];
  const minister = { id: 1, full_name: '部长' };
  const admin = { id: 2, is_admin: 1, full_name: '管理员' };
  await withServer(
    {
      user: { id: 3 },
      accessByUserId: { 1: { staffRole: 'minister' }, 3: { staffRole: 'member' } },
      batches: [
        {
          id: 1,
          title: '期末',
          slug: 'winter',
          opensAt: now - 10000,
          closesAt: now + 3600000,
          revision: 0,
          publishedAt: null,
        },
      ],
      courses: [11, 12].map((id) => ({
        id,
        batchId: 1,
        title: '课程' + id,
        offered: 1,
        capacity: 1,
      })),
      applications: [20, 21].map((id) => ({
        id,
        batchId: 1,
        userId: id + 10,
        fullName: '同学' + id,
        signature,
      })),
      preferences: [20, 21].flatMap((applicationId) =>
        [11, 12].map((courseId, index) => ({
          applicationId,
          courseId,
          batchId: 1,
          preferenceRank: index + 1,
        })),
      ),
    },
    async ({ pool, notices, request, setUser }) => {
      const base = '/batches/winter';
      const publish = (applicationIds, revision, id = 11) =>
        request(base + '/courses/' + id + '/lecturers', {
          method: 'PUT',
          body: { revision, applicationIds },
        });
      assert.equal((await publish([20], 0)).status, 403);
      setUser(minister);
      assert.equal((await publish([20, 21], 0)).status, 409);
      assert.equal((await publish([20, 20], 0)).status, 400);
      assert.equal((await publish([999], 0)).status, 400);
      assert.equal((await publish([20], 0, 99)).status, 404);
      assert.equal((await publish([20], 0)).status, 200);
      assert.equal((await publish([21], 0)).status, 409);
      assert.equal((await publish([20], 1)).status, 200);
      assert.deepEqual(
        notices.map((x) => x.ids),
        [[30]],
      );
      const review = (await request(base + '/review')).data;
      assert.equal(review.phase, 'open');
      assert.equal(review.published, null);
      assert.deepEqual(review.earlyAssignments, [{ applicationId: 20, courseId: 11 }]);
      assert.equal(review.batch.closesAt, now + 3600000);
      setUser({ id: 30 });
      const detail = (await request(base)).data;
      assert.equal(detail.application.assignedCourseId, 11);
      assert.deepEqual(
        detail.courses.map((c) => c.id),
        [12],
      );
      const change = (preferences) =>
        request(base + '/applications', {
          method: 'PUT',
          body: { introduction: '简介', preferences, isLexue: false, signature },
        });
      assert.equal((await change([12])).status, 409);
      setUser({ id: 31 });
      assert.equal((await change([11])).status, 409);
      assert.equal((await change(['课程11'])).status, 409);
      setUser(admin);
      assert.equal((await publish([21], 1)).status, 200);
      assert.deepEqual(
        notices.map((n) => n.ids),
        [[30], [30], [31]],
      );
      assert.equal((await publish([], 2)).status, 200);
      assert.equal((await request(base)).data.courses.length, 2);
      assert.equal((await publish([20], 3)).status, 200);
      assert.equal(
        (await request(base + '/status', { method: 'PUT', body: { status: 'closed' } })).status,
        200,
      );
      const revision = pool.state.batches[0].revision;
      assert.equal((await publish([21], revision, 12)).status, 409);
      const before = notices.length;
      const final = await request(base + '/publish', {
        method: 'POST',
        body: { revision, choices: { '12:1': [20] } },
      });
      assert.equal(final.status, 200);
      assert.deepEqual(final.data.assignments, [
        { applicationId: 20, courseId: 11 },
        { applicationId: 20, courseId: 12 },
      ]);
      assert.deepEqual(
        notices.slice(before).map((n) => n.ids),
        [[30]],
      );
      assert.equal(pool.state.batches[0].publicationSignature.early[11].userId, 2);
      assert.equal((await publish([], revision + 1)).status, 409);
      setUser({ id: 30 });
      const mine = (await request('/?mine=1')).data.batches[0];
      assert.deepEqual(mine.assignedCourseIds, [11, 12]);
      assert.deepEqual(
        mine.courses.map((c) => c.id),
        [11, 12],
      );
    },
  );
});

test('course homepage protects replays per student and course while keeping editor access', async () => {
  const course = { batchId: 1, endsAt: Date.now() - 1000, questions: ['评分'], feedbackVersion: 1 };
  const replayUrl = 'https://meeting.tencent.com/record/example';
  await withServer(
    {
      courses: [
        { ...course, id: 11 },
        { ...course, id: 12 },
      ],
      applications: [
        { id: 20, batchId: 1, userId: 3 },
        { id: 21, batchId: 1, userId: 4 },
      ],
      assignments: [
        { applicationId: 20, courseId: 11 },
        { applicationId: 21, courseId: 12 },
      ],
      accessByUserId: { 1: { staffRole: 'minister' }, 2: { staffRole: 'member' } },
      user: { id: 5 },
    },
    async ({ pool, request, setUser }) => {
      pool.state.materials.push(
        { id: 1, courseId: 11, title: '课件', kind: 'pdf' },
        { id: 2, courseId: 11, title: '复习课', kind: 'replay', replayUrl },
        { id: 3, courseId: 12, title: '第二节课', kind: 'replay', replayUrl },
      );
      const getCourse = async (id = 11) => {
        const { status, data } = await request(`/courses/${id}`);
        assert.equal(status, 200);
        return data;
      };
      const locked = await getCourse();
      assert.equal(locked.canEdit, false);
      assert.deepEqual(
        locked.materials.map((item) => item.kind),
        ['pdf', 'replay'],
      );
      assert.ok(!JSON.stringify(locked).includes(replayUrl));
      assert.equal((await request('/courses/11?manage=1')).status, 403);
      const submit = (scores) =>
        request('/courses/11/feedback', { method: 'POST', body: { feedbackVersion: 1, scores } });
      assert.equal((await submit([])).status, 400);
      assert.equal((await getCourse()).materials[1].replayUrl, undefined);
      assert.equal((await submit([5])).status, 201);
      assert.equal((await getCourse()).materials[1].replayUrl, replayUrl);
      assert.equal((await getCourse(12)).materials[0].replayUrl, undefined);
      setUser({ id: 4 });
      assert.equal((await getCourse()).materials[1].replayUrl, undefined);
      for (const id of [1, 2, 3]) {
        setUser({ id });
        const editor = await getCourse();
        assert.equal(editor.canEdit, true);
        assert.equal(editor.canEditFeedback, id === 1);
        assert.equal(editor.feedbackSubmitted, false);
        assert.equal(editor.materials[1].replayUrl, replayUrl);
      }
    },
  );
});

test('my tutoring is unlocked by assignments across batches and does not retain withdrawn courses', async () => {
  const user = { id: 3 };
  await withServer(
    {
      user,
      batches: [1, 2, 3].map((id) => ({ id, slug: String(id), publishedAt: id === 1 ? null : 1 })),
      courses: [
        { id: 11, batchId: 1 },
        { id: 12, batchId: 1 },
        { id: 21, batchId: 2 },
        { id: 31, batchId: 3 },
      ],
      applications: [
        { id: 101, batchId: 1, userId: 3, fullName: '小林' },
        { id: 102, batchId: 2, userId: 3, fullName: '小林' },
        { id: 103, batchId: 1, userId: 4, fullName: '小林' },
        { id: 104, batchId: 3, userId: 5, fullName: '小林' },
        { id: 105, batchId: 2, userId: 6, fullName: '小林' },
      ],
      assignments: [
        { applicationId: 101, courseId: 11 },
        { applicationId: 102, courseId: 21 },
        { applicationId: 103, courseId: 12 },
        { applicationId: 104, courseId: 31 },
      ],
    },
    async ({ request, setUser, pool, notices }) => {
      const mine = () => request('/?mine=1');
      assert.equal((await request('/')).data.access.lecturer, true);
      assert.deepEqual(
        (await mine()).data.batches.map((batch) => batch.courses.map((course) => course.id)),
        [[11], [21]],
      );
      setUser({ id: 6 });
      notices.push({ ids: [6], eventKey: 'training-application:105' });
      assert.equal((await request('/')).data.access.lecturer, false);
      assert.equal((await mine()).status, 403);
      setUser(user);
      const { state } = pool;
      state.assignments = state.assignments.filter((item) => item.applicationId > 102);
      notices.push({ ids: [3], eventKey: 'training-admission:1:1' });
      assert.equal((await request('/')).data.access.lecturer, true);
      assert.deepEqual((await mine()).data.batches, []);
      state.accessByUserId[3] = { revoked: true };
      assert.equal((await mine()).status, 403);
    },
  );
});

test('feedback opens on publication, regardless of the course schedule', async () => {
  const now = Date.now();
  const sessions = [
    [null, null],
    [now + 3600000, now + 7200000],
    [now - 3600000, now + 3600000],
    [now - 7200000, now - 3600000],
  ];
  const courses = sessions.map(([startsAt, endsAt], index) => ({
    id: index + 1,
    batchId: 1,
    startsAt,
    endsAt,
    questions: ['评分'],
    feedbackVersion: 1,
  }));
  await withServer(
    {
      user: { id: 9 },
      courses: [...courses, { ...courses[0], id: 5 }],
      applications: courses.map(({ id }) => ({ id, userId: id, batchId: 1 })),
      assignments: courses.map(({ id }) => ({ applicationId: id, courseId: id })),
      accessByUserId: { 10: { staffRole: 'member' } },
    },
    async ({ request, setUser }) => {
      const submit = (id) =>
        request(`/courses/${id}/feedback`, {
          method: 'POST',
          body: { feedbackVersion: 1, scores: [5] },
        });
      for (const { id } of courses) {
        const path = `/courses/${id}`;
        assert.equal((await request(path)).data.feedbackOpen, true);
        assert.equal((await submit(id)).status, 201);
        assert.equal((await request(path)).data.feedbackSubmitted, true);
      }
      assert.equal((await submit(5)).status, 404);
      setUser({ id: 10 });
      assert.equal((await request('/courses/5?manage=1')).data.feedbackOpen, false);
      assert.equal((await submit(5)).status, 404);
    },
  );
});

test('handouts accept 500 pages and reject 501 for both upload and watermarked download', async () => {
  const processHandout = createHandoutProcessor();
  const pdf = await PDFDocument.create();
  for (let page = 0; page < 500; page += 1) pdf.addPage([90, 120]);
  const bytes = await pdf.save();
  const reader = { fullName: '测试', studentId: '0000000000' };
  assert.equal(await processHandout(bytes), null);
  const download = await PDFDocument.load(await processHandout(bytes, reader));
  assert.equal(download.getPageCount(), 500);
  pdf.addPage([90, 120]);
  const tooLong = await pdf.save();
  for (const identity of [undefined, reader]) {
    await assert.rejects(processHandout(tooLong, identity), {
      status: 422,
      message: /最多 500 页/,
    });
  }
});

test('watermark processing can be cancelled during progress and retried', async () => {
  const processHandout = createHandoutProcessor();
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 5; i += 1) pdf.addPage([90, 120]);
  const bytes = await pdf.save();
  const reader = { fullName: '测试', studentId: '0000000000' };
  const controller = new AbortController();
  await assert.rejects(
    processHandout(bytes, reader, 'pdf', {
      signal: controller.signal,
      onProgress: ({ completed }) => {
        if (completed === 1) controller.abort();
      },
    }),
    { name: 'AbortError' },
  );
  const events = [];
  const result = await processHandout(bytes, reader, 'pdf', {
    onProgress: (progress) => events.push(progress),
  });
  assert.deepEqual(
    events,
    [0, 1, 2, 3, 4, 5].map((completed) => ({ completed, total: 5 })),
  );
  assert.equal((await PDFDocument.load(result)).getPageCount(), 5);
});

test('handout progress is private to one user and cleared after delivery', async () => {
  const user = { id: 5, full_name: '同学', student_id: '0000000000' };
  await withServer(
    {
      user,
      courses: [{ id: 11, batchId: 1 }],
      assignments: [{ applicationId: 21, courseId: 11 }],
    },
    async ({ request, setUser, pool }) => {
      const pdf = await PDFDocument.create();
      pdf.addPage([90, 120]);
      const bytes = await pdf.save();
      const execute = pool.execute.bind(pool);
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      pool.execute = async (sql, args) => {
        if (sql.startsWith('SELECT title, pdf, file_key')) return [[{ title: '讲义', pdf: bytes }]];
        if (sql.startsWith('SELECT 1 FROM training_materials WHERE id')) {
          ready.resolve();
          await release.promise;
          return [[{ id: 1 }]];
        }
        return execute(sql, args);
      };
      const downloadId = 'a'.repeat(32);
      const endpoint = `/downloads/${downloadId}/progress`;
      const start = () =>
        request('/courses/11/materials/1/download', {
          method: 'POST',
          body: { acknowledged: true, downloadId },
        });
      const download = start();
      try {
        await Promise.race([
          ready.promise,
          download.then(() => assert.fail('download ended prematurely')),
        ]);
        assert.deepEqual((await request(endpoint)).data.progress, { completed: 1, total: 1 });
        assert.equal((await start()).status, 409);
        setUser({ id: 6 });
        assert.equal((await request(endpoint)).data.progress, null);
        setUser(user);
      } finally {
        release.resolve();
      }
      assert.equal((await download).status, 200);
      assert.equal((await request(endpoint)).data.progress, null);
    },
  );
});

test('download preserves text with inline curves, and only managers can verify an intact receipt', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText('Handout');
  const original = await pdf.save();
  const student = { id: 5, full_name: '测试同学', student_id: '2026000000' };
  await withServer(
    {
      user: student,
      courses: [{ id: 11, batchId: 1 }],
      assignments: [{ applicationId: 21, courseId: 11 }],
      accessByUserId: {
        6: { staffRole: 'minister' },
        7: { staffRole: 'minister', revoked: 1 },
        8: { staffRole: 'member' },
      },
    },
    async ({ request, setUser, pool }) => {
      const execute = pool.execute.bind(pool);
      pool.execute = async (sql, args) => {
        if (sql.startsWith('SELECT title, pdf, file_key'))
          return [[{ title: '讲义', pdf: original }]];
        if (sql.startsWith('SELECT 1 FROM training_materials WHERE id')) return [[{ id: 1 }]];
        return execute(sql, args);
      };
      const { status, data } = await request('/courses/11/materials/1/download', {
        method: 'POST',
        body: { acknowledged: true },
      });
      assert.equal(status, 200);
      const result = await PDFDocument.load(data);
      const node = result.getPage(0).node;
      const commands = Buffer.from(decodePDFRawStream(node.Contents()).decode()).toString();
      assert.match(commands, /<48616E646F7574> Tj/);
      assert.equal(commands.match(/ gs /g).length, 3);
      assert.match(commands, / c\n/);
      assert.doesNotMatch(commands, /2026000000/);
      const metadata = Buffer.from(
        result.catalog.lookup(PDFName.of('Metadata')).getContents(),
      ).toString();
      assert.doesNotMatch(metadata, /2026000000|测试同学/);
      const [, receipt] = metadata.match(/<fb:ReceiptV1>([a-f0-9]{4096})<\/fb:ReceiptV1>/);
      const offset = data.indexOf(receipt);
      data.fill(48, offset, offset + receipt.length);
      const hash = () => createHash('sha256').update(data).digest('hex');
      const proof = { receipt, digest: hash() };
      const verify = (body = proof) => request('/downloads/verify', { method: 'POST', body });
      for (const id of [5, 7, 8]) {
        setUser({ id });
        assert.equal((await verify()).status, 403);
      }
      for (const user of [{ id: 6 }, { id: 9, is_admin: 1 }]) {
        setUser(user);
        const verified = await verify();
        assert.equal(verified.status, 200);
        const { issuedAt, ...record } = verified.data.record;
        assert.ok(Number.isSafeInteger(issuedAt));
        assert.deepEqual(record, {
          userId: 5,
          fullName: '测试同学',
          studentId: '2026000000',
          courseId: 11,
          materialId: 1,
          title: '讲义',
        });
      }
      data[5] = 0;
      assert.equal((await verify({ receipt, digest: hash() })).status, 422);
      const changed = (receipt.startsWith('0') ? '1' : '0') + receipt.slice(1);
      assert.equal((await verify({ ...proof, receipt: changed })).status, 422);
      assert.equal((await verify({})).status, 422);
    },
  );
});

test('page and illustration traces survive independently, but cannot prove file integrity', async () => {
  const { makeTrace, verifyReceipt, addReceiptSlot, sealReceipt } = require('./training-receipts');
  const { markIllustrations } = require('./training-hidden-marks');
  const { runInNewContext } = require('node:vm');
  const sharp = require('sharp');
  const ui = fs.readFileSync(path.join(__dirname, '../public/training.js'), 'utf8');
  const read = runInNewContext(
    `${ui.slice(ui.indexOf('  const toHex ='), ui.indexOf('  function openHandoutVerification'))} handoutProof`,
    {
      window: { DecompressionStream },
      DecompressionStream,
      Blob,
      TextDecoder,
      TextEncoder,
      crypto: globalThis.crypto,
    },
  );
  const record = {
    userId: 15,
    fullName: '同学',
    studentId: '1234567890',
    title: '讲义',
    issuedAt: Date.now(),
  };
  const trace = makeTrace(record);
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]).drawText('Example');
  const bytes = await createHandoutProcessor()(await pdf.save(), { ...record, trace });
  sealReceipt(bytes, record);
  const proof = await read(new Blob([bytes]));
  assert.deepEqual(verifyReceipt(proof), { intact: true, record });
  assert.equal(proof.trace, trace.subarray(6).toString('hex'));
  const edited = await PDFDocument.load(bytes);
  edited.context.delete(edited.catalog.get(PDFName.of('Metadata')));
  edited.catalog.delete(PDFName.of('Metadata'));
  const stripped = await read(new Blob([await edited.save()]));
  assert.equal(stripped.receipt, undefined);
  assert.deepEqual(verifyReceipt(stripped), { intact: false, record });
  assert.equal(verifyReceipt({ trace: '00'.repeat(60) }), null);
  for (const format of ['png', 'jpeg']) {
    const figure = await PDFDocument.create();
    const image = sharp({
      create: { width: 128, height: 128, channels: 3, background: '#778899' },
    });
    const embed =
      format === 'png'
        ? await figure.embedPng(await image.png().toBuffer())
        : await figure.embedJpg(await image.jpeg().toBuffer());
    figure.addPage().drawImage(embed);
    await figure.flush();
    await markIllustrations(figure, trace);
    const rgb = decodePDFRawStream(figure.context.lookup(embed.ref)).decode();
    if (format === 'png') {
      for (let i = 0; i < rgb.length; i += 3) {
        assert.equal(rgb[i], 119);
        assert.equal(rgb[i + 1], 136);
        assert.ok([152, 153].includes(rgb[i + 2]));
      }
    }
    const imageOnly = await read(new Blob([await figure.save()]));
    assert.deepEqual(verifyReceipt(imageOnly), { intact: false, record });
  }
  // A page requiring rasterization also carries the non-printing mark.
  const fallback = await PDFDocument.create();
  fallback.addPage([90, 120]);
  fallback.catalog.set(PDFName.of('OCProperties'), fallback.context.obj({ OCGs: [], D: {} }));
  const flattened = await createHandoutProcessor()(await fallback.save(), { ...record, trace });
  const flattenedProof = await read(new Blob([flattened]));
  assert.deepEqual(verifyReceipt(flattenedProof), { intact: false, record });
  addReceiptSlot(pdf);
  const other = Buffer.from(await pdf.save());
  sealReceipt(other, record);
  const otherProof = await read(new Blob([other]));
  assert.equal(verifyReceipt({ ...otherProof, receipt: proof.receipt }), null);
});

test('browser compression keeps visible ink, respects rotation and stops at upload limits', async (t) => {
  const { registerHooks } = require('node:module');
  const { pathToFileURL } = require('node:url');
  const { createCanvas } = require('@napi-rs/canvas');
  const { degrees } = require('pdf-lib');
  const sharp = require('sharp');
  const { MAX_PDF_BYTES } = require('./training-handouts');

  // Mirror the static server's /vendor/ mapping and use a real canvas for PDF.js.
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith('/vendor/')) return next(specifier, context);
      const file = path.join(__dirname, '../node_modules', specifier.slice('/vendor/'.length));
      return next(pathToFileURL(file).href, context);
    },
  });
  globalThis.document = { baseURI: 'http://localhost/', createElement: () => createCanvas(1, 1) };
  t.after(() => {
    hooks.deregister();
    delete globalThis.document;
  });
  // eslint-disable-next-line import/extensions
  const { default: compress } = await import('../public/training-handout.mjs');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 300]);
  const { context } = pdf;
  const stroke = context.stream('0 0 1 RG 8 w 0 50 m 100 50 l S', {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 100, 100],
  });
  const ink = context.obj({
    Type: 'Annot',
    Subtype: 'Ink',
    Rect: [50, 100, 150, 200],
    InkList: [[50, 150, 150, 150]],
    AP: { N: context.register(stroke) },
  });
  page.node.addAnnot(context.register(ink));
  pdf.addPage([400, 200]).setRotation(degrees(90));
  const source = new Blob([await pdf.save()]);
  const progress = [];
  const options = {
    signal: new AbortController().signal,
    onProgress: (n, total) => progress.push([n, total]),
    maxBytes: MAX_PDF_BYTES,
  };
  const result = await compress(source, options);
  assert.ok(result.size <= MAX_PDF_BYTES);
  assert.deepEqual(progress, [
    [1, 2],
    [2, 2],
  ]);
  const output = await PDFDocument.load(await result.arrayBuffer());
  assert.deepEqual(
    output.getPages().map((p) => p.getSize()),
    [
      { width: 200, height: 300 },
      { width: 200, height: 400 },
    ],
  );
  const images = output.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const image = images.lookup(images.keys()[0]);
  const jpeg = sharp(image.getContents());
  const { width, height } = await jpeg.metadata();
  const [red, green, blue] = await jpeg
    .extract({
      left: Math.floor(width / 2),
      top: Math.floor(height / 2),
      width: 1,
      height: 1,
    })
    .raw()
    .toBuffer();
  assert.ok(
    blue > 200 && green < 50 && red < 50,
    'center of the page should contain the blue ink stroke',
  );
  await assert.rejects(compress(source, { ...options, maxBytes: 8192 }), /拆分/);
  await assert.rejects(compress(source, { ...options, signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  for (let i = 2; i < 501; i += 1) pdf.addPage([200, 300]);
  await assert.rejects(compress(new Blob([await pdf.save()]), options), /500 页/);
});

test('handouts use private objects with integrity checks and clean up failed registrations', async (t) => {
  const { createPrivateObjectStore } = require('./private-object-store');
  const { createHandoutFiles } = require('./training-handout-files');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'handouts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createPrivateObjectStore(root);
  const files = createHandoutFiles(store);
  const pdf = Buffer.from('%PDF-fixture');
  const record = await store.put(pdf);
  assert.deepEqual(await files.read(record), pdf);
  await assert.rejects(files.read({ ...record, fileKey: '../wrong' }), /key/);
  const directory = path.join(root, '.private-objects');
  fs.writeFileSync(path.join(directory, record.fileKey), Buffer.alloc(pdf.length));
  await assert.rejects(files.read(record), /checksum/);
  await files.remove(record.fileKey);
  const pool = {
    getConnection: async () => {
      throw new Error('connection failed');
    },
  };
  await assert.rejects(files.save(pool, 1, '讲义', pdf), /connection failed/);
  assert.deepEqual(fs.readdirSync(directory), []);
});
