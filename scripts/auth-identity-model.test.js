const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../public/auth-identity-model');

const registration = (type) =>
  model.fromLocation('register', {
    pathname: '/register',
    search: `?identity=${type}`,
    hash: '#training-invite=course',
  });

const values = Object.freeze({
  'auth-full-name': ' 陈同学 ',
  'auth-student-id': '2026123456',
  'auth-email': ' person@example.org ',
  'auth-department': ' 电子工程系 ',
  'auth-teacher-type': 'management',
  'auth-education-level': 'doctor',
  'auth-entry-year': '2026',
  'auth-username': ' test_student ',
  'auth-password': ' passwd ',
  'auth-password-confirm': ' passwd ',
  'auth-email-code': ' 123456 ',
  'auth-community-agreement': true,
});
const agreementVersion = 'v1';
const consent = { communityAgreementAccepted: true, communityAgreementVersion: agreementVersion };
const student = { studentId: '2026123456' };
const details = {
  student,
  external: student,
  teacher: { department: '电子工程系' },
  alumni: { ...student, educationLevel: 'doctor', entryYear: '2026' },
};

test('identity navigation preserves only the intended identity, return path and invitation', () => {
  const origin = 'https://example.org';
  const next = '/activity/3';
  const state = model.toggleApplication(registration('student'));
  const link = (href) => model.authLink(state, { href, origin, next });
  assert.equal(
    link('/register'),
    '/register?identity=student&request=1&next=%2Factivity%2F3#training-invite=course',
  );
  assert.equal(
    link('/register?identity=teacher'),
    '/register?identity=teacher&request=1&next=%2Factivity%2F3',
  );
  assert.equal(link('/login'), '/login?identity=student&next=%2Factivity%2F3');
  assert.equal(link('https://other.example/login'), 'https://other.example/login');
  assert.equal(registration('constructor').type, 'student');
});

test('legacy teacher login and temporary student login use separate payloads', () => {
  const teacher = model.fromLocation('login', {
    pathname: '/teacher-login',
    search: '?identity=student&request=1',
  });
  const regular = model.fromLocation('login', { pathname: '/login' });
  const credentials = Object.freeze({ identifier: ' temp12 ', password: ' secret ' });
  assert.equal(teacher.requesting, false);
  assert.deepEqual(model.loginBody(regular, credentials, consent), {
    identifier: 'temp12',
    password: ' secret ',
    ...consent,
    identityType: 'student',
  });
  assert.deepEqual(
    model.loginBody(teacher, { ...credentials, newPassword: 'new secret' }, consent),
    {
      identifier: 'temp12',
      password: ' secret ',
      ...consent,
      identityType: 'teacher',
      teacherLogin: true,
      newPassword: 'new secret',
    },
  );
});

for (const [identityType, fields] of Object.entries(details)) {
  test(`${identityType} builds immutable, repeatable plans from only relevant fields`, () => {
    const state = registration(identityType);
    const application = model.toggleApplication(state);
    const identity = { identityType, fullName: '陈同学', email: 'person@example.org', ...fields };
    const invitation = identityType === 'student' ? { trainingInvite: 'course' } : {};
    const send = model.registrationPlan(state, values, { mail: true });
    const apply = model.registrationPlan(application, values, { agreementVersion });
    const register = model.registrationPlan(state, values, { agreementVersion });

    assert.equal(send.path, '/auth/send-email-code');
    assert.deepEqual(send.body, { ...identity, ...invitation });
    assert.equal(apply.path, '/auth/whitelist-request');
    assert.deepEqual(apply.body, { ...identity, ...consent });
    assert.equal(register.path, '/auth/register');
    assert.deepEqual(register.body, {
      ...identity,
      ...invitation,
      ...consent,
      username: 'test_student',
      emailCode: '123456',
      password: ' passwd ',
    });
    assert.deepEqual(model.registrationPlan(state, values, { agreementVersion }), register);
    assert.deepEqual(model.toggleApplication(application), state);
    assert.equal(state.requesting, false);
    for (const obj of [
      state,
      application,
      register,
      register.body,
      register.fields,
      apply.errors,
      model.describe(application).optionalFields[0],
    ]) {
      assert.ok(Object.isFrozen(obj));
    }
  });
}

test('validation uses visible inputs, including all three teacher fields and optional alumni number', () => {
  const teacher = registration('teacher');
  const empty = model.registrationPlan(teacher, {}, { mail: true });
  assert.deepEqual(Object.keys(empty.errors), ['auth-full-name', 'auth-department', 'auth-email']);
  assert.equal(empty.body, undefined);
  const alumni = registration('alumni');
  const invalid = model.registrationPlan(
    alumni,
    { ...values, 'auth-education-level': 'unexpected' },
    { mail: true },
  );
  assert.deepEqual(Object.keys(invalid.errors), ['auth-education-level']);
  const input = { ...values, 'auth-student-id': '', 'auth-community-agreement': false };
  assert.equal(
    Object.hasOwn(model.registrationPlan(alumni, input, { mail: true }).body, 'studentId'),
    false,
  );
  assert.deepEqual(
    Object.keys(model.registrationPlan(model.toggleApplication(alumni), input).errors),
    ['auth-community-agreement'],
  );
  assert.deepEqual(
    Object.keys(model.registrationPlan(registration('external'), input, { mail: true }).errors),
    ['auth-student-id'],
  );
  assert.equal(Object.isFrozen(input), false);
});

test('application never needs a quiz, unrecognized options never disable it', () => {
  const original = registration('teacher');
  const disabled = model.withChallenge(original, false);
  assert.equal(model.registrationStep(original), 'lookup');
  assert.equal(model.registrationStep(original, {}), 'challenge');
  assert.equal(
    model.registrationStep(original, { registrationChallengeRequired: false }),
    'submit',
  );
  assert.equal(model.registrationStep(disabled), 'submit');
  assert.equal(model.registrationStep(model.withChallenge(disabled, true)), 'challenge');
  assert.equal(model.registrationStep(model.toggleApplication(original)), 'apply');
  assert.equal(original.challenge, undefined);
});

test('stale identity failures and mail notices cannot target subsequently edited fields', () => {
  const state = registration('teacher');
  const error = Object.freeze({ status: 403, code: 'registration_not_whitelisted' });
  const feedback = model.registrationError(state, error, values, values);
  assert.deepEqual(feedback.fields, ['auth-full-name', 'auth-department', 'auth-email']);
  assert.match(feedback.hint, /申请加入白名单/);
  const edited = { ...values, 'auth-department': '其他系' };
  const stale = model.registrationError(state, error, values, edited);
  assert.deepEqual(stale.fields, []);
  assert.equal(stale.hint, '');
  assert.match(model.mailStatus(state, values, edited), /重新获取/);
  assert.equal(model.mailStatus(state, values, values, 'sent'), 'sent');
});
