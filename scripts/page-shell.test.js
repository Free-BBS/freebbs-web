const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { preparePageShell, SITE_FOOTER, PROFILES } = require('../page-shell');

const root = path.join(__dirname, '../public/pages');

test('remote font CSS never blocks first paint, while local styles stay render-blocking', () => {
  const html = preparePageShell(fs.readFileSync(path.join(root, 'settings.html'), 'utf8'));
  const font = html.match(/<link\b[^>]*href="https:\/\/fonts.googleapis.com\/css[^>]*>/)[0];
  assert.match(font, /media="print"/);
  assert.match(font, /this.media='all'/);
  assert.match(font, /display=optional/);
  assert.match(html, /<link rel="stylesheet" href="\/shell\/styles.css" \/>/);
  assert.equal(preparePageShell(html), html);
});

test('ranch paints theme and public scenery before its loading placeholder, without account data', () => {
  const html = preparePageShell(fs.readFileSync(path.join(root, 'ranch.html'), 'utf8'));
  const theme = html.indexOf('<script src="/shell/typography.js"');
  const scenery = html.indexOf('<script src="/features/ranch/ranch-environment.js"');
  assert.ok(theme < scenery && scenery < html.indexOf('<div class="page-shell'));
  assert.equal(html.split('src="/features/ranch/ranch-environment.js"').length - 1, 1);
  assert.match(html, /class="ranch-loading"/);
});

test('versioned request consumers receive the shared runtime once and in order', () => {
  const source =
    '<html><head></head><body><script src="/shell/app-core.js?v=calendar-1"></script><script src="/shell/notifications.js?v=2"></script></body></html>';
  const result = preparePageShell(source);
  assert.equal(result.split('src="/shell/request-runtime.js"').length - 1, 1);
  assert.ok(
    result.indexOf('src="/shell/request-runtime.js"') < result.indexOf('src="/shell/app-core.js?v=calendar-1"'),
  );
  assert.equal(preparePageShell(result), result);
  assert.equal(result.split('src="/shell/ui-state.js"').length - 1, 1);
  assert.ok(result.indexOf('src="/shell/ui-state.js"') < result.indexOf('src="/shell/app-core.js?v=calendar-1"'));
});

test("a page's base layer loads right after styles.css, under the shared polish layers", () => {
  for (const filename of [
    'course.html',
    'circuit.html',
    'knowledge.html',
    'markdown-editor.html',
  ]) {
    const result = preparePageShell(fs.readFileSync(path.join(root, filename), 'utf8'));
    const at = (href) => result.indexOf(`href="${href}"`);
    assert.ok(at('/shell/styles.css') >= 0 && at('/shell/styles.css') < at('/features/course/course.css'), filename);
    assert.ok(at('/features/course/course.css') < at('/shell/ui-polish.css'), `${filename}: course.css under ui-polish`);
    assert.equal(result.split('href="/features/course/course.css"').length - 1, 1, `${filename}: course.css once`);
  }
});

test('generated appearance entries load the shared preference data before the early theme', () => {
  for (const preferences of ['', '<script src="/shell/typography-preferences.js"></script>']) {
    const source = `<html><head></head><body><main></main><script src="/shell/typography.js"></script>${preferences}</body></html>`;
    const result = preparePageShell(source);
    assert.equal(result.split('src="/shell/typography-preferences.js"').length - 1, 1);
    assert.ok(
      result.indexOf('src="/shell/typography-preferences.js"') < result.indexOf('src="/shell/typography.js"'),
    );
    assert.ok(result.indexOf('src="/shell/typography-preferences.js"') < result.indexOf('</head>'));
    assert.match(result, /<body[^>]*>\s*<script src="\/shell\/typography.js"><\/script>/);
    assert.equal(preparePageShell(result), result);
  }
});

test('legacy development entry delegates to the app without a duplicate page shell', () => {
  const source = fs.readFileSync(path.join(root, 'development.html'), 'utf8');
  assert.equal(source.split('src="/features/development/development-entry.js"').length - 1, 1);
  assert.match(source, /href="\/development\/"/);
  assert.doesNotMatch(source, /<main\b|<footer\b|src="\/shell\/(?:app|notifications)\.js"/);
  assert.ok(!preparePageShell(source).includes(SITE_FOOTER));
});

// The legacy development document only redirects; its destination owns the app shell.
for (const filename of fs
  .readdirSync(root)
  .filter(
    (name) =>
      name.endsWith('.html') &&
      !['404.html', 'circuit-embed.html', 'development.html'].includes(name),
  )) {
  test(`${filename} has one shared footer and early, single appearance initialization`, () => {
    const source = fs.readFileSync(path.join(root, filename), 'utf8');
    const result = preparePageShell(source);
    assert.equal(result.split(SITE_FOOTER).length - 1, 1);
    assert.equal(result.split('href="/shell/site-footer.css"').length - 1, 1);
    for (const label of [
      '关于 FREE BBS',
      'FREE BBS 工作人员名单',
      '清华大学电子系',
      '电子系学生科协',
    ])
      assert.ok(result.includes(label));
    const actionFooters = (source.match(/<footer\b(?![^>]*\bsite-footer)/g) || []).length;
    assert.equal((result.match(/<footer\b(?![^>]*\bsite-footer)/g) || []).length, actionFooters);
    assert.doesNotMatch(result, /<!-- shell:/, 'every shell marker is expanded');
    const once = (needle) => assert.equal(result.split(needle).length - 1, 1, `${needle} once`);
    const before = (a, b) => assert.ok(result.indexOf(a) < result.indexOf(b), `${a} before ${b}`);
    if (result.includes('src="/shell/typography.js"')) {
      once('src="/shell/typography.js"');
      once('src="/shell/typography-preferences.js"');
      before('src="/shell/typography-preferences.js"', 'src="/shell/typography.js"');
      assert.match(result, /<body[^>]*>\s*<script src="\/shell\/typography.js"><\/script>/);
    }
    if (result.includes('src="/shell/app-core.js"')) {
      // The shared runtime loads once, in order, before the app and its consumers.
      for (const src of ['/shell/username-guard.js', '/shell/request-runtime.js', '/shell/ui-state.js', '/shell/app-core.js'])
        once(`src="${src}"`);
      before('src="/shell/typography.js"', 'src="/shell/request-runtime.js"');
      before('src="/shell/request-runtime.js"', 'src="/shell/ui-state.js"');
      before('src="/shell/ui-state.js"', 'src="/shell/app-core.js"');
      if (result.includes('src="/shell/notifications.js"'))
        before('src="/shell/app-core.js"', 'src="/shell/notifications.js"');
      // The header skeleton the app fills in.
      const header = result.match(/<header class="topbar[\s\S]*?<\/header>/)[0];
      for (const id of ['user-panel', 'user-name', 'user-status'])
        assert.equal(header.split(`id="${id}"`).length - 1, 1, `header has #${id}`);
    }
    assert.ok(preparePageShell(result) === result, 'shared transform is idempotent');
  });
}

// What page-shell.js provides is written there once, not copied into pages.
for (const filename of fs
  .readdirSync(root)
  .filter(
    (name) => name.endsWith('.html') && !['circuit-embed.html', 'development.html'].includes(name),
  )) {
  test(`${filename} declares a shell profile and keeps no copy of the shared parts`, () => {
    const source = fs.readFileSync(path.join(root, filename), 'utf8');
    const profile = (source.match(/<html\b[^>]*\bdata-shell="([\w-]+)"/) || [])[1];
    assert.ok(PROFILES[profile], `data-shell="${profile}" is a known profile`);
    const shared = [
      ...PROFILES[profile].styles.map((href) => `href="${href}"`),
      ...PROFILES[profile].scripts.concat(PROFILES[profile].app).map((src) => `src="${src}"`),
      'href="/shell/ui-system.css"',
    ];
    for (const needle of shared)
      assert.ok(!source.includes(needle), `${needle} comes from the shell`);
    assert.doesNotMatch(
      source,
      /class="nav-link\b|class="searchbar"/,
      'navigation comes from app.js',
    );
    assert.doesNotMatch(source, /(?:href|src)="\/[^"?]+\?v=/, 'assets revalidate; no ?v= versions');
  });
}
