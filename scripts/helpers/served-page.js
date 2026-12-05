// What the server sends for a page: the page file assembled with the shared shell (page-shell.js).
// Tests that check a page's scripts, styles or header read this, not the raw file, because the
// shared parts are no longer written in each page.
const fs = require('node:fs');
const path = require('node:path');
const { preparePageShell } = require('../../page-shell');

const PUBLIC = path.join(__dirname, '..', '..', 'public');

// Accept page basenames, public-relative paths, and absolute paths from file-based tests.
function servedPage(file) {
  const relative = file.replace(/^public[\\/]/, '');
  const full = path.isAbsolute(file)
    ? file
    : path.join(PUBLIC, path.dirname(relative) === '.' ? 'pages' : '', relative);
  return preparePageShell(fs.readFileSync(full, 'utf8'));
}

module.exports = { servedPage };
