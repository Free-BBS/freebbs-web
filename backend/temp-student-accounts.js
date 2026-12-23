const { randomBytes } = require('node:crypto');
const { hashPassword } = require('./password');
const { accountValues } = require('./registration-account');
const { isMainSiteRootAdminUid } = require('./development-integration');
const { RegistrationWhitelistError } = require('./registration-whitelist-identity');

const conflict = (message) =>
  new RegistrationWhitelistError(message, { status: 409, code: 'temp_account_conflict' });
const numberOf = (row) => {
  const match = /^2077(\d{6})$/.exec(String(row.student_id || '').trim());
  return match ? Number(match[1]) : 0;
};

// Existing test accounts may have changed names or have no student number.
// Continue both sequences independently. Even disabled records reserve their numbers.
function nextTempStudent(accounts, roster) {
  const next = accounts.reduce((max, account) => Math.max(max, numberOf(account)), 0) + 1;
  const available = roster
    .map(numberOf)
    .sort((a, b) => a - b)
    .reduce((candidate, reserved) => (candidate === reserved ? candidate + 1 : candidate), next);
  if (available > 999999) throw conflict('2077 测试学号已用完');
  const highest = accounts.reduce((max, row) => {
    const match = /^temp(\d+)$/i.exec(String(row.username || '').trim());
    const serial = match ? BigInt(match[1]) : 0n;
    return serial > max ? serial : max;
  }, 0n);
  const suffix = String(highest + 1n).padStart(2, '0');
  if (suffix.length > 60) throw conflict('测试账号编号已用完');
  return {
    username: `temp${suffix}`,
    studentId: `2077${String(available).padStart(6, '0')}`,
    fullName: `测试账号${suffix}`,
  };
}

function validateTempRequest(type, actorId, body) {
  if (!Number.isSafeInteger(actorId) || actorId < 1)
    throw new RegistrationWhitelistError('需要管理员身份', { status: 403 });
  if (type !== 'student') throw new RegistrationWhitelistError('仅可在本系学生名单创建测试账号');
  if (body?.confirmed !== true || Object.keys(body).some((key) => key !== 'confirmed'))
    throw new RegistrationWhitelistError('请确认创建测试账号，账号资料由系统分配');
}

async function createTempStudent(
  { pool, withWhitelistLock, lockAdminStateAndTarget, createUniqueUserUid },
  type,
  actorId,
  body,
) {
  validateTempRequest(type, actorId, body);
  // The plaintext never enters a query, a directory entry or an error response.
  const initialPassword = randomBytes(18).toString('base64url');
  const passwordHash = hashPassword(initialPassword);
  const account = await withWhitelistLock(pool, async (connection) => {
    // Recheck the administrator after waiting for any concurrent creation.
    await lockAdminStateAndTarget(connection, actorId, actorId);
    const [accounts] = await connection.execute(
      "SELECT username,student_id FROM users WHERE LOWER(username) LIKE 'temp%' OR student_id LIKE '2077%'",
    );
    const [roster] = await connection.execute(
      "SELECT student_id FROM registration_whitelist WHERE student_id LIKE '2077%'",
    );
    const student = nextTempStudent(accounts, roster);
    const uid = await createUniqueUserUid(connection);
    if (isMainSiteRootAdminUid(uid)) throw conflict('账号标识已保留，请重试');
    const values = accountValues(
      { ...student, identityType: 'student', entryYear: '2077', email: null },
      { uid, username: student.username, passwordHash },
    );
    await connection.execute(
      `INSERT INTO users (uid,username,full_name,student_id,email,password_hash,role,identity_type,grade,major,is_admin)
       VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
      values,
    );
    return student;
  }).catch((error) => {
    if (error.code === 'ER_DUP_ENTRY') throw conflict('测试账号编号已被占用，请重试');
    if (error.status === 403)
      throw new RegistrationWhitelistError('管理员权限已失效', { status: 403 });
    throw error;
  });
  return { ...account, initialPassword };
}

module.exports = { nextTempStudent, validateTempRequest, createTempStudent };
