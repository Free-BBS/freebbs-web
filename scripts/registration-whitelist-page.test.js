const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const developmentRequire = createRequire(path.join(root, 'development', 'package.json'));
const { JSDOM } = developmentRequire('jsdom');
const html = fs.readFileSync(path.join(root, 'public', 'adminusers.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'public', 'registration-whitelist.js'), 'utf8');
const modelSource = fs.readFileSync(
  path.join(root, 'public', 'registration-whitelist-model.js'),
  'utf8',
);
const privateName = '仅供本地回归的名单记录';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function payload(entries = []) {
  return {
    entries,
    total: entries.length,
    page: 1,
    pageSize: 25,
    stats: { total: entries.length, claimed: 0 },
  };
}

function response(body, ok = true) {
  return { ok, status: ok ? 200 : 503, json: async () => body };
}

function record() {
  return { id: 1, studentId: '', fullName: privateName, email: '', claimed: false };
}

async function settle() {
  for (let step = 0; step < 4; step += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

function harness(t, fetchHandler = () => response(payload())) {
  const dom = new JSDOM(html, {
    url: 'https://example.invalid/adminusers',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  // jsdom 26 exposes HTMLDialogElement without the native open/close methods.
  const dialog = dom.window.document.querySelector('#registration-whitelist-panel dialog');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const ready = deferred();
  const requests = [];
  const app = {
    apiBaseUrl: '/api',
    userState: { isLoggedIn: false, isAdmin: false, uid: '', token: '' },
    sessionReady: ready.promise,
  };
  dom.window.freeBbsApp = app;
  dom.window.fetch = async (url, options = {}) => {
    const request = { url: String(url), options, method: options.method || 'GET' };
    requests.push(request);
    return fetchHandler(request);
  };
  vm.runInContext(modelSource, dom.getInternalVMContext(), {
    filename: 'registration-whitelist-model.js',
  });
  vm.runInContext(source, dom.getInternalVMContext(), {
    filename: 'registration-whitelist.js',
  });
  const session = (state) => {
    Object.assign(app.userState, state);
    dom.window.dispatchEvent(
      new dom.window.CustomEvent('freebbs:session-change', {
        detail: { user: app.userState.isLoggedIn ? { ...app.userState } : null },
      }),
    );
  };
  const admin = () =>
    Object.assign(app.userState, {
      isLoggedIn: true,
      isAdmin: true,
      uid: 'local-admin',
      token: 'local-admin-test-token',
    });
  return {
    dom,
    window: dom.window,
    document: dom.window.document,
    app,
    requests,
    ready,
    session,
    admin,
  };
}

function retryButton(document) {
  return [...document.querySelectorAll('#registration-whitelist-panel button')].find((button) =>
    /重试|刷新|重新加载/.test(button.textContent),
  );
}

function selectWorkbook(window, form) {
  const file = new window.File(['local-test-only'], 'local-whitelist.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  Object.defineProperty(form.elements.file, 'files', { configurable: true, value: [file] });
}

test('the static admin page exposes an expanded whitelist entry before learning observations', (t) => {
  const { document } = harness(t);
  const panel = document.getElementById('registration-whitelist-panel');
  assert.ok(panel, 'the entry must exist before session restoration or controller initialization');
  assert.match(panel.querySelector('summary').textContent, /注册白名单/);
  assert.equal(panel.querySelector('details.whitelist-details').open, true);
  const shortcut = document.querySelector('header a[href="#registration-whitelist-panel"]');
  assert.ok(shortcut, 'the directory header must expose a direct whitelist link');
  assert.match(shortcut.textContent, /注册白名单/);
  const learning = document.getElementById('admin-learning-data');
  assert.ok(learning);
  const sections = [...document.querySelectorAll('section')];
  assert.ok(sections.indexOf(panel) < sections.indexOf(learning));
  const scripts = [...document.querySelectorAll('script[src]')];
  const appIndex = scripts.findIndex((script) => new URL(script.src).pathname === '/app.js');
  const whitelistIndex = scripts.findIndex(
    (script) => new URL(script.src).pathname === '/registration-whitelist.js',
  );
  assert.ok(appIndex >= 0 && whitelistIndex > appIndex, 'the controller must load after the app');
  const modelIndex = scripts.findIndex(
    (script) => new URL(script.src).pathname === '/registration-whitelist-model.js',
  );
  assert.ok(modelIndex > appIndex && modelIndex < whitelistIndex);
  const style = document.querySelector('link[href^="/registration-whitelist.css"]');
  for (const url of [style.href, scripts[modelIndex].src, scripts[whitelistIndex].src])
    assert.equal(new URL(url).searchParams.get('v'), '20261224-directory-2');
});

test('the controller starts after asynchronous session restoration without an app init call', async (t) => {
  const h = harness(t, () => response(payload([record()])));
  await settle();
  assert.equal(h.requests.length, 0, 'anonymous restoration must not request a private list');
  h.admin();
  h.ready.resolve();
  await settle();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].method, 'GET');
  assert.match(h.requests[0].url, /^\/api\/admin\/registration-whitelist\/v2\?/);
  assert.equal(h.requests[0].options.headers.Authorization, 'Bearer local-admin-test-token');
  assert.match(
    h.document.querySelector('#registration-whitelist-panel tbody').textContent,
    new RegExp(privateName),
  );
});

test('repeated session events and init calls retain one panel and one upload handler', async (t) => {
  const h = harness(t, (request) =>
    request.method === 'POST' ? response({ imported: 1, duplicates: 0 }) : response(payload()),
  );
  h.admin();
  h.ready.resolve();
  await settle();
  for (let repeat = 0; repeat < 3; repeat += 1) {
    h.session({});
    h.window.initRegistrationWhitelist({
      apiBaseUrl: h.app.apiBaseUrl,
      getToken: () => h.app.userState.token,
    });
  }
  await settle();
  assert.equal(h.document.querySelectorAll('#registration-whitelist-panel').length, 1);
  assert.equal(h.document.querySelectorAll('.whitelist-upload-form').length, 1);
  const form = h.document.querySelector('.whitelist-upload-form');
  h.document.querySelector('[data-whitelist-upload]').click();
  selectWorkbook(h.window, form);
  form.dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  const imports = h.requests.filter((request) => request.method === 'POST');
  assert.equal(imports.length, 1, 'one submission must cause exactly one preview request');
  assert.match(imports[0].url, /\/v2\/import\?identityType=student&mode=append&preview=1$/);
  assert.equal(form.querySelector('[type="submit"]').disabled, false);
  h.document.querySelector('[data-whitelist-import]').click();
  await settle();
  const posts = h.requests.filter((r) => r.method === 'POST');
  assert.equal(posts.length, 2, 'one confirmation must cause exactly one import request');
  assert.match(posts[1].url, /\/v2\/import\?identityType=student&mode=append$/);
  assert.equal(posts[1].options.body, posts[0].options.body);
});

test('a list failure keeps its title and a usable retry control', async (t) => {
  let failed = true;
  const h = harness(t, () =>
    failed ? response({ message: '模拟离线，请重试' }, false) : response(payload([record()])),
  );
  h.admin();
  h.ready.resolve();
  await settle();
  const panel = h.document.getElementById('registration-whitelist-panel');
  assert.match(panel.querySelector('summary').textContent, /注册白名单/);
  assert.match(panel.querySelector('.whitelist-message').textContent, /模拟离线/);
  const retry = retryButton(h.document);
  assert.ok(retry, 'failure must leave an explicit retry control');
  assert.equal(retry.disabled, false);
  failed = false;
  retry.click();
  await settle();
  assert.equal(h.requests.length, 2);
  assert.match(panel.querySelector('tbody').textContent, new RegExp(privateName));
});

test('logout and a non-admin session clear private rows without new requests', async (t) => {
  const h = harness(t, () => response(payload([record()])));
  h.admin();
  h.ready.resolve();
  await settle();
  assert.match(
    h.document.querySelector('#registration-whitelist-panel tbody').textContent,
    new RegExp(privateName),
  );
  const loadedRequests = h.requests.length;
  h.session({ isLoggedIn: false, isAdmin: false, uid: '', token: '' });
  await settle();
  assert.equal(h.requests.length, loadedRequests);
  assert.doesNotMatch(
    h.document.getElementById('registration-whitelist-panel').textContent,
    new RegExp(privateName),
  );
  h.session({
    isLoggedIn: true,
    isAdmin: false,
    uid: 'local-member',
    token: 'local-member-test-token',
  });
  await settle();
  assert.equal(h.requests.length, loadedRequests);
  assert.doesNotMatch(
    h.document.getElementById('registration-whitelist-panel').textContent,
    new RegExp(privateName),
  );
});

test('an old admin response cannot restore private rows after logout', async (t) => {
  const pending = deferred();
  const h = harness(t, () => pending.promise);
  h.admin();
  h.ready.resolve();
  await settle();
  assert.equal(h.requests.length, 1);
  h.session({ isLoggedIn: false, isAdmin: false, uid: '', token: '' });
  await settle();
  pending.resolve(response(payload([record()])));
  await settle();
  assert.doesNotMatch(
    h.document.getElementById('registration-whitelist-panel').textContent,
    new RegExp(privateName),
  );
  assert.equal(h.requests.length, 1);
});

test('cross-tab credential changes block pending restoration until the app confirms a session', async (t) => {
  const h = harness(t, () => response(payload([record()])));
  h.admin();
  h.window.dispatchEvent(
    new h.window.StorageEvent('storage', {
      key: 'free_bbs_auth_token',
      oldValue: 'local-admin-test-token',
      newValue: 'another-tab-test-token',
    }),
  );
  h.ready.resolve();
  await settle();
  assert.equal(h.requests.length, 0, 'a pending restore must not revive the stale admin session');
  assert.doesNotMatch(
    h.document.getElementById('registration-whitelist-panel').textContent,
    new RegExp(privateName),
  );
  h.session({ token: 'app-confirmed-admin-test-token' });
  await settle();
  assert.equal(h.requests.length, 1);
  assert.equal(
    h.requests[0].options.headers.Authorization,
    'Bearer app-confirmed-admin-test-token',
  );
  assert.match(
    h.document.querySelector('#registration-whitelist-panel tbody').textContent,
    new RegExp(privateName),
  );
});

async function signedIn(t, handler) {
  const h = harness(t, handler);
  h.admin();
  h.ready.resolve();
  await settle();
  const panel = h.document.querySelector('#registration-whitelist-panel');
  const find = (selector) => panel.querySelector(selector);
  const click = async (selector) => {
    const button = find(selector);
    assert.ok(button && !button.disabled && !button.hidden, `expected enabled ${selector}`);
    button.click();
    await settle();
  };
  const submit = async (selector) => {
    find(selector).dispatchEvent(new h.window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  const params = () => new URL(h.requests.at(-1).url, h.window.location.href).searchParams;
  return { ...h, panel, find, click, submit, params };
}

test('four independent scopes, combined filters, counts, sort and pagination are server-driven', async (t) => {
  const h = await signedIn(t, () =>
    response({
      ...payload([record()]),
      years: ['2025', '2024'],
      total: 23,
      pageSize: 10,
      stats: { total: 31, claimed: 12, available: 11 },
      filtered: { total: 23, claimed: 9, available: 8 },
    }),
  );
  const { find, click, params } = h;
  assert.equal(params().get('identityType'), 'student');
  assert.equal(params().get('order'), 'asc');
  assert.equal(find('[data-stat="available"]'), null);
  assert.match(find('[data-whitelist-result]').textContent, /未注册 14 人/);
  assert.match(find('tbody').textContent, /待补齐/);
  assert.doesNotMatch(find('tbody').textContent, /不限/);
  const { elements } = find('.whitelist-search-form');
  elements.year.value = '2025';
  elements.search.value = '  申请  ';
  elements.category.value = 'doctor';
  await click('[data-stat="unclaimed"]');
  assert.deepEqual(Object.fromEntries(params()), {
    identityType: 'student',
    page: '1',
    pageSize: '10',
    order: 'asc',
    year: '2025',
    category: 'doctor',
    registered: 'no',
    search: '申请',
  });
  await click('[data-whitelist-next]');
  assert.equal(params().get('page'), '2');
  await click('[data-sort]');
  assert.equal(params().get('page'), '1');
  assert.equal(params().get('order'), 'desc');
  assert.equal(find('[aria-sort]').getAttribute('aria-sort'), 'descending');
  await click('[data-type="external"]');
  assert.equal(params().has('search'), false);
  assert.equal(params().has('year'), false);
  assert.equal(params().get('identityType'), 'external');
  assert.equal(params().get('order'), 'asc');
  assert.match(find('thead').textContent, /邮箱入学年份培养阶段注册状态来源/);
  await click('[data-whitelist-inbox]');
  assert.equal(params().get('source'), 'application');
  assert.equal(params().get('status'), 'review');
  await click('[data-type="teacher"]');
  assert.equal(params().get('identityType'), 'teacher');
  assert.equal(find('[data-whitelist-year]').hidden, true);
  assert.match(find('thead').textContent, /教师类别/);
  assert.doesNotMatch(find('thead').textContent, /学号/);
  await click('[data-type="alumni"]');
  assert.equal(params().get('identityType'), 'alumni');
  assert.equal(find('[data-whitelist-year]').hidden, false);
  assert.match(find('thead').textContent, /入学年份/);
});

test('a late response from a previous list cannot restore rows or counters', async (t) => {
  const old = deferred();
  const h = await signedIn(t, (r) =>
    r.url.includes('identityType=student') ? old.promise : response(payload()),
  );
  await h.click('[data-type="teacher"]');
  old.resolve(response(payload([record()])));
  await settle();
  assert.doesNotMatch(h.panel.textContent, new RegExp(privateName));
  assert.equal(h.find('[data-stat="total"] strong').textContent, '0');
});

test('manual entry enforces the required fields for both student lists and each other identity', async (t) => {
  const h = await signedIn(t, (r) => response(r.method === 'POST' ? { saved: true } : payload()));
  const { click, find, submit } = h;
  const samples = {
    student: { fullName: '测试同学', studentId: '2025010001', email: 'ee@example.test' },
    external: { fullName: '测试同学', studentId: '2025010002', email: 'cross@example.test' },
    teacher: {
      fullName: '测试教师',
      department: '电子系',
      teacherType: 'teaching',
      email: 'teacher@example.test',
    },
    alumni: {
      fullName: '测试系友',
      entryYear: '2020',
      educationLevel: 'master',
      email: 'alumni@example.test',
    },
  };
  for (const [scope, sample] of Object.entries(samples)) {
    await click(`[data-type="${scope}"]`);
    await click('[data-whitelist-add]');
    const form = find('.whitelist-record-form');
    const before = h.requests.length;
    for (const [field, value] of Object.entries(sample)) {
      assert.equal(form.elements[field].required, true);
      await submit('.whitelist-record-form');
      assert.equal(h.requests.length, before);
      form.elements[field].value = value;
    }
    await submit('.whitelist-record-form');
    const post = h.requests[before];
    assert.equal(post.method, 'POST');
    assert.equal(post.url, `/api/admin/registration-whitelist/v2?identityType=${scope}`);
    const data = JSON.parse(post.options.body);
    for (const [field, value] of Object.entries(sample)) assert.equal(data[field], value);
    assert.equal(h.params().get('search'), sample.email);
    assert.equal(find('dialog').open, false);
  }
});

test('the directory lists actual accounts and historical entries and filters only public source labels', async (t) => {
  const account = {
    ...record(),
    id: -25,
    source: 'temp',
    status: 'account',
    accountOnly: true,
    claimed: true,
    username: 'temp25',
    fullName: '',
    email: 'temp25@example.test',
    studentId: '',
    revision: 0,
  };
  const entries = [
    account,
    {
      ...record(),
      id: 2,
      source: 'account',
      fullName: '名单外账号',
      claimed: true,
      status: 'account',
    },
    { ...record(), id: 3, source: 'admin', status: 'pending', entryYear: '2023' },
  ];
  const h = await signedIn(t, () =>
    response({ ...payload(entries), stats: { total: 3, claimed: 2 } }),
  );
  assert.deepEqual(
    [...h.panel.querySelectorAll('thead th')].map((cell) => cell.textContent.trim()),
    ['姓名', '学号 ↑', '邮箱', '入学年份', '培养阶段', '注册状态', '来源', '操作'],
  );
  assert.doesNotMatch(h.panel.textContent, /年级|离系年份|可注册|资格|生效/);
  assert.match(
    h.find('tbody').textContent,
    /temp25.*已注册测试账号.*名单外账号.*已注册白名单.*2023 年.*未注册白名单/,
  );
  assert.equal(h.find('[data-stat="conflicts"]').hidden, true);
  const sourceFilter = h.find('[name="source"]');
  assert.deepEqual(
    [...sourceFilter.options].map((option) => [option.value, option.text]),
    [
      ['', '全部'],
      ['whitelist', '白名单'],
      ['temp', '测试账号'],
    ],
  );
  for (const value of ['whitelist', 'temp']) {
    sourceFilter.value = value;
    sourceFilter.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    await settle();
    assert.equal(h.params().get('source'), value);
  }
  await h.click('tbody button');
  assert.equal(h.find('dialog [name="fullName"]').value, 'temp25');
  for (const button of ['edit', 'disable', 'add-stage'])
    assert.ok(h.find(`[data-whitelist-${button}]`).hidden);
  assert.match(h.find('[data-whitelist-tip]').textContent, /资料只读/);
});

test('verify alumni applications only after checking the THUEE mini program name and admission year', async (t) => {
  const entry = {
    ...record(),
    id: 21,
    status: 'pending',
    source: 'application',
    entryYear: '2015',
    educationLevel: 'master',
    revision: 3,
    email: 'alumni@example.test',
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  await h.click('[data-type="alumni"]');
  assert.match(h.find('[data-whitelist-rule]').textContent, /“THUEE人”小程序.*姓名与入学年份/);
  assert.match(h.find('tbody').textContent, /2015 年/);
  await h.click('[data-whitelist-inbox]');
  assert.equal(h.params().get('source'), 'application');
  assert.equal(h.params().get('status'), 'review');
  await h.click('tbody button');
  assert.match(h.find('[data-whitelist-tip]').textContent, /“THUEE人”小程序.*姓名与入学年份/);
  assert.match(
    h.find('[data-whitelist-confirm-text]').textContent,
    /“THUEE人”小程序.*姓名和入学年份均一致/,
  );
  await h.submit('.whitelist-record-form');
  assert.equal(
    h.requests.some((r) => r.method === 'PATCH'),
    false,
  );
  h.find('[name="confirmed"]').checked = true;
  await h.submit('.whitelist-record-form');
  const patch = h.requests.at(-2);
  assert.equal(patch.url, '/api/admin/registration-whitelist/v2/21?identityType=alumni');
  assert.deepEqual(JSON.parse(patch.options.body), { action: 'verify', revision: 3 });
  await h.click('[data-whitelist-inbox]');
  assert.equal(h.params().has('source'), false);
  assert.equal(h.params().has('status'), false);
});

test('identifiable pending entries can be verified from the main list in each identity', async (t) => {
  const entry = {
    ...record(),
    source: 'admin',
    status: 'pending',
    studentId: '2023010001',
    email: 'applicant@example.test',
    department: '院系',
    teacherType: 'teaching',
    revision: 5,
    entryYear: '2023',
    educationLevel: 'undergraduate',
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  for (const type of ['student', 'external', 'teacher', 'alumni']) {
    await h.click(`[data-type="${type}"]`);
    assert.equal(h.find('tbody button').textContent, '查看');
    await h.click('tbody button');
    assert.match(h.find('[data-whitelist-summary]').textContent, /白名单.*未注册.*待核实/);
    assert.equal(h.find('[name="confirmed"]').required, true);
    h.find('[name="confirmed"]').checked = true;
    await h.submit('.whitelist-record-form');
    assert.equal(
      h.requests.at(-2).url,
      `/api/admin/registration-whitelist/v2/1?identityType=${type}`,
    );
    assert.deepEqual(JSON.parse(h.requests.at(-2).options.body), { action: 'verify', revision: 5 });
  }
});

test('verification needs explicit confirmation, targets the current revision and never changes the account', async (t) => {
  const entry = {
    ...record(),
    studentId: '2025010001',
    email: 'applicant@example.test',
    status: 'pending',
    revision: 7,
    source: 'application',
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  await h.click('tbody button');
  assert.equal(h.find('dialog').open, true);
  assert.match(h.find('[data-whitelist-summary]').textContent, /白名单.*待核实/);
  await h.submit('.whitelist-record-form');
  assert.equal(h.requests.length, 1);
  h.find('[name="confirmed"]').checked = true;
  await h.submit('.whitelist-record-form');
  assert.equal(h.requests[1].url, '/api/admin/registration-whitelist/v2/1?identityType=student');
  assert.equal(h.requests[1].method, 'PATCH');
  assert.deepEqual(JSON.parse(h.requests[1].options.body), { action: 'verify', revision: 7 });
  assert.equal(h.find('dialog').open, false);
  await h.click('tbody button');
  await h.click('[data-whitelist-disable]');
  assert.match(h.find('[data-whitelist-tip]').textContent, /已有账号/);
  await h.submit('.whitelist-record-form');
  assert.deepEqual(JSON.parse(h.requests.at(-2).options.body), { action: 'disable', revision: 7 });
});

test('teacher inbox includes incomplete applications and only admins complete the category before verification', async (t) => {
  let entry = {
    id: 17,
    identityType: 'teacher',
    source: 'application',
    revision: 3,
    status: 'incomplete',
    fullName: '模拟教师',
    department: '电子系',
    email: 'teacher@example.test',
    teacherType: '',
    claimed: false,
  };
  const h = await signedIn(t, (r) => {
    if (r.method === 'PATCH') {
      const body = JSON.parse(r.options.body);
      entry = {
        ...entry,
        teacherType: body.teacherType || entry.teacherType,
        revision: entry.revision + 1,
        status: body.action === 'edit' ? 'pending' : 'active',
      };
      return response({ success: true });
    }
    return response(
      payload(r.url.includes('identityType=teacher') && entry.status !== 'active' ? [entry] : []),
    );
  });
  await h.click('[data-type="teacher"]');
  await h.click('[data-whitelist-inbox]');
  assert.equal(h.params().get('source'), 'application');
  assert.equal(h.params().get('status'), 'review');
  assert.match(h.find('tbody').textContent, /模拟教师电子系待补齐teacher@example.test/);
  assert.equal(h.find('tbody button').textContent, '补齐类别');
  await h.click('tbody button');
  const { elements } = h.find('.whitelist-record-form');
  assert.equal(elements.email.value, entry.email);
  assert.equal(elements.email.disabled, true);
  assert.equal(elements.fullName.value, entry.fullName);
  assert.equal(elements.department.value, entry.department);
  assert.ok(elements.teacherType.required);
  assert.deepEqual(
    [...elements.teacherType.options].map((o) => o.text),
    ['请选择', '本系管理教师', '本系教学教师', '其他院系教师'],
  );
  await h.submit('.whitelist-record-form');
  assert.equal(h.requests.filter((r) => r.method === 'PATCH').length, 0);
  elements.teacherType.value = 'teaching';
  await h.submit('.whitelist-record-form');
  const saved = h.requests.at(-2);
  assert.equal(saved.url, '/api/admin/registration-whitelist/v2/17?identityType=teacher');
  assert.deepEqual(JSON.parse(saved.options.body), {
    action: 'edit',
    revision: 3,
    fullName: entry.fullName,
    department: entry.department,
    email: entry.email,
    teacherType: 'teaching',
  });
  assert.match(h.find('tbody').textContent, /本系教学教师/);
  assert.equal(h.find('tbody button').textContent, '核实');
  await h.click('tbody button');
  assert.equal(elements.teacherType.disabled, true);
  await h.submit('.whitelist-record-form');
  assert.equal(h.requests.filter((r) => r.method === 'PATCH').length, 1);
  elements.confirmed.checked = true;
  await h.submit('.whitelist-record-form');
  assert.deepEqual(JSON.parse(h.requests.at(-2).options.body), { action: 'verify', revision: 4 });
  assert.equal(entry.status, 'active');
  await h.click('[data-type="student"]');
  assert.equal(h.find('[name="status"] [value="review"]'), null);
});

test('an active legacy student can supply missing values during registration, while new rosters require all three fields', async (t) => {
  const entry = { ...record(), status: 'active', source: 'legacy', revision: 3 };
  const h = await signedIn(t, () => response(payload([entry])));
  assert.match(h.find('thead').textContent, /注册状态/);
  assert.doesNotMatch(h.find('thead').textContent, /注册情况|名单状态/);
  assert.equal(h.find('[name="status"]'), null);
  assert.equal(h.find('tbody [data-field="status"]').textContent, '未注册');
  assert.doesNotMatch(h.find('tbody').textContent, /已生效/);
  assert.match(h.find('[data-whitelist-rule]').textContent, /同一行填齐姓名、学号和邮箱/);
  assert.match(h.find('[data-whitelist-rule]').textContent, /原有名单按已登记项核对/);
  assert.equal(h.find('tbody [data-field="email"]').textContent, '注册时补齐');
  assert.equal(h.find('tbody [data-field="studentId"]').textContent, '注册时补齐');
  await h.click('tbody button');
  assert.match(h.find('[data-whitelist-tip]').textContent, /注册时补齐，无需再次人工核实/);
  assert.match(h.find('[data-whitelist-tip]').textContent, /仍需验证邮箱/);
  await h.click('[data-whitelist-close]');
  await h.click('[data-whitelist-upload]');
  assert.match(h.find('[data-whitelist-upload-rule]').textContent, /三项必填/);
});

test('registered students are never shown as awaiting registration even for missing or disabled records', async (t) => {
  const entry = { ...record(), source: 'legacy', claimed: true, status: 'disabled', revision: 4 };
  const h = await signedIn(t, () => response(payload([entry])));
  assert.equal(h.find('tbody [data-field="email"]').textContent, '未登记');
  assert.equal(h.find('tbody [data-field="status"]').textContent, '已注册');
  assert.doesNotMatch(h.find('tbody').textContent, /注册时补齐/);
  await h.click('tbody button');
  assert.match(h.find('[data-whitelist-summary]').textContent, /已注册.*名单已停用/);
  assert.match(h.find('[data-whitelist-tip]').textContent, /不影响已有账号登录/);
  assert.equal(h.find('[data-whitelist-add-stage]').hidden, true);
});

test('conflicted records are separately filterable and disclose the reason only in the detail view', async (t) => {
  const entry = {
    ...record(),
    status: 'active',
    source: 'legacy',
    accountConflict: '已有账号姓名不同',
  };
  const h = await signedIn(t, () =>
    response({
      ...payload([entry]),
      stats: { total: 4, claimed: 2, conflicts: 1, available: 1 },
      filtered: { total: 1, claimed: 0, conflicts: 1, available: 0 },
    }),
  );
  assert.equal(h.find('[data-stat="unclaimed"] strong').textContent, '1');
  assert.equal(h.find('[data-stat="conflicts"] strong').textContent, '1');
  await h.click('[data-stat="conflicts"]');
  assert.equal(h.params().get('status'), 'conflict');
  assert.equal(h.params().has('registered'), false);
  assert.equal(h.find('[name="registered"]').value, 'conflict');
  assert.match(h.find('[data-whitelist-result]').textContent, /未注册 0 人.*归属待核对 1 人/);
  assert.equal(h.find('tbody [data-field="status"]').textContent, '归属待核对');
  assert.doesNotMatch(h.find('tbody').textContent, /已有账号姓名不同|可注册|注册时补齐/);
  await h.click('tbody button');
  assert.match(h.find('[data-whitelist-tip]').textContent, /暂不能注册.*已有账号姓名不同/);
  assert.doesNotMatch(h.find('[data-whitelist-summary]').textContent, /未注册/);
  await h.click('[data-whitelist-close]');
  assert.doesNotMatch(h.panel.textContent, /已有账号姓名不同/);
  await h.click('[data-type="teacher"]');
  assert.equal(h.find('[data-stat="conflicts"]').hidden, false);
  assert.equal(h.find('[name="registered"] [value="conflict"]').textContent, '归属待核对');
});

test('international marker, stage selection and confirmed number addition use the selected entry', async (t) => {
  const first = {
    ...record(),
    source: 'legacy',
    status: 'active',
    claimed: true,
    revision: 2,
    studentId: '2023081111',
    entryYear: 2023,
    educationLevel: 'undergraduate',
    international: true,
    email: 'old@example.test',
  };
  const second = {
    ...first,
    id: 2,
    revision: 6,
    studentId: '2027211111',
    entryYear: 2027,
    educationLevel: 'master',
    international: false,
    email: 'current@example.test',
  };
  const entry = { ...first, stages: [first, second] };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  const category = h.find('[name="category"]');
  category.value = 'international';
  category.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await settle();
  assert.equal(h.params().get('category'), 'international');
  assert.equal(h.find('tbody').rows.length, 1);
  assert.match(h.find('tbody [data-field="studentId"]').textContent, /2023081111.*共 2 个学号/);
  assert.match(h.find('tbody [data-field="educationLevel"]').textContent, /本科生.*国际生/);
  await h.click('tbody button');
  const picker = '[data-whitelist-stages]';
  assert.match(
    h.find(picker).textContent,
    /2023 年.*本科生.*国际生.*2023081111.*2027 年.*硕士生.*2027211111/,
  );
  const { elements } = h.find('.whitelist-record-form');
  assert.equal(elements.email.value, first.email);
  await h.click(`${picker} button:nth-child(2)`);
  assert.match(h.find(`${picker} [aria-pressed="true"]`).textContent, /2027211111/);
  assert.equal(elements.email.value, second.email);
  assert.equal(elements.studentId.value, second.studentId);
  assert.doesNotMatch(h.find('[data-whitelist-summary]').textContent, /国际生/);
  await h.click('[data-whitelist-add-stage]');
  assert.match(h.find('[data-whitelist-summary]').textContent, /2027211111.*current@example.test/);
  assert.match(h.find('[data-whitelist-confirm-text]').textContent, /同一人/);
  assert.equal(elements.confirmed.required, true);
  assert.equal(elements.studentId.value, '');
  assert.equal(elements.email, undefined);
  elements.studentId.value = '2030311111';
  await h.submit('.whitelist-record-form');
  assert.equal(
    h.requests.some((r) => r.method === 'PATCH'),
    false,
  );
  elements.confirmed.checked = true;
  await h.submit('.whitelist-record-form');
  const patch = h.requests.at(-2);
  assert.equal(patch.url, '/api/admin/registration-whitelist/v2/2?identityType=student');
  assert.deepEqual(JSON.parse(patch.options.body), {
    action: 'addStage',
    revision: 6,
    studentId: '2030311111',
    confirmed: true,
  });
  assert.equal(h.find('dialog').open, false);
  assert.match(h.find('.whitelist-message').textContent, /关联原账号/);
});

test('claimed incomplete legacy records can only supply missing values in the editor', async (t) => {
  const entry = {
    ...record(),
    studentId: '2025010001',
    status: 'incomplete',
    revision: 4,
    source: 'legacy',
    claimed: true,
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  await h.click('tbody button');
  await h.click('[data-whitelist-edit]');
  const { elements } = h.find('.whitelist-record-form');
  assert.equal(elements.fullName.disabled, true);
  assert.equal(elements.studentId.disabled, true);
  assert.equal(elements.email.disabled, false);
  elements.email.value = 'supplement@example.test';
  await h.submit('.whitelist-record-form');
  const body = JSON.parse(h.requests[1].options.body);
  assert.equal(body.action, 'edit');
  assert.equal(body.email, 'supplement@example.test');
  assert.equal(body.studentId, entry.studentId);
});

test('registered legacy students can supply missing entry years without changing the identity', async (t) => {
  const entry = {
    ...record(),
    email: 'test@example.test',
    studentId: '2025010002',
    status: 'active',
    revision: 7,
    source: 'legacy',
    claimed: true,
    educationLevel: 'doctor',
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  await h.click('tbody button');
  await h.click('[data-whitelist-edit]');
  const { elements } = h.find('.whitelist-record-form');
  for (const key of ['fullName', 'studentId', 'email', 'educationLevel'])
    assert.equal(elements[key].disabled, true);
  assert.equal(elements.entryYear.disabled, false);
  elements.entryYear.value = '2025';
  await h.submit('.whitelist-record-form');
  const body = JSON.parse(h.requests[1].options.body);
  assert.equal(body.action, 'edit');
  assert.equal(body.entryYear, '2025');
  assert.match(h.find('.whitelist-message').textContent, /名单状态不变/);
});

test('single-entry duplicates point to the existing row instead of announcing a new record', async (t) => {
  const h = await signedIn(t, (r) =>
    response(r.method === 'POST' ? { imported: 0, duplicates: 1 } : payload()),
  );
  await h.click('[data-whitelist-add]');
  const { elements } = h.find('.whitelist-record-form');
  elements.fullName.value = '模拟用户';
  elements.studentId.value = '2025010001';
  elements.email.value = 'test@example.test';
  await h.submit('.whitelist-record-form');
  assert.match(h.find('.whitelist-message').textContent, /已在名单中/);
  assert.doesNotMatch(h.find('.whitelist-message').textContent, /已录入/);
});

test('template downloads are scoped and named for the selected list', async (t) => {
  const workbook = { local: true };
  const h = await signedIn(t, (r) =>
    r.url.includes('/template?') ? { ok: true, blob: async () => workbook } : response(payload()),
  );
  const downloads = [];
  h.window.URL.createObjectURL = (blob) => {
    assert.equal(blob, workbook);
    return 'blob:preview-only';
  };
  h.window.URL.revokeObjectURL = () => {};
  h.window.HTMLAnchorElement.prototype.click = function save() {
    downloads.push(this.download);
  };
  await h.click('[data-type="teacher"]');
  await h.click('[data-whitelist-template]');
  assert.equal(
    h.requests.at(-1).url,
    '/api/admin/registration-whitelist/v2/template?identityType=teacher',
  );
  assert.deepEqual(downloads, ['教师-注册白名单模板.xlsx']);
});

test('an external student with known year and stage can still supply a missing department', async (t) => {
  const entry = {
    ...record(),
    email: 'test@example.test',
    studentId: '2025010002',
    status: 'active',
    revision: 7,
    source: 'legacy',
    claimed: true,
    educationLevel: 'doctor',
    entryYear: '2025',
  };
  const h = await signedIn(t, (r) =>
    response(r.method === 'PATCH' ? { updated: true } : payload([entry])),
  );
  await h.click('[data-type="external"]');
  await h.click('tbody button');
  await h.click('[data-whitelist-edit]');
  const { elements } = h.find('.whitelist-record-form');
  assert.equal(elements.department.disabled, false);
  elements.department.value = '示例学院';
  await h.submit('.whitelist-record-form');
  const body = JSON.parse(h.requests.at(-2).options.body);
  assert.equal(body.action, 'edit');
  assert.equal(body.department, '示例学院');
});

test('replacement transmits preview token and invalidates a preflight after a mode change', async (t) => {
  const h = await signedIn(t, (r) =>
    response(
      r.method === 'POST'
        ? {
            token: 'preview-only',
            worksheetName: '本次名单',
            deactivate: 3,
            imported: 5,
            duplicates: 1,
          }
        : payload(),
    ),
  );
  await h.click('[data-type="external"]');
  await h.click('[data-whitelist-upload]');
  const form = h.find('.whitelist-upload-form');
  selectWorkbook(h.window, form);
  const mode = (value) => {
    form.elements.mode.value = value;
    form.elements.mode.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  };
  mode('replace');
  assert.match(form.textContent, /仅导入 .xlsx 文件的第一张工作表/);
  await h.submit('.whitelist-upload-form');
  assert.match(
    h.find('[data-whitelist-mode-help]').textContent,
    /第一张工作表“本次名单”预检通过。\n5 条新增，1 条重复，3 条停用/,
  );
  assert.ok(h.find('[data-whitelist-import]').classList.contains('whitelist-danger'));
  mode('append');
  assert.equal(h.find('[data-whitelist-import]').hidden, true);
  mode('replace');
  await h.submit('.whitelist-upload-form');
  await h.click('[data-whitelist-import]');
  const post = h.requests.at(-2);
  assert.equal(post.method, 'POST');
  assert.equal(
    post.url,
    '/api/admin/registration-whitelist/v2/import?identityType=external&mode=replace&token=preview-only',
  );
});

test('only a department student or teacher workbook can opt in to activation, and every file starts unchecked', async (t) => {
  const h = await signedIn(t, (r) =>
    response(
      r.method === 'POST'
        ? {
            token: 'review-preview',
            worksheetName: '本次名单',
            imported: 4,
            activated: 2,
            duplicates: 1,
            deactivate: 0,
          }
        : payload(),
    ),
  );
  const form = h.find('.whitelist-upload-form');
  const toggle = h.find('[data-whitelist-reviewed]');
  const confirm = h.find('[data-whitelist-import]');
  for (const list of ['student', 'teacher', 'external', 'alumni']) {
    await h.click(`[data-type="${list}"]`);
    await h.click('[data-whitelist-upload]');
    assert.equal(form.elements.reviewed.checked, false);
    selectWorkbook(h.window, form);
    if (list === 'external' || list === 'alumni') {
      assert.equal(toggle.hidden, true);
      await h.submit('.whitelist-upload-form');
      assert.equal(h.params().has('reviewed'), false);
      await h.click('[data-whitelist-close]');
      continue;
    }
    assert.equal(toggle.hidden, false);
    await h.submit('.whitelist-upload-form');
    assert.equal(h.params().has('reviewed'), false);
    assert.equal(confirm.hidden, false);
    await h.click('input[name="reviewed"]');
    assert.equal(confirm.hidden, true);
    assert.match(h.find('[data-whitelist-mode-help]').textContent, /仍需验证邮箱/);
    await h.submit('.whitelist-upload-form');
    assert.equal(h.params().get('reviewed'), '1');
    assert.equal(h.params().get('preview'), '1');
    assert.match(
      h.find('[data-whitelist-mode-help]').textContent,
      /第一张工作表“本次名单”预检通过。\n4 条新增并通过审核，2 条待核实记录通过审核。\n1 条重复，0 条停用/,
    );
    assert.match(confirm.textContent, /已核实名单/);
    selectWorkbook(h.window, form);
    form.elements.file.dispatchEvent(new h.window.Event('change', { bubbles: true }));
    assert.equal(form.elements.reviewed.checked, false);
    assert.equal(confirm.hidden, true);
    await h.click('input[name="reviewed"]');
    await h.submit('.whitelist-upload-form');
    await h.click('[data-whitelist-import]');
    assert.match(
      h.requests.at(-2).url,
      new RegExp(`identityType=${list}&mode=append&reviewed=1&token=review-preview$`),
    );
    assert.match(
      h.find('.whitelist-message').textContent,
      /4 条新增并通过审核，2 条待核实记录通过审核/,
    );
    assert.doesNotMatch(h.find('.whitelist-message').textContent, /请核实新增记录/);
  }
});

test('a reviewed workbook cannot be confirmed against a server without activation counts or a token', async (t) => {
  for (const result of [{ activated: 0 }, { token: 'replace-only' }]) {
    const h = await signedIn(t, (r) => response(r.method === 'POST' ? result : payload()));
    await h.click('[data-whitelist-upload]');
    selectWorkbook(h.window, h.find('.whitelist-upload-form'));
    await h.click('input[name="reviewed"]');
    await h.submit('.whitelist-upload-form');
    assert.equal(h.find('[data-whitelist-import]').hidden, true);
    assert.match(h.find('.whitelist-feedback').textContent, /服务更新后刷新页面并重新预检/);
    h.find('[data-whitelist-import]').click();
    await settle();
    assert.equal(h.requests.filter((r) => r.method === 'POST').length, 1);
  }
});

test('a legacy server cannot receive a write or return an unrelated list during cutover', async (t) => {
  const h = await signedIn(t, (request) =>
    request.url.includes('/v2')
      ? { ok: false, status: 404, json: async () => null }
      : response(payload([record()])),
  );
  await h.click('[data-type="external"]');
  assert.match(h.find('.whitelist-message').textContent, /新版白名单服务暂不可用/);
  assert.doesNotMatch(h.find('tbody').textContent, new RegExp(privateName));
  await h.click('[data-whitelist-upload]');
  const form = h.find('.whitelist-upload-form');
  selectWorkbook(h.window, form);
  form.elements.mode.value = 'replace';
  form.elements.mode.dispatchEvent(new h.window.Event('change', { bubbles: true }));
  await h.submit('.whitelist-upload-form');
  assert.match(h.find('.whitelist-feedback').textContent, /新版白名单服务暂不可用/);
  assert.equal(h.find('[data-whitelist-import]').hidden, true);
  assert.equal(h.requests.length, 3);
  assert.equal(
    h.requests.at(-1).url,
    '/api/admin/registration-whitelist/v2/import?identityType=external&mode=replace&preview=1',
  );
  assert.ok(h.requests.every(({ options }) => options.redirect === 'error'));
});

test('invalid files stay in the preview dialog and display row-level failures safely', async (t) => {
  const h = await signedIn(t, (r) =>
    r.method === 'POST'
      ? response({ message: '文件无效', errors: [{ row: 5, message: '缺少邮箱 <test>' }] }, false)
      : response(payload()),
  );
  await h.click('[data-whitelist-upload]');
  selectWorkbook(h.window, h.find('.whitelist-upload-form'));
  await h.submit('.whitelist-upload-form');
  assert.match(h.find('.whitelist-feedback').textContent, /第 5 行，缺少邮箱 <test>/);
  assert.equal(h.find('.whitelist-feedback test'), null);
  assert.equal(h.find('[data-whitelist-import]').hidden, true);
});

test('logout clears private editor data even when a pending update fails later', async (t) => {
  const pending = deferred();
  const h = await signedIn(t, (r) => (r.method === 'POST' ? pending.promise : response(payload())));
  await h.click('[data-whitelist-add]');
  const form = h.find('.whitelist-record-form');
  form.elements.fullName.value = privateName;
  form.elements.studentId.value = '2025010001';
  form.elements.email.value = 'private@example.test';
  await h.submit('.whitelist-record-form');
  h.session({ isLoggedIn: false, isAdmin: false, token: '' });
  pending.resolve(response({ message: privateName }, false));
  await settle();
  assert.equal(h.find('dialog').open, false);
  assert.equal(h.find('.whitelist-fields').children.length, 0);
  assert.doesNotMatch(h.panel.textContent, new RegExp(privateName));
});
