#!/usr/bin/env node
// Demo-branch test runner: run every non-MySQL test file on its own, record pass/fail per file,
// and compare against an earlier label so a refactor step can prove it broke nothing new.
// Usage: node scripts/demo/run-tests.js <label> [--baseline <label>] [--jobs 6] [--filter substring]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'output', 'demo-tests');
const argv = process.argv.slice(2);
const label = argv[0];
const option = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i > 0 ? argv[i + 1] : fallback;
};
if (!label) {
  console.error('usage: run-tests.js <label> [--baseline <label>] [--jobs 6] [--filter text]');
  process.exit(2);
}
const jobs = Number(option('jobs', 6));
const filter = option('filter', '');
const baselineLabel = option('baseline', '');

const files = ['scripts', 'backend', '.']
  .flatMap((dir) =>
    fs
      .readdirSync(path.join(ROOT, dir))
      .filter((f) => f.endsWith('.test.js'))
      .map((f) => path.posix.join(dir === '.' ? '' : dir, f)),
  )
  .filter((f) => !/\.mysql\.test\.js$|\.integration\.test\.js$/.test(f))
  .filter((f) => !filter || f.includes(filter))
  .sort();

function run(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['--test', '--test-reporter=dot', file], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    let output = '';
    child.stdout.on('data', (d) => {
      output += d;
    });
    child.stderr.on('data', (d) => {
      output += d;
    });
    const timer = setTimeout(() => child.kill(), 180000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        file,
        ok: code === 0,
        ms: Date.now() - started,
        tail: code === 0 ? '' : output.slice(-1500),
      });
    });
  });
}

(async () => {
  const results = {};
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (next < files.length) {
        const file = files[next];
        next += 1;
        const result = await run(file);
        results[file] = result;
        done += 1;
        if (!result.ok) process.stdout.write(`FAIL ${file}\n`);
        if (done % 50 === 0) process.stdout.write(`${done}/${files.length}\n`);
      }
    }),
  );
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${label}.json`), JSON.stringify(results, null, 1));
  const failed = Object.values(results)
    .filter((r) => !r.ok)
    .map((r) => r.file);
  console.log(`\n${label}: ${files.length - failed.length} passed, ${failed.length} failed`);
  if (baselineLabel) {
    const baseline = JSON.parse(fs.readFileSync(path.join(OUT, `${baselineLabel}.json`), 'utf8'));
    const regressions = failed.filter((f) => baseline[f]?.ok);
    const fixed = Object.keys(baseline).filter((f) => !baseline[f].ok && results[f]?.ok);
    const missing = Object.keys(baseline).filter((f) => baseline[f].ok && !results[f]);
    console.log(
      `vs ${baselineLabel}: ${regressions.length} newly failing, ${fixed.length} newly passing, ${missing.length} passing tests no longer present`,
    );
    for (const f of regressions)
      console.log(`  NEW FAIL ${f}\n${results[f].tail.split('\n').slice(-25).join('\n')}`);
    for (const f of missing) console.log(`  GONE ${f}`);
    if (regressions.length) process.exitCode = 1;
  }
})();
