const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const wienModel = require('../public/wien-oscillator-model');

const COMMUNITY_AGREEMENT_VERSION = '2026-09-09';
const CHALLENGE_TTL_SECONDS = 300;
const ANSWER_TOLERANCE = 0.05;
const CANDIDATE_SPACING = 0.2;
const schemaPromises = new WeakMap();

class RegistrationGuardError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function assertCommunityAgreement(body = {}) {
  if (body.communityAgreementAccepted !== true) {
    throw new RegistrationGuardError('请阅读并同意社区公约', 'community_agreement_required');
  }
  if (body.communityAgreementVersion !== COMMUNITY_AGREEMENT_VERSION) {
    throw new RegistrationGuardError(
      '社区公约已更新，请刷新页面后阅读并重新同意',
      'community_agreement_version_mismatch',
    );
  }
}

function randomBetween(min, max) {
  return min + (crypto.randomInt(0, 1000000) / 1000000) * (max - min);
}

function shuffle(values) {
  const shuffled = [...values];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = crypto.randomInt(index + 1);
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

function selectCandidates(buckets, selected = []) {
  if (selected.length === buckets.length) return selected;
  for (const candidate of buckets[selected.length]) {
    if (selected.some((item) => Math.abs(item.k - candidate.k) < CANDIDATE_SPACING)) continue;
    const result = selectCandidates(buckets, [...selected, candidate]);
    if (result) return result;
  }
  return null;
}

function generateBandChallenge() {
  const carrier = crypto.randomInt(2) ? 'electron' : 'hole';
  const objective = crypto.randomInt(2) ? 'maximum' : 'minimum';
  const sign = carrier === 'electron' ? 1 : -1;
  // Display two complete periods, with real energy maxima and minima. Curvature
  // changes sign on the full band; compare masses ONLY at the marked candidates.
  // m_e = hbar²/E'', m_h = -hbar²/E'': each candidate has the required sign and
  // stays well away from zero curvature, where effective mass would diverge.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const phase = randomBetween(-1, 1);
    const amplitude = randomBetween(0.9, 1.3);
    const harmonic = randomBetween(0.06, 0.12);
    const harmonicPhase = randomBetween(-Math.PI, Math.PI);
    const tilt = randomBetween(-0.08, 0.08);
    const offset = randomBetween(-0.3, 0.3);
    const omega = 2 * Math.PI;
    const samples = Array.from({ length: 161 }, (_, index) => {
      const k = Number((-1 + index / 80).toFixed(6));
      const angle = omega * (k - phase);
      const energy =
        amplitude * (Math.sin(angle) + harmonic * Math.sin(2 * angle + harmonicPhase)) +
        tilt * k +
        offset;
      const curvature =
        -sign *
        amplitude *
        omega ** 2 *
        (Math.sin(angle) + 4 * harmonic * Math.sin(2 * angle + harmonicPhase));
      return { k, energy: Number(energy.toFixed(9)), curvature };
    });
    const interior = samples.slice(3, -3);
    const largestCurvature = Math.max(...interior.map((point) => point.curvature));
    // Separate curvature tiers give unique mass extrema with a visible contrast.
    // Random selection and phase keep the answer's left-to-right position varied.
    const buckets = [
      [0.25, 0.34],
      [0.47, 0.56],
      [0.68, 0.77],
      [0.91, 1.001],
    ].map(([lower, upper]) =>
      shuffle(
        interior.filter(
          (point) =>
            point.curvature >= lower * largestCurvature &&
            point.curvature <= upper * largestCurvature,
        ),
      ),
    );
    const selected = selectCandidates(buckets);
    if (!selected) continue;
    const answerK = (objective === 'maximum' ? selected[0] : selected.at(-1)).k;
    const candidates = selected.map(({ k }) => ({ k })).sort((a, b) => a.k - b.k);
    const points = samples.map(({ k, energy }) => ({ k, energy }));
    return {
      publicChallenge: {
        type: 'band',
        carrier,
        objective,
        band: { points, candidates, kMin: -1, kMax: 1 },
      },
      answerK,
      tolerance: ANSWER_TOLERANCE,
    };
  }
  throw new Error('Could not generate separated positive-mass band candidates');
}

function generateWienChallenge() {
  const choose = (values) => values[crypto.randomInt(values.length)];
  const rgOhms = choose([6800, 8200, 10000, 12000, 15000]);
  const rfMinOhms = Math.round(rgOhms * choose([1.65, 1.7, 1.75, 1.8]));
  const rfMaxOhms = Math.round(rgOhms * choose([2.4, 2.45, 2.5]));
  const oscillator = {
    rgOhms,
    rOhms: choose([6800, 10000, 15000, 22000]),
    cFarads: choose([10e-9, 22e-9, 47e-9]),
    rfMinOhms,
    rfMaxOhms,
    rfInitialOhms: rfMinOhms,
    qMin: choose([4, 5, 6, 8]),
  };
  // The strict feasible interval is (2 Rg, (2 + 1/qMin) Rg), spanning at
  // least 14% of the slider. Initial gain is below startup; the upper end
  // starts but has insufficient startup pole |Q|, so both conditions matter.
  return {
    publicChallenge: { type: 'wien', oscillator },
    circuitParameters: oscillator,
    // An old deployment interpreting this as a band row must reject it.
    answerK: 2,
    tolerance: 0,
  };
}

function generateKnapsackChallenge() {
  // The two lightest items fit together, but even the four lightest cannot all fit.
  const capacity = crypto.randomInt(8, 11);
  const items = shuffle([2, 3, 3, 4, 5, 6]).map((weight) => ({
    weight,
    value: crypto.randomInt(4, 16),
  }));
  const publicChallenge = { type: 'knapsack', capacity, items };
  return { publicChallenge, answerK: 2, tolerance: 0 };
}

function solvesKnapsack({ capacity, items }, selected) {
  if (
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > 10 ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 7 ||
    !items.every(
      (item) =>
        Number.isInteger(item?.weight) &&
        item.weight > 0 &&
        Number.isInteger(item.value) &&
        item.value > 0,
    ) ||
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > items.length ||
    new Set(selected).size !== selected.length ||
    !selected.every((index) => Number.isInteger(index) && index >= 0 && index < items.length)
  )
    return false;
  const weight = selected.reduce((sum, index) => sum + items[index].weight, 0);
  if (weight > capacity) return false;

  // Descending capacity ensures each product is used at most once.
  const best = Array(capacity + 1).fill(0);
  for (const item of items) {
    for (let limit = capacity; limit >= item.weight; limit -= 1) {
      best[limit] = Math.max(best[limit], best[limit - item.weight] + item.value);
    }
  }
  return selected.reduce((sum, index) => sum + items[index].value, 0) === best[capacity];
}

function generateAuthChallenge(type) {
  if (type === 'knapsack') return generateKnapsackChallenge();
  if (type === 'wien') return generateWienChallenge();
  if (type === 'band') return generateBandChallenge();
  if (type !== undefined) {
    throw new RegistrationGuardError('请选择有效的验证题型', 'registration_captcha_invalid_type');
  }
  // Older clients and login only understand the two physics challenges.
  return crypto.randomInt(2) === 0 ? generateBandChallenge() : generateWienChallenge();
}

async function ensureRegistrationGuardTables(pool) {
  if (!schemaPromises.has(pool)) {
    schemaPromises.set(
      pool,
      (async () => {
        for (const file of ['030_registration_guard.sql', '031_auth_circuit_challenges.sql']) {
          const migration = await fs.readFile(
            path.join(__dirname, '..', 'database', 'migrations', file),
            'utf8',
          );
          for (const statement of migration
            .split(';')
            .map((item) => item.trim())
            .filter(Boolean)) {
            await pool.execute(statement);
          }
        }
      })().catch((error) => {
        schemaPromises.delete(pool);
        throw error;
      }),
    );
  }
  await schemaPromises.get(pool);
}

async function issueAuthChallenge(pool, { identity, purpose, type }) {
  const normalizedIdentity = typeof identity === 'string' ? identity.trim().toLowerCase() : '';
  const prefix = purpose === 'login' ? 'login_captcha' : 'registration_captcha';
  if (
    !normalizedIdentity ||
    normalizedIdentity.length > 128 ||
    (purpose === 'register' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedIdentity))
  ) {
    throw new RegistrationGuardError(
      purpose === 'login' ? '请输入有效的用户名或邮箱' : '请输入有效邮箱地址',
      `${prefix}_invalid_identity`,
    );
  }
  const connection = await pool.getConnection();
  let result;
  try {
    await connection.beginTransaction();
    const [[clock]] = await connection.execute('SELECT UNIX_TIMESTAMP(NOW()) AS now_seconds');
    const nowSeconds = Number(clock.now_seconds);
    const challengeId = crypto.randomBytes(32).toString('hex');
    const generated = generateAuthChallenge(type);
    const expirySeconds = nowSeconds + CHALLENGE_TTL_SECONDS;
    await connection.execute(
      `INSERT INTO registration_challenges (id, email, purpose, answer_k, tolerance, expires_at)
         VALUES (?, ?, ?, ?, ?, FROM_UNIXTIME(?))`,
      [
        challengeId,
        normalizedIdentity,
        purpose,
        generated.answerK,
        generated.tolerance,
        expirySeconds,
      ],
    );
    // The existing JSON side table holds parameters for non-band challenges.
    const parameters =
      generated.publicChallenge.type === 'knapsack'
        ? generated.publicChallenge
        : generated.circuitParameters;
    if (parameters) {
      await connection.execute(
        'INSERT INTO registration_challenge_circuits (challenge_id, parameters) VALUES (?, ?)',
        [challengeId, JSON.stringify(parameters)],
      );
    }
    result = {
      challengeId,
      expiresAt: new Date(expirySeconds * 1000).toISOString(),
      ...generated.publicChallenge,
      communityAgreementVersion: COMMUNITY_AGREEMENT_VERSION,
    };
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  // Bounded cleanup preserves all current challenges.
  await pool.execute(
    'DELETE FROM registration_challenges WHERE expires_at < NOW() - INTERVAL 1 DAY LIMIT 100',
  );
  return result;
}

async function issueRegistrationChallenge(pool, { email, type }) {
  return issueAuthChallenge(pool, { identity: email, purpose: 'register', type });
}

async function issueLoginChallenge(pool, { identifier }) {
  return issueAuthChallenge(pool, { identity: identifier, purpose: 'login' });
}

// The caller must hold a transaction. Errors are RETURNED so incorrect answers
// can commit consumption; successful answers commit atomically with user creation.
async function consumeAuthChallenge(connection, identity, captcha, purpose) {
  const prefix = purpose === 'login' ? 'login_captcha' : 'registration_captcha';
  if (
    !captcha ||
    typeof captcha.challengeId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(captcha.challengeId)
  ) {
    return new RegistrationGuardError('请完成互动验证', `${prefix}_required`);
  }
  const [[challenge]] = await connection.execute(
    `SELECT challenge.email, challenge.purpose, challenge.answer_k, challenge.tolerance,
            challenge.consumed_at, challenge.expires_at <= NOW() AS expired,
            circuit.challenge_id AS circuit_id, circuit.parameters AS circuit_parameters
     FROM registration_challenges AS challenge
     LEFT JOIN registration_challenge_circuits AS circuit ON circuit.challenge_id = challenge.id
     WHERE challenge.id = ? FOR UPDATE`,
    [captcha.challengeId],
  );
  if (!challenge || challenge.email !== identity || challenge.purpose !== purpose) {
    return new RegistrationGuardError('互动验证无效，请重新验证', `${prefix}_invalid`);
  }
  if (challenge.consumed_at) {
    return new RegistrationGuardError('本题已使用，请换一道题重新验证', `${prefix}_used`);
  }
  if (Number(challenge.expired)) {
    return new RegistrationGuardError('互动验证已过期，请换一道题', `${prefix}_expired`);
  }
  await connection.execute('UPDATE registration_challenges SET consumed_at = NOW() WHERE id = ?', [
    captcha.challengeId,
  ]);
  if (challenge.circuit_id) {
    let parameters;
    try {
      parameters =
        typeof challenge.circuit_parameters === 'string'
          ? JSON.parse(challenge.circuit_parameters)
          : challenge.circuit_parameters;
    } catch {
      parameters = null;
    }
    if (parameters?.type === 'knapsack') {
      if (purpose === 'register' && solvesKnapsack(parameters, captcha.selected)) return null;
      return new RegistrationGuardError(
        '请在不超重的前提下选出总价值最高的组合。请换一道题再试',
        `${prefix}_incorrect`,
      );
    }
    if (
      !wienModel.validParameters(parameters) ||
      typeof captcha.resistanceOhms !== 'number' ||
      !Number.isFinite(captcha.resistanceOhms) ||
      !wienModel.evaluate(parameters, captcha.resistanceOhms).satisfies
    ) {
      return new RegistrationGuardError(
        '阻值还不合适：请同时满足起振和起振极点 |Q| 要求。请换一道题再试',
        `${prefix}_incorrect`,
      );
    }
    return null;
  }
  if (
    typeof captcha.k !== 'number' ||
    !Number.isFinite(captcha.k) ||
    captcha.k < -1 ||
    captcha.k > 1 ||
    // k lies in [-1, 1]; allow only floating-point roundoff at the inclusive boundary.
    Math.abs(captcha.k - Number(challenge.answer_k)) > Number(challenge.tolerance) + Number.EPSILON
  ) {
    return new RegistrationGuardError(
      '位置还不准确：请在标记位置中比较有效质量，二阶导数绝对值越小，质量越大。请换一道题再试',
      `${prefix}_incorrect`,
    );
  }
  return null;
}

async function consumeRegistrationChallenge(connection, email, captcha) {
  return consumeAuthChallenge(connection, email, captcha, 'register');
}

async function consumeLoginChallenge(connection, identifier, captcha) {
  return consumeAuthChallenge(connection, identifier.trim().toLowerCase(), captcha, 'login');
}

async function recordCommunityAgreement(connection, userId) {
  await connection.execute(
    'INSERT INTO user_community_agreements (user_id, agreement_version, accepted_at) VALUES (?, ?, NOW())',
    [userId, COMMUNITY_AGREEMENT_VERSION],
  );
}

module.exports = {
  COMMUNITY_AGREEMENT_VERSION,
  CHALLENGE_TTL_SECONDS,
  assertCommunityAgreement,
  generateBandChallenge,
  generateWienChallenge,
  generateAuthChallenge,
  ensureRegistrationGuardTables,
  issueRegistrationChallenge,
  issueLoginChallenge,
  consumeRegistrationChallenge,
  consumeLoginChallenge,
  recordCommunityAgreement,
};
