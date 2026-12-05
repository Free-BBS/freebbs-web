#!/usr/bin/env node
// One-shot migration (kept for the talk): strip the hand-copied shared head, header and scripts
// out of every page and replace them with the page-shell markers that page-shell.js expands.
// Usage: node scripts/demo/migrate-shell.js [--dry | --to <dir>]
const fs = require('node:fs');
const path = require('node:path');
const { PROFILES } = require('../../page-shell');

const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC = path.join(ROOT, 'public');
const dry = process.argv.includes('--dry');
const toIndex = process.argv.indexOf('--to');
const toDir = toIndex > 0 ? path.resolve(process.argv[toIndex + 1]) : null; // write elsewhere (for review)

const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tagFor = (url, kind) =>
  kind === 'css'
    ? new RegExp(`[ \\t]*<link\\b[^>]*\\bhref="${esc(url)}(?:\\?[^"]*)?"[^>]*>[ \\t]*\\r?\\n?`, 'g')
    : new RegExp(
        `[ \\t]*<script\\b[^>]*\\bsrc="${esc(url)}(?:\\?[^"]*)?"[^>]*>\\s*</script>[ \\t]*\\r?\\n?`,
        'g',
      );

function profileOf(file, html) {
  if (file === 'circuit-embed.html') return 'none';
  if (file === 'development.html') return null; // redirect stub, never served as a page
  if (/src="\/app\.js/.test(html)) return 'app';
  if (/src="\/auth\.js/.test(html)) return 'auth';
  if (file === '404.html') return 'plain';
  return 'bare';
}

function removeHeadTags(head, profile) {
  let out = head;
  if (profile.head) {
    out = out
      .replace(/[ \t]*<meta charset="UTF-8"\s*\/?>[ \t]*\r?\n?/i, '')
      .replace(/[ \t]*<meta name="viewport"[^>]*>[ \t]*\r?\n?/, '')
      .replace(/[ \t]*<link\b[^>]*rel="(?:icon|apple-touch-icon)"[^>]*>[ \t]*\r?\n?/g, '')
      .replace(
        /[ \t]*<link\b[^>]*rel="preconnect"[^>]*fonts\.(?:googleapis|gstatic)\.com[^>]*>[ \t]*\r?\n?/g,
        '',
      )
      .replace(
        /[ \t]*<link\s+href="https:\/\/fonts\.googleapis\.com\/css2[^"]*"\s+rel="stylesheet"\s*\/>[ \t]*\r?\n?/g,
        '',
      );
    if (profile.typography) out = out.replace(tagFor('/typography-preferences.js', 'js'), '');
  }
  for (const href of [...profile.styles, '/ui-system.css'])
    out = out.replace(tagFor(href, 'css'), '');
  return out;
}

// Page stylesheets loaded between styles.css and ui-polish.css are a base layer the polish layers
// override; they keep that place through the head marker's base attribute.
function baseStyles(head) {
  const links = [...head.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map(
    (m) => (m[0].match(/\bhref="([^"?]+)/) || [])[1],
  );
  const from = links.indexOf('/styles.css');
  const to = links.indexOf('/ui-polish.css');
  return from >= 0 && to > from
    ? links.slice(from + 1, to).filter((href) => href && href.startsWith('/'))
    : [];
}

// Split the hand-written header into what the shared skeleton already provides and page extras.
function headerMarker(block, file, problems) {
  const header = block.match(/<header class="topbar([^"]*)">([\s\S]*?)<\/header>/);
  const attributes = [];
  const extraClass = header[1].trim();
  if (extraClass) attributes.push(`class="${extraClass}"`);
  let inner = header[2];
  const slots = {};
  const brand = inner.match(/<a class="brand"[\s\S]*?<\/a\s*>/);
  if (!brand) attributes.push('brand="off"');
  else {
    const brandExtra = brand[0]
      .replace(/^<a class="brand"[^>]*>/, '')
      .replace(/<\/a\s*>$/, '')
      .replace(/<span class="brand-mark">[\s\S]*?<\/span>/, '')
      .trim();
    if (brandExtra) slots['brand-end'] = `\n          ${brandExtra}`;
    const before = inner.slice(0, brand.index).trim();
    if (before) slots['topbar-start'] = `\n        ${before}`;
    inner = inner.slice(brand.index + brand[0].length);
  }
  inner = inner
    .replace(/<form class="searchbar"[\s\S]*?<\/form>/, '')
    .replace(/<nav class="nav-actions"[\s\S]*<\/nav>/, (nav) => {
      const leftover = nav
        .replace(/^<nav[^>]*>/, '')
        .replace(/<\/nav>$/, '')
        .replace(/<a\s+class="nav-link[\s\S]*?<\/a\s*>/g, '')
        .replace(/<div class="user-panel" id="user-panel">[\s\S]*<\/div>/, '')
        .trim();
      if (leftover)
        problems.push(`${file}: unexpected content in nav-actions: ${leftover.slice(0, 120)}`);
      return '';
    })
    .trim();
  if (inner) problems.push(`${file}: unexpected content in header: ${inner.slice(0, 160)}`);
  if (!/<nav class="mobile-nav"/.test(block)) attributes.push('mobile-nav="off"');
  const slotMarkup = Object.entries(slots)
    .map(
      ([name, content]) =>
        `<template data-shell-slot="${name}">${content}\n      </template>\n      `,
    )
    .join('');
  return `${slotMarkup}<!-- shell:header${attributes.map((a) => ` ${a}`).join('')} -->`;
}

const problems = [];
const report = [];
for (const file of fs
  .readdirSync(PUBLIC)
  .filter((f) => f.endsWith('.html'))
  .sort()) {
  const full = path.join(PUBLIC, file);
  const original = fs.readFileSync(full, 'utf8');
  const profileName = profileOf(file, original);
  if (!profileName) continue;
  let html = original;
  if (profileName === 'none') {
    html = html.replace(/<html lang="zh-CN">/, '<html lang="zh-CN" data-shell="none">');
  } else {
    const profile = PROFILES[profileName];
    const without = [];
    if (profileName === 'app' && !/src="\/notifications\.js/.test(original))
      without.push('notifications');
    html = html.replace(
      /<html lang="zh-CN">/,
      `<html lang="zh-CN" data-shell="${profileName}"${without.length ? ` data-shell-without="${without.join(' ')}"` : ''}>`,
    );
    // Head: shared tags out, markers in.
    html = html.replace(/<head>([\s\S]*?)<\/head>/, (match, head) => {
      const base = profile.head ? baseStyles(head) : [];
      let kept = removeHeadTags(head, profile);
      for (const href of base) kept = kept.replace(tagFor(href, 'css'), '');
      kept = kept.replace(/\s+$/, '').replace(/^\s+/, '\n    ');
      const baseAttribute = base.length ? ` base="${base.join(' ')}"` : '';
      const start = profile.head ? `\n    <!-- shell:head${baseAttribute} -->` : '';
      return `<head>${start}${kept.startsWith('\n') ? '' : '\n    '}${kept}\n    <!-- shell:head-end -->\n  </head>`;
    });
    // Header: the hand-copied topbar and mobile nav become one marker.
    if (profileName === 'app') {
      const block = html.match(
        /<header class="topbar[\s\S]*?<\/header>(\s*<nav class="mobile-nav"[\s\S]*?<\/nav>)?/,
      );
      if (block) html = html.replace(block[0], headerMarker(block[0], file, problems));
      else problems.push(`${file}: app page without a topbar`);
    }
    // Scripts: the shared runtime becomes one marker where the first of it used to be. Pages that
    // load their own scripts before app.js keep them there with a second marker in app.js's place.
    const shared = [...profile.scripts, ...profile.app];
    const at = (src) => {
      const m = tagFor(src, 'js').exec(html);
      return m ? m.index : -1;
    };
    const first = Math.min(...shared.map(at).filter((i) => i >= 0));
    if (Number.isFinite(first)) {
      const appAt = at('/app.js');
      const between = appAt > first ? html.slice(first, appAt) : '';
      const ownBeforeApp = [...between.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].some(
        (m) => !shared.includes(m[1]),
      );
      if (ownBeforeApp)
        html = `${html.slice(0, appAt)}    <!-- shell:app -->\n${html.slice(appAt)}`;
      html = `${html.slice(0, first)}    <!-- shell:scripts -->\n${html.slice(first)}`;
      const markerEnd = html.indexOf('<!-- shell:scripts -->') + '<!-- shell:scripts -->\n'.length;
      let rest = html.slice(markerEnd);
      for (const src of shared) rest = rest.replace(tagFor(src, 'js'), '');
      html = html.slice(0, markerEnd) + rest;
    }
  }
  // Hand-maintained cache-busting versions do nothing under no-cache + ETag.
  html = html.replace(/((?:href|src)="\/[^"?]+)\?v=[^"]*"/g, '$1"');
  report.push(
    `${file.padEnd(40)} ${profileName.padEnd(6)} ${original.split('\n').length} → ${html.split('\n').length} lines`,
  );
  if (toDir) {
    fs.mkdirSync(toDir, { recursive: true });
    fs.writeFileSync(path.join(toDir, file), html);
  } else if (!dry && html !== original) fs.writeFileSync(full, html);
}
console.log(report.join('\n'));
if (problems.length) {
  console.log(`\nNEEDS ATTENTION:\n${problems.join('\n')}`);
  process.exitCode = 1;
}
