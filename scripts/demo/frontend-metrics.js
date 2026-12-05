#!/usr/bin/env node
// Demo-branch metrics for the before/after comparison.
// Usage: node scripts/demo/frontend-metrics.js [--ref <git-ref>] [--snapshot <label>] [--name <output-name>]
//   --ref       read public/ from a git ref (e.g. main) instead of the working tree
//   --snapshot  add runtime numbers from output/ui-snapshot/<label>/summary.json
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
    const files = git('ls-tree', '-r', '-l', ref, '--', 'public')
      .trim()
      .split('\n')
      .map((line) => {
        const [meta, file] = line.split('\t');
        return { file, size: Number(meta.trim().split(/\s+/)[3]) || 0 };
      });
    return { files, read: (file) => git('show', `${ref}:${file}`) };
  }
  const files = git('ls-files', '-co', '--exclude-standard', '--', 'public')
    .trim()
    .split('\n')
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

if (args.snapshot) {
  const summary = JSON.parse(
    fs.readFileSync(
      path.join(ROOT, 'output', 'ui-snapshot', args.snapshot, 'summary.json'),
      'utf8',
    ),
  );
  const pages = Object.entries(summary.pages).filter(
    ([key, p]) => key.endsWith('__desktop') && !p.failed,
  );
  const course = summary.pages.course_course_signals__desktop;
  const avg = (pick) => Math.round(pages.reduce((a, [, p]) => a + pick(p), 0) / pages.length);
  metrics['course 页：请求数'] = course.resources.total;
  metrics['course 页：CSS 文件 / KB'] =
    `${course.resources.css} / ${Math.round(course.resources.cssBytes / 1024)}`;
  metrics['course 页：JS 文件 / KB'] =
    `${course.resources.js} / ${Math.round(course.resources.jsBytes / 1024)}`;
  metrics['各页平均 JS KB'] = avg((p) => p.resources.jsBytes / 1024);
  metrics['各页平均 CSS KB'] = avg((p) => p.resources.cssBytes / 1024);
  metrics['有控制台错误的页面数'] = Object.values(summary.pages).filter(
    (p) => p.consoleErrors?.length,
  ).length;
}

const name = args.name || (args.ref ? args.ref.replace(/[^\w.-]+/g, '_') : 'worktree');
const outDir = path.join(ROOT, 'output', 'frontend-metrics');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(metrics, null, 2));
for (const [key, value] of Object.entries(metrics)) console.log(`${key.padEnd(24)} ${value}`);
