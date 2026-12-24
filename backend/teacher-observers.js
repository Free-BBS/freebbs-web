const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { hashPassword } = require('./password');
const { isMainSiteRootAdminUid, projectMainSiteAuthority } = require('./development-integration');
const { periods, readOverview } = require('./teacher-overview');

const PENDING = '!teacher-initial';
const invalidLogin = () => problem(401, '用户名或密码错误');
function problem(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}
async function ensureTeacherObservers(pool) {
  await pool.query(
    fs.readFileSync(
      path.join(__dirname, '../database/migrations/077_teacher_observers.sql'),
      'utf8',
    ),
  );
}

// Only a random, single-use initial password is accepted for a pre-provisioned row.
// Administrator password resets replace the marker and permanently disable this path.
async function prepareFirstLogin(pool, row, password, newPassword) {
  if (
    row.role !== 'teacher' ||
    row.is_admin ||
    row.password_hash !== PENDING ||
    !/^[A-Za-z0-9_-]{32}$/.test(password)
  )
    throw invalidLogin();
  const digest = crypto.createHash('sha256').update(password).digest('hex');
  const [[pending]] = await pool.execute(
    'SELECT user_id FROM teacher_observers WHERE user_id=? AND enabled=1 AND pending_digest=? AND expires_at>UTC_TIMESTAMP()',
    [row.id, digest],
  );
  if (!pending) throw invalidLogin();
  if (newPassword === undefined) throw problem(409, '首次登录，请设置个人密码', 'teacher_setup');
  if (
    typeof newPassword !== 'string' ||
    newPassword.trim().length < 10 ||
    newPassword.length > 128 ||
    newPassword === password
  )
    throw problem(400, '请设置与初始密码不同的个人密码，长度为 10 至 128 位');
  // Compare-and-swap after privacy confirmation; concurrent claims cannot both receive a session.
  return async () => {
    const [result] = await pool.execute(
      `UPDATE users u JOIN teacher_observers o ON u.id=o.user_id
        SET u.password_hash=?,o.pending_digest=NULL,o.expires_at=NULL,o.activated_at=UTC_TIMESTAMP()
        WHERE u.id=? AND u.role='teacher' AND u.is_admin=0 AND u.password_hash=?
          AND o.enabled=1 AND o.pending_digest=? AND o.expires_at>UTC_TIMESTAMP()`,
      [hashPassword(newPassword), row.id, PENDING, digest],
    );
    if (!result.affectedRows) throw invalidLogin();
  };
}
function validateBatch(body) {
  const rows = body?.accounts;
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 15 ||
    rows.some(
      (r) =>
        !r ||
        typeof r.username !== 'string' ||
        !/^ee_teacher_[a-z0-9]{6}_[0-9]{2}$/.test(r.username) ||
        typeof r.digest !== 'string' ||
        !/[a-f0-9]{64}/.test(r.digest) ||
        r.digest.length !== 64,
    ) ||
    new Set(rows.map((r) => r.username)).size !== rows.length ||
    new Set(rows.map((r) => r.digest)).size !== rows.length
  )
    throw problem(400, '请提供有效且不重复的教师开户清单，每批至多 15 人');
  return rows.map(({ username, digest }) => ({ username, digest }));
}
async function updateRoleGrant(db, previous, role, isAdmin) {
  if (previous.role === 'teacher' && (role !== 'teacher' || isAdmin))
    await db.execute(
      'UPDATE teacher_observers SET enabled=0,pending_digest=NULL,expires_at=NULL WHERE user_id=?',
      [previous.id],
    );
}
async function publicTeacherDetails(pool, id) {
  const [[row]] = await pool.execute(
    'SELECT display_name, IF(publish_education=1,education,NULL) AS shared FROM teacher_observers WHERE user_id=?',
    [id],
  );
  return row ? { teacherDisplayName: row.display_name, teacherEducation: row.shared || '' } : {};
}

// Only a reviewed, claimed, currently active list entry can supply a default.
// Ambiguous categories confer no access. Re-read on every protected request.
const accessFields = `o.enabled, o.activated_at, o.changed_by,
  (SELECT CASE WHEN COUNT(DISTINCT w.teacher_type)=1 THEN MIN(w.teacher_type) END
   FROM registration_whitelist w WHERE w.claimed_user_id=u.id AND w.claimed_at IS NOT NULL
     AND w.identity_type='teacher' AND w.active=1 AND w.status='active'
     AND w.reviewed_by IS NOT NULL AND w.reviewed_at IS NOT NULL
     AND w.merged_into_id IS NULL) AS teacher_type`;

function teacherAccess(row) {
  const teacherType = ['management', 'teaching', 'other'].includes(row.teacher_type)
    ? row.teacher_type
    : '';
  // Saving a public profile alone creates a row with enabled=0 but no grant.
  // An administrator's explicit decision, including revocation, takes precedence.
  const explicit = row.changed_by != null || row.activated_at != null || row.enabled;
  const canObserve = explicit
    ? Boolean(row.enabled && row.activated_at)
    : teacherType === 'management';
  return { teacherType, canObserve };
}

async function teacherDetails(pool, id) {
  const [[row]] = await pool.execute(
    `SELECT ${accessFields}, o.display_name, o.education, o.publish_education
     FROM users u LEFT JOIN teacher_observers o ON o.user_id=u.id
     WHERE u.id=? AND u.role='teacher'`,
    [id],
  );
  if (!row) throw problem(403, '仅限教师身份');
  return {
    ...teacherAccess(row),
    displayName: row.display_name || '',
    education: row.education || '',
    publishEducation: Boolean(row.publish_education),
  };
}

async function assignedCourses(pool, id) {
  const [courses] = await pool.execute(
    `SELECT c.slug,c.name FROM course_material_managers m
     JOIN courses c ON c.id=m.course_id
     WHERE m.user_id=? AND c.is_active=1 ORDER BY c.sort_order,c.id`,
    [id],
  );
  return courses;
}

function courseChanges(courses, existing, body) {
  const { courseManagerSlugs: requested, previousCourseManagerSlugs: previous } = body || {};
  if (
    ![requested, previous].every(
      (values) =>
        Array.isArray(values) &&
        values.every((slug) => typeof slug === 'string' && slug.length > 0),
    )
  )
    throw problem(400, '请选择有效的课程并提供原有授权');
  const before = new Set(previous);
  const after = new Set(requested);
  const current = new Set(existing.map(({ slug }) => slug));
  if (before.size !== current.size || [...before].some((slug) => !current.has(slug)))
    throw problem(409, '课程授权已变化，请刷新后重试');
  const available = new Set(courses.map(({ slug }) => slug));
  if ([...after].some((slug) => !available.has(slug)))
    throw problem(400, '权限配置包含不存在或未启用的课程');
  return {
    add: courses.filter(({ slug }) => after.has(slug) && !current.has(slug)).map(({ id }) => id),
    remove: existing.filter(({ slug }) => !after.has(slug)).map(({ course_id: id }) => id),
    courseManagerSlugs: courses.filter(({ slug }) => after.has(slug)).map(({ slug }) => slug),
  };
}

// Touch only the changed, active courses. Hidden courses retain their grants.
async function saveCourseChanges(db, userId, { add, remove }) {
  const marks = (ids) => ids.map(() => '?').join(',');
  if (remove.length) {
    const [result] = await db.execute(
      `DELETE FROM course_material_managers WHERE user_id=? AND course_id IN (${marks(remove)})`,
      [userId, ...remove],
    );
    if (result.affectedRows !== remove.length) throw problem(409, '课程授权已变化，请刷新后重试');
  }
  if (add.length) {
    const [result] = await db.execute(
      `INSERT INTO course_material_managers (course_id,user_id)
       SELECT id,? FROM courses WHERE is_active=1 AND id IN (${marks(add)})`,
      [userId, ...add],
    );
    if (result.affectedRows !== add.length) throw problem(409, '课程状态已变化，请刷新后重试');
  }
}

function createTeacherObserverRouter({
  pool,
  requireAuth,
  requireAdmin,
  withDatabaseTransaction,
  createUniqueUserUid,
  lockAdminStateAndTarget,
  getPermissionCatalog,
  resolvePlatformAuthority,
  overview = readOverview,
}) {
  const router = express.Router();
  const route = (admin, handler) => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const user = await (admin ? requireAdmin : requireAuth)(req, res);
      if (!user) return;
      if (!admin && user.role !== 'teacher') throw problem(403, '仅限教师身份');
      await handler(req, res, user);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY')
        return res.status(409).json({ message: '存在已使用的账号或凭据，本批未创建' });
      res.status(e.status || 500).json({ message: e.status ? e.message : '教师服务暂不可用' });
    }
  };
  router.get(
    '/me',
    route(false, async (req, res, user) => {
      const details = await teacherDetails(pool, user.id);
      res.json({ ...details, managedCourses: await assignedCourses(pool, user.id) });
    }),
  );
  router.put(
    '/me',
    route(false, async (req, res, user) => {
      const { displayName, education, publishEducation } = req.body || {};
      if (
        typeof displayName !== 'string' ||
        displayName.length > 32 ||
        /[\r\n]/.test(displayName) ||
        typeof education !== 'string' ||
        education.length > 600 ||
        typeof publishEducation !== 'boolean'
      )
        throw problem(400, '请检查主页称呼和学习经历');
      await pool.execute(
        `INSERT INTO teacher_observers(user_id,display_name,education,publish_education) VALUES(?,?,?,?)
      ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),education=VALUES(education),publish_education=VALUES(publish_education)`,
        [user.id, displayName.trim(), education.trim(), publishEducation ? 1 : 0],
      );
      res.json({ ok: true });
    }),
  );
  router.get(
    '/overview',
    route(false, async (req, res, user) => {
      const days = Number(req.query.days || 30);
      if (!periods.includes(days)) throw problem(400, '统计周期只支持 7 或 30 天');
      const { canObserve } = await teacherDetails(pool, user.id);
      if (!canObserve) throw problem(403, '未获学情概览查看权限');
      res.json(await overview(pool, days));
    }),
  );
  router.get(
    '/manage',
    route(true, async (req, res) => {
      const [rows] = await pool.execute(
        `SELECT u.id,u.uid,u.username,${accessFields},
        o.expires_at<=UTC_TIMESTAMP() AS expired, u.password_hash=? AS pending
      FROM users u LEFT JOIN teacher_observers o ON o.user_id=u.id
      WHERE u.role='teacher' AND u.is_admin=0 ORDER BY u.username`,
        [PENDING],
      );
      const { courses } = await getPermissionCatalog(pool);
      const [assignments] = await pool.execute(
        `SELECT m.user_id,c.slug FROM course_material_managers m
         JOIN courses c ON c.id=m.course_id AND c.is_active=1
         JOIN users u ON u.id=m.user_id AND u.role='teacher' AND u.is_admin=0
         ORDER BY c.sort_order,c.id`,
      );
      const byTeacher = Map.groupBy(assignments, (item) => item.user_id);
      res.json({
        courses: courses.map(({ slug, name }) => ({ slug, name })),
        accounts: rows
          .filter((r) => !isMainSiteRootAdminUid(r.uid))
          .map((r) => ({
            uid: r.uid,
            username: r.username,
            ...teacherAccess(r),
            courseManagerSlugs: (byTeacher.get(r.id) || []).map(({ slug }) => slug),
            enabled: Boolean(r.enabled),
            pending: Boolean(r.pending),
            expired: Boolean(r.expired),
            active: Boolean(r.activated_at),
          })),
      });
    }),
  );
  router.post(
    '/manage',
    route(true, async (req, res, admin) => {
      const accounts = validateBatch(req.body);
      await withDatabaseTransaction(async (db) => {
        for (const { username, digest } of accounts) {
          const uid = await createUniqueUserUid(db);
          const [insert] = await db.execute(
            `INSERT INTO users(uid,username,full_name,role,is_admin,password_hash)
            VALUES(?,?,'','teacher',0,?)`,
            [uid, username, PENDING],
          );
          await db.execute(
            `INSERT INTO teacher_observers(user_id,enabled,pending_digest,expires_at,changed_by)
          VALUES(?,1,?,UTC_TIMESTAMP()+INTERVAL 30 DAY,?)`,
            [insert.insertId, digest, admin.id],
          );
        }
      });
      res.status(201).json({ created: accounts.length });
    }),
  );
  router.put(
    '/manage/:uid/courses',
    route(true, async (req, res, admin) => {
      const [[candidate]] = await pool.execute(
        "SELECT id FROM users WHERE uid=? AND role='teacher' AND is_admin=0",
        [req.params.uid],
      );
      if (!candidate) throw problem(403, '请选择其他非管理员教师');
      const courseManagerSlugs = await withDatabaseTransaction(async (db) => {
        const { targetUser } = await lockAdminStateAndTarget(db, admin.id, candidate.id);
        const target = await projectMainSiteAuthority(targetUser, resolvePlatformAuthority);
        if (
          target.uid !== req.params.uid ||
          target.role !== 'teacher' ||
          target.is_admin ||
          Number(target.id) === Number(admin.id)
        )
          throw problem(403, '请选择其他非管理员教师');
        const { courses } = await getPermissionCatalog(db);
        const [existing] = await db.execute(
          `SELECT m.course_id,c.slug FROM course_material_managers m
           JOIN courses c ON c.id=m.course_id AND c.is_active=1
           WHERE m.user_id=? FOR UPDATE`,
          [targetUser.id],
        );
        const changes = courseChanges(courses, existing, req.body);
        await saveCourseChanges(db, targetUser.id, changes);
        return changes.courseManagerSlugs;
      });
      res.json({ ok: true, courseManagerSlugs });
    }),
  );
  router.put(
    '/manage/:uid',
    route(true, async (req, res, admin) => {
      const { enabled } = req.body || {};
      if (typeof enabled !== 'boolean') throw problem(400, '请确认权限设置');
      await withDatabaseTransaction(async (db) => {
        const [[target]] = await db.execute(
          "SELECT id,password_hash FROM users WHERE uid=? AND role='teacher' AND is_admin=0 FOR UPDATE",
          [req.params.uid],
        );
        if (!target || Number(target.id) === Number(admin.id))
          throw problem(403, '请选择其他非管理员教师');
        if (target.password_hash === PENDING && enabled)
          throw problem(409, '初始凭据已撤销，请先重置账号密码');
        await db.execute(
          `INSERT INTO teacher_observers(user_id,enabled,activated_at,changed_by)
        VALUES(?,?,UTC_TIMESTAMP(),?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),
        pending_digest=NULL,expires_at=NULL,activated_at=IF(VALUES(enabled)=1,UTC_TIMESTAMP(),activated_at),
        changed_by=VALUES(changed_by),changed_at=UTC_TIMESTAMP()`,
          [target.id, enabled ? 1 : 0, admin.id],
        );
      });
      res.json({ ok: true });
    }),
  );
  return router;
}
module.exports = {
  PENDING,
  teacherAccess,
  courseChanges,
  ensureTeacherObservers,
  prepareFirstLogin,
  validateBatch,
  publicTeacherDetails,
  createTeacherObserverRouter,
  updateRoleGrant,
};
