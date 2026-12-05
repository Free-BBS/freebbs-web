const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const cheerio = require('cheerio');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const pages = {
  'pages/login.html': 1,
  'pages/register.html': 2,
  'pages/remake.html': 2,
  'pages/settings.html': 12,
  'pages/adminusers.html': 6,
  'pages/aichat.html': 3,
  'pages/discussion.html': 2,
  'pages/guide.html': 4,
  'pages/inventory.html': 7,
  'pages/knowledge.html': 11,
  'pages/markdown-editor.html': 1,
  'pages/publish.html': 1,
  'pages/staff.html': 1,
  'pages/surveys.html': 1,
  'pages/system-settings-course-materials.html': 2,
  'pages/system-settings-model.html': 6,
  'pages/system-settings-rewards.html': 10,
  'pages/system-settings-surveys.html': 10,
  'pages/tool-workshop.html': 8,
  'pages/workbench.html': 27,
};

for (const [file, count] of Object.entries(pages)) {
  test(`${file} migrates only explicit ordinary action roles`, () => {
    const $ = cheerio.load(read(`public/${file}`));
    const roles = $('.bbs-action');
    assert.equal(roles.length, count);
    roles.each((_, element) => {
      assert.ok(['button', 'a'].includes(element.tagName));
      const node = $(element);
      assert.match(node.attr('data-action-tone') || '', /^(primary|secondary|quiet|danger)$/);
      assert.equal(
        node
          .attr('class')
          .split(/\s+/)
          .filter((value) => value === 'bbs-action').length,
        1,
      );
      assert.ok(node.text().trim(), 'ordinary controls must retain their accessible text');
    });
    $('[data-action-tone]').each((_, element) => assert.ok($(element).hasClass('bbs-action')));
  });
}

test('destructive operations and normal submits retain explicit distinct roles', () => {
  const cases = [
    ['settings', '#settings-logout-button', 'danger'],
    ['settings', '[data-avatar-action="confirm"]', 'primary'],
    ['settings', '[data-avatar-action="cancel"]', 'secondary'],
    ['knowledge', '#knowledge-editor-discard-confirm', 'danger'],
    ['system-settings-model', '#system-model-api-key-clear', 'danger'],
    ['system-settings-model', '#moderation-settings-form [type="submit"]', 'primary'],
    ['system-settings-model', '#moderation-settings-key-clear', 'danger'],
    ['system-settings-model', '#moderation-settings-reload', 'secondary'],
    ['system-settings-rewards', '#reward-confirm-send', 'primary'],
    ['workbench', '#workbench-campus-disconnect', 'danger'],
    ['workbench', '#workbench-schedule-delete', 'danger'],
    ['workbench', '#workbench-course-import-confirm', 'primary'],
  ];
  for (const [file, selector, tone] of cases) {
    const $ = cheerio.load(read(`public/pages/${file}.html`));
    assert.equal($(selector).attr('data-action-tone'), tone, `${file} ${selector}`);
  }
  const workbench = cheerio.load(read('public/pages/workbench.html'));
  assert.equal(
    workbench('.workbench-course-import-toolbar [type="submit"]').attr('data-action-tone'),
    'secondary',
  );
});

test('migration keeps native hiding, disabling, and delegated business selectors', () => {
  const settings = cheerio.load(read('public/pages/settings.html'));
  for (const action of ['confirm', 'cancel']) {
    const button = settings(`[data-avatar-action="${action}"]`);
    assert.ok(button.is('[hidden]'));
    assert.equal(button.attr('type'), 'button');
  }
  const inventory = cheerio.load(read('public/pages/inventory.html'));
  assert.ok(inventory('#wallet-ledger-more').is('[hidden]'));
  const surveys = cheerio.load(read('public/pages/system-settings-surveys.html'));
  assert.ok(surveys('#previous-page').is('[disabled]'));
  assert.ok(surveys('#export').is('[disabled]'));
  const tool = cheerio.load(read('public/pages/tool-workshop.html'));
  assert.ok(tool('#tool-cancel').is('[hidden]'));
  const model = cheerio.load(read('public/pages/system-settings-model.html'));
  for (const selector of [
    '#moderation-settings-form [type="submit"]',
    '#moderation-settings-key-clear',
    '#moderation-settings-key-toggle',
  ])
    assert.ok(model(selector).is('[disabled]'), selector);
  assert.equal(model('#moderation-settings-reload').attr('type'), 'button');
  assert.ok(!model('#moderation-settings-reload').is('[disabled]'));
});

test('icon toggles, tabs, scenic controls and editor tools are not ordinary actions', () => {
  const cases = [
    ['pages/knowledge.html', '#knowledge-tools-toggle, #knowledge-chat-toggle, .knowledge-tag-button'],
    ['pages/markdown-editor.html', '#markdown-upload-button'],
    ['pages/system-settings-model.html', '#system-model-api-key-toggle'],
    ['pages/system-settings-model.html', '#moderation-settings-key-toggle'],
    [
      'pages/workbench.html',
      '#workbench-companion-avatar, #workbench-week-previous, #workbench-view-toggle',
    ],
    ['pages/discussion.html', '.discussion-filter-chip'],
  ];
  for (const [file, selector] of cases) {
    const $ = cheerio.load(read(`public/${file}`));
    assert.ok($(selector).length, `exception selector must remain current: ${file}`);
    assert.equal($(selector).filter('.bbs-action').length, 0);
  }
  for (const file of [
    'pages/world.html',
    'pages/circuit.html',
    'pages/circuit-challenge.html',
    'pages/course-map-editor.html',
  ]) {
    assert.equal(cheerio.load(read(`public/${file}`))('.bbs-action').length, 0, file);
  }
  for (const file of Object.keys(pages)) {
    const $ = cheerio.load(read(`public/${file}`));
    assert.equal($('.avatar, .user-name, .user-icon-button').filter('.bbs-action').length, 0);
  }
});

test('survey factory maps normal and destructive roles without changing its session guard', () => {
  const source = read('public/features/admin/system-settings-surveys.js');
  const factory = source
    .match(/ {2}function button\([\s\S]*?\n {2}function entryRows/)[0]
    .replace(/\n {2}function entryRows$/, '');
  let allowed = true;
  let live = true;
  let invoked = 0;
  const context = {
    allowed,
    current: () => live,
    capture: () => ({}),
    message() {},
    report() {},
    el: () => ({ classList: { add() {} }, dataset: {} }),
  };
  vm.runInNewContext(`${factory}\nthis.makeButton = button;`, context);
  const secondary = context.makeButton('编辑', () => {
    invoked += 1;
  });
  const primary = context.makeButton('发布活动', () => {}, false);
  const danger = context.makeButton(
    '取消本期',
    () => {
      invoked += 1;
    },
    true,
    'danger',
  );
  assert.equal(secondary.dataset.actionTone, 'secondary');
  assert.equal(primary.dataset.actionTone, 'primary');
  assert.equal(danger.dataset.actionTone, 'danger');
  return (async () => {
    await secondary.onclick();
    assert.equal(invoked, 1);
    assert.equal(secondary.disabled, false);
    live = false;
    await danger.onclick();
    assert.equal(invoked, 1);
    allowed = false;
    context.allowed = allowed;
    await primary.onclick();
    assert.equal(primary.disabled, undefined);
  })();
});

test('dynamic DOM roles remain explicit and do not appropriate business data-action', () => {
  for (const file of [
    'features/surveys/surveys.js',
    'features/admin/system-settings-surveys.js',
    'features/course/course-upload.js',
    'features/admin/admin-rewards.js',
    'features/admin/admin-account-credentials.js',
  ]) {
    const source = read(`public/${file}`);
    assert.match(source, /bbs-action/);
    assert.match(source, /actionTone|data-action-tone/);
    assert.doesNotMatch(
      source,
      /dataset\.action\s*=|data-action=["'](?:primary|secondary|quiet|danger)/,
    );
  }
  assert.match(
    read('public/features/surveys/surveys.js'),
    /link\.dataset\.actionTone = status\(survey\) === '报名中' \? 'primary' : 'secondary'/,
  );
  assert.match(read('public/features/course/course-upload.js'), /revoke\.dataset\.actionTone = 'danger'/);
  assert.match(
    read('public/features/admin/admin-account-credentials.js'),
    /button\.dataset\.actionTone = action === 'approve' \? 'primary' : 'danger'/,
  );
});

test('legacy paint adapters keep their old fallbacks and cannot move ordinary role targets', () => {
  const actions = read('public/shell/actions.css');
  assert.match(actions, /--action-target-transform:\s*none;/);
  assert.match(
    actions,
    /\.bbs-action:active:not\(:disabled, \[aria-disabled='true'\]\)\s*\{\s*--action-fill:\s*var\(--action-hover-fill\);/,
  );
  assert.match(
    actions,
    /\.bbs-action\[aria-disabled='true'\]\s*\{\s*--action-hover-fill:\s*var\(--action-fill\);/,
  );
  for (const file of [
    'features/surveys/surveys.css',
    'features/course/course-upload.css',
    'shell/account-identity.css',
    'features/tools/tool-workshop.css',
  ]) {
    const css = read(`public/${file}`);
    assert.match(css, /var\(--action-foreground, /, file);
    assert.match(css, /var\(--action-fill, /, file);
    assert.doesNotMatch(
      css,
      /--action-(?:fill|foreground|target-transform)\s*:/,
      'legacy adapters must not opt their entire page into a role',
    );
  }
  assert.match(
    read('public/shell/page-transitions.css'),
    /\.settings-logout-button:active:where\(:not\(\.bbs-action\)\)/,
  );
  assert.match(
    read('public/features/admin/adminusers.css'),
    /\.admin-button:not\(:disabled\):active:where\(:not\(\.bbs-action\)\)/,
  );
  assert.match(
    read('public/features/tools/tool-workshop.css'),
    /transform:\s*var\(--action-target-transform, translateY\(1px\)\)/,
  );
  assert.match(
    read('public/features/tools/tool-workshop.css'),
    /transform:\s*scale\(0\.25\)/,
    'embedded tool viewport transforms remain unchanged',
  );
});

module.exports = { pages };
