const { hash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const { createTempStudent } = require('./temp-student-accounts');
const { planClaimedStudents } = require('./claimed-student-roster');
const { linkLegacyOwners } = require('./legacy-roster-owners');
const { addStudentStage, addAccountStage } = require('./student-enrollment');
const { rosterPeople } = require('./roster-people');
const { studentUpdate } = require('./student-roster-update');
const {
  RegistrationWhitelistError,
  listType,
  normalizeIdentity,
  validateIdentity,
  validateRegistrationIdentity,
  fingerprintIdentity,
  isStudent,
} = require('./registration-whitelist-identity');
const {
  createWhitelistTemplate,
  parseRegistrationWhitelist,
  validateXlsxArchive,
  MAX_FILE_BYTES,
  XLSX_CONTENT_TYPE,
} = require('./registration-whitelist-xlsx');

const {
  alumniLinks,
  registrationMatch,
  matchedEntry,
  applicationFingerprint,
  prepareApplication,
  prepareImport,
  planImport,
  planChange,
  changeOwner,
  listQuery,
} = require('./registration-whitelist-policy');

const schemaPromises = new WeakMap();

// Build independent, read-only slices. Execute each write on the transaction's
// connection only after its predecessor succeeds.
function batchesOf(rows, size) {
  return Object.freeze(
    Array.from({ length: Math.ceil(rows.length / size) }, (_, index) =>
      Object.freeze(rows.slice(index * size, (index + 1) * size)),
    ),
  );
}

function inSequence(items, execute) {
  return items.reduce((previous, item) => previous.then(() => execute(item)), Promise.resolve());
}

async function migrate(pool) {
  const files = [
    '025_registration_whitelist.sql',
    '079_registration_identity_lists.sql',
    '081_restore_legacy_student_whitelist.sql',
    '082_registration_claim_groups.sql',
  ];
  const migrations = await Promise.all(
    files.map((file) =>
      fs.readFile(path.join(__dirname, '..', 'database', 'migrations', file), 'utf8'),
    ),
  );
  const statements = migrations
    .flatMap((sql) => sql.split(';'))
    .map((statement) => statement.trim())
    .filter(Boolean);
  // Session variables and PREPARE in migration 079 require one connection throughout.
  const connection = await pool.getConnection();
  const execute = (statement) =>
    connection.query(statement).catch((error) => {
      // Two app instances can both observe the missing column before the atomic ALTER.
      if (
        error.code !== 'ER_DUP_FIELDNAME' ||
        !['EXECUTE list_ddl', 'EXECUTE merge_stmt', 'EXECUTE alumni_stmt'].includes(statement)
      )
        throw error;
    });
  try {
    await inSequence(statements, execute);
  } finally {
    connection.release();
  }
  await withWhitelistLock(pool, (db) => reconcileClaims(db));
}

async function ensureRegistrationWhitelistTables(pool) {
  if (!schemaPromises.has(pool)) {
    schemaPromises.set(
      pool,
      migrate(pool).catch((error) => {
        schemaPromises.delete(pool);
        throw error;
      }),
    );
  }
  await schemaPromises.get(pool);
}

async function lockWhitelist(connection) {
  await connection.execute('SELECT id FROM registration_whitelist_state WHERE id = 1 FOR UPDATE');
}

async function withWhitelistLock(pool, action) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await lockWhitelist(connection);
    const result = await action(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Reconcile historical claims on startup and a single owner during signup.
// All writes are inside the whitelist lock and the caller's transaction.
async function reconcileClaims(connection, ownerId = null) {
  await linkLegacyOwners(connection, ownerId);
  const [rows] = await connection.execute(
    `SELECT w.*, u.student_id AS user_student_id, u.email AS user_email,
            u.full_name AS user_full_name
     FROM registration_whitelist w
     LEFT JOIN users u ON u.id = w.claimed_user_id
     WHERE w.claimed_user_id IS NOT NULL AND w.merged_into_id IS NULL
       AND w.identity_type IN ('student','external')
       ${ownerId == null ? '' : 'AND w.claimed_user_id = ?'}
     ORDER BY w.id`,
    ownerId == null ? [] : [ownerId],
  );
  const save = async (row) => {
    const [result] = await connection.execute(
      `UPDATE registration_whitelist SET student_id=?, full_name=?, email=?,
         entry_year=?, education_level=?, department=?, merged_into_id=?, status=?, active=?, revision=revision+1
       WHERE id=? AND revision=? AND claimed_user_id IS NOT NULL AND merged_into_id IS NULL`,
      [
        row.studentId,
        row.fullName,
        row.email,
        row.entryYear || null,
        row.educationLevel || null,
        row.department || null,
        row.mergedIntoId,
        row.status,
        row.active,
        row.id,
        row.revision,
      ],
    );
    if (result.affectedRows !== 1)
      throw new RegistrationWhitelistError('名单已变化，请重新核对', { status: 409 });
  };
  await inSequence(planClaimedStudents(rows), save);
}

// The caller holds the transaction across the final check, user insert and claim.
async function assertRegistrationWhitelisted(database, identity, { lock = false } = {}) {
  const match = registrationMatch(identity);
  if (lock) await lockWhitelist(database);
  const [rows] = await database.execute(
    `SELECT * FROM registration_whitelist WHERE ${match.where} ORDER BY id LIMIT 8${lock ? ' FOR UPDATE' : ''}`,
    match.params,
  );
  const entry = matchedEntry(match.identityType, rows, match.identity);
  if (entry.backfill) {
    // A less specific legacy row cannot take another identity's reserved
    // address or student number. Unreviewed personal applications reserve neither.
    const [conflicts] = await database.execute(
      `SELECT id FROM registration_whitelist
       WHERE (student_id = ? OR LOWER(TRIM(email)) = ?) AND merged_into_id IS NULL AND id NOT IN (${rows.map(() => '?').join(',')})
       AND NOT (source = 'application' AND status IN ('pending','incomplete') AND claimed_user_id IS NULL)
       LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
      [entry.studentId, entry.email, ...rows.map(({ id }) => id)],
    );
    if (conflicts.length)
      throw new RegistrationWhitelistError('学号或邮箱与已有名单冲突，请核对预留信息', {
        status: 409,
        code: 'whitelist_conflict',
      });
  }
  return entry;
}

async function claimRegistrationWhitelist(connection, identity, userId) {
  const entry = await assertRegistrationWhitelisted(connection, identity, { lock: true });
  // Claim every matching row in this transaction. Only the primary takes the
  // complete fingerprint. Reconciliation fills the other rows without key collisions.
  const claim = async ({ id, revision }) => {
    const fill = entry.backfill && id === entry.id;
    const fields = fill ? 'student_id=?, full_name=?, email=?, fingerprint=?,' : '';
    const departmentField = entry.backfillDepartment ? 'department=?,' : '';
    const values = fill
      ? [entry.studentId, entry.fullName, entry.email, fingerprintIdentity(entry)]
      : [];
    const [result] = await connection.execute(
      `UPDATE registration_whitelist SET ${fields} ${departmentField} claimed_user_id = ?, claimed_at = CURRENT_TIMESTAMP,
         status='active',active=1,revision = revision + 1
       WHERE id = ? AND revision = ? AND claimed_user_id IS NULL AND merged_into_id IS NULL
         AND ((status='active' AND active=1) OR
           (identity_type='student' AND source='legacy' AND status IN ('incomplete','pending')
             AND reviewed_by IS NULL AND reviewed_at IS NULL AND claimed_at IS NULL))`,
      [...values, ...(entry.backfillDepartment ? [entry.department] : []), userId, id, revision],
    );
    if (result.affectedRows !== 1)
      throw new RegistrationWhitelistError('该白名单身份已被注册', {
        status: 409,
        code: 'registration_identity_claimed',
      });
  };
  await inSequence(entry.claims || [entry], claim);
  if (entry.identityType === 'alumni')
    await connection.execute(
      `UPDATE registration_whitelist w JOIN registration_whitelist chosen
         ON chosen.id=? AND chosen.alumni_group_id=w.alumni_group_id
       SET w.claimed_user_id=?, w.claimed_at=CURRENT_TIMESTAMP, w.revision=w.revision+1
       WHERE w.identity_type='alumni' AND w.claimed_user_id IS NULL AND w.merged_into_id IS NULL`,
      [entry.id, userId],
    );
  if (isStudent(entry.identityType)) await reconcileClaims(connection, userId);
}

function recordValues(data, source) {
  return [
    source === 'application' ? applicationFingerprint(data) : fingerprintIdentity(data),
    data.identityType,
    data.fullName,
    data.studentId || null,
    data.identityType === 'alumni' ? null : data.email,
    data.department || null,
    data.teacherType || null,
    data.educationLevel || null,
    data.entryYear || null,
  ];
}

const recordColumns =
  'fingerprint, identity_type, full_name, student_id, email, department, teacher_type, education_level, entry_year';

async function insertEntries(connection, records, source, actorId, reviewed = false) {
  const reviewer = source === 'admin' && reviewed ? actorId : null;
  const values =
    '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, CURRENT_TIMESTAMP), ?, ?, ?, IF(? IS NULL, NULL, CURRENT_TIMESTAMP))';
  const insertBatch = (batch) =>
    connection.execute(
      `INSERT INTO registration_whitelist
      (${recordColumns}, source, created_by, claimed_user_id, claimed_at, status, active, reviewed_by, reviewed_at)
      VALUES ${batch.map(() => values).join(',')}`,
      batch.flatMap(({ data, existingUser = null, status = 'pending' }) => [
        ...recordValues(data, source),
        source,
        actorId,
        existingUser,
        existingUser,
        reviewer ? 'active' : status,
        reviewer ? 1 : 0,
        reviewer,
        reviewer,
      ]),
    );
  await inSequence(batchesOf(records, 200), insertBatch);
}

// Registration can disclose a previous claim only on exact identity evidence.
// A partial legacy row is never proof, even if it could admit a new student.
function claimedEvidence(data) {
  if (data.identityType === 'student') return ['student_id=?', [data.studentId]];
  if (data.identityType === 'external')
    return ['student_id=? AND department=?', [data.studentId, data.department]];
  return ["department=? AND teacher_type IN ('management','teaching','other')", [data.department]];
}

async function registrationIdentityClaimed(connection, identity) {
  const data = validateRegistrationIdentity(identity);
  if (data.identityType === 'alumni') {
    const [rows] = await connection.execute(
      `SELECT w.id FROM registration_whitelist w JOIN users u ON u.id=w.claimed_user_id
       WHERE w.identity_type='alumni' AND w.full_name=? AND w.education_level=? AND w.entry_year=?
         AND BINARY LOWER(TRIM(u.email))=BINARY ? AND w.merged_into_id IS NULL LIMIT 1`,
      [data.fullName, data.educationLevel, data.entryYear, data.email],
    );
    return rows.length > 0;
  }
  const [evidence, values] = claimedEvidence(data);
  const [claims] = await connection.execute(
    `SELECT id FROM registration_whitelist
     WHERE identity_type=? AND full_name=? AND email=? AND ${evidence}
       AND claimed_user_id IS NOT NULL AND merged_into_id IS NULL AND active=1 AND status='active'
     LIMIT 1`,
    [data.identityType, data.fullName, data.email, ...values],
  );
  if (claims.length) return true;
  // Only department students have all their evidence on users. The other
  // identities also need the department or enrollment recorded on the list.
  if (data.identityType !== 'student') return false;
  const [columns] = await connection.execute(
    "SELECT LOWER(column_name) AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name IN ('role','identity_type')",
  );
  const fields = ['role', 'identity_type'].filter((key) =>
    columns.some(({ name }) => name === key),
  );
  const [accounts] = await connection.execute(
    `SELECT ${['id', ...fields].join(',')} FROM users
     WHERE student_id=? AND BINARY TRIM(full_name)=BINARY ? AND BINARY LOWER(TRIM(email))=BINARY ?
     LIMIT 2`,
    [data.studentId, data.fullName, data.email],
  );
  return (
    accounts.length === 1 &&
    (accounts[0].identity_type == null || accounts[0].identity_type === 'student') &&
    !['teacher', 'enterprise'].includes(accounts[0].role)
  );
}

// Submissions never modify existing rows and return the same response for duplicates.
async function submitWhitelistRequest(pool, identity) {
  const { data, where, params, status } = prepareApplication(identity);
  await withWhitelistLock(pool, async (connection) => {
    const [rows] = await connection.execute(
      `SELECT id FROM registration_whitelist WHERE ${where} LIMIT 1`,
      params,
    );
    if (rows.length || (await registrationIdentityClaimed(connection, identity))) return;
    await insertEntries(connection, [{ data, status }], 'application', null);
  });
}

// Name alone is never a key. Use bounded bulk reads on the locked connection.
async function lookupCandidates(connection, values) {
  if (values[0]?.identityType === 'alumni') {
    const names = [...new Set(values.map((data) => data.fullName))];
    const [rows] = await connection.query(
      "SELECT * FROM registration_whitelist WHERE identity_type='alumni' AND merged_into_id IS NULL AND full_name IN (?)",
      [names],
    );
    return rows;
  }
  const batches = batchesOf(values, 300);
  const [columns] = await connection.execute(
    "SELECT LOWER(column_name) AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users' AND column_name IN ('role','identity_type')",
  );
  const accountFields = ['role', 'identity_type']
    .filter((name) => columns.some((column) => column.name === name))
    .map((name) => `, ${name} AS account_${name}`)
    .join('');
  const readBatch = async (chunk) => {
    const emails = [...new Set(chunk.map((data) => data.email))];
    const numbers = [...new Set(chunk.map((data) => data.studentId).filter(Boolean))];
    const where = `LOWER(TRIM(email)) IN (${emails.map(() => '?').join(',')})${
      numbers.length ? ` OR student_id IN (${numbers.map(() => '?').join(',')})` : ''
    }`;
    const params = [...emails, ...numbers];
    const [entries] = await connection.execute(
      `SELECT * FROM registration_whitelist WHERE merged_into_id IS NULL AND (${where})`,
      params,
    );
    const [users] = await connection.execute(
      `SELECT id, student_id, email, full_name${accountFields} FROM users WHERE ${where}`,
      params,
    );
    return [...entries, ...users];
  };
  const rows = (await Promise.all(batches.map(readBatch))).flat();
  return [
    ...new Map(rows.map((row) => [`${row.identity_type || 'account'}:${row.id}`, row])).values(),
  ];
}

async function correctRecord(connection, id, data, owner, source = 'admin') {
  const assignments = recordColumns
    .split(', ')
    .map((c) => `${c} = ?`)
    .join(', ');
  await connection.execute(
    `UPDATE registration_whitelist SET ${assignments},
      claimed_at = IF(claimed_user_id IS NULL AND ? IS NOT NULL, CURRENT_TIMESTAMP, claimed_at),
      claimed_user_id = COALESCE(claimed_user_id, ?),
      reviewed_by = NULL, reviewed_at = NULL, active = 0, status = 'pending', revision = revision + 1
      WHERE id = ?`,
    [...recordValues(data, source), owner, owner, id],
  );
}

// Keep the original id and enrollment. The unique fingerprint belongs to
// the canonical row only. Archived fragments stay available for audit.
async function writeStudentUpdates(connection, updates, reviewed, actorId) {
  const reviewer = reviewed ? actorId : null;
  const updateBatch = (batch) =>
    connection.execute(
      `UPDATE registration_whitelist w JOIN (
      ${batch.map(() => 'SELECT ? AS row_id, ? AS canonical, ? AS new_key, ? AS num, ? AS person, ? AS address, ? AS yr, ? AS degree, ? AS dept, ? AS owner_id, ? AS next_status').join(' UNION ALL ')}
    ) u ON u.row_id=w.id
    SET w.fingerprint=IF(w.id=u.canonical,CONVERT(u.new_key USING ascii) COLLATE ascii_bin,w.fingerprint),
        w.merged_into_id=NULLIF(u.canonical,w.id),
        w.student_id=u.num,w.full_name=u.person,w.email=u.address,
        w.entry_year=u.yr,w.education_level=u.degree,w.department=u.dept,
        w.claimed_at=IF(w.claimed_user_id IS NULL AND u.owner_id IS NOT NULL,CURRENT_TIMESTAMP,w.claimed_at),
        w.claimed_user_id=COALESCE(w.claimed_user_id,u.owner_id),
        w.reviewed_by=COALESCE(?,w.reviewed_by),w.reviewed_at=IF(? IS NULL,w.reviewed_at,CURRENT_TIMESTAMP),
        w.status=u.next_status,w.active=(BINARY u.next_status=BINARY 'active'),w.revision=w.revision+1
    WHERE w.identity_type='student' AND w.merged_into_id IS NULL AND w.status<>'disabled'`,
      [...batch.flat(), reviewer, reviewer],
    );
  const rows = updates.flatMap(({ id, owner, status, siblings, data }) =>
    [id, ...siblings].map((rowId) => [
      rowId,
      id,
      fingerprintIdentity(data),
      data.studentId,
      data.fullName,
      data.email,
      data.entryYear || null,
      data.educationLevel || null,
      data.department || null,
      owner,
      status,
    ]),
  );
  await inSequence(batchesOf(rows, 150), updateBatch);
}

async function writeImport(
  connection,
  { type, actorId, reviewed },
  { inserts, adoptions, activations, updates },
) {
  const adopt = async ({ data, existingUser, application }) => {
    await correctRecord(connection, application, data, existingUser);
    await connection.execute(
      "UPDATE registration_whitelist SET source='admin',created_by=? WHERE id=?",
      [actorId, application],
    );
  };
  const activateBatch = (ids) =>
    connection.execute(
      `UPDATE registration_whitelist SET active=1,status='active',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,revision=revision+1
       WHERE identity_type=? AND status='pending' AND source<>'application' AND id IN (${ids.map(() => '?').join(',')})`,
      [actorId, type, ...ids],
    );
  await writeStudentUpdates(connection, updates, reviewed, actorId);
  await insertEntries(connection, inserts, 'admin', actorId, reviewed);
  await inSequence(adoptions, adopt);
  if (!reviewed) return;
  const ids = [
    ...adoptions.map((item) => item.application),
    ...activations.filter((item) => item.existingUser == null).map((item) => item.id),
  ];
  await inSequence(batchesOf(ids, 300), activateBatch);
  // A matching pre-existing student account consumes its entry as in individual verification.
  await inSequence(
    activations.filter((item) => item.existingUser != null),
    ({ id, existingUser }) =>
      writeChange(connection, id, actorId, { kind: 'review', status: 'active' }, existingUser),
  );
}

async function writeAlumniGroups(connection, input) {
  const links = alumniLinks(input, await lookupCandidates(connection, input.values));
  await inSequence(batchesOf(links, 200), (batch) =>
    connection.execute(
      `UPDATE registration_whitelist w JOIN (
       ${batch.map(() => 'SELECT ? AS row_id, ? AS group_id, ? AS owner_id').join(' UNION ALL ')}
     ) links ON w.id=links.row_id
     SET w.alumni_group_id=links.group_id, w.revision=w.revision+1,
         w.claimed_at=IF(w.claimed_user_id IS NULL AND links.owner_id IS NOT NULL,CURRENT_TIMESTAMP,w.claimed_at),
         w.claimed_user_id=COALESCE(w.claimed_user_id,links.owner_id)
     WHERE w.identity_type='alumni' AND w.merged_into_id IS NULL`,
      batch.flatMap(({ id, group, owner }) => [id, group, owner]),
    ),
  );
}

async function importRegistrationWhitelist(pool, identities, options) {
  const input = prepareImport(identities, options);
  return withWhitelistLock(pool, async (connection) => {
    const records = await lookupCandidates(connection, input.values);
    const plan = planImport(input, records);
    const grouped =
      input.type === 'alumni' && new Set(input.rowNumbers).size < input.rowNumbers.length;
    if (grouped) alumniLinks(input, records);
    if (!input.preview) {
      await writeImport(connection, input, plan);
      if (grouped) await writeAlumniGroups(connection, input);
    }
    return plan.summary;
  });
}

async function writeChange(
  connection,
  id,
  actorId,
  { kind, data, status, source, teacherType = null },
  owner,
) {
  if (kind === 'metadata') {
    await connection.execute(
      `UPDATE registration_whitelist SET entry_year=?, education_level=?, department=?,revision=revision+1
       WHERE id=? AND claimed_user_id IS NOT NULL`,
      [data.entryYear || null, data.educationLevel || null, data.department || null, id],
    );
    return { success: true, status };
  }
  if (kind === 'correct') {
    await correctRecord(connection, id, data, owner, source);
    return { success: true };
  }
  await connection.execute(
    `UPDATE registration_whitelist SET status=?, active=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,
      teacher_type=COALESCE(?,teacher_type),
      claimed_at=IF(claimed_user_id IS NULL AND ? IS NOT NULL,CURRENT_TIMESTAMP,claimed_at),
      claimed_user_id=COALESCE(claimed_user_id,?),revision=revision+1 WHERE id=?`,
    [status, status === 'active' ? 1 : 0, actorId, teacherType, owner, owner, id],
  );
  return { success: true, status };
}

async function changeEntry(pool, type, id, body, actorId, options) {
  if (/^-[1-9]\d{0,15}$/.test(id) && body?.action === 'addStage')
    return withWhitelistLock(pool, (db) => addAccountStage(db, -Number(id), type, body, actorId));
  if (!/^[1-9]\d{0,15}$/.test(id)) throw new RegistrationWhitelistError('无效的白名单记录');
  return withWhitelistLock(pool, async (connection) => {
    const [[row]] = await connection.execute(
      'SELECT * FROM registration_whitelist WHERE id=? AND identity_type=? AND merged_into_id IS NULL FOR UPDATE',
      [id, type],
    );
    if (body?.action === 'addStage') return addStudentStage(connection, row, body, actorId);
    const plan = planChange(row, body, options);
    const records = plan.lookup ? await lookupCandidates(connection, [plan.lookup]) : [];
    if (plan.kind === 'supplement') {
      // The selected id disambiguates a name-only place. Never infer such a
      // link for an upload or for a different record with the same name.
      const others = records.filter((item) => !item.identity_type || item.id !== row.id);
      const { update } = studentUpdate(plan.data, [row, ...others], false);
      await writeStudentUpdates(connection, [update], false, actorId);
      return { success: true, updated: 1, status: update.status };
    }
    return writeChange(connection, id, actorId, plan, changeOwner(plan, row, records));
  });
}

// Read both sides of the directory from the same snapshot. A concurrent signup
// must not show as an unclaimed place plus a second, unrelated account.
async function listEntries(pool, type, query, directory) {
  const filters = listQuery(type, query);
  const connection = await pool.getConnection();
  try {
    const [columns] = await connection.execute(
      "SELECT LOWER(column_name) AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='users'",
    );
    const fields = [
      'id',
      'username',
      'full_name',
      'student_id',
      'email',
      'grade',
      'role',
      'identity_type',
      'email_verified_at',
    ].filter((key) => columns.some((column) => column.name === key));
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const [users] = await connection.execute(`SELECT ${fields.join(',')} FROM users`);
    const [rows] = await connection.execute(
      `SELECT id,revision,identity_type,full_name,student_id,email,department,teacher_type,
              education_level,entry_year,claimed_user_id,claimed_at,status,active,source,alumni_group_id
       FROM registration_whitelist WHERE merged_into_id IS NULL AND
           (identity_type=? OR claimed_user_id IS NOT NULL) ORDER BY id`,
      [type],
    );
    await connection.commit();
    return rosterPeople(filters, rows, users, directory);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function createRegistrationWhitelistRouter({
  pool,
  requireAdmin,
  lockAdminStateAndTarget,
  createUniqueUserUid,
}) {
  const router = express.Router();
  router.use(async (request, response, next) => {
    try {
      const user = await requireAdmin(request, response);
      if (!user) return;
      request.whitelistAdminId = user.id;
      request.whitelistType = listType(request.query.identityType);
      response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      await ensureRegistrationWhitelistTables(pool);
      next();
    } catch (error) {
      next(error);
    }
  });
  function json(action) {
    return async (request, response, next) => {
      try {
        response.json(await action(request, request.whitelistType, request.whitelistAdminId));
      } catch (error) {
        next(error);
      }
    };
  }
  // The UI uses only /v2. Old servers do not recognize these paths and cannot
  // interpret a preview as a write. Existing clients share the same validation.
  router.get(['/template', '/v2/template'], async (request, response, next) => {
    try {
      const type = request.whitelistType;
      const buffer = await createWhitelistTemplate(type);
      response
        .attachment(`registration-whitelist-${type}.xlsx`)
        .type(XLSX_CONTENT_TYPE)
        .send(buffer);
    } catch (error) {
      next(error);
    }
  });
  router.get(
    ['/', '/v2'],
    json((request, type) => listEntries(pool, type, request.query, request.path === '/v2')),
  );
  router.post('/v2/temp', express.json(), async (request, response, next) => {
    try {
      const account = await createTempStudent(
        { pool, withWhitelistLock, lockAdminStateAndTarget, createUniqueUserUid },
        request.whitelistType,
        request.whitelistAdminId,
        request.body,
      );
      response.status(201).json(account);
    } catch (error) {
      next(error);
    }
  });
  router.post(
    ['/', '/v2'],
    express.json(),
    json((request, type, actorId) =>
      importRegistrationWhitelist(pool, [request.body || {}], {
        identityType: type,
        actorId,
        singleEntry: true,
      }),
    ),
  );
  router.post(
    ['/import', '/v2/import'],
    express.raw({ type: [XLSX_CONTENT_TYPE, 'application/octet-stream'], limit: MAX_FILE_BYTES }),
    json(async (request, type, actorId) => {
      const { identities, rowNumbers, worksheetName } = await parseRegistrationWhitelist(
        request.body,
        type,
      );
      const { mode, preview, reviewed, token } = request.query;
      if (preview !== undefined && !['0', '1'].includes(preview))
        throw new RegistrationWhitelistError('无效的预检选项');
      if (reviewed !== undefined && reviewed !== '1')
        throw new RegistrationWhitelistError('无效的核实选项');
      const summary = await importRegistrationWhitelist(pool, identities, {
        identityType: type,
        mode,
        preview: preview === '1',
        reviewed: reviewed === '1',
        token,
        workbookDigest: hash('sha256', request.body),
        rowNumbers,
        actorId,
      });
      return summary.preview ? { ...summary, worksheetName } : summary;
    }),
  );
  router.patch(
    ['/:id', '/v2/:id'],
    express.json(),
    json((request, type, actorId) =>
      changeEntry(pool, type, request.params.id, request.body || {}, actorId),
    ),
  );
  router.delete(
    '/:id',
    json((request, type, actorId) =>
      changeEntry(pool, type, request.params.id, { action: 'disable' }, actorId, {
        legacyDelete: true,
      }),
    ),
  );
  // Express recognizes error handlers by their four-argument signature.
  router.use((error, request, response, next) => {
    if (response.headersSent) return next(error);
    const defaultStatus = error instanceof RegistrationWhitelistError ? error.status : 500;
    const status = error.status === 413 ? 413 : defaultStatus;
    const message =
      { 413: '文件不能超过 5 MB', 500: '白名单操作失败，请稍后重试' }[status] ?? error.message;
    response.status(status).json({
      message,
      code: error.code || 'whitelist_error',
      errors: error.errors || [],
    });
  });
  return router;
}

module.exports = {
  RegistrationWhitelistError,
  assertRegistrationWhitelisted,
  claimRegistrationWhitelist,
  createRegistrationWhitelistRouter,
  createWhitelistTemplate,
  ensureRegistrationWhitelistTables,
  fingerprintIdentity,
  importRegistrationWhitelist,
  normalizeIdentity,
  parseRegistrationWhitelist,
  submitWhitelistRequest,
  registrationIdentityClaimed,
  validateIdentity,
  validateRegistrationIdentity,
  validateXlsxArchive,
};
