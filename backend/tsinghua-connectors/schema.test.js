const assert = require('node:assert/strict');
const test = require('node:test');
const { ensureCampusConnectorTables } = require('./schema');
const { BACKFILL_COURSE_COPIES } = require('../course-import-schema');

function compactSql(statement) {
  return statement.replace(/\s+/gu, ' ').trim();
}

function createFakePool({ columns = [], indexes = [] } = {}) {
  const existingColumns = new Set(columns);
  const existingIndexes = new Set(indexes);
  const calls = [];

  return {
    calls,
    async execute(statement, parameters = []) {
      const sql = compactSql(statement);
      calls.push({ sql, parameters });

      if (sql.includes('FROM information_schema.COLUMNS')) {
        const key = `${parameters[0]}.${parameters[1]}`;
        return [existingColumns.has(key) ? [{ present: 1 }] : [], []];
      }
      if (sql.includes('FROM information_schema.STATISTICS')) {
        const key = `${parameters[0]}.${parameters[1]}`;
        return [existingIndexes.has(key) ? [{ present: 1 }] : [], []];
      }
      return [{ affectedRows: 0 }, []];
    },
  };
}

function describeCall(call) {
  const createMatch = call.sql.match(/^CREATE TABLE IF NOT EXISTS ([a-z_]+)/u);
  if (createMatch) return `create:${createMatch[1]}`;

  if (call.sql.includes('FROM information_schema.COLUMNS')) {
    return `check-column:${call.parameters.join('.')}`;
  }
  if (call.sql.includes('FROM information_schema.STATISTICS')) {
    return `check-index:${call.parameters.join('.')}`;
  }
  if (call.sql.startsWith('ALTER TABLE notifications ADD COLUMN')) {
    return 'alter:notifications.dedupe_key';
  }
  if (call.sql.startsWith('ALTER TABLE notifications ADD UNIQUE KEY')) {
    return 'alter:notifications.uq_notifications_recipient_dedupe';
  }
  if (call.sql.startsWith('ALTER TABLE important_items ADD COLUMN')) {
    return 'alter:important_items.action_url';
  }
  return call.sql;
}

const CREATE_SEQUENCE = [
  'create:campus_learn_semester_catalogs',
  'create:campus_learn_semester_snapshots',
  'create:user_campus_connectors',
  'create:campus_connector_auth_flows',
  'create:campus_connector_sync_runs',
  'create:campus_learn_renewals',
  'create:campus_course_calendar_settings',
  'create:campus_homework_calendar_states',
  'create:campus_homework_snapshots',
  'create:campus_schedule_overrides',
];

test('does not ALTER core tables when every additive field and index already exists', async () => {
  const pool = createFakePool({
    columns: [
      'campus_course_calendar_settings.options_json',
      'campus_learn_semester_catalogs.connector_generation',
      'campus_learn_semester_snapshots.connector_generation',
      'campus_learn_semester_snapshots.calendar_copy_json',
      'campus_course_calendar_settings.teaching_weeks',
      'campus_connector_sync_runs.target_semester_id',
      'notifications.dedupe_key',
      'important_items.action_url',
    ],
    indexes: ['notifications.uq_notifications_recipient_dedupe'],
  });

  await ensureCampusConnectorTables(pool);

  assert.deepEqual(pool.calls.map(describeCall), [
    ...CREATE_SEQUENCE,
    'check-column:campus_course_calendar_settings.options_json',
    'check-column:campus_learn_semester_catalogs.connector_generation',
    'check-column:campus_learn_semester_snapshots.connector_generation',
    'check-column:campus_course_calendar_settings.teaching_weeks',
    'check-column:campus_learn_semester_snapshots.calendar_copy_json',
    'check-column:campus_connector_sync_runs.target_semester_id',
    'check-column:notifications.dedupe_key',
    'check-index:notifications.uq_notifications_recipient_dedupe',
    'check-column:important_items.action_url',
  ]);
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('ALTER TABLE')),
    false,
  );
});

test('adds missing core fields and the unique index in dependency order', async () => {
  const pool = createFakePool();

  await ensureCampusConnectorTables(pool);

  assert.deepEqual(pool.calls.map(describeCall), [
    ...CREATE_SEQUENCE,
    'check-column:campus_course_calendar_settings.options_json',
    'ALTER TABLE campus_course_calendar_settings ADD COLUMN options_json JSON NULL',
    'check-column:campus_learn_semester_catalogs.connector_generation',
    'ALTER TABLE campus_learn_semester_catalogs ADD COLUMN connector_generation INT UNSIGNED NULL AFTER user_id',
    'check-column:campus_learn_semester_snapshots.connector_generation',
    'ALTER TABLE campus_learn_semester_snapshots ADD COLUMN connector_generation INT UNSIGNED NULL AFTER semester_id',
    'check-column:campus_course_calendar_settings.teaching_weeks',
    'ALTER TABLE campus_course_calendar_settings ADD COLUMN teaching_weeks TINYINT UNSIGNED NULL AFTER first_week_monday',
    'check-column:campus_learn_semester_snapshots.calendar_copy_json',
    'ALTER TABLE campus_learn_semester_snapshots ADD COLUMN calendar_copy_json JSON NULL',
    compactSql(BACKFILL_COURSE_COPIES),
    'check-column:campus_connector_sync_runs.target_semester_id',
    'ALTER TABLE campus_connector_sync_runs ADD COLUMN target_semester_id VARCHAR(32) NULL AFTER trigger_type',
    'check-column:notifications.dedupe_key',
    'alter:notifications.dedupe_key',
    'check-index:notifications.uq_notifications_recipient_dedupe',
    'alter:notifications.uq_notifications_recipient_dedupe',
    'check-column:important_items.action_url',
    'alter:important_items.action_url',
  ]);
});

test('runtime CREATE statements retain the connector concurrency and credential constraints', async () => {
  const pool = createFakePool({
    columns: [
      'campus_learn_semester_catalogs.connector_generation',
      'campus_learn_semester_snapshots.connector_generation',
      'campus_course_calendar_settings.teaching_weeks',
      'campus_connector_sync_runs.target_semester_id',
      'notifications.dedupe_key',
      'important_items.action_url',
    ],
    indexes: ['notifications.uq_notifications_recipient_dedupe'],
  });

  await ensureCampusConnectorTables(pool);

  const [catalogSql, semesterSql, connectorSql, authFlowSql, syncRunSql] = pool.calls
    .slice(0, 5)
    .map(({ sql }) => sql);
  assert.match(catalogSql, /connector_generation INT UNSIGNED NULL/u);
  assert.match(semesterSql, /UNIQUE KEY uq_campus_learn_semester_user \(user_id, semester_id\)/u);
  assert.match(connectorSql, /credential_ciphertext MEDIUMBLOB NULL/u);
  assert.match(connectorSql, /credential_iv BINARY\(12\) NULL/u);
  assert.match(connectorSql, /credential_auth_tag BINARY\(16\) NULL/u);
  assert.match(
    authFlowSql,
    /CASE WHEN status = 'redirect_issued' AND consumed_at IS NULL THEN 1 ELSE NULL END/u,
  );
  assert.match(
    authFlowSql,
    /UNIQUE KEY uq_campus_connector_auth_flows_active \(user_id, provider, active_slot\)/u,
  );
  assert.match(
    syncRunSql,
    /trace_id CHAR\(36\) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE/u,
  );
  assert.match(
    syncRunSql,
    /UNIQUE KEY uq_campus_connector_sync_runs_active \(connector_id, active_slot\)/u,
  );
});

test('tolerates a duplicate-field race while applying an additive ALTER', async () => {
  const pool = createFakePool();
  const execute = pool.execute.bind(pool);
  let duplicateRaised = false;
  pool.execute = async (statement, parameters = []) => {
    const result = await execute(statement, parameters);
    if (
      !duplicateRaised &&
      compactSql(statement).startsWith('ALTER TABLE notifications ADD COLUMN')
    ) {
      duplicateRaised = true;
      const error = new Error('duplicate column from a concurrent initializer');
      error.code = 'ER_DUP_FIELDNAME';
      throw error;
    }
    return result;
  };

  await ensureCampusConnectorTables(pool);

  assert.equal(duplicateRaised, true);
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('ALTER TABLE important_items ADD COLUMN')),
    true,
  );
});

test('does not hide an unexpected additive ALTER failure', async () => {
  const pool = createFakePool();
  const execute = pool.execute.bind(pool);
  pool.execute = async (statement, parameters = []) => {
    const result = await execute(statement, parameters);
    if (compactSql(statement).startsWith('ALTER TABLE notifications ADD COLUMN')) {
      const error = new Error('database unavailable');
      error.code = 'ECONNRESET';
      throw error;
    }
    return result;
  };

  await assert.rejects(() => ensureCampusConnectorTables(pool), {
    code: 'ECONNRESET',
  });
});

test('rejects a value that is not a mysql2 pool', async () => {
  await assert.rejects(() => ensureCampusConnectorTables({}), {
    name: 'TypeError',
    message: 'A mysql2 pool is required',
  });
});
