// Pure whitelist policy. All inputs are values or read-only snapshots; no DB,
// request, Excel, clock or environment is consulted here.
const { hash } = require('node:crypto');
const { studentMetadata } = require('./student-number');
const { studentUpdate } = require('./student-roster-update');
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
  const metadata = isStudent(row.identity_type)
    ? studentMetadata({
        studentId: row.student_id,
        entryYear: row.entry_year,
        educationLevel: row.education_level,
      })
    : {};
  return {
    id: row.id,
    revision: Number(row.revision),
    identityType: row.identity_type,
    fullName: row.full_name || '',
    studentId: row.identity_type === 'alumni' ? '' : row.student_id || '',
    email: row.identity_type === 'alumni' ? '' : row.email || '',
    department: row.department || '',
    teacherType: row.teacher_type || '',
    educationLevel: row.education_level || '',
    entryYear: row.entry_year || '',
    ...metadata,
    ...(row.account_conflict ? { accountConflict: row.account_conflict } : {}),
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
  if (identity.identityType === 'external')
    return {
      clause: "student_id = ? AND (NULLIF(TRIM(department), '') IS NULL OR TRIM(department) = ?)",
      values: [identity.studentId, identity.department],
    };
  if (identity.identityType === 'student')
    return { clause: 'student_id = ?', values: [identity.studentId] };
  return {
    clause: "department = ? AND teacher_type IN ('management','teaching','other')",
    values: [identity.department],
  };
}

// Historical keys contained an address. Compare the three actual columns
// so old rows and new rows represent the same enrollment.
function alumniEvidence({ identityType, fullName, educationLevel, entryYear }) {
  return {
    where:
      'identity_type = ? AND BINARY full_name = BINARY ? AND education_level = ? AND entry_year = ?',
    params: [identityType, fullName, educationLevel, entryYear],
  };
}

function registrationMatch(input) {
  const identity = validateRegistrationIdentity(input);
  const { identityType, email, fullName } = identity;
  if (identityType === 'alumni') {
    const { where, params } = alumniEvidence(identity);
    // Include prior claims so a historical duplicate cannot be used twice.
    return {
      identityType,
      identity,
      where: `${where} AND merged_into_id IS NULL AND ((status = 'active' AND active = 1) OR claimed_user_id IS NOT NULL)`,
      params,
    };
  }
  const { clause, values } = evidence(identity);
  const exact = `identity_type = ? AND email = ? AND full_name = ? AND ${clause}`;
  const available = "status = 'active' AND active = 1 AND claimed_user_id IS NULL";
  // A historical place may still be marked incomplete after migration. Its
  // evidence, not a particular migration revision, determines eligibility.
  const original = `identity_type = 'student' AND source = 'legacy'
      AND claimed_user_id IS NULL AND claimed_at IS NULL
      AND ((status='active' AND active=1) OR
        (status IN ('incomplete','pending') AND reviewed_at IS NULL AND reviewed_by IS NULL
         AND (NULLIF(TRIM(student_id),'') IS NULL OR NULLIF(TRIM(full_name),'') IS NULL
           OR NULLIF(TRIM(email),'') IS NULL)))
      AND (NULLIF(TRIM(student_id), '') IS NULL OR TRIM(student_id) = ?)
      AND (NULLIF(TRIM(full_name), '') IS NULL OR TRIM(full_name) = ?)
      AND (NULLIF(TRIM(email), '') IS NULL OR LOWER(TRIM(email)) = ?)
      AND COALESCE(NULLIF(TRIM(student_id), ''), NULLIF(TRIM(full_name), ''), NULLIF(TRIM(email), '')) IS NOT NULL`;
  const student = identityType === 'student';
  return {
    identityType,
    identity,
    where: `merged_into_id IS NULL AND ((${exact} AND ${available})${student ? ` OR (${original})` : ''})`,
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

function matchedExternalEntry(rows, identity) {
  if (rows.length !== 1 || !identity?.department) return admissionDenied();
  const entry = entryFromRow(rows[0]);
  const department = entry.department.trim();
  if (
    entry.studentId !== identity.studentId ||
    entry.fullName !== identity.fullName ||
    entry.email.toLowerCase() !== identity.email ||
    (department && department !== identity.department)
  )
    return admissionDenied();
  if (department) return entry;
  // Only the one-time email code is bound to the submitted department.
  // The roster key continues to identify the same student across submissions.
  return {
    ...entry,
    department: identity.department,
    backfillDepartment: true,
    registrationBinding: hash(
      'sha256',
      JSON.stringify([fingerprintIdentity(identity), identity.department]),
    ),
  };
}

function legacyPlace(row) {
  return (
    row.identity_type === 'student' &&
    row.source === 'legacy' &&
    row.claimed_at == null &&
    row.reviewed_by == null &&
    row.reviewed_at == null &&
    ['incomplete', 'pending'].includes(row.status) &&
    [row.student_id, row.full_name, row.email].some((field) => !field?.trim())
  );
}

function matchedEntry(type, rows, identity) {
  if (
    !rows.length ||
    rows.some(
      (row) =>
        row.claimed_user_id != null ||
        ((row.status !== 'active' || !row.active) && !legacyPlace(row)) ||
        row.identity_type !== type ||
        (type === 'teacher' && !Object.hasOwn(staff, row.teacher_type)),
    )
  )
    return admissionDenied();
  if (type === 'external') return matchedExternalEntry(rows, identity);
  if (type === 'alumni') {
    if (rows.length !== 1 || !identity?.email || identity.identityType !== type)
      return admissionDenied();
    const entry = entryFromRow(rows[0]);
    const key = fingerprintIdentity(identity);
    if (key !== fingerprintIdentity(entry)) return admissionDenied();
    return {
      ...entry,
      email: identity.email,
      registrationBinding: hash('sha256', JSON.stringify([key, identity.email])),
    };
  }
  if (type !== 'student') return rows.length === 1 ? entryFromRow(rows[0]) : admissionDenied();

  const fields = ['studentId', 'fullName', 'email'];
  const entries = rows.map((row) => ({
    ...entryFromRow(row),
    fullName: row.full_name?.trim() || '',
    studentId: row.student_id?.trim() || '',
    email: row.email?.trim().toLowerCase() || '',
  }));
  const masks = entries.map((entry) => fields.filter((key) => entry[key]).join(','));
  // Seven non-empty subsets of the three fields are possible. Reject ambiguous
  // duplicates, and require every populated field on each matched row to agree.
  if (
    new Set(masks).size !== entries.length ||
    masks.includes('') ||
    entries.some(
      (entry) =>
        fields.some((key) => entry[key] && entry[key] !== identity[key]) ||
        (fields.some((key) => !entry[key]) && entry.source !== 'legacy'),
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
  if (data.identityType === 'alumni')
    return { data: validateIdentity(data), status: 'pending', ...alumniEvidence(data) };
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
  const alumni = Map.groupBy(
    records.filter((row) => row.identity_type === 'alumni'),
    (row) => fingerprintIdentity(entryFromRow(row)),
  );
  const emails = Map.groupBy(records, (row) => row.email?.trim().toLowerCase());
  const numbers = Map.groupBy(records, (row) => row.student_id?.trim());
  return (data) => {
    if (data.identityType === 'alumni') return alumni.get(fingerprintIdentity(data)) ?? [];
    return [
      ...new Set([
        ...(emails.get(data.email) ?? []),
        ...(data.studentId ? (numbers.get(data.studentId) ?? []) : []),
      ]),
    ];
  };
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
  if (data.identityType === 'alumni') {
    const trusted = matches.filter((row) => !isUnreviewedApplication(row));
    if (trusted.length > 1) throw conflict('同一系友经历对应多条名单记录，请先核对原记录');
    return trusted[0] ?? matches[0] ?? null;
  }
  if (
    data.identityType === 'external' &&
    matches.some(
      (row) =>
        !isUnreviewedApplication(row) &&
        row.department?.trim() &&
        row.department.trim() !== data.department,
    )
  )
    throw conflict('就读院系与已有白名单记录不符，请先核对原记录');
  if (
    data.identityType === 'teacher' &&
    matches.some((row) => row.teacher_type && row.teacher_type !== data.teacherType)
  )
    throw conflict('该教师已登记其他类别，请先核对原记录');
  const exact = new Set(matches);
  const sameOwner = (row) =>
    isStudent(data.identityType) &&
    row.claimed_user_id != null &&
    row.identity_type === data.identityType &&
    row.student_id !== data.studentId &&
    matches.some((match) => match.claimed_user_id === row.claimed_user_id);
  if (
    relevant.some(
      (row) =>
        !exact.has(row) &&
        !sameOwner(row) &&
        !(
          row.claimed_user_id == null &&
          (row.status === 'disabled' || isUnreviewedApplication(row))
        ),
    )
  ) {
    if (data.identityType === 'student') {
      const other = relevant.filter(
        (row) =>
          row.identity_type === 'student' &&
          !sameOwner(row) &&
          !isUnreviewedApplication(row) &&
          row.status !== 'disabled',
      );
      if (
        other.some(
          (row) =>
            row.student_id === data.studentId &&
            row.full_name?.trim() &&
            row.full_name.trim() !== data.fullName,
        )
      )
        throw conflict('同一学号的姓名与已有白名单不一致，请核对原记录');
      if (
        other.some(
          (row) =>
            row.student_id === data.studentId &&
            row.email &&
            row.email.trim().toLowerCase() !== data.email,
        )
      )
        throw conflict('同一学号的清华邮箱与已有白名单不一致，请核对原记录');
      if (
        other.some(
          (row) =>
            row.email?.trim().toLowerCase() === data.email &&
            row.student_id &&
            row.student_id !== data.studentId,
        )
      )
        throw conflict('清华邮箱已对应其他学号，请核对是否需添加升学经历');
    }
    throw conflict('学号或邮箱与已有白名单记录冲突，请核对原记录');
  }
  return matches.find((row) => row.source !== 'application') ?? matches.at(-1) ?? null;
}

function sameExistingStudent(data, user) {
  return (
    data.identityType === 'student' &&
    (!user.account_identity_type || user.account_identity_type === 'student') &&
    !['teacher', 'enterprise'].includes(user.account_role) &&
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
    workbookDigest,
    singleEntry = false,
  } = {},
) {
  const type = listType(identityType);
  if (mode !== 'append') throw new RegistrationWhitelistError('仅支持追加和补齐，不能覆盖白名单');
  if (typeof reviewed !== 'boolean') throw new RegistrationWhitelistError('无效的核实选项');
  if (reviewed && !['student', 'teacher'].includes(type))
    throw new RegistrationWhitelistError('只有本系学生和教师名单支持已核实导入');
  if (reviewed && (!Number.isSafeInteger(actorId) || actorId < 1))
    throw new RegistrationWhitelistError('已核实导入需要管理员身份', { status: 403 });
  if (!identities?.length) throw new RegistrationWhitelistError('名单不能为空');
  // Only the JSON entry route can select this path. One-row workbooks still
  // require the same preview as a multi-row upload.
  if (
    singleEntry &&
    (identities.length !== 1 || reviewed || preview || rowNumbers.length || workbookDigest)
  )
    throw new RegistrationWhitelistError('单条录入不能用于批量导入');
  const values = identities.map((data) => {
    if (data.identityType !== undefined && data.identityType !== type)
      throw new RegistrationWhitelistError('请选择与记录相同的白名单类别');
    return validateIdentity({ ...data, identityType: type });
  });
  return {
    type,
    mode,
    actorId,
    preview,
    reviewed,
    token,
    rowNumbers,
    values,
    workbookDigest,
    singleEntry,
  };
}

// A map built in reverse order retains the first row for each key, including
// when a file has many duplicate rows.
function duplicateFields(values, records = null) {
  if (values.some((value) => value?.identityType === 'alumni')) {
    const keys = values.map((item) => item && fingerprintIdentity(item));
    const first = new Map(keys.map((key, i) => [key, i]).toReversed());
    return keys.map((key, i) =>
      key && first.get(key) !== i ? '姓名、培养阶段和入学年份的组合' : null,
    );
  }
  const index = (field) => new Map(values.map((item, i) => [item?.[field], i]).toReversed());
  const numbers = index('studentId');
  const emails = index('email');
  // The workbook reader can defer a possible second stage to the DB check.
  // An import can only repeat the address for proven claims on the same account.
  const owners =
    records &&
    new Map(
      records
        .filter((row) => isStudent(row.identity_type) && row.claimed_user_id != null)
        .map((row) => [fingerprintIdentity(entryFromRow(row)), row.claimed_user_id]),
    );
  const sameStudent = (first, next) => {
    if (
      !isStudent(next.identityType) ||
      next.identityType !== first.identityType ||
      !next.studentId ||
      !first.studentId ||
      next.fullName !== first.fullName
    )
      return false;
    if (!owners) return true;
    const owner = owners.get(fingerprintIdentity(first));
    return owner != null && owner === owners.get(fingerprintIdentity(next));
  };
  return values.map((item, i) => {
    if (item?.studentId && numbers.get(item.studentId) !== i) return '学号';
    if (
      item?.email &&
      emails.get(item.email) !== i &&
      !sameStudent(values[emails.get(item.email)], item)
    )
      return '邮箱';
    return null;
  });
}

function planImport(input, records) {
  const {
    type,
    mode,
    actorId,
    preview,
    reviewed,
    token,
    rowNumbers,
    values,
    workbookDigest,
    singleEntry,
  } = input;
  const candidates = candidateIndex(records);
  const repeats = duplicateFields(values, records);
  const decisions = values.map((data, i) => {
    try {
      if (repeats[i]) throw conflict(`${repeats[i]}在本批名单中重复`);
      const related = candidates(data);
      const repair = studentUpdate(data, related, reviewed);
      if (repair) return repair;
      const { duplicate, existingUser } = checkCandidates(data, related);
      const activate =
        reviewed &&
        duplicate?.status === 'pending' &&
        duplicate.claimed_user_id == null &&
        duplicate.source !== 'application';
      // An existing row retains its own metadata. Validate it before changing only its status.
      if (activate) validateIdentity(entryFromRow(duplicate));
      return {
        snapshot: [
          duplicate?.id,
          duplicate?.revision,
          duplicate?.status,
          duplicate?.source,
          duplicate?.claimed_user_id,
          duplicate?.alumni_group_id,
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
  const updates = decisions.map((item) => item.update).filter(Boolean);
  const activations = decisions.map((item) => item.activation).filter(Boolean);
  // Recompute under the whitelist lock. Bind each write and its source rows,
  // not just totals. The physical row also determines alumni enrollment groups.
  const signature = singleEntry
    ? undefined
    : hash(
        'sha256',
        JSON.stringify([
          type,
          mode,
          reviewed,
          actorId,
          workbookDigest,
          rowNumbers,
          values,
          decisions,
        ]),
      );
  if (!singleEntry && !preview && signature !== token)
    throw conflict('名单、文件或导入选项发生变化，请重新预检并确认导入范围');
  return {
    updates,
    inserts: additions.filter((item) => !item.application),
    adoptions: additions.filter((item) => item.application),
    activations,
    summary: {
      imported: additions.length,
      ...(reviewed ? { activated: activations.length } : {}),
      ...(updates.length ? { updated: updates.length } : {}),
      duplicates: values.length - additions.length - activations.length - updates.length,
      mode,
      deactivate: 0,
      preview,
      token: signature,
    },
  };
}

// A physical workbook row is the administrator's explicit link between
// enrollments. Never infer a person from the name shared by separate rows.
function alumniLinks(input, records) {
  const { values, rowNumbers, type } = input;
  if (type !== 'alumni' || !rowNumbers.length) return [];
  if (values.length !== rowNumbers.length || rowNumbers.some((n) => !Number.isSafeInteger(n)))
    throw conflict('请核对系友名单原始行号');
  const candidates = candidateIndex(records);
  const groups = Map.groupBy(values, (_, i) => rowNumbers[i]);
  const plans = [...groups]
    .filter(([, items]) => items.length > 1)
    .map(([n, items]) => {
      const rows = items.map((item) => duplicateRecord(item, candidates(item))).filter(Boolean);
      const ids = new Set(rows.map((row) => row.alumni_group_id).filter(Boolean));
      const owners = new Set(rows.map((row) => row.claimed_user_id).filter(Boolean));
      if (
        owners.size > 1 ||
        ids.size > 1 ||
        items.some((item) => item.fullName !== items[0].fullName)
      )
        throw conflict(`第 ${n} 行的培养经历已属于不同系友，请分开核对`);
      const [existing] = ids;
      const [owner = null] = owners;
      const group = existing ?? Math.min(...rows.map((row) => row.id));
      return { group, rows, owner };
    });
  const keys = plans.map((plan) => plan.group).filter(Number.isFinite);
  if (new Set(keys).size !== keys.length) throw conflict('同一系友的培养经历请放在同一行');
  return plans.flatMap(({ group, rows, owner }) =>
    rows
      .filter((row) => row.alumni_group_id !== group || (owner && !row.claimed_user_id))
      .map((row) => ({ id: row.id, group, owner })),
  );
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
    throw conflict('请先补齐入学年份、培养阶段或院系');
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
  if (body.action === 'edit') {
    const plan = editPlan(entry, body);
    if (
      entry.identityType === 'student' &&
      entry.source === 'legacy' &&
      !entry.claimed &&
      (legacyPlace(row) || (row.status === 'active' && row.active)) &&
      ['studentId', 'email', 'fullName'].some((field) => !entry[field]) &&
      ['studentId', 'email', 'fullName'].every(
        (field) => !entry[field] || entry[field] === plan.data[field],
      )
    )
      return { ...plan, kind: 'supplement' };
    if (row.alumni_group_id && plan.data.fullName !== entry.fullName)
      throw conflict('不能单独修改同一系友某段经历的姓名');
    return plan;
  }
  if (body.action === 'disable') return { kind: 'review', status: 'disabled' };
  if (body.action === 'recheck' && entry.status === 'disabled')
    return { kind: 'review', status: recheckStatus(entry) };
  if (body.action === 'verify' && Object.hasOwn(body, 'teacherType')) {
    if (
      entry.identityType !== 'teacher' ||
      entry.source !== 'application' ||
      entry.status !== 'incomplete' ||
      entry.teacherType ||
      entry.claimed ||
      row.claimed_at != null ||
      row.active
    )
      throw conflict('仅待分类的教师申请支持选择类别并审核');
    if (body.confirmed !== true) throw new RegistrationWhitelistError('请确认已核实教师身份及类别');
    if (
      Object.keys(body).some(
        (key) => !['action', 'revision', 'confirmed', 'teacherType'].includes(key),
      )
    )
      throw new RegistrationWhitelistError('审核时只能选择教师类别，修改申请资料请先编辑');
    // The application supplies the identity. Only the administrator supplies
    // the category, and the usual ownership checks precede the single write.
    const lookup = validateIdentity({ ...entry, teacherType: body.teacherType });
    return { kind: 'review', status: 'active', lookup, teacherType: lookup.teacherType };
  }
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

function listQuery(type, query = {}) {
  const bound = (value, maximum, fallback) =>
    Math.max(1, Math.min(maximum, Number.parseInt(value, 10) || fallback));
  const page = bound(query.page, 100000, 1);
  const pageSize = bound(query.pageSize, 100, 50);
  const choice = (value, choices) => {
    if (value && !choices.includes(value))
      throw new RegistrationWhitelistError('无效的白名单筛选条件');
    return value || '';
  };
  const categories = type === 'teacher' ? Object.keys(staff) : [...Object.keys(levels), 'unknown'];
  const { year } = query;
  if (year && year !== 'unknown' && (typeof year !== 'string' || !/^(19|20)\d{2}$/.test(year)))
    throw new RegistrationWhitelistError('无效的年份');
  return {
    type: listType(type),
    page,
    pageSize,
    offset: (page - 1) * pageSize,
    order: query.order === 'desc' ? -1 : 1,
    category: choice(
      query.category,
      isStudent(type) ? [...categories, 'international'] : categories,
    ),
    status: choice(query.status, [
      'incomplete',
      'pending',
      'active',
      'disabled',
      'review',
      'conflict',
    ]),
    registered: choice(query.registered, ['yes', 'no']),
    source: choice(query.source, ['whitelist', 'temp', 'legacy', 'admin', 'application']),
    search: String(query.search || '')
      .trim()
      .slice(0, 255)
      .toLowerCase(),
    year: year || '',
  };
}

module.exports = Object.freeze({
  alumniLinks,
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
  entryFromRow,
});
