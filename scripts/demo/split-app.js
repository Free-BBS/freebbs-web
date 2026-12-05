// Reproduce the mechanical first pass before the feature lifecycle was separated.
// node scripts/demo/split-app.js --out <empty directory> [--source <monolithic app>]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const acorn = require('acorn');
const scope = require('eslint-scope');
const map = require('./app-split-map.json');

function splitApp(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', ranges: true });
  const owner = new Map();
  const pieces = new Map(Object.keys(map).map((file) => [file, []]));
  for (const [file, names] of Object.entries(map)) {
    for (const name of names) {
      if (owner.has(name)) throw new Error('Duplicate split entry: ' + name);
      owner.set(name, file);
    }
  }
  // Classic scripts only hoist within their own file. A top-level initializer must
  // not read a declaration owned by a chunk that the browser hasn't loaded yet.
  const order = [...pieces.keys()];
  let statement = 0;
  let lastEnd = 0;
  for (const node of ast.body) {
    const key = node.id?.name || node.declarations?.[0]?.id.name || '@' + ++statement;
    const file = owner.get(key);
    if (!file) throw new Error('Unmapped statement: ' + key);
    if (node.type !== 'FunctionDeclaration') {
      const program = { ...ast, body: [node] };
      const global = scope.analyze(program, { ecmaVersion: 2022, optimistic: true }).globalScope;
      for (const ref of global.through) {
        // Reads inside a callback happen after registration; immediately invoked
        // functions have no delayed boundary and must also respect load order.
        const delayed = ref.from.functionScope || ref.from.variableScope;
        if (delayed.type === 'function') {
          const func = delayed.block;
          if (!/^\s*\)?\s*\(/.test(source.slice(func.end))) continue;
        }
        const dependency = owner.get(ref.identifier.name);
        if (dependency && order.indexOf(dependency) > order.indexOf(file)) {
          throw new Error(key + ' evaluates ' + ref.identifier.name + ' before ' + dependency);
        }
      }
    }
    pieces.get(file).push(source.slice(lastEnd, node.end).trim());
    lastEnd = node.end;
  }
  if (owner.size !== ast.body.length) throw new Error('Split map does not match this source');
  return pieces;
}

if (require.main === module) {
  const option = (name) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  const out = option('--out');
  if (!out || (fs.existsSync(out) && fs.readdirSync(out).length)) {
    throw new Error('Pass an empty output directory with --out');
  }
  const input = option('--source');
  const source = input
    ? fs.readFileSync(input, 'utf8')
    : execFileSync('git', ['show', '491513c:public/app.js'], {
        cwd: path.join(__dirname, '../..'),
        encoding: 'utf8',
      });
  for (const [file, statements] of splitApp(source)) {
    const target = path.join(out, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, statements.join('\n\n') + '\n');
  }
}
module.exports = { splitApp };
