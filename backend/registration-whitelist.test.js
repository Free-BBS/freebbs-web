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

function frozen(value) {
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value).map(([name, item]) => [name, frozen(item)]);
  return Object.freeze(
    Array.isArray(value) ? entries.map(([, item]) => item) : Object.fromEntries(entries),
  );
}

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
  const options = frozen({ mode: 'replace', actorId: 51, preview: true, rowNumbers: [2, 6] });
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
  assert.deepEqual(preview.removed, [2]);
  assert.equal(preview.summary.duplicates, 1);
  assert.equal(preview.inserts[0].data.studentId, followup.studentId);
  const commit = frozen({ ...input, preview: false, token: preview.summary.token });
  assert.deepEqual(policy.planImport(commit, existing, current).removed, [2]);
  assert.throws(() => policy.planImport(commit, existing, current.slice(0, 1)), /预检/);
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

test('reviewed previews bind the roster, administrator, mode, review option and matching revisions', () => {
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
  for (const mode of ['append', 'replace']) {
    const options = frozen({ mode, actorId: 51, preview: true, reviewed: true });
    const input = frozen(policy.prepareImport(rows, options));
    const current = frozen(mode === 'append' ? [] : [{ id: 9, revision: 4, claimed_user_id: 18 }]);
    const plan = policy.planImport(input, [pending], current);
    assert.deepEqual(plan, policy.planImport(input, [pending], current));
    assert.deepEqual(plan.removed, []);
    assert.equal(plan.summary.imported, 1);
    assert.equal(plan.summary.activated, 1);
    assert.equal(plan.summary.duplicates, 0);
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
        current,
      );
    assert.deepEqual(confirm().activations, [{ id: 1, existingUser: null }]);
    assert.throws(() => confirm({ token: undefined }), /预检/);
    assert.throws(() => confirm({ actorId: 52 }), /预检/);
    assert.throws(() => confirm({ mode: mode === 'append' ? 'replace' : 'append' }), /预检/);
    assert.throws(() => confirm({ reviewed: false }), /预检/);
    assert.throws(() => confirm({}, [pending], [student]), /预检/);
    assert.throws(() => confirm({}, [{ ...pending, revision: 3 }]), /预检/);
    for (const change of [{ status: 'disabled' }, { status: 'active' }, { claimed_user_id: 7 }]) {
      const records = [{ ...pending, ...change }];
      assert.throws(() => confirm({}, records), /预检/);
      const duplicate = policy.planImport(input, records, current);
      assert.equal(duplicate.summary.duplicates, 1);
      assert.equal(duplicate.summary.activated, 0);
    }
  }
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
    await assert.rejects(
      parseRegistrationWhitelist(populated, type === 'student' ? 'external' : 'student'),
      /名单类别不符/,
    );
  }
});

test('replacement preview retains entries from the first tab even when a later tab has a template name', async () => {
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
      mode: 'replace',
      actorId: 51,
      preview: true,
      rowNumbers,
    });
    const plan = policy.planImport(input, [active], [{ id: active.id, revision: 1 }]);
    assert.deepEqual(plan.removed, []);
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

test('both student lists require all three normalized fields and reject duplicate identifiers', async () => {
  for (const type of ['student', 'external']) {
    const row = [2026000001, ' 张同学 ', ' Student@Example.edu '];
    const { identities } = await parseRegistrationWhitelist(await uploadFixture([row, []]), type);
    assert.deepEqual(identities, [validateIdentity({ ...student, identityType: type })]);
    const invalid = await uploadFixture([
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
    [teacher, ['fullName', 'email', 'teacherType', 'department']],
    [alumni, ['fullName', 'email', 'entryYear', 'educationLevel']],
  ]) {
    for (const key of keys) assert.throws(() => validateIdentity({ ...data, [key]: ' ' }), /缺少/);
  }
  assert.throws(() => validateIdentity({ ...student, identityType: 'invalid' }), /白名单类别/);
  assert.throws(() => validateIdentity({ ...teacher, teacherType: 'admin' }), /教师类别/);
  assert.throws(() => validateIdentity({ ...alumni, entryYear: '2020级' }), /年份/);
  assert.throws(() => validateIdentity({ ...alumni, educationLevel: 'staff' }), /培养阶段/);
  assert.equal(validateIdentity(alumni).studentId, '');
  assert.equal(validateIdentity({ ...alumni, studentId: '012345' }).studentId, '012345');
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
  for (const data of [student, { ...student, identityType: 'external' }, teacher, alumni]) {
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
    assert.match(captured.sql, /identity_type = \? AND email = \? AND full_name = \?/);
    assert.match(captured.sql, /status = 'active' AND active = 1 AND claimed_user_id IS NULL/);
    if (data.studentId) assert.match(captured.sql, /AND student_id = \?/);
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
      assertRegistrationWhitelisted(pool, { ...oldStudent(12), identityType: 'external' }),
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
    async function find(data) {
      const type = data.identityType || 'student';
      const result = await api(`?identityType=${type}&search=${encodeURIComponent(data.email)}`);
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
    const repeated = await api('/v2/import', 'POST', stageSheet);
    assert.equal(repeated.duplicates, 3);
    assert.equal(repeated.imported, 0);
    await api('/v2/import', 'POST', await sheetForNumbers([legacy.studentId, '2026219991']), 409);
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
    await api('/import?mode=replace', 'POST', sample, 409);
    assert.equal((await find(temp)).status, 'active');
    const preview = await api('/v2/import?preview=1', 'POST', sample);
    assert.equal(preview.imported, 1);
    assert.equal(await find(student), undefined);
    await submitWhitelistRequest(pool, { ...student, fullName: '不同姓名' });
    await submitWhitelistRequest(pool, student);
    await submitWhitelistRequest(pool, student);
    assert.equal((await api('?source=application')).total, 2);
    assert.equal((await api('/v2?source=application&status=review')).total, 2);
    assert.equal((await api(`/v2?search=${student.studentId}`)).total, 0);
    await assert.rejects(assertRegistrationWhitelisted(pool, student), /不在可注册白名单/);
    await api('/import', 'POST', sample);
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
      { identityType: 'external' },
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
    const duplicate = await api('/import', 'POST', sample);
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
    await api('?identityType=external', 'POST', { ...student, identityType: 'external' }, 409);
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
    const rowFor = (record) => [record.studentId, record.fullName, record.email];
    const multiSheet = await workbookFixture([
      { name: '本次名单', rows: [rowFor(other(1))] },
      { name: '外系学生白名单', rows: [rowFor(other(5))] },
    ]);
    const retained = await api(`${replace}&preview=1`, 'POST', multiSheet);
    assert.equal(retained.deactivate, 0);
    assert.equal(retained.duplicates, 1);
    assert.equal(retained.imported, 0);
    assert.equal(retained.worksheetName, '本次名单');
    await api(`${replace}&token=${retained.token}`, 'POST', multiSheet);
    assert.equal((await find(other(1))).status, 'active');
    assert.equal(await find(other(5)), undefined);
    const next = await uploadFixture([[other(5).studentId, other(5).fullName, other(5).email]]);
    const impact = await api(`${replace}&preview=1`, 'POST', next);
    assert.equal(impact.deactivate, 1);
    await api(replace, 'POST', next, 409);
    await change(await find(other(2)), 'verify');
    await api(`${replace}&token=${impact.token}`, 'POST', next, 409);
    const current = await api(`${replace}&preview=1`, 'POST', next);
    assert.equal(current.deactivate, 2);
    await api(`${replace}&token=${current.token}`, 'POST', next);
    assert.equal((await find(other(1))).status, 'disabled');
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
    await change(await find(other(1)), 'recheck');
    await assert.rejects(assertRegistrationWhitelisted(pool, other(1)), /不在可注册白名单/);
    await change(await find(other(1)), 'verify');
    await assertRegistrationWhitelisted(pool, other(1));
    const conflictFile = await uploadFixture([
      [other(6).studentId, other(6).fullName, other(6).email],
      [other(7).studentId, other(7).fullName, teacher.email],
    ]);
    const rejected = await api('/import?identityType=external', 'POST', conflictFile, 409);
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
    const facultyUpload = await api('/import?identityType=teacher', 'POST', facultyWorkbook);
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
    const trusted = '/v2/import?identityType=teacher&mode=replace&reviewed=1';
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
  },
);
