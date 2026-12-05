// Compare authored pages with the resources their selected shell provides.
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('cheerio');
const {
  PROFILES,
  APP_FEATURE_SCRIPTS,
  SITE_STYLES,
  SITE_SCRIPTS,
  expandShellMarkers,
} = require('../../page-shell');

const publicDir = path.resolve(__dirname, '../../public');
let violations = 0;

function report(file, problem) {
  console.error(path.relative(publicDir, file) + ' — ' + problem);
  violations += 1;
}

function resourceUrls($) {
  return $('link[href], script[src]')
    .toArray()
    .map((tag) => $(tag).attr('href') || $(tag).attr('src'));
}

function sharedResources(profile) {
  const skeleton =
    '<html data-shell="' +
    profile +
    '"><head><!-- shell:head --><!-- shell:head-end --></head><body><!-- shell:scripts --></body></html>';
  return new Set([
    ...resourceUrls(load(expandShellMarkers(skeleton))),
    ...SITE_STYLES,
    ...SITE_SCRIPTS,
    ...Object.values(APP_FEATURE_SCRIPTS),
  ]);
}

function checkPage(file, source) {
  const $ = load(source);
  const profile = $('html').attr('data-shell');
  if (!Object.hasOwn(PROFILES, profile) && profile !== 'none') {
    if (
      path.basename(file) !== 'development.html' ||
      !$('script[src$="/development-entry.js"]').length
    )
      report(file, '页面需要声明 data-shell');
  }
  if ($('.nav-link').length) report(file, '导航链接由外壳生成');
  if (Object.hasOwn(PROFILES, profile)) {
    const owned = sharedResources(profile);
    for (const url of resourceUrls($)) {
      if (owned.has(url.split('?')[0]) || owned.has(url))
        report(file, '删除页面中重复的外壳资源 ' + url);
    }
  }
}

for (const entry of fs.readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:js|css|html)$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  const relative = path.relative(publicDir, file).split(path.sep).join('/');
  if (/^(?:assets|downloads|data)\//.test(relative)) continue;
  const source = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.html')) {
    if (!relative.startsWith('pages/')) report(file, 'HTML 页面应放在 pages/');
    checkPage(file, source);
  }
  if (/\?v=[\w.-]+/.test(source)) report(file, '请移除静态资源的手写版本号 ?v=');
  if (
    (file.endsWith('.js') || file.endsWith('.html')) &&
    relative !== 'shared/html.js' &&
    /['"]&amp;['"]/.test(source) &&
    /['"]&lt;['"]/.test(source)
  )
    report(file, '请复用 shared/html.js 的 escapeHtml');
}

if (violations) process.exitCode = 1;
else console.log('Frontend page and shared resource checks passed.');
