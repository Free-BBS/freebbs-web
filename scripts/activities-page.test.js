const { readAppSource } = require('./helpers/app-source');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('./helpers/frontend-vm');
const test = require('node:test');
const requestRuntime = require('../public/shell/request-runtime');
const { servedPage } = require('./helpers/served-page');

const common = fs.readFileSync('public/features/surveys/surveys-common.js', 'utf8');

test('activity requests use same-origin API on local, HTTPS and custom-port sites', async () => {
  for (const origin of [
    'http://127.0.0.1:3000',
    'http://localhost:4300',
    'https://freebbs.example',
    'https://preview.example:3000',
  ]) {
    const requests = [];
    const window = { location: new URL(origin) };
    const fetchFixture = async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({ ok: true }) };
    };
    window.freeBbsRequests = {
      request: (input, options, consume) =>
        requestRuntime.request(input, options, consume, fetchFixture),
    };
    vm.runInNewContext(common, {
      window,
      localStorage: { getItem: () => 'session-token' },
      fetch: fetchFixture,
    });
    await window.SurveyUI.api('/surveys');
    await window.SurveyUI.api('/surveys/test/entries', 'POST', { answers: {} });
    assert.equal(requests[0].url, `${origin}/api/surveys`);
    assert.equal(requests[1].url, `${origin}/api/surveys/test/entries`);
    assert.equal(requests[1].options.headers.Authorization, 'Bearer session-token');
  }
});
test('activities are visible in shared navigation and both pages reuse the site shell', () => {
  const app = readAppSource();
  assert.match(app, /\{ href: '\/surveys', icon: 'calendar', label: '活动报名（试用）' \}/);
  for (const file of ['public/pages/surveys.html', 'public/pages/system-settings-surveys.html']) {
    const html = servedPage(file);
    assert.match(html, /class="nav-actions"/);
    assert.match(html, /class="mobile-nav"/);
    assert.match(html, /src="\/shell\/app-boot\.js"/);
    assert.match(html, /\/styles.css/);
    assert.match(html, /activities-main/);
  }
  assert.match(
    fs.readFileSync('public/pages/system-settings-surveys.html', 'utf8'),
    /name="requiresLogin"/,
  );
});

test('activity typography follows shared font roles and rem scale', () => {
  const css = fs.readFileSync('public/features/surveys/surveys.css', 'utf8');
  assert.doesNotMatch(css, /font-size:\s*\d+px|font:\s*(?:\d+\s+)?\d+px/);
  assert.match(css, /var\(--font-zh-ui\)/);
  assert.match(css, /var\(--font-latin\)/);
  assert.match(css, /var\(--font-code\)/);
  for (const file of ['public/pages/surveys.html', 'public/pages/system-settings-surveys.html']) {
    assert.match(servedPage(file), /src="\/shell\/typography.js"/);
  }
});
