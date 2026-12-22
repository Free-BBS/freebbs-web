const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  isolatedMysqlConfig,
  assertIsolatedMysql,
} = require('../backend/test-helpers/isolated-mysql');
const {
  TEST_FILES,
  testEnvironment,
  REQUIRED_MYSQL_TESTS,
  selectMysqlTests,
  validateMysqlTestOutput,
} = require('./test-mysql-isolated');

const unixSocket = '/tmp/freebbs-mysql-qa-Ab1234/mysql.sock';
const windowsPipe = String.raw`\\.\pipe\freebbs-mysql-qa-0123456789abcdef0123456789abcdef`;
const legacyPipe = String.raw`\\.\pipe\freebbs-admin-rewards-qa`;

test('isolated MySQL accepts dedicated Unix, Windows and explicitly named legacy QA transports', () => {
  for (const socketPath of [unixSocket, windowsPipe]) {
    assert.deepEqual(
      isolatedMysqlConfig('LEGACY_SOCKET', {
        FREEBBS_TEST_MYSQL_SOCKET: socketPath,
        LEGACY_SOCKET: '/tmp/mysql.sock',
        MYSQL_HOST: 'production.example',
        MYSQL_USER: 'production-user',
        MYSQL_PASSWORD: 'production-password',
        MYSQL_DATABASE: 'production-database',
      }),
      { socketPath, user: 'root', password: '' },
    );
  }
  assert.deepEqual(
    isolatedMysqlConfig('ADMIN_TEST_MYSQL_SOCKET', {
      ADMIN_TEST_MYSQL_SOCKET: legacyPipe,
    }),
    { socketPath: legacyPipe, user: 'root', password: '' },
  );
});

test('isolated MySQL rejects ordinary sockets, relative paths, production pipes and TCP-only configuration', () => {
  for (const socketPath of [
    '/tmp/mysql.sock',
    'mysql.sock',
    '../mysql.sock',
    'freebbs-mysql-qa-Ab1234/mysql.sock',
    '/tmp/freebbs-mysql-qa-Ab1234/../mysql.sock',
    String.raw`\\.\pipe\freebbs-production`,
    String.raw`\\.\pipe\freebbs-mysql-qa-invalid`,
  ]) {
    assert.throws(
      () =>
        isolatedMysqlConfig('LEGACY_SOCKET', {
          FREEBBS_TEST_MYSQL_SOCKET: socketPath,
          LEGACY_SOCKET: legacyPipe,
        }),
      /dedicated FREE BBS QA socket/,
      'an invalid global transport must not fall back to a legacy socket',
    );
  }
  assert.throws(
    () =>
      isolatedMysqlConfig('LEGACY_SOCKET', {
        MYSQL_HOST: 'production.example',
        MYSQL_PORT: '3306',
        MYSQL_USER: 'production-user',
        MYSQL_PASSWORD: 'production-password',
        MYSQL_DATABASE: 'production-database',
        DB_HOST: 'production.example',
      }),
    /explicit isolated MySQL socket/,
  );
});

test('server isolation verification only reads skip_networking and rejects network-enabled servers', async () => {
  for (const isolated of [1, '1', 0, '0', null, false, undefined, 2]) {
    const queries = [];
    const connection = {
      async query(sql) {
        queries.push(sql);
        return [[{ isolated }]];
      },
    };
    if (isolated === 1 || isolated === '1') await assertIsolatedMysql(connection);
    else await assert.rejects(assertIsolatedMysql(connection), /must disable networking/);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /^SELECT\s+@@skip_networking\s+AS\s+isolated\s*;?$/i);
  }
});

test('the isolated runner removes inherited database targets and Node hooks without mutating its environment', () => {
  const original = Object.freeze({
    PATH: 'preserved-tool-path',
    PYTHON: 'preserved-python',
    PYTHONUTF8: '0',
    PYTHONIOENCODING: 'ascii',
    MYSQL_HOST: 'production.example',
    MYSQL_PORT: '3306',
    MYSQL_SOCKET: '/tmp/mysql.sock',
    MYSQL_DATABASE: 'production-database',
    MYSQL_USER: 'production-user',
    MYSQL_PASSWORD: 'production-password',
    MYSQL_SSL_CA: '/production/ca.pem',
    DB_HOST: 'production.example',
    DB_PASSWORD: 'production-password',
    DATABASE_URL: 'mysql://production.example/database',
    BACKEND_IP: 'production.example',
    FREEBBS_TEST_MYSQL_SOCKET: '/tmp/mysql.sock',
    FREEBBS_TEST_MYSQL_PASSWORD: 'production-password',
    USERNAME_TEST_MYSQL_HOST: 'production.example',
    USERNAME_TEST_MYSQL_PORT: '3306',
    USERNAME_TEST_MYSQL_USER: 'production-user',
    USERNAME_TEST_MYSQL_PASSWORD: 'production-password',
    NOTIFICATIONS_MYSQL_HOST: 'production.example',
    NOTIFICATIONS_MYSQL_PORT: '3306',
    NOTIFICATIONS_MYSQL_USER: 'production-user',
    NOTIFICATIONS_MYSQL_PASSWORD: 'production-password',
    SURVEY_TEST_MYSQL_SOCKET: '/tmp/mysql.sock',
    SURVEY_TEST_MYSQL_PORT: '3306',
    SURVEY_TEST_MYSQL_USER: 'production-user',
    SURVEY_TEST_MYSQL_PASSWORD: 'production-password',
    NODE_OPTIONS: '--require /production/hook.js',
    NODE_TEST_CONTEXT: 'child-v8',
    RUN_UNRELATED_INTEGRATION: '1',
  });
  const snapshot = { ...original };
  const env = testEnvironment(unixSocket, original);
  assert.deepEqual(original, snapshot);
  assert.equal(env.PATH, original.PATH);
  assert.equal(env.PYTHON, original.PYTHON);
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.FREEBBS_TEST_MYSQL_SOCKET, unixSocket);
  assert.equal(env.MYSQL_SOCKET, unixSocket);
  assert.equal(env.MYSQL_USER, 'root');
  assert.equal(env.MYSQL_PASSWORD, '');
  assert.equal(env.BACKEND_IP, '127.0.0.1');
  for (const key of Object.keys(original)) {
    if (
      ![
        'PATH',
        'PYTHON',
        'PYTHONUTF8',
        'PYTHONIOENCODING',
        'FREEBBS_TEST_MYSQL_SOCKET',
        'MYSQL_SOCKET',
        'MYSQL_USER',
        'MYSQL_PASSWORD',
        'BACKEND_IP',
      ].includes(key)
    )
      assert.equal(Object.hasOwn(env, key), false, `${key} must not leak into the test process`);
  }
});

test('the isolated runner enables its named test files with matching database opt-ins', () => {
  const expected = [
    'backend/discussion-moderation.mysql.test.js',
    'backend/moderation-privacy.mysql.test.js',
    'backend/moderation-audit.mysql.test.js',
    'backend/moderation-automation-store.mysql.test.js',
    'backend/moderation-settings.mysql.test.js',
    'backend/moderation-retention.mysql.test.js',
    'backend/privacy-policy.mysql.test.js',
    'backend/ai-dialog-export.mysql.test.js',
    'backend/data-retention.mysql.test.js',
    'backend/language-lab.mysql.test.js',
    'backend/profile-activity.mysql.test.js',
    'backend/circuit-progress.test.js',
    'backend/wallet-ledger.test.js',
    'backend/economy-rewards.mysql.test.js',
    'backend/admin-rewards.mysql.test.js',
    'backend/economy-sales.mysql.test.js',
    'backend/ranch-bicycle-refund.mysql.test.js',
    'backend/onboarding-reward.mysql.test.js',
    'backend/username-changes.test.js',
    'backend/login-rate-limit.test.js',
    'backend/notifications.test.js',
    'backend/registration-whitelist.test.js',
    'backend/surveys.test.js',
    'backend/community.integration.test.js',
    'backend/workbench-schedule-planner.mysql.test.js',
    'backend/course-schedule.mysql.test.js',
    'backend/teacher-accounts.mysql.test.js',
    'backend/user-certifications.mysql.test.js',
    'backend/schedule-series.mysql.test.js',
    'backend/learning-research.mysql.test.js',
  ];
  assert.deepEqual([...TEST_FILES].sort(), expected.sort());
  assert.equal(new Set(TEST_FILES).size, 30);
  for (const file of TEST_FILES)
    assert.equal(fs.existsSync(path.join(__dirname, '..', file)), true);
  const env = testEnvironment(windowsPipe, {});
  for (const key of [
    'RUN_MODERATION_MYSQL',
    'RUN_ADMIN_REWARDS_MYSQL',
    'RUN_ECONOMY_MYSQL',
    'RUN_BONE_SALES_MYSQL',
    'RUN_BICYCLE_REFUND_MYSQL',
    'RUN_ONBOARDING_REWARD_MYSQL',
    'RUN_USERNAME_INTEGRATION',
    'RUN_LOGIN_RATE_MYSQL',
    'RUN_COMMUNITY_INTEGRATION',
    'RUN_WORKBENCH_MYSQL',
    'RUN_PROFILE_ACTIVITY_MYSQL',
    'NOTIFICATIONS_MYSQL_TEST',
    'WHITELIST_TEST_MYSQL',
  ])
    assert.equal(env[key], '1', `${key} must enable its integration tests`);
  assert.equal(env.FREEBBS_TEST_MYSQL_SOCKET, windowsPipe);
  assert.equal(env.MYSQL_SOCKET, windowsPipe);
});

test('the isolated runner requires successful top-level evidence for all live MySQL tests', () => {
  assert.equal(REQUIRED_MYSQL_TESTS.length, 30);
  assert.ok(
    REQUIRED_MYSQL_TESTS.includes(
      'isolated MySQL: verified identities, notices, privacy, concurrent review and enterprise provisioning',
    ),
  );
  const successes = REQUIRED_MYSQL_TESTS.map((name, index) => `ok ${index + 1} - ${name}`);
  const summary = '# fail 0\n# skipped 0\n';
  const complete = `${successes.join('\n')}\n${summary}`;
  assert.doesNotThrow(() => validateMysqlTestOutput(complete));
  const research = REQUIRED_MYSQL_TESTS.filter((name) => /learning research/.test(name));
  assert.equal(research.length, 1);
  assert.doesNotThrow(() => validateMysqlTestOutput(`ok 1 - ${research[0]}\n${summary}`, research));
  assert.throws(
    () => validateMysqlTestOutput(summary, research),
    /required MySQL test did not run/,
  );
  for (const [index, name] of REQUIRED_MYSQL_TESTS.entries()) {
    const missing = successes.filter((_line, candidate) => candidate !== index);
    assert.throws(
      () => validateMysqlTestOutput(`${missing.join('\n')}\n${summary}`),
      /required MySQL test did not run/,
      `omitting ${name} must fail even when the remaining tests pass`,
    );
  }
  assert.throws(
    () => validateMysqlTestOutput(complete.replace('# skipped 0', '# skipped 1')),
    /must not skip any test/,
  );
  assert.throws(
    () => validateMysqlTestOutput(complete.replace('# fail 0', '# fail 1')),
    /must not fail any test/,
  );
  assert.throws(() => validateMysqlTestOutput(successes.join('\n')), /must not skip any test/);
  const nested = successes.map((line) => `    ${line}`).join('\n');
  assert.throws(
    () => validateMysqlTestOutput(`${nested}\n${summary}`),
    /required MySQL test did not run/,
  );
  const fileOnly = TEST_FILES.map((file, index) => `ok ${index + 1} - ${file}`).join('\n');
  assert.throws(
    () => validateMysqlTestOutput(`${fileOnly}\n${summary}`),
    /required MySQL test did not run/,
  );
});

test('moderation-only requires publication, privacy and policy audit suite results', () => {
  const selected = selectMysqlTests(['--moderation-only']);
  assert.deepEqual(selected.testFiles, [
    'backend/discussion-moderation.mysql.test.js',
    'backend/moderation-privacy.mysql.test.js',
    'backend/moderation-audit.mysql.test.js',
    'backend/moderation-automation-store.mysql.test.js',
    'backend/moderation-settings.mysql.test.js',
    'backend/moderation-retention.mysql.test.js',
    'backend/privacy-policy.mysql.test.js',
    'backend/ai-dialog-export.mysql.test.js',
    'backend/data-retention.mysql.test.js',
  ]);
  assert.deepEqual(selected.requiredTests, [
    'isolated MySQL: moderation publication, retries, permissions, attachments and retention are atomic',
    'isolated MySQL: local privacy previews enforce directory matching, authority and immutable evidence',
    'isolated MySQL: policy audit preserves authority, feedback, synthetic exports and expiry across restarts',
    'isolated MySQL: automatic moderation leases, publication, pause and withdrawal are atomic',
    'isolated MySQL: moderation settings isolate MAX and preserve atomic credential snapshots',
    'isolated MySQL: ninety-day moderation retention upgrades only live evidence atomically',
    'isolated MySQL: privacy consent persists across restarts and concurrent confirmations without first-login bypass',
    'isolated MySQL: scoped AI chat exports persist audits and exclude unselected conversations',
    'isolated MySQL: read-only retention uses calendar anniversaries and preserves newer, undated and active AI records',
  ]);
  const success = selected.requiredTests
    .map((name, index) => `ok ${index + 1} - ${name}`)
    .join('\n');
  const summary = '# fail 0\n# skipped 0\n';
  const complete = `${success}\n${summary}`;
  const validate = (output) => validateMysqlTestOutput(output, selected.requiredTests);
  assert.doesNotThrow(() => validate(complete));
  assert.throws(
    () => validate(`ok 1 - ${selected.requiredTests[0]}\n${summary}`),
    /required MySQL test did not run/,
  );
  assert.throws(() => validate(summary), /required MySQL test did not run/);
  assert.throws(() => validate(`    ${success}\n${summary}`), /required MySQL test did not run/);
  assert.throws(
    () => validate(`ok 1 - backend/discussion-moderation.mysql.test.js\n${summary}`),
    /required MySQL test did not run/,
  );
  assert.throws(
    () => validate(complete.replace('# skipped 0', '# skipped 1')),
    /must not skip any test/,
  );
  assert.throws(() => validate(complete.replace('# fail 0', '# fail 1')), /must not fail any test/);
});

test('isolated suite selection preserves the default and rejects ambiguous subset flags', () => {
  const selected = selectMysqlTests();
  assert.deepEqual(selected.testFiles, TEST_FILES);
  assert.deepEqual(selected.requiredTests, REQUIRED_MYSQL_TESTS);
  assert.notEqual(selected.testFiles, TEST_FILES);
  const auth = selectMysqlTests(['--auth-only']);
  assert.equal(auth.testFiles.length, 6);
  assert.equal(auth.requiredTests.length, 6);
  assert.ok(auth.testFiles.includes('backend/registration-whitelist.test.js'));
  assert.ok(auth.testFiles.includes('backend/community.integration.test.js'));
  assert.throws(() => selectMysqlTests(['--auth-only', '--research-only']), /choose only one/);
  const workbench = selectMysqlTests(['--workbench-only']);
  assert.equal(workbench.testFiles.length, 3);
  assert.ok(
    workbench.testFiles.every((file) => /workbench|course-schedule|schedule-series/.test(file)),
  );
  const research = selectMysqlTests(['--research-only']);
  assert.deepEqual(research.testFiles, ['backend/learning-research.mysql.test.js']);
  assert.deepEqual(research.requiredTests, [
    'isolated MySQL: learning research migration, owner isolation and concurrent idempotent writes',
  ]);
  for (const flags of [
    ['--moderation-only', '--workbench-only'],
    ['--moderation-only', '--research-only'],
    ['--workbench-only', '--research-only'],
    ['--moderation-only', '--workbench-only', '--research-only'],
  ])
    assert.throws(() => selectMysqlTests(flags), /choose only one isolated MySQL test subset/);
});

test('complete CI retains identity and learning suites alongside the mandatory full MySQL runner', () => {
  const root = path.join(__dirname, '..');
  const ci = fs.readFileSync(path.join(root, 'scripts/ci-validate.sh'), 'utf8');
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(ci, /^npm run test:identity-usability\s*$/m);
  assert.match(ci, /^npm run test:learning-research\s*$/m);
  assert.match(ci, /^npm run test:learning-companion\s*$/m);
  assert.match(scripts['test:identity-usability'], /backend\/user-certifications\.test\.js/);
  assert.match(scripts['test:identity-usability'], /backend\/user-certifications\.mysql\.test\.js/);
  assert.match(scripts['test:learning-research'], /backend\/learning-research\.test\.js/);
  assert.match(scripts['test:learning-companion'], /backend\/learning-companion-sources\.test\.js/);
  assert.equal(scripts['test:mysql:isolated'], 'node scripts/test-mysql-isolated.js');
});
