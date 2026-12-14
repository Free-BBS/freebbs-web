const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const { JSDOM } = createRequire(path.join(root, 'development/package.json'))('jsdom');
const asset = (name) => fs.readFileSync(path.join(root, 'public', name), 'utf8');
const data = {
  revision: 'initial',
  hosts: ['smtp.163.com', 'smtp.qq.com'],
  purposes: { register: '注册验证码', announcement: '公告' },
  accounts: [
    {
      id: 'primary',
      builtIn: true,
      enabled: true,
      purposes: ['register', 'announcement'],
      email: 'main@example.org',
      host: 'smtp.qq.com',
      port: 465,
    },
  ],
};
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

async function setup(t, callApi) {
  const dom = new JSDOM(asset('system-settings-mail.html'), { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  const byId = (id) => document.getElementById(id);
  const dialog = byId('mail-editor');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const userState = { isAdmin: true, isLoggedIn: true, token: 'demo' };
  window.freeBbsApp = { userState, callApi, sessionReady: Promise.resolve() };
  window.eval(asset('system-settings-mail.js'));
  await settle();
  return { window, byId, dialog, form: byId('mail-form') };
}

test('mail settings link and editor submit purpose and priority, clearing the input on success', async (t) => {
  assert.match(asset('system-settings.html'), /href="\/system-settings\/mail"/);
  let sent;
  const { byId, form, dialog } = await setup(t, async (url, options) => {
    assert.equal(url, '/admin/system-settings/mail');
    if (options.method === 'GET') return data;
    sent = JSON.parse(options.body);
    const [account, primary] = sent.accounts;
    return { ...data, accounts: [{ ...account, id: 'new', pass: undefined }, primary] };
  });
  byId('add-mail').click();
  form.elements.email.value = 'backup@example.org';
  form.elements.pass.value = 'mock-only';
  form.elements.priority.value = '0';
  form.querySelector('[value="announcement"]').click();
  form.requestSubmit();
  await settle();
  assert.equal(sent.revision, data.revision);
  assert.equal(sent.accounts[0].email, 'backup@example.org');
  assert.equal(sent.accounts[0].pass, 'mock-only');
  assert.deepEqual(sent.accounts[0].purposes, ['register', 'announcement']);
  assert.equal(dialog.open, false);
  assert.equal(form.elements.pass.value, '');
  assert.match(
    byId('mail-preview').querySelector('dd').textContent,
    /backup@example.org→main@example.org/,
  );
  assert.doesNotMatch(byId('mail-list').textContent, /mock-only/);
});

test('a session change discards sensitive fields and ignores late responses', async (t) => {
  let finish;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  const { window, byId, form, dialog } = await setup(t, async (_, opts) =>
    opts.method === 'GET' ? data : pending,
  );
  byId('add-mail').click();
  form.elements.email.value = 'backup@example.org';
  form.elements.pass.value = 'only-in-form';
  form.requestSubmit();
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'free_bbs_auth_token' }));
  finish(data);
  await settle();
  assert.equal(dialog.open, false);
  assert.equal(form.elements.pass.value, '');
  assert.equal(byId('mail-list').textContent, '');
  assert.equal(byId('mail-preview').textContent, '');
});
