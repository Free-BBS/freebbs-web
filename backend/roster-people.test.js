const assert = require('node:assert/strict');
const test = require('node:test');
const { listQuery } = require('./registration-whitelist-policy');
const { rosterPeople } = require('./roster-people');

const student = Object.freeze({
  id: 1,
  username: 'student1',
  full_name: '学生甲',
  student_id: '2023019988',
  email: 'one@example.test',
  role: 'student',
});
const temp = Object.freeze({
  id: 2,
  username: 'TeMp_demo',
  full_name: '测试用户',
  role: 'student',
});
const record = (id, changes = {}) =>
  Object.freeze({
    id,
    revision: 3,
    identity_type: 'student',
    student_id: student.student_id,
    email: student.email,
    full_name: student.full_name,
    status: 'active',
    source: 'legacy',
    ...changes,
  });
const read = (rows, users = [], query = {}, type = 'student') =>
  rosterPeople(listQuery(type, query), Object.freeze(rows), Object.freeze(users));

test('accounts without roster rows appear once and are searchable by username', () => {
  const users = [
    student,
    temp,
    { ...temp, id: 3, username: 'attempt', full_name: student.full_name },
  ];
  const view = read([], users);
  assert.deepEqual(view.stats, { total: 3, claimed: 3, available: 0 });
  assert.equal(view.entries[0].entryYear, '2023');
  assert.equal(view.entries[0].educationLevel, 'undergraduate');
  assert.equal(view.entries[0].accountOnly, true);
  assert.equal(view.entries[0].id, -1);
  assert.equal(read([], users, { registered: 'no' }).total, 0);
  assert.equal(read([], users, { source: 'whitelist' }).total, 2);
  assert.equal(read([], users, { source: 'temp', search: 'TEMP_' }).entries[0].id, -2);
  assert.equal(read([], users, { search: student.full_name }).total, 2);
});

test('temp prefix takes precedence over whitelist provenance without adding a second person', () => {
  const rows = [
    record(3, { claimed_user_id: 1 }),
    record(4, { claimed_user_id: 1, student_id: '2027219988' }),
  ];
  const users = [{ ...student, username: 'temp12' }];
  const result = read(rows, users, { source: 'temp', year: '2023' });
  assert.equal(result.total, 1);
  assert.equal(result.entries[0].studentId, student.student_id);
  assert.equal(result.entries[0].stages.length, 2);
  assert.ok(result.entries[0].stages.every((entry) => entry.source === 'temp'));
  assert.equal(read(rows, users, { source: 'whitelist' }).total, 0);
  assert.equal(read(rows, users, { category: 'master', year: '2023' }).total, 0);
});

test('compatible old places share one person before signup and retain all underlying records', () => {
  const rows = [
    record(1, { full_name: null }),
    record(2, { email: null }),
    record(3, { student_id: null }),
  ];
  const view = read(rows);
  assert.deepEqual(view.stats, { total: 1, claimed: 0, available: 1 });
  assert.equal(view.entries[0].fullName, student.full_name);
  assert.equal(view.entries[0].email, student.email);
  assert.equal(view.entries[0].stages.length, 3);
  assert.equal(rows[0].full_name, null);
  assert.equal(read(rows, [student]).stats.claimed, 1);
  assert.equal(read(rows, [student]).total, 1);
});

test('same names, reused email, old disabled records, and missing claims do not grant admission', () => {
  const rows = [
    record(1, { status: 'disabled' }),
    record(2, { student_id: '2025211111' }),
    record(3, { student_id: '2025012222', email: 'new@example.test' }),
    record(4, { claimed_user_id: 90 }),
  ];
  const view = read(rows, [student]);
  assert.deepEqual(view.stats, { total: 4, claimed: 1, conflicts: 2, available: 1 });
  assert.equal(read(rows, [student], { registered: 'no' }).total, 1);
  assert.equal(read(rows, [student], { status: 'conflict' }).total, 2);
  assert.equal(read(rows, [student], { registered: 'yes' }).entries[0].status, 'disabled');
  const issue = read([record(7), record(8, { full_name: '学生乙' })]);
  assert.equal(issue.stats.conflicts, 2);
  assert.equal(issue.stats.available, 0);
});

test('staff, alumni and external accounts respect login identity. Requests stay in their own queue', () => {
  const users = [
    { ...temp, id: 3, role: 'teacher', username: 'instructor' },
    { ...temp, id: 4, identity_type: 'alumni', username: 'alum' },
    { ...temp, id: 5, identity_type: 'external', username: 'external' },
  ];
  assert.equal(read([], users).total, 0);
  for (const type of ['external', 'teacher', 'alumni']) {
    const rows = [record(6, { identity_type: type, source: 'application', status: 'pending' })];
    const view = read(rows, users, {}, type);
    assert.equal(view.total, 1);
    assert.equal(view.entries[0].identityType, type);
    assert.equal(view.entries[0].claimed, true);
    const inbox = read(rows, users, { source: 'application', status: 'review' }, type);
    assert.equal(inbox.total, 1);
    assert.equal(inbox.entries[0].id, 6);
    assert.equal(inbox.stats.claimed, 1);
  }
});
