const assert = require('node:assert/strict');
const test = require('node:test');
const { verifyPasswordAsync } = require('./password');
const {
  nextTempStudent,
  validateTempRequest,
  createTempStudent,
} = require('./temp-student-accounts');

test('test student numbers start at 2077000001 and use independent, case-insensitive username allocation', () => {
  assert.deepEqual(nextTempStudent([], []), {
    username: 'temp01',
    studentId: '2077000001',
    fullName: '测试账号01',
  });
  const accounts = Object.freeze([
    Object.freeze({ username: 'temp02', student_id: '2077000101' }),
    Object.freeze({ username: 'TEMP87', student_id: null }),
    Object.freeze({ username: 'renamed', student_id: '2077000104' }),
    Object.freeze({ username: 'temp_test', student_id: '2023012222' }),
  ]);
  const roster = Object.freeze([
    { student_id: '2077000106', identity_type: 'external' },
    { student_id: '2077000105', status: 'disabled' },
    { student_id: '2077000105', source: 'legacy' },
    { student_id: '2077999999', source: 'application' },
  ]);
  const result = nextTempStudent(accounts, roster);
  assert.equal(result.username, 'temp88');
  assert.equal(result.studentId, '2077000107');
  assert.deepEqual(nextTempStudent(accounts, roster), result);
  assert.throws(() => nextTempStudent([{ student_id: '2077999999' }], []), { status: 409 });
  assert.throws(
    () => nextTempStudent([{ student_id: '2077999998' }], [{ student_id: '2077999999' }]),
    { status: 409 },
  );
});

test('the request is restricted to a confirmed department student and cannot set account fields', () => {
  const valid = Object.freeze({ confirmed: true });
  assert.doesNotThrow(() => validateTempRequest('student', 1, valid));
  for (const type of ['external', 'teacher', 'alumni'])
    assert.throws(() => validateTempRequest(type, 1, valid), { status: 400 });
  assert.throws(() => validateTempRequest('student', null, valid), { status: 403 });
  for (const body of [
    null,
    {},
    { confirmed: 'true' },
    { ...valid, role: 'admin' },
    { ...valid, password: 'bad' },
    { ...valid, username: 'temp01' },
  ])
    assert.throws(() => validateTempRequest('student', 1, body), { status: 400 });
});

function fixtures(execute) {
  return {
    pool: {},
    withWhitelistLock: async (_pool, work) => work({ execute }),
    lockAdminStateAndTarget: async (_db, actorId, targetId) => {
      assert.equal(actorId, 1);
      assert.equal(targetId, 1);
    },
    createUniqueUserUid: async () => 'u_temp_fixture',
  };
}

test('only a student password hash reaches storage and the successful response contains no hash', async () => {
  const writes = [];
  const service = fixtures(async (sql, params) => {
    if (sql.startsWith('SELECT')) return [[]];
    assert.match(sql, /^INSERT INTO users/);
    assert.doesNotMatch(sql, /UPDATE|REPLACE|IGNORE/i);
    writes.push(params);
    return [{ affectedRows: 1 }];
  });
  const response = await createTempStudent(service, 'student', 1, { confirmed: true });
  assert.equal(writes.length, 1);
  const [values] = writes;
  assert.deepEqual(values.slice(6), ['student', 'student', '2077', '电子信息科学与技术']);
  assert.equal(values[4], null);
  assert.ok(!values.includes(response.initialPassword));
  assert.ok(response.initialPassword.length >= 20);
  assert.ok(await verifyPasswordAsync(response.initialPassword, values[5]));
  assert.deepEqual(Object.keys(response).sort(), [
    'fullName',
    'initialPassword',
    'studentId',
    'username',
  ]);
});

test('a concurrent reservation or a revoked administrator fails closed without leaking credentials', async () => {
  const service = fixtures(async (sql) => {
    if (sql.startsWith('SELECT')) return [[]];
    throw Object.assign(new Error('internal duplicate details'), { code: 'ER_DUP_ENTRY' });
  });
  const submit = (options) => createTempStudent(options, 'student', 1, { confirmed: true });
  await assert.rejects(submit(service), { status: 409, code: 'temp_account_conflict' });
  await assert.rejects(
    submit({
      ...service,
      lockAdminStateAndTarget: async () => {
        throw Object.assign(new Error('revoked'), { status: 403 });
      },
    }),
    { status: 403 },
  );
});
