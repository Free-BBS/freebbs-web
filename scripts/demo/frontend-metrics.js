#!/usr/bin/env node
// Demo-branch metrics for the before/after comparison.
// Usage: node scripts/demo/frontend-metrics.js [--ref <git-ref>] [--snapshot <label>] [--name <output-name>] [--compare <baseline>]
//   --ref       read public/ from a git ref (e.g. main) instead of the working tree
//   --snapshot  add runtime numbers from output/ui-snapshot/<label>/summary.json
//   --compare   compare against saved baseline metrics and the same routes in its snapshot
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce(
      (pairs, value, i, all) =>
        value.startsWith('--') ? [...pairs, [value.slice(2), all[i + 1]]] : pairs,
      [],
    ),
);
const git = (...argv) =>
  execFileSync('git', argv, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function source(ref) {
  if (ref) {
    const files = git('ls-tree', '-r', '-l', '-z', ref, '--', 'public')
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [meta, file] = line.split('\t');
        return { file, size: Number(meta.trim().split(/\s+/)[3]) || 0 };
      });
    return { files, read: (file) => git('show', `${ref}:${file}`) };
  }
  const files = git('ls-files', '-coz', '--exclude-standard', '--', 'public')
    .split('\0')
    .filter((file) => fs.existsSync(path.join(ROOT, file)))
    .map((file) => ({ file, size: fs.statSync(path.join(ROOT, file)).size }));
  return { files, read: (file) => fs.readFileSync(path.join(ROOT, file), 'utf8') };
}

const src = source(args.ref);
const isVendor = (file) => /\/vendor\//.test(file);
const of = (ext) => src.files.filter(({ file }) => file.endsWith(ext) && !isVendor(file));
const html = of('.html').map(({ file }) => ({ file, text: src.read(file) }));
const css = of('.css').map(({ file }) => ({ file, text: src.read(file) }));
const js = of('.js').map(({ file }) => ({ file, text: src.read(file) }));
const count = (text, re) => (text.match(re) || []).length;
const lines = (text) => text.split('\n').length;

const topbars = html
  .map(({ text }) =>
    text.match(
      /<header class="topbar[\s\S]*?<\/header>\s*(<nav class="mobile-nav[\s\S]*?<\/nav>)?/,
    ),
  )
  .filter(Boolean)
  .map((m) => crypto.createHash('md5').update(m[0].replace(/\s+/g, ' ')).digest('hex'));
const breakpoints = new Set(
  css.flatMap(({ text }) =>
    [...text.matchAll(/@media[^{]*/g)].flatMap((m) =>
      [...m[0].matchAll(/(max|min)-width:\s*(\d+)px/g)].map((w) => `${w[1]}-${w[2]}`),
    ),
  ),
);
const largest = [...js].sort((a, b) => lines(b.text) - lines(a.text))[0];

const app = js.find(({ file }) => /^public\/(?:shell\/)?app\.js$/.test(file));
const metrics = {
  source: args.ref || 'working tree',
  'public 根目录文件数': src.files.filter(({ file }) => file.split('/').length === 2).length,
  'public 文件总数': src.files.length,
  'public 体积 (MB)': +(src.files.reduce((a, { size }) => a + size, 0) / 1048576).toFixed(1),
  'HTML 页面数': html.length,
  '手抄导航副本 / 变体': `${topbars.length} / ${new Set(topbars).size}`,
  'HTML 里手写的 CSS/JS 引用数': html.reduce(
    (a, { text }) =>
      a + count(text, /<link\b[^>]*rel="stylesheet"/g) + count(text, /<script\b[^>]*\bsrc=/g),
    0,
  ),
  '手写缓存版本号 ?v=': [...html, ...js].reduce(
    (a, { text }) => a + count(text, /\?v=[\w.-]+/g),
    0,
  ),
  'CSS 文件数 / 行数': `${css.length} / ${css.reduce((a, { text }) => a + lines(text), 0)}`,
  '!important 数': css.reduce((a, { text }) => a + count(text, /!important/g), 0),
  媒体查询断点种数: breakpoints.size,
  'JS 文件数 / 行数': `${js.length} / ${js.reduce((a, { text }) => a + lines(text), 0)}`,
  'app.js 行数': app ? lines(app.text) : 0,
  '最大 JS 文件': `${largest.file.replace(/^public\//, '')} (${lines(largest.text)} 行)`,
  'HTML 转义函数实现份数': js.filter(({ text }) => /['"]&amp;['"]/.test(text)).length,
  '自行计算 API 地址的文件数': js.filter(({ text }) =>
    /FREEBBS_API_BASE|location\.origin\}\/api/.test(text),
  ).length,
  直接写令牌键的位置数: js.reduce(
    (a, { text }) => a + count(text, /['"]free_bbs_auth_token['"]/g),
    0,
  ),
};

const outDir = path.join(ROOT, 'output', 'frontend-metrics');
const name = args.name || (args.ref ? args.ref.replace(/[^\w.-]+/g, '_') : 'worktree');
const readSnapshot = (label) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'output', 'ui-snapshot', label, 'summary.json'), 'utf8')).pages;

function runtimeMetrics(pages, keys) {
  const desktop = keys.filter((key) => key.endsWith('__desktop')).map((key) => pages[key]);
  const result = {};
  if (desktop.length) {
    const avg = (field) =>
      Math.round(desktop.reduce((sum, page) => sum + page.resources[field], 0) / desktop.length / 1024);
    result['各页平均 JS KB'] = avg('jsBytes');
    result['各页平均 CSS KB'] = avg('cssBytes');
  }
  const courseKey = 'course_course_signals__desktop';
  if (keys.includes(courseKey)) {
    const course = pages[courseKey].resources;
    result['course 页：请求数'] = course.total;
    result['course 页：CSS 文件 / KB'] = `${course.css} / ${Math.round(course.cssBytes / 1024)}`;
    result['course 页：JS 文件 / KB'] = `${course.js} / ${Math.round(course.jsBytes / 1024)}`;
  }
  result['有控制台错误的页面数'] = keys.filter((key) => pages[key].consoleErrors?.length).length;
  return result;
}

const baselineLabel = args.compare || (name === 'final' ? 'before' : null);
const baseline = baselineLabel
  ? JSON.parse(fs.readFileSync(path.join(outDir, `${baselineLabel}.json`), 'utf8'))
  : null;
let coverage = '';
if (args.snapshot) {
  const pages = readSnapshot(args.snapshot);
  const baselinePages = baseline && readSnapshot(baselineLabel);
  const keys = Object.keys(pages).filter((key) => !pages[key].failed && (!baselinePages || (baselinePages[key] && !baselinePages[key].failed)));
  Object.assign(metrics, runtimeMetrics(pages, keys));
  if (baselinePages) {
    // A partial final capture must use the very same pages in both columns.
    Object.assign(baseline, runtimeMetrics(baselinePages, keys));
  }
  coverage = `浏览器指标来自 ${keys.length} 个页面与视口组合。页面平均传输量取其中的桌面视口，单位为 KiB（解码后）。`;
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(metrics, null, 2));
if (baseline && baseline['app.js 行数'] === undefined) {
  // The original baseline stored the monolithic app's line count as its largest file.
  const match = /^app\.js \((\d+) 行\)$/.exec(baseline['最大 JS 文件']);
  if (match) baseline['app.js 行数'] = Number(match[1]);
}
const rows = Object.entries(metrics).filter(([key]) => key !== 'source');
const table = [
  baseline ? `| 指标 | ${baselineLabel} | ${name} |` : `| 指标 | ${name} |`,
  baseline ? '| --- | ---: | ---: |' : '| --- | ---: |',
  ...rows.map(([key, value]) => baseline
    ? `| ${key} | ${baseline[key] ?? '—'} | ${value} |`
    : `| ${key} | ${value} |`),
];
fs.writeFileSync(path.join(outDir, `${name}.md`), [`# 前端整理指标`, '', ...table, '', coverage, ''].join('\n'));
for (const [key, value] of Object.entries(metrics)) console.log(`${key.padEnd(24)} ${value}`);
