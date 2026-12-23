const assert = require('node:assert/strict');
const test = require('node:test');
const {
  addAccountStage,
  addStudentStage,
  prepareStudentStage,
  planStudentStage,
} = require('./student-enrollment');
const {
  RegistrationWhitelistError,
  fingerprintIdentity,
} = require('./registration-whitelist-identity');

const row = Object.freeze({
  id: 7,
  revision: 2,
  identity_type: 'student',
  status: 'active',
  active: 1,
  claimed_user_id: 37,
  student_id: '2024010001',
  full_name: '测试同学',
  email: 'test@example.edu',
});
const actorId = 42;
const body = Object.freeze({
  action: 'addStage',
  confirmed: true,
  revision: 2,
  studentId: '2028210001',
});
const owner = Object.freeze({ id: 37, full_name: row.full_name, email: 'TEST@example.edu' });
const users = Object.freeze([owner]);
const target = Object.freeze({ ...row, id: 8, claimed_user_id: null, student_id: body.studentId });
const input = Object.freeze(prepareStudentStage(row, body, actorId));

test('adding a stage requires explicit confirmation and a complete, live, claimed student row', () => {
  const prepare = (entry, changes) => prepareStudentStage(entry, { ...body, ...changes }, actorId);
  assert.throws(() => prepareStudentStage(row, body, null), { status: 403 });
  assert.throws(() => prepare(null), { status: 404 });
  assert.throws(() => prepare(row, { confirmed: 'true' }), { status: 400 });
  assert.throws(() => prepare(row, { revision: 1 }), { status: 409 });
  assert.throws(() => prepare(row, { studentId: row.student_id }), /不同于原学号/);
  assert.throws(() => prepare(row, { studentId: '123' }), /学号/);
  for (const patch of [
    { identity_type: 'teacher' },
    { identity_type: 'alumni' },
    { active: 0 },
    { status: 'disabled' },
    { claimed_user_id: null },
    { merged_into_id: 9 },
    { student_id: '123' },
    { email: '' },
    { full_name: null },
  ])
    assert.throws(() => prepare({ ...row, ...patch }), RegistrationWhitelistError);
});

test('an enrollment plan rejects ambiguous owners, mismatches and reservations even with a matching name', () => {
  const plan = (entries, accounts = users) => planStudentStage(input, accounts, entries);
  assert.throws(() => plan([], []), /账号不存在/);
  assert.throws(() => plan([], [owner, { ...owner, id: 38 }]), /其他账号/);
  assert.throws(() => plan([], [{ ...owner, email: 'other@example.edu' }]), /不一致/);
  assert.throws(() => plan([], [{ ...owner, full_name: '其他人' }]), /不一致/);
  assert.throws(() => plan([target, target]), /多条/);
  for (const patch of [
    { identity_type: 'external' },
    { student_id: '2028310002' },
    { active: 0 },
    { status: 'disabled' },
    { status: 'pending' },
    { claimed_user_id: 37 },
    { claimed_user_id: 38 },
    { merged_into_id: 9 },
    { email: 'other@example.edu' },
    { full_name: null },
  ])
    assert.throws(() => plan([{ ...target, ...patch }]), { status: 409 });
});

test('new stages use only the bound account and the confirmed number, without editing users', async () => {
  const plan = planStudentStage(input, users, []);
  assert.deepEqual(plan, planStudentStage(input, users, []));
  assert.equal(plan.data.entryYear, '2028');
  assert.equal(plan.data.educationLevel, 'master');
  const connection = {
    async execute(sql, params) {
      if (sql.includes('FROM users')) return [users];
      if (sql.includes('FROM registration_whitelist')) return [[]];
      assert.match(sql, /^INSERT INTO registration_whitelist/);
      assert.deepEqual(params, [
        fingerprintIdentity(plan.data),
        'student',
        body.studentId,
        row.full_name,
        row.email,
        '2028',
        'master',
        37,
        actorId,
        actorId,
      ]);
      return [{ affectedRows: 1, insertId: 11 }];
    },
  };
  const forged = {
    ...body,
    identityType: 'teacher',
    fullName: '他人',
    email: 'other@example.edu',
    claimedUserId: 13,
  };
  assert.deepEqual(await addStudentStage(connection, row, forged, actorId), {
    success: true,
    status: 'active',
    id: 11,
    studentId: body.studentId,
  });
});

test('a confirmed external student can claim a single exact row, preserving its recorded stage', async () => {
  const source = Object.freeze({ ...row, identity_type: 'external' });
  const existing = Object.freeze({ ...target, identity_type: 'external', entry_year: '2027' });
  const connection = (affectedRows) => ({
    async execute(sql, params) {
      if (sql.includes('FROM users')) return [users];
      if (sql.includes('FROM registration_whitelist')) return [[existing]];
      assert.match(sql, /^UPDATE registration_whitelist/);
      assert.deepEqual(params, ['2027', 'master', 37, actorId, existing.id, existing.revision]);
      return [{ affectedRows }];
    },
  });
  const result = await addStudentStage(connection(1), source, body, actorId);
  assert.equal(result.id, existing.id);
  await assert.rejects(addStudentStage(connection(0), source, body, actorId), { status: 409 });
});

const legacy = Object.freeze({
  ...target,
  source: 'legacy',
  revision: 2,
  active: 0,
  status: 'pending',
  reviewed_by: null,
  reviewed_at: null,
  claimed_at: null,
});

test('an untouched legacy match is claimed in the same statement as approval', async () => {
  for (const status of ['pending', 'incomplete']) {
    const connection = {
      async execute(sql, params) {
        if (sql.includes('FROM users')) return [users];
        if (sql.includes('FROM registration_whitelist')) return [[{ ...legacy, status }]];
        assert.match(sql, /^UPDATE registration_whitelist/);
        assert.match(sql, /claimed_user_id=\?/);
        assert.match(sql, /source='legacy'/);
        assert.deepEqual(params, ['2028', 'master', owner.id, actorId, legacy.id, legacy.revision]);
        return [{ affectedRows: 1 }];
      },
    };
    assert.equal((await addStudentStage(connection, row, body, actorId)).id, legacy.id);
  }
  for (const patch of [
    { status: 'disabled' },
    { source: 'application' },
    { source: 'admin' },
    { active: 1 },
    { reviewed_by: 1 },
    { reviewed_at: '2026-01-01' },
    { revision: 3 },
    { email: null },
    { full_name: '其他人' },
    { claimed_at: '2026-01-01' },
    { merged_into_id: 9 },
  ])
    assert.throws(() => planStudentStage(input, users, [{ ...legacy, ...patch }]), { status: 409 });
  const external = prepareStudentStage({ ...row, identity_type: 'external' }, body, actorId);
  assert.throws(
    () => planStudentStage(external, users, [{ ...legacy, identity_type: 'external' }]),
    { status: 409 },
  );
});

const account = Object.freeze({
  ...owner,
  identity_type: null,
  role: 'student',
  student_id: row.student_id,
});
const request = Object.freeze({ ...body, revision: 0 });

function accountConnection(user, entries = [], related = [user]) {
  const writes = [];
  return {
    writes,
    async execute(sql, params) {
      if (sql.startsWith('SELECT')) {
        assert.match(sql, /FOR UPDATE$/);
        if (sql.includes('FROM users WHERE id=? FOR UPDATE')) return [user ? [user] : []];
        if (sql.includes('FROM users')) return [related];
        assert.match(sql, /claimed_user_id=\? OR student_id=\? OR email=\?/);
        assert.deepEqual(params, [body.studentId, owner.id, row.student_id, row.email]);
        return [entries];
      }
      assert.match(sql, /^(INSERT INTO|UPDATE) registration_whitelist/);
      writes.push(params);
      return [{ affectedRows: 1, insertId: 100 + writes.length }];
    },
  };
}

test('account-only students acquire their original and new enrollments in order', async () => {
  for (const [role, identity] of [
    ['student', null],
    ['ta', null],
    ['admin', null],
    ['student', 'external'],
  ]) {
    const db = accountConnection({ ...account, role, identity_type: identity });
    const type = identity || 'student';
    const result = await addAccountStage(db, owner.id, type, request, actorId);
    assert.equal(result.id, 102);
    assert.deepEqual(
      db.writes.map((params) => params.slice(1)),
      [
        [
          type,
          row.student_id,
          row.full_name,
          row.email,
          '2024',
          'undergraduate',
          owner.id,
          actorId,
          actorId,
        ],
        [
          type,
          body.studentId,
          row.full_name,
          row.email,
          '2028',
          'master',
          owner.id,
          actorId,
          actorId,
        ],
      ],
    );
  }
  const db = accountConnection(account, [legacy]);
  const result = await addAccountStage(db, owner.id, 'student', request, actorId);
  assert.equal(result.id, legacy.id);
  assert.equal(db.writes[0][2], row.student_id);
  assert.deepEqual(db.writes[1], ['2028', 'master', owner.id, actorId, legacy.id, legacy.revision]);
});

test('stale, incomplete, cross-list and occupied account-only requests write neither stage', async () => {
  const reject = async (db, type = 'student', changes = {}) => {
    await assert.rejects(
      addAccountStage(db, owner.id, type, { ...request, ...changes }, actorId),
      RegistrationWhitelistError,
    );
    assert.deepEqual(db.writes, []);
  };
  await reject(accountConnection(null));
  await reject(accountConnection(account), 'external');
  await reject(accountConnection(account), 'student', { revision: 1 });
  await reject(accountConnection(account), 'student', { confirmed: false });
  await reject(accountConnection(account), 'student', { studentId: row.student_id });
  for (const patch of [
    { role: 'teacher' },
    { role: 'enterprise' },
    { identity_type: 'external' },
    { identity_type: 'alumni' },
    { username: 'temp42', student_id: null },
    { full_name: null },
    { email: null },
  ])
    await reject(accountConnection({ ...account, ...patch }));
  await reject(accountConnection(account, [], [account, { ...account, id: 45 }]));
  for (const entry of [
    row,
    { ...row, claimed_user_id: null },
    { ...target, status: 'disabled' },
    { ...target, identity_type: 'external' },
  ])
    await reject(accountConnection(account, [entry]));
});
