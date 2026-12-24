const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const project = path.resolve(__dirname, '..');
const { JSDOM } = createRequire(path.join(project, 'development/package.json'))('jsdom');

async function workspace(t, hash, service) {
  const read = (file) => fs.readFileSync(path.join(project, 'public', file), 'utf8');
  const dom = new JSDOM(read('teacher.html'), {
    runScripts: 'outside-only',
    url: `https://example.test/teacher${hash}`,
  });
  t.after(() => dom.window.close());
  const { window } = dom;
  const find = (selector) => window.document.querySelector(selector);
  const dialog = find('dialog');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  window.localStorage.setItem('free_bbs_auth_token', 'fixture');
  window.confirm = () => true;
  const requests = [];
  window.fetch = async (url, { method, body }) => {
    const request = { url, method, body: body && JSON.parse(body) };
    requests.push(request);
    const result = url === '/api/auth/me' ? { user: { username: 'fixture' } } : service(request);
    const status = result.status || 200;
    return { ok: status === 200, status, json: async () => result };
  };
  vm.runInContext(read('teacher.js'), dom.getInternalVMContext());
  await settle();
  const click = async (selector) => {
    find(selector).click();
    await settle();
  };
  return { window, find, requests, click, dialog };
}

const courses = [
  { slug: 'a', name: '示例课程一' },
  { slug: 'b', name: '示例课程二' },
];
const management = {
  uid: 'demo1',
  username: '管理教师甲',
  teacherType: 'management',
  enabled: false,
  canObserve: true,
  courseManagerSlugs: [],
};
const teaching = {
  uid: 'demo2',
  username: '教学教师乙',
  teacherType: 'teaching',
  enabled: false,
  canObserve: false,
  courseManagerSlugs: ['a'],
};

test('management and previously authorized teachers see the overview without course grants', async (t) => {
  for (const teacherType of ['management', '']) {
    const h = await workspace(t, '', ({ url }) =>
      url.endsWith('/me')
        ? { teacherType, canObserve: true, managedCourses: [] }
        : { students: 6, active: 5, courses: [], boards: [], events: [] },
    );
    assert.equal(h.find('#overview').hidden, false);
    assert.equal(h.find('#total').textContent, '6');
    assert.equal(h.find('#overview-link').hidden, false);
    assert.equal(h.find('#material-links a'), null);
    assert.match(h.find('#materials-note').textContent, /暂未分配/);
    assert.ok(h.requests.every(({ method }) => method === 'GET'));
  }
});

test('individual grants show only assigned courses and respect revoked overview access', async (t) => {
  for (const teacherType of ['management', 'teaching', 'other']) {
    const h = await workspace(t, '#overview', () => ({
      teacherType,
      canObserve: false,
      managedCourses: [courses[1]],
    }));
    assert.equal(h.find('#overview-link').hidden, true);
    assert.equal(h.find('#materials').hidden, false);
    assert.equal(h.find('#material-links').children.length, 1);
    assert.equal(h.find('#material-links a').getAttribute('href'), '/course?course=b');
    assert.equal(
      h.requests.some(({ url }) => url.includes('/overview')),
      false,
    );
  }
});

test('filtered assignments preserve hidden selections and write only the selected teacher courses', async (t) => {
  const h = await workspace(t, '#manage', () => ({ accounts: [management, teaching], courses }));
  assert.match(h.find('#accounts tr').textContent, /本系管理教师可查看撤销查看权/);
  assert.match(h.find('#accounts tr:last-child').textContent, /本系教学教师未授权授予查看权/);
  await h.click('#accounts tr:last-child button[aria-label]');
  assert.equal(h.dialog.open, true);
  assert.equal(h.find('#save-access').disabled, true);
  assert.equal(h.find('[value="a"]').checked, true);
  const search = h.find('#course-search');
  search.value = '课程二';
  search.dispatchEvent(new h.window.Event('input'));
  assert.ok(h.find('[value="a"]').parentElement.hidden);
  await h.click('[value="b"]');
  assert.match(h.find('#course-count-selected').textContent, /已选 2 门.*匹配 1 门/);
  await h.click('#save-access');
  assert.equal(h.dialog.open, false);
  assert.deepEqual(
    h.requests.filter(({ method }) => method === 'PUT'),
    [
      {
        method: 'PUT',
        url: '/api/teacher-observer/manage/demo2/courses',
        body: { previousCourseManagerSlugs: ['a'], courseManagerSlugs: ['a', 'b'] },
      },
    ],
  );
});

test('stale course selections are not retried and the next dialog reflects current grants', async (t) => {
  let current = teaching;
  const h = await workspace(t, '#manage', ({ method }) => {
    if (method === 'GET') return { accounts: [current], courses };
    current = { ...teaching, courseManagerSlugs: ['b'] };
    return { status: 409, message: '授权已变化' };
  });
  await h.click('#accounts button[aria-label]');
  await h.click('[value="a"]');
  await h.click('#save-access');
  assert.match(h.find('#result').textContent, /未保存/);
  const writes = h.requests.filter(({ method }) => method === 'PUT');
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].body.courseManagerSlugs, []);
  await h.click('#accounts button[aria-label]');
  assert.equal(h.find('[value="a"]').checked, false);
  assert.equal(h.find('[value="b"]').checked, true);
  await h.click('#cancel-access');
  assert.equal(h.dialog.open, false);
});

test('overview management respects effective grants and keeps pending legacy revocation', async (t) => {
  const pending = {
    uid: 'old',
    username: '旧账号',
    pending: true,
    enabled: true,
    canObserve: false,
  };
  const h = await workspace(t, '#manage', () => ({ accounts: [management, pending], courses }));
  assert.match(h.find('#accounts tr:last-child').textContent, /待首次登录撤销查看权/);
  assert.ok(h.find('#accounts tr:last-child button[aria-label]').disabled);
  await h.click('#accounts tr:first-child button');
  await h.click('#accounts tr:last-child button');
  assert.deepEqual(
    h.requests.filter(({ method }) => method === 'PUT').map(({ url, body }) => [url, body]),
    [
      ['/api/teacher-observer/manage/demo1', { enabled: false }],
      ['/api/teacher-observer/manage/old', { enabled: false }],
    ],
  );
});

function field(value = '') {
  return {
    value,
    disabled: false,
    listeners: {},
    reportValidity: () => true,
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
  };
}

async function settle() {
  for (let i = 0; i < 5; i += 1)
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
}

async function fixture(callApi) {
  const email = {
    elements: { email: field(), currentPassword: field(), emailCode: field() },
    listeners: {},
    reset() {
      for (const input of Object.values(this.elements)) input.value = '';
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
  };
  const student = {
    elements: { studentId: field(), currentPassword: field() },
    listeners: {},
    reset() {
      for (const input of Object.values(this.elements)) input.value = '';
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
  };
  const status = { textContent: '' };
  const emailMessage = { textContent: '' };
  const studentMessage = { textContent: '' };
  const send = field();
  const root = {
    querySelector: (selector) =>
      ({
        '#settings-email-form': email,
        '#settings-student-form': student,
        '#settings-identity-status': status,
        '#settings-email-message': emailMessage,
        '#settings-student-message': studentMessage,
        '#settings-email-code': send,
      })[selector],
    querySelectorAll: () => [
      ...Object.values(email.elements),
      ...Object.values(student.elements),
      send,
    ],
  };
  const events = {};
  const dispatched = [];
  const userState = { uid: 'u_teacher', token: 'token_one', isLoggedIn: true };
  const window = {
    freeBbsApp: { userState, callApi, sessionReady: Promise.resolve() },
    addEventListener(name, callback) {
      events[name] = callback;
    },
    dispatchEvent(event) {
      dispatched.push(event);
      events[event.type]?.(event);
    },
    clearInterval() {},
    setInterval() {
      return 1;
    },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../public/account-identity.js'), 'utf8'),
    {
      window,
      document: { getElementById: () => root },
      Date,
      Promise,
      CustomEvent: function FixtureEvent(type, options) {
        this.type = type;
        this.detail = options.detail;
      },
      FormData: class {
        constructor(form) {
          this.entries = Object.entries(form.elements)
            .filter(([, input]) => !input.disabled)
            .map(([name, input]) => [name, input.value]);
        }

        [Symbol.iterator]() {
          return this.entries[Symbol.iterator]();
        }
      },
    },
  );
  await settle();
  return {
    email,
    student,
    send,
    status,
    emailMessage,
    studentMessage,
    events,
    dispatched,
    userState,
  };
}

test('email and student submissions capture the real form values before busy state disables inputs', async () => {
  const requests = [];
  const f = await fixture(async (route, options) => {
    if (!options) return { email: '', emailVerified: false, studentId: '', studentRequest: null };
    requests.push({ route, body: JSON.parse(options.body) });
    return { message: '已提交', user: { uid: 'u_teacher', email: 'teacher@example.test' } };
  });
  f.email.elements.email.value = 'teacher@example.test';
  f.email.elements.currentPassword.value = 'actual-current-password';
  f.email.elements.emailCode.value = '246810';
  f.email.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(requests[0], {
    route: '/profile/email',
    body: {
      email: 'teacher@example.test',
      currentPassword: 'actual-current-password',
      emailCode: '246810',
    },
  });
  assert.equal(f.email.elements.currentPassword.value, '');
  assert.equal(f.email.elements.emailCode.value, '');
  assert.equal(f.dispatched[0].type, 'freebbs:identity-updated');
  f.student.elements.studentId.value = '2026000001';
  f.student.elements.currentPassword.value = 'actual-current-password';
  f.student.listeners.submit({ preventDefault() {} });
  await settle();
  assert.deepEqual(requests[1], {
    route: '/profile/student-id',
    body: { studentId: '2026000001', currentPassword: 'actual-current-password' },
  });
  assert.equal(f.student.elements.currentPassword.value, '');
});

test('logout clears passwords and ignores a late email binding response from the previous account', async () => {
  let complete;
  const pending = new Promise((resolve) => {
    complete = resolve;
  });
  const f = await fixture(async (_route, options) =>
    options ? pending : { email: '', studentId: '' },
  );
  f.email.elements.email.value = 'teacher@example.test';
  f.email.elements.currentPassword.value = 'sensitive-password';
  f.email.elements.emailCode.value = '246810';
  f.email.listeners.submit({ preventDefault() {} });
  f.userState.isLoggedIn = false;
  f.userState.token = '';
  f.events['freebbs:session-change']();
  complete({ message: '已绑定', user: { uid: 'u_teacher' } });
  await settle();
  assert.equal(f.email.elements.currentPassword.value, '');
  assert.equal(f.email.elements.emailCode.value, '');
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.emailMessage.textContent, '');
  assert.match(f.status.textContent, /请登录/);
  assert.equal(f.send.disabled, true);
});

test('pending student identities remain labelled as awaiting verification rather than bound', async () => {
  const f = await fixture(async () => ({
    email: '',
    studentId: '',
    studentRequest: { studentId: '2026000001', status: 'pending' },
  }));
  assert.match(f.status.textContent, /学号：未绑定/);
  assert.match(f.status.textContent, /等待管理员核验/);
});

test('a cross-tab auth change clears credentials and blocks stale responses until this page refreshes its session', async () => {
  let complete;
  const pending = new Promise((resolve) => {
    complete = resolve;
  });
  const f = await fixture(async (_route, options) =>
    options ? pending : { email: '', studentId: '' },
  );
  f.email.elements.email.value = 'teacher@example.test';
  f.email.elements.currentPassword.value = 'sensitive-password';
  f.email.elements.emailCode.value = '246810';
  f.email.listeners.submit({ preventDefault() {} });
  f.events.storage({ key: 'free_bbs_auth_token' });
  complete({ message: '已绑定', user: { uid: 'u_teacher' } });
  await settle();
  assert.equal(f.email.elements.currentPassword.value, '');
  assert.equal(f.email.elements.emailCode.value, '');
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.send.disabled, true);
  f.events['freebbs:session-change']();
  await settle();
  assert.equal(f.send.disabled, false);
});
