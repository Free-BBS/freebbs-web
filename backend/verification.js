const crypto = require('crypto');

const CODE_TTL_MINUTES = 10;

function generateEmailCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function hashCode(email, code) {
  return crypto
    .createHash('sha256')
    .update(`${String(email).toLowerCase()}::${code}`)
    .digest('hex');
}

// Do not accept an email reset code or a code for a different/changed roster entry.
function registrationCodeHash(entry, code) {
  const binding = entry.registrationBinding ? `:${entry.registrationBinding}` : '';
  return hashCode(
    `register:${entry.identityType}:${entry.id}:${entry.revision}:${entry.email}${binding}`,
    code,
  );
}

function buildExpiryDate() {
  const expiresAt = new Date();
  expiresAt.setMinutes(expiresAt.getMinutes() + CODE_TTL_MINUTES);
  return expiresAt;
}

module.exports = {
  CODE_TTL_MINUTES,
  buildExpiryDate,
  generateEmailCode,
  hashCode,
  registrationCodeHash,
};
