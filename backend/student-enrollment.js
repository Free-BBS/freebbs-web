const {
  RegistrationWhitelistError,
  fingerprintIdentity,
  isStudent,
  validateStoredIdentity,
} = require('./registration-whitelist-identity');
const { studentMetadata } = require('./student-number');

function conflict(message) {
  return new RegistrationWhitelistError(message, { status: 409, code: 'whitelist_conflict' });
}

function checkRequest(body, actorId, revision) {
  if (!Number.isSafeInteger(actorId) || actorId < 1)
    throw new RegistrationWhitelistError('需要管理员权限', { status: 403 });
  if (body?.action !== 'addStage' || body.confirmed !== true)
    throw new RegistrationWhitelistError('请确认已核实两个学号属于同一人');
  if (body.revision !== revision) throw conflict('记录已更新，请刷新后重试');
}

function enrollmentInput(row, ownerId, identityType, newNumber) {
  const origin = validateStoredIdentity({
    identityType,
    studentId: row.student_id,
    fullName: row.full_name,
    email: row.email,
    ...studentMetadata({ studentId: row.student_id }),
  });
  const { studentId } = validateStoredIdentity({ ...origin, studentId: newNumber });
  if (studentId === origin.studentId) throw conflict('请填写不同于原学号的另一学号');
  return { ownerId, origin, studentId };
}

function prepareStudentStage(row, body, actorId) {
  if (!row || row.merged_into_id != null)
    throw new RegistrationWhitelistError('白名单记录不存在', { status: 404 });
  checkRequest(body, actorId, Number(row.revision));
  if (
    !isStudent(row.identity_type) ||
    row.status !== 'active' ||
    Number(row.active) !== 1 ||
    !row.claimed_user_id
  )
    throw conflict('请从已核实、未停用的学生账号添加学号');
  return enrollmentInput(row, row.claimed_user_id, row.identity_type, body.studentId);
}

function agrees(row, origin) {
  return (
    row.full_name?.trim() === origin.fullName && row.email?.trim().toLowerCase() === origin.email
  );
}

function untouchedLegacy(row) {
  return (
    row.identity_type === 'student' &&
    row.source === 'legacy' &&
    row.revision === 2 &&
    row.active === 0 &&
    ['pending', 'incomplete'].includes(row.status) &&
    row.reviewed_at == null &&
    row.reviewed_by == null
  );
}

// Only an explicit administrative decision on an existing claim establishes the owner.
function planStudentStage({ ownerId, origin, studentId }, users, entries) {
  const owner = users.find((user) => user.id === ownerId);
  if (!owner) throw conflict('原记录关联的账号不存在');
  if (!agrees(owner, origin)) throw conflict('原记录的姓名或邮箱与关联账号不一致');
  if (users.some((user) => user.id !== ownerId)) throw conflict('学号或邮箱已被其他账号占用');
  if (entries.length > 1) throw conflict('该学号对应多条名单记录，请先核对归属');
  const [existing] = entries;
  if (existing) {
    if (existing.student_id !== studentId || existing.identity_type !== origin.identityType)
      throw conflict('学号或邮箱与其他名单记录冲突');
    if (existing.claimed_user_id != null || existing.claimed_at != null)
      throw conflict('该学号已关联账号，不能重复添加');
    const active = existing.status === 'active' && Number(existing.active) === 1;
    if (existing.merged_into_id != null || (!active && !untouchedLegacy(existing)))
      throw conflict('该学号的名单记录尚未通过核实或已停用');
    if (!agrees(existing, origin)) throw conflict('该学号登记的姓名或邮箱与原账号不一致');
  }
  const metadata = studentMetadata({
    studentId,
    entryYear: existing?.entry_year,
    educationLevel: existing?.education_level,
  });
  const data = validateStoredIdentity({ ...origin, studentId, ...metadata });
  return { data, existing };
}

async function readStagePlan(connection, input, accountOnly = false) {
  const { ownerId, origin, studentId } = input;
  const [users] = await connection.execute(
    'SELECT id, full_name, email FROM users WHERE id=? OR student_id IN (?, ?) OR email=? FOR UPDATE',
    [ownerId, origin.studentId, studentId, origin.email],
  );
  // A virtual account row becomes stale as soon as its original number, email
  // or account has another roster link. Only the explicit target may be reused.
  const scope = accountOnly
    ? 'claimed_user_id=? OR student_id=? OR email=?'
    : '(email=? AND claimed_user_id<>?)';
  const [entries] = await connection.execute(
    `SELECT * FROM registration_whitelist WHERE student_id=? OR ${scope} LIMIT 2 FOR UPDATE`,
    accountOnly
      ? [studentId, ownerId, origin.studentId, origin.email]
      : [studentId, origin.email, ownerId],
  );
  return planStudentStage(input, users, entries);
}

async function saveStage(connection, ownerId, actorId, { data, existing }) {
  const { studentId } = data;
  const stage = [data.entryYear, data.educationLevel || null];
  const [result] = existing
    ? await connection.execute(
        `UPDATE registration_whitelist SET entry_year=?, education_level=?, claimed_user_id=?,
         claimed_at=CURRENT_TIMESTAMP, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP, revision=revision+1,
         status='active', active=1
         WHERE id=? AND revision=? AND merged_into_id IS NULL AND claimed_user_id IS NULL AND claimed_at IS NULL
           AND ((status='active' AND active=1) OR (identity_type='student' AND source='legacy'
             AND revision=2 AND status IN ('pending','incomplete') AND active=0
             AND reviewed_by IS NULL AND reviewed_at IS NULL))`,
        [...stage, ownerId, actorId, existing.id, existing.revision],
      )
    : await connection.execute(
        `INSERT INTO registration_whitelist
         (fingerprint,identity_type,student_id,full_name,email,entry_year,education_level,
          claimed_user_id,claimed_at,source,created_by,reviewed_by,reviewed_at,status,active)
         VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,'admin',?,?,CURRENT_TIMESTAMP,'active',1)`,
        [
          fingerprintIdentity(data),
          data.identityType,
          studentId,
          data.fullName,
          data.email,
          ...stage,
          ownerId,
          actorId,
          actorId,
        ],
      );
  if (result.affectedRows !== 1) throw conflict('名单记录已变化，请刷新后重试');
  return { success: true, status: 'active', id: existing?.id ?? result.insertId, studentId };
}

// Both entry points run under the caller's whitelist lock and transaction.
async function addStudentStage(connection, row, body, actorId) {
  const input = prepareStudentStage(row, body, actorId);
  const plan = await readStagePlan(connection, input);
  return saveStage(connection, input.ownerId, actorId, plan);
}

async function addAccountStage(connection, ownerId, type, body, actorId) {
  checkRequest(body, actorId, 0);
  if (!Number.isSafeInteger(ownerId) || ownerId < 1 || !isStudent(type))
    throw new RegistrationWhitelistError('请选择有效的学生账号');
  const [[owner]] = await connection.execute(
    'SELECT id, identity_type, role, full_name, student_id, email FROM users WHERE id=? FOR UPDATE',
    [ownerId],
  );
  if (!owner) throw new RegistrationWhitelistError('账号不存在', { status: 404 });
  if (
    (owner.identity_type ?? 'student') !== type ||
    !['student', 'ta', 'admin'].includes(owner.role)
  )
    throw conflict('账号身份与所选学生名单不一致');
  const input = enrollmentInput(owner, ownerId, type, body.studentId);
  const plan = await readStagePlan(connection, input, true);
  await saveStage(connection, ownerId, actorId, { data: input.origin });
  return saveStage(connection, ownerId, actorId, plan);
}

module.exports = { addStudentStage, addAccountStage, prepareStudentStage, planStudentStage };
