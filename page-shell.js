// The shared page shell: one definition of what every page has in common (head tags, shared
// styles and scripts, the header skeleton, the footer), assembled into each page on the way out
// by server.js and by the local preview scripts.
//
// A page declares a profile and where the shell goes; everything else in it is its own:
//   <html lang="zh-CN" data-shell="app">     app | auth | plain | bare (see PROFILES); none = untouched
//   <head><!-- shell:head --> <title>… page styles … <!-- shell:head-end --></head>
//                                             optional: base="/features/course/course.css …", page styles that the
//                                             shared polish layers override; they load right after
//                                             styles.css
//   <!-- shell:header -->                     optional attributes: class="…" brand="off" mobile-nav="off";
//                                             <template data-shell-slot="topbar-start|brand-end"> before it
//   <!-- shell:scripts -->                    shared runtime, then the page app and notifications.js
//   <!-- shell:app -->                        optional: the page app goes here instead, for pages whose own
//                                             scripts must load between the runtime and the page app
// Navigation links are not written here: app-core.js fills the empty skeleton from its navItems list.

const FONT_STYLESHEET =
  'https://fonts.googleapis.com/css2?family=Syne:wght@500;600;700;800&family=Noto+Serif+SC:wght@400;500;600;700&display=swap';

const HEAD_TAGS = (typography) =>
  [
    '<meta charset="UTF-8" />',
    typography && '<script src="/shell/typography-preferences.js"></script>',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />',
    '<link rel="icon" type="image/png" sizes="64x64" href="/assets/favicon-v2-64.png" />',
    '<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-v2-32.png" />',
    '<link rel="apple-touch-icon" sizes="180x180" href="/assets/freebbs-apple-touch-v2.png" />',
    '<link rel="preconnect" href="https://fonts.googleapis.com" />',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
    `<link href="${FONT_STYLESHEET}" rel="stylesheet" />`,
  ].filter(Boolean);

// Pages request feature names in data-app-features on their html element.
const APP_FEATURE_SCRIPTS = {
  discussion: '/features/discussion/discussion.js',
  aichat: '/features/aichat/aichat-page.js',
  admin: '/features/admin/admin-users.js',
  economy: '/features/economy/economy.js',
  settings: '/features/settings/settings.js',
  profile: '/features/profile/profile.js',
  home: '/features/home/home.js',
  workbench: '/features/workbench/workbench-dashboard.js',
};

// Base styles precede the page's own styles, followed by ui-system and the site-wide layers.
const PROFILES = {
  // Pages with the full site chrome (header, account panel, notifications).
  app: {
    head: true,
    typography: true,
    styles: [
      '/shell/styles.css',
      '/shell/ui-polish.css',
      '/shell/username-guard.css',
      '/shell/notifications.css',
      '/shell/layout-fixes.css',
    ],
    scripts: ['/shell/typography.js', '/shell/username-guard.js', '/shell/request-runtime.js', '/shell/ui-state.js'],
    app: ['/shell/app-core.js', '/shell/markdown.js', '/shell/max-client.js', '/shell/app-boot.js', '/shell/notifications.js'],
  },
  // Login, registration and password reset (auth.js for the auth pages).
  auth: {
    head: true,
    typography: true,
    styles: ['/shell/styles.css', '/shell/ui-polish.css', '/shell/username-guard.css', '/shell/layout-fixes.css'],
    scripts: ['/shell/typography.js', '/shell/username-guard.js'],
    app: [],
  },
  // Static pages with the base look and no account features (404).
  plain: {
    head: true,
    typography: false,
    styles: ['/shell/styles.css', '/shell/ui-polish.css'],
    scripts: [],
    app: [],
  },
  // Self-contained pages with their own head and design (privacy, moderation, embeds, labs).
  bare: { head: false, typography: false, styles: [], scripts: [], app: [] },
};
const PROFILE_END_STYLES = ['/shell/ui-system.css'];

// Site-wide layers every searchable page receives after its own resources.
const SITE_STYLES = [
  '/shell/site-search.css',
  '/shell/mobile-shell.css',
  '/shell/desktop-elegant.css',
  '/shell/page-transitions.css',
  '/shell/desktop-shell.css',
  '/shell/personal-polish.css',
];
const SITE_SCRIPTS = [
  '/shell/site-search.js',
  '/shell/mobile-shell.js',
  '/shell/page-transitions.js',
  '/shell/desktop-shell.js',
];

const stylesheet = (href) => `<link rel="stylesheet" href="${href}" />`;
const script = (src) => `<script src="${src}"></script>`;

function siteHeader({ className = '', brand = true, mobileNav = true, slots = {} } = {}) {
  const brandLink = brand
    ? `
        <a class="brand" href="/" aria-label="FREE-BBS 首页">
          <span class="brand-mark">FREE<br />BBS</span>${slots['brand-end'] || ''}
        </a>`
    : '';
  return `<header class="topbar${className ? ` ${className}` : ''}">${slots['topbar-start'] || ''}${brandLink}
        <nav class="nav-actions" aria-label="主导航">
          <div class="user-panel" id="user-panel">
            <div class="user-summary">
              <button class="avatar" type="button" aria-label="用户头像">
                <img
                  class="avatar-image"
                  id="avatar-image"
                  src="/assets/avatar_placeholder.webp"
                  alt="用户头像占位图"
                />
              </button>
              <div class="user-actions" id="user-actions">
                <button
                  class="user-icon-button hidden"
                  id="user-settings-button"
                  type="button"
                  aria-label="设置"
                >
                  <img class="user-action-icon" src="/assets/icons/gear.svg" alt="" aria-hidden="true" />
                  <span>设置</span>
                </button>
                <button
                  class="user-icon-button hidden"
                  id="user-logout-button"
                  type="button"
                  aria-label="退出"
                >
                  <img class="user-action-icon" src="/assets/icons/exit.svg" alt="" aria-hidden="true" />
                  <span>退出</span>
                </button>
              </div>
              <div class="user-copy">
                <button class="user-name" type="button" id="user-name">登录/注册</button>
                <div class="user-role" id="user-role">学生</div>
              </div>
            </div>
            <div class="user-status" id="user-status"></div>
          </div>
        </nav>
      </header>${mobileNav ? '\n      <nav class="mobile-nav" aria-label="手机底部导航"></nav>' : ''}`;
}

const markerAttributes = (text = '') =>
  Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

// Expand the page's shell markers for its profile. Markers are consumed, so this runs once.
function expandShellMarkers(source) {
  const profileName = (source.match(/<html\b[^>]*\bdata-shell="([\w-]+)"/) || [])[1];
  const profile = PROFILES[profileName];
  if (!profile) return source;
  let html = source.replace(
    /<!-- shell:head((?:\s+[\w-]+="[^"]*")*) -->/,
    (match, attributeText) => {
      const base = (markerAttributes(attributeText).base || '').split(/\s+/).filter(Boolean);
      const styles = profile.styles.flatMap((href) =>
        href === '/shell/styles.css' ? [href, ...base] : [href],
      );
      return (profile.head ? HEAD_TAGS(profile.typography) : [])
        .concat(styles.map(stylesheet))
        .join('\n    ');
    },
  );
  html = html.replace('<!-- shell:head-end -->', () =>
    [
      script('/shared/api.js'),
      ...(profileName === 'app' ? [script('/shared/html.js')] : []),
      ...(['app', 'auth'].includes(profileName) ? [script('/shell/theme-controls.js')] : []),
      ...PROFILE_END_STYLES.map(stylesheet),
    ].join('\n    '),
  );
  html = html.replace(
    /((?:\s*<template data-shell-slot="[\w-]+">[\s\S]*?<\/template>)*)\s*<!-- shell:header((?:\s+[\w-]+="[^"]*")*) -->/,
    (match, slotBlock, attributeText) => {
      const attributes = markerAttributes(attributeText);
      const slots = Object.fromEntries(
        [...slotBlock.matchAll(/<template data-shell-slot="([\w-]+)">([\s\S]*?)<\/template>/g)].map(
          (m) => [m[1], m[2].replace(/\s+$/, '')],
        ),
      );
      return `\n      ${siteHeader({
        className: attributes.class,
        brand: attributes.brand !== 'off',
        mobileNav: attributes['mobile-nav'] !== 'off',
        slots,
      })}`;
    },
  );
  const without = new Set(
    ((source.match(/\bdata-shell-without="([^"]*)"/) || [])[1] || '').split(/\s+/),
  );
  const tags = (list) =>
    list
      .filter((src) => !without.has(src.split('/').pop().replace(/\.js$/, '')))
      .map(script)
      .join('\n    ');
  const featureNames = source.match(/<html\b[^>]*\bdata-app-features="([^"]*)"/)?.[1] || '';
  const features = [...new Set(featureNames.split(/\s+/).filter(Boolean))].map((name) => {
    if (!Object.hasOwn(APP_FEATURE_SCRIPTS, name)) throw new Error('Unknown app feature: ' + name);
    return APP_FEATURE_SCRIPTS[name];
  });
  const appScripts = profile.app.flatMap((src) => src === '/shell/app-boot.js' ? [...features, src] : [src]);
  const ownAppMarker = html.includes('<!-- shell:app -->');
  html = html.replace('<!-- shell:scripts -->', () =>
    tags(ownAppMarker ? profile.scripts : profile.scripts.concat(appScripts)),
  );
  if (ownAppMarker) html = html.replace('<!-- shell:app -->', () => tags(appScripts));
  return html;
}

const SITE_FOOTER = `<footer class="site-footer site-footer-compact" data-shared-footer>
  <nav class="footer-links" aria-label="关于平台">
    <a href="/about">关于 FREE BBS</a>
    <a href="/staff">FREE BBS 工作人员名单</a>
    <a href="/privacy">隐私政策</a>
    <a href="https://www.ee.tsinghua.edu.cn/" target="_blank" rel="noreferrer">清华大学电子系</a>
    <a href="https://www.eesast.com">电子系学生科协</a>
  </nav>
  <div class="footer-meta">
    <p>© 2026-2027 FREE BBS 工作组</p>
    <p>京ICP备2025155858号-2</p>
  </div>
</footer>`;

function preparePageShell(input) {
  // Embeds opt out of the shell entirely: <html data-shell="none">.
  if (!/<body\b/.test(input) || /<html\b[^>]*\bdata-shell="none"/.test(input)) return input;
  const source = expandShellMarkers(input);
  const footer = /<footer\b[^>]*class=["'][^"']*\bsite-footer\b[^"']*["'][^>]*>[\s\S]*?<\/footer>/;
  let html = footer.test(source)
    ? source.replace(footer, SITE_FOOTER)
    : source.replace('</main>', `</main>\n${SITE_FOOTER}`);
  // External font CSS is decorative, never a dependency of first paint or the
  // early theme script. Slow/unreachable font hosts keep the installed fallback.
  html = html.replace(/<link\b[^>]*>/g, (link) => {
    if (
      !/href=["']https:\/\/fonts\.googleapis\.com\//.test(link) ||
      !/rel=["']stylesheet["']/.test(link) ||
      /\bmedia=/.test(link)
    )
      return link;
    return link
      .replace('display=swap', 'display=optional')
      .replace(/\s*\/?>$/, ' media="print" onload="this.onload=null;this.media=\'all\'" />');
  });
  if (!html.includes('href="/shell/site-footer.css"'))
    html = html.replace('</head>', '<link rel="stylesheet" href="/shell/site-footer.css"></head>');
  if (!html.includes('href="/features/privacy/privacy-policy.css"'))
    html = html.replace('</head>', '<link rel="stylesheet" href="/features/privacy/privacy-policy.css"></head>');
  // Generated pages also receive search and privacy controls, including pages without markers.
  if (!html.includes('src="/shared/api.js"'))
    html = html.replace(/(<head\b[^>]*>)/, '$1' + script('/shared/api.js'));
  if (!html.includes('src="/shell/privacy-consent.js"'))
    html = html.replace('</head>', '<script src="/shell/privacy-consent.js" defer></script></head>');
  if (html.includes('src="/shell/app-core.js"') && !html.includes('src="/shell/identity-badges.js"')) {
    html = html.replace(
      '<script src="/shell/app-core.js">',
      '<script src="/shell/identity-badges.js"></script>\n<script src="/shell/app-core.js">',
    );
    html = html.replace('</head>', '<link rel="stylesheet" href="/shell/identity-badges.css"></head>');
  }
  // Apply saved font size and theme before any page content can paint. The same
  // preference module still executes once, before app boot, including on auth pages.
  const typography = /<script\b[^>]*src=["']\/shell\/typography\.js["'][^>]*>\s*<\/script>/;
  if (
    typography.test(html) &&
    !/<body\b[^>]*>\s*<script src="\/shell\/typography.js"><\/script>/.test(html)
  )
    html = html
      .replace(typography, '')
      .replace(/(<body\b[^>]*>)/, '$1\n<script src="/shell/typography.js"></script>');
  // The preference data is shared with the development frontend. Keep it in
  // the head so the established early body/theme ordering remains unchanged.
  const typographyPreferences =
    /<script\b[^>]*src=["']\/shell\/typography-preferences\.js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/;
  if (typography.test(html)) {
    const shared = html.match(typographyPreferences);
    if (!shared || shared.index > html.search(typography)) {
      if (shared) html = html.replace(typographyPreferences, '');
      if (/<head\b[^>]*>/.test(html))
        html = html.replace(
          /(<head\b[^>]*>)/,
          '$1\n<script src="/shell/typography-preferences.js"></script>',
        );
      else
        html = html.replace(typography, '<script src="/shell/typography-preferences.js"></script>\n$&');
    }
  }
  // Ranch scenery must be ready before its content paints, just like the theme.
  const ranchEnvironment = /<script\b[^>]*src=["']\/features\/ranch\/ranch-environment\.js["'][^>]*>\s*<\/script>/;
  if (
    /<body\b[^>]*class="[^"]*\branch-page\b/.test(html) &&
    ranchEnvironment.test(html) &&
    !html.includes(
      '<script src="/shell/typography.js"></script>\n<script src="/features/ranch/ranch-environment.js"></script>',
    )
  ) {
    html = html
      .replace(ranchEnvironment, '')
      .replace(
        '<script src="/shell/typography.js"></script>',
        '<script src="/shell/typography.js"></script>\n<script src="/features/ranch/ranch-environment.js"></script>',
      );
  }
  // Request consumers share one runtime, after early appearance initialization.
  const requestConsumer =
    /<script\b[^>]*src=["']\/shell\/(?:app|notifications)\.js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/;
  if (requestConsumer.test(html) && !html.includes('src="/shell/request-runtime.js"'))
    html = html.replace(requestConsumer, '<script src="/shell/request-runtime.js"></script>\n$&');
  const stateConsumer = /<script\b[^>]*src=["']\/shell\/app\.js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/;
  if (stateConsumer.test(html) && !html.includes('src="/shell/ui-state.js"'))
    html = html.replace(stateConsumer, '<script src="/shell/ui-state.js"></script>\n$&');
  // Site-wide search, mobile/desktop chrome and page transitions follow every page's own resources.
  if (!html.includes('href="/shell/site-search.css"'))
    html = html
      .replace(
        '</head>',
        `${SITE_STYLES.map((href) => `<link rel="stylesheet" href="${href}">`).join('')}</head>`,
      )
      .replace(
        '</body>',
        `${SITE_SCRIPTS.map((src) => `<script src="${src}" defer></script>`).join('')}</body>`,
      );
  return html;
}

module.exports = {
  SITE_FOOTER,
  PROFILES,
  APP_FEATURE_SCRIPTS,
  SITE_STYLES,
  SITE_SCRIPTS,
  expandShellMarkers,
  preparePageShell,
};
