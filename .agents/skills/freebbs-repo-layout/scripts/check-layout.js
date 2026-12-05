// Run from the worktree being reviewed. Optional arguments are Git pathspecs relative to its root.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const names = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...process.argv.slice(2)],
  { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const usesSplitFrontend = Boolean(manifest.scripts?.['check:frontend-structure']);

function issue(file) {
  if (
    /^(?:本机调试|logs|pids)\//.test(file) ||
    /^(?:output\/(?:ui-snapshot|frontend-metrics|demo-tests)|database\/(?:uploads|backups|local-rag|moderation-private|banner-reactions-private))\//.test(
      file,
    )
  ) {
    return '本机工具或运行数据进入了 Git 清单；核对跟踪状态及忽略规则';
  }
  if (/(?:^|\/)\.env(?:\.local)?$/.test(file)) {
    return '本机环境配置进入了 Git 清单；核对跟踪状态，保留可分发的 .env.example';
  }
  if (/^(?:development\/)?database\/\d+[_-].+\.sql$/i.test(file)) {
    return '编号迁移应归入同一数据库的 migrations/ 目录';
  }
  if (!file.startsWith('public/')) return;
  if (/^public\/(?:assets|data|downloads)\//.test(file)) return;
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$|\.sql$/i.test(file)) {
    return '测试或数据库脚本位于主站静态目录；按使用方移到测试目录或数据库目录';
  }
  if (!usesSplitFrontend) return;
  if (/\.html$/i.test(file) && !file.startsWith('public/pages/')) {
    return '主站页面放在 public/pages/，并检查 server.js 中的路由';
  }
  if (
    /\.(?:[cm]?[jt]s|[jt]sx|css)$/i.test(file) &&
    !/^public\/(?:shell\/|shared\/|features\/[^/]+\/)/.test(file)
  ) {
    return '主站源码按使用方放在 public/shell/、public/shared/ 或 public/features/<功能>/';
  }
}

let checked = 0;
let findings = 0;
for (const file of new Set(names.split('\0'))) {
  if (!file || !fs.existsSync(path.join(root, file))) continue;
  checked += 1;
  const reason = issue(file);
  if (reason) {
    findings += 1;
    console.log(`${file} — ${reason}`);
  }
}
if (checked === 0) {
  console.error('范围内没有可检查的文件。拟新增路径请按 SKILL.md 的文件归属表判断。');
  process.exitCode = 2;
} else {
  console.log(`已检查 ${checked} 个文件路径，发现 ${findings} 项。`);
  if (findings) process.exitCode = 1;
}
