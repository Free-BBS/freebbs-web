const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const { makeSchedule } = require('./training-scheduling');
const { makeTrace, sealReceipt, verifyReceipt } = require('./training-receipts');
const { createHandoutProcessor, MAX_PDF_BYTES } = require('./training-handouts');
const { createUploads } = require('./max-file-uploads');
const { createPrivateObjectStore } = require('./private-object-store');
const { createHandoutFiles } = require('./training-handout-files');

const MAX_INLINE_BYTES = 12 * 1024 * 1024;
const MAX_COURSES = 40;
const MAX_PREFERENCES = 20;
const MAX_LECTURERS = 20;
const DEFAULT_QUESTIONS = ['讲解清晰程度', '课程内容的实用性', '课堂节奏'];
const BATCH_FIELDS = `id, slug, title, opens_at AS opensAt, closes_at AS closesAt,
  published_at AS publishedAt, revision`;
// Assignments are written only on publication, including individual course releases.
const COURSE_VISIBILITY = `((? AND (c.offered = 1 OR (c.capacity > 0 AND b.published_at IS NOT NULL)))
  OR EXISTS (SELECT 1 FROM training_assignments assigned WHERE assigned.course_id = c.id)
  OR EXISTS (SELECT 1 FROM training_lecturer_invitations i WHERE i.course_id = c.id AND i.confirmed_at IS NOT NULL))`;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function requirePermission(permitted) {
  if (!permitted) fail(403, '你没有执行此操作的权限');
}

function integer(value, min, max, message) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, message);
  return value;
}

function id(value) {
  return integer(Number(value), 1, Number.MAX_SAFE_INTEGER, '无效编号');
}

function input(value, max, label, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string') fail(400, `请填写${label}`);
  const cleaned = value.trim();
  if (
    (!optional && !cleaned) ||
    cleaned.length > max ||
    [...cleaned].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 && code !== 9 && code !== 10 && code !== 13;
    })
  ) {
    fail(400, `${label}最多 ${max} 字${optional ? '' : '且必填'}`);
  }
  return cleaned;
}

function timestamp(value, label) {
  return integer(value, Date.UTC(2000, 0), Date.UTC(2100, 0), `请选择有效的${label}`);
}

function subjectKey(title) {
  const key = title.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  if (key.length > 180) fail(400, '科目名称过长');
  return key;
}

function signature(value) {
  const valid =
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 100 &&
    value.every(
      (stroke) =>
        Array.isArray(stroke) &&
        stroke.length > 0 &&
        stroke.every(
          (point) =>
            Array.isArray(point) &&
            point.length === 2 &&
            point.every((number) => Number.isInteger(number) && number >= 0 && number <= 1000),
        ),
    ) &&
    value.reduce((count, stroke) => count + stroke.length, 0) <= 5000 &&
    value.some(([first, ...points]) =>
      points.some(([x, y]) => Math.hypot(x - first[0], y - first[1]) >= 15),
    );
  if (!valid) fail(400, '请完成手写签名');
  return JSON.stringify(value);
}

function parseJsonColumn(value, fallback = null) {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return fallback;
    }
  }
  return current ?? fallback;
}

function parseApplicationPayload(body) {
  const introduction = input(body?.introduction, 5000, '自我介绍');
  const signed = signature(body?.signature);
  const { isLexue, preferences } = body || {};
  if (typeof isLexue !== 'boolean') fail(400, '请选择是否为乐学讲师');
  if (!Array.isArray(preferences) || !preferences.length || preferences.length > MAX_PREFERENCES) {
    fail(400, `请按志愿顺位填写 1–${MAX_PREFERENCES} 个科目`);
  }
  return { introduction, signed, isLexue, preferences };
}

async function resolvePreferredCourses(db, batchId, preferences) {
  const courses = await rows(
    db,
    'SELECT id, title_key AS titleKey, offered FROM training_courses WHERE batch_id = ?',
    [batchId],
  );
  const released = await releasedCourses(db, batchId);
  const byId = new Map(
    courses.filter(({ offered }) => offered).map((course) => [course.id, course]),
  );
  const byTitle = new Map(courses.map((course) => [course.titleKey, course]));
  const chosen = new Set();
  for (const preference of preferences) {
    let course;
    if (typeof preference === 'number') {
      course = byId.get(id(preference));
      if (!course) fail(400, '所选报名科目不存在');
    } else {
      const title = input(preference, 100, '自选科目名称');
      const key = subjectKey(title);
      course = byTitle.get(key);
      if (!course) {
        const result = await rows(
          db,
          `INSERT INTO training_courses
        (batch_id, title, title_key, feedback_questions) VALUES (?, ?, ?, ?)`,
          [batchId, title, key, JSON.stringify(DEFAULT_QUESTIONS)],
        );
        course = { id: result.insertId };
        byTitle.set(key, course);
      }
    }
    if (released.has(course.id)) fail(409, '该课程已提前公布讲师，请改选其他科目');
    if (chosen.has(course.id)) fail(400, '报名科目不能重复');
    chosen.add(course.id);
  }
  return [...chosen];
}

async function insertApplicationPreferences(db, batchId, applicationId, courseIds) {
  // A real application supersedes unconfirmed invitations under the batch lock.
  await rows(
    db,
    `DELETE FROM training_lecturer_invitations WHERE confirmed_at IS NULL
    AND course_id IN (${courseIds.map(() => '?').join(',')})`,
    courseIds,
  );
  let rank = 1;
  for (const courseId of courseIds) {
    await rows(
      db,
      `INSERT INTO training_preferences
    (batch_id, application_id, course_id, preference_rank) VALUES (?, ?, ?, ?)`,
      [batchId, applicationId, courseId, rank],
    );
    rank += 1;
  }
}

function replayUrl(value) {
  try {
    const url = new URL(input(value, 2048, '腾讯会议回放链接'));
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.href.length <= 2048 &&
      /^(?:[a-z0-9-]+\.)*meeting\.(?:tencent|qq)\.com$/.test(url.hostname)
    )
      return url.href;
  } catch {
    // Use the same validation message for malformed and unsupported links.
  }
  return fail(400, '请输入腾讯会议的 HTTPS 回放链接');
}

async function rows(db, sql, args = []) {
  const [result] = await db.execute(sql, args);
  return result;
}

async function one(db, sql, args) {
  return (await rows(db, sql, args))[0];
}

async function transaction(pool, action) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const result = await action(db);
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

async function batchBySlug(db, slug, lock = false) {
  const batch = await one(
    db,
    `SELECT ${BATCH_FIELDS} FROM training_batches WHERE slug = ?${lock ? ' FOR UPDATE' : ''}`,
    [slug],
  );
  if (!batch) fail(404, '报名批次不存在');
  return batch;
}

function phase(batch, now = Date.now()) {
  if (batch.publishedAt !== null) return 'published';
  if (now < batch.opensAt) return 'upcoming';
  return now < batch.closesAt ? 'open' : 'closed';
}

async function readTrainingUserAccess(db, userId) {
  const access = await one(
    db,
    'SELECT staff_role AS staffRole, viewing_revoked AS revoked FROM training_user_access WHERE user_id = ?',
    [userId],
  );
  return { staffRole: access?.staffRole ?? null, revoked: Boolean(access?.revoked) };
}

async function setTrainingUserAccess(db, userId, settings, isAdmin) {
  if (isAdmin) fail(400, '主站管理员已拥有全部学培权限');
  const { staffRole, revoked } = settings || {};
  if (![null, 'member', 'minister'].includes(staffRole) || typeof revoked !== 'boolean') {
    fail(400, '请选择有效的学培身份和查看权限');
  }
  await rows(
    db,
    `INSERT INTO training_user_access (user_id, staff_role, viewing_revoked)
      VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE staff_role = ?, viewing_revoked = ?`,
    [userId, staffRole, revoked, staffRole, revoked],
  );
  return { staffRole, revoked };
}

function hashRosterToken(token) {
  return crypto.createHash('sha256').update(token).digest();
}

function createRosterToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function rosterName(value) {
  const name = input(value, 64, '姓名').normalize('NFC');
  if (name.length > 64 || /[\r\n\t]/.test(name)) fail(400, '请输入有效的姓名');
  return name;
}

async function findTrainingRosterInvitation(db, token, fullName, { lock = false } = {}) {
  if (token === undefined) return null;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    fail(409, '学培注册链接无效、姓名不匹配或已使用');
  }
  const entry = await one(
    db,
    `SELECT id, full_name AS fullName, staff_role AS staffRole FROM training_roster
     WHERE token_hash = ? AND claimed_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [hashRosterToken(token)],
  );
  if (
    !entry ||
    typeof fullName !== 'string' ||
    entry.fullName !== fullName.trim().normalize('NFC')
  ) {
    fail(409, '学培注册链接无效、姓名不匹配或已使用');
  }
  return entry;
}

// The registration transaction holds the invitation lock until the account and role are saved.
async function claimTrainingRoster(db, entry, userId) {
  await setTrainingUserAccess(db, userId, { staffRole: entry.staffRole, revoked: false }, false);
  await rows(
    db,
    'UPDATE training_roster SET claimed_by = ?, claimed_at = CURRENT_TIMESTAMP WHERE id = ?',
    [userId, entry.id],
  );
}

async function getAccess(db, user) {
  const access = await readTrainingUserAccess(db, user.id);
  const admin = Boolean(user.is_admin);
  return {
    admin,
    minister: admin || access?.staffRole === 'minister',
    staff: admin || Boolean(access?.staffRole),
    revoked: !admin && Boolean(access?.revoked),
  };
}

async function batchAssignments(db, batchId) {
  return rows(
    db,
    `SELECT a.application_id AS applicationId, a.course_id AS courseId
    FROM training_assignments a JOIN training_applications p ON p.id = a.application_id
    WHERE p.batch_id = ? ORDER BY a.application_id`,
    [batchId],
  );
}

async function batchInvitations(db, batchId) {
  return rows(
    db,
    `SELECT i.id, i.course_id AS courseId, i.user_id AS userId,
    i.confirmed_at AS confirmedAt, u.full_name AS fullName, u.username
    FROM training_lecturer_invitations i JOIN users u ON u.id = i.user_id
    WHERE i.batch_id = ? ORDER BY i.id`,
    [batchId],
  );
}

async function releasedCourses(db, batchId) {
  const assignments = await batchAssignments(db, batchId);
  const invitations = await batchInvitations(db, batchId);
  return new Set(
    [...assignments, ...invitations.filter((i) => i.confirmedAt)].map((i) => i.courseId),
  );
}

async function readPublication(db, batchId) {
  const record = await one(
    db,
    'SELECT publication_signature AS signature FROM training_batches WHERE id = ?',
    [batchId],
  );
  return parseJsonColumn(record?.signature, {});
}

async function assignmentsByCourse(db, batchId = null) {
  const records = await rows(
    db,
    `SELECT a.course_id AS courseId, p.full_name AS fullName
    FROM training_assignments a JOIN training_applications p ON p.id = a.application_id
    ${batchId === null ? '' : 'WHERE p.batch_id = ?'}
    UNION ALL
    SELECT i.course_id, u.full_name FROM training_lecturer_invitations i
    JOIN users u ON u.id = i.user_id WHERE i.confirmed_at IS NOT NULL
    ${batchId === null ? '' : 'AND i.batch_id = ?'}
    ORDER BY courseId, fullName`,
    batchId === null ? [] : [batchId, batchId],
  );
  const names = new Map();
  records.forEach(({ courseId, fullName }) => {
    if (!names.has(courseId)) names.set(courseId, []);
    names.get(courseId).push(fullName);
  });
  return names;
}

function courseCard(course, lecturers) {
  const { id: courseId, title, teacher, startsAt, endsAt, location } = course;
  return {
    id: courseId,
    title,
    teacher,
    startsAt,
    endsAt,
    location,
    lecturers: lecturers.get(courseId) || [],
  };
}

async function getCourse(
  db,
  courseId,
  context,
  { lock = false, includeDraft = context.access.staff } = {},
) {
  if (context.access.revoked) fail(403, '你的课程查看权限已暂停');
  const course = await one(
    db,
    `SELECT c.id, c.batch_id AS batchId, c.title, c.teacher,
    c.starts_at AS startsAt, c.ends_at AS endsAt, c.location, c.feedback_questions AS questions,
    c.feedback_version AS feedbackVersion, b.slug AS batchSlug, b.title AS batchTitle
    FROM training_courses c JOIN training_batches b ON b.id = c.batch_id
    WHERE c.id = ? AND ${COURSE_VISIBILITY}
    ${lock ? 'FOR UPDATE OF c' : ''}`,
    [courseId, includeDraft],
  );
  if (!course) fail(404, '课程不存在或尚未发布');
  const assigned = await one(
    db,
    `SELECT 1 FROM training_assignments a
    JOIN training_applications p ON p.id = a.application_id
    WHERE a.course_id = ? AND p.user_id = ?
    UNION ALL SELECT 1 FROM training_lecturer_invitations
    WHERE course_id = ? AND user_id = ? AND confirmed_at IS NOT NULL`,
    [courseId, context.user.id, courseId, context.user.id],
  );
  return {
    ...course,
    questions: parseJsonColumn(course.questions, DEFAULT_QUESTIONS),
    canEdit: context.access.staff || Boolean(assigned),
    canEditFeedback: context.access.minister,
  };
}

async function reviewData(db, batch, includeDetails = true) {
  const courses = await rows(
    db,
    `SELECT id, title, teacher, offered, capacity
    FROM training_courses WHERE batch_id = ? ORDER BY offered DESC, id`,
    [batch.id],
  );
  const applications = await rows(
    db,
    `SELECT id
    ${includeDetails ? ', full_name AS fullName, student_id AS studentId, email, introduction, signature, submitted_at AS submittedAt, user_id AS userId' : ', user_id AS userId'}
    ${includeDetails && batch.publishedAt !== null ? ', is_lexue AS isLexue' : ''}
    FROM training_applications WHERE batch_id = ? ORDER BY id`,
    [batch.id],
  );
  const preferences = await rows(
    db,
    `SELECT application_id AS applicationId, course_id AS courseId, decision
    FROM training_preferences WHERE batch_id = ? ORDER BY preference_rank`,
    [batch.id],
  );
  const byId = new Map(
    applications.map((application) => {
      const item = application;
      if (includeDetails) item.signature = parseJsonColumn(item.signature, []);
      item.preferences = [];
      return [item.id, item];
    }),
  );
  preferences.forEach(({ applicationId, courseId, decision }) => {
    byId.get(applicationId).preferences.push({ courseId, decision });
  });
  return { courses, applications };
}

function checkRevision(batch, value) {
  if (batch.revision !== value) fail(409, '排班数据已更新，请刷新页面后重新排班');
}

function ensureClosed(batch) {
  if (phase(batch) !== 'closed') fail(409, '仅可在报名截止后、录取发布前执行此操作');
}

function createTrainingRouter({
  pool,
  requireAuth,
  notifications,
  objectStore = createPrivateObjectStore(require('./config').uploadDir),
}) {
  const files = createHandoutFiles(objectStore);
  const receive = createUploads();
  const router = express.Router();
  const processHandout = createHandoutProcessor();
  // Only live page counts are retained. The PDF stays on the original download response.
  const downloadProgress = new Map();

  function route(action) {
    return async (request, response) => {
      response.set('Cache-Control', 'private, no-store');
      try {
        const user = await requireAuth(request, response);
        if (!user) return;
        const access = await getAccess(pool, user);
        await action(request, response, { user, access });
      } catch (error) {
        if (!error.status) console.error('Training request failed:', error.code || error.message);
        if (!response.headersSent) {
          response.status(error.status || 500).json({
            message: error.status ? error.message : '学培课程服务暂时不可用',
          });
        }
      }
    };
  }

  router.get(
    '/',
    route(async (request, response, { access, user }) => {
      const manage = request.query.manage === '1';
      const mine = request.query.mine === '1';
      if (manage) requirePermission(access.staff);
      const [batches, courses, lecturers, submittedBatches] = await Promise.all([
        rows(pool, `SELECT ${BATCH_FIELDS} FROM training_batches ORDER BY opens_at DESC, id DESC`),
        access.revoked
          ? []
          : rows(
              pool,
              `SELECT c.id, c.batch_id AS batchId, c.title, c.teacher,
        c.starts_at AS startsAt, c.ends_at AS endsAt, c.location
        FROM training_courses c JOIN training_batches b ON b.id = c.batch_id
        WHERE ${COURSE_VISIBILITY} ORDER BY c.id`,
              [manage],
            ),
        access.revoked ? new Map() : assignmentsByCourse(pool),
        rows(
          pool,
          `SELECT p.batch_id AS batchId, a.course_id AS assignedCourseId, 1 AS applied
          FROM training_applications p LEFT JOIN training_assignments a ON a.application_id = p.id
          WHERE p.user_id = ?
          UNION ALL SELECT batch_id, course_id, 0 FROM training_lecturer_invitations
          WHERE user_id = ? AND confirmed_at IS NOT NULL ORDER BY assignedCourseId`,
          [user.id, user.id],
        ),
      ]);
      const submitted = new Set(
        submittedBatches.filter((item) => item.applied).map((item) => item.batchId),
      );
      const assignedIds = new Set(
        submittedBatches.map((item) => item.assignedCourseId).filter(Boolean),
      );
      const assignedByBatch = new Map();
      for (const { batchId, assignedCourseId } of submittedBatches) {
        if (!assignedCourseId) continue;
        if (!assignedByBatch.has(batchId)) assignedByBatch.set(batchId, []);
        assignedByBatch.get(batchId).push(assignedCourseId);
      }
      let lecturer = !access.revoked && assignedIds.size > 0;
      // Admission notices outlive withdrawn assignments. They unlock the list only,
      // never editing rights or access to a course that was reassigned.
      if (!access.revoked && !lecturer && submitted.size > 0) {
        const admission = await one(
          pool,
          `SELECT 1 FROM community_notifications
           WHERE recipient_id = ? AND kind = 'training' AND event_key LIKE 'training-admission:%' LIMIT 1`,
          [user.id],
        );
        lecturer = Boolean(admission);
      }
      if (mine) requirePermission(lecturer);
      const cards = new Map();
      courses.forEach((course) => {
        if (mine && !assignedIds.has(course.id)) return;
        if (!manage && !lecturers.has(course.id)) return;
        if (!cards.has(course.batchId)) cards.set(course.batchId, []);
        cards.get(course.batchId).push(courseCard(course, lecturers));
      });
      response.json({
        access: { ...access, lecturer },
        batches: batches
          .filter((batch) => !mine || cards.has(batch.id))
          .map(({ id: batchId, slug, title, opensAt, closesAt, publishedAt }) => ({
            slug,
            title,
            opensAt,
            closesAt,
            phase: phase({ opensAt, closesAt, publishedAt }),
            hasApplied: submitted.has(batchId),
            assignedCourseId: assignedByBatch.get(batchId)?.[0] ?? null,
            assignedCourseIds: assignedByBatch.get(batchId) || [],
            courses: cards.get(batchId) || [],
          })),
      });
    }),
  );

  router.get(
    '/roster',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const entries = await rows(
        pool,
        `SELECT id, full_name AS fullName, staff_role AS staffRole, claimed_at AS claimedAt
        FROM training_roster ORDER BY claimed_at IS NOT NULL, id DESC`,
      );
      response.json({ entries });
    }),
  );

  router.post(
    '/roster',
    route(async (request, response, { user, access }) => {
      requirePermission(access.admin);
      const { fullNames, staffRole } = request.body || {};
      if (!Array.isArray(fullNames) || fullNames.length < 1 || fullNames.length > 100) {
        fail(400, '每次可添加 1 至 100 个姓名');
      }
      if (!['member', 'minister'].includes(staffRole)) fail(400, '请选择有效的学培身份');
      const names = [...new Set(fullNames.map(rosterName))];
      const links = await transaction(pool, async (db) => {
        const created = [];
        for (const fullName of names) {
          const token = createRosterToken();
          const result = await rows(
            db,
            'INSERT INTO training_roster (full_name, staff_role, token_hash, created_by) VALUES (?, ?, ?, ?)',
            [fullName, staffRole, hashRosterToken(token), user.id],
          );
          created.push({ id: result.insertId, token });
        }
        return created;
      });
      response.status(201).json({ links });
    }),
  );

  router.post(
    '/roster/:id/link',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const token = createRosterToken();
      const result = await rows(
        pool,
        'UPDATE training_roster SET token_hash = ? WHERE id = ? AND claimed_at IS NULL',
        [hashRosterToken(token), id(request.params.id)],
      );
      if (!result.affectedRows) fail(404, '待领取的名单记录不存在');
      response.json({ token });
    }),
  );

  router.delete(
    '/roster/:id',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const result = await rows(
        pool,
        'DELETE FROM training_roster WHERE id = ? AND claimed_at IS NULL',
        [id(request.params.id)],
      );
      if (!result.affectedRows) fail(404, '待领取的名单记录不存在');
      response.json({ ok: true });
    }),
  );

  router.get(
    '/people',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const query = input(request.query.q, 64, '姓名、用户名或学号', true);
      const users = await rows(
        pool,
        `SELECT u.id, u.full_name AS fullName, u.username,
      u.student_id AS studentId, u.is_admin AS admin, a.staff_role AS staffRole,
      COALESCE(a.viewing_revoked, 0) AS revoked
      FROM users u LEFT JOIN training_user_access a ON a.user_id = u.id
      WHERE (a.staff_role IS NOT NULL OR a.viewing_revoked = 1 OR ? <> '')
        AND (LOCATE(?, u.full_name) > 0 OR LOCATE(?, u.username) > 0 OR LOCATE(?, u.student_id) > 0)
      ORDER BY a.staff_role IS NULL, u.full_name, u.id LIMIT 100`,
        [query, query, query, query],
      );
      response.json({ users });
    }),
  );

  router.put(
    '/people/:id',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const userId = id(request.params.id);
      const user = await one(pool, 'SELECT is_admin FROM users WHERE id = ?', [userId]);
      if (!user) fail(404, '用户不存在');
      await setTrainingUserAccess(pool, userId, request.body, user.is_admin);
      response.json({ message: '权限已保存' });
    }),
  );

  router.post(
    '/batches',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const title = input(request.body.title, 100, '批次名称');
      const opensAt = timestamp(request.body.opensAt, '报名开始时间');
      const closesAt = timestamp(request.body.closesAt, '报名截止时间');
      if (closesAt <= opensAt || closesAt <= Date.now())
        fail(400, '截止时间必须晚于开始时间和当前时间');
      const { courses } = request.body;
      if (!Array.isArray(courses) || !courses.length || courses.length > MAX_COURSES) {
        fail(400, `请设置 1–${MAX_COURSES} 门课程`);
      }
      const offered = courses.map((course) => {
        const name = input(course?.title, 100, '科目名称');
        return {
          name,
          key: subjectKey(name),
          teacher: input(course.teacher, 100, '任课老师', true),
          capacity: integer(course.capacity, 1, MAX_LECTURERS, '每门课可设置 1–20 个讲师名额'),
        };
      });
      if (new Set(offered.map(({ key }) => key)).size !== offered.length)
        fail(400, '报名科目不能重复');
      const slug = crypto.randomUUID();
      await transaction(pool, async (db) => {
        const batch = await rows(
          db,
          `INSERT INTO training_batches (slug, title, opens_at, closes_at)
        VALUES (?, ?, ?, ?)`,
          [slug, title, opensAt, closesAt],
        );
        for (const course of offered) {
          await rows(
            db,
            `INSERT INTO training_courses
          (batch_id, title, title_key, teacher, offered, capacity, feedback_questions)
          VALUES (?, ?, ?, ?, 1, ?, ?)`,
            [
              batch.insertId,
              course.name,
              course.key,
              course.teacher,
              course.capacity,
              JSON.stringify(DEFAULT_QUESTIONS),
            ],
          );
        }
      });
      response.status(201).json({ slug });
    }),
  );

  router.get(
    '/batches/:slug',
    route(async (request, response, { user }) => {
      const batch = await batchBySlug(pool, request.params.slug);
      const currentPhase = phase(batch);
      const [courses, applicationRows, releasedCourseIds] = await Promise.all([
        currentPhase === 'open'
          ? rows(
              pool,
              'SELECT id, title FROM training_courses WHERE batch_id = ? AND offered = 1 ORDER BY id',
              [batch.id],
            )
          : [],
        rows(
          pool,
          `SELECT a.id, a.submitted_at AS submittedAt, a.introduction, a.is_lexue AS isLexue,
          a.signature, c.title AS assignedCourse, c.id AS assignedCourseId
        FROM training_applications a LEFT JOIN training_assignments ta ON ta.application_id = a.id
        LEFT JOIN training_courses c ON c.id = ta.course_id WHERE a.batch_id = ? AND a.user_id = ? ORDER BY c.id`,
          [batch.id, user.id],
        ),
        currentPhase === 'open' ? releasedCourses(pool, batch.id) : new Set(),
      ]);
      const [applicationRow] = applicationRows;
      let application = null;
      if (applicationRow) {
        const preferences = await rows(
          pool,
          `SELECT p.course_id AS courseId, c.title, c.offered
          FROM training_preferences p JOIN training_courses c ON c.id = p.course_id
          WHERE p.application_id = ? ORDER BY p.preference_rank`,
          [applicationRow.id],
        );
        application = {
          id: applicationRow.id,
          submittedAt: applicationRow.submittedAt,
          assignedCourses: applicationRows
            .filter((item) => item.assignedCourseId)
            .map((item) => ({ id: item.assignedCourseId, title: item.assignedCourse })),
          assignedCourse: applicationRow.assignedCourse ?? null,
          assignedCourseId: applicationRow.assignedCourseId ?? null,
          introduction: applicationRow.introduction,
          isLexue: Boolean(applicationRow.isLexue),
          signature: parseJsonColumn(applicationRow.signature, []),
          releasedPreferences: preferences
            .filter((item) => releasedCourseIds.has(item.courseId))
            .map((item) => item.title),
          preferences: preferences
            .filter((item) => !releasedCourseIds.has(item.courseId))
            .map(({ courseId, title, offered }) => ({
              courseId,
              title,
              offered: Boolean(offered),
            })),
        };
      }
      response.json({
        title: batch.title,
        opensAt: batch.opensAt,
        closesAt: batch.closesAt,
        phase: currentPhase,
        courses: courses.filter((item) => !releasedCourseIds.has(item.id)),
        application,
        fullName: user.full_name,
      });
    }),
  );

  router.post(
    '/batches/:slug/close',
    route(async (request, response, { access }) => {
      requirePermission(access.admin);
      const closesAt = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        const now = Date.now();
        const currentPhase = phase(batch, now);
        if (currentPhase === 'upcoming') fail(409, '报名尚未开始');
        if (currentPhase !== 'open') return batch.closesAt;
        await rows(
          db,
          'UPDATE training_batches SET closes_at = ?, revision = revision + 1 WHERE id = ?',
          [now, batch.id],
        );
        return now;
      });
      response.json({ message: '报名已截止', closesAt });
    }),
  );

  router.put(
    '/batches/:slug/deadline',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const closesAt = timestamp(request.body?.closesAt, '报名截止时间');
      const updated = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        const now = Date.now();
        if (batch.publishedAt !== null) fail(409, '录取已发布，无法修改报名截止时间');
        if (closesAt <= batch.opensAt || closesAt <= now) {
          fail(400, '截止时间必须晚于开始时间和当前时间');
        }
        if (closesAt !== batch.closesAt) {
          await rows(
            db,
            'UPDATE training_batches SET closes_at = ?, revision = revision + 1 WHERE id = ?',
            [closesAt, batch.id],
          );
        }
        return {
          closesAt,
          phase: phase({ ...batch, closesAt }, now),
        };
      });
      response.json({ message: '报名截止时间已更新', ...updated });
    }),
  );

  router.put(
    '/batches/:slug/status',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const targetStatus = request.body?.status;
      if (!['open', 'closed'].includes(targetStatus)) fail(400, '请选择有效的发布状态');
      const rawClosesAt = request.body?.closesAt;
      const requestedClosesAt =
        rawClosesAt !== undefined && rawClosesAt !== null && rawClosesAt !== ''
          ? timestamp(rawClosesAt, '报名截止时间')
          : null;
      const updated = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        const now = Date.now();
        const currentPhase = phase(batch, now);
        if (targetStatus === 'closed' && currentPhase === 'closed') {
          return {
            opensAt: batch.opensAt,
            closesAt: batch.closesAt,
            phase: 'closed',
          };
        }
        const nextOpensAt = Math.min(batch.opensAt, now);
        const closedAt = currentPhase === 'published' ? Math.min(batch.closesAt, now) : now;
        const nextClosesAt =
          targetStatus === 'open' ? (requestedClosesAt ?? batch.closesAt) : closedAt;
        if (targetStatus === 'open' && (nextClosesAt <= nextOpensAt || nextClosesAt <= now)) {
          fail(400, '重新开放报名时，截止时间必须晚于开始时间和当前时间');
        }
        if (currentPhase === 'published') {
          await rows(db, 'DELETE FROM training_lecturer_invitations WHERE batch_id = ?', [
            batch.id,
          ]);
          await rows(
            db,
            'DELETE a FROM training_assignments a JOIN training_applications p ON p.id = a.application_id WHERE p.batch_id = ?',
            [batch.id],
          );
          await rows(
            db,
            `UPDATE training_batches
             SET opens_at = ?, closes_at = ?, published_at = NULL, published_by = NULL,
                 publication_signature = NULL, revision = revision + 1
             WHERE id = ?`,
            [nextOpensAt, nextClosesAt, batch.id],
          );
        } else if (nextOpensAt !== batch.opensAt || nextClosesAt !== batch.closesAt) {
          await rows(
            db,
            'UPDATE training_batches SET opens_at = ?, closes_at = ?, revision = revision + 1 WHERE id = ?',
            [nextOpensAt, nextClosesAt, batch.id],
          );
        }
        return {
          opensAt: nextOpensAt,
          closesAt: nextClosesAt,
          phase: phase({ opensAt: nextOpensAt, closesAt: nextClosesAt, publishedAt: null }, now),
        };
      });
      response.json({ message: '发布状态已更新', ...updated });
    }),
  );

  router.post(
    '/batches/:slug/applications',
    route(async (request, response, { user }) => {
      const { introduction, signed, isLexue, preferences } = parseApplicationPayload(request.body);
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        if (phase(batch) !== 'open') fail(409, '当前批次未在报名时间内');
        const existing = await one(
          db,
          'SELECT id FROM training_applications WHERE batch_id = ? AND user_id = ?',
          [batch.id, user.id],
        );
        if (existing) fail(409, '你已填写本期讲师报名问卷');
        const courseIds = await resolvePreferredCourses(db, batch.id, preferences);
        const application = await rows(
          db,
          `INSERT INTO training_applications
        (batch_id, user_id, full_name, student_id, email, introduction, is_lexue, signature, submitted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            batch.id,
            user.id,
            user.full_name,
            user.student_id,
            user.email,
            introduction,
            isLexue,
            signed,
            Date.now(),
          ],
        );
        await insertApplicationPreferences(db, batch.id, application.insertId, courseIds);
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
        await notifications.notifyInApp(db, [user.id], {
          kind: 'training',
          title: '讲师报名问卷填写成功',
          body: `已收到「${batch.title}」讲师报名问卷。录取结果发布后可在学培课程页面查看。`,
          link: `/training?apply=${batch.slug}`,
          eventKey: `training-application:${application.insertId}`,
        });
      });
      response.status(201).json({ message: '报名问卷已提交' });
    }),
  );

  router.put(
    '/batches/:slug/applications',
    route(async (request, response, { user }) => {
      const { introduction, signed, isLexue, preferences } = parseApplicationPayload(request.body);
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        if (phase(batch) !== 'open') fail(409, '当前批次未在报名时间内');
        const existing = await one(
          db,
          'SELECT id FROM training_applications WHERE batch_id = ? AND user_id = ?',
          [batch.id, user.id],
        );
        if (!existing) fail(404, '尚未提交本期讲师报名问卷');
        if (
          await one(db, 'SELECT 1 FROM training_assignments WHERE application_id = ?', [
            existing.id,
          ])
        ) {
          fail(409, '你已被录取为讲师，如需调整请联系学培部');
        }
        const courseIds = await resolvePreferredCourses(db, batch.id, preferences);
        await rows(
          db,
          `UPDATE training_applications
          SET full_name = ?, student_id = ?, email = ?, introduction = ?,
              is_lexue = ?, signature = ?, submitted_at = ?
          WHERE id = ?`,
          [
            user.full_name,
            user.student_id,
            user.email,
            introduction,
            isLexue,
            signed,
            Date.now(),
            existing.id,
          ],
        );
        await rows(db, 'DELETE FROM training_preferences WHERE application_id = ?', [existing.id]);
        await insertApplicationPreferences(db, batch.id, existing.id, courseIds);
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
      });
      response.json({ message: '报名内容已更新' });
    }),
  );

  router.get(
    '/batches/:slug/review',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const data = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug);
        const currentPhase = phase(batch);
        const review = await reviewData(db, batch);
        const assignments = await batchAssignments(db, batch.id);
        let published = null;
        if (batch.publishedAt !== null) {
          const record = await readPublication(db, batch.id);
          published = {
            signature: {
              fullName: record?.fullName,
              strokes: parseJsonColumn(record?.strokes, []),
            },
            assignments,
          };
        }
        return {
          batch,
          phase: currentPhase,
          ...review,
          invitations: await batchInvitations(db, batch.id),
          published,
          earlyAssignments: published ? [] : assignments,
        };
      });
      response.json(data);
    }),
  );

  router.get(
    '/lecturer-candidates',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const query = input(request.query.q, 64, '姓名、用户名或学号');
      const offset = integer(Number(request.query.offset ?? 0), 0, 10000000, '无效页码');
      const users = await rows(
        pool,
        `SELECT u.id, u.full_name AS fullName, u.username,
        u.email, u.is_admin AS admin, a.viewing_revoked AS revoked
        FROM users u LEFT JOIN training_user_access a ON a.user_id = u.id
        WHERE LOCATE(?, u.full_name) OR LOCATE(?, u.username) OR LOCATE(?, u.student_id)
        ORDER BY (u.username = ? OR u.student_id = ? OR u.full_name = ?) DESC, u.id
        LIMIT 21 OFFSET ?`,
        [...Array(6).fill(query), String(offset)],
      );
      response.json({
        users: users.slice(0, 20).map(({ id: userId, fullName, username, ...account }) => ({
          id: userId,
          fullName,
          username,
          unavailable: invitationBlock(account),
        })),
        hasMore: users.length > 20,
      });
    }),
  );

  function invitationBlock(account) {
    if (account.revoked && !account.admin) return '课程查看权限已暂停';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email || '')) return '无可用邮箱';
    return '';
  }

  // All changes to applications, invitations and assignments lock the batch first.
  async function vacantCourse(db, batch, courseId) {
    const course = await one(
      db,
      `SELECT id, title, capacity FROM training_courses
      WHERE batch_id = ? AND id = ?`,
      [batch.id, courseId],
    );
    if (!course) fail(404, '课程不存在');
    if (phase(batch) === 'upcoming' || !course.capacity) fail(409, '课程尚未开放或未设置名额');
    if (
      await one(db, 'SELECT 1 FROM training_preferences WHERE course_id = ? LIMIT 1', [courseId])
    ) {
      fail(409, '已有用户报名，请从报名者中分配讲师');
    }
    return course;
  }

  router.post(
    '/batches/:slug/courses/:id/invitations',
    route(async (request, response, { access, user }) => {
      requirePermission(access.minister);
      const courseId = id(request.params.id);
      const userId = id(request.body?.userId);
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        checkRevision(batch, request.body.revision);
        const course = await vacantCourse(db, batch, courseId);
        const invited = (await batchInvitations(db, batch.id)).filter(
          (i) => i.courseId === courseId,
        );
        if (invited.some((i) => i.userId === userId)) fail(409, '已邀请过该用户');
        if (invited.length >= course.capacity) fail(409, '暂无剩余讲师名额');
        const account = await one(
          db,
          `SELECT u.email, u.is_admin AS admin, a.viewing_revoked AS revoked
          FROM users u LEFT JOIN training_user_access a ON a.user_id = u.id WHERE u.id = ?`,
          [userId],
        );
        if (!account) fail(404, '用户不存在');
        const reason = invitationBlock(account);
        if (reason) fail(409, reason);
        const { insertId } = await rows(
          db,
          `INSERT INTO training_lecturer_invitations
          (batch_id, course_id, user_id, invited_by) VALUES (?, ?, ?, ?)`,
          [batch.id, courseId, userId, user.id],
        );
        await notifications.notifyWithEmail(db, [userId], {
          kind: 'training',
          actorId: user.id,
          title: '小班辅导讲师邀请',
          body: `学培部邀请你担任「${batch.title}」的「${course.title}」讲师。请使用受邀账号登录，点击「确认授课」后完成分配。`,
          link: `/training?invitation=${insertId}`,
          eventKey: `training-invitation:${insertId}`,
        });
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
      });
      response.status(201).json({ message: '已发送站内邀请，提醒邮件已加入发送队列' });
    }),
  );

  router.delete(
    '/batches/:slug/invitations/:id',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        checkRevision(batch, request.body?.revision);
        const invitation = await one(
          db,
          `SELECT i.user_id AS userId, c.title FROM training_lecturer_invitations i
          JOIN training_courses c ON c.id = i.course_id WHERE i.batch_id = ? AND i.id = ?`,
          [batch.id, id(request.params.id)],
        );
        if (!invitation) fail(404, '邀请已失效');
        await rows(db, 'DELETE FROM training_lecturer_invitations WHERE id = ?', [
          id(request.params.id),
        ]);
        await notifications.notifyInApp(db, [invitation.userId], {
          kind: 'training',
          title: '小班辅导讲师安排调整',
          body: `「${batch.title}」的「${invitation.title}」讲师邀请已撤回。`,
          link: '/training',
          eventKey: `training-cancel:${id(request.params.id)}`,
        });
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
      });
      response.json({ message: '已撤回' });
    }),
  );

  async function invitationFor(db, invitationId, userId) {
    const invitation = await one(
      db,
      `SELECT i.course_id AS courseId, i.confirmed_at AS confirmedAt,
      b.slug, b.title AS batchTitle, c.title, c.starts_at AS startsAt, c.ends_at AS endsAt, c.location
      FROM training_lecturer_invitations i JOIN training_batches b ON b.id = i.batch_id
      JOIN training_courses c ON c.id = i.course_id WHERE i.id = ? AND i.user_id = ?`,
      [invitationId, userId],
    );
    if (!invitation) fail(404, '邀请已失效或当前账号不是受邀人，请核对登录账号');
    return invitation;
  }

  router.get(
    '/invitations/:id',
    route(async (request, response, { user }) => {
      response.json(await invitationFor(pool, id(request.params.id), user.id));
    }),
  );

  router.post(
    '/invitations/:id/confirm',
    route(async (request, response, { user, access }) => {
      requirePermission(!access.revoked);
      const invitationId = id(request.params.id);
      const { slug } = await invitationFor(pool, invitationId, user.id);
      const courseId = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, slug, true);
        const invitation = await invitationFor(db, invitationId, user.id);
        if (invitation.confirmedAt) return invitation.courseId;
        const course = await vacantCourse(db, batch, invitation.courseId);
        const confirmed = (await batchInvitations(db, batch.id)).filter(
          (i) => i.courseId === course.id && i.confirmedAt,
        );
        if (confirmed.length >= course.capacity) fail(409, '暂无剩余讲师名额');
        await rows(
          db,
          'UPDATE training_lecturer_invitations SET confirmed_at = CURRENT_TIMESTAMP WHERE id = ?',
          [invitationId],
        );
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
        return course.id;
      });
      response.json({ courseId, message: '已确认授课' });
    }),
  );

  async function admit(db, batch, application, course) {
    await rows(db, 'INSERT INTO training_assignments (application_id, course_id) VALUES (?, ?)', [
      application.id,
      course.id,
    ]);
    await notifications.notifyInApp(db, [application.userId], {
      kind: 'training',
      title: '讲师报名录取成功',
      body: `你已被录取为「${batch.title}」的「${course.title}」讲师。`,
      link: `/training?course=${course.id}`,
      eventKey: `training-admission:${batch.id}:${batch.revision + 1}:${course.id}`,
    });
  }

  router.put(
    '/batches/:slug/courses/:id/lecturers',
    route(async (request, response, { access, user }) => {
      requirePermission(access.minister);
      const courseId = id(request.params.id);
      const { applicationIds, revision } = request.body || {};
      if (
        !Array.isArray(applicationIds) ||
        applicationIds.length > MAX_LECTURERS ||
        !applicationIds.every((value) => Number.isSafeInteger(value) && value > 0) ||
        new Set(applicationIds).size !== applicationIds.length
      ) {
        fail(400, '请选择有效且不重复的报名者');
      }
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        checkRevision(batch, revision);
        const assigned = await batchAssignments(db, batch.id);
        const previous = assigned
          .filter((item) => item.courseId === courseId)
          .map((item) => item.applicationId);
        const current = phase(batch);
        if (current !== 'open' && !(current === 'closed' && previous.length)) {
          fail(409, '当前状态不能提前发布该课程');
        }
        const { courses, applications } = await reviewData(db, batch, false);
        const course = courses.find((item) => item.id === courseId);
        if (!course) fail(404, '报名科目不存在');
        if (!applicationIds.length && !previous.length) fail(400, '请至少选择一位讲师');
        const capacity =
          course.capacity ||
          integer(request.body.capacity, 1, MAX_LECTURERS, '请先为自选课设置 1–20 个讲师名额');
        if (applicationIds.length > capacity) fail(409, '所选人数超过本课程的讲师名额');
        const byId = new Map(applications.map((item) => [item.id, item]));
        for (const applicationId of applicationIds) {
          const applicant = byId.get(applicationId);
          const preference = applicant?.preferences.find((item) => item.courseId === courseId);
          if (!preference) fail(400, '只能选择已填报本课程的报名者');
          if (preference.decision === 'deny') fail(409, '该志愿已被否决');
        }
        const added = applicationIds.filter((value) => !previous.includes(value));
        const removed = previous.filter((value) => !applicationIds.includes(value));
        if (!added.length && !removed.length) return;
        if (!course.capacity) {
          await rows(db, 'UPDATE training_courses SET capacity = ? WHERE id = ?', [
            capacity,
            courseId,
          ]);
        }
        for (const applicationId of removed) {
          await rows(
            db,
            'DELETE FROM training_assignments WHERE application_id = ? AND course_id = ?',
            [applicationId, courseId],
          );
          await notifications.notifyInApp(db, [byId.get(applicationId).userId], {
            kind: 'training',
            title: '小班辅导讲师安排调整',
            body: `「${batch.title}」的「${course.title}」已取消你的讲师安排，请查看报名状态。`,
            link: `/training?apply=${batch.slug}`,
            eventKey: `training-withdrawal:${batch.id}:${batch.revision + 1}`,
          });
        }
        for (const applicationId of added) await admit(db, batch, byId.get(applicationId), course);
        // Keep the publisher and time for each early release.
        const { early = {} } = await readPublication(db, batch.id);
        early[courseId] = {
          userId: user.id,
          fullName: user.full_name,
          at: Date.now(),
          applicationIds,
        };
        await rows(
          db,
          'UPDATE training_batches SET publication_signature = ?, revision = revision + 1 WHERE id = ?',
          [JSON.stringify({ early }), batch.id],
        );
      });
      response.json({ message: '讲师安排已更新' });
    }),
  );

  router.put(
    '/batches/:slug/courses/:id',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const capacity = integer(request.body.capacity, 0, MAX_LECTURERS, '讲师名额应为 0–20');
      const teacher = input(request.body.teacher, 100, '任课老师', true);
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        ensureClosed(batch);
        checkRevision(batch, request.body.revision);
        const course = await one(
          db,
          'SELECT id, offered FROM training_courses WHERE batch_id = ? AND id = ?',
          [batch.id, id(request.params.id)],
        );
        if (!course) fail(404, '报名科目不存在');
        const invitations = (await batchInvitations(db, batch.id)).filter(
          (i) => i.courseId === course.id,
        );
        if (invitations.length > capacity) fail(409, '名额不足，请先撤回多余的讲师邀请');
        if (
          invitations.some((i) => i.confirmedAt) ||
          (await batchAssignments(db, batch.id)).some((item) => item.courseId === course.id)
        ) {
          fail(409, '该课程已提前发布，请先撤回讲师安排');
        }
        if (
          !capacity &&
          (course.offered ||
            (await one(
              db,
              "SELECT 1 FROM training_preferences WHERE course_id = ? AND decision = 'accept' LIMIT 1",
              [course.id],
            )))
        ) {
          fail(400, '已列入报名或已有保送的科目至少需要一个讲师名额');
        }
        await rows(db, 'UPDATE training_courses SET capacity = ?, teacher = ? WHERE id = ?', [
          capacity,
          teacher,
          course.id,
        ]);
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
      });
      response.json({ message: '科目已更新' });
    }),
  );

  router.put(
    '/batches/:slug/applications/:applicationId/preferences/:courseId',
    route(async (request, response, { access }) => {
      requirePermission(access.minister);
      const { decision, revision } = request.body;
      if (![null, 'accept', 'deny'].includes(decision)) fail(400, '无效审核决定');
      await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        ensureClosed(batch);
        checkRevision(batch, revision);
        const applicationId = id(request.params.applicationId);
        const courseId = id(request.params.courseId);
        if ((await batchAssignments(db, batch.id)).some((item) => item.courseId === courseId)) {
          fail(409, '课程已提前发布，请先调整讲师安排');
        }
        const preference = await one(
          db,
          `SELECT c.capacity FROM training_preferences p
        JOIN training_courses c ON c.id = p.course_id
        WHERE p.batch_id = ? AND p.application_id = ? AND p.course_id = ?`,
          [batch.id, applicationId, courseId],
        );
        if (!preference) fail(404, '报名志愿不存在');
        if (decision === 'accept') {
          if (!preference.capacity) fail(400, '请先为该科目设置讲师名额');
          const existing = await one(
            db,
            `SELECT 1 FROM training_preferences
          WHERE batch_id = ? AND decision = 'accept' AND course_id = ? AND application_id <> ? LIMIT 1`,
            [batch.id, courseId, applicationId],
          );
          if (existing) fail(409, '每门课最多保送一人');
        }
        await rows(
          db,
          'UPDATE training_preferences SET decision = ? WHERE application_id = ? AND course_id = ?',
          [decision, applicationId, courseId],
        );
        await rows(db, 'UPDATE training_batches SET revision = revision + 1 WHERE id = ?', [
          batch.id,
        ]);
      });
      response.json({ message: '审核决定已保存' });
    }),
  );

  function scheduling(publish) {
    return route(async (request, response, { access, user }) => {
      requirePermission(access.minister);
      const { revision, choices = {} } = request.body;
      if (!choices || typeof choices !== 'object' || Array.isArray(choices))
        fail(400, '无效冲突选择');
      const result = await transaction(pool, async (db) => {
        const batch = await batchBySlug(db, request.params.slug, true);
        ensureClosed(batch);
        checkRevision(batch, revision);
        const { courses, applications } = await reviewData(db, batch, false);
        const early = await batchAssignments(db, batch.id);
        const schedule = makeSchedule(courses, applications, choices, early);
        if (!publish || schedule.conflict) return schedule;
        await rows(
          db,
          `UPDATE training_batches SET published_at = ?, published_by = ?,
          publication_signature = ?, revision = revision + 1 WHERE id = ?`,
          [
            Date.now(),
            user.id,
            JSON.stringify({
              ...(await readPublication(db, batch.id)),
              fullName: user.full_name,
            }),
            batch.id,
          ],
        );
        const courseById = new Map(courses.map((course) => [course.id, course]));
        const applicantById = new Map(applications.map((applicant) => [applicant.id, applicant]));
        const released = new Set(early.map((item) => item.courseId));
        for (const { applicationId, courseId } of schedule.assignments) {
          if (!released.has(courseId)) {
            await admit(db, batch, applicantById.get(applicationId), courseById.get(courseId));
          }
        }
        return schedule;
      });
      if (publish && result.conflict) fail(409, '请先完成所有排班冲突的选择');
      response.json(result);
    });
  }

  router.post('/batches/:slug/schedule', scheduling(false));
  router.post('/batches/:slug/publish', scheduling(true));

  router.get(
    '/courses/:id',
    route(async (request, response, context) => {
      const courseId = id(request.params.id);
      const manage = request.query.manage === '1';
      const course = await getCourse(pool, courseId, context, {
        includeDraft: manage && context.access.staff,
      });
      if (manage) requirePermission(course.canEdit);
      const [lecturers, materials, feedback] = await Promise.all([
        assignmentsByCourse(pool, course.batchId),
        rows(
          pool,
          'SELECT id, title, kind, replay_url AS replayUrl FROM training_materials WHERE course_id = ? ORDER BY id',
          [courseId],
        ),
        one(pool, 'SELECT 1 FROM training_feedback WHERE course_id = ? AND user_id = ?', [
          courseId,
          context.user.id,
        ]),
      ]);
      response.json({
        ...courseCard(course, lecturers),
        batchTitle: course.batchTitle,
        batchSlug: course.batchSlug,
        materials:
          course.canEdit || feedback
            ? materials
            : materials.map(({ id: materialId, title, kind }) => ({ id: materialId, title, kind })),
        canEdit: course.canEdit,
        canEditFeedback: course.canEditFeedback,
        canEditTeacher: context.access.staff,
        questions: course.questions,
        feedbackVersion: course.feedbackVersion,
        feedbackOpen: lecturers.has(courseId),
        feedbackSubmitted: Boolean(feedback),
      });
    }),
  );

  router.put(
    '/courses/:id/session',
    route(async (request, response, context) => {
      const startsAt = timestamp(request.body.startsAt, '上课时间');
      const endsAt = timestamp(request.body.endsAt, '下课时间');
      const location = input(request.body.location, 160, '上课地点');
      if (endsAt <= startsAt) fail(400, '下课时间必须晚于上课时间');
      await transaction(pool, async (db) => {
        const course = await getCourse(db, id(request.params.id), context, { lock: true });
        requirePermission(course.canEdit);
        const teacher =
          context.access.staff && request.body.teacher !== undefined
            ? input(request.body.teacher, 100, '任课老师', true)
            : course.teacher;
        await rows(
          db,
          'UPDATE training_courses SET starts_at = ?, ends_at = ?, location = ?, teacher = ? WHERE id = ?',
          [startsAt, endsAt, location, teacher, course.id],
        );
      });
      response.json({ message: '上课安排已保存' });
    }),
  );

  router.post(
    '/courses/:id/materials',
    express.raw({ type: 'application/octet-stream', limit: '8mb', inflate: false }),
    route(async (request, response, context) => {
      const courseId = id(request.params.id);
      const course = await getCourse(pool, courseId, context);
      requirePermission(course.canEdit);
      const binary = Buffer.isBuffer(request.body);
      let title;
      let pdf;
      if (binary) {
        try {
          title = decodeURIComponent(request.get('X-Upload-Title') || '');
        } catch {
          fail(400, '资料名称无效');
        }
        title = input(title, 180, '资料名称');
        if (Number(request.get('X-Upload-Size')) > MAX_PDF_BYTES)
          fail(413, '压缩后讲义不能超过 50 MB');
        let part;
        try {
          part = await receive(
            context.user.id,
            request.headers,
            `${courseId}:${title}`,
            request.body,
          );
        } catch (error) {
          if (error.code) throw error;
          fail(400, '讲义分片无效或上传已过期，请重新上传');
        }
        if (part.uploading) return response.status(202).json(part);
        pdf = part.buffer;
        if (pdf.subarray(0, 5).toString() !== '%PDF-') fail(400, '请上传 PDF 讲义');
      } else {
        title = input(request.body.title, 180, '资料名称');
        const { kind, content } = request.body;
        if (kind === 'replay') {
          const result = await rows(
            pool,
            'INSERT INTO training_materials (course_id, title, kind, replay_url) VALUES (?, ?, ?, ?)',
            [courseId, title, kind, replayUrl(request.body.replayUrl)],
          );
          return response.status(201).json({ id: result.insertId });
        }
        if (kind !== 'pdf') fail(400, '请选择 PDF 讲义或腾讯会议回放');
        if (
          typeof content !== 'string' ||
          content.length > Math.ceil(MAX_INLINE_BYTES / 3) * 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(content) ||
          content.length % 4 !== 0
        )
          fail(400, '请选择 12 MB 以内的文件，较大的 PDF 请使用分片上传');
        pdf = Buffer.from(content, 'base64');
      }
      if (pdf.subarray(0, 5).toString() === '%PDF-') await processHandout(pdf);
      else pdf = await processHandout(pdf, null, 'image');
      const materialId = await files.save(pool, courseId, title, pdf);
      return response.status(201).json({ id: materialId });
    }),
  );

  router.delete(
    '/courses/:id/materials/:materialId',
    route(async (request, response, context) => {
      const course = await getCourse(pool, id(request.params.id), context);
      requirePermission(course.canEdit);
      const materialId = id(request.params.materialId);
      const stored = await one(
        pool,
        'SELECT file_key AS fileKey FROM training_handout_files WHERE material_id = ?',
        [materialId],
      );
      const result = await rows(
        pool,
        'DELETE FROM training_materials WHERE id = ? AND course_id = ?',
        [materialId, course.id],
      );
      if (!result.affectedRows) fail(404, '资料不存在');
      if (stored) await files.remove(stored.fileKey);
      response.status(204).end();
    }),
  );

  router.post(
    '/downloads/verify',
    route(async (request, response, { access }) => {
      requirePermission(access.minister && !access.revoked);
      const result = verifyReceipt(request.body || {});
      if (!result) fail(422, '未找到有效的下载记录或隐藏标记，无法核验下载账号');
      response.json(result);
    }),
  );

  router.get(
    '/downloads/:downloadId/progress',
    route(async (request, response, { user, access }) => {
      requirePermission(!access.revoked);
      const progress = downloadProgress.get(`${user.id}:${request.params.downloadId}`);
      response.json({ progress: progress || null });
    }),
  );

  router.post(
    '/courses/:id/materials/:materialId/download',
    route(async (request, response, context) => {
      const course = await getCourse(pool, id(request.params.id), context);
      if (request.body.acknowledged !== true) fail(400, '请先确认讲义下载须知');
      const materialId = id(request.params.materialId);
      const material = await one(
        pool,
        `SELECT title, pdf, file_key AS fileKey, byte_size AS byteSize, sha256
          FROM training_materials LEFT JOIN training_handout_files ON material_id = id
          WHERE id = ? AND course_id = ? AND kind = ?`,
        [materialId, course.id, 'pdf'],
      );
      if (!material) fail(404, '讲义不存在');
      const { downloadId } = request.body;
      if (
        downloadId !== undefined &&
        (typeof downloadId !== 'string' || !/^[a-f0-9]{32}$/.test(downloadId))
      )
        fail(400, '无效下载编号');
      const key = downloadId && `${context.user.id}:${downloadId}`;
      if (key && downloadProgress.has(key)) fail(409, '讲义正在下载中');
      if (response.destroyed) return;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once('close', cancel);
      if (key) downloadProgress.set(key, null);
      try {
        const record = {
          userId: context.user.id,
          fullName: context.user.full_name,
          studentId: context.user.student_id,
          courseId: course.id,
          materialId,
          title: material.title,
          issuedAt: Date.now(),
        };
        const document = await processHandout(
          material.fileKey ? await files.read(material) : material.pdf,
          { fullName: record.fullName, studentId: record.studentId, trace: makeTrace(record) },
          'pdf',
          {
            signal: controller.signal,
            onProgress: (progress) => {
              if (key) downloadProgress.set(key, progress);
            },
          },
        );
        requirePermission(!(await getAccess(pool, context.user)).revoked);
        if (!(await one(pool, 'SELECT 1 FROM training_materials WHERE id = ?', [materialId])))
          fail(404, '讲义不存在');
        sealReceipt(document, record);
        const filename = material.title.replace(/[\r\n/\\]/g, ' ').replace(/\.pdf$/i, '');
        response.attachment(`${filename}.pdf`).send(document);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        response.off('close', cancel);
        if (key) downloadProgress.delete(key);
      }
    }),
  );

  router.put(
    '/courses/:id/feedback/questions',
    route(async (request, response, context) => {
      const { questions, feedbackVersion } = request.body;
      if (!Array.isArray(questions) || !questions.length || questions.length > 12) {
        fail(400, '请设置 1–12 道评分题');
      }
      const titles = questions.map((question) => input(question, 120, '评分题'));
      if (new Set(titles).size !== titles.length) fail(400, '评分题不能重复');
      await transaction(pool, async (db) => {
        const course = await getCourse(db, id(request.params.id), context, { lock: true });
        requirePermission(course.canEditFeedback);
        if (course.feedbackVersion !== feedbackVersion) fail(409, '问卷已更新，请刷新页面');
        if (
          await one(db, 'SELECT 1 FROM training_feedback WHERE course_id = ? LIMIT 1', [course.id])
        ) {
          fail(409, '已经收到反馈，本期评分题已锁定');
        }
        await rows(
          db,
          `UPDATE training_courses SET feedback_questions = ?, feedback_version = feedback_version + 1
        WHERE id = ?`,
          [JSON.stringify(titles), course.id],
        );
      });
      response.json({ message: '反馈问卷已保存' });
    }),
  );

  router.post(
    '/courses/:id/feedback',
    route(async (request, response, context) => {
      const suggestion = input(request.body.suggestion, 2000, '其他建议和意见', true);
      const { scores, feedbackVersion } = request.body;
      await transaction(pool, async (db) => {
        const course = await getCourse(db, id(request.params.id), context, {
          lock: true,
          includeDraft: false,
        });
        if (course.feedbackVersion !== feedbackVersion) fail(409, '问卷已更新，请刷新页面');
        if (!Array.isArray(scores) || scores.length !== course.questions.length)
          fail(400, '请为每道题打分');
        scores.forEach((score) => integer(score, 1, 5, '请为每道题选择 1–5 分'));
        try {
          await rows(
            db,
            'INSERT INTO training_feedback (course_id, user_id, scores, suggestion) VALUES (?, ?, ?, ?)',
            [course.id, context.user.id, JSON.stringify(scores), suggestion],
          );
        } catch (error) {
          if (error.code === 'ER_DUP_ENTRY') fail(409, '你已填写本课程的反馈问卷');
          throw error;
        }
      });
      response.status(201).json({ message: '反馈已提交' });
    }),
  );

  router.get(
    '/courses/:id/feedback',
    route(async (request, response, context) => {
      const course = await getCourse(pool, id(request.params.id), context);
      requirePermission(course.canEdit);
      const feedback = await rows(
        pool,
        'SELECT scores, suggestion FROM training_feedback WHERE course_id = ? ORDER BY suggestion',
        [course.id],
      );
      const statistics = course.questions.map((question, index) => {
        const distribution = [0, 0, 0, 0, 0];
        let total = 0;
        feedback.forEach(({ scores }) => {
          const parsedScores = parseJsonColumn(scores, []);
          const score = parsedScores[index];
          if (score >= 1 && score <= 5) {
            distribution[score - 1] += 1;
            total += score;
          }
        });
        return {
          question,
          distribution,
          average: feedback.length ? total / feedback.length : null,
        };
      });
      response.json({
        count: feedback.length,
        statistics,
        suggestions: feedback.map(({ suggestion }) => suggestion).filter(Boolean),
      });
    }),
  );

  return router;
}

async function ensureTrainingTables(pool) {
  for (const filename of [
    '074_training_courses.sql',
    '075_training_roster.sql',
    '076_training_lecturer_invitations.sql',
    '078_training_handout_files.sql',
  ]) {
    const migration = readFileSync(
      path.join(__dirname, '../database/migrations', filename),
      'utf8',
    );
    const statements = migration
      .split(';')
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) await pool.execute(statement);
  }
  // Upgrade the original one-application primary key in place, retaining all assignments.
  const key = await rows(pool, "SHOW INDEX FROM training_assignments WHERE Key_name = 'PRIMARY'");
  if (key.length === 1 && key[0].Column_name === 'application_id') {
    await pool.execute(
      'ALTER TABLE training_assignments DROP PRIMARY KEY, ADD PRIMARY KEY (application_id, course_id)',
    );
  }
}

module.exports = {
  claimTrainingRoster,
  createTrainingRouter,
  ensureTrainingTables,
  findTrainingRosterInvitation,
  setTrainingUserAccess,
};
