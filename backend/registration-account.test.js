const assert = require('node:assert/strict');
const test = require('node:test');
const {
  matchesLoginIdentity,
  identityOf,
  registrationOptions,
  challengePlan,
  applicationIdentity,
  emailRequest,
  registrationPlan,
  emailEligibility,
  accountFromWhitelist,
  accountValues,
  registrationFailure,
} = require('./registration-account');
const { COMMUNITY_AGREEMENT_VERSION } = require('./registration-guard');
const { hashCode, registrationCodeHash } = require('./verification');

const teacher = Object.freeze({
  identityType: 'teacher',
  fullName: '  测试教师 ',
  department: ' 电子系 ',
  email: ' TEST@EXAMPLE.INVALID ',
  teacherType: 'management',
  role: 'admin',
  isAdmin: true,
  studentId: '2001123456',
  username: ' teacher_42 ',
  password: 'example-password',
  emailCode: ' 123456 ',
  communityAgreementAccepted: true,
  communityAgreementVersion: COMMUNITY_AGREEMENT_VERSION,
  captcha: Object.freeze({ challengeId: 'test', k: 0.4 }),
});
const paused = Object.freeze(registrationOptions({}));
const enabled = Object.freeze(registrationOptions({ registrationChallengeRequired: true }));

test('registration, eligibility and requests derive the same evidence from frozen teacher data', () => {
  const expected = {
    identityType: 'teacher',
    fullName: '测试教师',
    department: '电子系',
    email: 'test@example.invalid',
  };
  const before = structuredClone(teacher);
  const plan = registrationPlan(teacher, paused);
  assert.deepEqual(plan, registrationPlan(teacher, paused));
  assert.deepEqual(plan.value.identity, expected);
  assert.deepEqual(applicationIdentity(teacher), expected);
  assert.deepEqual(emailRequest(teacher).identity, expected);
  assert.equal(plan.value.username, 'teacher_42');
  assert.equal(plan.value.emailCode, '123456');
  assert.equal(plan.value.challenge, null);
  assert.equal(Object.hasOwn(plan.value, 'isAdmin'), false);
  assert.deepEqual(teacher, before);
  ['department', 'fullName', 'email'].forEach((field) => {
    const missing = Object.freeze({ ...teacher, [field]: ' ' });
    assert.throws(() => applicationIdentity(missing), { code: 'whitelist_invalid' });
    assert.throws(() => emailRequest(missing), { code: 'whitelist_invalid' });
    assert.throws(() => registrationPlan(missing, paused), { code: 'whitelist_invalid' });
  });
});

test('registration challenge is an explicit input, independent of user-supplied flags', () => {
  assert.deepEqual(paused, { registrationChallengeRequired: false });
  assert.equal(challengePlan(teacher, paused).body.code, 'registration_challenge_paused');
  assert.equal(challengePlan(teacher, enabled).value.email, teacher.email);
  assert.deepEqual(
    registrationPlan({ ...teacher, registrationChallengeRequired: false }, enabled).value.challenge,
    { email: 'test@example.invalid', answer: teacher.captcha },
  );
  assert.equal(
    registrationPlan({ ...teacher, registrationChallengeRequired: true }, paused).value.challenge,
    null,
  );
});

test('invalid credentials or missing consent cannot produce a signup plan', () => {
  [{ password: 'short' }, { emailCode: '123x56' }, { username: '!' }].forEach((overrides) => {
    const plan = registrationPlan(Object.freeze({ ...teacher, ...overrides }), paused);
    assert.equal(plan.status, 400);
    assert.equal(plan.value, undefined);
  });
  assert.throws(() => registrationPlan({ ...teacher, communityAgreementAccepted: false }, paused), {
    code: 'community_agreement_required',
  });
  assert.throws(() => applicationIdentity({ ...teacher, communityAgreementVersion: 'old' }), {
    code: 'community_agreement_version_mismatch',
  });
});

test('only verified roster fields select the account and never grant management roles', () => {
  const verified = Object.freeze({ ...applicationIdentity(teacher), teacherType: 'management' });
  const credentials = Object.freeze({
    uid: 'qa',
    username: 'fixture',
    passwordHash: 'hashed',
    role: 'admin',
  });
  const values = accountValues(verified, credentials);
  assert.deepEqual(values, [
    'qa',
    'fixture',
    '测试教师',
    null,
    'test@example.invalid',
    'hashed',
    'teacher',
    'teacher',
    null,
    null,
  ]);
  assert.deepEqual(accountValues(verified, credentials), values);
  const record = Object.freeze({
    fullName: '测试',
    studentId: '2024123456',
    email: 'test@example.invalid',
    entryYear: '2024',
  });
  ['student', 'external', 'alumni'].forEach((identityType) => {
    const profile = accountFromWhitelist(Object.freeze({ ...record, identityType }));
    assert.equal(profile.role, 'student');
    assert.equal(profile.grade, identityType === 'alumni' ? null : '2024');
    assert.equal(profile.studentId, identityType === 'alumni' ? null : record.studentId);
    assert.equal(profile.major, identityType === 'student' ? '电子信息科学与技术' : null);
  });
});

test('legacy logins retain their entry and a selected identity cannot override it', () => {
  const legacy = Object.freeze({ role: 'student', identity_type: null, username: 'temp_example' });
  assert.equal(identityOf(legacy), 'student');
  assert.equal(matchesLoginIdentity(legacy, {}), true);
  assert.equal(matchesLoginIdentity(legacy, { identityType: 'student' }), true);
  assert.equal(matchesLoginIdentity(legacy, { teacherLogin: true }), false);
  assert.equal(matchesLoginIdentity({ role: 'teacher' }, { teacherLogin: true }), true);
  assert.equal(matchesLoginIdentity(null, {}), false);
  ['student', 'external', 'teacher', 'alumni'].forEach((identityType) => {
    const row = Object.freeze({ ...legacy, identity_type: identityType });
    assert.equal(matchesLoginIdentity(row, { identityType }), true);
    assert.equal(
      matchesLoginIdentity(row, { identityType: 'student' }),
      identityType === 'student',
    );
    assert.equal(matchesLoginIdentity(row, { teacherLogin: true }), identityType === 'teacher');
  });
});

test('duplicate email, cooldown and private errors are deterministic decisions', () => {
  assert.equal(emailEligibility(Object.freeze({ registered: 1, recent: 1 })).status, 409);
  assert.equal(emailEligibility({ registered: 0, recent: 1 }).status, 429);
  assert.equal(emailEligibility({ registered: 0, recent: 0 }), null);
  assert.deepEqual(registrationFailure({ message: 'SQL details' }, '注册失败'), {
    status: 500,
    body: { message: '注册失败' },
  });
  assert.equal(registrationFailure({ code: 'ER_DUP_ENTRY' }, '注册失败').status, 409);
});

test('email codes are bound to the exact verified roster revision and registration purpose', () => {
  const entry = Object.freeze({ ...applicationIdentity(teacher), id: 11, revision: 2 });
  const code = '123456';
  const digest = registrationCodeHash(entry, code);
  assert.equal(registrationCodeHash(entry, code), digest);
  assert.notEqual(hashCode(entry.email, code), digest);
  [
    { id: 12 },
    { revision: 3 },
    { email: 'other@example.invalid' },
    { identityType: 'external' },
  ].forEach((fields) => {
    assert.notEqual(registrationCodeHash({ ...entry, ...fields }, code), digest);
  });
});

test('only an in-department student registration can carry a training invitation', () => {
  const invitation = Object.freeze({ ...teacher, trainingInvite: 'example-invite' });
  const student = Object.freeze({ ...invitation, identityType: 'student', teacherType: '' });
  const alumni = Object.freeze({
    ...student,
    identityType: 'alumni',
    entryYear: '2001',
    educationLevel: 'master',
  });
  [invitation, alumni, Object.freeze({ ...student, identityType: 'external' })].forEach((body) => {
    assert.equal(emailRequest(body).trainingInvite, undefined);
    assert.equal(registrationPlan(body, paused).value.trainingInvite, undefined);
  });
  assert.equal(emailRequest(student).trainingInvite, student.trainingInvite);
  assert.equal(registrationPlan(student, paused).value.trainingInvite, student.trainingInvite);
});

test('student applicants supply their own department only when external, never admin metadata', () => {
  ['student', 'external'].forEach((identityType) => {
    const payload = Object.freeze({
      ...teacher,
      identityType,
      department: ' 物理系 ',
      entryYear: '2025',
      educationLevel: 'doctor',
    });
    const evidence = applicationIdentity(payload);
    assert.deepEqual(evidence, emailRequest(payload).identity);
    assert.deepEqual(evidence, registrationPlan(payload, paused).value.identity);
    assert.equal(evidence.studentId, payload.studentId);
    assert.equal(evidence.department, identityType === 'external' ? '物理系' : '');
    assert.equal(evidence.entryYear, '');
    assert.equal(evidence.educationLevel, '');
    assert.equal(evidence.teacherType, '');
  });
});

test('external students must supply a department to apply, request a code and register', () => {
  for (const department of [undefined, '  ', '系'.repeat(129), {}]) {
    const payload = Object.freeze({ ...teacher, identityType: 'external', department });
    assert.throws(() => applicationIdentity(payload), /就读院系/);
    assert.throws(() => emailRequest(payload), /就读院系/);
    assert.throws(() => registrationPlan(payload, paused), /就读院系/);
  }
});
