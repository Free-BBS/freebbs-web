const http = require('http');
const discussionCutover = require('./discussion-cutover');
const fs = require('fs');
const path = require('path');
const { sendStatic } = require('./static-response');
const { preparePageShell } = require('./page-shell');
const { clientIpForBackend } = require('./proxy-client-ip');
const { servePausedCodeLab } = require('./code-lab-availability');
const { serveOrganizationShowcase } = require('./organization-showcase-static');
const { blockPrivateDevelopmentUploads } = require('./private-development-uploads');

const host = process.env.HOST || '127.0.0.1';
const port = process.env.PORT || 3000;
const publicDir = path.join(__dirname, 'public');
const vendorDir = path.join(__dirname, 'node_modules');
const developmentDir = path.join(__dirname, 'development', 'apps', 'web', 'dist');
const pageRoutes = new Map([
  ['/about', '/about.html'],
  ['/staff', '/staff.html'],
  ['/laboratory', '/laboratory.html'],
  ['/code-lab', '/code-lab.html'],
  ['/pbl', '/pbl.html'],
  ['/creative-workshop', '/creative-workshop.html'],
  ['/search', '/search.html'],
  ['/surveys', '/surveys.html'],
  ['/system-settings/surveys', '/system-settings-surveys.html'],
  ['/adminusers', '/adminusers.html'],
  ['/aichat', '/aichat.html'],
  ['/course', '/course.html'],
  ['/course-map-editor', '/course-map-editor.html'],
  ['/circuit', '/circuit.html'],
  ['/circuits', '/circuit.html'],
  ['/circuit-embed', '/circuit-embed.html'],
  ['/circuit-challenge', '/circuit-challenge.html'],
  ['/discussion', '/discussion.html'],
  ['/moderation', '/moderation.html'],
  ['/privacy', '/privacy.html'],
  ['/publish', '/publish.html'],
  ['/electromagnetic', '/electromagnetic.html'],
  ['/inventory', '/inventory.html'],
  ['/guide', '/guide.html'],
  ['/tool-workshop', '/tool-workshop.html'],
  ['/knowledge', '/knowledge.html'],
  ['/markdown-editor', '/markdown-editor.html'],
  ['/login', '/login.html'],
  ['/teacher-login', '/login.html'],
  ['/teacher', '/teacher.html'],
  ['/profile', '/profile.html'],
  ['/ranch', '/ranch.html'],
  ['/ranch-dye', '/ranch-dye.html'],
  ['/ranch-gallery', '/ranch-gallery.html'],
  ['/register', '/register.html'],
  ['/remake', '/remake.html'],
  ['/settings', '/settings.html'],
  ['/system-settings', '/system-settings.html'],
  ['/system-settings/announcements', '/system-settings-announcements.html'],
  ['/system-settings/rewards', '/system-settings-rewards.html'],
  ['/system-settings/course-materials', '/system-settings-course-materials.html'],
  ['/system-settings/model', '/system-settings-model.html'],
  ['/system-settings/mail', '/system-settings-mail.html'],
  ['/system-settings/data-retention', '/system-settings-data-retention.html'],
  ['/workbench', '/workbench.html'],
  ['/training', '/training.html'],
  ['/world', '/world.html'],
]);
const htmlRedirects = new Map([
  ['/about.html', '/about'],
  ['/staff.html', '/staff'],
  ['/laboratory.html', '/laboratory'],
  ['/code-lab.html', '/code-lab'],
  ['/pbl.html', '/pbl'],
  ['/creative-workshop.html', '/creative-workshop'],
  ['/adminusers.html', '/adminusers'],
  ['/aichat.html', '/aichat'],
  ['/course.html', '/course'],
  ['/course-map-editor.html', '/course-map-editor'],
  ['/circuit.html', '/circuit'],
  ['/circuit-embed.html', '/circuit-embed'],
  ['/circuit-challenge.html', '/circuit-challenge'],
  ['/discussion.html', '/discussion'],
  ['/moderation.html', '/moderation'],
  ['/privacy.html', '/privacy'],
  ['/publish.html', '/publish'],
  ['/electromagnetic.html', '/electromagnetic'],
  ['/inventory.html', '/inventory'],
  ['/guide.html', '/guide'],
  ['/tool-workshop.html', '/tool-workshop'],
  ['/index.html', '/'],
  ['/knowledge.html', '/knowledge'],
  ['/markdown-editor.html', '/markdown-editor'],
  ['/login.html', '/login'],
  ['/teacher.html', '/teacher'],
  ['/profile.html', '/profile'],
  ['/ranch.html', '/ranch'],
  ['/ranch-dye.html', '/ranch-dye'],
  ['/ranch-gallery.html', '/ranch-gallery'],
  ['/register.html', '/register'],
  ['/remake.html', '/remake'],
  ['/settings.html', '/settings'],
  ['/system-settings-announcements.html', '/system-settings/announcements'],
  ['/system-settings-rewards.html', '/system-settings/rewards'],
  ['/system-settings-course-materials.html', '/system-settings/course-materials'],
  ['/system-settings-model.html', '/system-settings/model'],
  ['/system-settings-mail.html', '/system-settings/mail'],
  ['/system-settings-data-retention.html', '/system-settings/data-retention'],
  ['/system-settings.html', '/system-settings'],
  ['/workbench.html', '/workbench'],
  ['/training.html', '/training'],
  ['/world.html', '/world'],
]);

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function sendNotFoundPage(response) {
  const filePath = path.join(publicDir, '404.html');
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      response.end('404 Not Found');
      return;
    }

    response.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
    });
    response.end(data);
  });
}

function sendFile(filePath, response, options = {}) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      if (error.code === 'ENOENT' && options.htmlNotFound) {
        sendNotFoundPage(response);
        return;
      }

      response.writeHead(error.code === 'ENOENT' ? 404 : 500, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      response.end(error.code === 'ENOENT' ? '404 Not Found' : '500 Internal Server Error');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'Content-Type': mimeTypes[ext] || 'application/octet-stream',
      // Unversioned application files must revalidate after deployments.
      'Cache-Control': 'no-cache',
    };

    if (
      [
        '.png',
        '.jpg',
        '.jpeg',
        '.svg',
        '.webp',
        '.ico',
        '.woff',
        '.woff2',
        '.ttf',
        '.otf',
      ].includes(ext)
    ) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    }

    const searchablePage = ext === '.html' && !filePath.endsWith('circuit-embed.html');
    const shellScripts =
      '<script src="/site-search.js" defer></script><script src="/mobile-shell.js" defer></script><script src="/page-transitions.js" defer></script><script src="/desktop-shell.js" defer></script></body>';
    sendStatic(
      response,
      searchablePage
        ? preparePageShell(data.toString())
            .replace(
              '</head>',
              '<link rel="stylesheet" href="/site-search.css"><link rel="stylesheet" href="/mobile-shell.css"><link rel="stylesheet" href="/desktop-elegant.css"><link rel="stylesheet" href="/page-transitions.css"><link rel="stylesheet" href="/desktop-shell.css"><link rel="stylesheet" href="/personal-polish.css"></head>',
            )
            .replace(
              '</body>',
              options.loadMobileShell === false
                ? shellScripts.replace('<script src="/mobile-shell.js" defer></script>', '')
                : shellScripts,
            )
        : data,
      headers,
    );
  });
}

const server = http.createServer(async (request, response) => {
  if (blockPrivateDevelopmentUploads(request, response)) return;
  const requestUrl = new URL(
    request.url || '/',
    `http://${request.headers.host || `${host}:${port}`}`,
  );
  const forum = discussionCutover.target(requestUrl);
  if (forum && (await discussionCutover.redirect(forum, response))) return;
  if (servePausedCodeLab(request, response, requestUrl.pathname)) return;
  if (requestUrl.pathname.startsWith('/api/') || requestUrl.pathname.startsWith('/uploads/')) {
    const upstream = http.request(
      {
        hostname:
          process.env.API_HOST === '0.0.0.0' ? '127.0.0.1' : process.env.API_HOST || '127.0.0.1',
        port: Number(process.env.API_PORT || 3001),
        method: request.method,
        path: request.url,
        headers: {
          ...request.headers,
          'x-forwarded-for': clientIpForBackend(request),
          host: `127.0.0.1:${process.env.API_PORT || 3001}`,
        },
      },
      (apiResponse) => {
        response.writeHead(apiResponse.statusCode, apiResponse.headers);
        apiResponse.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (!response.headersSent) {
        response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ message: '后端服务尚未就绪，请稍后重试' }));
      } else response.destroy();
    });
    request.on('aborted', () => upstream.destroy());
    // Lab executions belong to the open page; abort its backend stream on navigation.
    if (['/api/labs/run', '/api/ranch-world/stream'].includes(requestUrl.pathname))
      response.once('close', () => upstream.destroy());
    request.pipe(upstream);
    return;
  }

  if (serveOrganizationShowcase(request, response)) return;

  if (['/development', '/development.html'].includes(requestUrl.pathname)) {
    response.writeHead(302, {
      Location: `/development/${requestUrl.search}`,
      'Cache-Control': 'no-store',
    });
    response.end();
    return;
  }

  if (requestUrl.pathname.startsWith('/development/')) {
    const relativeUrlPath = requestUrl.pathname.slice('/development/'.length);
    const normalized = path.posix.normalize(`/${relativeUrlPath}`).replace(/^\/+/, '');
    const requestedPath = path.resolve(developmentDir, normalized);
    const withinDevelopment =
      requestedPath === developmentDir || requestedPath.startsWith(`${developmentDir}${path.sep}`);
    if (!withinDevelopment) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('403 Forbidden');
      return;
    }
    const extension = path.extname(requestedPath);
    sendFile(extension ? requestedPath : path.join(developmentDir, 'index.html'), response, {
      htmlNotFound: !extension,
      // The SPA's React tree owns its mobile navigation, including on desktop.
      loadMobileShell: false,
    });
    return;
  }
  const cleanPath =
    requestUrl.pathname.endsWith('/') && requestUrl.pathname !== '/'
      ? requestUrl.pathname.slice(0, -1)
      : requestUrl.pathname;

  if (htmlRedirects.has(cleanPath)) {
    const redirectUrl = new URL(
      request.url || '/',
      `http://${request.headers.host || `${host}:${port}`}`,
    );
    redirectUrl.pathname = htmlRedirects.get(cleanPath);
    response.writeHead(301, {
      Location: `${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`,
    });
    response.end();
    return;
  }

  const urlPath = cleanPath === '/' ? '/index.html' : pageRoutes.get(cleanPath) || cleanPath;
  // URL paths always use `/`, even when the static server is running on Windows.
  // Using path.normalize here turns `/vendor/...` into `\\vendor\\...`, which
  // prevents vendor requests from being recognized and makes every dependency 404.
  const normalizedPath = path.posix.normalize(urlPath).replace(/^(\.\.\/)+/, '');
  const isVendorRequest = normalizedPath.startsWith('/vendor/');
  const baseDir = isVendorRequest ? vendorDir : publicDir;
  const relativePath = isVendorRequest ? normalizedPath.slice('/vendor'.length) : normalizedPath;
  const filePath = path.join(baseDir, relativePath);
  const ext = path.extname(filePath).toLowerCase();
  const acceptsHtml = (request.headers.accept || '').includes('text/html');
  const htmlNotFound = !isVendorRequest && (acceptsHtml || !ext || ext === '.html');

  if (!filePath.startsWith(baseDir)) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('403 Forbidden');
    return;
  }

  sendFile(filePath, response, { htmlNotFound });
});

server.listen(port, host, () => {
  console.log(`FREE-BBS homepage running at http://${host}:${port}`);
});
