const { readAppSource } = require('./helpers/app-source');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { servedPage } = require('./helpers/served-page');

const root = path.join(__dirname, '..');
const html = servedPage(path.join(root, 'public/pages/discussion.html'));
const css = fs.readFileSync(path.join(root, 'public/features/discussion/discussion.css'), 'utf8');
const desktopShell = fs.readFileSync(path.join(root, 'public/shell/desktop-shell.css'), 'utf8');
const discussionSurfaces = fs.readFileSync(path.join(root, 'public/features/discussion/discussion-surfaces.css'), 'utf8');
const postReaderCss = fs.readFileSync(path.join(root, 'public/features/discussion/post-reader.css'), 'utf8');
const appSource = readAppSource();

test('mobile header backdrop is outside the scrolling content and discussion boards stay fixed below it', () => {
  const shell = fs.readFileSync(path.join(root, 'public/shell/mobile-shell.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public/shell/mobile-shell.css'), 'utf8');
  assert.match(shell, /document.body.append\(backdrop\)/);
  assert.match(
    styles,
    /\.mobile-header-backdrop\s*\{[^}]*position: fixed;[^}]*z-index: 149;[^}]*safe-area-inset-top/s,
  );
  assert.match(
    styles,
    /\.discussion-layout:not\(\.is-detail-view\)\s*\.discussion-stats-sidebar\s*\{[^}]*position: fixed !important;[^}]*top: calc\(112px/s,
  );
  assert.match(styles, /\.topbar > \.site-search-trigger\s*\{\s*z-index: 152 !important;/);
  assert.match(styles, /padding-top: calc\(172px \+ env\(safe-area-inset-top/);
});

test('mobile readers preserve functional chrome, not just an empty safe-area backdrop', () => {
  const shell = fs.readFileSync(path.join(root, 'public/shell/mobile-shell.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public/shell/mobile-shell.css'), 'utf8');
  const publish = servedPage(path.join(root, 'public/pages/publish.html'));
  assert.match(shell, /document.querySelector\('\.topbar \.user-panel'\)/);
  assert.match(shell, /!document.documentElement.classList.contains\('development-embedded'\)/);
  assert.match(shell, /classList.add\('has-mobile-header'\)/);
  assert.match(
    styles,
    /html body.has-mobile-header:not\(\.max-input-active\) \.topbar\s*\{\s*display: contents !important;/,
  );
  assert.doesNotMatch(
    postReaderCss,
    /body\.discussion-page\.post-reading \.(?:topbar|user-panel|main-content::before)/,
  );
  assert.match(postReaderCss, /padding: calc\(128px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(publish, /<header class="topbar publish-mobile-header">/);
  for (const id of ['user-panel', 'avatar-image', 'user-name', 'user-status']) {
    assert.ok(publish.includes(`id="${id}"`));
  }
  assert.match(styles, /\.course-material-immersive\s*\{\s*z-index: 0;\s*padding-top: calc\(180px/);
  assert.match(styles, /\.course-map-editor-immersive\)\s*\{\s*z-index: 0;\s*top: calc\(112px/);
  assert.match(styles, /\.aichat-dialog-toggle\s*\{\s*z-index: 152;/);
});

test('development mobile header stays opaque and sticky including its safe area', () => {
  const styles = fs.readFileSync(
    path.join(root, 'development/apps/web/src/styles/main-site-header.css'),
    'utf8',
  );
  assert.match(
    styles,
    /@media \(max-width: 900px\)\s*\{\s*\.main-site-header\s*\{\s*position: sticky;\s*top: 0;\s*z-index: 40;/,
  );
  assert.match(styles, /padding-top: calc\(10px \+ env\(safe-area-inset-top, 0px\)\);/);
});

test('discussion boards precede the feed and obsolete personal statistics are absent', () => {
  const boards = html.indexOf('id="discussion-board-list"');
  const feed = html.indexOf('class="discussion-feed"');
  assert.ok(boards > 0 && boards < feed);
  assert.doesNotMatch(html, /discussion-stats-posts|discussion-stats-likes/);
  assert.doesNotMatch(html, /发帖统计|获赞统计/);
});

test('desktop header covers both gutters and boards stick below it with an opaque surface', () => {
  assert.match(
    discussionSurfaces,
    /body\.discussion-page \.main-content > \.settings-shell\s*\{[^}]*animation: none !important;/s,
  );
  assert.match(
    desktopShell,
    /body:not\(\.auth-page-body\) > \.mobile-header-backdrop\s*\{[^}]*display: block;[^}]*position: fixed;[^}]*z-index: 109;[^}]*inset: 0 0 auto var\(--bbs-shell-width\);[^}]*height: 92px;[^}]*background: var\(--ui-page\);/s,
  );
  assert.match(
    discussionSurfaces,
    /\.discussion-layout:not\(\.is-detail-view\)\s*\.discussion-stats-sidebar\s*\{[^}]*position: sticky;[^}]*top: 92px;[^}]*z-index: 100;[^}]*background: var\(--ui-page\) !important;/s,
  );
  assert.match(
    discussionSurfaces,
    /\.discussion-stats-sidebar::before\s*\{[^}]*inset: 0 calc\(-1 \* var\(--bbs-content-gutter\)\);[^}]*background: var\(--ui-page\);/s,
  );
});

test('desktop discussion layout uses a single column with horizontal board navigation', () => {
  assert.match(css, /grid-template-areas:\s*'stats'\s*'feed'/);
  assert.match(css, /\.discussion-board-list\s*{[^}]*display:\s*flex/s);
  assert.match(css, /\.discussion-board-list\s*{[^}]*overflow-x:\s*auto/s);
});

test('desktop discussion content fills the space beside the navigation rail', () => {
  assert.match(
    discussionSurfaces,
    /body\.discussion-page \.main-content\s*>\s*\.settings-shell[^{]*{[^}]*width:\s*100%\s*!important;[^}]*max-width:\s*none\s*!important;/s,
  );
  assert.match(
    discussionSurfaces,
    /body\.discussion-page \.main-content::before\s*{[^}]*max-width:\s*none;/s,
  );
  assert.match(
    discussionSurfaces,
    /body\.discussion-page \.discussion-layout:not\(\.is-detail-view\)[^{]*{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)\s*!important;/s,
  );
});

test('desktop post reader uses a wide technical-content column while mobile remains fluid', () => {
  assert.match(
    postReaderCss,
    /body\.discussion-page\.post-reading \.discussion-detail\s*{[^}]*max-width:\s*1280px;[^}]*width:\s*100%;/s,
  );
  assert.match(
    postReaderCss,
    /@media \(max-width:\s*900px\)[\s\S]*?body\.discussion-page\.post-reading \.discussion-detail\s*{[^}]*padding:\s*0\s*!important;/s,
  );
});

test('mobile child comments name their parent and retain a bounded thread guide', () => {
  assert.match(
    appSource,
    /class="discussion-comment-parent" href="#comment-\$\{Number\(parentComment\.id\)\}"/,
  );
  assert.match(
    appSource,
    /data-parent-comment-id="\$\{Number\(comment\.parentCommentId \|\| 0\)\}"/,
  );
  assert.match(
    postReaderCss,
    /@media \(max-width:\s*900px\)[\s\S]*?#discussion-detail \.discussion-comment-reply\s*{[^}]*--thread-step:\s*20px/s,
  );
  assert.match(
    postReaderCss,
    /margin-left:\s*calc\(var\(--comment-depth, 1\) \* var\(--thread-step\)\)/,
  );
  assert.match(postReaderCss, /\.discussion-thread-guides\s*{[^}]*pointer-events:\s*none/s);
  assert.match(appSource, /Math\.min\(depth, 4\)/);
});

test('reply branches fold independently, retain flat bounded layout and have multiple safe controls', () => {
  assert.match(
    appSource,
    /const flattenReplies = [\s\S]*?\.\.\.flattenReplies\(reply\.id, depth \+ 1, visited\)/,
  );
  assert.match(appSource, /hidden: !expanded/);
  assert.match(appSource, /function updateDiscussionThreadVisibility/);
  assert.match(appSource, /collapsedReplyThreads: new Set/);
  assert.match(appSource, /class="discussion-thread-group"/);
  assert.doesNotMatch(appSource, /is-thread-footer|is-thread-header|discussion-thread-rail/);
  assert.match(appSource, /FreeBbsDiscussionThreads\?\.refresh\(list\)/);
  assert.match(postReaderCss, /\(hover: hover\) and \(pointer: fine\)/);
  assert.match(
    appSource,
    /data-action="toggle-comment-thread"[\s\S]*?aria-expanded="\$\{expanded\}"/,
  );
  assert.match(appSource, /`\$\{ids\.length\} 条回复`/);
  assert.match(
    postReaderCss,
    /\.discussion-comment-thread-toggle\s*{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s,
  );
});
