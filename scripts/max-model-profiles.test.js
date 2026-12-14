const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { prepareChange } = require('../backend/max-model-profiles');

const { JSDOM } = createRequire(path.resolve(__dirname, '../development/package.json'))('jsdom');
const asset = (name) => fs.readFileSync(path.resolve(__dirname, '../public', name), 'utf8');
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
const primary = {
  id: 'primary',
  name: '主模型',
  model: 'default',
  baseUrl: 'https://example.org/v1',
  configured: true,
  lastFour: '4321',
};
const current = { profiles: [primary], activeId: 'primary', revision: 4 };

test('backup rejects unsafe addresses and incomplete, duplicate or stale changes', async () => {
  const input = {
    action: 'save',
    name: '备用一',
    model: 'provider/alt',
    revision: 4,
    apiKey: 'test-only',
  };
  for (const baseUrl of [
    'http://example.org',
    'https://user:pass@example.org',
    'https://127.0.0.1',
    'https://localhost',
    'https://example.org/v1?key=x',
    'https://example.org/v1/chat/completions',
  ]) {
    await assert.rejects(prepareChange({ ...input, baseUrl }, current), /公网 HTTPS/);
  }
  await assert.rejects(prepareChange({ ...input, name: primary.name }, current), /配置名称/);
  await assert.rejects(prepareChange({ ...input, revision: 3 }, current), { status: 409 });
  await assert.rejects(prepareChange({ ...input, id: 'primary' }, current), /无效/);
  await assert.rejects(
    prepareChange({ ...input, apiKey: '' }, current, async () => primary.baseUrl),
    /填写对应/,
  );
});

test('adding, switching, restoring and deleting do not copy secrets or automatically activate', async (t) => {
  const dom = new JSDOM(asset('system-settings-model.html'), { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  const byId = (id) => document.getElementById(id);
  const action = (label) => document.querySelector(`#max-list [aria-label="${label}"]`);
  const state = structuredClone(current);
  const calls = [];
  window.freeBbsApp = {
    userState: { token: 'demo', isAdmin: true, isLoggedIn: true },
    sessionReady: Promise.resolve(),
    async callApi(url, options) {
      assert.equal(url, '/admin/system-settings/model/profiles');
      if (options.method === 'GET') return structuredClone(state);
      const input = JSON.parse(options.body);
      calls.push(input);
      const change = await prepareChange(input, state, async (value) => value);
      if (change.profile)
        state.profiles.push({ ...change.profile, lastFour: '1234', configured: true });
      if (change.action === 'activate') state.activeId = change.id;
      if (change.action === 'remove')
        state.profiles = state.profiles.filter((p) => p.id !== change.id);
      state.revision += 1;
      return structuredClone(state);
    },
  };
  window.eval(asset('max-model-profiles.js'));
  await settle();
  byId('max-add').click();
  const form = byId('system-model-form');
  form.elements.label.value = '备用一';
  form.elements.baseUrl.value = 'https://example.org/v2';
  form.elements.model.value = 'second';
  form.elements.apiKey.value = 'test-only-1234';
  form.requestSubmit();
  await settle();
  assert.equal(state.activeId, 'primary');
  assert.equal(form.elements.apiKey.value, '');
  assert.ok(!document.body.textContent.includes('test-only'));
  window.confirm = () => false;
  action('切换使用 备用一').click();
  assert.equal(calls.length, 1);
  window.confirm = () => true;
  action('切换使用 备用一').click();
  await settle();
  assert.equal(state.activeId, state.profiles[1].id);
  assert.equal(action('删除 备用一'), null);
  assert.equal(calls[1].apiKey, undefined);
  action('切换使用 主模型').click();
  await settle();
  action('删除 备用一').click();
  await settle();
  assert.deepEqual(state.profiles, [primary]);
  action('管理密钥 主模型').click();
  form.elements.apiKey.value = 'not-saved';
  window.freeBbsApp.userState.isAdmin = false;
  window.dispatchEvent(new window.Event('freebbs:session-change'));
  assert.equal(form.elements.apiKey.value, '');
  assert.equal(byId('max-list').children.length, 0);
});
