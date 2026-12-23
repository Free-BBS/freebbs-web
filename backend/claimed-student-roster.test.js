const assert = require('node:assert/strict');
const test = require('node:test');
const { fingerprintIdentity } = require('./registration-whitelist-identity');
const { planClaimedStudents } = require('./claimed-student-roster');

function record(id, fields = {}) {
  const row = {
    id,
    revision: 2,
    merged_into_id: null,
    claimed_user_id: 7,
    identity_type: 'student',
    student_id: '2023019999',
    full_name: '示例学生',
    email: 'undergrad@example.test',
    user_student_id: '2023019999',
    user_full_name: '示例学生',
    user_email: 'undergrad@example.test',
    source: 'legacy',
    status: 'active',
    active: 1,
    ...fields,
  };
  const fingerprint = fingerprintIdentity({
    identityType: row.identity_type,
    studentId: row.student_id,
    fullName: row.full_name,
    email: row.email,
  });
  return Object.freeze({ fingerprint, ...row });
}

const missing = { status: 'incomplete', active: 0 };

function applyPlan(rows, plan) {
  return rows.map((row) => {
    const patch = plan.find(({ id }) => id === row.id);
    return !patch
      ? row
      : {
          ...row,
          revision: patch.revision + 1,
          student_id: patch.studentId,
          full_name: patch.fullName,
          email: patch.email,
          department: patch.department || null,
          entry_year: patch.entryYear,
          education_level: patch.educationLevel || null,
          status: patch.status,
          active: patch.active,
          merged_into_id: patch.mergedIntoId,
        };
  });
}

test('three claims for the same enrollment are filled, folded into the complete row and never reopened', () => {
  const rows = Object.freeze([
    record(1, { ...missing, full_name: null }),
    record(2, { ...missing, email: null }),
    record(3),
  ]);
  const plan = planClaimedStudents(rows);
  assert.deepEqual(planClaimedStudents(rows), plan);
  assert.deepEqual(
    plan.map(({ id, mergedIntoId }) => [id, mergedIntoId]),
    [
      [1, 3],
      [2, 3],
      [3, null],
    ],
  );
  const updated = applyPlan(rows, plan);
  updated.forEach((row, index) => {
    assert.equal(row.student_id, '2023019999');
    assert.equal(row.full_name, '示例学生');
    assert.equal(row.email, 'undergrad@example.test');
    assert.equal(row.entry_year, '2023');
    assert.equal(row.education_level, 'undergraduate');
    assert.equal(row.claimed_user_id, 7);
    assert.equal(row.status, 'active');
    assert.equal(row.active, 1);
    assert.equal(row.fingerprint, rows[index].fingerprint);
  });
  assert.deepEqual(planClaimedStudents(updated), []);
});

test('partial claims use the bound account or complementary evidence, never another account with the same name', () => {
  const first = record(1, {
    ...missing,
    student_id: null,
    email: null,
    user_email: ' Account@EXAMPLE.Test ',
  });
  const second = record(2, {
    ...missing,
    claimed_user_id: 8,
    student_id: '2024019999',
    user_student_id: null,
    user_email: null,
    email: null,
  });
  const third = record(3, {
    ...missing,
    claimed_user_id: 8,
    student_id: '2024019999',
    user_student_id: null,
    user_email: null,
    full_name: null,
    email: 'second@example.test',
  });
  const plan = planClaimedStudents([first, second, third]);
  assert.deepEqual(
    plan.map(({ id, studentId, email, mergedIntoId }) => [id, studentId, email, mergedIntoId]),
    [
      [1, '2023019999', 'account@example.test', null],
      [2, '2024019999', 'second@example.test', null],
      [3, '2024019999', 'second@example.test', 2],
    ],
  );
});

test('undergraduate, master and doctoral numbers retain their own enrollment metadata and email', () => {
  const profile = { user_student_id: '2029310011', user_email: 'current@example.test' };
  const rows = [
    record(1, profile),
    record(2, { ...profile, student_id: '2027210011', email: 'master@example.test' }),
    record(3, { ...profile, student_id: '2029310011', email: null, ...missing }),
    record(4, { ...profile, student_id: '2027210011', email: null, ...missing }),
  ];
  const plan = planClaimedStudents(rows);
  assert.deepEqual(
    plan.map(({ id, entryYear, educationLevel, email, mergedIntoId }) => [
      id,
      entryYear,
      educationLevel,
      email,
      mergedIntoId,
    ]),
    [
      [1, '2023', 'undergraduate', 'undergrad@example.test', null],
      [2, '2027', 'master', 'master@example.test', null],
      [4, '2027', 'master', 'master@example.test', 2],
      [3, '2029', 'doctor', 'current@example.test', null],
    ],
  );
  assert.deepEqual(planClaimedStudents(applyPlan(rows, plan)), []);
});

test('manual enrollment overrides automatic inference, and an international number implies no degree', () => {
  const complete = record(3, { entry_year: '2022', education_level: 'master' });
  const alias = record(2, { email: null, ...missing });
  const international = record(4, { identity_type: 'external', student_id: '2023080001' });
  const plan = planClaimedStudents([complete, alias, international]);
  assert.deepEqual(
    plan.map(({ id, entryYear, educationLevel, mergedIntoId }) => [
      id,
      entryYear,
      educationLevel,
      mergedIntoId,
    ]),
    [
      [2, '2022', 'master', 3],
      [4, '2023', '', null],
    ],
  );
});

test('disabled, unclaimed, reviewed, unrelated and already merged records remain untouched', () => {
  const rows = [
    record(1, { status: 'disabled', active: 0 }),
    record(2, { claimed_user_id: null }),
    record(3, { ...missing, reviewed_by: 4 }),
    record(4, { ...missing, reviewed_at: '2026-12-23' }),
    record(5, { identity_type: 'teacher' }),
    record(6, { source: 'admin', status: 'pending', active: 0 }),
    record(7, { merged_into_id: 22 }),
    record(8, { ...missing, source: 'application' }),
    record(9, { active: 0 }),
    record(10, { student_id: 'bad' }),
  ];
  assert.deepEqual(planClaimedStudents(rows), []);
});

test('disagreements never overwrite recorded values or combine two account owners or lists', () => {
  const good = record(1, { entry_year: '2023' });
  for (const fields of [
    { claimed_user_id: 8 },
    { email: 'conflict@example.test' },
    { full_name: '另一个人' },
    { entry_year: '2024' },
    { user_full_name: '另一个人' },
  ]) {
    assert.deepEqual(planClaimedStudents([good, record(2, fields)]), []);
  }
  assert.deepEqual(planClaimedStudents([record(1, { user_email: 'different@example.test' })]), []);
  assert.deepEqual(planClaimedStudents([record(1, { email: null, user_email: null })]), []);
  const otherList = record(2, { identity_type: 'external' });
  const plan = planClaimedStudents([good, otherList]);
  assert.deepEqual(
    plan.map(({ mergedIntoId }) => mergedIntoId),
    [null, null],
  );
});

test('a complete row with matching fingerprint remains primary regardless of input order', () => {
  const current = record(8);
  const historical = record(1, { fingerprint: 'stale' });
  const winner = (rows) =>
    planClaimedStudents(rows).find(({ mergedIntoId }) => mergedIntoId === null).id;
  assert.equal(winner([historical, current]), 8);
  assert.equal(winner([current, historical]), 8);
});

test('a single recorded department survives consolidation, while conflicting departments stay separate', () => {
  const rows = [record(1), record(2, { ...missing, email: null, department: '电子系' })];
  const updated = applyPlan(rows, planClaimedStudents(rows));
  assert.ok(updated.every((row) => row.department === '电子系'));
  assert.deepEqual(planClaimedStudents(updated), []);
  assert.deepEqual(planClaimedStudents([record(1, { department: '物理系' }), rows[1]]), []);
});
