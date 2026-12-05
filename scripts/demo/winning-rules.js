#!/usr/bin/env node
// Which CSS rule decides a property: ask Chrome (DevTools protocol) for the matched rules of an
// element and report, per property, the last declaration that applies (honouring !important).
// Usage: node scripts/demo/winning-rules.js <url> <css selector> <property,property,...> [--mobile]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [url, selector, propertyList] = process.argv.slice(2);
const mobile = process.argv.includes('--mobile');
if (!url || !selector || !propertyList) {
  console.error('usage: winning-rules.js <url> <selector> <prop,prop> [--mobile]');
  process.exit(2);
}
const properties = propertyList.split(',');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'winning-rules-'));
  const port = 9400 + Math.floor(Math.random() * 400);
  const chrome = spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ]);
  let targets;
  for (let i = 0; i < 50 && !targets; i += 1) {
    await sleep(200);
    targets = await fetch(`http://127.0.0.1:${port}/json`)
      .then((r) => r.json())
      .catch(() => null);
  }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => {
    ws.addEventListener('open', resolve);
  });
  let id = 0;
  const pending = new Map();
  const sheetUrls = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'CSS.styleSheetAdded') {
      const { styleSheetId, sourceURL } = message.params.header;
      sheetUrls.set(styleSheetId, sourceURL ? new URL(sourceURL).pathname : 'inline');
    }
    if (message.id && pending.has(message.id)) pending.get(message.id)(message);
  });
  const send = (method, params = {}) => {
    id += 1;
    const current = id;
    ws.send(JSON.stringify({ id: current, method, params }));
    return new Promise((resolve) => {
      pending.set(current, (m) => resolve(m.result || m));
    });
  };
  await send('DOM.enable');
  await send('CSS.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: mobile ? 390 : 1440,
    height: mobile ? 844 : 900,
    deviceScaleFactor: 1,
    mobile,
  });
  await send('Page.navigate', { url });
  await sleep(6000);
  const { root } = await send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`no element for ${selector}`);
  const { matchedCSSRules } = await send('CSS.getMatchedStylesForNode', { nodeId });
  for (const property of properties) {
    let winner = null;
    for (const match of matchedCSSRules) {
      const { rule } = match;
      for (const declaration of rule.style.cssProperties) {
        if (declaration.name !== property || declaration.disabled || declaration.parsedOk === false)
          continue;
        const important = Boolean(declaration.important);
        // Rules come in cascade order (lowest first); important declarations beat normal ones.
        if (!winner || important || !winner.important)
          winner = { important, value: declaration.value, rule };
      }
    }
    if (!winner) {
      console.log(`${property}: (inherited or default)`);
      continue;
    }
    const sheet = sheetUrls.get(winner.rule.styleSheetId) || winner.rule.origin;
    const line = winner.rule.selectorList.range
      ? winner.rule.selectorList.range.startLine + 1
      : '?';
    console.log(
      `${property}: ${winner.value}${winner.important ? ' !important' : ''}  ←  ${sheet}:${line}  ${winner.rule.selectorList.text.slice(0, 120)}`,
    );
  }
  ws.close();
  chrome.kill();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
