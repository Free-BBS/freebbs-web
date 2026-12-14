const assert = require('node:assert/strict');
const test = require('node:test');
const {
  COMMUNITY_AGREEMENT_VERSION,
  assertCommunityAgreement,
  generateBandChallenge,
  generateWienChallenge,
  generateAuthChallenge,
  issueRegistrationChallenge,
  consumeRegistrationChallenge,
  consumeLoginChallenge,
} = require('./registration-guard');

test('community agreement requires the actual boolean and current version', () => {
  for (const value of [undefined, false, 1, 'true', 'on', null]) {
    assert.throws(
      () =>
        assertCommunityAgreement({
          communityAgreementAccepted: value,
          communityAgreementVersion: COMMUNITY_AGREEMENT_VERSION,
        }),
      { code: 'community_agreement_required' },
    );
  }
  for (const version of [undefined, '2026-09-08', 20260909]) {
    assert.throws(
      () =>
        assertCommunityAgreement({
          communityAgreementAccepted: true,
          communityAgreementVersion: version,
        }),
      { code: 'community_agreement_version_mismatch' },
    );
  }
  assert.doesNotThrow(() =>
    assertCommunityAgreement({
      communityAgreementAccepted: true,
      communityAgreementVersion: COMMUNITY_AGREEMENT_VERSION,
    }),
  );
});

test('oscillating bands have energy peaks and valleys with four separated positive-mass candidates', () => {
  const combinations = new Set();
  const answers = new Set();
  const answerIndices = new Set();
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const { publicChallenge, answerK, tolerance } = generateBandChallenge();
    const { carrier, objective, band } = publicChallenge;
    combinations.add(`${carrier}:${objective}`);
    answers.add(answerK.toFixed(2));
    assert.deepEqual(Object.keys(publicChallenge).sort(), ['band', 'carrier', 'objective', 'type']);
    assert.equal(publicChallenge.type, 'band');
    assert.deepEqual(Object.keys(band).sort(), ['candidates', 'kMax', 'kMin', 'points']);
    assert.equal(band.points.length, 161);
    assert.equal(band.points[0].k, band.kMin);
    assert.equal(band.points.at(-1).k, band.kMax);
    assert.equal(band.candidates.length, 4);
    assert.ok(answerK > band.kMin && answerK < band.kMax);
    answerIndices.add(band.candidates.findIndex((point) => point.k === answerK));
    assert.ok(
      band.points
        .slice(1, -1)
        .some(
          (point, index) =>
            point.energy > band.points[index].energy &&
            point.energy > band.points[index + 2].energy,
        ),
      'displayed energy must have an interior maximum',
    );
    assert.ok(
      band.points
        .slice(1, -1)
        .some(
          (point, index) =>
            point.energy < band.points[index].energy &&
            point.energy < band.points[index + 2].energy,
        ),
      'displayed energy must have an interior minimum',
    );
    const masses = band.candidates.map((candidate, candidateIndex) => {
      assert.deepEqual(Object.keys(candidate), ['k']);
      if (candidateIndex) {
        const gap = candidate.k - band.candidates[candidateIndex - 1].k;
        assert.ok(gap >= 0.2, 'markers must remain visually separate');
        assert.ok(tolerance < gap / 2);
      }
      const index = band.points.findIndex((point) => point.k === candidate.k);
      assert.ok(index > 0 && index < band.points.length - 1);
      const point = band.points[index];
      const left = band.points[index - 1];
      const right = band.points[index + 1];
      const secondDerivative =
        (right.energy - 2 * point.energy + left.energy) / (point.k - left.k) ** 2;
      const mass = (carrier === 'electron' ? 1 : -1) / secondDerivative;
      assert.ok(Number.isFinite(mass) && mass > 0);
      assert.ok(Math.abs(secondDerivative) > 1, 'candidate must not approach an inflection');
      return { k: point.k, mass };
    });
    const sorted = masses.sort((a, b) => a.mass - b.mass);
    assert.ok(sorted.at(-1).mass / sorted[0].mass > 2.5);
    assert.ok(sorted[1].mass / sorted[0].mass > 1.15, 'minimum mass must be unambiguous');
    assert.ok(sorted.at(-1).mass / sorted.at(-2).mass > 1.3, 'maximum mass must be unambiguous');
    const solved = objective === 'maximum' ? sorted.at(-1) : sorted[0];
    assert.equal(solved.k, answerK);
    assert.equal(tolerance, 0.05);
  }
  assert.equal(combinations.size, 4);
  assert.deepEqual([...answerIndices].sort(), [0, 1, 2, 3]);
  assert.ok(answers.size > 40, 'answer positions must vary materially');
});

test('Wien challenges vary components and leave a usable strict startup |Q| interval', () => {
  const wienModel = require('../public/wien-oscillator-model');
  const combinations = new Set();
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const generated = generateWienChallenge();
    const { publicChallenge, circuitParameters: p } = generated;
    assert.deepEqual(Object.keys(publicChallenge).sort(), ['oscillator', 'type']);
    assert.equal(publicChallenge.type, 'wien');
    assert.equal(publicChallenge.oscillator, p);
    assert.equal(generated.answerK, 2, 'legacy band verification must fail closed');
    assert.equal(generated.tolerance, 0);
    assert.equal(wienModel.validParameters(p), true);
    assert.equal(wienModel.evaluate(p, p.rfInitialOhms).starts, false);
    assert.equal(wienModel.evaluate(p, p.rfMaxOhms).satisfies, false);
    assert.equal(wienModel.evaluate(p, p.rgOhms * (2 + 0.5 / p.qMin)).satisfies, true);
    assert.ok(p.rgOhms / p.qMin / (p.rfMaxOhms - p.rfMinOhms) >= 0.12);
    assert.ok(p.rfMinOhms < 2 * p.rgOhms);
    assert.ok(p.rfMaxOhms > (2 + 1 / p.qMin) * p.rgOhms);
    combinations.add(JSON.stringify(p));
  }
  assert.ok(combinations.size > 40);
  const types = new Set(
    Array.from({ length: 80 }, () => generateAuthChallenge().publicChallenge.type),
  );
  assert.deepEqual([...types].sort(), ['band', 'wien']);
});

test('both authentication modes recompute Wien startup and strict |Q| from stored parameters', async () => {
  const id = 'c'.repeat(64);
  const parameters = {
    rgOhms: 10000,
    rOhms: 10000,
    cFarads: 1e-8,
    rfMinOhms: 17000,
    rfMaxOhms: 25000,
    rfInitialOhms: 17000,
    qMin: 5,
  };
  for (const [purpose, consume, prefix] of [
    ['register', consumeRegistrationChallenge, 'registration'],
    ['login', consumeLoginChallenge, 'login'],
  ]) {
    for (const [resistanceOhms, accepted] of [
      [undefined, false],
      ['21000', false],
      [null, false],
      [NaN, false],
      [Infinity, false],
      [{ value: 21000 }, false],
      [0, false],
      [17000, false],
      [19999, false],
      [20000, false],
      [20000.01, true],
      [21000, true],
      [21999.99, true],
      [22000, false],
      [22000.01, false],
      [25000, false],
      [50000, false],
    ]) {
      const record = {
        email: 'student@example.invalid',
        purpose,
        answer_k: 2,
        tolerance: 0,
        expired: 0,
        consumed_at: null,
        circuit_id: id,
        circuit_parameters: JSON.stringify(parameters),
      };
      let writes = 0;
      const connection = {
        async execute(sql) {
          if (sql.startsWith('SELECT')) return [[record]];
          record.consumed_at = new Date();
          writes += 1;
          return [{ affectedRows: 1 }];
        },
      };
      const answer = {
        challengeId: id,
        resistanceOhms,
        // These client assertions cannot change the stored task or its threshold.
        type: 'band',
        k: 2,
        q: 99999,
        gain: 3.01,
        oscillator: { ...parameters, qMin: 0.1 },
      };
      const result = await consume(connection, record.email, answer);
      assert.equal(
        result?.code ?? null,
        accepted ? null : `${prefix}_captcha_incorrect`,
        `${purpose}: ${String(resistanceOhms)}`,
      );
      assert.equal(writes, 1);
      assert.equal(
        (await consume(connection, record.email, { challengeId: id, resistanceOhms: 21000 })).code,
        `${prefix}_captcha_used`,
      );
      assert.equal(writes, 1);
    }
    for (const stored of [null, '{}', '{malformed', { ...parameters, qMin: '5' }]) {
      const connection = {
        async execute(sql) {
          if (!sql.startsWith('SELECT')) return [{ affectedRows: 1 }];
          return [
            [
              {
                email: 'student@example.invalid',
                purpose,
                answer_k: 2,
                tolerance: 0,
                expired: 0,
                consumed_at: null,
                circuit_id: id,
                circuit_parameters: stored,
              },
            ],
          ];
        },
      };
      assert.equal(
        (
          await consume(connection, 'student@example.invalid', {
            challengeId: id,
            resistanceOhms: 21000,
          })
        ).code,
        `${prefix}_captcha_incorrect`,
      );
    }
  }
});

test('login and registration accept free positions through the inclusive tolerance boundary', async () => {
  for (const [purpose, consume, prefix] of [
    ['register', consumeRegistrationChallenge, 'registration'],
    ['login', consumeLoginChallenge, 'login'],
  ]) {
    for (const answer of [-0.5, 0.5]) {
      for (const offset of [-0.2, -0.050001, -0.05, -0.04, 0, 0.04, 0.05, 0.050001, 0.2]) {
        let consumed = false;
        const connection = {
          async execute(sql) {
            if (sql.startsWith('SELECT')) {
              return [
                [
                  {
                    email: 'student@example.invalid',
                    purpose,
                    answer_k: answer,
                    tolerance: 0.05,
                    expired: 0,
                    consumed_at: null,
                  },
                ],
              ];
            }
            consumed = true;
            return [{ affectedRows: 1 }];
          },
        };
        const result = await consume(connection, 'student@example.invalid', {
          challengeId: 'b'.repeat(64),
          k: answer + offset,
        });
        const label = `${purpose}: answer ${answer}, offset ${offset}`;
        if (Math.abs(offset) <= 0.05) {
          assert.equal(result, null, label);
        } else {
          assert.equal(result.code, `${prefix}_captcha_incorrect`, label);
        }
        assert.equal(consumed, true, label);
      }
    }
  }
});

test('captcha rejects client coercion, expires, binds email, and has one attempt', async () => {
  const id = 'a'.repeat(64);
  let record;
  let writes;
  const connection = {
    async execute(sql) {
      if (sql.startsWith('SELECT')) return [[record]];
      writes += 1;
      record.consumed_at = new Date();
      return [{ affectedRows: 1 }];
    },
  };
  function reset(overrides = {}) {
    record = {
      email: 'student@example.invalid',
      purpose: 'register',
      answer_k: 0.5,
      tolerance: 0.12,
      expired: 0,
      consumed_at: null,
      ...overrides,
    };
    writes = 0;
  }
  for (const k of [undefined, '0.5', null, NaN, Infinity, {}, 1.1, -1.1, 0]) {
    reset();
    const error = await consumeRegistrationChallenge(connection, record.email, {
      challengeId: id,
      k,
    });
    assert.equal(error.code, 'registration_captcha_incorrect', String(k));
    assert.equal(writes, 1);
    const replay = await consumeRegistrationChallenge(connection, record.email, {
      challengeId: id,
      k: 0.5,
    });
    assert.equal(replay.code, 'registration_captcha_used');
    assert.equal(writes, 1);
  }
  reset({ expired: 1 });
  assert.equal(
    (await consumeRegistrationChallenge(connection, record.email, { challengeId: id, k: 0.5 }))
      .code,
    'registration_captcha_expired',
  );
  assert.equal(writes, 0);
  reset();
  assert.equal(
    (
      await consumeRegistrationChallenge(connection, 'someone-else@example.invalid', {
        challengeId: id,
        k: 0.5,
      })
    ).code,
    'registration_captcha_invalid',
  );
  assert.equal(writes, 0);
  for (const captcha of [null, {}, { challengeId: 'fabricated', k: 0.5 }]) {
    assert.equal(
      (await consumeRegistrationChallenge(connection, record.email, captcha)).code,
      'registration_captcha_required',
    );
  }
  assert.equal(
    await consumeRegistrationChallenge(connection, record.email, { challengeId: id, k: 0.5 }),
    null,
  );
  assert.equal(writes, 1);
  reset();
  assert.equal(
    (await consumeLoginChallenge(connection, record.email, { challengeId: id, k: 0.5 })).code,
    'login_captcha_invalid',
  );
  assert.equal(writes, 0);
  reset({ purpose: 'login' });
  assert.equal(
    (await consumeRegistrationChallenge(connection, record.email, { challengeId: id, k: 0.5 }))
      .code,
    'registration_captcha_invalid',
  );
  assert.equal(writes, 0);
  assert.equal(
    await consumeLoginChallenge(connection, '  STUDENT@example.invalid  ', {
      challengeId: id,
      k: 0.5,
    }),
    null,
  );
  assert.equal(writes, 1);
});

test('registration supports explicit question types and bounded knapsack problems', () => {
  for (const type of ['wien', 'band', 'knapsack']) {
    assert.equal(generateAuthChallenge(type).publicChallenge.type, type);
  }
  assert.throws(() => generateAuthChallenge('unknown'), {
    code: 'registration_captcha_invalid_type',
  });
  for (let sample = 0; sample < 40; sample += 1) {
    const puzzle = generateAuthChallenge('knapsack').publicChallenge;
    assert.deepEqual(Object.keys(puzzle).sort(), ['capacity', 'items', 'type']);
    assert.ok(puzzle.items.length > 1 && puzzle.items.length <= 7);
    assert.ok(
      puzzle.items.every(
        ({ weight, value }) => weight > 0 && weight <= puzzle.capacity && value > 0,
      ),
    );
    assert.ok(puzzle.items.reduce((sum, item) => sum + item.weight, 0) > puzzle.capacity);
  }
});

test('knapsack uses stored weights, accepts tied optima and consumes every attempt once', async () => {
  const challengeId = 'a'.repeat(64);
  const email = 'student@example.invalid';
  const parameters = {
    type: 'knapsack',
    capacity: 5,
    items: [
      { weight: 2, value: 6 },
      { weight: 3, value: 4 },
      { weight: 5, value: 10 },
    ],
  };
  for (const [selected, valid] of [
    [[0, 1], true],
    [[2], true],
    [[1, 0], true],
    [[0, 2], false],
    [[1], false],
    [[0, 0], false],
    [[0, 3], false],
    [['2'], false],
    [[-1], false],
    [[], false],
    [null, false],
  ]) {
    const row = {
      email,
      purpose: 'register',
      circuit_id: challengeId,
      circuit_parameters: JSON.stringify(parameters),
    };
    const connection = {
      async execute(sql) {
        if (sql.startsWith('SELECT')) return [[row]];
        assert.match(sql, /SET consumed_at/);
        row.consumed_at = new Date();
        return [{ affectedRows: 1 }];
      },
    };
    const answer = { challengeId, selected, type: 'band', k: 0, capacity: 100, value: 999 };
    const result = await consumeRegistrationChallenge(connection, email, answer);
    assert.equal(result?.code ?? null, valid ? null : 'registration_captcha_incorrect');
    assert.equal(
      (await consumeRegistrationChallenge(connection, email, answer)).code,
      'registration_captcha_used',
    );
  }
});

test('issued knapsacks persist the exact displayed items and accept a best subset', async () => {
  const email = 'student@example.invalid';
  const row = {};
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.startsWith('SELECT UNIX_TIMESTAMP')) return [[{ now_seconds: 1800000000 }]];
      if (sql.startsWith('INSERT INTO registration_challenges')) {
        [row.id, row.email, row.purpose, row.answer_k, row.tolerance] = params;
      } else if (sql.startsWith('INSERT INTO registration_challenge_circuits')) {
        [row.circuit_id, row.circuit_parameters] = params;
      } else if (sql.startsWith('SELECT')) return [[row]];
      return [{ affectedRows: 1 }];
    },
  };
  const pool = {
    async getConnection() {
      return connection;
    },
    async execute() {},
  };
  const { challengeId, items, capacity, type } = await issueRegistrationChallenge(pool, {
    email,
    type: 'knapsack',
  });
  assert.equal(row.circuit_id, challengeId);
  assert.deepEqual(JSON.parse(row.circuit_parameters), { type, items, capacity });
  let selected = [];
  let best = 0;
  for (let mask = 1; mask < 2 ** items.length; mask += 1) {
    const indexes = items.map((_, i) => i).filter((i) => mask & (1 << i));
    const weight = indexes.reduce((sum, i) => sum + items[i].weight, 0);
    const value = indexes.reduce((sum, i) => sum + items[i].value, 0);
    if (weight <= capacity && value > best) {
      best = value;
      selected = indexes;
    }
  }
  assert.equal(
    await consumeRegistrationChallenge(connection, email, { challengeId, selected }),
    null,
  );
});
