#!/usr/bin/env node
// Demo-branch regression net: capture every page in headless Chrome and compare two captures.
// Usage:
//   node scripts/demo/ui-snapshot.js capture <label> [--origin http://127.0.0.1:3000] [--only slug,slug]
//   node scripts/demo/ui-snapshot.js compare <labelA> <labelB>
// Zero dependencies beyond Node 24 (fetch/WebSocket) and the repo's installed `sharp`.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'output', 'ui-snapshot');
const CHROME =
  process.env.CHROME_PATH ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
  ].find((candidate) => fs.existsSync(candidate));

// Fixed list so every capture visits exactly the same URLs, whatever the server's route table looks like.
const PAGES = [
  '/',
  '/about',
  '/staff',
  '/laboratory',
  '/code-lab',
  '/pbl',
  '/creative-workshop',
  '/search',
  '/surveys',
  '/system-settings/surveys',
  '/adminusers',
  '/aichat',
  '/course?course=signals',
  '/course-map-editor',
  '/circuit',
  '/circuit-embed',
  '/circuit-challenge',
  '/discussion',
  '/moderation',
  '/privacy',
  '/publish',
  '/electromagnetic',
  '/inventory',
  '/guide',
  '/tool-workshop',
  '/knowledge?course=signals&point=SS-02-01',
  '/markdown-editor',
  '/login',
  '/profile',
  '/ranch',
  '/ranch-dye',
  '/ranch-gallery',
  '/register',
  '/remake',
  '/settings',
  '/system-settings',
  '/system-settings/announcements',
  '/system-settings/rewards',
  '/system-settings/course-materials',
  '/system-settings/model',
  '/system-settings/data-retention',
  '/workbench',
  '/training',
  '/world',
  '/learning-policy-lab.html?course=signals&point=SS-02-01',
  '/this-page-does-not-exist',
];
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900, mobile: false },
  { name: 'mobile', width: 390, height: 844, mobile: true },
];
const FIXED_TIME = Date.UTC(2026, 11, 5, 4, 0, 0);
const MAX_SHOT_HEIGHT = 8000;

const slugOf = (url) =>
  url === '/'
    ? 'home'
    : url
        .replace(/^\//, '')
        .replace(/[?&=/.]+/g, '_')
        .replace(/_+$/, '');

// Runs in the page before any of its scripts: deterministic time/randomness.
const PRELUDE = `(() => {
  const start = performance.now();
  const RealDate = Date;
  const now = () => ${FIXED_TIME} + Math.floor(performance.now() - start);
  class FixedDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(now()); else super(...args); }
    static now() { return now(); }
  }
  globalThis.Date = FixedDate;
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const freeze = () => {
    const style = document.createElement('style');
    style.dataset.uiSnapshot = '';
    style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';
    (document.head || document.documentElement).appendChild(style);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', freeze, { once: true });
  else freeze();
})();`;

const PROPS = [
  'display',
  'position',
  'top',
  'left',
  'right',
  'bottom',
  'z-index',
  'float',
  'visibility',
  'opacity',
  'color',
  'background-color',
  'background-image',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'text-decoration-line',
  'white-space',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-top-color',
  'border-bottom-color',
  'border-top-left-radius',
  'border-bottom-right-radius',
  'box-shadow',
  'outline-style',
  'flex-direction',
  'flex-wrap',
  'justify-content',
  'align-items',
  'row-gap',
  'column-gap',
  'grid-template-columns',
  'overflow-x',
  'overflow-y',
  'transform',
  'filter',
  'backdrop-filter',
  'cursor',
  'object-fit',
];

// Runs in the page after load: element styles, matched selectors, resources.
const COLLECT = `(async () => {
  try { await document.fonts.ready; } catch {}
  const PROPS = ${JSON.stringify(PROPS)};
  const skip = new Set(['SCRIPT','STYLE','LINK','META','TEMPLATE','NOSCRIPT','TITLE','HEAD','BASE']);
  const keyOf = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== document.documentElement; node = node.parentElement) {
      let i = 1; for (let s = node.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === node.tagName) i++;
      parts.push(node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + ':' + i);
    }
    return parts.reverse().join('>');
  };
  const elements = [];
  const all = document.body ? document.body.querySelectorAll('*') : [];
  const list = [document.body, ...all].filter(Boolean);
  for (const el of list.slice(0, 8000)) {
    if (skip.has(el.tagName) || el.closest('[data-ui-snapshot]')) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const values = PROPS.map((p) => cs.getPropertyValue(p));
    elements.push([keyOf(el), Math.round(r.x), Math.round(r.y + scrollY), Math.round(r.width), Math.round(r.height), ...values]);
  }
  const strip = (sel) => sel
    .replace(/::?(before|after|placeholder|selection|marker|backdrop|first-line|first-letter|file-selector-button|-webkit-[a-z-]+|-moz-[a-z-]+)(\\([^)]*\\))?/g, '')
    .replace(/:(hover|focus|focus-visible|focus-within|active|visited|target|placeholder-shown|autofill|user-invalid|invalid|valid|indeterminate)\\b/g, '');
  const matched = {}; const ruleTotals = {};
  const walk = (rules, file) => {
    for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules, file); continue; }
      if (!rule.selectorText) continue;
      ruleTotals[file] = (ruleTotals[file] || 0) + 1;
      let hit = true;
      try { hit = !!document.querySelector(strip(rule.selectorText) || '*'); } catch { hit = true; }
      if (hit) (matched[file] ||= []).push(rule.selectorText);
    }
  };
  for (const sheet of document.styleSheets) {
    let rules; try { rules = sheet.cssRules; } catch { continue; }
    const file = sheet.href ? new URL(sheet.href).pathname : 'inline';
    walk(rules, file);
  }
  const res = performance.getEntriesByType('resource');
  const nav = performance.getEntriesByType('navigation')[0];
  const sum = (filter) => res.filter(filter).reduce((a, e) => a + (e.decodedBodySize || 0), 0);
  const isCss = (e) => /\\.css(\\?|$)/.test(e.name);
  const isJs = (e) => /\\.m?js(\\?|$)/.test(e.name);
  return {
    url: location.pathname + location.search,
    title: document.title,
    height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
    elements,
    matched,
    ruleTotals,
    resources: {
      total: res.length + 1,
      css: res.filter(isCss).length, cssBytes: sum(isCss),
      js: res.filter(isJs).length, jsBytes: sum(isJs),
      htmlBytes: nav ? nav.decodedBodySize : 0,
      files: res.map((e) => new URL(e.name).pathname).filter((p) => /\\.(css|m?js)$/.test(p)),
    },
  };
})()`;

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error)
          reject(new Error(`${message.error.message} ${message.error.data || ''}`));
        else resolve(message.result);
      } else if (message.method) for (const listener of this.listeners) listener(message);
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
  }

  send(method, params = {}) {
    this.id += 1;
    const { id } = this;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  if (!CHROME) throw new Error('No Chrome/Edge found; set CHROME_PATH.');
  const port = 9300 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-snapshot-'));
  const child = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--hide-scrollbars',
      '--mute-audio',
      '--force-color-profile=srgb',
      '--font-render-hinting=none',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.open();
  return {
    cdp,
    close: () => {
      cdp.close();
      child.kill();
      setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 1500);
    },
  };
}

async function capturePage(cdp, origin, url, viewport) {
  const consoleErrors = [];
  const inflight = new Map();
  let lastNetwork = Date.now();
  const off = cdp.on((message) => {
    const { method, params } = message;
    if (method === 'Runtime.exceptionThrown')
      consoleErrors.push(
        `exception: ${params.exceptionDetails.exception?.description?.split('\n')[0] || params.exceptionDetails.text}`,
      );
    else if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
      consoleErrors.push(
        `console.error: ${params.args
          .map((a) => a.value ?? a.description ?? '')
          .join(' ')
          .slice(0, 300)}`,
      );
    else if (method === 'Log.entryAdded' && params.entry.level === 'error')
      consoleErrors.push(
        `log: ${params.entry.text.slice(0, 200)} ${params.entry.url || ''}`.trim(),
      );
    else if (method === 'Network.requestWillBeSent') {
      inflight.set(params.requestId, params.request.url);
      lastNetwork = Date.now();
    } else if (method === 'Network.responseReceived') {
      if (/event-stream/.test(params.response.mimeType)) inflight.delete(params.requestId);
      if (params.response.status >= 400 && !params.response.url.includes('/api/'))
        consoleErrors.push(
          `http ${params.response.status}: ${new URL(params.response.url).pathname}`,
        );
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      inflight.delete(params.requestId);
      lastNetwork = Date.now();
    }
  });
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: viewport.mobile,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', {
    enabled: viewport.mobile,
    maxTouchPoints: 5,
  });
  await cdp.send('Page.navigate', { url: `${origin}${url}` });
  const started = Date.now();
  // Load, then wait for the network to settle (long-lived streams are ignored).
  await sleep(600);
  while (Date.now() - started < 15000) {
    const ready = await cdp
      .send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })
      .catch(() => ({ result: { value: 'loading' } }));
    if (ready.result.value === 'complete' && inflight.size === 0 && Date.now() - lastNetwork > 800)
      break;
    await sleep(200);
  }
  await sleep(400);
  const evaluated = await cdp.send('Runtime.evaluate', {
    expression: COLLECT,
    awaitPromise: true,
    returnByValue: true,
  });
  if (evaluated.exceptionDetails)
    throw new Error(`collect failed on ${url}: ${evaluated.exceptionDetails.text}`);
  const data = evaluated.result.value;
  const height = Math.min(Math.max(data.height, viewport.height), MAX_SHOT_HEIGHT);
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: viewport.width, height, scale: 1 },
  });
  off();
  return {
    data,
    consoleErrors: [...new Set(consoleErrors)],
    png: Buffer.from(shot.data, 'base64'),
    ms: Date.now() - started,
  };
}

async function capture(label, options) {
  const origin = options.origin || 'http://127.0.0.1:3000';
  const dir = path.join(OUT, label);
  fs.mkdirSync(dir, { recursive: true });
  const only = options.only ? new Set(options.only.split(',')) : null;
  const { cdp, close } = await launchChrome();
  const summary = { label, origin, capturedAt: new Date().toISOString(), pages: {} };
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
    for (const url of PAGES) {
      const slug = slugOf(url);
      if (only && !only.has(slug)) continue;
      for (const viewport of VIEWPORTS) {
        const key = `${slug}__${viewport.name}`;
        try {
          const result = await capturePage(cdp, origin, url, viewport);
          fs.writeFileSync(path.join(dir, `${key}.png`), result.png);
          fs.writeFileSync(
            path.join(dir, `${key}.json.gz`),
            zlib.gzipSync(JSON.stringify({ props: PROPS, elements: result.data.elements })),
          );
          summary.pages[key] = {
            url,
            title: result.data.title,
            height: result.data.height,
            elementCount: result.data.elements.length,
            resources: result.data.resources,
            consoleErrors: result.consoleErrors,
            matched: result.data.matched,
            ruleTotals: result.data.ruleTotals,
            ms: result.ms,
          };
          process.stdout.write(
            `${key} ${result.ms}ms ${result.consoleErrors.length ? `errors:${result.consoleErrors.length}` : ''}\n`,
          );
        } catch (error) {
          summary.pages[key] = { url, failed: error.message };
          process.stdout.write(`${key} FAILED ${error.message}\n`);
        }
      }
    }
  } finally {
    close();
  }
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log(`saved ${Object.keys(summary.pages).length} captures to ${path.relative(ROOT, dir)}`);
}

async function pixelDiff(fileA, fileB, diffOut) {
  const sharp = require('sharp');
  const [a, b] = await Promise.all(
    [fileA, fileB].map((file) =>
      sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ),
  );
  const width = Math.min(a.info.width, b.info.width);
  const height = Math.min(a.info.height, b.info.height);
  const out = Buffer.alloc(width * height * 4);
  let changed = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ia = (y * a.info.width + x) * 4;
      const ib = (y * b.info.width + x) * 4;
      const o = (y * width + x) * 4;
      const delta = Math.max(
        Math.abs(a.data[ia] - b.data[ib]),
        Math.abs(a.data[ia + 1] - b.data[ib + 1]),
        Math.abs(a.data[ia + 2] - b.data[ib + 2]),
      );
      if (delta > 24) {
        changed += 1;
        out[o] = 255;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 255;
      } else {
        const gray = Math.round(((b.data[ib] + b.data[ib + 1] + b.data[ib + 2]) / 3) * 0.35 + 165);
        out[o] = gray;
        out[o + 1] = gray;
        out[o + 2] = gray;
        out[o + 3] = 255;
      }
    }
  }
  if (changed && diffOut)
    await sharp(out, { raw: { width, height, channels: 4 } })
      .png()
      .toFile(diffOut);
  return {
    ratio: changed / (width * height),
    sizeA: `${a.info.width}x${a.info.height}`,
    sizeB: `${b.info.width}x${b.info.height}`,
  };
}

// Captures of two local servers differ only in the port inside url(...) values.
const sameOrigin = (value) =>
  String(value).replace(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/g, '<origin>');

function styleDiff(fileA, fileB) {
  const load = (file) => JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  const a = load(fileA);
  const b = load(fileB);
  const names = ['x', 'y', 'w', 'h', ...a.props];
  const mapA = new Map(a.elements.map((row) => [row[0], row]));
  const mapB = new Map(b.elements.map((row) => [row[0], row]));
  const changes = [];
  let missing = 0;
  let added = 0;
  for (const [key, rowA] of mapA) {
    const rowB = mapB.get(key);
    if (!rowB) {
      missing += 1;
      continue;
    }
    const diffs = [];
    for (let i = 1; i < rowA.length; i += 1)
      if (sameOrigin(rowA[i]) !== sameOrigin(rowB[i]))
        diffs.push(`${names[i - 1]}: ${rowA[i]} → ${rowB[i]}`);
    if (diffs.length) changes.push({ key, diffs });
  }
  for (const key of mapB.keys()) if (!mapA.has(key)) added += 1;
  return {
    changed: changes.length,
    missing,
    added,
    total: mapA.size,
    samples: changes.slice(0, 25),
  };
}

async function compare(labelA, labelB) {
  const dirA = path.join(OUT, labelA);
  const dirB = path.join(OUT, labelB);
  const out = path.join(OUT, `compare__${labelA}__${labelB}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const sumA = JSON.parse(fs.readFileSync(path.join(dirA, 'summary.json'), 'utf8'));
  const sumB = JSON.parse(fs.readFileSync(path.join(dirB, 'summary.json'), 'utf8'));
  const report = {};
  const lines = [
    `# ${labelA} → ${labelB}`,
    '',
    '| page | pixels changed | elements changed | +/− elements | new errors | css files | js files | js KB |',
    '|---|---|---|---|---|---|---|---|',
  ];
  // A capture taken with --only holds just the affected pages; compare what both sides have.
  const keys = Object.keys(sumA.pages).filter((key) => sumB.pages[key]);
  const notCaptured = Object.keys(sumA.pages).length - keys.length;
  for (const key of keys) {
    const pa = sumA.pages[key];
    const pb = sumB.pages[key];
    if (pa.failed || pb.failed) {
      report[key] = { skipped: pa.failed || pb.failed };
      lines.push(`| ${key} | skipped: ${report[key].skipped} | | | | | | |`);
      continue;
    }
    const pix = await pixelDiff(
      path.join(dirA, `${key}.png`),
      path.join(dirB, `${key}.png`),
      path.join(out, `${key}.diff.png`),
    );
    const sty = styleDiff(path.join(dirA, `${key}.json.gz`), path.join(dirB, `${key}.json.gz`));
    // The two captures may come from different ports; an error is new only if its text differs
    // once each side's origin is taken out.
    const withoutOrigin = (summary) => (e) => e.split(summary.origin).join('<origin>');
    const errorsA = new Set(pa.consoleErrors.map(withoutOrigin(sumA)));
    const newErrors = pb.consoleErrors.filter((e) => !errorsA.has(withoutOrigin(sumB)(e)));
    report[key] = {
      pixels: pix,
      styles: sty,
      newErrors,
      resources: { a: pa.resources, b: pb.resources },
    };
    const pct = `${(pix.ratio * 100).toFixed(2)}%${pix.sizeA !== pix.sizeB ? ` (${pix.sizeA}→${pix.sizeB})` : ''}`;
    lines.push(
      `| ${key} | ${pct} | ${sty.changed}/${sty.total} | +${sty.added}/−${sty.missing} | ${newErrors.length} | ${pa.resources.css}→${pb.resources.css} | ${pa.resources.js}→${pb.resources.js} | ${Math.round(pa.resources.jsBytes / 1024)}→${Math.round(pb.resources.jsBytes / 1024)} |`,
    );
  }
  if (notCaptured)
    lines.push('', `${notCaptured} shots of ${labelA} not in ${labelB} (not compared)`);
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(out, 'report.md'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  console.log(`\nreport: ${path.relative(ROOT, path.join(out, 'report.md'))}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const options = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i].startsWith('--')) {
      options[rest[i].slice(2)] = rest[i + 1];
      i += 1;
    } else positional.push(rest[i]);
  }
  if (command === 'capture' && positional[0]) await capture(positional[0], options);
  else if (command === 'compare' && positional[1]) await compare(positional[0], positional[1]);
  else {
    console.error(
      'usage: ui-snapshot.js capture <label> [--origin url] [--only slug,...] | compare <a> <b>',
    );
    process.exitCode = 2;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
