const assert = require('node:assert/strict');
const test = require('node:test');
const { createTsinghuaSyncStore } = require('./sync-store');

function compactSql(statement) {
  return statement.replace(/\s+/gu, ' ').trim();
}

function createTransactionalPool(handler) {
  const calls = [];
  const state = { begins: 0, commits: 0, releases: 0, rollbacks: 0 };
  const connection = {
    async beginTransaction() {
      state.begins += 1;
    },
    async commit() {
      state.commits += 1;
    },
    async execute(statement, parameters = []) {
      const sql = compactSql(statement);
      calls.push({ parameters, sql });
      return (await handler(sql, parameters)) || [{ affectedRows: 1 }, []];
    },
    release() {
      state.releases += 1;
    },
    async rollback() {
      state.rollbacks += 1;
    },
  };
  return {
    calls,
    state,
    async getConnection() {
      return connection;
    },
  };
}

function claimedRun() {
  return {
    public_id: 'csr_run',
    connector_id: 41,
    connector_generation: 3,
    user_id: 7,
    provider: 'tsinghua-learn',
  };
}

function queuedRow(overrides = {}) {
  return {
    run_id: 11,
    public_id: 'csr_run',
    connector_id: 41,
    connector_generation: 3,
    requested_by_user_id: 7,
    run_status: 'queued',
    user_id: 7,
    provider: 'tsinghua-learn',
    connector_status: 'active_verified',
    generation: 3,
    adapter_id: 'tsinghua_direct_cas',
    adapter_version: 'direct-cas-v1',
    credential_ciphertext: Buffer.from('ciphertext'),
    credential_iv: Buffer.alloc(12),
    credential_auth_tag: Buffer.alloc(16),
    credential_expires_at: null,
    ...overrides,
  };
}

function runningRow(overrides = {}) {
  return {
    run_id: 11,
    run_status: 'running',
    connector_generation: 3,
    connector_status: 'active_verified',
    generation: 3,
    user_id: 7,
    ...overrides,
  };
}

test('claimRun atomically records the attempt and heartbeat', async () => {
  const startedAt = new Date('2026-08-02T08:00:00.000Z');
  const row = queuedRow();
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[row], []];
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(await store.claimRun('csr_run', startedAt), row);

  const runUpdate = pool.calls.find(
    ({ sql }) =>
      sql.startsWith('UPDATE campus_connector_sync_runs') && sql.includes("status = 'running'"),
  );
  assert.ok(runUpdate);
  assert.match(runUpdate.sql, /heartbeat_at = \?/u);
  assert.match(runUpdate.sql, /attempt_count = attempt_count \+ 1/u);
  assert.deepEqual(runUpdate.parameters, [startedAt, startedAt, 11]);
  assert.deepEqual(pool.state, { begins: 1, commits: 1, releases: 1, rollbacks: 0 });
});

test('claimRun fails an expired credential and atomically requests authorization', async () => {
  const startedAt = new Date('2026-08-02T08:00:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[queuedRow({ credential_expires_at: startedAt })], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(await store.claimRun('csr_run', startedAt), null);

  const runUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE campus_connector_sync_runs'),
  );
  assert.match(runUpdate.sql, /status = 'failed'/u);
  assert.match(runUpdate.sql, /error_code = 'authorization_required'/u);
  const connectorUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE user_campus_connectors'),
  );
  assert.match(connectorUpdate.sql, /status = 'reauthorization_required'/u);
  assert.deepEqual(connectorUpdate.parameters, [startedAt, 41, 3]);
  assert.deepEqual(pool.state, { begins: 1, commits: 1, releases: 1, rollbacks: 0 });
});

test('claimRun cancels a queued run whose connection generation changed', async () => {
  const startedAt = new Date('2026-08-02T08:00:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[queuedRow({ generation: 4 })], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(await store.claimRun('csr_run', startedAt), null);

  const runUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE campus_connector_sync_runs'),
  );
  assert.match(runUpdate.sql, /status = 'cancelled'/u);
  assert.match(runUpdate.sql, /error_code = 'connection_changed'/u);
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('UPDATE user_campus_connectors')),
    false,
  );
});

test('homework snapshots retain upstream ids and belong to the claimed user and generation', async () => {
  const finishedAt = new Date('2026-09-22T08:05:00Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()], []];
    return [{ affectedRows: 1 }, []];
  });
  const homework = [
    {
      sourceReference: 'learn:homework:one',
      providerHomeworkId: 'base-id',
      providerStudentHomeworkId: 'student-id',
      submissionType: 2,
      completionType: 1,
    },
  ];
  await createTsinghuaSyncStore(pool).completeRun(
    claimedRun(),
    {
      semesterId: '2026-2027-1',
      homework,
      courses: [],
      notifications: [],
      importantItems: [],
      status: 'partial',
    },
    finishedAt,
  );
  const write = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_homework_snapshots'),
  );
  assert.deepEqual(write.parameters, [
    7,
    3,
    '2026-2027-1',
    JSON.stringify(homework),
    finishedAt,
    'partial',
  ]);
});

test('a complete snapshot reconciles untouched drafts and can revive auto-cancelled items', async () => {
  const finishedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[runningRow()], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);
  const snapshot = {
    status: 'succeeded',
    parserVersion: 'learn-v1',
    schemaVersion: 'snapshot-v1',
    evidence: { requestCount: 7 },
    importantItems: [
      {
        dedupeKey: 'homework:1',
        sourceReference: 'homework:1',
        title: '作业一',
        dueAt: '2026-08-03T08:00:00.000Z',
      },
      {
        dedupeKey: 'homework:1',
        sourceReference: 'homework:1',
        title: '重复项',
      },
    ],
    notifications: [],
  };

  assert.equal(await store.completeRun(claimedRun(), snapshot, finishedAt), true);

  const upsert = pool.calls.find(({ sql }) => sql.startsWith('INSERT INTO important_items'));
  assert.match(upsert.sql, /user_overridden_at IS NULL AND status = 'cancelled'.*'draft'/u);
  assert.match(upsert.sql, /deleted_at = IF\(user_overridden_at IS NULL, NULL, deleted_at\)/u);

  const reconciliation = pool.calls.find(({ sql }) =>
    sql.startsWith("UPDATE important_items SET status = 'cancelled'"),
  );
  assert.ok(reconciliation);
  assert.match(reconciliation.sql, /status = 'draft'/u);
  assert.match(reconciliation.sql, /user_overridden_at IS NULL/u);
  assert.match(reconciliation.sql, /dedupe_key IS NULL OR dedupe_key NOT IN \(\?\)/u);
  assert.deepEqual(reconciliation.parameters, [finishedAt, 7, 'homework:1']);

  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('INSERT INTO campus_learn_semester_snapshots')),
    false,
  );

  const runUpdate = pool.calls.find(
    ({ sql }) =>
      sql.startsWith('UPDATE campus_connector_sync_runs') && sql.includes('schema_version = ?'),
  );
  assert.ok(runUpdate);
  assert.match(runUpdate.sql, /request_count = \?/u);
  assert.match(runUpdate.sql, /error_context = \?/u);
  assert.match(runUpdate.sql, /lease_expires_at = NULL, lease_owner = NULL/u);
  assert.deepEqual(runUpdate.parameters.slice(0, 4), ['succeeded', 'learn-v1', 'snapshot-v1', 7]);
});

test('completeRun stores normalized courses and notices by semester', async () => {
  const finishedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()], []];
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);
  await store.completeRun(
    claimedRun(),
    {
      status: 'complete',
      semesterId: '2026-2027-1',
      currentSemesterId: '2026-2027-1',
      availableSemesters: [{ id: '2026-2027-1', label: '2026—2027 秋' }],
      fetchedAt: finishedAt.toISOString(),
      courses: [{ sourceReference: 'course:a', title: '信号与系统' }],
      notifications: [
        {
          sourceReference: 'notice:a',
          courseReference: 'course:a',
          title: '[信号与系统] 第一讲',
        },
      ],
      importantItems: [],
    },
    finishedAt,
  );

  const upsert = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_learn_semester_snapshots'),
  );
  assert.ok(upsert);
  assert.equal(upsert.parameters[0], 7);
  assert.equal(upsert.parameters[1], '2026-2027-1');
  assert.equal(JSON.parse(upsert.parameters[2])[0].title, '信号与系统');
  assert.equal(JSON.parse(upsert.parameters[3])[0].courseReference, 'course:a');
  assert.equal(upsert.parameters[6], 3);
  const catalogUpsert = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_learn_semester_catalogs'),
  );
  assert.ok(catalogUpsert);
  assert.match(catalogUpsert.sql, /connector_generation = VALUES\(connector_generation\)/u);
  assert.deepEqual(catalogUpsert.parameters.slice(0, 3), [7, 3, '2026-2027-1']);
  assert.equal(JSON.parse(catalogUpsert.parameters[3])[0].id, '2026-2027-1');
});

test('partial course snapshots preserve omitted and unparseable prior courses within the same identity generation', async () => {
  const old = [
    {
      sourceReference: 'course:a',
      title: 'A',
      scheduleText: '1-16周 周一第1大节',
      locationText: '101',
    },
    { sourceReference: 'course:b', title: 'B', scheduleText: '1-8周 周二第2大节' },
    { sourceReference: 'course:c', title: 'C', scheduleText: '1-8周 周三第3大节' },
  ];
  const pool = createTransactionalPool(async (sql, parameters) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()], []];
    if (sql.startsWith('SELECT s.courses_json')) {
      assert.deepEqual(parameters, [7, '2026-2027-1', 3]);
      assert.match(sql, /c.generation = s.connector_generation/);
      assert.match(sql, /s.fetched_at >= c.connected_at/);
      return [[{ courses_json: old }]];
    }
    return [{ affectedRows: 1 }, []];
  });
  await createTsinghuaSyncStore(pool).completeRun(
    claimedRun(),
    {
      status: 'partial',
      semesterId: '2026-2027-1',
      courses: [
        { ...old[0], scheduleText: '', locationText: '201' },
        { ...old[2], scheduleText: '1-8周 周五第4大节', locationText: '301' },
      ],
    },
    new Date('2026-09-22T02:00:00Z'),
  );
  const stored = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_learn_semester_snapshots'),
  );
  const courses = JSON.parse(stored.parameters[2]);
  assert.equal(courses.length, 3);
  assert.equal(courses[0].scheduleText, old[0].scheduleText);
  assert.equal(courses[0].locationText, '201');
  assert.match(courses[0].calendarSyncWarning, /保留/);
  assert.equal(courses[1].sourceReference, 'course:b');
  assert.equal(courses[2].scheduleText, '1-8周 周五第4大节');
  assert.equal(courses[2].calendarSyncWarning, undefined);
});

test('successful empty course times are not replaced with stale hours when another resource fails', async () => {
  const old = {
    sourceReference: 'course:a',
    title: 'A',
    scheduleText: '1-16周 周一第1节',
    sectionSystem: 'tsinghua-large',
  };
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()], []];
    if (sql.startsWith('SELECT s.courses_json')) return [[{ courses_json: [old] }]];
    return [{ affectedRows: 1 }, []];
  });
  await createTsinghuaSyncStore(pool).completeRun(
    claimedRun(),
    {
      status: 'partial',
      semesterId: '2026-2027-1',
      courses: [{ ...old, scheduleText: '', calendarSyncStatus: 'complete' }],
    },
    new Date('2026-09-22T02:00:00Z'),
  );
  const stored = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_learn_semester_snapshots'),
  );
  const [course] = JSON.parse(stored.parameters[2]);
  assert.equal(course.scheduleText, '');
  assert.equal(course.calendarSyncWarning, undefined);
});

test('complete course snapshots replace removed courses without retaining stale arrangements', async () => {
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()], []];
    if (sql.startsWith('SELECT s.courses_json'))
      assert.fail('complete snapshots do not retain old courses');
    return [{ affectedRows: 1 }, []];
  });
  await createTsinghuaSyncStore(pool).completeRun(
    claimedRun(),
    {
      status: 'complete',
      semesterId: '2026-2027-1',
      courses: [],
    },
    new Date('2026-09-22T02:00:00Z'),
  );
  const stored = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_learn_semester_snapshots'),
  );
  assert.deepEqual(JSON.parse(stored.parameters[2]), []);
});

test('a partial snapshot never cancels items omitted from that snapshot', async () => {
  const finishedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[runningRow()], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  await store.completeRun(
    claimedRun(),
    {
      status: 'partial',
      importantItems: [],
      notifications: [],
      warnings: [
        { resource: 'homework:unsubmitted', code: 'parser_record_rejected' },
        {
          resource: 'homework:unsubmitted',
          code: 'parser_record_rejected',
          courseReference: 'must-not-be-persisted',
        },
      ],
      errors: [{ resource: 'notices', code: 'parser_schema_mismatch', retryable: false }],
    },
    finishedAt,
  );

  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith("UPDATE important_items SET status = 'cancelled'")),
    false,
  );
  const runUpdate = pool.calls.find(
    ({ sql }) =>
      sql.startsWith('UPDATE campus_connector_sync_runs') && sql.includes('schema_version = ?'),
  );
  const diagnosticContext = JSON.parse(runUpdate.parameters[6]);
  assert.deepEqual(diagnosticContext, {
    version: 1,
    warnings: [{ resource: 'homework:unsubmitted', code: 'parser_record_rejected', count: 2 }],
    errors: [{ resource: 'notices', code: 'parser_schema_mismatch', count: 1 }],
  });
  assert.doesNotMatch(runUpdate.parameters[6], /must-not-be-persisted/u);
  const connectorUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE user_campus_connectors'),
  );
  assert.match(connectorUpdate.sql, /status = 'active_verified'/u);
});

test('partial homework sync retains omitted DDLs and completes only a verified submitted source', async () => {
  const previous = [
    { sourceReference: 'learn:homework:one', status: 'unsubmitted', dueAt: '2026-10-08T08:00:00Z' },
    {
      sourceReference: 'learn:homework:omitted',
      status: 'unsubmitted',
      dueAt: '2026-10-09T08:00:00Z',
    },
  ];
  const pool = createTransactionalPool(async (sql, params) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()]];
    if (sql.startsWith('SELECT homework_json')) {
      assert.deepEqual(params, [7, 3, '2026-2027-1']);
      assert.match(sql, /FOR UPDATE/);
      return [[{ homework_json: previous }]];
    }
    return [{ affectedRows: 1 }];
  });
  const finishedAt = new Date('2026-10-08T05:00:00Z');
  await createTsinghuaSyncStore(pool).completeRun(
    claimedRun(),
    {
      semesterId: '2026-2027-1',
      status: 'partial',
      homework: [{ ...previous[0], status: 'submitted' }],
    },
    finishedAt,
  );
  const stored = pool.calls.find(({ sql }) =>
    sql.startsWith('INSERT INTO campus_homework_snapshots'),
  );
  assert.deepEqual(JSON.parse(stored.parameters[3]), [
    { ...previous[0], status: 'submitted' },
    previous[1],
  ]);
  const completion = pool.calls.find(({ sql }) => sql.startsWith('UPDATE important_items'));
  assert.match(completion.sql, /source_type = 'network_classroom'/);
  assert.match(completion.sql, /status IN \('draft', 'confirmed'\) AND deleted_at IS NULL/);
  assert.deepEqual(completion.parameters, [
    finishedAt,
    7,
    previous[0].sourceReference,
    previous[0].sourceReference,
  ]);
  const incompleteOverride = pool.calls.find(({ sql }) =>
    sql.startsWith('DELETE FROM campus_homework_calendar_states'),
  );
  assert.deepEqual(incompleteOverride.parameters, [7, previous[0].sourceReference]);
  assert.equal(
    pool.calls.some(({ sql }) => sql.includes("SET status = 'cancelled', cancelled_at")),
    false,
  );
});

test('a slow full sync preserves a detail saved while waiting for its lock, then a later sync can observe withdrawal', async () => {
  let stored = [
    {
      sourceReference: 'learn:homework:one',
      status: 'submitted',
      // completeRun's finishedAt was already captured before waiting for this
      // connector lock; the committed detail can be newer than that timestamp.
      homeworkStatusVerifiedAt: '2026-10-08T10:06:00.000Z',
    },
  ];
  let startedAt = new Date('2026-10-08T10:00:00Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow({ started_at: startedAt })]];
    if (sql.startsWith('SELECT homework_json')) return [[{ homework_json: stored }]];
    return [{ affectedRows: 1 }];
  });
  const staleSnapshot = {
    status: 'complete',
    semesterId: '2026-2027-1',
    homework: [{ sourceReference: 'learn:homework:one', status: 'unsubmitted' }],
  };
  const store = createTsinghuaSyncStore(pool);
  await store.completeRun(claimedRun(), staleSnapshot, new Date('2026-10-08T10:05:00Z'));
  const saved = pool.calls.filter(({ sql }) =>
    sql.startsWith('INSERT INTO campus_homework_snapshots'),
  );
  stored = JSON.parse(saved[0].parameters[3]);
  assert.equal(stored[0].status, 'submitted');
  startedAt = new Date('2026-10-08T10:07:00Z');
  await store.completeRun(claimedRun(), staleSnapshot, new Date('2026-10-08T10:08:00Z'));
  const next = pool.calls.filter(({ sql }) =>
    sql.startsWith('INSERT INTO campus_homework_snapshots'),
  );
  assert.equal(JSON.parse(next[1].parameters[3])[0].status, 'unsubmitted');
});

test('completeRun fences a stale run generation before writing imported rows', async () => {
  const finishedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[runningRow({ connector_generation: 4 })], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(
    await store.completeRun(
      claimedRun(),
      { status: 'succeeded', importantItems: [], notifications: [] },
      finishedAt,
    ),
    false,
  );

  assert.ok(
    pool.calls.some(
      ({ sql }) => sql.includes("status = 'cancelled'") && sql.includes('connection_changed'),
    ),
  );
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('INSERT INTO notifications')),
    false,
  );
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('INSERT INTO important_items')),
    false,
  );
});

test('authorization failures update both a matching run and its connector', async () => {
  const failedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[runningRow()], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(
    await store.failRun(claimedRun(), 'authorization_required', failedAt, {
      requiresAuthorization: true,
    }),
    true,
  );

  const runUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE campus_connector_sync_runs'),
  );
  assert.match(runUpdate.sql, /status = 'failed'/u);
  assert.deepEqual(runUpdate.parameters, [failedAt, failedAt, 'authorization_required', 11]);

  const connectorUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE user_campus_connectors'),
  );
  assert.deepEqual(connectorUpdate.parameters, [failedAt, 'authorization_required', 41, 3]);
  assert.match(connectorUpdate.sql, /status IN \('active_unverified', 'active_verified'\)/u);
});

test('failRun cancels instead of poisoning a replacement connection generation', async () => {
  const failedAt = new Date('2026-08-02T08:05:00.000Z');
  const pool = createTransactionalPool(async (sql) => {
    if (sql.startsWith('SELECT r.id AS run_id')) {
      return [[runningRow({ generation: 4 })], []];
    }
    return [{ affectedRows: 1 }, []];
  });
  const store = createTsinghuaSyncStore(pool);

  assert.equal(
    await store.failRun(claimedRun(), 'authorization_required', failedAt, {
      requiresAuthorization: true,
    }),
    false,
  );

  const runUpdate = pool.calls.find(({ sql }) =>
    sql.startsWith('UPDATE campus_connector_sync_runs'),
  );
  assert.match(runUpdate.sql, /status = 'cancelled'/u);
  assert.match(runUpdate.sql, /error_code = 'connection_changed'/u);
  assert.equal(
    pool.calls.some(({ sql }) => sql.startsWith('UPDATE user_campus_connectors')),
    false,
  );
});

test('sync adds verified courses once and keeps personal copies, including on a partial notification failure', async () => {
  let copy = null;
  const pool = createTransactionalPool(async (sql, params) => {
    if (sql.startsWith('SELECT r.id AS run_id')) return [[runningRow()]];
    if (sql.startsWith('SELECT calendar_copy_json')) {
      assert.deepEqual(params, [7, '2026-2027-1']);
      assert.match(sql, /FOR UPDATE/);
      return [[{ calendar_copy_json: copy }]];
    }
    if (sql.startsWith('INSERT INTO campus_learn_semester_snapshots')) {
      assert.match(sql, /COALESCE\(VALUES\(calendar_copy_json\), calendar_copy_json\)/);
      if (params[7]) copy = JSON.parse(params[7]);
    }
    return [{ affectedRows: 1 }];
  });
  const sync = (courses, status = 'complete', semesterId = '2026-2027-1') =>
    createTsinghuaSyncStore(pool).completeRun(
      claimedRun(),
      { status, semesterId, courses },
      new Date('2026-09-01T04:00:00Z'),
    );
  const course = {
    sourceReference: 'course:a',
    title: 'A',
    sectionSystem: 'tsinghua-large',
    scheduleText: '星期三第3节(全周)，101',
  };
  await sync([course], 'partial');
  await sync([course], 'complete', 'unknown');
  await sync([{ ...course, scheduleText: '' }]);
  assert.equal(copy, null);
  await sync([course]);
  assert.equal(copy.events.filter((e) => !e.calendarHoliday).length, 15);
  const original = structuredClone(copy);
  await sync([{ ...course, title: 'changed' }]);
  assert.deepEqual(copy, original);
  await sync(
    [
      { ...course, sourceReference: 'course:b', calendarSyncStatus: 'complete' },
      { ...course, sourceReference: 'course:c', calendarSyncStatus: 'failed' },
    ],
    'partial',
  );
  assert.deepEqual(copy.events.slice(0, original.events.length), original.events);
  assert.deepEqual(
    copy.courses.map((c) => c.sourceReference),
    ['course:a', 'course:b'],
  );
  copy.generation = 1;
  await sync([{ ...course, sourceReference: 'course:d' }]);
  assert.equal(copy.courses.length, 2);
});
