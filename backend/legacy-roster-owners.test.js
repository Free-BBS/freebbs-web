const assert = require('node:assert/strict');
const test = require('node:test');
const { planLegacyOwners } = require('./legacy-roster-owners');

const account = Object.freeze({
  id: 11,
  student_id: '2023011234',
  full_name: '示例同学',
  email: 'Student@example.test',
});
const active = { status: 'active', active: 1, revision: 3 };
const legacy = (id, fields = {}) =>
  Object.freeze({
    id,
    identity_type: 'student',
    source: 'legacy',
    revision: 2,
    active: 0,
    status: 'incomplete',
    claimed_user_id: null,
    student_id: account.student_id,
    email: null,
    full_name: null,
    ...fields,
  });

test('existing students own matching untouched entries from 079 and 081 even on the old account schema', () => {
  const rows = Object.freeze([
    legacy(1),
    legacy(2, { student_id: null, email: 'student@example.test' }),
    legacy(3, { ...active, full_name: account.full_name }),
    legacy(4, { status: 'pending', full_name: account.full_name, email: account.email }),
  ]);
  const links = planLegacyOwners(rows, [account]);
  assert.deepEqual(
    links,
    rows.map(({ id, revision }) => ({ id, revision, ownerId: account.id })),
  );
  assert.deepEqual(
    planLegacyOwners(
      rows.map((row) => ({ ...row, claimed_user_id: account.id })),
      [account],
    ),
    [],
  );
});

test('unrelated, reviewed, corrected, disabled and already claimed entries cannot be reclaimed', () => {
  const rows = [
    { source: 'application' },
    { source: 'admin' },
    { identity_type: 'external' },
    { identity_type: 'teacher' },
    { status: 'disabled' },
    { claimed_user_id: 11 },
    { claimed_at: '2026-01-01' },
    { merged_into_id: 7 },
    { reviewed_by: 9 },
    { reviewed_at: '2026-01-01' },
    { revision: 1 },
    { revision: 3 },
    { ...active, revision: 4 },
    { ...active, active: 0 },
    { active: 1 },
  ].map((fields, index) => legacy(index + 1, fields));
  assert.deepEqual(planLegacyOwners(rows, [account]), []);
});

test('name alone, mismatched fields or a different student number never prove a link', () => {
  const rows = [
    { student_id: null, full_name: account.full_name },
    { student_id: null, full_name: '另一位同学', email: account.email },
    { student_id: '2027211234', email: account.email },
    { student_id: '1234', email: account.email },
    { full_name: '另一位同学' },
    { email: 'different@example.test' },
  ].map((fields, index) => legacy(index + 1, fields));
  assert.deepEqual(planLegacyOwners(rows, [account]), []);
});

test('a unique email must be verified on schemas with verification metadata', () => {
  const rows = [legacy(1, { student_id: null, email: 'STUDENT@example.test' })];
  assert.deepEqual(planLegacyOwners(rows, [{ ...account, email_verified_at: null }]), []);
  assert.deepEqual(
    planLegacyOwners(rows, [
      { ...account, email_verified_at: '2026-01-01', identity_type: 'student', role: 'ta' },
    ]),
    [{ id: 1, revision: 2, ownerId: 11 }],
  );
  assert.deepEqual(
    planLegacyOwners(rows, [account, { ...account, id: 12, student_id: '2024011234' }]),
    [],
  );
});

test('only a confirmed student claim can connect a previous enrollment with a distinct mailbox', () => {
  const prior = { student_id: '2019014321', email: 'prior@example.test' };
  const row = legacy(1, prior);
  const claim = legacy(2, { ...prior, ...active, claimed_user_id: 11 });
  assert.deepEqual(planLegacyOwners([row], [account], [claim]), [
    { id: 1, revision: 2, ownerId: 11 },
  ]);
  for (const fields of [
    { status: 'disabled' },
    { active: 0 },
    { merged_into_id: 7 },
    { identity_type: 'external' },
    { full_name: '另一位同学' },
    { email: account.email },
  ]) {
    assert.deepEqual(planLegacyOwners([row], [account], [{ ...claim, ...fields }]), []);
  }
  const conflict = { ...account, id: 12, ...prior };
  assert.deepEqual(planLegacyOwners([row], [account, conflict], [claim], 11), []);
});

test('an email-only row never bridges accounts through a shared number or an old claimed address', () => {
  const rows = [legacy(1, { student_id: null, email: account.email })];
  const sharedNumber = { ...account, id: 12, email: 'another@example.test' };
  const otherClaim = legacy(2, {
    ...active,
    claimed_user_id: 12,
    student_id: '2024015555',
    email: account.email,
  });
  assert.deepEqual(planLegacyOwners(rows, [account, sharedNumber], [], 11), []);
  assert.deepEqual(planLegacyOwners(rows, [account], [otherClaim], 11), []);
});

test('signup scope never suppresses conflicting owners or accepts non-student identities', () => {
  const rows = [legacy(1)];
  for (const fields of [
    { identity_type: 'alumni' },
    { identity_type: 'external' },
    { identity_type: 'teacher' },
    { role: 'teacher' },
    { role: 'enterprise' },
  ]) {
    assert.deepEqual(planLegacyOwners(rows, [{ ...account, ...fields }]), []);
  }
  const other = { ...account, id: 12, email: 'second@example.test' };
  assert.deepEqual(planLegacyOwners(rows, [account, other], [], 11), []);
  assert.deepEqual(
    planLegacyOwners(rows, [account], [legacy(8, { ...active, claimed_user_id: 12 })], 11),
    [],
  );
  assert.deepEqual(planLegacyOwners(rows, [account], [], 12), []);
  assert.deepEqual(planLegacyOwners(rows, [account], [], 11), [
    { id: 1, revision: 2, ownerId: 11 },
  ]);
});
