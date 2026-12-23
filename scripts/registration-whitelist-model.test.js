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
      key: 'available',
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
    status: 'active',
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
  assert.equal(decide(model.header, changed).sortLabel, '在校姓名 ↑');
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
    [32, 16, 16, 12],
  );
  assert.equal(view.totals.find((t) => t.pressed).key, 'unclaimed');
  assert.match(view.result, /未注册 7 人（可注册 5 人）/);
  assert.deepEqual(
    view.years.map(([k]) => k),
    ['', '2026', '2025', '2023', 'unknown'],
  );
  assert.equal(view.rows[0].cells.find((cell) => cell.key === 'educationLevel').text, '硕士生');
  assert.equal(view.next, false);
  assert.equal(view.prev, false);
  assert.equal(state.payload, null);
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

test('student identity triples and locked legacy values are independent of supplied field edits', () => {
  for (const list of ['student', 'external']) {
    const adding = run({ kind: 'select', list }, { kind: 'record', entry: null });
    assert.deepEqual(
      decide(model.recordView, adding)
        .fields.filter((f) => f.required)
        .map((f) => f.name),
      ['fullName', 'studentId', 'email'],
    );
    for (const field of ['fullName', 'studentId', 'email'])
      assert.ok(decide(model.recordRequest, adding, { ...student, [field]: ' ' }).error);
    const edit = run(
      { kind: 'select', list },
      { kind: 'record', entry: student },
      { kind: 'edit' },
    );
    const request = decide(model.recordRequest, edit, {
      fullName: '不可覆盖',
      email: 'other@example.test',
      entryYear: '2025',
    });
    assert.equal(request.body.fullName, student.fullName);
    assert.equal(request.body.email, student.email);
    assert.equal(request.body.entryYear, '2025');
    assert.equal(request.body.revision, student.revision);
    assert.match(decide(model.recordView, edit).tip, /原|已有/);
  }
});

test('teacher application collects three provided values and requires an administrative category before activation', () => {
  const inbox = run({ kind: 'select', list: 'teacher' }, { kind: 'inbox' });
  assert.equal(inbox.filters.status, 'review');
  const entry = apply(inbox, { kind: 'record', entry: teacher });
  const view = decide(model.recordView, entry);
  assert.equal(view.title, '教师 · 补齐教师类别');
  assert.equal(view.fields.find((f) => f.name === 'email').disabled, true);
  assert.ok(decide(model.recordRequest, entry, teacher).error);
  const saved = decide(model.recordRequest, entry, {
    ...teacher,
    teacherType: 'management',
    email: 'other@example.test',
  });
  assert.equal(saved.body.email, teacher.email);
  assert.equal(saved.body.action, 'edit');
  const checking = apply(inbox, {
    kind: 'record',
    entry: { ...teacher, status: 'pending', revision: 4, teacherType: 'management' },
  });
  assert.equal(decide(model.recordRequest, checking, { confirmed: false }), null);
  assert.deepEqual(decide(model.recordRequest, checking, { confirmed: true }).body, {
    action: 'verify',
    revision: 4,
  });
});

test('file, list, mode and preview token constrain spreadsheet confirmation', () => {
  const base = run(
    { kind: 'select', list: 'teacher' },
    { kind: 'upload' },
    { kind: 'mode', mode: 'replace' },
  );
  const file = { name: 'local.xlsx', size: 1240 };
  const draft = { mode: 'replace', file, commit: false };
  assert.equal(decide(model.uploadRequest, base, draft).params.preview, '1');
  const commit = { ...draft, commit: true };
  assert.ok(decide(model.uploadRequest, base, commit).error);
  const checked = apply(base, {
    kind: 'preview',
    version: base.dialog.version,
    file,
    mode: 'replace',
    result: { imported: 1, duplicates: 0, deactivate: 3, token: 'test-only' },
  });
  assert.match(decide(model.uploadView, checked).help, /3 条停用/);
  assert.deepEqual(decide(model.uploadRequest, checked, commit).params, {
    identityType: 'teacher',
    mode: 'replace',
    token: 'test-only',
  });
  assert.ok(decide(model.uploadRequest, checked, { ...commit, file: { ...file } }).error);
  assert.ok(
    decide(model.uploadRequest, apply(checked, { kind: 'mode', mode: 'append' }), commit).error,
  );
  assert.equal(
    decide(model.uploadRequest, apply(checked, { kind: 'select', list: 'student' }), commit),
    null,
  );
  assert.equal(decide(model.uploadRequest, apply(checked, { kind: 'submit' }), commit), null);
});

test('reviewed rosters bind both append and replacement to one explicit preview', () => {
  const file = { name: 'roster.xlsx', size: 1024 };
  for (const mode of ['append', 'replace']) {
    const draft = { mode, file, reviewed: true, commit: false };
    const commit = { ...draft, commit: true };
    const state = run({ kind: 'upload' }, { kind: 'mode', mode, reviewed: true });
    const params = { identityType: 'student', mode, reviewed: '1' };
    assert.deepEqual(decide(model.uploadRequest, state, draft).params, { ...params, preview: '1' });
    const preview = {
      kind: 'preview',
      version: state.dialog.version,
      file,
      mode,
      reviewed: true,
      result: { imported: 1, duplicates: 0, deactivate: 0, activated: 0, token: 'checked' },
    };
    const checked = apply(state, preview);
    assert.deepEqual(decide(model.uploadRequest, checked, commit).params, {
      ...params,
      token: 'checked',
    });
    assert.ok(decide(model.uploadRequest, checked, { ...commit, reviewed: false }).error);
    const reset = apply(checked, { kind: 'mode', mode, reviewed: false });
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
      const forged = apply(other, { kind: 'mode', mode, reviewed: true });
      assert.equal(decide(model.uploadView, forged).reviewed, false);
      assert.ok(decide(model.uploadRequest, forged, draft).error);
    }
  }
});
