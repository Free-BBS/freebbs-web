// Domain decisions take values only. No SQL, request, environment, clock or randomness.
const { isStudent, validateRegistrationIdentity } = require('./registration-whitelist-identity');
const { isValidUsername, USERNAME_MESSAGE } = require('./username-policy');
const { assertCommunityAgreement } = require('./registration-guard');

function identityOf({ identity_type: type, role }) {
  return type || (role === 'teacher' ? 'teacher' : 'student');
}

function matchesLoginIdentity(row, { teacherLogin, identityType }) {
  if (!row) return false;
  const type = identityOf(row);
  return (
    (teacherLogin !== true || type === 'teacher') &&
    (identityType === undefined || identityType === type)
  );
}

function registrationOptions({ registrationChallengeRequired }) {
  return { registrationChallengeRequired: registrationChallengeRequired === true };
}

function rejection(status, message, code) {
  return { status, body: code ? { message, code } : { message } };
}

function registrationFailure(error, fallback) {
  if (error.code === 'ER_DUP_ENTRY') return rejection(409, '用户名、学号或邮箱已存在');
  return error.status
    ? rejection(error.status, error.message, error.code)
    : rejection(500, fallback);
}

function challengePlan(body, options) {
  if (!options.registrationChallengeRequired) {
    return rejection(409, '注册答题已暂停，请刷新后继续注册', 'registration_challenge_paused');
  }
  return { value: { email: body?.email, type: body?.type } };
}

function applicationIdentity(body) {
  assertCommunityAgreement(body);
  return validateRegistrationIdentity(body);
}

// The training invitation is an optional student grant, never admission evidence.
function admissionInput(identity, { trainingInvite }) {
  return {
    identity,
    trainingInvite: identity.identityType === 'student' ? trainingInvite : undefined,
  };
}

function emailRequest(body = {}) {
  return admissionInput(validateRegistrationIdentity(body), body);
}

function registrationPlan(body = {}, options = registrationOptions({})) {
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const emailCode = String(body.emailCode || '').trim();
  if (!isValidUsername(username)) return rejection(400, USERNAME_MESSAGE);
  if (password.length < 6) return rejection(400, '密码长度至少为 6 位');
  if (!/^\d{6}$/.test(emailCode)) return rejection(400, '请输入 6 位邮箱验证码');
  const identity = applicationIdentity(body);
  return {
    value: {
      username,
      password,
      emailCode,
      ...admissionInput(identity, body),
      challenge: options.registrationChallengeRequired
        ? { email: identity.email, answer: body.captcha }
        : null,
    },
  };
}

function emailEligibility({ registered, recent }) {
  if (registered) return rejection(409, '该邮箱已被注册');
  if (recent) return rejection(429, '发送过于频繁，请稍后再试');
  return null;
}

// Only use the verified database record here, never profile or role fields from a form.
// A historical alumni number is not a current student ID.
function accountFromWhitelist(entry) {
  const { identityType, fullName, email } = entry;
  const student = isStudent(identityType);
  return {
    identityType,
    fullName,
    email,
    studentId: student ? entry.studentId : null,
    grade: student ? entry.entryYear || null : null,
    major: identityType === 'student' ? '电子信息科学与技术' : null,
    role: identityType === 'teacher' ? 'teacher' : 'student',
  };
}

function accountValues(entry, { uid, username, passwordHash }) {
  const { fullName, studentId, email, role, identityType, grade, major } =
    accountFromWhitelist(entry);
  return [
    uid,
    username,
    fullName,
    studentId,
    email,
    passwordHash,
    role,
    identityType,
    grade,
    major,
  ];
}

module.exports = {
  identityOf,
  matchesLoginIdentity,
  registrationOptions,
  challengePlan,
  applicationIdentity,
  emailRequest,
  registrationPlan,
  emailEligibility,
  accountFromWhitelist,
  accountValues,
  registrationFailure,
};
