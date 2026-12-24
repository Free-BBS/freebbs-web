const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const mysql = require('mysql2/promise');
const policy = require('./registration-whitelist-policy');
const { validateStoredIdentity } = require('./registration-whitelist-identity');
const { registrationCodeHash } = require('./verification');
const { rosterPeople } = require('./roster-people');
const {
  assertRegistrationWhitelisted,
  claimRegistrationWhitelist,
  createRegistrationWhitelistRouter,
  createWhitelistTemplate,
  fingerprintIdentity,
  submitWhitelistRequest,
  validateIdentity,
  validateRegistrationIdentity,
  ensureRegistrationWhitelistTables,
  parseRegistrationWhitelist,
  validateXlsxArchive,
} = require('./registration-whitelist');

// In-memory upload fixtures exercise the production Excel import interface.
async function workbookFixture(sheets) {
  const workbook = new ExcelJS.Workbook();
  sheets.forEach(({ name, rows, headers = ['学号', '姓名', '邮箱'] }) => {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow(headers);
    sheet.addRows(rows);
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function uploadFixture(rows, headers) {
  return workbookFixture([{ name: '注册白名单', rows, headers }]);
}

const student = { studentId: '2026000001', fullName: '张同学', email: 'student@example.edu' };
const external = { ...student, identityType: 'external', department: '物理系' };
const teacher = {
  identityType: 'teacher',
  fullName: '老师',
  email: 'teacher@example.edu',
  teacherType: 'teaching',
  department: '电子系',
};
const alumni = {
  identityType: 'alumni',
  fullName: '系友',
  email: 'alumni@example.edu',
  entryYear: '2018',
  educationLevel: 'master',
};
const alumniHeaders = ['姓名', '培养阶段', '入学年份'];
const alumniRow = Object.freeze({
  id: 91,
  identity_type: 'alumni',
  full_name: alumni.fullName,
  entry_year: alumni.entryYear,
  education_level: alumni.educationLevel,
  source: 'admin',
  status: 'active',
  revision: 1,
  active: 1,
});

function frozen(value) {
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value).map(([name, item]) => [name, frozen(item)]);
  return Object.freeze(
    Array.isArray(value) ? entries.map(([, item]) => item) : Object.fromEntries(entries),
  );
}

test('external applicants must give a department without changing the original roster or application key', () => {
  const previous = frozen({ ...student, identityType: 'external' });
  const oldKey = crypto.hash(
    'sha256',
    JSON.stringify(['external', student.fullName, student.studentId, student.email]),
  );
  const other = frozen({ ...external, department: '数学系' });
  assert.equal(fingerprintIdentity(previous), oldKey);
  assert.equal(fingerprintIdentity(external), oldKey);
  assert.equal(fingerprintIdentity(other), oldKey);
  const request = policy.prepareApplication(external);
  assert.equal(request.data.department, external.department);
  assert.deepEqual(request.params, [oldKey, policy.applicationFingerprint(previous)]);
  assert.deepEqual(request.params, policy.prepareApplication(other).params);
  assert.throws(() => policy.prepareApplication(previous), /就读院系/);
  assert.throws(() => policy.prepareImport([previous], { identityType: 'external' }), /就读院系/);
  assert.equal(validateStoredIdentity(previous).department, '');
  assert.throws(() => validateStoredIdentity({ ...previous, email: '' }), /邮箱/);
  assert.throws(() => validateStoredIdentity({ ...teacher, department: '' }), /所属院系/);
});

test('only a missing department on an exact external roster match is filled and bound to the code', () => {
  const { identity } = policy.registrationMatch(external);
  const row = frozen({
    id: 54,
    identity_type: 'external',
    student_id: student.studentId,
    full_name: student.fullName,
    email: student.email,
    revision: 1,
    status: 'active',
    active: 1,
    department: null,
  });
  const match = (record, data = identity) => policy.matchedEntry('external', [record], data);
  for (const department of [null, '', '  ']) {
    const original = frozen({ ...row, department });
    const result = match(original);
    assert.equal(result.department, external.department);
    assert.equal(result.backfillDepartment, true);
    assert.equal(original.department, department);
    const changed = match(original, { ...identity, department: '数学系' });
    assert.notEqual(
      registrationCodeHash(result, '123456'),
      registrationCodeHash(changed, '123456'),
    );
  }
  const current = frozen({ ...row, department: external.department });
  assert.equal(match(current).department, external.department);
  assert.equal(match(current).backfillDepartment, undefined);
  for (const changed of [
    { full_name: '不同姓名' },
    { student_id: '2026000002' },
    { email: 'other@example.test' },
    { department: '数学系' },
    { claimed_user_id: 123 },
    { status: 'disabled' },
  ]) {
    assert.throws(() => match({ ...row, ...changed }), /不在可注册白名单/);
  }
  assert.throws(
    () => policy.matchedEntry('external', [row, current], identity),
    /不在可注册白名单/,
  );
  const pending = frozen({ ...row, active: 0, status: 'pending' });
  assert.throws(() => policy.planChange(pending, { action: 'verify', revision: 1 }), /就读院系/);
  const input = policy.prepareImport([external], { identityType: 'external', preview: true });
  assert.equal(policy.planImport(input, [current]).summary.duplicates, 1);
  assert.throws(() => policy.planImport(input, [{ ...row, department: '数学系' }]), /就读院系/);
});

test('alumni contact is required for public submissions but absent from the roster and application key', () => {
  const legacy = frozen({ ...alumni, studentId: '012345' });
  const roster = validateIdentity(legacy);
  assert.equal(roster.email, '');
  assert.equal(roster.studentId, '');
  assert.deepEqual(roster, validateIdentity({ ...legacy, email: {}, studentId: {} }));
  assert.equal(fingerprintIdentity(roster), fingerprintIdentity(legacy));
  const request = policy.prepareApplication(legacy);
  assert.deepEqual(request.data, roster);
  assert.deepEqual(request.params, [
    'alumni',
    alumni.fullName,
    alumni.educationLevel,
    alumni.entryYear,
  ]);
  assert.doesNotMatch(request.where, /email|student_id|fingerprint/);
  const other = frozen({ ...alumni, email: 'other@example.test' });
  assert.deepEqual(request, policy.prepareApplication(other));
  assert.equal(policy.applicationFingerprint(legacy), policy.applicationFingerprint(other));
  assert.equal(validateRegistrationIdentity(legacy).email, alumni.email);
  assert.equal(validateRegistrationIdentity(legacy).studentId, '');
  for (const email of [null, '', '   ', 'bad', `${'x'.repeat(128)}@example.edu`]) {
    assert.throws(() => policy.prepareApplication({ ...alumni, email }), /联系邮箱/);
    assert.throws(() => policy.registrationMatch({ ...alumni, email }), /联系邮箱/);
  }
});

test('alumni admission binds the supplied mailbox to exactly one complete, unclaimed enrollment', () => {
  const legacy = frozen({ ...alumniRow, email: 'retired@example.test', student_id: '1234567' });
  const match = (rows, input = alumni) =>
    policy.matchedEntry('alumni', rows, policy.registrationMatch(input).identity);
  const entry = match([legacy]);
  assert.deepEqual(entry, match([alumniRow]));
  assert.equal(entry.studentId, '');
  assert.equal(entry.email, alumni.email);
  const different = match([legacy], { ...alumni, email: 'other@example.test' });
  assert.notEqual(different.registrationBinding, entry.registrationBinding);
  assert.notEqual(registrationCodeHash(different, '123456'), registrationCodeHash(entry, '123456'));
  const other = { ...alumni, entryYear: '2022' };
  const nextStage = match([{ ...alumniRow, entry_year: other.entryYear }], other);
  assert.notEqual(nextStage.registrationBinding, entry.registrationBinding);
  for (const rows of [
    [legacy, alumniRow],
    [{ ...alumniRow, claimed_user_id: 99 }, alumniRow],
    [{ ...alumniRow, education_level: 'doctor' }],
    [{ ...alumniRow, entry_year: '2022' }],
    [{ ...alumniRow, full_name: '另一位系友' }],
    [{ ...alumniRow, active: 0 }],
  ])
    assert.throws(() => match(rows), /不在可注册白名单/);
});

test('alumni imports and reviews deduplicate full enrollments even with old keys', () => {
  const legacy = frozen({
    ...alumniRow,
    email: 'retired@example.test',
    student_id: '1234567',
    fingerprint: 'old',
  });
  const pending = frozen({
    ...legacy,
    id: 92,
    status: 'pending',
    active: 0,
    source: 'application',
  });
  const prepare = (values) =>
    policy.prepareImport(values, { identityType: 'alumni', preview: true });
  const one = prepare([alumni]);
  for (const row of [
    legacy,
    { ...legacy, claimed_user_id: 12 },
    { ...legacy, status: 'disabled', active: 0 },
  ]) {
    const plan = policy.planImport(one, [pending, row]);
    assert.equal(plan.summary.duplicates, 1);
    assert.equal(plan.summary.imported, 0);
  }
  const next = { ...alumni, entryYear: '2022', educationLevel: 'doctor' };
  const plan = policy.planImport(prepare([alumni, next]), [legacy]);
  assert.equal(plan.summary.duplicates, 1);
  assert.deepEqual(plan.inserts[0].data, validateIdentity(next));
  assert.throws(
    () => policy.planImport(prepare([alumni, { ...alumni, email: 'other@example.test' }]), []),
    /名单存在冲突/,
  );
  const verify = policy.planChange(pending, { action: 'verify', revision: 1 });
  assert.equal(verify.lookup.email, '');
  assert.equal(policy.changeOwner(verify, pending, [pending]), null);
  assert.throws(() => policy.changeOwner(verify, pending, [legacy, pending]), /相同资格已存在/);
  const adopted = policy.planImport(one, [pending]).adoptions[0];
  assert.equal(adopted.data.email, '');
  assert.equal(adopted.data.studentId, '');
});

test('pure teacher application, review and matching decisions leave frozen records unchanged', () => {
  const input = frozen({ ...teacher, teacherType: 'other', role: 'admin' });
  const request = policy.prepareApplication(input);
  assert.deepEqual(request, policy.prepareApplication(input));
  assert.equal(request.status, 'incomplete');
  assert.equal(input.teacherType, 'other');
  assert.ok(!Object.hasOwn(request.data, 'teacherType'));
  const row = frozen({
    id: 9,
    identity_type: 'teacher',
    source: 'application',
    status: 'incomplete',
    revision: 1,
    email: teacher.email,
    full_name: teacher.fullName,
    department: teacher.department,
  });
  const edit = frozen({ action: 'edit', teacherType: 'management', revision: 1 });
  const change = policy.planChange(row, edit);
  assert.deepEqual(change, policy.planChange(row, edit));
  assert.equal(change.data.teacherType, 'management');
  assert.equal(change.status, 'pending');
  assert.equal(row.status, 'incomplete');
  assert.equal(row.teacher_type, undefined);
  assert.equal(policy.changeOwner(change, row, frozen([row])), null);
  assert.throws(() => policy.planChange(row, { action: 'verify', revision: 1 }), /不支持/);
  assert.throws(() => policy.planChange(row, { ...edit, revision: 2 }), /已更新/);
  const pending = frozen({ ...row, status: 'pending', teacher_type: 'management', revision: 2 });
  assert.equal(
    policy.planChange(pending, frozen({ action: 'verify', revision: 2 })).status,
    'active',
  );
  assert.throws(() => policy.matchedEntry('teacher', [pending]), /不在可注册白名单/);
  const verified = frozen({ ...pending, status: 'active', active: 1 });
  assert.equal(policy.matchedEntry('teacher', [verified]).teacherType, 'management');
  assert.throws(() => policy.matchedEntry('teacher', [verified, verified]), /不在可注册白名单/);
  assert.deepEqual(policy.registrationMatch(input).params, [
    'teacher',
    teacher.email,
    teacher.fullName,
    teacher.department,
  ]);
});

test('pure import planning preserves claim history and detects duplicate, stale and conflicting rows', () => {
  const followup = { ...student, email: 'second@example.test', studentId: '2026111000' };
  const identities = frozen([student, followup]);
  const options = frozen({ reviewed: true, actorId: 51, preview: true, rowNumbers: [2, 6] });
  const existing = frozen([
    {
      id: 1,
      source: 'admin',
      identity_type: 'student',
      student_id: student.studentId,
      full_name: student.fullName,
      email: student.email,
      status: 'active',
      claimed_user_id: 17,
    },
    { id: 17, student_id: student.studentId, email: student.email, full_name: student.fullName },
  ]);
  const current = frozen([
    { id: 1, revision: 3 },
    { id: 2, revision: 9 },
  ]);
  const input = frozen(policy.prepareImport(identities, options));
  const preview = policy.planImport(input, existing, current);
  assert.deepEqual(preview, policy.planImport(input, existing, current));
  assert.throws(() => policy.prepareImport(identities, { mode: 'replace' }), /不能覆盖/);
  assert.equal(preview.summary.duplicates, 1);
  assert.equal(preview.inserts[0].data.studentId, followup.studentId);
  const commit = frozen({ ...input, preview: false, token: preview.summary.token });
  assert.equal(policy.planImport(commit, existing).summary.duplicates, 1);
  assert.throws(
    () => policy.planImport(commit, [{ ...existing[0], revision: 12 }, existing[1]]),
    /预检/,
  );
  const collision = frozen([
    ...existing,
    { id: 18, student_id: followup.studentId, email: 'someone@example.test' },
  ]);
  assert.throws(
    () => policy.planImport(input, collision, current),
    (error) => error.errors[0].row === 6,
  );
  assert.throws(
    () =>
      policy.planImport(
        policy.prepareImport(frozen([student, student]), options),
        existing,
        current,
      ),
    (error) => error.errors[0].row === 6 && error.errors[0].message.includes('重复'),
  );
  assert.equal(existing[0].claimed_user_id, 17);
});

test('ordinary and reviewed previews bind the roster, administrator, workbook, review option and matching revisions', () => {
  const pending = frozen({
    id: 1,
    revision: 2,
    source: 'admin',
    status: 'pending',
    identity_type: 'student',
    student_id: student.studentId,
    full_name: student.fullName,
    email: student.email,
  });
  const next = { ...student, studentId: '2026011111', email: 'second@example.edu' };
  const rows = frozen([student, next]);
  for (const reviewed of [false, true]) {
    const options = frozen({
      mode: 'append',
      actorId: 51,
      preview: true,
      reviewed,
      rowNumbers: [2, 3],
      workbookDigest: 'book1',
    });
    const input = frozen(policy.prepareImport(rows, options));
    const plan = policy.planImport(input, [pending]);
    assert.deepEqual(plan, policy.planImport(input, [pending]));
    assert.equal(plan.summary.imported, 1);
    assert.equal(plan.summary.activated, reviewed ? 1 : undefined);
    assert.equal(plan.summary.duplicates, reviewed ? 0 : 1);
    assert.ok(plan.summary.token);
    const confirm = (changes = {}, records = [pending], identities = rows) =>
      policy.planImport(
        policy.prepareImport(identities, {
          ...options,
          preview: false,
          token: plan.summary.token,
          ...changes,
        }),
        records,
      );
    assert.deepEqual(confirm().activations, reviewed ? [{ id: 1, existingUser: null }] : []);
    for (const token of [undefined, '', 'wrong', [plan.summary.token]])
      assert.throws(() => confirm({ token }), /预检/);
    assert.throws(() => confirm({ actorId: 52 }), /预检/);
    assert.throws(() => confirm({ mode: 'replace' }), /不能覆盖/);
    assert.throws(() => confirm({ reviewed: !reviewed }), /预检/);
    assert.throws(() => confirm({ workbookDigest: 'book2' }), /预检/);
    assert.throws(() => confirm({}, [pending], [student]), /预检/);
    assert.throws(() => confirm({}, [{ ...pending, revision: 3 }]), /预检/);
    for (const change of [{ status: 'disabled' }, { status: 'active' }, { claimed_user_id: 7 }]) {
      const records = [{ ...pending, ...change }];
      assert.throws(() => confirm({}, records), /预检/);
      const duplicate = policy.planImport(input, records);
      assert.equal(duplicate.summary.duplicates, 1);
      assert.equal(duplicate.summary.activated, reviewed ? 0 : undefined);
    }
  }
});

test('ordinary append refuses a new repair or changed sibling, but accepts the same rows in another order', () => {
  const input = frozen(
    policy.prepareImport([student], { actorId: 51, preview: true, rowNumbers: [2] }),
  );
  const number = frozen({
    id: 23,
    revision: 3,
    identity_type: 'student',
    source: 'legacy',
    status: 'active',
    active: 1,
    student_id: student.studentId,
  });
  const name = frozen({ ...number, id: 46, full_name: student.fullName });
  const mailbox = frozen({ ...number, id: 57, email: student.email });
  const initial = policy.planImport(input, []);
  const commit = (plan, records) =>
    policy.planImport({ ...input, preview: false, token: plan.summary.token }, records);
  assert.equal(initial.summary.imported, 1);
  assert.throws(() => commit(initial, [number]), /重新预检/);
  const preview = policy.planImport(input, [number, name, mailbox]);
  assert.equal(preview.summary.updated, 1);
  const unrelated = { ...number, id: 101, student_id: '2023015599' };
  assert.deepEqual(commit(preview, [mailbox, name, number, unrelated]).updates, preview.updates);
  assert.throws(() => commit(preview, [number, { ...name, revision: 4 }, mailbox]), /重新预检/);
  assert.throws(() => commit(preview, [number, mailbox]), /重新预检/);
  const owner = {
    id: 52,
    student_id: student.studentId,
    email: student.email,
    full_name: student.fullName,
  };
  assert.throws(() => commit(initial, [owner]), /重新预检/);
  assert.throws(
    () => policy.prepareImport([student], { singleEntry: true, rowNumbers: [2] }),
    /单条录入/,
  );
});

test('ordinary alumni append binds physical grouping and existing group assignment', () => {
  const stages = [alumni, { ...alumni, educationLevel: 'doctor', entryYear: '2021' }];
  const input = policy.prepareImport(stages, {
    identityType: 'alumni',
    actorId: 51,
    rowNumbers: [2, 2],
    preview: true,
  });
  const row = frozen({ ...alumniRow, alumni_group_id: 71 });
  const { summary } = policy.planImport(input, [row]);
  const commit = { ...input, preview: false, token: summary.token };
  assert.equal(policy.planImport(commit, [row]).summary.imported, 1);
  assert.throws(() => policy.planImport({ ...commit, rowNumbers: [2, 3] }, [row]), /重新预检/);
  assert.throws(() => policy.planImport(commit, [{ ...row, alumni_group_id: 72 }]), /重新预检/);
});

test('direct activation needs an explicit admin option and a complete eligible roster', () => {
  const options = { actorId: 51, reviewed: true, preview: true };
  const forged = { ...student, reviewed: true, status: 'active', active: 1, reviewedBy: 51 };
  assert.equal(policy.prepareApplication(forged).status, 'pending');
  assert.equal(policy.prepareImport([forged], { actorId: 51 }).reviewed, false);
  assert.throws(() => policy.prepareImport([student], { reviewed: true }), /管理员/);
  assert.throws(() => policy.prepareImport([student], { ...options, reviewed: '1' }), /核实选项/);
  for (const identityType of ['external', 'alumni']) {
    assert.throws(
      () => policy.prepareImport([student], { ...options, identityType }),
      /本系学生和教师/,
    );
  }
  assert.throws(() => policy.prepareImport([{ ...student, studentId: '' }], options), /学号/);
  const faculty = { ...options, identityType: 'teacher' };
  assert.throws(() => policy.prepareImport([{ ...teacher, teacherType: '' }], faculty), /教师类别/);
  const input = policy.prepareImport([teacher], faculty);
  const row = {
    id: 2,
    identity_type: 'teacher',
    source: 'admin',
    status: 'pending',
    full_name: teacher.fullName,
    email: teacher.email,
    department: teacher.department,
    teacher_type: 'management',
  };
  assert.throws(() => policy.planImport(input, [row]), /其他类别/);
  const request = { ...row, source: 'application', status: 'incomplete', teacher_type: null };
  assert.equal(policy.planImport(input, [request]).adoptions[0].application, request.id);
  assert.equal(policy.planImport(input, [{ ...request, full_name: '其他人' }]).adoptions.length, 0);
});

test('immutable filters, sorting, pagination and counts keep list totals separate', () => {
  const filters = frozen({
    status: 'review',
    registered: 'no',
    year: '2025',
    category: 'doctor',
    search: '张%',
    page: '3',
    pageSize: '20',
    order: 'desc',
  });
  const query = policy.listQuery('student', filters);
  assert.deepEqual(query, policy.listQuery('student', filters));
  assert.equal(query.offset, 40);
  assert.equal(query.order, -1);
  assert.equal(query.status, 'review');
  assert.equal(query.search, '张%');
  const records = frozen(
    Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      student_id: String(2025311000 + i),
      identity_type: 'student',
      source: 'admin',
      status: 'pending',
      full_name: i < 2 ? '张%示例' : '张示例',
    })),
  );
  const payload = rosterPeople(query, records, []);
  assert.equal(payload.total, 2);
  assert.equal(payload.stats.total, 10);
  assert.equal(payload.entries.length, 0);
  assert.equal(rosterPeople({ ...query, offset: 0 }, records, []).entries[0].id, 2);
  assert.equal(filters.page, '3');
  assert.throws(() => policy.listQuery('teacher', { category: 'doctor' }), /无效/);
});

test('per-list templates have blank text inputs, a separate guide, and round-trip examples', async () => {
  for (const type of ['student', 'external', 'teacher', 'alumni']) {
    const buffer = await createWhitelistTemplate(type);
    validateXlsxArchive(buffer);
    await assert.rejects(parseRegistrationWhitelist(buffer, type), /没有白名单记录/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.worksheets[0];
    assert.equal(sheet.views[0].state, 'frozen');
    assert.equal(sheet.getColumn(2).numFmt, '@');
    sheet.addRow(workbook.getWorksheet('填写说明').getRow(7).values);
    const populated = Buffer.from(await workbook.xlsx.writeBuffer());
    const { identities } = await parseRegistrationWhitelist(populated, type);
    assert.equal(identities.length, 1);
    assert.equal(identities[0].identityType, type);
    if (type === 'alumni') {
      assert.deepEqual(sheet.getRow(1).values.slice(1), alumniHeaders);
      assert.equal(identities[0].email, '');
      assert.equal(identities[0].studentId, '');
      assert.match(workbook.getWorksheet('填写说明').getCell('A8').value, /相同顺序/);
    }
    if (type === 'external') {
      assert.equal(sheet.getCell('D1').value, '就读院系');
      assert.match(
        workbook.getWorksheet('填写说明').getCell('A2').value,
        /必填项为姓名、学号、清华邮箱、就读院系。/,
      );
      assert.equal(identities[0].department, '物理系');
      assert.equal(identities[0].entryYear, '2026');
      assert.equal(identities[0].educationLevel, 'master');
    }
    await assert.rejects(
      parseRegistrationWhitelist(populated, type === 'student' ? 'external' : 'student'),
      /名单类别不符/,
    );
  }
});

test('alumni workbooks pair histories by position, retaining source rows and ignoring retired columns', async () => {
  const rows = [
    ['示例甲', '本科生、 硕士生', '2018、2022'],
    ['示例乙', '本科生\n硕士生', '2019\r\n2023'],
    ['示例甲', '博士生', '2025'],
    ['示例丙', '本科, 硕士，博士', '2013，2017, 2020'],
  ];
  const { identities, rowNumbers } = await parseRegistrationWhitelist(
    await uploadFixture(rows, alumniHeaders),
    'alumni',
  );
  assert.deepEqual(rowNumbers, [2, 2, 3, 3, 4, 5, 5, 5]);
  assert.deepEqual(
    identities.map((data) => [data.fullName, data.educationLevel, data.entryYear]),
    [
      ['示例甲', 'undergraduate', '2018'],
      ['示例甲', 'master', '2022'],
      ['示例乙', 'undergraduate', '2019'],
      ['示例乙', 'master', '2023'],
      ['示例甲', 'doctor', '2025'],
      ['示例丙', 'undergraduate', '2013'],
      ['示例丙', 'master', '2017'],
      ['示例丙', 'doctor', '2020'],
    ],
  );
  const options = { rowNumbers, identityType: 'alumni', mode: 'replace', preview: true };
  assert.throws(() => policy.prepareImport(identities, options), /不能覆盖/);
  const legacy = await uploadFixture(
    [[alumni.fullName, { formula: '1+1' }, '硕士生', alumni.entryYear, '012345']],
    ['在校姓名', '长期邮箱', '培养阶段', '入学或离系年份', '原学号'],
  );
  assert.deepEqual((await parseRegistrationWhitelist(legacy, 'alumni')).identities, [
    validateIdentity(alumni),
  ]);
});

test('alumni workbooks reject uneven, empty, duplicate or invalid histories at their source row', async () => {
  const invalidRows = [
    ['示例甲', '本科生、硕士生', '2018'],
    ['示例乙', '本科生、、硕士生', '2018、2020、2022'],
    ['示例丙', '本科生、硕士生', '2018、'],
    ['示例丁', '本科生、硕士生', '2018、2022'],
    ['示例丁', '本科生', '2018'],
    ['示例戊', '硕士生, 硕士', '2018、2018'],
    ['示例己', '本科生、博士生', '2018、202x'],
    ['示例庚', '本科生\n硕士生', '2018\n'],
  ];
  const workbook = await uploadFixture(invalidRows, alumniHeaders);
  await assert.rejects(parseRegistrationWhitelist(workbook, 'alumni'), (error) => {
    assert.deepEqual(
      error.errors.map((issue) => issue.row),
      [2, 3, 4, 6, 7, 8, 9],
    );
    assert.match(error.errors[0].message, /一一对应/);
    assert.match(error.errors[3].message, /重复/);
    return true;
  });
  const data = ['示例', `${'本科,'.repeat(5000)}本科`, `${'2018,'.repeat(5000)}2018`];
  const large = await uploadFixture([data, data], alumniHeaders);
  await assert.rejects(parseRegistrationWhitelist(large, 'alumni'), /拆分后最多 10000 条/);
});

test('append preview retains entries from the first tab even when a later tab has a template name', async () => {
  const current = {
    name: '本次名单',
    rows: [[student.studentId, student.fullName, student.email]],
  };
  const active = {
    id: 1,
    identity_type: 'student',
    student_id: student.studentId,
    full_name: student.fullName,
    email: student.email,
    status: 'active',
  };
  for (const name of ['本系学生白名单', '注册白名单']) {
    const old = { name, rows: [['2026000002', '李同学', 'old@example.edu']] };
    const { identities, rowNumbers } = await parseRegistrationWhitelist(
      await workbookFixture([current, old]),
    );
    const input = policy.prepareImport(identities, {
      mode: 'append',
      actorId: 51,
      preview: true,
      rowNumbers,
    });
    const plan = policy.planImport(input, [active], [{ id: active.id, revision: 1 }]);
    assert.equal(plan.summary.deactivate, 0);
    assert.equal(plan.summary.duplicates, 1);
    assert.equal(plan.summary.imported, 0);
  }
});

test('a later matching template cannot bypass category, header or data checks on the first tab', async () => {
  const valid = {
    name: '本系学生白名单',
    rows: [[student.studentId, student.fullName, student.email]],
  };
  for (const [first, error] of [
    [{ ...valid, name: '外系学生白名单' }, /名单类别不符/],
    [{ name: '填写说明', headers: ['邮箱'], rows: [] }, /缺少必填表头/],
    [{ name: '本次名单', rows: [] }, /没有白名单记录/],
  ]) {
    await assert.rejects(parseRegistrationWhitelist(await workbookFixture([first, valid])), error);
  }
});

test('supports prefixed legacy Excel files without allowing partial records', async () => {
  const buffer = await fs.readFile(
    path.join(__dirname, 'assets', 'registration-whitelist-template.xlsx'),
  );
  validateXlsxArchive(buffer);
  const archive = await JSZip.loadAsync(buffer);
  const sheet = await archive.file('xl/worksheets/sheet1.xml').async('string');
  archive.file(
    'xl/worksheets/sheet1.xml',
    sheet.replace(
      /<x:c r="C2"[^>]*\/>/,
      '<x:c r="C2" t="inlineStr"><x:is><x:t>template@example.edu</x:t></x:is></x:c>',
    ),
  );
  await assert.rejects(
    parseRegistrationWhitelist(
      await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    ),
    (error) => error.errors[0].row === 2 && /姓名、学号/.test(error.errors[0].message),
  );
});

test('external imports require a department and still accept the previous header', async () => {
  const row = [student.studentId, student.fullName, student.email];
  await assert.rejects(
    parseRegistrationWhitelist(await uploadFixture([row]), 'external'),
    /缺少必填表头“就读院系”/,
  );
  const headers = ['学号', '姓名', '邮箱', '所属院系'];
  const incomplete = await uploadFixture([[...row, '  ']], headers);
  await assert.rejects(parseRegistrationWhitelist(incomplete, 'external'), (error) => {
    assert.deepEqual(error.errors, [{ row: 2, message: '缺少就读院系' }]);
    return true;
  });
  const populated = await uploadFixture([[...row, ' 物理系 ']], headers);
  const { identities } = await parseRegistrationWhitelist(populated, 'external');
  assert.deepEqual(identities, [validateIdentity(external)]);
});

test('both student lists require the three common fields and reject duplicate identifiers', async () => {
  for (const type of ['student', 'external']) {
    const upload = (rows) =>
      type === 'student'
        ? uploadFixture(rows)
        : uploadFixture(
            rows.map((cells) => (cells.length ? [...cells, external.department] : [])),
            ['学号', '姓名', '邮箱', '就读院系'],
          );
    const row = [2026000001, ' 张同学 ', ' Student@Example.edu '];
    const { identities } = await parseRegistrationWhitelist(await upload([row, []]), type);
    assert.deepEqual(identities, [validateIdentity(type === 'student' ? student : external)]);
    const invalid = await upload([
      row,
      ['', '张同学', 'other@example.edu'],
      ['2026000002', '  ', 'other@example.edu'],
      ['2026000003', '李同学', ''],
      [2026000001, '李同学', 'other@example.edu'],
      ['2026000004', '赵同学', 'student@example.edu'],
    ]);
    await assert.rejects(parseRegistrationWhitelist(invalid, type), (error) => {
      assert.deepEqual(
        error.errors.map((issue) => issue.row),
        [3, 4, 5, 6, 7],
      );
      return true;
    });
    await assert.rejects(
      parseRegistrationWhitelist(await uploadFixture([['student@example.edu']], ['邮箱']), type),
      /缺少必填表头/,
    );
  }
});

test('pre-existing student fingerprints are stable, other lists require their own verified evidence', () => {
  const legacy = crypto
    .createHash('sha256')
    .update(JSON.stringify(['2026000001', '张同学', 'student@example.edu']))
    .digest('hex');
  assert.equal(fingerprintIdentity(student), legacy);
  assert.notEqual(fingerprintIdentity({ ...student, identityType: 'external' }), legacy);
  for (const [data, keys] of [
    [student, ['fullName', 'studentId', 'email']],
    [external, ['fullName', 'studentId', 'email', 'department']],
    [teacher, ['fullName', 'email', 'teacherType', 'department']],
    [alumni, ['fullName', 'entryYear', 'educationLevel']],
  ]) {
    for (const key of keys) assert.throws(() => validateIdentity({ ...data, [key]: ' ' }), /缺少/);
  }
  assert.throws(() => validateIdentity({ ...student, identityType: 'invalid' }), /白名单类别/);
  assert.throws(() => validateIdentity({ ...teacher, teacherType: 'admin' }), /教师类别/);
  assert.throws(() => validateIdentity({ ...alumni, entryYear: '2020级' }), /年份/);
  assert.throws(() => validateIdentity({ ...alumni, educationLevel: 'staff' }), /培养阶段/);
  assert.equal(validateIdentity(alumni).studentId, '');
  assert.equal(validateIdentity({ ...alumni, studentId: '012345' }).studentId, '');
});
test('public teacher identity checks name, department and work email only, category is administrative', () => {
  const { identityType, fullName, email, department } = teacher;
  for (const field of ['fullName', 'department', 'email'])
    assert.throws(() => validateRegistrationIdentity({ ...teacher, [field]: ' ' }), /缺少/);
  const evidence = { identityType, fullName, department, email };
  for (const teacherType of [undefined, 'management', 'other', 'anything', { role: 'admin' }]) {
    const posted = { ...evidence, email: ' TEACHER@example.edu ', teacherType, role: 'admin' };
    assert.deepEqual(validateRegistrationIdentity(posted), evidence);
  }
  assert.throws(() => validateIdentity(evidence), /教师类别/);
  assert.throws(() => validateRegistrationIdentity({ ...teacher, email: 'teacher' }), /邮箱格式/);
  assert.deepEqual(validateRegistrationIdentity(student), validateIdentity(student));
});

test('accepts 128-character email addresses and rejects 129 before they exceed account storage', async () => {
  const longestEmail = `${'a'.repeat(60)}@${'b'.repeat(63)}.edu`;
  assert.equal(longestEmail.length, 128);
  const { identities } = await parseRegistrationWhitelist(
    await uploadFixture([[student.studentId, student.fullName, longestEmail]]),
  );
  assert.equal(identities[0].email, longestEmail);
  await assert.rejects(
    parseRegistrationWhitelist(
      await uploadFixture([[student.studentId, student.fullName, `a${longestEmail}`]]),
    ),
    (error) => {
      assert.equal(error.status, 400);
      assert.deepEqual(error.errors, [{ row: 2, message: '邮箱格式不正确或超过 128 个字符' }]);
      return true;
    },
  );
});

test('rejects every import when any row has invalid fields, formulas, dates, or empty restrictions', async () => {
  const buffer = await uploadFixture(
    [
      ['2026000001', '正确', 'valid@example.edu'],
      ['1900000000'],
      [null, { formula: '"张同学"', result: '张同学' }],
      [null, new Date('2026-01-01T00:00:00Z')],
      [null, ' ', null, '只有备注'],
      [null, null, 'invalid'],
    ],
    ['学号', '姓名', '邮箱', '备注'],
  );
  await assert.rejects(parseRegistrationWhitelist(buffer), (error) => {
    assert.equal(error.status, 400);
    assert.deepEqual(
      error.errors.map((item) => item.row),
      [3, 4, 5, 6, 7],
    );
    assert.match(error.message, /未导入任何记录/);
    return true;
  });
});

test('rejects unrecognized, duplicate, and formula headers with a useful client error', async () => {
  for (const headers of [['备注'], ['学号', 'student_id'], ['学号', '邮相']]) {
    await assert.rejects(
      parseRegistrationWhitelist(await uploadFixture([['2026000001']], headers)),
      (error) => error.status === 400,
    );
  }
  await assert.rejects(
    parseRegistrationWhitelist(
      await uploadFixture([['2026000001']], [{ formula: '"学号"', result: '学号' }]),
    ),
    (error) => error.status === 400,
  );
});

test('rejects excess rows and zip archives with invalid or oversized expansion metadata', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('注册白名单');
  sheet.addRow(['邮箱']);
  sheet.getCell('A10002').value = 'last@example.edu';
  await assert.rejects(
    parseRegistrationWhitelist(Buffer.from(await workbook.xlsx.writeBuffer())),
    /最多 10000 行/,
  );
  const valid = await uploadFixture([['2026000001']]);
  for (const invalid of [Buffer.from('not excel'), Buffer.alloc(5 * 1024 * 1024 + 1)]) {
    assert.throws(() => validateXlsxArchive(invalid));
  }
  const corrupt = Buffer.from(valid);
  const end = corrupt.length - 22;
  const central = corrupt.readUInt32LE(end + 16);
  corrupt.writeUInt32LE(25 * 1024 * 1024, central + 24);
  assert.throws(() => validateXlsxArchive(corrupt), /解压后过大/);
  const dishonest = Buffer.from(valid);
  dishonest.writeUInt32LE(1, central + 24);
  assert.throws(() => validateXlsxArchive(dishonest), /有效的 Excel/);
});

test('strict eligibility queries use one active unclaimed row with all matching identity fields', async () => {
  for (const data of [student, external, teacher, alumni]) {
    let captured;
    const db = {
      execute: async (sql, params) => {
        captured = { sql, params };
        return [[]];
      },
    };
    await assert.rejects(
      assertRegistrationWhitelisted(db, data),
      (err) => err.status === 403 && err.code === 'registration_not_whitelisted',
    );
    assert.equal(captured.params[0], data.identityType || 'student');
    if (data.identityType === 'alumni') {
      assert.deepEqual(captured.params, [
        'alumni',
        data.fullName,
        data.educationLevel,
        data.entryYear,
      ]);
      assert.match(
        captured.sql,
        /full_name = BINARY \? AND education_level = \? AND entry_year = \?/,
      );
      assert.doesNotMatch(captured.sql, /email|student_id/);
      assert.match(captured.sql, /claimed_user_id IS NOT NULL/);
      continue;
    }
    assert.match(captured.sql, /identity_type = \? AND email = \? AND full_name = \?/);
    assert.match(captured.sql, /status = 'active' AND active = 1 AND claimed_user_id IS NULL/);
    if (data.studentId) assert.match(captured.sql, /AND student_id = \?/);
    if (data.identityType === 'external') {
      assert.match(
        captured.sql,
        /NULLIF\(TRIM\(department\), ''\) IS NULL OR TRIM\(department\) = \?/,
      );
      assert.deepEqual(captured.params, [
        'external',
        data.email,
        data.fullName,
        data.studentId,
        data.department,
      ]);
    }
    if (data.teacherType) {
      assert.match(captured.sql, /department = \? AND teacher_type IN/);
      assert.deepEqual(captured.params, [
        'teacher',
        teacher.email,
        teacher.fullName,
        teacher.department,
      ]);
    }
    if (data.educationLevel) assert.match(captured.sql, /education_level = \? AND entry_year = \?/);
  }
});
test('all admin whitelist endpoints authenticate before accessing files or database', async (context) => {
  const app = express();
  app.use(
    '/whitelist',
    createRegistrationWhitelistRouter({
      pool: { execute: async () => assert.fail('unauthorized request touched database') },
      requireAdmin: async (request, response) => {
        response.status(403).json({ message: '需要管理员权限' });
        return null;
      },
    }),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => {
    server.once('listening', resolve);
  });
  context.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}/whitelist`;
  for (const [method, suffix] of [
    ['GET', ''],
    ['GET', '/template'],
    ['POST', '/import'],
    ['POST', ''],
    ['PATCH', '/1'],
    ['DELETE', '/1'],
    ['GET', '/v2'],
    ['GET', '/v2/template'],
    ['POST', '/v2/import'],
    ['POST', '/v2'],
    ['PATCH', '/v2/1'],
  ]) {
    assert.equal((await fetch(`${base}${suffix}`, { method })).status, 403);
  }
});

test(
  'MySQL transactions preserve claims, roll back imports, and serialize registrations',
  {
    skip: !process.env.FREEBBS_TEST_MYSQL_SOCKET && process.env.WHITELIST_TEST_MYSQL !== '1',
  },
  async (context) => {
    const { isolatedMysqlConfig, assertIsolatedMysql } = require('./test-helpers/isolated-mysql');
    const isolated = Boolean(process.env.FREEBBS_TEST_MYSQL_SOCKET);
    const database = `freebbs_whitelist_test_${crypto.randomBytes(6).toString('hex')}`;
    const config = isolated
      ? { ...isolatedMysqlConfig('WHITELIST_TEST_MYSQL_SOCKET'), connectionLimit: 4 }
      : {
          host: '127.0.0.1',
          port: 3306,
          user: 'root',
          password: '',
          connectionLimit: 4,
        };
    const control = await mysql.createConnection(config);
    if (isolated) {
      try {
        await assertIsolatedMysql(control);
      } catch (error) {
        await control.end();
        throw error;
      }
    }
    await control.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4`);
    const pool = mysql.createPool({ ...config, database });
    context.after(async () => {
      await pool.end();
      await control.query(`DROP DATABASE ${database}`);
      await control.end();
    });

    await pool.execute(`CREATE TABLE users (id BIGINT UNSIGNED PRIMARY KEY,
      student_id VARCHAR(10), full_name VARCHAR(64), email VARCHAR(255), username VARCHAR(64),
      role VARCHAR(16) DEFAULT 'student', identity_type VARCHAR(16))`);
    const old = await fs.readFile(
      path.join(__dirname, '..', 'database', 'migrations', '025_registration_whitelist.sql'),
      'utf8',
    );
    for (const statement of old.split(';').filter((s) => s.trim())) await pool.query(statement);
    const temp = { studentId: '2025999999', fullName: '已有账号', email: 'temp@example.edu' };
    const legacy = { studentId: '2023019990', fullName: '原同学', email: 'old@example.edu' };
    for (const [id, data] of [
      [88, temp],
      [89, legacy],
    ]) {
      await pool.execute(
        'INSERT INTO users (id,student_id,full_name,email,username) VALUES (?,?,?,?,?)',
        [id, data.studentId, data.fullName, data.email, `temp${id}`],
      );
      const record = id === 88 ? data : { ...data, email: null };
      await pool.execute(
        'INSERT INTO registration_whitelist (fingerprint,student_id,full_name,email,claimed_user_id) VALUES (?,?,?,?,?)',
        [
          fingerprintIdentity(record),
          record.studentId,
          record.fullName,
          record.email,
          id === 88 ? null : id,
        ],
      );
    }
    // One old account, three overlapping imports. One partial row was never linked.
    for (const data of [legacy, { ...legacy, fullName: null }]) {
      await pool.execute(
        'INSERT INTO registration_whitelist (fingerprint,student_id,full_name,email,claimed_user_id) VALUES (?,?,?,?,?)',
        [
          fingerprintIdentity(data),
          data.studentId,
          data.fullName,
          data.email,
          data.fullName ? 89 : null,
        ],
      );
    }
    const oldStudent = (n) => ({
      studentId: `20258888${n}`,
      fullName: '同名同学',
      email: `old-${n}@example.edu`,
    });
    const eligible = [
      oldStudent(10),
      { fullName: '仅姓名' },
      { email: oldStudent(12).email },
      { studentId: oldStudent(13).studentId },
      oldStudent(14),
      { studentId: oldStudent(14).studentId, fullName: oldStudent(14).fullName },
      { email: oldStudent(14).email },
    ];
    const disabled = oldStudent(11);
    const blocked = [
      disabled,
      {},
      { email: 'invalid' },
      { studentId: '1234' },
      oldStudent(16),
      { ...oldStudent(17), studentId: oldStudent(16).studentId },
      oldStudent(18),
      { ...oldStudent(19), email: oldStudent(18).email },
      { studentId: '2025888890', fullName: '不同姓名' },
      { email: 'account@example.edu', fullName: '不同姓名' },
    ];
    await pool.execute(
      'INSERT INTO users (id,student_id,full_name,email,username) VALUES (?,?,?,?,?)',
      [91, '2025888890', '其他账号', 'Account@example.edu', 'account91'],
    );
    const fixtures = [...eligible, ...blocked];
    await pool.query(
      'INSERT INTO registration_whitelist (fingerprint,student_id,full_name,email,active) VALUES ?',
      [
        fixtures.map((data) => [
          fingerprintIdentity(data),
          data.studentId ?? null,
          data.fullName ?? null,
          data.email ?? null,
          data === disabled ? 0 : 1,
        ]),
      ],
    );
    const [originalUsers] = await pool.query('SELECT * FROM users ORDER BY id');
    await ensureRegistrationWhitelistTables(pool);
    const legacyRows = async () => {
      const [rows] = await pool.query(
        `SELECT student_id,full_name,email,status,active,revision FROM registration_whitelist
         WHERE fingerprint IN (?) ORDER BY id`,
        [fixtures.map(fingerprintIdentity)],
      );
      return rows;
    };
    const migrated = await legacyRows();
    assert.deepEqual(
      migrated.slice(0, eligible.length),
      eligible.map((data) => ({
        student_id: data.studentId ?? null,
        full_name: data.fullName ?? null,
        email: data.email ?? null,
        status: 'active',
        active: 1,
        revision: 3,
      })),
    );
    const unchanged = migrated.slice(eligible.length);
    assert.equal(unchanged.length, blocked.length);
    assert.ok(unchanged.every((row) => row.active === 0 && row.revision === 2));
    assert.equal(unchanged[0].status, 'disabled');

    // Simulate an existing 079 installation, including later edits and untrusted submissions.
    const previous = [
      [oldStudent(22), 'legacy', 2, null],
      [oldStudent(23), 'legacy', 3, null],
      [oldStudent(24), 'legacy', 2, 1],
      [oldStudent(25), 'admin', 2, null],
      [oldStudent(26), 'application', 2, null],
      [oldStudent(27), 'legacy', 2, null],
      [{ ...oldStudent(27), identityType: 'external' }, 'admin', 1, null],
    ];
    await pool.query(
      `INSERT INTO registration_whitelist
       (fingerprint,identity_type,student_id,full_name,email,active,status,source,revision,reviewed_by)
       VALUES ?`,
      [
        previous.map(([data, source, revision, reviewer]) => [
          fingerprintIdentity(data),
          data.identityType || 'student',
          data.studentId,
          data.fullName,
          data.email,
          0,
          'pending',
          source,
          revision,
          reviewer,
        ]),
      ],
    );
    await ensureRegistrationWhitelistTables({ getConnection: () => pool.getConnection() });
    assert.deepEqual(await legacyRows(), migrated);
    assert.equal((await assertRegistrationWhitelisted(pool, oldStudent(22))).revision, 3);
    for (const n of [23, 24, 25, 26, 27]) {
      await assert.rejects(assertRegistrationWhitelisted(pool, oldStudent(n)), /不在可注册白名单/);
    }
    for (const data of [
      oldStudent(10),
      oldStudent(12),
      oldStudent(13),
      { ...oldStudent(15), fullName: '仅姓名' },
    ]) {
      const match = await assertRegistrationWhitelisted(pool, data);
      assert.equal(match.studentId, data.studentId);
      assert.equal(match.fullName, data.fullName);
      assert.equal(match.email, data.email);
    }
    const overlap = await assertRegistrationWhitelisted(pool, oldStudent(14));
    assert.equal(overlap.claims.length, 3);
    await assert.rejects(
      assertRegistrationWhitelisted(pool, { ...oldStudent(14), fullName: '其他人' }),
      /冲突/,
    );
    await assert.rejects(
      assertRegistrationWhitelisted(pool, { ...oldStudent(15), fullName: '其他人' }),
      /不在可注册白名单/,
    );
    await assert.rejects(
      assertRegistrationWhitelisted(pool, { ...external, ...oldStudent(12) }),
      /不在可注册白名单/,
    );
    // Preserve the original two-claim baseline for the router tests below.
    await pool.query('DELETE FROM registration_whitelist WHERE fingerprint IN (?)', [
      [...fixtures, ...previous.map(([data]) => data)].map(fingerprintIdentity),
    ]);
    const app = express();
    app.use(
      '/whitelist',
      createRegistrationWhitelistRouter({ pool, requireAdmin: async () => ({ id: 1 }) }),
    );
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => {
      server.once('listening', resolve);
    });
    context.after(
      () =>
        new Promise((resolve) => {
          server.close(resolve);
        }),
    );
    const base = `http://127.0.0.1:${server.address().port}/whitelist`;
    async function api(route = '', method = 'GET', input = undefined, status = 200) {
      const binary = Buffer.isBuffer(input);
      const response = await fetch(base + route, {
        method,
        headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
        body: binary ? input : JSON.stringify(input),
      });
      const result = await response.json();
      assert.equal(response.status, status, route + JSON.stringify(result));
      return result;
    }
    const withQuery = (route, query) => `${route}${route.includes('?') ? '&' : '?'}${query}`;
    async function appendWorkbook(route, file) {
      const { token } = await api(withQuery(route, 'preview=1'), 'POST', file);
      assert.ok(token);
      return api(withQuery(route, `token=${token}`), 'POST', file);
    }
    async function find(data) {
      const type = data.identityType || 'student';
      const search = type === 'alumni' ? data.fullName : data.email;
      const result = await api(`?identityType=${type}&search=${encodeURIComponent(search)}`);
      return result.entries.find((e) => e.fullName === data.fullName);
    }
    async function change(record, action, status = 200, fields = {}) {
      return api(
        `/${record.id}?identityType=${record.identityType}`,
        'PATCH',
        { action, revision: record.revision, ...fields },
        status,
      );
    }

    const before = await api('?registered=yes');
    assert.deepEqual(await api('/v2?identityType=student&registered=yes'), before);
    assert.equal(before.total, 3);
    const accounts = await api('/v2?identityType=student&source=whitelist&registered=yes');
    assert.equal(accounts.total, 1);
    assert.equal(accounts.entries[0].accountOnly, true);
    assert.equal(accounts.entries[0].id, -91);
    assert.equal((await api('/v2?source=temp')).total, 2);
    await change(accounts.entries[0], 'disable', 400);
    assert.equal(before.stats.available, 0);
    assert.equal((await find(temp)).claimed, true);
    const restored = await api('?registered=yes&year=2023&category=undergraduate');
    assert.equal(restored.total, 1);
    assert.equal(restored.stats.total, 3);
    const [originalStage] = restored.entries;
    assert.equal(originalStage.email, legacy.email);
    assert.equal(originalStage.status, 'active');
    assert.equal(originalStage.stages, undefined);
    const [rawClaims] = await pool.execute(
      'SELECT * FROM registration_whitelist WHERE student_id=?',
      [legacy.studentId],
    );
    assert.equal(rawClaims.length, 3);
    assert.equal(rawClaims.filter((r) => r.merged_into_id === originalStage.id).length, 2);
    assert.ok(
      rawClaims.every(
        (r) =>
          r.claimed_user_id === 89 &&
          r.email === legacy.email &&
          r.full_name === legacy.fullName &&
          r.entry_year === '2023' &&
          r.education_level === 'undergraduate',
      ),
    );
    await change(originalStage, 'verify', 409);
    await change(originalStage, 'edit', 409, { ...legacy, fullName: '其他人' });
    await change(
      { ...originalStage, id: rawClaims.find((row) => row.merged_into_id).id },
      'disable',
      404,
    );
    await assert.rejects(assertRegistrationWhitelisted(pool, legacy), /不在可注册白名单/);

    assert.equal((await api('?registered=yes&year=unknown')).total, 0);
    const original = await find(temp);
    await change(original, 'edit', 409, { email: 'change@example.test', entryYear: '2024' });
    await change(original, 'edit', 200, { educationLevel: 'master' });
    const yearList = await api('?registered=yes&year=2025&category=master');
    assert.equal(yearList.total, 1);
    assert.equal(yearList.entries[0].status, 'active');
    assert.equal(yearList.entries[0].claimed, true);
    assert.equal(yearList.entries[0].email, temp.email);
    await change(yearList.entries[0], 'edit', 409, { entryYear: '2021' });
    await assert.rejects(assertRegistrationWhitelisted(pool, temp), /不在可注册白名单/);
    const addStage = (studentId, expected = 200, confirmed = true) =>
      change(originalStage, 'addStage', expected, { studentId, confirmed });
    await addStage('2026219990', 400, false);
    await addStage(temp.studentId, 409);
    await addStage('2026219990');
    await addStage('2026219990', 409);
    await addStage('2028319990');
    await addStage('2024089990');
    const enrolled = await api('?registered=yes&search=2023019990&pageSize=1');
    assert.equal(enrolled.total, 1);
    assert.equal(enrolled.stats.claimed, 3);
    assert.equal(enrolled.entries[0].studentId, legacy.studentId);
    assert.equal(enrolled.entries[0].stages.length, 4);
    assert.equal((await api('?category=doctor')).entries[0].entryYear, '2028');
    assert.equal((await api('?category=master&year=2026')).total, 1);
    const international = await api('?category=international');
    assert.equal(international.entries[0].international, true);
    assert.equal(international.entries[0].educationLevel, '');
    assert.equal(international.entries[0].entryYear, '2024');
    const sheetForNumbers = (numbers) =>
      uploadFixture(numbers.map((id) => [id, legacy.fullName, legacy.email]));
    const stageSheet = await sheetForNumbers([legacy.studentId, '2026219990', '2028319990']);
    const repeated = await appendWorkbook('/v2/import', stageSheet);
    assert.equal(repeated.duplicates, 3);
    assert.equal(repeated.imported, 0);
    await api(
      '/v2/import?preview=1',
      'POST',
      await sheetForNumbers([legacy.studentId, '2026219991']),
      409,
    );
    await api(
      '/v2/import',
      'POST',
      await sheetForNumbers([legacy.studentId, legacy.studentId]),
      400,
    );
    assert.equal((await api('?registered=yes&pageSize=1&page=4')).entries.length, 0);
    await ensureRegistrationWhitelistTables({ getConnection: () => pool.getConnection() });
    assert.deepEqual(await api('?registered=yes&search=2023019990&pageSize=1'), enrolled);
    const sample = await uploadFixture([[student.studentId, student.fullName, student.email]]);
    const template = await fetch(`${base}/v2/template?identityType=teacher`);
    assert.equal(template.status, 200);
    validateXlsxArchive(Buffer.from(await template.arrayBuffer()));
    assert.match(template.headers.get('content-disposition'), /attachment/);
    await api('/import?mode=replace', 'POST', sample, 400);
    assert.equal((await find(temp)).status, 'active');
    const preview = await api('/v2/import?preview=1', 'POST', sample);
    assert.equal(preview.imported, 1);
    assert.ok(preview.token);
    for (const route of [
      '/import',
      '/v2/import',
      '/v2/import?singleEntry=true',
      '/v2/import?token=wrong',
    ])
      await api(route, 'POST', sample, 409);
    assert.equal(await find(student), undefined);
    await submitWhitelistRequest(pool, { ...student, fullName: '不同姓名' });
    await submitWhitelistRequest(pool, student);
    await submitWhitelistRequest(pool, student);
    assert.equal((await api('?source=application')).total, 2);
    assert.equal((await api('/v2?source=application&status=review')).total, 2);
    assert.equal((await api(`/v2?search=${student.studentId}`)).total, 0);
    await assert.rejects(assertRegistrationWhitelisted(pool, student), /不在可注册白名单/);
    // A new application would now be adopted instead of inserting a new row.
    await api(`/v2/import?token=${preview.token}`, 'POST', sample, 409);
    assert.equal((await api('/v2?source=application&status=review')).total, 2);
    await appendWorkbook('/import', sample);
    const pending = await find(student);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.source, 'admin');
    await change(pending, 'verify');
    await change(pending, 'disable', 409);
    await change(await find({ ...student, fullName: '不同姓名' }), 'verify', 409);
    for (const changed of [
      { fullName: '别人' },
      { studentId: '2026000009' },
      { email: 'new@example.edu' },
      { identityType: 'external', department: external.department },
    ]) {
      await assert.rejects(
        assertRegistrationWhitelisted(pool, { ...student, ...changed }),
        /不在可注册白名单/,
      );
    }
    const valid = await assertRegistrationWhitelisted(pool, student);
    assert.equal(valid.id, pending.id);
    assert.equal(valid.revision, pending.revision + 1);
    const first = await pool.getConnection();
    const second = await pool.getConnection();
    try {
      await first.beginTransaction();
      await assertRegistrationWhitelisted(first, student, { lock: true });
      await second.beginTransaction();
      const contested = assert.rejects(
        assertRegistrationWhitelisted(second, student, { lock: true }),
        /不在可注册白名单/,
      );
      await first.execute(
        "INSERT INTO users (id,student_id,full_name,email,username) VALUES (123,?,?,?,'new123')",
        [student.studentId, student.fullName, student.email],
      );
      await claimRegistrationWhitelist(first, student, 123);
      await first.commit();
      await contested;
      await second.rollback();
    } finally {
      first.release();
      second.release();
    }
    assert.equal((await find(student)).claimed, true);
    const duplicate = await appendWorkbook('/import', sample);
    assert.equal(duplicate.duplicates, 1);
    assert.equal((await find(student)).claimed, true);

    for (const data of [teacher, alumni]) {
      await submitWhitelistRequest(pool, data);
      const submitted = await find(data);
      assert.equal(submitted.source, 'application');
      if (data === teacher) {
        assert.equal(submitted.status, 'incomplete');
        assert.equal(submitted.teacherType, '');
        await submitWhitelistRequest(pool, { ...teacher, teacherType: 'other' });
        const requests = await api('?identityType=teacher&status=review&source=application');
        assert.equal(requests.total, 1);
        await change(submitted, 'verify', 409);
        await change(submitted, 'edit', 409, {
          teacherType: 'teaching',
          email: 'another@example.edu',
        });
        await change(submitted, 'edit', 400, { teacherType: '' });
        await change(submitted, 'edit', 200, { teacherType: 'management' });
        assert.equal((await find(teacher)).status, 'pending');
        await assert.rejects(assertRegistrationWhitelisted(pool, teacher), /不在可注册白名单/);
      }
      const complete = await find(data);
      assert.equal(complete.status, 'pending');
      await change(complete, 'verify');
      if (data === teacher) {
        const proof = {
          fullName: teacher.fullName,
          identityType: 'teacher',
          department: teacher.department,
          email: teacher.email,
        };
        assert.equal((await assertRegistrationWhitelisted(pool, proof)).teacherType, 'management');
        assert.equal(
          (await assertRegistrationWhitelisted(pool, teacher)).teacherType,
          'management',
        );
        await assert.rejects(
          assertRegistrationWhitelisted(pool, { ...teacher, fullName: '其他人' }),
          /不在可注册白名单/,
        );
      }
      assert.equal(
        (await assertRegistrationWhitelisted(pool, data)).identityType,
        data.identityType,
      );
      const mismatch = data === teacher ? { department: '其他系' } : { entryYear: '2019' };
      await assert.rejects(
        assertRegistrationWhitelisted(pool, { ...data, ...mismatch }),
        /不在可注册白名单/,
      );
    }
    await api('?identityType=external', 'POST', { ...student, identityType: 'external' }, 400);
    await api('?identityType=external', 'POST', external, 409);
    const other = (i) => ({
      identityType: 'external',
      studentId: `202500000${i}`,
      fullName: `外系${i}`,
      email: `s${i}@example.edu`,
      entryYear: '2025',
      educationLevel: 'doctor',
      department: '物理系',
    });
    for (const i of [3, 1, 4, 2]) await api('/v2?identityType=external', 'POST', other(i));
    const ext = await find(other(1));
    await api(
      `/${ext.id}?identityType=teacher`,
      'PATCH',
      { action: 'verify', revision: ext.revision },
      404,
    );
    await api(`/v2/${ext.id}?identityType=external`, 'PATCH', {
      action: 'verify',
      revision: ext.revision,
    });
    await assert.rejects(
      assertRegistrationWhitelisted(pool, { ...other(1), department: '数学系' }),
      /不在可注册白名单/,
    );
    // Recreate a previously approved row without its department. Only the
    // successful claim may populate it, retaining its original unique key.
    const legacyExternal = await pool.getConnection();
    try {
      await legacyExternal.beginTransaction();
      await legacyExternal.execute('UPDATE registration_whitelist SET department=NULL WHERE id=?', [
        ext.id,
      ]);
      const entry = await assertRegistrationWhitelisted(legacyExternal, other(1));
      assert.equal(entry.department, other(1).department);
      const readClaim = async () => {
        const [[record]] = await legacyExternal.execute(
          'SELECT fingerprint,department,claimed_user_id FROM registration_whitelist WHERE id=?',
          [ext.id],
        );
        return record;
      };
      assert.equal((await readClaim()).department, null);
      await legacyExternal.execute(
        "INSERT INTO users (id,student_id,full_name,email,username,identity_type) VALUES (124,?,?,?,'external124','external')",
        [other(1).studentId, other(1).fullName, other(1).email],
      );
      await claimRegistrationWhitelist(legacyExternal, other(1), 124);
      assert.deepEqual(await readClaim(), {
        fingerprint: fingerprintIdentity(other(1)),
        department: other(1).department,
        claimed_user_id: 124,
      });
    } finally {
      await legacyExternal.rollback();
      legacyExternal.release();
    }
    const filter =
      '?identityType=external&registered=no&year=2025&category=doctor&search=物理&pageSize=2';
    assert.deepEqual(
      (await api(filter)).entries.map((e) => e.studentId),
      [other(1).studentId, other(2).studentId],
    );
    assert.deepEqual(
      (await api(`${filter}&order=desc&page=2`)).entries.map((e) => e.studentId),
      [other(2).studentId, other(1).studentId],
    );
    const active = await api(`${filter}&status=active`);
    assert.deepEqual(active.stats, { total: 4, claimed: 0, available: 1 });
    assert.deepEqual(active.filtered, { total: 1, claimed: 0, available: 1 });
    assert.deepEqual(active.years, ['2025']);
    assert.equal((await api('?search=%25')).total, 0);

    const replace = '/v2/import?identityType=external&mode=replace';
    const headers = ['学号', '姓名', '邮箱', '就读院系'];
    const rowFor = (record) => [record.studentId, record.fullName, record.email, record.department];
    const multiSheet = await workbookFixture([
      { name: '本次名单', headers, rows: [rowFor(other(1))] },
      { name: '外系学生白名单', headers, rows: [rowFor(other(5))] },
    ]);
    const append = '/v2/import?identityType=external&mode=append';
    await api(`${replace}&preview=1`, 'POST', multiSheet, 400);
    const retained = await api(`${append}&preview=1`, 'POST', multiSheet);
    assert.equal(retained.deactivate, 0);
    assert.equal(retained.duplicates, 1);
    assert.equal(retained.imported, 0);
    assert.equal(retained.worksheetName, '本次名单');
    await api(`${append}&token=${retained.token}`, 'POST', multiSheet);
    assert.equal((await find(other(1))).status, 'active');
    assert.equal(await find(other(5)), undefined);
    const next = await uploadFixture([rowFor(other(5))], headers);
    await api(replace, 'POST', next, 400);
    const nextPreview = await api(`${append}&preview=1`, 'POST', next);
    await change(await find(other(2)), 'verify');
    // An unrelated row changed. This workbook's plan is still current.
    await api(`${append}&token=${nextPreview.token}`, 'POST', next);
    assert.equal((await find(other(1))).status, 'active');
    assert.equal((await find(other(2))).status, 'active');
    assert.equal((await find(other(5))).status, 'pending');
    assert.equal((await find(student)).claimed, true);
    assert.equal((await find(teacher)).status, 'active');
    const contestedId = { studentId: temp.studentId, fullName: '同号但姓名冲突' };
    const emailOnly = { email: 'account@example.edu' };
    for (const data of [contestedId, emailOnly]) {
      await pool.execute(
        `INSERT INTO registration_whitelist
         (fingerprint,student_id,full_name,email,status,active,source,revision)
         VALUES (?,?,?,?,'incomplete',0,'legacy',2)`,
        [
          fingerprintIdentity(data),
          data.studentId ?? null,
          data.fullName ?? null,
          data.email ?? null,
        ],
      );
    }
    await ensureRegistrationWhitelistTables({ getConnection: () => pool.getConnection() });
    const conflicts = await api(`?status=conflict&search=${temp.studentId}`);
    assert.equal(conflicts.filtered.conflicts, 1);
    assert.equal(conflicts.filtered.available, 0);
    assert.match(conflicts.entries[0].accountConflict, /学号已有账号/);
    assert.equal((await api(`?registered=no&search=${temp.studentId}`)).total, 0);
    const linked = await api('?registered=yes&search=2025888890');
    assert.equal(linked.total, 1);
    assert.equal(linked.entries[0].fullName, '其他账号');
    assert.equal(linked.entries[0].email, emailOnly.email);
    assert.deepEqual(
      (await pool.query('SELECT * FROM users WHERE id <> 123 ORDER BY id'))[0],
      originalUsers,
    );
    // Only a deliberate per-record action can suspend an existing place.
    await change(await find(other(1)), 'disable');
    await change(await find(other(1)), 'recheck');
    await assert.rejects(assertRegistrationWhitelisted(pool, other(1)), /不在可注册白名单/);
    await change(await find(other(1)), 'verify');
    await assertRegistrationWhitelisted(pool, other(1));
    const conflictFile = await uploadFixture(
      [rowFor(other(6)), rowFor({ ...other(7), email: teacher.email })],
      headers,
    );
    const rejected = await api(
      '/import?identityType=external&preview=1',
      'POST',
      conflictFile,
      409,
    );
    assert.equal(rejected.errors[0].row, 3);
    assert.equal(await find(other(6)), undefined);
    await api(`/${valid.id}`, 'DELETE');
    assert.equal((await find(student)).claimed, true);
    assert.deepEqual(
      (await pool.query('SELECT * FROM users WHERE id <> 123 ORDER BY id'))[0],
      originalUsers,
    );

    // A pending application cannot reserve the credentials needed to fix an
    // existing list entry. The administrator still has to explicitly verify it.
    const draft = other(8);
    const corrected = { ...draft, email: 'corrected@example.edu' };
    await api('?identityType=external', 'POST', draft);
    await submitWhitelistRequest(pool, corrected);
    await change(await find(draft), 'edit', 200, corrected);
    const adminCopy = (await api('?identityType=external&search=corrected&source=admin'))
      .entries[0];
    const publicCopy = (await api('?identityType=external&search=corrected&source=application'))
      .entries[0];
    await change(adminCopy, 'verify');
    await change(publicCopy, 'verify', 409);
    assert.equal((await assertRegistrationWhitelisted(pool, corrected)).id, adminCopy.id);

    // A full roster upload can include a previously registered teacher.
    const registration = await pool.getConnection();
    try {
      await registration.beginTransaction();
      await assertRegistrationWhitelisted(registration, teacher, { lock: true });
      await registration.execute(
        "INSERT INTO users (id,student_id,full_name,email,username,role) VALUES (90,NULL,?,?,?,'teacher')",
        [teacher.fullName, teacher.email, 'teacher90'],
      );
      await claimRegistrationWhitelist(registration, teacher, 90);
      await registration.commit();
    } finally {
      registration.release();
    }
    const externalTeacher = {
      ...teacher,
      fullName: '外系教师',
      email: 'other@example.edu',
      department: '物理系',
    };
    await submitWhitelistRequest(pool, externalTeacher);
    const otherRequest = await find(externalTeacher);
    assert.equal(otherRequest.status, 'incomplete');
    assert.equal(otherRequest.teacherType, '');
    const facultyWorkbook = await uploadFixture(
      [
        [teacher.fullName, teacher.email, teacher.department, '本系管理教师'],
        ['管理教师', 'manager@example.edu', '电子系', '本系管理'],
        ['外系教师', 'other@example.edu', '物理系', '其他院系教师'],
      ],
      ['姓名', '工作邮箱', '所属院系', '教师类别'],
    );
    const facultyUpload = await appendWorkbook('/import?identityType=teacher', facultyWorkbook);
    assert.equal(facultyUpload.duplicates, 1);
    assert.equal(facultyUpload.imported, 2);
    const resumed = await find(externalTeacher);
    assert.equal(resumed.id, otherRequest.id);
    assert.equal(resumed.status, 'pending');
    assert.equal(resumed.teacherType, 'other');
    await change(resumed, 'verify');
    assert.equal((await assertRegistrationWhitelisted(pool, externalTeacher)).teacherType, 'other');
    const direct = { ...teacher, fullName: '课程教师', email: 'tutor@example.edu' };
    await submitWhitelistRequest(pool, direct);
    const directRequest = await find(direct);
    await api('?identityType=teacher', 'POST', { ...direct, teacherType: '' }, 400);
    await api('?identityType=teacher', 'POST', direct);
    assert.equal((await find(direct)).id, directRequest.id);
    assert.equal((await find(direct)).status, 'pending');
    await pool.execute(
      "UPDATE registration_whitelist SET status='active',active=1,teacher_type=NULL WHERE id=?",
      [directRequest.id],
    );
    await assert.rejects(assertRegistrationWhitelisted(pool, direct), /不在可注册白名单/);
    await ensureRegistrationWhitelistTables({ getConnection: () => pool.getConnection() });
    assert.equal((await find(direct)).status, 'incomplete');
    assert.equal((await find(teacher)).claimed, true);
    await assert.rejects(assertRegistrationWhitelisted(pool, teacher), /不在可注册白名单/);

    // Only the explicit Excel option can activate a trusted roster. A JSON record
    // or self-submission cannot opt into approval via form fields or query strings.
    const local = { ...student, studentId: '2026012222', email: 'local@example.edu' };
    const added = { ...student, studentId: '2026013333', email: 'added@example.edu' };
    const forged = { reviewed: true, active: 1, status: 'active', reviewedBy: 42 };
    await api('/v2?reviewed=1', 'POST', { ...local, ...forged });
    assert.equal((await find(local)).status, 'pending');
    const checked = '/v2/import?identityType=student&mode=append&reviewed=1';
    const localFile = await uploadFixture([rowFor(local), rowFor(added)]);
    await api('/v2/import?reviewed=true&preview=1', 'POST', localFile, 400);
    await api('/v2/import?identityType=external&reviewed=1&preview=1', 'POST', localFile, 400);
    await api(checked, 'POST', localFile, 409);
    const checkedPreview = await api(`${checked}&preview=1`, 'POST', localFile);
    assert.equal(checkedPreview.activated, 1);
    assert.equal(checkedPreview.imported, 1);
    assert.equal(checkedPreview.duplicates, 0);
    assert.equal((await find(local)).status, 'pending');
    assert.equal(await find(added), undefined);
    await api(`/v2/import?token=${checkedPreview.token}`, 'POST', localFile, 409);
    const checkedCommit = `${checked}&token=${checkedPreview.token}`;
    const checkedResult = await api(checkedCommit, 'POST', localFile);
    assert.equal(checkedResult.activated, 1);
    assert.equal(checkedResult.imported, 1);
    await api(checkedCommit, 'POST', localFile, 409);
    const assertReviewed = async (identity) => {
      const { id } = await assertRegistrationWhitelisted(pool, identity);
      const [[row]] = await pool.execute(
        'SELECT source, reviewed_by, reviewed_at FROM registration_whitelist WHERE id=?',
        [id],
      );
      assert.equal(row.source, 'admin');
      assert.equal(row.reviewed_by, 1);
      assert.ok(row.reviewed_at);
    };
    await assertReviewed(local);
    await assertReviewed(added);

    const manager = { ...teacher, fullName: '管理教师', email: 'manager@example.edu' };
    const invited = { ...teacher, fullName: '新教师', email: 'invited@example.edu' };
    await submitWhitelistRequest(pool, { ...invited, ...forged });
    const invitation = await find(invited);
    assert.equal(invitation.status, 'incomplete');
    assert.equal(invitation.teacherType, '');
    await change(await find(externalTeacher), 'disable');
    const facultyFile = await uploadFixture(
      [
        [manager.fullName, manager.email, manager.department, '本系管理'],
        [externalTeacher.fullName, externalTeacher.email, externalTeacher.department, '其他系教师'],
        [invited.fullName, invited.email, invited.department, '本系教学'],
      ],
      ['姓名', '工作邮箱', '所属院系', '教师类别'],
    );
    await api('/v2/import?identityType=teacher&mode=replace&reviewed=1', 'POST', facultyFile, 400);
    const trusted = '/v2/import?identityType=teacher&mode=append&reviewed=1';
    const facultyPreview = await api(`${trusted}&preview=1`, 'POST', facultyFile);
    assert.equal(facultyPreview.activated, 1);
    assert.equal(facultyPreview.imported, 1);
    assert.equal(facultyPreview.duplicates, 1);
    assert.equal(facultyPreview.deactivate, 0);
    assert.equal((await find(manager)).status, 'pending');
    await api(`${trusted}&token=${facultyPreview.token}`, 'POST', facultyFile);
    await assertReviewed(manager);
    await assertReviewed(invited);
    assert.equal((await find(invited)).id, invitation.id);
    assert.equal((await find(invited)).teacherType, 'teaching');
    assert.equal((await find(externalTeacher)).status, 'disabled');
    assert.equal((await find(teacher)).claimed, true);
    assert.equal((await find(teacher)).status, 'active');

    // Accounts predating any whitelist row get an independent read-only entry.
    await pool.query(
      `INSERT INTO users (id,student_id,full_name,email,username,role,identity_type) VALUES
       (101,'2023010101','在校同学','stage@example.test','stage101','student',NULL),
       (102,NULL,'测试用户',NULL,'temp102','student',NULL),
       (103,NULL,'教师用户','staff@example.test','staff103','teacher',NULL),
       (104,NULL,'系友用户','alum@example.test','alum104','student','alumni'),
       (105,'2024080105','外系同学','ext@example.test','other105','student','external')`,
    );
    const userSnapshot = async () => (await pool.query('SELECT * FROM users ORDER BY id'))[0];
    const snapshot = await userSnapshot();
    for (const [type, username] of [
      ['student', 'stage101'],
      ['student', 'temp102'],
      ['teacher', 'staff103'],
      ['alumni', 'alum104'],
      ['external', 'other105'],
    ]) {
      const response = await api(`/v2?identityType=${type}&search=${username}&registered=yes`);
      assert.equal(response.total, 1);
      assert.equal(response.entries[0].accountOnly, true);
      assert.equal(response.entries[0].source, username === 'temp102' ? 'temp' : 'account');
    }
    const target = { studentId: '2026210101', fullName: '在校同学', email: 'stage@example.test' };
    await pool.execute(
      `INSERT INTO registration_whitelist
       (fingerprint,student_id,full_name,email,status,active,source,revision)
       VALUES (?,?,?,?,'pending',0,'legacy',2)`,
      [fingerprintIdentity(target), target.studentId, target.fullName, target.email],
    );
    const attach = {
      action: 'addStage',
      revision: 0,
      confirmed: true,
      studentId: target.studentId,
    };
    await api('/v2/-101?identityType=external', 'PATCH', attach, 409);
    await api('/v2/-101?identityType=student', 'PATCH', attach);
    await api('/v2/-101?identityType=student', 'PATCH', attach, 409);
    const one = await api('/v2?search=stage101');
    assert.equal(one.total, 1);
    assert.deepEqual(
      one.entries[0].stages.map(({ studentId }) => studentId),
      [target.studentId, '2023010101'],
    );
    await assert.rejects(assertRegistrationWhitelisted(pool, target), /不在可注册白名单/);
    assert.deepEqual(await userSnapshot(), snapshot);

    // A late legacy row must not turn an ordinary insert into an unconfirmed
    // repair. Check that the entire workbook rolls back and can be previewed again.
    const people = [31, 32].map((n) => ({
      studentId: `20230188${n}`,
      fullName: `预检同学${n}`,
      email: `preview-${n}@example.edu`,
    }));
    const file = await uploadFixture(people.map(rowFor));
    const offer = () => api('/v2/import?identityType=student&preview=1', 'POST', file);
    const confirmOffer = (token, expected = 200) =>
      api(`/v2/import?identityType=student&token=${token}`, 'POST', file, expected);
    const proposed = await offer();
    assert.equal(proposed.imported, 2);
    const fragment = { studentId: people[1].studentId };
    await pool.execute(
      "INSERT INTO registration_whitelist(fingerprint,student_id,source,status,active,revision) VALUES (?,?,'legacy','active',1,3)",
      [fingerprintIdentity(fragment), fragment.studentId],
    );
    const affected = async () =>
      (
        await pool.query(
          'SELECT id,revision,student_id,full_name,email,status FROM registration_whitelist WHERE student_id IN (?) ORDER BY id',
          [people.map((person) => person.studentId)],
        )
      )[0];
    const beforeConfirm = await affected();
    const outdated = await confirmOffer(proposed.token, 409);
    assert.match(outdated.message, /重新预检/);
    assert.deepEqual(await affected(), beforeConfirm);
    const revised = await offer();
    assert.equal(revised.imported, 1);
    assert.equal(revised.updated, 1);
    assert.notEqual(proposed.token, revised.token);
    await pool.execute('UPDATE registration_whitelist SET revision=revision+1 WHERE id=?', [
      beforeConfirm[0].id,
    ]);
    const changed = await affected();
    await confirmOffer(revised.token, 409);
    assert.deepEqual(await affected(), changed);
    const latest = await offer();
    const applied = await confirmOffer(latest.token);
    assert.equal(applied.updated, 1);
    const afterConfirm = await affected();
    assert.equal(afterConfirm.length, 2);
    assert.equal(afterConfirm[0].id, beforeConfirm[0].id);
    assert.equal(afterConfirm[0].email, people[1].email);
    assert.equal(afterConfirm[0].status, 'active');
    assert.equal(afterConfirm[1].status, 'pending');
    await confirmOffer(latest.token, 409);
    assert.deepEqual(await affected(), afterConfirm);

    // Reproduce the update file against pre-upgrade fragments including
    // an incomplete place which was never reactivated by 081.
    const repairs = [41, 42, 43, 44, 45, 46].map((n) => ({
      studentId: `20230188${n}`,
      fullName: `旧名单同学${n}`,
      email: `repair-${n}@example.edu`,
    }));
    const fragments = [
      { studentId: repairs[0].studentId },
      { ...repairs[1], fullName: null },
      { ...repairs[2], email: null },
      { email: repairs[3].email },
      { ...repairs[4], studentId: null },
      { studentId: repairs[5].studentId },
      { ...repairs[5], email: null },
      { email: repairs[5].email },
    ];
    await pool.query(
      `INSERT INTO registration_whitelist(fingerprint,student_id,full_name,email,source,status,active,revision) VALUES ?`,
      [
        fragments.map((part, i) => [
          fingerprintIdentity(part),
          part.studentId ?? null,
          part.fullName ?? null,
          part.email ?? null,
          'legacy',
          i ? 'active' : 'incomplete',
          i ? 1 : 0,
          i ? 3 : 2,
        ]),
      ],
    );
    const readRepairs = async () =>
      (
        await pool.query(
          'SELECT * FROM registration_whitelist WHERE student_id IN (?) OR email IN (?) ORDER BY id',
          [repairs.map((r) => r.studentId), repairs.map((r) => r.email)],
        )
      )[0];
    const oldRows = await readRepairs();
    const repairFile = await uploadFixture(repairs.map(rowFor));
    const repairPreview = await api(`${checked}&preview=1`, 'POST', repairFile);
    assert.equal(repairPreview.updated, repairs.length);
    assert.equal(repairPreview.imported, 0);
    assert.equal(repairPreview.duplicates, 0);
    const bad = await api(
      `${checked}&preview=1`,
      'POST',
      await uploadFixture([
        rowFor(repairs[0]),
        rowFor({ ...repairs[1], email: 'other48@example.edu' }),
        rowFor({ ...repairs[2], fullName: '另一人' }),
      ]),
      409,
    );
    assert.match(bad.errors[0].message, /清华邮箱/);
    assert.match(bad.errors[1].message, /姓名/);
    assert.deepEqual(await readRepairs(), oldRows);
    const committed = await api(`${checked}&token=${repairPreview.token}`, 'POST', repairFile);
    assert.equal(committed.updated, repairs.length);
    const saved = await readRepairs();
    assert.deepEqual(
      saved.map((r) => r.id),
      oldRows.map((r) => r.id),
    );
    assert.equal(saved.filter((r) => !r.merged_into_id).length, repairs.length);
    for (const record of repairs) {
      const place = await assertRegistrationWhitelisted(pool, record);
      assert.equal(place.fullName, record.fullName);
      assert.equal(place.email, record.email);
      assert.equal((await api(`/v2?search=${record.studentId}`)).total, 1);
    }
    const again = await appendWorkbook('/v2/import', repairFile);
    assert.equal(again.duplicates, repairs.length);
    assert.deepEqual(await readRepairs(), saved);
    assert.deepEqual(await userSnapshot(), snapshot);

    // When a legacy record has only a name, an administrator can explicitly
    // select it. An upload must never merge two students by that name alone.
    const chosen = {
      studentId: '2023018847',
      fullName: '仅姓名待补齐同学',
      email: 'manual47@example.test',
    };
    const [partial] = await pool.execute(
      "INSERT INTO registration_whitelist(fingerprint,full_name,source,status,active,revision) VALUES (?,?,'legacy','active',1,3)",
      [fingerprintIdentity({ fullName: chosen.fullName }), chosen.fullName],
    );
    const manual = await api(`/v2/${partial.insertId}?identityType=student`, 'PATCH', {
      ...chosen,
      action: 'edit',
      revision: 3,
    });
    assert.equal(manual.updated, 1);
    assert.equal((await assertRegistrationWhitelisted(pool, chosen)).id, partial.insertId);
    const unreviewedImport = {
      studentId: '2023218848',
      fullName: '旧名单补齐后免审',
      email: 'manual48@example.test',
    };
    const [single] = await pool.execute(
      "INSERT INTO registration_whitelist(fingerprint,student_id,source,status,active,revision) VALUES (?,?,'legacy','incomplete',0,2)",
      [fingerprintIdentity({ studentId: unreviewedImport.studentId }), unreviewedImport.studentId],
    );
    assert.equal((await api('/v2?identityType=student', 'POST', unreviewedImport)).updated, 1);
    assert.equal((await assertRegistrationWhitelisted(pool, unreviewedImport)).id, single.insertId);
    assert.equal((await api('/v2?identityType=student', 'POST', unreviewedImport)).duplicates, 1);

    // The two enrollments share a physical workbook row. A namesake on a
    // separate row must keep an independent registration and claim.
    const alumniName = '双经历同名系友';
    const histories = await uploadFixture(
      [
        [alumniName, '本科生、硕士生', '2014、2018', 'old@example.test', '2014011234'],
        [alumniName, '博士生', '2021', 'other-old@example.test', '2021311234'],
      ],
      [...alumniHeaders, '长期邮箱', '原学号'],
    );
    const uploadHistories = () => appendWorkbook('/v2/import?identityType=alumni', histories);
    const listHistories = () =>
      api(`/v2?identityType=alumni&search=${encodeURIComponent(alumniName)}`);
    const enrollment = (educationLevel, entryYear) => ({
      identityType: 'alumni',
      fullName: alumniName,
      educationLevel,
      entryYear,
      email: 'contact@example.test',
    });
    const undergraduate = enrollment('undergraduate', '2014');
    const master = enrollment('master', '2018');
    const namesake = { ...enrollment('doctor', '2021'), email: 'separate@example.test' };
    assert.equal((await uploadHistories()).imported, 3);
    const importedHistories = await listHistories();
    assert.equal(importedHistories.total, 2);
    const history = importedHistories.entries.find((entry) => entry.stages?.length === 2);
    const separate = importedHistories.entries.find((entry) => !entry.stages);
    assert.equal(separate.educationLevel, 'doctor');
    assert.ok(
      history.stages.every(
        (stage) => stage.status === 'pending' && !stage.email && !stage.studentId,
      ),
    );
    const firstEnrollment = history.stages.find(
      (stage) => stage.educationLevel === 'undergraduate',
    );
    const nextEnrollment = history.stages.find((stage) => stage.educationLevel === 'master');
    await change(firstEnrollment, 'verify');
    assert.equal((await assertRegistrationWhitelisted(pool, undergraduate)).id, firstEnrollment.id);
    await assert.rejects(assertRegistrationWhitelisted(pool, master), { status: 403 });
    await change(nextEnrollment, 'verify');
    await change(separate, 'verify');
    assert.equal((await assertRegistrationWhitelisted(pool, master)).id, nextEnrollment.id);
    for (const mismatch of [enrollment('master', '2014'), enrollment('undergraduate', '2018')])
      await assert.rejects(assertRegistrationWhitelisted(pool, mismatch), { status: 403 });

    const alumniConnection = await pool.getConnection();
    try {
      await alumniConnection.beginTransaction();
      await assertRegistrationWhitelisted(alumniConnection, master, { lock: true });
      await alumniConnection.execute(
        `INSERT INTO users (id,student_id,full_name,email,username,role,identity_type)
         VALUES (106,NULL,?,?,'linked106','student','alumni')`,
        [alumniName, master.email],
      );
      await claimRegistrationWhitelist(alumniConnection, master, 106);
      await alumniConnection.commit();
    } catch (error) {
      await alumniConnection.rollback();
      throw error;
    } finally {
      alumniConnection.release();
    }
    const readEnrollments = async () =>
      (
        await pool.execute(
          `SELECT id,student_id,email,education_level,entry_year,claimed_user_id FROM registration_whitelist
         WHERE identity_type='alumni' AND full_name=? ORDER BY entry_year`,
          [alumniName],
        )
      )[0];
    const linkedEnrollments = await readEnrollments();
    assert.deepEqual(
      linkedEnrollments.map((item) => item.claimed_user_id),
      [106, 106, null],
    );
    assert.ok(linkedEnrollments.every((item) => item.email == null && item.student_id == null));
    const replayHistories = await uploadHistories();
    assert.equal(replayHistories.imported, 0);
    assert.equal(replayHistories.duplicates, 3);
    assert.deepEqual(await readEnrollments(), linkedEnrollments);
    for (const claimedStage of [undergraduate, master])
      await assert.rejects(
        assertRegistrationWhitelisted(pool, {
          ...claimedStage,
          email: 'second-contact@example.test',
        }),
        { status: 403 },
      );
    assert.equal((await assertRegistrationWhitelisted(pool, namesake)).id, separate.id);
    const afterClaim = await listHistories();
    assert.equal(afterClaim.total, 2);
    assert.equal(afterClaim.entries.filter((entry) => entry.claimed).length, 1);
    assert.equal(afterClaim.entries.find((entry) => entry.claimed).stages.length, 2);
  },
);
