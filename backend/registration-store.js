const fs = require('node:fs/promises');
const path = require('node:path');
const { claimTrainingRoster, findTrainingRosterInvitation } = require('./training');
const {
  assertRegistrationWhitelisted,
  claimRegistrationWhitelist,
} = require('./registration-whitelist');
const { recordCommunityAgreement } = require('./registration-guard');
const { registrationCodeHash } = require('./verification');
const { emailEligibility, accountValues } = require('./registration-account');

// All reads and writes for one signup use the caller's transaction.
async function verifyAdmission(db, { identity, trainingInvite }, options) {
  const invitation = await findTrainingRosterInvitation(
    db,
    trainingInvite,
    identity.fullName,
    options,
  );
  const entry = await assertRegistrationWhitelisted(db, identity, options);
  return { entry, invitation };
}

async function storeEmailCode(connection, input, { generateEmailCode, buildExpiryDate }) {
  const { entry } = await verifyAdmission(connection, input, { lock: true });
  const { email } = entry;
  const [[snapshot]] = await connection.execute(
    `SELECT EXISTS(SELECT 1 FROM users WHERE email = ?) AS registered,
            EXISTS(SELECT 1 FROM email_verification_codes
                   WHERE email = ? AND created_at > NOW() - INTERVAL 60 SECOND) AS recent`,
    [email, email],
  );
  const denied = emailEligibility(snapshot);
  if (denied) return denied;
  const code = generateEmailCode();
  await connection.execute('DELETE FROM email_verification_codes WHERE email = ?', [email]);
  await connection.execute(
    'INSERT INTO email_verification_codes (email, code_hash, expires_at) VALUES (?, ?, ?)',
    [email, registrationCodeHash(entry, code), buildExpiryDate()],
  );
  return { value: { email, code } };
}

async function createRegisteredAccount(
  connection,
  input,
  { consumeRegistrationChallenge, createUniqueUserUid, hashPassword },
) {
  const { challenge, identity, emailCode, username, password } = input;
  // Return a failed attempt so the transaction commits its single-use challenge.
  const challengeError =
    challenge &&
    (await consumeRegistrationChallenge(connection, challenge.email, challenge.answer));
  if (challengeError) return { challengeError };
  const { entry, invitation } = await verifyAdmission(connection, input, { lock: true });
  const [[code]] = await connection.execute(
    `SELECT id FROM email_verification_codes
     WHERE email = ? AND code_hash = ? AND used_at IS NULL AND expires_at > NOW()
     ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [entry.email, registrationCodeHash(entry, emailCode)],
  );
  if (!code) throw Object.assign(new Error('邮箱验证码错误或已过期'), { status: 400 });
  const values = accountValues(entry, {
    uid: await createUniqueUserUid(connection),
    username,
    passwordHash: hashPassword(password),
  });
  const [{ insertId }] = await connection.execute(
    `INSERT INTO users (uid, username, full_name, student_id, email, password_hash, role, identity_type, grade, major, email_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    values,
  );
  await claimRegistrationWhitelist(connection, identity, insertId);
  if (invitation) await claimTrainingRoster(connection, invitation, insertId);
  await connection.execute('UPDATE email_verification_codes SET used_at = NOW() WHERE id = ?', [
    code.id,
  ]);
  await recordCommunityAgreement(connection, insertId);
  return { createdUserId: insertId };
}

async function ensureRegistrationIdentity(pool) {
  const sql = await fs.readFile(
    path.join(__dirname, '../database/migrations/080_user_registration_identity.sql'),
    'utf8',
  );
  const connection = await pool.getConnection();
  try {
    const statements = sql
      .split(';')
      .map((line) => line.trim())
      .filter(Boolean);
    const execute = (statement) =>
      connection.query(statement).catch((error) => {
        // A parallel startup may have just added this same column.
        if (statement !== 'EXECUTE identity_stmt' || error.code !== 'ER_DUP_FIELDNAME') throw error;
      });
    await statements.reduce(
      (done, statement) => done.then(() => execute(statement)),
      Promise.resolve(),
    );
  } finally {
    connection.release();
  }
}

module.exports = { ensureRegistrationIdentity, storeEmailCode, createRegisteredAccount };
