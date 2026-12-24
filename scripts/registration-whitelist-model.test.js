const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../public/registration-whitelist-model');

// Run the same decision twice against frozen inputs, without a browser, mocks, network or clock.
const frozen = (value) => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.values(value).forEach(frozen);
  return Object.freeze(value);
};
const decide = (fn, ...args) => {
  const inputs = args.map(frozen);
  const first = fn(...inputs);
  assert.deepEqual(fn(...inputs), first);
  return frozen(first);
};
const apply = (state, event) => decide(model.reduce, state, event);
const run = (...events) => events.reduce(apply, frozen(model.initialState()));
const student = {
  id: 5,
  revision: 2,
  source: 'legacy',
  fullName: '测试学生',
  email: 's@example.test',
  studentId: '2025010001',
  status: 'active',
  claimed: true,
};
const teacher = {
  id: 7,
  revision: 3,
  source: 'application',
  fullName: '测试教师',
  department: '电子系',
  email: 't@example.test',
  status: 'incomplete',
  claimed: false,
};

test('filters and numeric pagination are applied to one identity before building requests', () => {
  const selected = run(
    { kind: 'select', list: 'external' },
    {
      kind: 'metric',
      key: 'unclaimed',
      filters: { year: '2025', search: ' 张 ', category: 'doctor' },
    },
    { kind: 'move', delta: 1 },
  );
  const sorted = apply(selected, { kind: 'sort' });
  assert.deepEqual(decide(model.listRequest, sorted).params, {
    identityType: 'external',
    order: 'desc',
    page: 1,
    pageSize: 10,
    year: '2025',
    search: '张',
    category: 'doctor',
    registered: 'no',
  });
  assert.equal(selected.page, 2);
  assert.equal(selected.order, 'asc');
  const changed = apply(sorted, { kind: 'select', list: 'alumni' });
  assert.deepEqual(decide(model.listRequest, changed).params, {
    identityType: 'alumni',
    order: 'asc',
    page: 1,
    pageSize: 10,
  });
  assert.equal(decide(model.header, sorted).sortLabel, '学号 ↓');
  assert.equal(decide(model.header, changed).sortLabel, '姓名 ↑');
});

test('statistics, row projections and year ordering leave the server payload intact', () => {
  const state = run({ kind: 'metric', key: 'unclaimed', filters: { year: '2025' } });
  const payload = {
    stats: { total: 32, claimed: 16, available: 12 },
    filtered: { total: 7, claimed: 0, available: 5 },
    total: 7,
    pageSize: 10,
    years: ['2023', '2026', '2026'],
    entries: [{ ...student, claimed: false, entryYear: '2025', educationLevel: 'master' }],
  };
  const result = apply(state, { kind: 'loaded', generation: state.generation, payload });
  const view = decide(model.listView, result);
  assert.deepEqual(
    view.totals.map((t) => t.value),
    [32, 16, 16],
  );
  assert.equal(view.totals.find((t) => t.pressed).key, 'unclaimed');
  assert.match(view.result, /未注册 7 人/);
  assert.deepEqual(
    view.years.map(([k]) => k),
    ['', '2026', '2025', '2023', 'unknown'],
  );
  assert.equal(view.rows[0].cells.find((cell) => cell.key === 'educationLevel').text, '硕士生');
  assert.equal(view.next, false);
  assert.equal(view.prev, false);
  assert.equal(state.payload, null);
});

test('registration outcomes take priority over eligibility and account conflicts are counted separately', () => {
  const state = run();
  const active = { ...student, claimed: false };
  const entries = [
    ...['active', 'incomplete', 'pending', 'disabled'].map((status) => ({ ...active, status })),
    { ...active, accountConflict: '姓名不一致', email: '' },
    { ...student, status: 'disabled', email: '' },
    student,
  ];
  const stats = { total: 7, claimed: 2, available: 1, conflicts: 1 };
  const view = decide(model.listView, {
    ...state,
    payload: { entries, stats, total: 7, pageSize: 10 },
  });
  assert.deepEqual(
    view.totals.map((item) => item.value),
    [7, 2, 4, 1],
  );
  assert.match(view.result, /未注册 4 人 · 归属待核对 1 人/);
  const texts = (field) =>
    view.rows.map((row) => row.cells.find((cell) => cell.key === field).text);
  assert.deepEqual(texts('status'), [
    '未注册',
    '未注册',
    '未注册',
    '未注册',
    '归属待核对',
    '已注册',
    '已注册',
  ]);
  assert.deepEqual(texts('email').slice(-3), ['未登记', '未登记', student.email]);
  const conflicts = apply(state, {
    kind: 'metric',
    key: 'conflicts',
    filters: { registered: 'no' },
  });
  assert.equal(decide(model.listRequest, conflicts).params.status, 'conflict');
  assert.equal(conflicts.filters.registered, 'conflict');
  const used = apply(conflicts, {
    kind: 'search',
    filters: { registered: 'yes' },
  });
  assert.equal(decide(model.listRequest, used).params.status, undefined);
  assert.equal(used.filters.registered, 'yes');
});

test('switching stages changes both the id and revision and ignores stale selections', () => {
  const other = { ...student, id: 9, revision: 6, studentId: '2029210001' };
  const entry = { ...student, stages: [student, other] };
  const record = run({ kind: 'record', entry });
  const select = { kind: 'stage', id: other.id, version: record.dialog.version };
  const switched = apply(record, select);
  assert.equal(switched.dialog.entry.studentId, other.studentId);
  assert.equal(apply(switched, { ...select, id: student.id }), switched);
  assert.equal(apply(record, { ...select, id: 99 }), record);
  const busy = apply(record, { kind: 'submit' });
  assert.equal(apply(busy, select), busy);
  const disable = apply(switched, { kind: 'disable' });
  assert.deepEqual(decide(model.recordRequest, disable, {}), {
    method: 'PATCH',
    params: { identityType: 'student' },
    path: '/9',
    body: { action: 'disable', revision: 6 },
  });
  const add = apply(switched, { kind: 'addStage' });
  assert.equal(apply(add, { ...select, id: student.id, version: add.dialog.version }), add);
  for (const studentId of [student.studentId, other.studentId, '202912', 'invalid'])
    assert.ok(decide(model.recordRequest, add, { studentId, confirmed: true }).error);
});

test('only complete, claimed, active student entries allow a confirmed additional number', () => {
  for (const list of ['student', 'external']) {
    const select = { kind: 'select', list };
    const input = { studentId: '2030310001', confirmed: true, email: 'irrelevant@example.test' };
    const adding = run(select, { kind: 'record', entry: student }, { kind: 'addStage' });
    assert.equal(decide(model.recordRequest, adding, { ...input, confirmed: false }), null);
    assert.deepEqual(decide(model.recordRequest, adding, input), {
      path: '/5',
      method: 'PATCH',
      params: { identityType: list },
      body: { action: 'addStage', revision: 2, studentId: input.studentId, confirmed: true },
    });
    for (const change of [
      { claimed: false },
      { email: '' },
      { studentId: '' },
      { fullName: '' },
      { status: 'incomplete' },
      { status: 'disabled' },
      { status: 'pending' },
    ]) {
      const state = run(select, { kind: 'record', entry: { ...student, ...change } });
      assert.equal(decide(model.recordView, state).canAddStage, false);
      assert.equal(apply(state, { kind: 'addStage' }), state);
    }
  }
  for (const list of ['alumni', 'teacher']) {
    const state = run({ kind: 'select', list }, { kind: 'record', entry: student });
    assert.equal(apply(state, { kind: 'addStage' }), state);
    assert.equal(
      decide(model.header, state).categories.some(([key]) => key === 'international'),
      false,
    );
    assert.equal(
      decide(model.header, state).registrationOptions.some(([key]) => key === 'conflict'),
      true,
    );
  }
});

test('synthetic account rows are immutable except for adding a confirmed, distinct number', () => {
  const account = {
    ...student,
    id: -12,
    status: 'account',
    source: 'account',
    accountOnly: true,
    revision: 0,
  };
  for (const entry of [account, { ...student, accountOnly: true }, { ...student, id: -12 }]) {
    const state = run({ kind: 'record', entry });
    const view = decide(model.recordView, state);
    assert.equal(view.canEdit, false);
    assert.equal(view.canDisable, false);
    assert.equal(view.canAddStage, true);
    assert.ok(view.fields.every((field) => field.disabled));
    for (const action of ['edit', 'disable', 'verify', 'recheck']) {
      const changed = { ...state, dialog: { ...state.dialog, action } };
      assert.equal(decide(model.recordRequest, changed, { confirmed: true }), null);
    }
    assert.equal(apply(state, { kind: 'disable' }), state);
    assert.equal(apply(state, { kind: 'edit' }), state);
  }
  const adding = run({ kind: 'record', entry: account }, { kind: 'addStage' });
  assert.deepEqual(
    decide(model.recordRequest, adding, { confirmed: true, studentId: '2029210001' }),
    {
      method: 'PATCH',
      path: '/-12',
      params: { identityType: 'student' },
      body: { action: 'addStage', revision: 0, studentId: '2029210001', confirmed: true },
    },
  );
  for (const entry of [
    { ...account, studentId: '' },
    { ...account, fullName: '', username: 'temp01' },
    { ...student, accountMatch: true },
  ]) {
    const state = run({ kind: 'record', entry });
    assert.equal(decide(model.recordView, state).canAddStage, false);
    assert.equal(apply(state, { kind: 'addStage' }), state);
  }
});

test('grouped unregistered records remain selectable without counting absent or duplicate numbers', () => {
  const original = { ...student, claimed: false };
  const other = { ...original, id: 22, revision: 7, status: 'pending' };
  const unknown = { ...original, id: 33, studentId: '' };
  const entry = { ...original, stages: [original, other, unknown] };
  const state = run({ kind: 'record', entry });
  const view = decide(model.listView, {
    ...state,
    payload: { entries: [entry], pageSize: 10, total: 1 },
  });
  assert.equal(view.rows[0].cells.find((cell) => cell.key === 'studentId').note, '共 3 份记录');
  const choices = decide(model.recordView, state).stages;
  assert.equal(choices.length, 3);
  assert.match(choices[1].label, /记录 2/);
  assert.equal(choices[2].number, '学号未登记');
  const switched = apply(state, { kind: 'stage', version: state.dialog.version, id: other.id });
  assert.deepEqual(decide(model.recordRequest, switched, { confirmed: true }), {
    path: '/22',
    method: 'PATCH',
    params: { identityType: 'student' },
    body: { action: 'verify', revision: 7 },
  });
  const busy = apply(switched, { kind: 'submit' });
  assert.equal(apply(busy, { kind: 'stage', id: original.id, version: busy.dialog.version }), busy);
});

test('expired list generations and discarded admin sessions reject late data', () => {
  const active = run({ kind: 'session', session: 'fake' }, { kind: 'move', delta: 2 });
  const stale = {
    kind: 'loaded',
    generation: active.generation,
    payload: { pageSize: 10, total: 5 },
  };
  const clamped = apply(active, stale);
  assert.equal(clamped.page, 1);
  assert.equal(clamped.generation, active.generation + 1);
  assert.equal(apply(clamped, stale), clamped);
  const editing = apply(active, { kind: 'record', entry: student });
  const blocked = apply(editing, { kind: 'block' });
  assert.equal(blocked.dialog.entry, null);
  assert.equal(blocked.session, '');
  assert.equal(apply(blocked, stale), blocked);
  assert.equal(apply(blocked, { kind: 'saved', version: editing.dialog.version }), blocked);
});

test('student admission fields and locked legacy values are independent of supplied field edits', () => {
  for (const list of ['student', 'external']) {
    const adding = run({ kind: 'select', list }, { kind: 'record', entry: null });
    const required = [
      'fullName',
      'studentId',
      'email',
      ...(list === 'external' ? ['department'] : []),
    ];
    assert.deepEqual(
      decide(model.recordView, adding)
        .fields.filter((f) => f.required)
        .map((f) => f.name),
      required,
    );
    for (const field of required)
      assert.ok(
        decide(model.recordRequest, adding, { ...student, department: '示例学院', [field]: ' ' })
          .error,
      );
    const edit = run(
      { kind: 'select', list },
      { kind: 'record', entry: student },
      { kind: 'edit' },
    );
    const request = decide(model.recordRequest, edit, {
      fullName: '不可覆盖',
      email: 'other@example.test',
      entryYear: '2025',
      department: '示例学院',
    });
    assert.equal(request.body.fullName, student.fullName);
    assert.equal(request.body.email, student.email);
    assert.equal(request.body.entryYear, '2025');
    assert.equal(request.body.revision, student.revision);
    assert.match(decide(model.recordView, edit).tip, /原|已有/);
  }
});

test('external review cannot bypass the required department but existing accounts can still add numbers', () => {
  const select = { kind: 'select', list: 'external' };
  for (const status of ['pending', 'incomplete']) {
    const entry = { ...student, claimed: false, source: 'application', status, department: '   ' };
    const editing = run(select, { kind: 'record', entry });
    const view = decide(model.recordView, editing);
    assert.equal(view.title, '外系学生 · 补齐就读院系');
    assert.equal(view.confirm, false);
    assert.equal(view.fields.find((field) => field.name === 'department').required, true);
    assert.match(decide(model.recordRequest, editing, entry).error, /就读院系/);
    const saved = decide(model.recordRequest, editing, { ...entry, department: '  示例学院  ' });
    assert.equal(saved.body.department, '示例学院');
    if (status === 'pending') {
      const forced = { ...editing, dialog: { ...editing.dialog, action: 'verify' } };
      assert.match(decide(model.recordRequest, forced, { confirmed: true }).error, /就读院系/);
    }
  }
  for (const entry of [
    student,
    { ...student, id: -21, accountOnly: true, status: 'account', revision: 0 },
  ]) {
    const view = run(select, { kind: 'record', entry });
    assert.equal(decide(model.recordView, view).canAddStage, true);
    const adding = apply(view, { kind: 'addStage' });
    const request = decide(model.recordRequest, adding, {
      studentId: '2030310001',
      confirmed: true,
    });
    assert.equal(request.path, `/${entry.id}`);
    assert.deepEqual(request.body, {
      action: 'addStage',
      revision: entry.revision,
      studentId: '2030310001',
      confirmed: true,
    });
  }
});

test('teacher approval submits just the confirmed category and the application revision', () => {
  const inbox = run({ kind: 'select', list: 'teacher' }, { kind: 'inbox' });
  assert.equal(decide(model.listRequest, inbox).params.status, 'review');
  const entry = apply(inbox, { kind: 'record', entry: teacher });
  const view = decide(model.recordView, entry);
  assert.equal(view.title, '教师 · 指定教师类别并审核');
  assert.equal(view.confirm, true);
  assert.equal(view.submit, '确认类别并通过审核');
  assert.deepEqual(
    view.fields.filter((f) => !f.disabled).map((f) => f.name),
    ['teacherType'],
  );
  assert.ok(decide(model.recordRequest, entry, teacher).error);
  for (const teacherType of ['', 'root', 'constructor', '__proto__', ['management']])
    assert.ok(decide(model.recordRequest, entry, { teacherType, confirmed: true }).error);
  for (const teacherType of ['management', 'teaching', 'other']) {
    const input = {
      teacherType,
      confirmed: false,
      email: 'other@example.test',
      fullName: '篡改',
      department: '其他系',
      revision: 45,
    };
    assert.equal(decide(model.recordRequest, entry, input), null);
    const request = decide(model.recordRequest, entry, { ...input, confirmed: true });
    assert.deepEqual(request, {
      path: '/7',
      method: 'PATCH',
      params: { identityType: 'teacher' },
      body: { action: 'verify', revision: 3, teacherType, confirmed: true },
    });
  }
  const checking = apply(inbox, {
    kind: 'record',
    entry: { ...teacher, status: 'pending', revision: 4, teacherType: 'management' },
  });
  assert.equal(decide(model.recordRequest, checking, { confirmed: false }), null);
  assert.deepEqual(decide(model.recordRequest, checking, { confirmed: true }).body, {
    action: 'verify',
    revision: 4,
  });
  const regular = run(
    { kind: 'select', list: 'teacher' },
    {
      kind: 'record',
      entry: { ...teacher, status: 'active', source: 'admin', teacherType: 'teaching' },
    },
    { kind: 'edit' },
  );
  assert.equal(decide(model.recordView, regular).confirm, false);
  const edited = decide(model.recordRequest, regular, {
    ...teacher,
    teacherType: 'other',
    department: '新院系',
  });
  assert.equal(edited.body.action, 'edit');
  assert.equal(edited.body.department, '新院系');
});

test('only an active administrator in the student list may confirm a single test account', () => {
  const signedIn = { kind: 'session', session: 'local-admin' };
  const event = { kind: 'temp' };
  for (const state of [
    run(),
    ...['teacher', 'alumni', 'external'].map((list) => run(signedIn, { kind: 'select', list })),
  ]) {
    assert.equal(decide(model.header, state).canCreateTemp, false);
    assert.equal(apply(state, event), state);
    assert.equal(decide(model.tempRequest, state), null);
  }
  const draft = run(signedIn, event);
  assert.equal(decide(model.header, draft).canCreateTemp, true);
  assert.deepEqual(decide(model.tempRequest, draft), {
    path: '/temp',
    method: 'POST',
    params: { identityType: 'student' },
    body: { confirmed: true },
  });
  const busy = apply(draft, { kind: 'submit' });
  assert.equal(decide(model.tempRequest, busy), null);
  const created = {
    kind: 'tempCreated',
    version: busy.dialog.version,
    username: 'temp26',
    complete: true,
  };
  const result = apply(busy, created);
  assert.equal(decide(model.tempRequest, result), null);
  assert.equal(result.filters.source, 'temp');
  assert.equal(result.filters.search, 'temp26');
  assert.ok(decide(model.tempView, result).showCredentials);
  assert.equal(apply(result, { kind: 'dismissTemp' }).dialog.action, '');
  const left = apply(busy, { kind: 'dismissTemp' });
  assert.equal(apply(left, created), left);
});

test('all four lists append only and require the same file and list as the preview', () => {
  const file = { name: 'local.xlsx', size: 1240 };
  for (const list of ['student', 'external', 'teacher', 'alumni']) {
    const base = run({ kind: 'select', list }, { kind: 'upload' });
    const draft = { mode: 'replace', file, commit: false };
    const params = { identityType: list, mode: 'append' };
    assert.deepEqual(decide(model.uploadRequest, base, draft).params, { ...params, preview: '1' });
    const commit = { ...draft, commit: true };
    assert.ok(decide(model.uploadRequest, base, commit).error);
    const checked = apply(base, {
      kind: 'preview',
      version: base.dialog.version,
      file,
      result: { imported: 1, duplicates: 0, deactivate: 3, token: 'test-only' },
    });
    assert.doesNotMatch(decide(model.uploadView, checked).help, /替换|停用/);
    assert.deepEqual(decide(model.uploadRequest, checked, commit).params, {
      ...params,
      token: 'test-only',
    });
    assert.ok(decide(model.uploadRequest, checked, { ...commit, file: { ...file } }).error);
    assert.ok(
      decide(
        model.uploadRequest,
        apply(checked, { kind: 'uploadOptions', fileChanged: true }),
        commit,
      ).error,
    );
    assert.equal(
      decide(
        model.uploadRequest,
        apply(checked, { kind: 'select', list: list === 'student' ? 'external' : 'student' }),
        commit,
      ),
      null,
    );
    assert.equal(decide(model.uploadRequest, apply(checked, { kind: 'submit' }), commit), null);
  }
});

test('ordinary append never accepts a missing or invalid preview token', () => {
  const file = { name: 'local.xlsx', size: 1240 };
  const state = run({ kind: 'upload' });
  for (const token of [undefined, null, '', '  ', 1, []]) {
    const checked = apply(state, {
      kind: 'preview',
      version: state.dialog.version,
      file,
      result: { imported: 1, duplicates: 0, token },
    });
    assert.equal(checked.dialog.preview, null);
    assert.equal(decide(model.uploadView, checked).ready, false);
    assert.match(checked.dialog.error, /重新预检/);
    assert.ok(decide(model.uploadRequest, checked, { file, commit: true }).error);
  }
});

test('reviewed rosters bind append to one explicit preview', () => {
  const file = { name: 'roster.xlsx', size: 1024 };
  for (const identityType of ['student', 'teacher']) {
    const draft = { file, reviewed: true, commit: false };
    const commit = { ...draft, commit: true };
    const state = run(
      { kind: 'select', list: identityType },
      { kind: 'upload' },
      { kind: 'uploadOptions', reviewed: true },
    );
    const params = { identityType, mode: 'append', reviewed: '1' };
    assert.deepEqual(decide(model.uploadRequest, state, draft).params, { ...params, preview: '1' });
    const preview = {
      kind: 'preview',
      version: state.dialog.version,
      file,
      reviewed: true,
      result: { imported: 1, duplicates: 0, deactivate: 0, activated: 0, token: 'checked' },
    };
    const checked = apply(state, preview);
    assert.deepEqual(decide(model.uploadRequest, checked, commit).params, {
      ...params,
      token: 'checked',
    });
    assert.ok(decide(model.uploadRequest, checked, { ...commit, reviewed: false }).error);
    const reset = apply(checked, { kind: 'uploadOptions', reviewed: false });
    assert.equal(reset.dialog.preview, null);
    assert.equal(apply(reset, preview).dialog.preview, null);
    assert.ok(decide(model.uploadRequest, reset, { ...commit, reviewed: false }).error);
    for (const result of [{ activated: '0' }, { activated: -1 }, { token: '' }]) {
      const invalid = apply(state, { ...preview, result: { ...preview.result, ...result } });
      assert.equal(decide(model.uploadView, invalid).ready, false);
      assert.match(invalid.dialog.error, /重新预检/);
    }
    for (const list of ['external', 'alumni']) {
      const other = apply(apply(checked, { kind: 'select', list }), { kind: 'upload' });
      const forged = apply(other, { kind: 'uploadOptions', reviewed: true });
      assert.equal(decide(model.uploadView, forged).reviewed, false);
      assert.ok(decide(model.uploadRequest, forged, draft).error);
    }
  }
});
