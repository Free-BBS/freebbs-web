// Pure whitelist policy. All inputs are values or read-only snapshots; no DB,
// request, Excel, clock or environment is consulted here.
const { hash } = require('node:crypto');
const {
  RegistrationWhitelistError,
  levels,
  staff,
  listType,
  isStudent,
  validateIdentity,
  validateRegistrationIdentity,
  fingerprintIdentity,
} = require('./registration-whitelist-identity');

function entryFromRow(row) {
  return {
    id: row.id,
    revision: Number(row.revision),
    identityType: row.identity_type,
    fullName: row.full_name || '',
    studentId: row.student_id || '',
    email: row.email || '',
    department: row.department || '',
    teacherType: row.teacher_type || '',
    educationLevel: row.education_level || '',
    entryYear: row.entry_year || '',
    claimed: row.claimed_user_id != null,
    claimedAt: row.claimed_at,
    status: row.status,
    source: row.source,
  };
}

function conflict(message) {
  return new RegistrationWhitelistError(message, { status: 409, code: 'whitelist_conflict' });
}

function evidence(identity) {
  if (isStudent(identity.identityType))
    return { clause: 'student_id = ?', values: [identity.studentId] };
  if (identity.identityType === 'teacher') {
    return {
      clause: "department = ? AND teacher_type IN ('management','teaching','other')",
      values: [identity.department],
    };
  }
  const { educationLevel, entryYear, studentId } = identity;
  return studentId
    ? {
        clause: 'education_level = ? AND entry_year = ? AND (student_id IS NULL OR student_id = ?)',
        values: [educationLevel, entryYear, studentId],
      }
    : { clause: 'education_level = ? AND entry_year = ?', values: [educationLevel, entryYear] };
}

function registrationMatch(input) {
  const identity = validateRegistrationIdentity(input);
  const { identityType, email, fullName } = identity;
  const { clause, values } = evidence(identity);
  const exact = `identity_type = ? AND email = ? AND full_name = ? AND ${clause}`;
  const available = "status = 'active' AND active = 1 AND claimed_user_id IS NULL";
  // Only untouched rows restored by migration 081 can use the old template's
  // optional columns. A new roster always requires the full student triple.
  const original = `identity_type = 'student' AND source = 'legacy' AND revision = 3
      AND reviewed_at IS NULL AND reviewed_by IS NULL
      AND (NULLIF(student_id, '') IS NULL OR student_id = ?)
      AND (NULLIF(full_name, '') IS NULL OR full_name = ?)
      AND (NULLIF(email, '') IS NULL OR email = ?)
      AND COALESCE(NULLIF(student_id, ''), NULLIF(full_name, ''), NULLIF(email, '')) IS NOT NULL`;
  const student = identityType === 'student';
  return {
    identityType,
    identity,
    where: `${student ? `((${exact}) OR (${original}))` : exact} AND ${available}`,
    params: [
      identityType,
      email,
      fullName,
      ...values,
      ...(student ? [identity.studentId, fullName, email] : []),
    ],
  };
}

function admissionDenied() {
  throw new RegistrationWhitelistError(
    '该身份不在可注册白名单中，请核对所选身份和预留信息，或提交核实申请',
    {
      status: 403,
      code: 'registration_not_whitelisted',
    },
  );
}

function matchedEntry(type, rows, identity) {
  if (
    !rows.length ||
    rows.some(
      (row) =>
        row.claimed_user_id != null ||
        row.status !== 'active' ||
        !row.active ||
        row.identity_type !== type ||
        (type === 'teacher' && !Object.hasOwn(staff, row.teacher_type)),
    )
  )
    return admissionDenied();
  if (type !== 'student') return rows.length === 1 ? entryFromRow(rows[0]) : admissionDenied();

  const fields = ['studentId', 'fullName', 'email'];
  const entries = rows.map(entryFromRow);
  const masks = entries.map((entry) => fields.filter((key) => entry[key]).join(','));
  // Seven non-empty subsets of the three fields are possible. Reject ambiguous
  // duplicates, and require every populated field on each matched row to agree.
  if (
    new Set(masks).size !== entries.length ||
    masks.includes('') ||
    entries.some(
      (entry, index) =>
        fields.some((key) => entry[key] && entry[key] !== identity[key]) ||
        (fields.some((key) => !entry[key]) &&
          (entry.source !== 'legacy' ||
            entry.revision !== 3 ||
            rows[index].reviewed_by != null ||
            rows[index].reviewed_at != null)),
    )
  )
    return admissionDenied();

  const complete = entries.find((entry) => fields.every((key) => entry[key]));
  if (complete && entries.length === 1) return complete;
  const primary = complete || entries[0];
  const claims = entries.map(({ id, revision }) => ({ id, revision }));
  return {
    ...primary,
    studentId: identity.studentId,
    fullName: identity.fullName,
    email: identity.email,
    claims,
    backfill: !complete,
    registrationBinding: hash('sha256', JSON.stringify([fingerprintIdentity(identity), claims])),
  };
}

// Separate keys stop unreviewed applications from reserving an administrator's
// unique key. They still compete for the same identity when reviewed.
function applicationFingerprint(data) {
  return hash('sha256', `application:${fingerprintIdentity(data)}`);
}

function prepareApplication(input) {
  const data = validateRegistrationIdentity(input);
  const teacher = data.identityType === 'teacher';
  return {
    data,
    status: teacher ? 'incomplete' : 'pending',
    where: teacher
      ? "identity_type='teacher' AND email=? AND full_name=? AND department=?"
      : 'fingerprint IN (?, ?)',
    params: teacher
      ? [data.email, data.fullName, data.department]
      : [fingerprintIdentity(data), applicationFingerprint(data)],
  };
}

// Grouping builds two linear-time indexes without mutating the source snapshot.
// A repeated name alone never identifies an account.
function candidateIndex(records) {
  const emails = Map.groupBy(records, (row) => row.email?.trim().toLowerCase());
  const numbers = Map.groupBy(records, (row) => row.student_id);
  return (data) => [
    ...new Set([
      ...(emails.get(data.email) ?? []),
      ...(data.studentId ? (numbers.get(data.studentId) ?? []) : []),
    ]),
  ];
}

function isUnreviewedApplication(row) {
  return (
    row.source === 'application' &&
    ['pending', 'incomplete'].includes(row.status) &&
    row.claimed_user_id == null
  );
}

function duplicateRecord(data, rows, editing) {
  const key = fingerprintIdentity(data);
  const relevant = rows.filter(
    (row) =>
      row.identity_type &&
      row.id !== editing?.id &&
      !(editing && editing.source !== 'application' && isUnreviewedApplication(row)),
  );
  const matches = relevant.filter((row) => fingerprintIdentity(entryFromRow(row)) === key);
  if (editing && matches.length) throw conflict('相同资格已存在，请核对原记录');
  if (
    data.identityType === 'teacher' &&
    matches.some((row) => row.teacher_type && row.teacher_type !== data.teacherType)
  )
    throw conflict('该教师已登记其他类别，请先核对原记录');
  const exact = new Set(matches);
  if (
    relevant.some(
      (row) =>
        !exact.has(row) &&
        !(
          row.claimed_user_id == null &&
          (row.status === 'disabled' || isUnreviewedApplication(row))
        ),
    )
  )
    throw conflict('学号或邮箱与已有白名单记录冲突，请核对原记录');
  return matches.find((row) => row.source !== 'application') ?? matches.at(-1) ?? null;
}

function sameExistingStudent(data, user) {
  return (
    data.identityType === 'student' &&
    user.student_id === data.studentId &&
    user.full_name?.trim() === data.fullName &&
    user.email?.trim().toLowerCase() === data.email
  );
}

function checkCandidates(data, records, editing = null) {
  const duplicate = duplicateRecord(data, records, editing);
  // Re-importing an existing claim is safe for all types. Auto-linking a new
  // row requires all three local student fields to match the same account.
  const accounts = records.filter(
    (row) => !row.identity_type && duplicate?.claimed_user_id !== row.id,
  );
  if (accounts.some((user) => !sameExistingStudent(data, user)))
    throw conflict('学号或邮箱与已有账号冲突，请核对账号归属');
  const existingUser = accounts.at(-1)?.id ?? null;
  if (editing?.claimed_user_id != null && editing.claimed_user_id !== existingUser)
    throw conflict('补录资料须与先前认领此记录的账号一致');
  if (
    duplicate?.claimed_user_id != null &&
    existingUser != null &&
    duplicate.claimed_user_id !== existingUser
  )
    throw conflict('原记录已绑定其他账号，请核对归属');
  return { duplicate, existingUser };
}

function prepareImport(
  identities,
  {
    identityType = 'student',
    mode = 'append',
    actorId = null,
    preview = false,
    reviewed = false,
    token,
    rowNumbers = [],
  } = {},
) {
  const type = listType(identityType);
  if (!['append', 'replace'].includes(mode))
    throw new RegistrationWhitelistError('导入模式必须为 append 或 replace');
  if (typeof reviewed !== 'boolean') throw new RegistrationWhitelistError('无效的核实选项');
  if (reviewed && !['student', 'teacher'].includes(type))
    throw new RegistrationWhitelistError('只有本系学生和教师名单支持已核实导入');
  if (reviewed && (!Number.isSafeInteger(actorId) || actorId < 1))
    throw new RegistrationWhitelistError('已核实导入需要管理员身份', { status: 403 });
  if (!identities?.length) throw new RegistrationWhitelistError('名单不能为空');
  const values = identities.map((data) => {
    if (data.identityType !== undefined && data.identityType !== type)
      throw new RegistrationWhitelistError('请选择与记录相同的白名单类别');
    return validateIdentity({ ...data, identityType: type });
  });
  return { type, mode, actorId, preview, reviewed, token, rowNumbers, values };
}

// A map built in reverse order retains the first row for each key, including
// when a file has many duplicate rows. Optional IDs never count as a key.
function duplicateFields(values) {
  const index = (field) => new Map(values.map((item, i) => [item?.[field], i]).toReversed());
  const numbers = index('studentId');
  const emails = index('email');
  return values.map((item, i) => {
    if (item?.studentId && numbers.get(item.studentId) !== i) return '学号';
    if (item?.email && emails.get(item.email) !== i) return '邮箱';
    return null;
  });
}

function planImport(input, records, current = []) {
  const { type, mode, actorId, preview, reviewed, token, rowNumbers, values } = input;
  const candidates = candidateIndex(records);
  const repeats = duplicateFields(values);
  const decisions = values.map((data, i) => {
    try {
      if (repeats[i]) throw conflict('学号或邮箱在本批名单中重复');
      const { duplicate, existingUser } = checkCandidates(data, candidates(data));
      const activate =
        reviewed &&
        duplicate?.status === 'pending' &&
        duplicate.claimed_user_id == null &&
        duplicate.source !== 'application';
      // An existing row retains its own metadata. Validate it before changing only its status.
      if (activate) validateIdentity(entryFromRow(duplicate));
      return {
        retained: duplicate?.id,
        snapshot: [
          duplicate?.id,
          duplicate?.revision,
          duplicate?.status,
          duplicate?.source,
          duplicate?.claimed_user_id,
          existingUser,
        ],
        activation: activate ? { id: duplicate.id, existingUser } : null,
        addition:
          !duplicate || isUnreviewedApplication(duplicate)
            ? { data, existingUser, application: duplicate?.id }
            : null,
      };
    } catch (error) {
      if (!(error instanceof RegistrationWhitelistError)) throw error;
      return { error: { row: rowNumbers[i] ?? i + 1, message: error.message } };
    }
  });
  const errors = decisions
    .map((item) => item.error)
    .filter(Boolean)
    .slice(0, 30);
  if (errors.length)
    throw new RegistrationWhitelistError(
      values.length === 1 ? errors[0].message : '名单存在冲突，未导入任何记录',
      { errors, status: 409 },
    );
  const additions = decisions.map((item) => item.addition).filter(Boolean);
  const activations = decisions.map((item) => item.activation).filter(Boolean);
  const retained = new Set(decisions.map((item) => item.retained));
  // Only active rows in the selected list are in the replacement snapshot.
  const removed =
    mode === 'replace'
      ? current
          .filter((row) => !retained.has(row.id) && (!reviewed || row.claimed_user_id == null))
          .map((row) => row.id)
      : [];
  const snapshots = decisions.map((item) => item.snapshot);
  const signature =
    mode === 'replace' || reviewed
      ? hash('sha256', JSON.stringify([type, mode, reviewed, actorId, values, current, snapshots]))
      : undefined;
  if (!preview && signature !== token)
    throw conflict('名单、文件或导入选项发生变化，请重新预检并确认导入范围');
  return {
    removed,
    inserts: additions.filter((item) => !item.application),
    adoptions: additions.filter((item) => item.application),
    activations,
    summary: {
      imported: additions.length,
      ...(reviewed ? { activated: activations.length } : {}),
      duplicates: values.length - additions.length - activations.length,
      mode,
      deactivate: removed.length,
      preview,
      token: signature,
    },
  };
}

function editPlan(entry, body) {
  const type = entry.identityType;
  if (body.identityType !== undefined && body.identityType !== type)
    throw new RegistrationWhitelistError('请选择与记录相同的白名单类别');
  const data = validateIdentity({ ...entry, ...body, identityType: type });
  if (type === 'teacher' && entry.source === 'application' && data.email !== entry.email)
    throw conflict('教师申请的工作邮箱不能更改');
  if (entry.claimed && Object.keys(data).some((key) => entry[key] && entry[key] !== data[key]))
    throw conflict('不能更改已注册记录的已有信息');
  if (!entry.claimed || entry.status === 'incomplete')
    return { kind: 'correct', data, lookup: data, source: entry.source, status: 'pending' };
  // A metadata-only edit cannot change a registered student's claim or status.
  if (!isStudent(type) || entry.status === 'disabled') throw conflict('已注册记录仅可补齐学生资料');
  if (['entryYear', 'educationLevel', 'department'].every((key) => data[key] === entry[key]))
    throw conflict('请先补齐入学年级、培养阶段或院系');
  return { kind: 'metadata', data, status: entry.status };
}

function recheckStatus(entry) {
  try {
    validateIdentity(entry);
    return 'pending';
  } catch (error) {
    if (!(error instanceof RegistrationWhitelistError)) throw error;
    return 'incomplete';
  }
}

function planChange(row, body, { legacyDelete = false } = {}) {
  if (!row) throw new RegistrationWhitelistError('白名单记录不存在', { status: 404 });
  const entry = entryFromRow(row);
  if (!legacyDelete && body.revision !== entry.revision) throw conflict('记录已更新，请刷新后重试');
  if (body.action === 'edit') return editPlan(entry, body);
  if (body.action === 'disable') return { kind: 'review', status: 'disabled' };
  if (body.action === 'recheck' && entry.status === 'disabled')
    return { kind: 'review', status: recheckStatus(entry) };
  if (body.action === 'verify' && entry.status === 'pending') {
    const data = validateIdentity(entry);
    return { kind: 'review', status: 'active', lookup: entry.claimed ? null : data };
  }
  throw conflict('当前状态不支持此操作，请刷新后重试');
}

function changeOwner(plan, row, records) {
  if (!plan.lookup) return row.claimed_user_id;
  const candidates = candidateIndex(records)(plan.lookup);
  return checkCandidates(plan.lookup, candidates, row).existingUser;
}

function fieldFilter(column, value, choices, allowUnknown = false) {
  if (!value) return null;
  if (allowUnknown && value === 'unknown') return { sql: `${column} IS NULL` };
  if (!choices.includes(value)) throw new RegistrationWhitelistError('无效的白名单筛选条件');
  return { sql: `${column} = ?`, args: [value] };
}
function yearFilter(year) {
  if (!year) return null;
  if (year === 'unknown') return { sql: 'entry_year IS NULL' };
  if (typeof year !== 'string' || !/^(19|20)\d{2}$/.test(year))
    throw new RegistrationWhitelistError('无效的年份');
  return { sql: 'entry_year = ?', args: [year] };
}
function registeredFilter(value) {
  if (!value) return null;
  if (!['yes', 'no'].includes(value)) throw new RegistrationWhitelistError('无效的注册状态');
  return { sql: `claimed_user_id IS ${value === 'yes' ? 'NOT NULL' : 'NULL'}` };
}
function searchFilter(value) {
  const search = String(value || '')
    .trim()
    .slice(0, 255);
  if (!search) return null;
  const pattern = `%${search.replace(/[!%_]/g, '!$&')}%`;
  return {
    sql: `(CONVERT(student_id USING utf8mb4) COLLATE utf8mb4_bin LIKE ? ESCAPE '!'
        OR full_name LIKE ? ESCAPE '!' OR email LIKE ? ESCAPE '!' OR department LIKE ? ESCAPE '!')`,
    args: [pattern, pattern, pattern.toLowerCase(), pattern],
  };
}

function listQuery(type, query = {}) {
  const bound = (value, maximum, fallback) =>
    Math.max(1, Math.min(maximum, Number.parseInt(value, 10) || fallback));
  const page = bound(query.page, 100000, 1);
  const pageSize = bound(query.pageSize, 100, 50);
  const direction = query.order === 'desc' ? 'DESC' : 'ASC';
  const filters = [
    { sql: 'identity_type = ?', args: [listType(type)] },
    query.status === 'review'
      ? { sql: "status IN ('pending','incomplete')" }
      : fieldFilter('status', query.status, ['incomplete', 'pending', 'active', 'disabled']),
    fieldFilter('source', query.source, ['application', 'admin', 'legacy']),
    registeredFilter(query.registered),
    yearFilter(query.year),
    type === 'teacher'
      ? fieldFilter('teacher_type', query.category, Object.keys(staff))
      : fieldFilter('education_level', query.category, Object.keys(levels), true),
    searchFilter(query.search),
  ].filter(Boolean);
  // Student identifiers are fixed-width decimal strings. Sort before pagination.
  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize,
    order: isStudent(type)
      ? `student_id IS NULL, student_id ${direction}, id`
      : `full_name ${direction}, id`,
    where: filters.map((f) => f.sql).join(' AND '),
    params: filters.flatMap((f) => f.args ?? []),
  };
}

function listResult({ page, pageSize }, rows, filtered, stats, years) {
  const counts = (row) => ({
    total: Number(row.total),
    claimed: Number(row.claimed),
    available: Number(row.available),
  });
  return {
    entries: rows.map(entryFromRow),
    page,
    pageSize,
    total: Number(filtered.total),
    stats: counts(stats),
    filtered: counts(filtered),
    years: years.map((row) => row.entry_year),
  };
}

module.exports = Object.freeze({
  registrationMatch,
  matchedEntry,
  applicationFingerprint,
  prepareApplication,
  prepareImport,
  duplicateFields,
  planImport,
  planChange,
  changeOwner,
  listQuery,
  listResult,
});
