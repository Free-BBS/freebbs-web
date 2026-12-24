// Pure decisions for completing an old department roster. Names are only
// evidence to compare, never an index used to select a person.
const {
  RegistrationWhitelistError,
  fingerprintIdentity,
} = require('./registration-whitelist-identity');

const text = (value) => String(value ?? '').trim();
const address = (value) => text(value).toLowerCase();
const differences = (row, data) =>
  [
    text(row.student_id) && text(row.student_id) !== data.studentId && '学号',
    text(row.full_name) && text(row.full_name) !== data.fullName && '姓名',
    address(row.email) && address(row.email) !== data.email && '清华邮箱',
  ].filter(Boolean);
const missing = (row) => !text(row.student_id) || !text(row.full_name) || !address(row.email);
const original = (row) => row.identity_type === 'student' && row.source === 'legacy';
const request = (row) =>
  row.source === 'application' &&
  row.claimed_user_id == null &&
  ['pending', 'incomplete'].includes(row.status);
function conflict(message) {
  return new RegistrationWhitelistError(message, { status: 409, code: 'whitelist_conflict' });
}

function studentUpdate(data, records, reviewed) {
  if (data.identityType !== 'student') return null;
  const roster = records.filter((row) => row.identity_type && !request(row));
  if (!roster.some((row) => original(row) && missing(row) && row.status !== 'disabled'))
    return null;
  const accounts = records.filter((row) => !row.identity_type);
  if (
    accounts.some(
      (user) =>
        (user.account_identity_type && user.account_identity_type !== 'student') ||
        ['teacher', 'enterprise'].includes(user.account_role),
    )
  )
    throw conflict('学号或清华邮箱与其他身份的已有账号冲突，请核对归属');
  const matching = roster.filter((row) => row.status !== 'disabled' || row.claimed_user_id != null);
  if (matching.some((row) => row.identity_type !== 'student'))
    throw conflict('学号或清华邮箱已属于其他类别的名单');
  if (roster.some((row) => row.status === 'disabled' && !differences(row, data).length))
    throw conflict('该学号或清华邮箱对应已停用记录，请核对原记录');
  const owners = new Set(
    [...matching.map((row) => row.claimed_user_id), ...accounts.map((row) => row.id)].filter(
      Boolean,
    ),
  );
  if (owners.size > 1) throw conflict('学号与清华邮箱指向不同账号，请核对归属');
  const [owner = null] = owners;
  const assigned =
    owner &&
    matching.some((row) => row.claimed_user_id === owner && row.student_id === data.studentId);
  const enrollment = matching.filter(
    (row) =>
      !(
        assigned &&
        row.claimed_user_id === owner &&
        row.student_id &&
        row.student_id !== data.studentId
      ),
  );
  if (!enrollment.some((row) => original(row) && missing(row))) return null;
  const compare = (rows, label) => {
    const fields = [...new Set(rows.flatMap((row) => differences(row, data)))];
    if (fields.length) throw conflict(`${fields.join('、')}与已有${label}不一致，请核对原记录`);
  };
  compare(enrollment, '白名单');
  compare(
    accounts.filter((user) => !assigned || user.student_id === data.studentId),
    '账号',
  );
  if (accounts.some((user) => !assigned && user.student_id !== data.studentId))
    throw conflict('清华邮箱已被其他账号使用，请核对学号');
  if (enrollment.some((row) => !original(row) && missing(row)))
    throw conflict('匹配到其他不完整名单，请核对原记录');
  const key = fingerprintIdentity(data);
  const rank = (row) =>
    Number(row.fingerprint === key) * 8 +
    Number(!missing(row)) * 4 +
    Number(Boolean(row.student_id)) * 2 +
    Number(row.status === 'active');
  const [primary] = enrollment.toSorted((a, b) => rank(b) - rank(a) || a.id - b.id);
  const sameRequests = records.filter(
    (row) =>
      request(row) &&
      row.identity_type === 'student' &&
      !missing(row) &&
      !differences(row, data).length,
  );
  // SQL does not guarantee the order of matching fragments between requests.
  const rows = [...enrollment, ...sameRequests].toSorted((a, b) => a.id - b.id);
  const available = enrollment.some(
    (row) =>
      (row.status === 'active' && row.active) ||
      (original(row) && row.reviewed_by == null && row.reviewed_at == null && missing(row)),
  );
  const status = available || reviewed ? 'active' : 'pending';
  const metadata = (field, value) => {
    const found = new Set(enrollment.map((row) => text(row[field])).filter(Boolean));
    if (found.size > 1) throw conflict('历史培养信息不一致，请核对原记录');
    return [...found][0] || value;
  };
  return {
    snapshot: rows.map((row) => [
      row.id,
      row.revision,
      row.status,
      row.source,
      row.claimed_user_id,
    ]),
    update: {
      id: primary.id,
      owner,
      status,
      siblings: rows.filter((row) => row.id !== primary.id).map((row) => row.id),
      data: {
        ...data,
        entryYear: metadata('entry_year', data.entryYear),
        educationLevel: metadata('education_level', data.educationLevel),
        department: metadata('department', data.department),
      },
    },
  };
}

module.exports = { studentUpdate };
