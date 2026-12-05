// What the server sends for a page: the page file assembled with the shared shell (page-shell.js).
// Tests that check a page's scripts, styles or header read this, not the raw file, because the
// shared parts are no longer written in each page.
const fs = require('node:fs');
const path = require('node:path');
const { preparePageShell } = require('../../page-shell');

const PUBLIC = path.join(__dirname, '..', '..', 'public');

// Accepts 'course.html', 'public/course.html' or a full path into public/.
function servedPage(file) {
  const full = path.isAbsolute(file) ? file : path.join(PUBLIC, file.replace(/^public[\\/]/, ''));
  return preparePageShell(fs.readFileSync(full, 'utf8'));
}

module.exports = { servedPage };
