#!/usr/bin/env node
// Prove the shell migration changes no page except where intended: for every page, compare what
// the server sent before (main's page-shell.js + server.js injection, original HTML) with what it
// sends now (new page-shell.js, migrated HTML). Failures:
//   1. the page's own stylesheets and scripts: different sequence, placement, defer/async
//   2. a shared stylesheet or script lost
//   3. the page's own head tags (title, meta, inline styles/scripts) changed
//   4. body without the topbar and mobile nav: different markup (whitespace-insensitive)
// Reported, not failures (the shell now does these one way everywhere): shared CSS order, shared
// scripts' position relative to page scripts, icons/charset/viewport tags, the web-font link.
// Usage: node scripts/demo/check-shell-equivalence.js [--ref main] [--pages <dir of migrated html>]
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const argv = process.argv.slice(2);
const option = (name, fallback) =>
  argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback;
const ref = option('ref', 'main');
const pagesDir = path.resolve(option('pages', path.join(ROOT, 'public')));
const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const oldShellFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shell-')), 'page-shell.js');
fs.writeFileSync(oldShellFile, git('show', `${ref}:page-shell.js`));
// main's page-shell.js is loaded from a temporary copy, so its path is only known at run time.
// eslint-disable-next-line import/no-dynamic-require
const oldShell = require(oldShellFile);
const newShell = require('../../page-shell');

const OLD_SITE_STYLES =
  '<link rel="stylesheet" href="/site-search.css"><link rel="stylesheet" href="/mobile-shell.css"><link rel="stylesheet" href="/desktop-elegant.css"><link rel="stylesheet" href="/page-transitions.css"><link rel="stylesheet" href="/desktop-shell.css"><link rel="stylesheet" href="/personal-polish.css"></head>';
const OLD_SITE_SCRIPTS =
  '<script src="/site-search.js" defer></script><script src="/mobile-shell.js" defer></script><script src="/page-transitions.js" defer></script><script src="/desktop-shell.js" defer></script></body>';

function servedBefore(file, html) {
  if (file === '404.html') return html; // sendNotFoundPage sent the file as is
  if (file === 'circuit-embed.html') return html;
  return oldShell
    .preparePageShell(html)
    .replace('</head>', OLD_SITE_STYLES)
    .replace('</body>', OLD_SITE_SCRIPTS);
}
function servedNow(file, html) {
  return file === '404.html' ? newShell.expandShellMarkers(html) : newShell.preparePageShell(html);
}

const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`)) || [])[1];
const flag = (tag, name) => new RegExp(`\\s${name}(?=[\\s>/=])`).test(tag);
const noVersion = (url) => url && url.replace(/\?v=[^"&]*$/, '');

function resources(html) {
  const headEnd = html.indexOf('</head>');
  const list = [];
  for (const m of html.matchAll(/<link\b[^>]*>|<script\b[^>]*>/g)) {
    const tag = m[0];
    const where = m.index < headEnd ? 'head' : 'body';
    if (tag.startsWith('<link')) {
      if (attr(tag, 'rel') !== 'stylesheet') continue;
      list.push(
        `${where} css ${noVersion(attr(tag, 'href'))}${attr(tag, 'media') ? ` media=${attr(tag, 'media')}` : ''}`,
      );
    } else if (attr(tag, 'src')) {
      const mods = ['defer', 'async']
        .filter((f) => flag(tag, f))
        .concat(attr(tag, 'type') ? [`type=${attr(tag, 'type')}`] : []);
      list.push(
        `${where} js ${noVersion(attr(tag, 'src'))}${mods.length ? ` ${mods.join(' ')}` : ''}`,
      );
    } else list.push(`${where} inline-script`);
  }
  return list;
}

const squash = (text) =>
  text
    .replace(/\?v=[^"']*(["'])/g, '$1')
    .replace(/\s*\/>/g, '>')
    .replace(/>\s+/g, '>')
    .replace(/\s+</g, '<')
    .replace(/\s+/g, ' ')
    .trim();

function otherHeadTags(html) {
  const head = html.slice(0, html.indexOf('</head>'));
  return [
    ...head.matchAll(
      /<title>[\s\S]*?<\/title>|<meta\b[^>]*>|<link\b[^>]*>|<style\b[^>]*>[\s\S]*?<\/style>|<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/g,
    ),
  ]
    .map((m) => squash(m[0]))
    .filter((tag) => !/^<link\b[^>]*rel="stylesheet"/.test(tag))
    .sort();
}

function bodyWithoutHeader(html) {
  const body = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'));
  return squash(
    body
      .replace(
        /(?:\s*<template data-shell-slot="[\w-]+">[\s\S]*?<\/template>)*\s*<header class="topbar[\s\S]*?<\/header>/,
        '',
      )
      .replace(/<nav class="mobile-nav"[\s\S]*?<\/nav>/, '')
      .replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>/g, ''),
  );
}

function headerSummary(html) {
  const header = (html.match(/<header class="topbar[\s\S]*?<\/header>/) || [''])[0];
  return {
    class: (header.match(/<header class="([^"]*)"/) || [])[1],
    brand: /class="brand"/.test(header),
    ids: [...header.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]).join(' '),
    mobileNav: /<nav class="mobile-nav"/.test(html),
  };
}

function firstDifference(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return `\n      before: …${a.slice(Math.max(0, i - 80), i + 120)}…\n      now:    …${b.slice(Math.max(0, i - 80), i + 120)}…`;
}

const pages = git('ls-tree', '--name-only', ref, 'public/')
  .split('\n')
  .filter((f) => /^public\/[^/]+\.html$/.test(f))
  .map((f) => f.slice('public/'.length))
  .filter((f) => f !== 'development.html');
// Everything the shell owns; a page's own resources are the rest, and their sequence must not change.
const SHELL_OWNED = new Set([
  ...Object.values(newShell.PROFILES).flatMap((p) => [...p.styles, ...p.scripts, ...p.app]),
  '/ui-system.css',
  '/typography-preferences.js',
  '/identity-badges.css',
  '/identity-badges.js',
  '/site-footer.css',
  '/privacy-policy.css',
  '/privacy-consent.js',
  '/site-search.css',
  '/mobile-shell.css',
  '/desktop-elegant.css',
  '/page-transitions.css',
  '/desktop-shell.css',
  '/personal-polish.css',
  '/site-search.js',
  '/mobile-shell.js',
  '/page-transitions.js',
  '/desktop-shell.js',
]);
const urlOf = (entry) => entry.split(' ')[2];
const isShellOwned = (entry) =>
  SHELL_OWNED.has(urlOf(entry)) || urlOf(entry).startsWith('https://fonts.googleapis.com/');
// Head tags the shell now writes the same way on every page.
const UNIFIED_HEAD_TAG =
  /^<meta charset=|^<meta name="viewport"|^<link rel="(?:icon|apple-touch-icon|preconnect)"/i;

let failures = 0;
const notes = { cssOrder: [], scriptOrder: [], fonts: [], headTags: [], added: [] };
const headerChanges = [];
for (const file of pages) {
  const before = servedBefore(file, git('show', `${ref}:public/${file}`));
  const now = servedNow(file, fs.readFileSync(path.join(pagesDir, file), 'utf8'));
  const problems = [];
  const [ra, rb] = [resources(before), resources(now)];
  // 1. The page's own resources: same sequence, same placement.
  const [oa, ob] = [ra.filter((r) => !isShellOwned(r)), rb.filter((r) => !isShellOwned(r))];
  if (oa.join('\n') !== ob.join('\n'))
    problems.push(
      `page resources differ\n      before: ${oa.join(', ')}\n      now:    ${ob.join(', ')}`,
    );
  // 2. Shell resources: nothing lost; additions and moves are reported.
  const key = (r) =>
    r
      .replace(/^(head|body) /, '')
      .replace(/^css https:\/\/fonts\.googleapis\.com\S*/, 'css <fonts>');
  const [ka, kb] = [ra.map(key), rb.map(key)];
  const lostShell = ka.filter((r) => !kb.includes(r));
  const addedShell = kb.filter((r) => !ka.includes(r));
  if (lostShell.length) problems.push(`shell resources lost: ${lostShell.join(', ')}`);
  for (const r of addedShell)
    (r === 'css <fonts>' ? notes.fonts : notes.added).push(`${file}: ${r}`);
  const fontsBefore = ra.find((r) => r.includes('fonts.googleapis'));
  const fontsNow = rb.find((r) => r.includes('fonts.googleapis'));
  if (fontsBefore && fontsNow && fontsBefore !== fontsNow)
    notes.fonts.push(`${file}: font weights ${fontsBefore.split(' ')[2]} → shared URL`);
  const order = (list, kind) =>
    list
      .filter((r) => r.split(' ')[1] === kind)
      .map(key)
      .filter((r) => kb.includes(r) && ka.includes(r));
  if (order(ra, 'css').join() !== order(rb, 'css').join()) notes.cssOrder.push(file);
  if (order(ra, 'js').join() !== order(rb, 'js').join()) notes.scriptOrder.push(file);
  // 3. Other head tags: only the unified ones may change.
  const [ha, hb] = [otherHeadTags(before), otherHeadTags(now)];
  const lost = ha.filter((t) => !hb.includes(t));
  const added = hb.filter((t) => !ha.includes(t));
  const lostOwn = lost.filter((t) => !UNIFIED_HEAD_TAG.test(t));
  const addedOther = added.filter((t) => !UNIFIED_HEAD_TAG.test(t));
  if (lostOwn.length || addedOther.length)
    problems.push(`head tags: lost ${JSON.stringify(lostOwn)} added ${JSON.stringify(addedOther)}`);
  if (lost.length + added.length > lostOwn.length + addedOther.length) notes.headTags.push(file);
  // 4. Body apart from the header.
  const [ba, bb] = [bodyWithoutHeader(before), bodyWithoutHeader(now)];
  if (ba !== bb) problems.push(`body differs:${firstDifference(ba, bb)}`);
  const [xa, xb] = [headerSummary(before), headerSummary(now)];
  if (JSON.stringify(xa) !== JSON.stringify(xb))
    headerChanges.push(`${file}: ${JSON.stringify(xa)} → ${JSON.stringify(xb)}`);
  if (problems.length) {
    failures += 1;
    console.log(`✗ ${file}\n    ${problems.join('\n    ')}`);
  }
}
console.log(
  `\n${pages.length - failures}/${pages.length} pages: own resources, own head tags and body unchanged`,
);
console.log(`\nintended differences, to confirm with ui-snapshot:
  shared CSS now in one order (${notes.cssOrder.length}): ${notes.cssOrder.join(' ')}
  shared scripts moved relative to page scripts (${notes.scriptOrder.length}): ${notes.scriptOrder.join(' ')}
  icons / charset / viewport written the shared way (${notes.headTags.length}): ${notes.headTags.join(' ')}
  web fonts: ${notes.fonts.join('; ') || 'none'}
  other shell resources added: ${notes.added.join('; ') || 'none'}`);
if (headerChanges.length)
  console.log(`\nheader skeleton changes beyond the nav links:\n${headerChanges.join('\n')}`);
process.exitCode = failures ? 1 : 0;
