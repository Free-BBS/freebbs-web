const { RegistrationWhitelistError } = require('./registration-whitelist-identity');
const { studentNumberInfo } = require('./student-number');

const text = (value) => String(value ?? '').trim();
const email = (value) => text(value).toLowerCase();
const validNumber = (value) => Boolean(studentNumberInfo(value).entryYear);

function untouched(row) {
  return (
    row.identity_type === 'student' &&
    row.source === 'legacy' &&
    row.claimed_user_id == null &&
    row.claimed_at == null &&
    row.merged_into_id == null &&
    row.reviewed_by == null &&
    row.reviewed_at == null &&
    ((row.revision === 2 && row.active === 0 && ['incomplete', 'pending'].includes(row.status)) ||
      (row.revision === 3 && row.active === 1 && row.status === 'active'))
  );
}

function student(user) {
  return (
    user &&
    (user.identity_type == null || user.identity_type === 'student') &&
    (user.role == null || ['student', 'ta', 'admin'].includes(user.role))
  );
}

function compatible(values) {
  return new Set(values.filter(Boolean)).size <= 1;
}

// A number identifies the enrollment. Only a previous active claim can prove
// ownership of an earlier number when the current account number differs.
function planLegacyOwners(rows, users, claims = [], ownerId = null) {
  const byId = new Map(users.map((user) => [text(user.id), user]));
  const byNumber = Map.groupBy(users, (user) => text(user.student_id));
  const byEmail = Map.groupBy(users, (user) => email(user.email));
  const linked = claims.filter((row) => row.claimed_user_id != null && row.merged_into_id == null);
  const claimed = Map.groupBy(linked, (row) => text(row.student_id));
  const claimedEmails = Map.groupBy(linked, (row) => email(row.email));

  return rows.filter(untouched).flatMap((row) => {
    const number = text(row.student_id);
    const address = email(row.email);
    const mailOwners = address ? byEmail.get(address) || [] : [];
    if (number && !validNumber(number)) return [];
    if (address && (address.length > 128 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))) return [];
    if (!number && mailOwners.length !== 1) return [];
    const enrollment = number || text(mailOwners[0].student_id);
    const previous = enrollment ? claimed.get(enrollment) || [] : [];
    const anchors = previous.filter(
      (item) => item.identity_type === 'student' && item.status === 'active' && item.active === 1,
    );
    const candidates = new Set([
      ...(enrollment ? byNumber.get(enrollment) || [] : []).map((user) => text(user.id)),
      ...anchors.map((item) => text(item.claimed_user_id)),
      ...(!number ? [text(mailOwners[0].id)] : []),
    ]);
    if (candidates.size !== 1) return [];
    const [id] = candidates;
    const user = byId.get(id);
    if (!student(user) || (ownerId != null && id !== text(ownerId))) return [];
    if (!number && Object.hasOwn(user, 'email_verified_at') && !user.email_verified_at) return [];
    if (mailOwners.some((owner) => text(owner.id) !== id)) return [];
    const conflicting = (item) =>
      item.identity_type !== 'student' || text(item.claimed_user_id) !== id;
    if (previous.some(conflicting) || (address && claimedEmails.get(address)?.some(conflicting)))
      return [];

    const current = text(user.student_id) === enrollment;
    if (
      !compatible([
        text(row.full_name),
        text(user.full_name),
        ...anchors.map((item) => text(item.full_name)),
      ])
    )
      return [];
    if (
      !compatible([
        address,
        current && email(user.email),
        ...anchors.map((item) => email(item.email)),
      ])
    )
      return [];
    return [{ id: row.id, revision: row.revision, ownerId: user.id }];
  });
}

// Guard both the read and write with the exact states left by 079 and 081.
// A correction, review or disablement must never be undone by a retry.
const untouchedSql = `identity_type='student' AND source='legacy'
    AND claimed_user_id IS NULL AND claimed_at IS NULL AND merged_into_id IS NULL
    AND reviewed_by IS NULL AND reviewed_at IS NULL
    AND ((revision=2 AND active=0 AND status IN ('incomplete','pending'))
      OR (revision=3 AND active=1 AND status='active'))`;

const ownerScope = `AND (student_id = (SELECT student_id FROM users WHERE id=?)
    OR student_id IN (SELECT student_id FROM registration_whitelist WHERE claimed_user_id=?
      AND identity_type='student' AND status='active' AND active=1 AND merged_into_id IS NULL)
    OR (NULLIF(TRIM(student_id),'') IS NULL AND LOWER(TRIM(email)) =
      (SELECT LOWER(TRIM(email)) FROM users WHERE id=?)))`;

async function saveOwners(connection, links) {
  const [result] = await connection.execute(
    `UPDATE registration_whitelist
     SET claimed_user_id=CASE id ${links.map(() => 'WHEN ? THEN ?').join(' ')} END,
         claimed_at=CURRENT_TIMESTAMP, status=IF(status='pending','incomplete',status), revision=revision+1
     WHERE ${untouchedSql} AND (id, revision) IN (${links.map(() => '(?,?)').join(',')})`,
    [
      ...links.flatMap((link) => [link.id, link.ownerId]),
      ...links.flatMap((link) => [link.id, link.revision]),
    ],
  );
  if (result.affectedRows !== links.length)
    throw new RegistrationWhitelistError('名单已变化，请重新核对', { status: 409 });
}

function keys(values) {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length ? distinct : [null];
}

// The caller holds the whitelist lock. Signup only reads candidate rows and
// their possible owners, including conflicting owners outside the signup.
async function linkLegacyOwners(connection, ownerId = null) {
  const [rows] = await connection.execute(
    `SELECT id, revision, student_id, full_name, email, identity_type, source, active, status
     FROM registration_whitelist WHERE ${untouchedSql}
     AND (NULLIF(TRIM(student_id),'') IS NOT NULL OR NULLIF(TRIM(email),'') IS NOT NULL)
     ${ownerId == null ? '' : ownerScope}`,
    ownerId == null ? [] : [ownerId, ownerId, ownerId],
  );
  if (!rows.length) return 0;
  const numbers = keys(rows.map((row) => text(row.student_id)));
  const addresses = keys(rows.map((row) => email(row.email)));
  const emailOnly = keys(
    rows.filter((row) => !text(row.student_id)).map((row) => email(row.email)),
  );
  const relatedNumbers = `student_id IN (?) OR student_id IN
      (SELECT student_id FROM users WHERE LOWER(TRIM(email)) IN (?))`;
  const [claims] = await connection.query(
    `SELECT student_id, full_name, email, identity_type, status, active, claimed_user_id
     FROM registration_whitelist WHERE claimed_user_id IS NOT NULL AND merged_into_id IS NULL
     AND (${relatedNumbers} OR LOWER(TRIM(email)) IN (?))`,
    [numbers, emailOnly, addresses],
  );
  const [columns] = await connection.execute(
    "SELECT LOWER(column_name) AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users'",
  );
  const optional = ['identity_type', 'role', 'email_verified_at'].filter((name) =>
    columns.some((column) => column.name === name),
  );
  const fields = ['id', 'student_id', 'email', 'full_name', ...optional];
  const [users] = await connection.query(
    `SELECT ${fields.join(', ')} FROM users WHERE id IN (?) OR ${relatedNumbers} OR LOWER(TRIM(email)) IN (?)`,
    [keys(claims.map((row) => row.claimed_user_id)), numbers, emailOnly, addresses],
  );
  const links = planLegacyOwners(rows, users, claims, ownerId);
  const batches = Array.from({ length: Math.ceil(links.length / 200) }, (_, i) =>
    links.slice(i * 200, (i + 1) * 200),
  );
  await batches.reduce(
    (done, batch) => done.then(() => saveOwners(connection, batch)),
    Promise.resolve(),
  );
  return links.length;
}

module.exports = { linkLegacyOwners, planLegacyOwners };
