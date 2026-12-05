// Browser controller fixtures exercise classic scripts in the same shared runtime as served pages.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dependencies = ['shared/api.js', 'shared/html.js', 'shell/theme-controls.js'];
const bootstrap = new vm.Script(
  `(function (module) {\n${dependencies
    .map((file) => fs.readFileSync(path.join(__dirname, '../../public', file), 'utf8'))
    .join('\n')}\n})();`,
  { filename: 'frontend-shared-runtime.js' },
);

function runInContext(source, context, options) {
  if (!context.FreeBbsApi) bootstrap.runInContext(context);
  return vm.runInContext(source, context, options);
}

function runInNewContext(source, sandbox = {}, options) {
  return runInContext(source, vm.createContext(sandbox, options), options);
}

module.exports = { ...vm, runInContext, runInNewContext };
