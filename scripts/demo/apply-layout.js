// Run once on the phase-A checkout. Paths in the reviewed map are relative to public/.
//   node scripts/demo/apply-layout.js
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const acorn = require('acorn');
const layout = require('./public-layout-map.json');

const root = path.resolve(__dirname, '../..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const posix = path.posix;
const publicFile = (name) => posix.join('public', name);
const mountedPages = /(^|\n)(  \['[^']+', ')\/([\w-]+\.html)('\],)/g;

// Existing CommonJS consumers sometimes omit the .js extension.
const modules = new Map(Object.entries(layout));
for (const [name, dest] of Object.entries(layout)) {
  if (name.endsWith('.js')) modules.set(name.slice(0, -3), dest.slice(0, -3));
}

function rewrite(file, original, fragment = false) {
  // Some generated assets and the standalone showcase/demo have their own public roots.
  if (
    /^(docs|demo|skills)\/|\/(?:docs|assets|downloads|vendor|dist)\//.test(file) ||
    /^(?:scripts\/demo\/|development\/apps\/web\/public\/|scripts\/(?:organization-showcase|showcase|build-showcase|prepare-submitted-showcases)[.-])/.test(
      file,
    ) ||
    !/\.(?:[cm]?js|jsx|tsx?|css|html|sh|ps1|json|py|yml|yaml)$/.test(file) ||
    file.endsWith('lock.json')
  )
    return original;

  let s = original.replace(/\bpublic\/([\w.-]+)(?![\w.\/-])/g, (match, name) =>
    modules.has(name) ? 'public/' + modules.get(name) : match,
  );
  // Source path regexes in assertions.
  s = s.replace(/\bpublic\\\/([\w-]+)(\\?\.)(js|html|css|json)\b/g, (match, stem, dot, ext) => {
    const dest = layout[stem + '.' + ext];
    return dest
      ? 'public\\/' + dest.slice(0, -(1 + ext.length)).replaceAll('/', '\\/') + dot + ext
      : match;
  });
  // Only paths explicitly pointing at main-site public/ are shared with the development build.
  // Its organization pages own their files and browser routes.
  if (
    file.startsWith('development/') &&
    !file.includes('/main-site-') &&
    !file.endsWith('index.html')
  )
    return s;

  // Root URLs used in HTML attributes, CSS imports, JS, source assertions and browser fixtures.
  // Preserve the public .html aliases (e.g. /surveys.html), which have their own redirects.
  s = s.replace(
    /(?<![\w./\\-])(\\?\/)([\w-]+)(\\?\.)(css|js|json)\b/g,
    (match, slash, stem, dot, ext) => {
      const dest = layout[stem + '.' + ext];
      return dest
        ? slash +
            dest
              .slice(0, -(ext.length + 1))
              .split('/')
              .join(slash) +
            dot +
            ext
        : match;
    },
  );

  const name = file.startsWith('public/') && file.slice(7);
  if (layout[name] && name.endsWith('.js')) {
    s = s.replace(/(require\(['"])\.\/([\w.-]+)(['"]\))/g, (match, prefix, dependency, suffix) => {
      const target = modules.get(dependency);
      if (!target) return match;
      const relative = posix.relative(posix.dirname(layout[name]), target);
      return prefix + (relative.startsWith('.') ? relative : './' + relative) + suffix;
    });
  }

  if (file.startsWith('scripts/') || file === 'backend/frontend-tools.test.js') {
    // Raw page readers and fixtures that construct a path from a public-relative filename.
    // These three enumerate page basenames directly; keep those names local to pages/.
    const pageNamesOnly =
      /(?:page-shell\.test|check-ui-recovery-browser|helpers\/served-page)\.js$/.test(file);
    s = s.replace(/(['"`])([\w.-]+\.(?:js|css|json|html))\1/g, (match, quote, name) =>
      layout[name] && !(pageNamesOnly && name.endsWith('.html'))
        ? quote + layout[name] + quote
        : match,
    );
    s = s.replace(/\^public\\\/\[\^\/\]\+\\\.html/g, '^public\\/pages\\/[^/]+\\.html');
    s = s.replaceAll('public/${file}.html', 'public/pages/${file}.html');
    s = s.replaceAll("'public', `${route}.html`", "'public', 'pages', `${route}.html`");
  }

  if (fragment) return s;
  // A regex's opening delimiter is not a URL slash. Quote new path separators
  // inside regex literals without treating them as the end of the expression.
  if (/\.m?js$/.test(file) && original !== s) {
    for (const token of acorn.tokenizer(original, { ecmaVersion: 'latest', allowHashBang: true })) {
      if (token.type.label !== 'regexp') continue;
      const literal = original.slice(token.start, token.end);
      const migrated = rewrite(file, literal, true);
      if (migrated === literal) continue;
      const pattern = rewrite(file, token.value.pattern, true).replace(/(?<!\\)\//g, '\\/');
      s = s.replaceAll(migrated, () => '/' + pattern + '/' + token.value.flags);
    }
  }
  if (file === 'scripts/page-shell.test.js' || file === 'scripts/check-ui-recovery-browser.js')
    s = s.replaceAll("'../public'", "'../public/pages'");
  if (file === 'scripts/helpers/served-page.js') {
    const start = s.indexOf('// Accepts');
    const end = s.indexOf('\nmodule.exports', start);
    s =
      s.slice(0, start) +
      [
        '// Accept page basenames, public-relative paths, and absolute paths from file-based tests.',
        'function servedPage(file) {',
        "  const relative = file.replace(/^public[\\\\/]/, '');",
        '  const full = path.isAbsolute(file)',
        '    ? file',
        "    : path.join(PUBLIC, path.dirname(relative) === '.' ? 'pages' : '', relative);",
        "  return preparePageShell(fs.readFileSync(full, 'utf8'));",
        '}',
        '',
      ].join('\n') +
      s.slice(end);
  }
  if (file === 'scripts/typography-preferences.test.js') {
    s = s.replaceAll(
      'fs.readdirSync(publicDir).filter',
      "fs.readdirSync(path.join(publicDir, 'pages')).map((name) => `pages/${name}`).filter",
    );
  }
  if (file === 'page-shell.js' || file === 'scripts/page-shell.test.js') {
    s = s.replaceAll('\\/(?:app|notifications)\\.js', '\\/shell\\/(?:app|notifications)\\.js');
    s = s.replace("src.replace(/^\\/|\\.js$/g, '')", "src.split('/').pop().replace(/\\.js$/, '')");
  }
  if (file === 'server.js') {
    s = s.replace(mountedPages, '$1$2/pages/$3$4');
    s = s.replace("path.join(publicDir, '404.html')", "path.join(publicDir, 'pages', '404.html')");
    s = s.replace("cleanPath === '/' ? '/index.html'", "cleanPath === '/' ? '/pages/index.html'");
    s = s.replace(
      'for (const [route, file] of pages) if (!htmlRedirects.has(file)) htmlRedirects.set(file, route);',
      "for (const [route, file] of pages) {\n  const alias = '/' + path.posix.basename(file);\n  if (!htmlRedirects.has(alias)) htmlRedirects.set(alias, route);\n}",
    );
    s = s.replace(
      'const pageRoutes = new Map(pages);',
      [
        'const pageRoutes = new Map(pages);',
        '// These two standalone HTML entries have always been served directly.',
        "pageRoutes.set('/learning-policy-lab.html', '/pages/learning-policy-lab.html');",
        "pageRoutes.set('/404.html', '/pages/404.html');",
      ].join('\n'),
    );
  }
  return s;
}

const pending = Object.entries(layout);
for (const [name, dest] of pending) {
  if (
    !fs.statSync(path.join(root, publicFile(name))).isFile() ||
    fs.existsSync(path.join(root, publicFile(dest)))
  )
    throw new Error('Expected the pre-migration checkout for ' + name);
}
const files = git('ls-files', '-z').split('\0').filter(Boolean);
for (const file of files) {
  if (!/\.(?:[cm]?js|jsx|tsx?|css|html|sh|ps1|json|py|yml|yaml)$/.test(file)) continue;
  const full = path.join(root, file);
  const original = fs.readFileSync(full, 'utf8');
  const migrated = rewrite(file, original);
  if (migrated !== original) fs.writeFileSync(full, migrated);
}
// Group the moves by directory, keeping rename detection and history easy to review.
const groups = new Map();
for (const [name, dest] of pending) {
  const dir = publicFile(posix.dirname(dest));
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  if (posix.basename(dest) !== name) git('mv', '--', publicFile(name), publicFile(dest));
  else groups.set(dir, [...(groups.get(dir) || []), publicFile(name)]);
}
for (const [dir, names] of groups) git('mv', '--', ...names, dir + '/');
console.log('Moved ' + pending.length + ' public files.');
