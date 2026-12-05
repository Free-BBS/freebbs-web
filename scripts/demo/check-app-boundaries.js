// Classic-script globals are shared within a page. Check actual free references so
// local variables and property names don't look like dependencies on another chunk.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const scope = require('eslint-scope');
const { PROFILES, APP_FEATURE_SCRIPTS, expandShellMarkers } = require('../../page-shell');

const root = path.resolve(__dirname, '../../public');
const features = new Set(Object.values(APP_FEATURE_SCRIPTS));
const scripts = [...PROFILES.app.app, ...features];
const chunks = new Map();
const owner = new Map();
for (const file of scripts) {
  const program = acorn.parse(fs.readFileSync(path.join(root, file), 'utf8'), {
    ecmaVersion: 'latest',
    ranges: true,
    locations: true,
  });
  const global = scope.analyze(program, { ecmaVersion: 2022, optimistic: true }).globalScope;
  chunks.set(file, global);
  for (const variable of global.variables) {
    if (owner.has(variable.name)) throw new Error('Two app chunks declare ' + variable.name);
    owner.set(variable.name, file);
  }
}

const errors = new Set();
for (const [file, global] of chunks) {
  if (features.has(file)) continue;
  for (const ref of global.through) {
    if (features.has(owner.get(ref.identifier.name))) {
      errors.add(
        file +
          ':' +
          ref.identifier.loc.start.line +
          ' references page feature ' +
          ref.identifier.name,
      );
    }
  }
}
const pages = path.join(root, 'pages');
const used = new Set();
for (const name of fs.readdirSync(pages).filter((name) => name.endsWith('.html'))) {
  const html = expandShellMarkers(fs.readFileSync(path.join(pages, name), 'utf8'));
  const loaded = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((file) => chunks.has(file));
  for (const [index, file] of loaded.entries()) {
    used.add(file);
    const global = chunks.get(file);
    for (const ref of global.through) {
      const dependency = owner.get(ref.identifier.name);
      if (!dependency || dependency === file) continue;
      const location =
        file + ':' + ref.identifier.loc.start.line + ' (' + ref.identifier.name + ')';
      if (!loaded.includes(dependency))
        errors.add(name + ' is missing ' + dependency + ' for ' + location);
      if (ref.from.variableScope.type === 'global' && loaded.indexOf(dependency) > index) {
        errors.add(location + ' reads ' + dependency + ' before it loads');
      }
    }
  }
}
for (const file of features) {
  if (!used.has(file)) errors.add('No page loads ' + file);
}
if (errors.size) throw new Error([...errors].join('\n'));
console.log('App boundaries and per-page script dependencies OK.');
