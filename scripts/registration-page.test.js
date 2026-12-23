const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', 'public');
const readPublic = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8');
const tokenKey = 'free_bbs_auth_token';
const now = Date.parse('2026-09-09T12:00:00Z');
const agreementVersion = '2026-09-09';
const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createElement() {
  const listeners = new Map();
  const classes = new Set();
  const childrenBySelector = new Map();
  return {
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    dataset: {},
    attributes: {},
    children: [],
    textContent: '',
    classList: {
      contains: (name) => classes.has(name),
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    querySelector(selector) {
      if (!childrenBySelector.has(selector)) childrenBySelector.set(selector, createElement());
      return childrenBySelector.get(selector);
    },
    focus() {
      this.focused = true;
    },
    getScreenCTM: () => ({ inverse: () => ({}) }),
    setPointerCapture() {},
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
      return this.dispatch('close');
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    dispatch(type, event = {}) {
      return Promise.all(
        (listeners.get(type) || []).map((listener) =>
          listener({ preventDefault() {}, currentTarget: this, ...event }),
        ),
      );
    },
  };
}

function challenge(overrides = {}) {
  const energySign = overrides.carrier === 'hole' ? -1 : 1;
  return {
    challengeId: 'challenge-1',
    communityAgreementVersion: agreementVersion,
    expiresAt: new Date(now + 120000).toISOString(),
    carrier: 'electron',
    objective: 'maximum',
    band: {
      kMin: -1,
      kMax: 1,
      points: Array.from({ length: 41 }, (_, index) => {
        const k = -1 + index / 20;
        return { k, energy: energySign * Math.cos(2 * Math.PI * k) };
      }),
      candidates: [-0.7, -0.55, 0.3, 0.45, 0.6].map((k) => ({ k })),
    },
    ...overrides,
  };
}

function wienChallenge(overrides = {}) {
  return {
    challengeId: 'wien-challenge-1',
    communityAgreementVersion: agreementVersion,
    expiresAt: new Date(now + 120000).toISOString(),
    type: 'wien',
    oscillator: {
      rgOhms: 10000,
      rOhms: 22000,
      cFarads: 1e-8,
      rfMinOhms: 15000,
      rfMaxOhms: 25000,
      rfInitialOhms: 18000,
      qMin: 5,
    },
    ...overrides,
  };
}

function harness(mode = 'register', next = '', options = {}) {
  const page = readPublic(mode === 'register' ? 'register.html' : `${mode}.html`);
  const elements = new Map();
  for (const [, id] of page.matchAll(/\bid="([^"]+)"/g)) elements.set(id, createElement());
  const element = (id) => elements.get(id);
  element('auth-page-form').dataset.authMode = mode;
  for (const [input] of page.matchAll(/<(?:input|select)\b[^>]*>/g)) {
    const id = input.match(/\bid="([^"]+)"/)?.[1];
    const name = input.match(/\bname="([^"]+)"/)?.[1];
    if (id && name) element(id).name = name;
  }
  for (const [id, value] of Object.entries({
    'auth-identifier': ' reader ',
    'auth-username': ' reader ',
    'auth-full-name': ' Reader ',
    'auth-student-id': '2026012345',
    'auth-email': ' reader@example.test ',
    'auth-email-code': '123456',
    'auth-password': 'password for tests',
    'auth-password-confirm': 'password for tests',
  })) {
    if (element(id)) element(id).value = value;
  }
  if (element('auth-community-agreement')) {
    element('auth-community-agreement').dataset.version = agreementVersion;
  }
  const storage = new Map([[tokenKey, 'existing-token']]);
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  const authLinks = [
    ...page.matchAll(/<a\b[^>]*\bhref="(\/(?:login|remake|register)(?:\?request=1)?)"/g),
  ].map(([, href]) => ({
    href,
    getAttribute() {
      return this.href;
    },
  }));
  const identityLinks = [...page.matchAll(/href="([^"]+)" data-identity="([^"]+)"/g)].map(
    ([, href, identity]) => ({
      ...createElement(),
      href,
      dataset: { identity },
      getAttribute() {
        return this.href;
      },
    }),
  );
  const document = {
    ...createElement(),
    body: createElement(),
    getElementById: (id) => element(id) || null,
    querySelector: () => null,
    querySelectorAll: (selector) => {
      if (selector === '.auth-page-switch a') return authLinks;
      if (selector === '.auth-identities a') return identityLinks;
      return [];
    },
    createElement,
    createElementNS(namespace, tagName) {
      assert.equal(namespace, 'http://www.w3.org/2000/svg');
      return { ...createElement(), tagName };
    },
  };
  document.body.insertAdjacentHTML = (position, markup) => {
    assert.equal(position, 'beforeend');
    for (const [, id] of markup.matchAll(/\bid="([^"]+)"/g)) {
      assert.equal(elements.has(id), false, `duplicate element ${id}`);
      elements.set(id, createElement());
    }
  };
  const intervals = new Set();
  let clock = options.now ?? now;
  const session = options.session || new Map();
  const requests = [];
  const optionReads = [];
  const responses = [];
  const window = {
    ...createElement(),
    document,
    localStorage,
    sessionStorage: {
      getItem(key) {
        if (options.blockStorage) throw new Error('Storage blocked');
        return session.get(key) ?? null;
      },
      setItem(key, value) {
        if (options.blockStorage) throw new Error('Storage blocked');
        session.set(key, value);
      },
      removeItem(key) {
        if (options.blockStorage) throw new Error('Storage blocked');
        session.delete(key);
      },
    },
    location: {
      protocol: 'https:',
      hostname: 'free-bbs.test',
      port: '',
      origin: 'https://free-bbs.test',
      href: `/${mode}`,
      pathname: options.path || `/${mode}`,
      hash: options.hash || '',
      search: new URLSearchParams({
        ...(next ? { next } : {}),
        ...(options.identity ? { identity: options.identity } : {}),
        ...(options.request ? { request: '1' } : {}),
      }).toString(),
    },
    setInterval(callback) {
      intervals.add(callback);
      return callback;
    },
    clearInterval: (callback) => intervals.delete(callback),
    freeBbsPrivacy: {
      loginAcknowledgement: async () => ({
        privacyAccepted: true,
        privacyPolicyVersion: 'test-policy',
        privacyPolicyHash: 'test-hash',
      }),
      ensureAccepted: async () => {
        if (options.privacyFailure) throw options.privacyFailure;
      },
      clearDeclinedSession: () => storage.delete(tokenKey),
    },
  };
  const context = vm.createContext({
    URL,
    URLSearchParams,
    document,
    window,
    localStorage,
    Date: { now: () => clock, parse: Date.parse },
    DOMPoint: class {
      constructor(x, y) {
        this.x = x;
        this.y = y;
      }

      matrixTransform() {
        return this;
      }
    },
    async fetch(url, requestOptions) {
      if (url.endsWith('/auth/registration-options')) {
        optionReads.push(requestOptions);
        return {
          ok: true,
          json: async () => ({ registrationChallengeRequired: options.questions ?? true }),
        };
      }
      requests.push({ url, method: requestOptions.method, body: JSON.parse(requestOptions.body) });
      assert.ok(responses.length, `unexpected request to ${url}`);
      const response = await responses.shift();
      if (response instanceof Error) throw response;
      return {
        ok: !response.status || response.status < 400,
        status: response.status || 200,
        json: async () => response.body,
      };
    },
  });
  if (options.legacyBrowser) vm.runInContext('delete Object.hasOwn', context);
  for (const file of [
    'wien-oscillator-model.js',
    'auth-challenge.js',
    'auth-identity-model.js',
    'auth.js',
  ]) {
    vm.runInContext(readPublic(file), context, { filename: file });
  }
  return {
    element,
    document,
    session,
    authLinks,
    identityLinks,
    optionReads,
    window,
    storage,
    requests,
    responses,
    intervals,
    submit: () => element('auth-page-form').dispatch('submit'),
    advance(milliseconds) {
      clock += milliseconds;
    },
    tick(milliseconds) {
      clock += milliseconds;
      intervals.forEach((callback) => callback());
    },
  };
}

test('auth forms keep credentials out of URLs if scripts fail to initialize', () => {
  for (const mode of ['login', 'register', 'remake']) {
    const form = readPublic(`${mode}.html`).match(/<form\b[^>]*id="auth-page-form"[^>]*>/)?.[0];
    assert.match(form, /\bmethod="post"/i);
  }
});

test('browsers without Object.hasOwn can log in, request registration mail and reset passwords', async () => {
  const options = { legacyBrowser: true };
  const login = harness('login', '', options);
  login.responses.push({ body: { token: 'existing-account', user: {} } });
  await login.submit();
  assert.ok(login.requests[0].url.endsWith('/auth/login'));
  assert.equal(login.requests[0].body.identityType, 'student');
  assert.equal(login.requests[0].body.privacyAccepted, true);
  assert.equal(login.storage.get(tokenKey), 'existing-account');

  const registration = harness('register', '', { ...options, identity: 'constructor' });
  registration.responses.push({ body: {} });
  await registration.element('send-email-code').dispatch('click');
  assert.ok(registration.requests[0].url.endsWith('/auth/send-email-code'));
  assert.equal(registration.requests[0].body.identityType, 'student');

  for (const method of ['username', 'studentId']) {
    const reset = harness('remake', '', options);
    reset.element('auth-reset-method').value = method;
    reset.element('auth-reset-identifier').value = 'reader';
    reset.responses.push({ body: {} }, { body: { token: 'reset-token', user: {} } });
    await reset.element('send-email-code').dispatch('click');
    await reset.submit();
    const identity = method === 'username' ? { identifier: 'reader' } : { studentId: '2026012345' };
    assert.deepEqual(reset.requests[0].body, { email: 'reader@example.test', ...identity });
    assert.ok(reset.requests[1].url.endsWith('/auth/reset-password'));
    assert.equal(reset.storage.get(tokenKey), 'reset-token');
  }
});

test('registration declares an adjacent accessible error for each editable field', () => {
  const html = readPublic('register.html');
  for (const id of [
    'auth-username',
    'auth-full-name',
    'auth-student-id',
    'auth-email',
    'auth-email-code',
    'auth-password',
    'auth-password-confirm',
    'auth-community-agreement',
  ]) {
    const input = html.match(new RegExp(`<input\\b[^>]*id="${id}"[^>]*>`))?.[0];
    assert.ok(input, `${id} exists`);
    assert.match(input, new RegExp(`aria-describedby="${id}-error(?: |")`));
    assert.match(html, new RegExp(`<span\\b[^>]*id="${id}-error"[^>]*role="alert"[^>]*hidden`));
  }
  assert.match(html, /<form\b[^>]*\bnovalidate\b/);
  const css = readPublic('registration.css');
  assert.match(css, /--auth-error-color: #ff9daa/);
  assert.match(css, /body\.theme-light[\s\S]*?--auth-error-color: #b3263b/);
  assert.match(css, /input\[aria-invalid='true'\]/);
  assert.match(css, /\.auth-field-error\[hidden\][\s\S]*?display: none !important/);
});

test('registration validates all fields inline before requesting a challenge', async () => {
  const h = harness();
  for (const id of [
    'auth-username',
    'auth-full-name',
    'auth-student-id',
    'auth-email',
    'auth-email-code',
    'auth-password',
    'auth-password-confirm',
  ]) {
    h.element(id).value = '';
  }
  await h.submit();
  for (const id of [
    'auth-username',
    'auth-full-name',
    'auth-student-id',
    'auth-email',
    'auth-email-code',
    'auth-password',
    'auth-password-confirm',
    'auth-community-agreement',
  ]) {
    assert.equal(h.element(id).attributes['aria-invalid'], 'true');
    assert.equal(h.element(`${id}-error`).hidden, false);
    assert.ok(h.element(`${id}-error`).textContent.length);
  }
  assert.equal(h.element('auth-username').focused, true);
  assert.equal(h.element('auth-message').textContent, '');
  assert.equal(h.element('auth-submit').disabled, false);
  assert.equal(h.requests.length, 0);
});

test('editing a field clears its inline error and editing a password clears mismatch feedback', async () => {
  const h = harness();
  h.element('auth-community-agreement').checked = true;
  h.element('auth-username').value = 'bad name';
  h.element('auth-password-confirm').value = 'not the same';
  await h.submit();
  h.element('auth-username').value = 'reader';
  await h.element('auth-username').dispatch('input');
  assert.equal(h.element('auth-username-error').hidden, true);
  assert.equal(h.element('auth-username').attributes['aria-invalid'], 'false');
  await h.element('auth-password').dispatch('input');
  assert.equal(h.element('auth-password-confirm-error').hidden, true);
  assert.equal(h.element('auth-password-confirm').attributes['aria-invalid'], 'false');
});

test('sending a code validates the identity beside its fields without a network request', async () => {
  const h = harness();
  h.element('auth-full-name').value = '';
  h.element('auth-student-id').value = '123';
  h.element('auth-email').value = 'not-an-email';
  await h.element('send-email-code').dispatch('click');
  for (const id of ['auth-full-name', 'auth-student-id', 'auth-email']) {
    assert.equal(h.element(`${id}-error`).hidden, false);
    assert.equal(h.element(id).attributes['aria-invalid'], 'true');
  }
  assert.equal(h.requests.length, 0);
  assert.equal(h.element('auth-message').textContent, '');
  assert.equal(h.element('send-email-code').disabled, false);
});

test('whitelist mismatch is shown once and clears after editing one', async () => {
  const h = harness();
  h.responses.push({
    status: 403,
    body: {
      code: 'registration_not_whitelisted',
      message: '该身份不在可注册白名单中，请联系管理员核对学号、姓名和邮箱',
    },
  });
  await h.element('send-email-code').dispatch('click');
  assert.match(h.element('registration-eligibility-note').textContent, /请先核对/);
  assert.equal(h.element('auth-submit').textContent, '提交核实');
  assert.equal(h.element('auth-message').textContent, '');
  h.element('auth-email').value = 'correct@example.test';
  await h.element('auth-email').dispatch('input');
  assert.equal(h.element('auth-submit').textContent, '同意公约并注册');
  assert.equal(h.element('auth-request-toggle').hidden, true);
  for (const id of ['auth-full-name', 'auth-student-id', 'auth-email']) {
    assert.equal(h.element(`${id}-error`).hidden, true);
    assert.equal(h.element(id).attributes['aria-invalid'], 'false');
  }
});

test('email success is placed beside the code while network failures remain non-field messages', async () => {
  const h = harness();
  h.responses.push(new Error('网络连接中断，请稍后再试'));
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.element('auth-message').textContent, '网络连接中断，请稍后再试');
  assert.equal(h.element('auth-email-error').hidden, true);
  h.responses.push({ body: { message: '验证码已发送，10 分钟内有效' } });
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.element('auth-email-code-status').hidden, false);
  assert.match(h.element('auth-email-code-status').textContent, /验证码已发送/);
  assert.equal(h.element('auth-message').textContent, '');
});

test('a late rejected email response cannot mark a newly edited identity invalid', async () => {
  const h = harness();
  const pending = deferred();
  h.responses.push(pending.promise);
  const sending = h.element('send-email-code').dispatch('click');
  h.element('auth-email').value = 'new@example.test';
  await h.element('auth-email').dispatch('input');
  pending.resolve({ status: 409, body: { message: '该邮箱已被注册' } });
  await sending;
  assert.equal(h.element('auth-email-error').hidden, true);
  assert.equal(h.element('auth-email').attributes['aria-invalid'], 'false');
  assert.equal(h.element('auth-message').textContent, '');
});

test('a late successful send explains identity changes without silently resending', async () => {
  const h = harness();
  const pending = deferred();
  h.responses.push(pending.promise);
  const sending = h.element('send-email-code').dispatch('click');
  h.element('auth-email').value = 'new@example.test';
  await h.element('auth-email').dispatch('input');
  pending.resolve({ body: { message: '验证码已发送' } });
  await sending;
  assert.equal(h.element('auth-email-code-status').textContent, '身份信息已更改，请重新获取验证码');
  assert.equal(h.requests.length, 1);
  assert.equal(h.element('send-email-code').textContent, '60 s 后重发');
  assert.equal(h.element('send-email-code').disabled, true);
});

test('server or transport failures do not mark an email invalid merely because wording mentions it', async () => {
  for (const response of [
    new Error('邮箱发送服务连接中断'),
    { status: 500, body: { message: '邮箱发送服务暂时不可用' } },
  ]) {
    const h = harness();
    h.responses.push(response);
    await h.element('send-email-code').dispatch('click');
    assert.equal(h.element('auth-email-error').hidden, true);
    assert.equal(h.element('auth-email-code-error').hidden, true);
    assert.match(h.element('auth-message').textContent, /邮箱发送服务/);
    assert.equal(h.element('send-email-code').disabled, false);
  }
});

for (const mode of ['register', 'remake']) {
  test(`${mode}: resend cooldown uses elapsed time after background throttling and sleep`, async () => {
    const h = harness(mode);
    const button = h.element('send-email-code');
    h.responses.push({ body: { message: '验证码已发送' } });
    await button.dispatch('click');
    assert.equal(button.textContent, '60 s 后重发');
    h.advance(25400); // No interval callback runs while the tab is backgrounded.
    await h.document.dispatch('visibilitychange');
    assert.equal(button.textContent, '35 s 后重发');
    assert.equal(button.disabled, true);
    h.advance(34599);
    await h.window.dispatch('focus');
    assert.equal(button.textContent, '1 s 后重发');
    h.advance(1);
    await h.window.dispatch('pageshow');
    assert.equal(button.textContent, '发送验证码');
    assert.equal(button.disabled, false);
    assert.equal(h.intervals.size, 0);
    assert.equal(h.requests.length, 1, 'resuming never sends email automatically');
    h.responses.push({ body: {} });
    await button.dispatch('click');
    assert.equal(h.requests.length, 2);
    h.tick(90000); // One delayed callback must expire the entire cooldown.
    assert.equal(button.disabled, false);
  });
}

test('resend cooldown survives reload without extending it or leaking across auth modes', async () => {
  const h = harness();
  h.responses.push({ body: {} });
  await h.element('send-email-code').dispatch('click');
  const reloaded = harness('register', '', { session: h.session, now: now + 21000 });
  assert.equal(reloaded.element('send-email-code').textContent, '39 s 后重发');
  const reset = harness('remake', '', { session: h.session, now: now + 21000 });
  assert.equal(reset.element('send-email-code').disabled, false);
  const expired = harness('register', '', { session: h.session, now: now + 61000 });
  assert.equal(expired.element('send-email-code').disabled, false);
  assert.equal(expired.intervals.size, 0);
});

test('resend blocks duplicate in-flight requests even when focus changes', async () => {
  const h = harness();
  const pending = deferred();
  h.responses.push(pending.promise);
  const first = h.element('send-email-code').dispatch('click');
  await flush();
  await h.window.dispatch('focus');
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.requests.length, 1);
  assert.equal(h.element('send-email-code').disabled, true);
  pending.resolve({ body: {} });
  await first;
  assert.equal(h.element('send-email-code').textContent, '60 s 后重发');
});

test('429 still starts a full cooldown and storage failures do not break it', async () => {
  const h = harness('register', '', { blockStorage: true });
  h.responses.push({ status: 429, body: { message: '请稍后再试' } });
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.element('send-email-code').textContent, '60 s 后重发');
  h.tick(60000);
  assert.equal(h.element('send-email-code').disabled, false);
  h.responses.push({ status: 503, body: { message: '发送失败' } });
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.element('send-email-code').disabled, false);
  assert.equal(h.intervals.size, 0);
});

async function openChallenge(h, data = challenge()) {
  const agreement = h.element('auth-community-agreement');
  if (agreement) agreement.checked = true;
  h.responses.push({ body: data });
  const submission = h.submit();
  await flush();
  assert.equal(h.element('band-challenge').open, true);
  const plot =
    data.type === 'knapsack'
      ? 'band-challenge-knapsack'
      : data.type === 'wien'
        ? 'wien-challenge-plot'
        : 'band-challenge-plot';
  assert.equal(h.element(plot).hidden, false);
  return { submission };
}

test('registration without agreement stops before opening a challenge or making a request', async () => {
  const h = harness();
  await h.submit();
  assert.equal(h.requests.length, 0);
  assert.equal(h.element('band-challenge').open, false);
  assert.match(h.element('auth-community-agreement-error').textContent, /阅读并同意社区公约/);
  assert.equal(h.element('auth-community-agreement-error').hidden, false);
  assert.equal(h.element('auth-community-agreement').attributes['aria-invalid'], 'true');
  assert.equal(h.element('auth-message').textContent, '');
  assert.equal(h.element('auth-submit').disabled, false);
  assert.equal(h.storage.get(tokenKey), 'existing-token');
});

test('registration requires a selected position and submits the captured fields with its challenge', async () => {
  const h = harness();
  const { submission } = await openChallenge(h);
  assert.equal(h.requests.length, 1);
  assert.ok(h.requests[0].url.endsWith('/auth/registration-challenge'));
  assert.deepEqual(h.requests[0].body, { email: 'reader@example.test', type: 'knapsack' });
  assert.equal(h.element('auth-submit').disabled, true);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  assert.match(h.element('band-challenge-title').textContent, /电子.*最大/);
  assert.match(h.element('band-challenge-formula').textContent, /mₑ\*/);
  await h.element('band-challenge-confirm').dispatch('click');
  await h.submit();
  assert.equal(h.requests.length, 1, 'unmoved and repeated submissions must not send requests');
  h.element('auth-email').value = 'edited@example.test';
  h.element('auth-password').value = 'edited while modal open';
  h.element('band-challenge-position').value = '0.413';
  await h.element('band-challenge-position').dispatch('input');
  h.responses.push({ body: { token: 'created-token', user: {} } });
  await h.element('band-challenge-confirm').dispatch('click');
  await submission;
  assert.ok(h.requests[1].url.endsWith('/auth/register'));
  assert.deepEqual(h.requests[1].body, {
    identityType: 'student',
    username: 'reader',
    fullName: 'Reader',
    studentId: '2026012345',
    email: 'reader@example.test',
    emailCode: '123456',
    password: 'password for tests',
    communityAgreementAccepted: true,
    communityAgreementVersion: agreementVersion,
    captcha: { challengeId: 'challenge-1', k: 0.413 },
  });
  assert.equal(h.storage.get(tokenKey), 'created-token');
  assert.equal(h.window.location.href, '/');
  assert.equal(h.element('band-challenge').open, false);
  assert.equal(h.element('auth-submit').disabled, false);
  assert.equal(h.intervals.size, 0);
});

for (const cancelEvent of ['click', 'cancel']) {
  test(`${cancelEvent} cancellation preserves input and token and enables registration again`, async () => {
    const h = harness();
    const { submission } = await openChallenge(h);
    const target = cancelEvent === 'click' ? 'band-challenge-close' : 'band-challenge';
    await h.element(target).dispatch(cancelEvent);
    await submission;
    assert.equal(h.element('auth-email').value, ' reader@example.test ');
    assert.equal(h.element('auth-password').value, 'password for tests');
    assert.equal(h.element('auth-email-code').value, '123456');
    assert.equal(h.element('auth-community-agreement').checked, true);
    assert.equal(h.storage.get(tokenKey), 'existing-token');
    assert.equal(h.window.location.href, '/register');
    assert.match(h.element('auth-message').textContent, /已取消验证/);
    assert.equal(h.element('auth-submit').disabled, false);
    assert.equal(h.intervals.size, 0);
    assert.equal(h.requests.length, 1);
  });
}

test('login submits credentials directly without loading a challenge', async () => {
  const h = harness('login');
  h.responses.push({ body: { token: 'login-token', user: {} } });
  await h.submit();
  assert.equal(h.requests.length, 1);
  assert.ok(h.requests[0].url.endsWith('/auth/login'));
  assert.deepEqual(h.requests[0].body, {
    identityType: 'student',
    identifier: 'reader',
    password: 'password for tests',
    privacyAccepted: true,
    privacyPolicyVersion: 'test-policy',
    privacyPolicyHash: 'test-hash',
  });
  assert.equal(h.storage.get(tokenKey), 'login-token');
  assert.equal(h.window.location.href, '/');
  assert.equal(h.element('auth-submit').disabled, false);
});

test('failed login keeps credentials and allows retry without a quiz', async () => {
  const h = harness('login');
  h.responses.push({ status: 401, body: { message: '用户名/邮箱或密码错误' } });
  await h.submit();
  assert.equal(h.storage.get(tokenKey), 'existing-token');
  assert.equal(h.window.location.href, '/login');
  assert.equal(h.element('auth-password').value, 'password for tests');
  assert.equal(h.element('auth-submit').disabled, false);
  h.responses.push({ body: { token: 'retry-token', user: {} } });
  await h.submit();
  assert.equal(h.requests.length, 2);
  assert.equal(h.storage.get(tokenKey), 'retry-token');
});

for (const mode of ['login', 'remake']) {
  for (const concurrentChange of ['another-account', 'logout']) {
    test(`${mode}: delayed authentication cannot overwrite a concurrent ${concurrentChange}`, async () => {
      const h = harness(mode, '', {
        privacyFailure: new Error('privacy flow must not run for a stale response'),
      });
      const response = deferred();
      h.responses.push(response.promise);
      h.session.set('freebbs_activity_receipts_v2', 'new-session-receipts');
      const pending = h.submit();
      await flush();
      assert.equal(h.requests.length, 1);
      if (concurrentChange === 'logout') h.storage.delete(tokenKey);
      else h.storage.set(tokenKey, 'another-account-token');
      response.resolve({ body: { token: 'late-auth-token', user: {} } });
      await pending;
      assert.equal(
        h.storage.get(tokenKey),
        concurrentChange === 'logout' ? undefined : 'another-account-token',
      );
      assert.equal(h.session.get('freebbs_activity_receipts_v2'), 'new-session-receipts');
      assert.equal(h.window.location.href, `/${mode}`);
      assert.match(h.element('auth-message').textContent, /登录状态已在其他页面更改/);
      assert.equal(h.element('auth-submit').disabled, false);
    });
  }
}

test('password reset still submits directly without registration consent or captcha', async () => {
  const h = harness('remake');
  h.responses.push({ body: { token: 'reset-token', user: {} } });
  await h.submit();
  assert.equal(h.requests.length, 1);
  assert.ok(h.requests[0].url.endsWith('/auth/reset-password'));
  assert.equal(h.requests[0].method, 'POST');
  assert.equal(Object.hasOwn(h.requests[0].body, 'captcha'), false);
  assert.equal(Object.hasOwn(h.requests[0].body, 'communityAgreementAccepted'), false);
  assert.equal(h.storage.get(tokenKey), 'reset-token');
  assert.equal(h.window.location.href, '/');
  assert.equal(h.element('auth-submit').disabled, false);
});

test('a failed challenge request can be retried inside the open dialog', async () => {
  const h = harness();
  h.element('auth-community-agreement').checked = true;
  h.responses.push(new Error('network unavailable'));
  const submission = h.submit();
  await flush();
  assert.equal(h.element('band-challenge').open, true);
  assert.equal(h.element('band-challenge-plot').hidden, true);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  assert.equal(h.element('band-challenge-refresh').disabled, false);
  assert.match(h.element('band-challenge-status').textContent, /network unavailable/);
  h.responses.push({ body: challenge() });
  await h.element('band-challenge-refresh').dispatch('click');
  assert.equal(h.element('band-challenge-plot').hidden, false);
  assert.equal(h.element('band-challenge-position').disabled, false);
  assert.equal(h.requests.length, 2);
  await h.element('band-challenge-close').dispatch('click');
  await submission;
});

for (const mode of ['register']) {
  test(`${mode}: a rejected answer loads a fresh challenge and requires another selection`, async () => {
    const h = harness(mode);
    const { submission } = await openChallenge(h);
    h.element('band-challenge-position').value = '1';
    await h.element('band-challenge-position').dispatch('input');
    const purpose = mode === 'login' ? 'login' : 'registration';
    h.responses.push(
      { status: 400, body: { message: '位置不正确', code: `${purpose}_captcha_incorrect` } },
      { body: challenge({ challengeId: 'challenge-2', carrier: 'hole', objective: 'minimum' }) },
    );
    await h.element('band-challenge-confirm').dispatch('click');
    assert.equal(h.requests.length, 3);
    assert.ok(h.requests[2].url.endsWith(`/auth/${purpose}-challenge`));
    assert.equal(h.element('band-challenge-confirm').disabled, true);
    assert.match(h.element('band-challenge-title').textContent, /空穴.*最小/);
    assert.match(h.element('band-challenge-formula').textContent, /−ℏ²/);
    assert.equal(h.element('band-challenge-particle').classList.contains('is-hole'), true);
    assert.match(h.element('band-challenge-status').textContent, /位置不正确/);
    h.element('band-challenge-position').value = '0.617';
    await h.element('band-challenge-position').dispatch('input');
    h.responses.push({ body: { token: 'retry-token', user: {} } });
    await h.element('band-challenge-confirm').dispatch('click');
    await submission;
    assert.deepEqual(h.requests[3].body.captcha, { challengeId: 'challenge-2', k: 0.617 });
    assert.equal(h.storage.get(tokenKey), 'retry-token');
  });
}

test('an ordinary registration error closes the modal and restores the form for correction', async () => {
  const h = harness();
  const { submission } = await openChallenge(h);
  h.element('band-challenge-position').value = '1';
  await h.element('band-challenge-position').dispatch('input');
  h.responses.push({ status: 400, body: { message: '邮箱验证码错误' } });
  await h.element('band-challenge-confirm').dispatch('click');
  await submission;
  assert.equal(h.requests.length, 2);
  assert.equal(h.element('band-challenge').open, false);
  assert.equal(h.element('auth-submit').disabled, false);
  assert.equal(h.element('auth-email-code-error').textContent, '邮箱验证码错误');
  assert.equal(h.element('auth-email-code-error').hidden, false);
  assert.equal(h.element('auth-email-code').attributes['aria-invalid'], 'true');
  assert.equal(h.element('auth-message').textContent, '');
  assert.equal(h.storage.get(tokenKey), 'existing-token');
});

test('a closed session ignores its late challenge response without replacing a new session', async () => {
  const h = harness();
  h.element('auth-community-agreement').checked = true;
  const pending = deferred();
  h.responses.push(pending.promise);
  const firstSubmission = h.submit();
  await flush();
  await h.element('band-challenge-close').dispatch('click');
  await firstSubmission;
  const { submission } = await openChallenge(h, challenge({ carrier: 'hole' }));
  assert.match(h.element('band-challenge-title').textContent, /空穴/);
  pending.resolve({ body: challenge({ carrier: 'electron', objective: 'minimum' }) });
  await flush();
  assert.equal(h.element('band-challenge').open, true);
  assert.match(h.element('band-challenge-title').textContent, /空穴.*最大/);
  assert.equal(h.intervals.size, 1);
  await h.element('band-challenge-close').dispatch('click');
  await submission;
});

test('expiry disables movement and confirmation until a fresh question is loaded', async () => {
  const h = harness();
  const { submission } = await openChallenge(h);
  h.element('band-challenge-position').value = '1';
  await h.element('band-challenge-position').dispatch('input');
  assert.equal(h.element('band-challenge-confirm').disabled, false);
  h.tick(120000);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  assert.equal(h.element('band-challenge-position').disabled, true);
  assert.equal(h.element('band-challenge-refresh').disabled, false);
  assert.match(h.element('band-challenge-expiry').textContent, /已过期/);
  await h.element('band-challenge-confirm').dispatch('click');
  assert.equal(h.requests.length, 1);
  h.responses.push({ body: challenge({ expiresAt: new Date(now + 240000).toISOString() }) });
  await h.element('band-challenge-refresh').dispatch('click');
  assert.equal(h.element('band-challenge-position').disabled, false);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  await h.element('band-challenge-close').dispatch('click');
  await submission;
});

test('dragging and range input move continuously along the band without snapping to reference marks', async () => {
  const h = harness();
  const { submission } = await openChallenge(h);
  const graph = h.element('band-challenge-graph');
  const slider = h.element('band-challenge-position');
  assert.equal(slider.min, '-1');
  assert.equal(slider.max, '1');
  assert.equal(slider.step, '0.001');
  assert.equal(slider.value, '0');
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  const marks = h.element('band-challenge-candidates').children;
  assert.equal(marks.filter((mark) => mark.tagName === 'circle').length, 5);
  assert.deepEqual(
    marks.filter((mark) => mark.tagName === 'text').map((mark) => mark.textContent),
    ['A', 'B', 'C', 'D', 'E'],
  );
  await graph.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: -100, clientY: 100 });
  assert.equal(slider.value, '-1');
  assert.match(slider.attributes['aria-valuetext'], /-1\.000/);
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(slider.value, '1');
  assert.match(slider.attributes['aria-valuetext'], /1\.000/);
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 410.2, clientY: 100 });
  assert.ok(Math.abs(Number(slider.value) - 0.4) < 1e-12, 'k = 0.4 must remain between marks');
  await graph.dispatch('pointerup', { pointerId: 1, clientX: 413.489, clientY: 100 });
  const released = Number(slider.value);
  assert.ok(Math.abs(released - 0.413) < 1e-12, 'release must preserve the actual drop position');
  const { points } = challenge().band;
  const right = points.findIndex((point) => point.k >= released);
  const leftPoint = points[right - 1];
  const rightPoint = points[right];
  const fraction = (released - leftPoint.k) / (rightPoint.k - leftPoint.k);
  const energy = leftPoint.energy + fraction * (rightPoint.energy - leftPoint.energy);
  const energies = points.map((point) => point.energy);
  const y =
    244 -
    ((energy - Math.min(...energies)) / (Math.max(...energies) - Math.min(...energies))) * 190;
  const { transform } = h.element('band-challenge-particle').attributes;
  const position = transform
    .match(/translate\(([^,]+), ([^)]+)\)/)
    .slice(1)
    .map(Number);
  assert.ok(Math.abs(position[0] - 413.489) < 1e-12);
  assert.ok(
    Math.abs(position[1] - y) < 1e-12,
    'the particle must stay on the curve between samples',
  );
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(
    Number(slider.value),
    released,
    'pointer movement after release must not change the position',
  );
  for (const k of [-0.673, -0.2, 0.413, 0.617]) {
    slider.value = String(k);
    await slider.dispatch('input');
    assert.equal(slider.value, String(k));
    assert.ok(slider.attributes['aria-valuetext'].includes(k.toFixed(3)));
  }
  slider.value = '-99';
  await slider.dispatch('input');
  assert.equal(slider.value, '-1');
  slider.value = '99';
  await slider.dispatch('input');
  assert.equal(slider.value, '1');
  assert.match(slider.attributes['aria-valuetext'], /1\.000/);
  assert.equal(h.element('band-challenge-confirm').disabled, false);
  await h.element('band-challenge-close').dispatch('click');
  await submission;
});

function assertResistanceLabel(h, id, expectedOhms) {
  const label = h.element(`wien-challenge-${id}`).textContent;
  const match = label.match(/(\d+(?:\.\d+)?)\s*(k?Ω)/);
  assert.ok(match, `${id} must display a resistance: ${label}`);
  const actualOhms = Number(match[1]) * (match[2] === 'kΩ' ? 1000 : 1);
  assert.ok(Math.abs(actualOhms - expectedOhms) < 0.001, `${id}: ${label}`);
}

test('Wien resistor values are labelled in the circuit without live gain, Q, or pass indicators', () => {
  const source = readPublic('auth-challenge.js');
  const graph = source.match(/<svg\s+id="wien-challenge-graph"[\s\S]*?<\/svg>/)?.[0];
  assert.ok(graph, 'the Wien circuit must be present');
  for (const resistor of ['r1', 'r2', 'rg', 'r0', 'rv', 'rf']) {
    assert.ok(graph.includes(`id="wien-challenge-${resistor}-value"`));
  }
  assert.doesNotMatch(
    source,
    /id="wien-challenge-(gain|q|state|frequency|components)"|wien-challenge-readings|is-satisfied/,
  );
  assert.match(source, /小信号瞬态 · 幅值归一化/);
});

for (const mode of ['register']) {
  test(`${mode}: Wien movement updates resistance labels without numeric metrics or pass hints`, async () => {
    const h = harness(mode);
    const { submission } = await openChallenge(h, wienChallenge());
    assert.equal(h.element('band-challenge-plot').hidden, true);
    assert.equal(h.element('wien-challenge-plot').hidden, false);
    assert.equal(h.element('band-challenge-title').textContent, '证明你是真人');
    assert.equal(
      h.element('band-challenge-task').textContent,
      '拖动反馈电阻的滑片，使电路起振，且起振等效 |Q| > 5。',
    );
    assert.equal(h.element('band-challenge-confirm').disabled, true);
    const slider = h.element('wien-challenge-position');
    assert.equal(slider.min, '15000');
    assert.equal(slider.max, '25000');
    assert.equal(slider.value, '18000');
    assertResistanceLabel(h, 'rv-value', 3000);
    assertResistanceLabel(h, 'rf-value', 18000);
    for (const name of ['gain', 'q', 'state', 'frequency', 'components']) {
      assert.equal(h.element(`wien-challenge-${name}`), undefined);
    }
    let selectionStatus;
    const waveforms = new Set();
    for (const resistanceOhms of [19000, 20000, 23000, 21043]) {
      slider.value = String(resistanceOhms);
      await slider.dispatch('input');
      assertResistanceLabel(h, 'rv-value', resistanceOhms - 15000);
      assertResistanceLabel(h, 'rf-value', resistanceOhms);
      assertResistanceLabel(h, 'position-value', resistanceOhms);
      assertResistanceLabel(h, 'r1-value', 22000);
      assertResistanceLabel(h, 'r2-value', 22000);
      assertResistanceLabel(h, 'rg-value', 10000);
      assertResistanceLabel(h, 'r0-value', 15000);
      const waveform = h.element('wien-challenge-waveform-curve').attributes.d;
      assert.match(waveform, /^M/);
      assert.doesNotMatch(waveform, /NaN|Infinity|undefined/);
      assert.ok(waveform.length > 100, 'the transient waveform must contain a sampled trace');
      waveforms.add(waveform);
      const status = h.element('band-challenge-status').textContent;
      selectionStatus ??= status;
      assert.equal(status, selectionStatus, 'selection feedback must not reveal the answer');
      assert.doesNotMatch(status, /起振|满足|正确|增大|减小|增益|\|?Q\|?|∞/);
      assert.equal(
        h.element('band-challenge-confirm').disabled,
        false,
        'a moved resistance can be submitted regardless of whether it passes',
      );
    }
    assert.equal(waveforms.size, 4, 'resistance changes must update the transient waveform');
    h.responses.push({ body: { token: `${mode}-wien-token`, user: {} } });
    await h.element('band-challenge-confirm').dispatch('click');
    await submission;
    assert.ok(h.requests[1].url.endsWith(`/auth/${mode}`));
    assert.deepEqual(h.requests[1].body.captcha, {
      challengeId: 'wien-challenge-1',
      resistanceOhms: 21043,
    });
    assert.equal(h.storage.get(tokenKey), `${mode}-wien-token`);
    if (mode === 'register') assert.equal(h.requests[1].body.communityAgreementAccepted, true);
  });
}

test('refresh can switch question types and cannot reuse a previous answer', async () => {
  const h = harness('register');
  const { submission } = await openChallenge(h, wienChallenge());
  h.element('wien-challenge-position').value = '21000';
  await h.element('wien-challenge-position').dispatch('input');
  h.responses.push({ body: challenge({ type: 'band' }) });
  await h.element('band-challenge-refresh').dispatch('click');
  assert.equal(h.element('wien-challenge-plot').hidden, true);
  assert.equal(h.element('wien-challenge-hint').hidden, true);
  assert.equal(h.element('wien-challenge-position').disabled, true);
  assert.equal(h.element('band-challenge-plot').hidden, false);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  await h.element('wien-challenge-position').dispatch('input');
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  h.element('band-challenge-position').value = '0.413';
  await h.element('band-challenge-position').dispatch('input');
  h.responses.push({ body: wienChallenge({ challengeId: 'wien-challenge-2' }) });
  await h.element('band-challenge-refresh').dispatch('click');
  assert.equal(h.element('band-challenge-plot').hidden, true);
  assert.equal(h.element('band-challenge-position').disabled, true);
  assert.equal(h.element('wien-challenge-hint').hidden, false);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  await h.element('band-challenge-position').dispatch('input');
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  h.element('wien-challenge-position').value = '21200';
  await h.element('wien-challenge-position').dispatch('input');
  h.responses.push({ body: { token: 'switched-token', user: {} } });
  await h.element('band-challenge-confirm').dispatch('click');
  await submission;
  assert.deepEqual(h.requests.at(-1).body.captcha, {
    challengeId: 'wien-challenge-2',
    resistanceOhms: 21200,
  });
});

test('a rejected Wien answer loads new circuit values and requires a fresh resistance selection', async () => {
  const h = harness('register');
  const { submission } = await openChallenge(h, wienChallenge());
  const slider = h.element('wien-challenge-position');
  slider.value = '23000';
  await slider.dispatch('input');
  h.responses.push(
    {
      status: 400,
      body: { message: '阻值不符合要求', code: 'registration_captcha_incorrect' },
    },
    {
      body: wienChallenge({
        challengeId: 'wien-retry',
        oscillator: {
          ...wienChallenge().oscillator,
          rOhms: 33000,
          rgOhms: 20000,
          rfMinOhms: 30000,
          rfMaxOhms: 50000,
          rfInitialOhms: 36000,
          qMin: 7,
        },
      }),
    },
  );
  await h.element('band-challenge-confirm').dispatch('click');
  assert.equal(h.requests.length, 3);
  assert.equal(h.element('band-challenge').open, true);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  assert.match(h.element('band-challenge-status').textContent, /阻值不符合要求/);
  assert.match(h.element('band-challenge-task').textContent, /7/);
  assert.equal(slider.value, '36000');
  assertResistanceLabel(h, 'r1-value', 33000);
  assertResistanceLabel(h, 'r2-value', 33000);
  assertResistanceLabel(h, 'rg-value', 20000);
  assertResistanceLabel(h, 'r0-value', 30000);
  assertResistanceLabel(h, 'rv-value', 6000);
  assertResistanceLabel(h, 'rf-value', 36000);
  slider.value = '42000';
  await slider.dispatch('input');
  h.responses.push({ body: { token: 'wien-retry-token', user: {} } });
  await h.element('band-challenge-confirm').dispatch('click');
  await submission;
  assert.deepEqual(h.requests.at(-1).body.captcha, {
    challengeId: 'wien-retry',
    resistanceOhms: 42000,
  });
  assert.equal(h.storage.get(tokenKey), 'wien-retry-token');
});

test('Wien expiry and cancellation preserve the authentication form', async () => {
  const h = harness();
  const { submission } = await openChallenge(h, wienChallenge());
  h.element('wien-challenge-position').value = '21000';
  await h.element('wien-challenge-position').dispatch('input');
  h.tick(120000);
  assert.equal(h.element('wien-challenge-position').disabled, true);
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  await h.element('band-challenge-confirm').dispatch('click');
  assert.equal(h.requests.length, 1);
  await h.element('band-challenge').dispatch('cancel');
  await submission;
  assert.equal(h.storage.get(tokenKey), 'existing-token');
  assert.equal(h.element('auth-community-agreement').checked, true);
  assert.equal(h.element('auth-password').value, 'password for tests');
  assert.equal(h.intervals.size, 0);
});

test('Wien wiper drags continuously over its full range and retains the released resistance', async () => {
  const h = harness('register');
  const { submission } = await openChallenge(h, wienChallenge());
  const graph = h.element('wien-challenge-graph');
  const slider = h.element('wien-challenge-position');
  await graph.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 400, clientY: 100 });
  assert.equal(slider.value, '18000', 'unrelated circuit parts must not move the wiper');
  await graph.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 360, clientY: 285 });
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 800, clientY: 280 });
  assert.equal(slider.value, '25000');
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 100, clientY: 280 });
  assert.equal(slider.value, '15000');
  await graph.dispatch('pointerup', { pointerId: 1, clientX: 421.14, clientY: 280 });
  assert.ok(Math.abs(Number(slider.value) - 21057) < 1e-8);
  await graph.dispatch('pointermove', { pointerId: 1, clientX: 480, clientY: 280 });
  assert.ok(Math.abs(Number(slider.value) - 21057) < 1e-8, 'release must stop the drag');
  h.responses.push({ body: { token: 'pointer-token', user: {} } });
  await h.element('band-challenge-confirm').dispatch('click');
  await submission;
  assert.ok(Math.abs(h.requests[1].body.captcha.resistanceOhms - 21057) < 1e-8);
  assert.equal(Object.hasOwn(h.requests[1].body.captcha, 'k'), false);
});

test('malformed or unknown challenge types fail closed and can be refreshed', async () => {
  for (const data of [wienChallenge({ oscillator: {} }), challenge({ type: 'unknown' })]) {
    const h = harness('register');
    h.element('auth-community-agreement').checked = true;
    h.responses.push({ body: data });
    const submission = h.submit();
    await flush();
    assert.equal(h.element('band-challenge-confirm').disabled, true);
    assert.equal(h.element('wien-challenge-plot').hidden, true);
    assert.equal(h.element('band-challenge-plot').hidden, true);
    assert.equal(h.element('band-challenge-refresh').disabled, false);
    h.responses.push({ body: wienChallenge() });
    await h.element('band-challenge-refresh').dispatch('click');
    assert.equal(h.element('wien-challenge-plot').hidden, false);
    await h.element('band-challenge-close').dispatch('click');
    await submission;
  }
});

for (const mode of ['login', 'register', 'remake']) {
  test(`${mode} preserves the activity return address across auth links and successful submission`, async () => {
    const next = '/surveys?id=activity-123#lookup';
    const h = harness(mode, next);
    h.authLinks.forEach((link) => {
      assert.equal(new URL(link.href, h.window.location.origin).searchParams.get('next'), next);
    });
    if (mode !== 'register') {
      h.responses.push({ body: { token: 'new-token', user: {} } });
      await h.submit();
    } else {
      const { submission } = await openChallenge(h);
      h.element('band-challenge-position').value = '0.413';
      await h.element('band-challenge-position').dispatch('input');
      h.responses.push({ body: { token: 'new-token', user: {} } });
      await h.element('band-challenge-confirm').dispatch('click');
      await submission;
    }
    assert.equal(h.window.location.href, next);
  });
}
for (const next of [
  'https://evil.test/surveys',
  '//evil.test/surveys',
  // eslint-disable-next-line no-script-url -- Reject executable return URLs.
  'javascript:alert(1)',
  '/adminusers',
  'http://[bad',
]) {
  test(`authentication rejects unsafe or unrelated return path: ${next}`, async () => {
    const h = harness('remake', next);
    h.responses.push({ body: { token: 'new-token', user: {} } });
    await h.submit();
    assert.equal(h.window.location.href, '/');
    assert.ok(h.authLinks.every((link) => !link.href.includes('next=')));
  });
}

function knapsackChallenge() {
  return {
    type: 'knapsack',
    challengeId: 'pack-1',
    communityAgreementVersion: agreementVersion,
    expiresAt: new Date(now + 120000).toISOString(),
    capacity: 5,
    items: [
      { weight: 2, value: 6 },
      { weight: 3, value: 4 },
      { weight: 5, value: 9 },
    ],
  };
}

test('knapsack toggles products, prevents overweight submission, and sends only indexes', async () => {
  const h = harness();
  const { submission } = await openChallenge(h, knapsackChallenge());
  const [first, second, third] = h.element('band-challenge-items').children;
  const confirm = h.element('band-challenge-confirm');
  assert.equal(confirm.disabled, true);
  await first.dispatch('click');
  await third.dispatch('click');
  assert.equal(confirm.disabled, true);
  assert.match(h.element('band-challenge-status').textContent, /超重 2 kg/);
  await third.dispatch('click');
  await second.dispatch('click');
  assert.equal(h.element('band-challenge-weight').textContent, '重量 5 / 5 kg');
  assert.equal(h.element('band-challenge-value').textContent, '总价值 ¥10');
  assert.equal(confirm.disabled, false);
  h.responses.push({ body: { token: 'ok', user: {} } });
  await confirm.dispatch('click');
  await submission;
  assert.deepEqual(h.requests.at(-1).body.captcha, { challengeId: 'pack-1', selected: [0, 1] });
});

test('switching types or refreshing replaces the challenge and clears selections', async () => {
  const h = harness();
  const { submission } = await openChallenge(h, knapsackChallenge());
  const stale = h.element('band-challenge-items').children[0];
  await stale.dispatch('click');
  for (const data of [wienChallenge(), challenge({ type: 'band' }), knapsackChallenge()]) {
    h.responses.push({ body: data });
    await h.element(`band-challenge-type-${data.type}`).dispatch('click');
    assert.equal(h.requests.at(-1).body.type, data.type);
    assert.equal(h.element('band-challenge-confirm').disabled, true);
    assert.equal(h.element('band-challenge-knapsack').hidden, data.type !== 'knapsack');
  }
  await stale.dispatch('click');
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  await h.element('band-challenge-items').children[1].dispatch('click');
  h.responses.push({ body: knapsackChallenge() });
  await h.element('band-challenge-refresh').dispatch('click');
  assert.equal(h.requests.at(-1).body.type, 'knapsack');
  assert.equal(h.element('band-challenge-confirm').disabled, true);
  assert.equal(h.element('band-challenge-value').textContent, '总价值 ¥0');
  await h.element('band-challenge-close').dispatch('click');
  await submission;
});

const registrationExamples = [
  ['student', { studentId: '2026012345' }],
  ['external', { studentId: '2026012345', department: '物理系' }],
  ['teacher', { department: '电子系' }],
  ['alumni', { educationLevel: 'master', entryYear: '2018' }],
];

function fillIdentity(h, type) {
  const { element } = h;
  if (type === 'external') element('auth-department').value = ' 物理系 ';
  if (type === 'teacher') {
    element('auth-department').value = ' 电子系 ';
  }
  if (type === 'alumni') {
    element('auth-student-id').value = '';
    element('auth-education-level').value = 'master';
    element('auth-entry-year').value = '2018';
  }
}

for (const [type, extra] of registrationExamples) {
  const expected = {
    identityType: type,
    fullName: 'Reader',
    email: 'reader@example.test',
    ...extra,
  };

  test(`${type}: login has one registration link, only registration offers whitelist requests`, () => {
    const login = harness('login', '', { identity: type });
    const registrationLinks = login.authLinks
      .map((link) => new URL(link.href, login.window.location.origin))
      .filter((url) => url.pathname === '/register');
    assert.equal(registrationLinks.length, 1);
    assert.equal(registrationLinks[0].searchParams.has('request'), false);
    assert.equal(registrationLinks[0].searchParams.get('identity'), type);
    assert.doesNotMatch(readPublic('login.html'), /申请加入白名单|首次注册/);
    assert.match(
      readPublic('login.html'),
      /auth-links auth-page-switch[^]*?id="student-register">去注册/,
    );
    assert.equal(readPublic('register.html').match(/id="auth-request-toggle"/g).length, 1);
    for (const request of [false, true]) {
      const page = harness('register', '', { identity: type, request });
      const loginLinks = page.authLinks
        .map((link) => new URL(link.href, page.window.location.origin))
        .filter((url) => url.pathname === '/login');
      assert.equal(loginLinks.length, 1);
      assert.equal(loginLinks[0].searchParams.get('identity'), type);
      assert.equal(loginLinks[0].searchParams.has('request'), false);
    }
  });

  test(`${type}: failed whitelist check highlights the existing application action without submitting`, async () => {
    const h = harness('register', '', { identity: type });
    fillIdentity(h, type);
    assert.equal(h.element('auth-request-toggle').hidden, true);
    assert.doesNotMatch(h.element('registration-eligibility-note').textContent, /THUEE人|提交核实/);
    h.responses.push({
      status: 403,
      body: { code: 'registration_not_whitelisted', message: '白名单未匹配' },
    });
    await h.element('send-email-code').dispatch('click');
    assert.match(
      h.element('registration-eligibility-note').textContent,
      /未匹配.*先核对.*提交核实/,
    );
    assert.equal(
      h.element('registration-eligibility-note').textContent.includes('THUEE人'),
      type === 'alumni',
    );
    assert.equal(h.element('auth-request-toggle').hidden, false);
    assert.equal(h.element('auth-submit').textContent, '提交核实');
    assert.equal(h.element('auth-account-fields').hidden, true);
    assert.equal(h.element('auth-email').value.trim(), expected.email);
    assert.equal(h.element('auth-full-name').value.trim(), expected.fullName);
    assert.equal(h.element('auth-community-agreement').checked, false);
    assert.equal(h.requests.length, 1);
  });

  test(`${type}: the same four links preserve mode, identity and safe return address`, () => {
    const next = '/discussion?post=demo';
    for (const mode of ['login', 'register']) {
      const h = harness(mode, next, { identity: type });
      assert.equal(h.identityLinks.length, 4);
      const active = h.identityLinks.filter((a) => a.attributes['aria-current'] === 'page');
      assert.deepEqual(
        active.map((a) => a.dataset.identity),
        [type],
      );
      for (const link of [...h.authLinks, ...h.identityLinks]) {
        const url = new URL(link.href, h.window.location.origin);
        assert.equal(url.searchParams.get('next'), next);
        assert.equal(url.searchParams.get('identity'), link.dataset?.identity || type);
        if (link.dataset) assert.equal(url.pathname, `/${mode}`);
      }
      assert.ok(
        h.element('auth-page-title').textContent.endsWith(mode === 'login' ? '登录' : '注册'),
      );
    }
  });

  test(`${type}: login keeps password and privacy flow independent of first registration`, async () => {
    const h = harness('login', '', { identity: type });
    h.element('auth-identifier').value = type === 'student' ? 'temp_example' : 'reader';
    h.responses.push({ body: { token: 'existing-account', user: {} } });
    await h.submit();
    assert.equal(h.requests.length, 1);
    const { url, body } = h.requests[0];
    assert.ok(url.endsWith('/auth/login'));
    assert.equal(body.identityType, type);
    assert.equal(body.privacyAccepted, true);
    assert.equal(body.identifier, h.element('auth-identifier').value);
    assert.equal(body.teacherLogin, type === 'teacher' ? true : undefined);
    assert.equal(h.optionReads.length, 0);
    assert.equal(h.storage.get(tokenKey), 'existing-account');
  });

  test(`${type}: whitelist requests share only identity and consent and never log in`, async () => {
    const h = harness('register', '', { identity: type });
    fillIdentity(h, type);
    h.responses.push({ status: 403, body: { code: 'registration_not_whitelisted' } });
    await h.element('send-email-code').dispatch('click');
    assert.equal(h.element('auth-code-field').hidden, true);
    assert.equal(h.element('auth-account-fields').hidden, true);
    await h.submit();
    assert.equal(h.requests.length, 1);
    assert.equal(h.element('auth-community-agreement-error').hidden, false);
    h.element('auth-community-agreement').checked = true;
    h.responses.push({ status: 202, body: { message: '已提交申请' } });
    await Promise.all([h.submit(), h.submit()]);
    assert.equal(h.element('auth-submit').hidden, true);
    await h.submit();
    assert.equal(h.requests.length, 2);
    assert.ok(h.requests[1].url.endsWith('/auth/whitelist-request'));
    assert.deepEqual(h.requests[1].body, {
      ...expected,
      communityAgreementAccepted: true,
      communityAgreementVersion: agreementVersion,
    });
    assert.equal(h.storage.get(tokenKey), 'existing-token');
    assert.equal(h.element('auth-message').textContent, '已提交申请');
    await h.element('auth-request-toggle').dispatch('click');
    assert.equal(h.element('auth-account-fields').hidden, false);
    assert.equal(h.element('auth-code-field').hidden, false);
    assert.equal(h.element('auth-community-agreement').checked, false);
    assert.equal(h.element('auth-email').value.trim(), expected.email);
    assert.equal(h.element('auth-full-name').value.trim(), expected.fullName);
  });

  test(`${type}: mail and final registration use identical whitelist fields while questions are paused`, async () => {
    const h = harness('register', '', { identity: type });
    fillIdentity(h, type);
    h.responses.push({ body: { registrationChallengeRequired: false } });
    await h.element('send-email-code').dispatch('click');
    assert.ok(h.requests[0].url.endsWith('/auth/send-email-code'));
    assert.deepEqual(h.requests[0].body, expected);
    h.element('auth-community-agreement').checked = true;
    h.responses.push({ body: { token: 'registered', user: {} } });
    await h.submit();
    assert.equal(h.requests.length, 2);
    assert.equal(h.optionReads.length, 0);
    assert.ok(h.requests[1].url.endsWith('/auth/register'));
    assert.deepEqual(h.requests[1].body, {
      ...expected,
      username: 'reader',
      password: 'password for tests',
      emailCode: '123456',
      communityAgreementAccepted: true,
      communityAgreementVersion: agreementVersion,
    });
    assert.equal(h.element('band-challenge').open, false);
    assert.equal(h.storage.get(tokenKey), 'registered');
  });
}

test('a reloaded form reads the current challenge setting and still displays the full privacy policy', async () => {
  const h = harness('register', '', { questions: false });
  const calls = [];
  h.window.freeBbsPrivacy.ensureAccepted = async (token, status) => calls.push([token, status]);
  h.element('auth-community-agreement').checked = true;
  h.responses.push({
    body: { token: 'new', user: {}, privacyPolicy: { requiresFullPolicy: true } },
  });
  await h.submit();
  assert.equal(h.optionReads.length, 1);
  assert.equal(h.optionReads[0].method, 'GET');
  assert.equal(h.optionReads[0].cache, 'no-store');
  assert.ok(h.requests[0].url.endsWith('/auth/register'));
  assert.equal(Object.hasOwn(h.requests[0].body, 'captcha'), false);
  assert.deepEqual(calls, [['new', { requiresFullPolicy: true }]]);
});

test('invalid family-specific details stop email requests, and editing a detail clears the old code', async () => {
  for (const [identity, id, invalid] of [
    ['external', 'auth-student-id', ''],
    ['external', 'auth-department', '  '],
    ['teacher', 'auth-full-name', '  '],
    ['teacher', 'auth-department', '  '],
    ['teacher', 'auth-email', '  '],
    ['teacher', 'auth-email', 'bad-address'],
    ['alumni', 'auth-entry-year', '123'],
    ['alumni', 'auth-education-level', ''],
  ]) {
    const h = harness('register', '', { identity });
    fillIdentity(h, identity);
    h.element(id).value = invalid;
    await h.element('send-email-code').dispatch('click');
    assert.equal(h.element(`${id}-error`).hidden, false);
    assert.equal(h.requests.length, 0);
    await h.element(id).dispatch('change');
    assert.equal(h.element('auth-email-code').value, '');
    assert.equal(h.element(`${id}-error`).hidden, true);
  }
});

test('the original teacher route opens teacher login and sends the setup flag', async () => {
  const h = harness('login', '', { path: '/teacher-login', identity: 'student' });
  assert.equal(h.element('auth-page-title').textContent, '教师登录');
  h.responses.push({ body: { token: 'teacher' } });
  await h.submit();
  assert.equal(h.requests[0].body.identityType, 'teacher');
  assert.equal(h.requests[0].body.teacherLogin, true);
});

test('student training invitation stays in the fragment and cannot replace the checked identity', async () => {
  const hash = '#training-invite=sample';
  const h = harness('register', '', { hash });
  h.responses.push({ body: { registrationChallengeRequired: false } });
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.requests[0].body.trainingInvite, 'sample');
  assert.equal(h.requests[0].body.studentId, '2026012345');
  for (const l of h.identityLinks)
    assert.equal(
      new URL(l.href, h.window.location.origin).hash,
      l.dataset.identity === 'student' ? hash : '',
    );
  const other = harness('register', '', { hash, identity: 'external' });
  fillIdentity(other, 'external');
  other.responses.push({ body: {} });
  await other.element('send-email-code').dispatch('click');
  assert.equal(Object.hasOwn(other.requests[0].body, 'trainingInvite'), false);
});

test('review requires a recent mismatch, never a URL flag, an existing account or a network error', async () => {
  for (const result of [
    { status: 403, body: { code: 'registration_identity_claimed', message: '已有账号' } },
    { status: 500, body: { code: 'registration_not_whitelisted' } },
    { status: 429, body: { message: '请求过于频繁' } },
    new Error('网络中断'),
  ]) {
    const h = harness('register', '/surveys', { identity: 'teacher', request: true });
    fillIdentity(h, 'teacher');
    assert.equal(h.element('auth-account-fields').hidden, false);
    h.responses.push(result);
    await h.element('send-email-code').dispatch('click');
    assert.equal(h.element('auth-request-toggle').hidden, true);
    assert.equal(h.element('auth-submit').textContent, '同意公约并注册');
    assert.equal(h.requests.length, 1);
    if (result.status === 403)
      assert.match(h.element('auth-email-error').textContent, /登录或找回密码/);
    for (const link of h.identityLinks) {
      const params = new URL(link.href, h.window.location.origin).searchParams;
      assert.equal(params.has('request'), false);
      assert.equal(params.get('next'), '/surveys');
    }
  }
});

test('only alumni without a whitelist match see the mini program requirement', async () => {
  assert.doesNotMatch(readPublic('register.html'), /离系年份|年级|在校姓名/);
  const h = harness('register', '', { identity: 'alumni' });
  fillIdentity(h, 'alumni');
  assert.equal(h.element('auth-full-name-label').textContent, '姓名');
  assert.equal(h.element('auth-email-label').textContent, '联系邮箱');
  assert.equal(h.element('auth-student-id-field').hidden, true);
  assert.doesNotMatch(h.element('registration-eligibility-note').textContent, /THUEE人/);
  h.responses.push({ status: 403, body: { code: 'registration_not_whitelisted' } });
  await h.element('send-email-code').dispatch('click');
  assert.match(
    h.element('registration-eligibility-note').textContent,
    /“THUEE人”小程序.*姓名和入学年份一致.*通过系友认证/,
  );
  await h.element('auth-request-toggle').dispatch('click');
  assert.doesNotMatch(h.element('registration-eligibility-note').textContent, /THUEE人/);
});

test('teachers provide their name, department and work email without choosing a teacher role', async () => {
  const h = harness('register', '', { identity: 'teacher' });
  assert.doesNotMatch(readPublic('register.html'), /auth-teacher-type|teacherType|教师类别/);
  assert.equal(h.element('auth-email-label').textContent, '工作邮箱');
  assert.equal(h.element('auth-department-field').hidden, false);
  assert.equal(h.element('auth-department').required, true);
  for (const id of ['auth-student-id', 'auth-education-level', 'auth-entry-year']) {
    assert.equal(h.element(id).disabled, true);
    assert.equal(h.element(id).required, false);
    assert.equal(h.element(`${id}-field`).hidden, true);
  }
  fillIdentity(h, 'teacher');
  h.responses.push({ status: 403, body: { code: 'registration_not_whitelisted' } });
  await h.element('send-email-code').dispatch('click');
  assert.equal(h.element('auth-account-fields').hidden, true);
  assert.equal(h.element('auth-code-field').hidden, true);
  assert.equal(h.requests.length, 1);
});

test('registration and applications explain processing before the form without changing login consent', () => {
  const page = readPublic('register.html');
  const notice = page.slice(page.indexOf('auth-admission-notice'), page.indexOf('<form'));
  const paragraphs = [...notice.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(([, text]) =>
    text.replace(/<[^>]+>/g, '').trim(),
  );
  assert.deepEqual(paragraphs, [
    '本站用您填写的身份资料核对院系或管理员提供的名单。',
    '学生需提供姓名、学号和清华邮箱，外系学生还需提供就读院系；教师需提供姓名、院系和工作邮箱；系友需提供姓名、在系培养阶段、入学年份及联系邮箱。',
    '本站记录申请来源、核验和名额使用情况，供账号系统及必要的管理员核对，不公开展示名单。相关资料只在核验和资格管理所需期间保存。',
    '如需核查、更正或申请删除资料，请联系feedback@free-bbs.cn。',
  ]);
  assert.match(notice, /href="mailto:feedback@free-bbs\.cn"/);
  assert.doesNotMatch(readPublic('login.html'), /auth-admission-notice/);
});
