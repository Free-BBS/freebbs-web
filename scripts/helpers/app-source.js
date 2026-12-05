const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('acorn');
const { PROFILES, APP_FEATURE_SCRIPTS } = require('../../page-shell');

const publicRoot = path.resolve(__dirname, '..', '..', 'public');
let source;
let declarations;

// Assemble the app in browser order, including the page-specific features needed by these tests.
function readAppSource() {
  if (source === undefined) {
    const files = PROFILES.app.app.flatMap((file) => {
      if (file === '/shell/app-boot.js') return [...Object.values(APP_FEATURE_SCRIPTS), file];
      return file === '/shell/notifications.js' ? [] : [file];
    });
    source = files.map((file) => fs.readFileSync(path.join(publicRoot, file), 'utf8')).join('\n');
  }
  return source;
}

// Isolate a controller function for VM tests without evaluating the other pages' startup code.
function appFunction(name) {
  const content = readAppSource();
  if (!declarations) {
    declarations = new Map(
      parse(content, { ecmaVersion: 'latest' }).body
        .filter((node) => node.type === 'FunctionDeclaration')
        .map((node) => [node.id.name, node]),
    );
  }
  const node = declarations.get(name);
  if (!node) throw new Error('Missing app function ' + name);
  return content.slice(node.start, node.end);
}

module.exports = { readAppSource, appFunction };
