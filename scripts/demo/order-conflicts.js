#!/usr/bin/env node
// When two stylesheets swap order, which rules could change winner? Lists pairs of rules, one in
// each file, that set the same property with the same specificity and whose last compound
// selectors share a class or id (so they can hit the same element). Comma lists are split.
// Usage: node scripts/demo/order-conflicts.js <a.css> <b.css> [...more b files]
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', '..', 'public');

// Minimal CSS walk: style rules (inside @media/@supports too) with their declarations.
function parse(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === '{') {
      stack.push({ prelude: css.slice(start, i).trim(), open: i });
      start = i + 1;
    } else if (css[i] === '}') {
      const block = stack.pop();
      if (block && !block.prelude.startsWith('@') && !css.slice(block.open + 1, i).includes('{')) {
        const declarations = new Map();
        for (const part of css.slice(block.open + 1, i).split(';')) {
          const colon = part.indexOf(':');
          if (colon > 0)
            declarations.set(part.slice(0, colon).trim().toLowerCase(), /!important/.test(part));
        }
        const parent = stack
          .filter((s) => s.prelude.startsWith('@'))
          .map((s) => s.prelude)
          .join(' ');
        const line = css.slice(0, block.open).split('\n').length;
        out.push({ selectors: splitSelectors(block.prelude), declarations, media: parent, line });
      }
      start = i + 1;
    } else if (css[i] === ';' && stack.length === 0) start = i + 1;
  }
  return out;
}

function splitSelectors(prelude) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of prelude) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function specificity(selector) {
  const s = selector
    .replace(/:where\([^)]*\)/g, '')
    .replace(/::?[\w-]+(\([^)]*\))?/g, (m) => (m.startsWith('::') ? ' e' : ' c'));
  const ids = (s.match(/#[\w-]+/g) || []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]+\]| c\b/g) || []).length;
  const types = (
    s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g, ' ').match(/(^|[\s>+~])[a-z][\w-]*/gi) || []
  ).length;
  return ids * 10000 + classes * 100 + types;
}

function rules(file) {
  const list = [];
  for (const rule of parse(fs.readFileSync(path.join(PUBLIC, file), 'utf8'))) {
    for (const selector of rule.selectors) {
      const last = selector.split(/[\s>+~]+/).pop();
      const keys = last.match(/[.#][\w-]+/g) || [];
      list.push({
        file,
        selector,
        keys,
        spec: specificity(selector),
        declarations: rule.declarations,
        line: rule.line,
      });
    }
  }
  return list;
}

const [first, ...others] = process.argv.slice(2);
const a = rules(first);
for (const other of others) {
  const b = rules(other);
  const index = new Map();
  for (const r of b) for (const k of r.keys) (index.get(k) || index.set(k, []).get(k)).push(r);
  const found = new Set();
  for (const ra of a)
    for (const k of ra.keys)
      for (const rb of index.get(k) || []) {
        if (ra.spec !== rb.spec) continue;
        const props = [...ra.declarations.keys()].filter(
          (p) => rb.declarations.has(p) && ra.declarations.get(p) === rb.declarations.get(p),
        );
        if (!props.length) continue;
        found.add(
          `${first}:${ra.line} ${ra.selector}  ⟷  ${other}:${rb.line} ${rb.selector}  [${props.join(', ')}]`,
        );
      }
  console.log(`\n${first} vs ${other}: ${found.size} candidate conflicts`);
  for (const line of [...found].slice(0, 12)) console.log(`  ${line}`);
}
