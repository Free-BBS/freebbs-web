const http = require('http');
const fs = require('fs');
const path = require('path');
const { sendStatic } = require('./static-response');
const { expandShellMarkers, preparePageShell } = require('./page-shell');
const { clientIpForBackend } = require('./proxy-client-ip');
const { servePausedCodeLab } = require('./code-lab-availability');
const { serveOrganizationShowcase } = require('./organization-showcase-static');
const { blockPrivateDevelopmentUploads } = require('./private-development-uploads');

const host = process.env.HOST || '127.0.0.1';
const port = process.env.PORT || 3000;
const publicDir = path.join(__dirname, 'public');
const vendorDir = path.join(__dirname, 'node_modules');
const developmentDir = path.join(__dirname, 'development', 'apps', 'web', 'dist');
// One table: each clean URL and the page file behind it. The first URL listed for a file is its
// canonical address; requests for the raw /<file>.html are redirected there.
const pages = [
  ['/about', '/pages/about.html'],
  ['/staff', '/pages/staff.html'],
  ['/laboratory', '/pages/laboratory.html'],
  ['/code-lab', '/pages/code-lab.html'],
  ['/pbl', '/pages/pbl.html'],
  ['/creative-workshop', '/pages/creative-workshop.html'],
  ['/search', '/pages/search.html'],
  ['/surveys', '/pages/surveys.html'],
  ['/system-settings/surveys', '/pages/system-settings-surveys.html'],
  ['/adminusers', '/pages/adminusers.html'],
  ['/aichat', '/pages/aichat.html'],
  ['/course', '/pages/course.html'],
  ['/course-map-editor', '/pages/course-map-editor.html'],
  ['/circuit', '/pages/circuit.html'],
  ['/circuits', '/pages/circuit.html'],
  ['/circuit-embed', '/pages/circuit-embed.html'],
  ['/circuit-challenge', '/pages/circuit-challenge.html'],
  ['/discussion', '/pages/discussion.html'],
  ['/moderation', '/pages/moderation.html'],
  ['/privacy', '/pages/privacy.html'],
  ['/publish', '/pages/publish.html'],
  ['/electromagnetic', '/pages/electromagnetic.html'],
  ['/inventory', '/pages/inventory.html'],
  ['/guide', '/pages/guide.html'],
  ['/tool-workshop', '/pages/tool-workshop.html'],
  ['/knowledge', '/pages/knowledge.html'],
  ['/markdown-editor', '/pages/markdown-editor.html'],
  ['/login', '/pages/login.html'],
  ['/profile', '/pages/profile.html'],
  ['/ranch', '/pages/ranch.html'],
  ['/ranch-dye', '/pages/ranch-dye.html'],
  ['/ranch-gallery', '/pages/ranch-gallery.html'],
  ['/register', '/pages/register.html'],
  ['/remake', '/pages/remake.html'],
  ['/settings', '/pages/settings.html'],
  ['/system-settings', '/pages/system-settings.html'],
  ['/system-settings/announcements', '/pages/system-settings-announcements.html'],
  ['/system-settings/rewards', '/pages/system-settings-rewards.html'],
  ['/system-settings/course-materials', '/pages/system-settings-course-materials.html'],
  ['/system-settings/model', '/pages/system-settings-model.html'],
  ['/system-settings/data-retention', '/pages/system-settings-data-retention.html'],
  ['/workbench', '/pages/workbench.html'],
  ['/training', '/pages/training.html'],
  ['/world', '/pages/world.html'],
];
const pageRoutes = new Map(pages);
// These two standalone HTML entries have always been served directly.
pageRoutes.set('/learning-policy-lab.html', '/pages/learning-policy-lab.html');
pageRoutes.set('/404.html', '/pages/404.html');
const htmlRedirects = new Map([['/index.html', '/']]);
for (const [route, file] of pages) {
  const alias = '/' + path.posix.basename(file);
  if (!htmlRedirects.has(alias)) htmlRedirects.set(alias, route);
}

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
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
  const filePath = path.join(publicDir, 'pages', '404.html');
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
    // The not-found page only takes the shared head; it has no site chrome of its own.
    response.end(expandShellMarkers(data.toString()));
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

    // Every page is assembled from the one shared shell definition in page-shell.js.
    sendStatic(response, ext === '.html' ? preparePageShell(data.toString()) : data, headers);
  });
}

const server = http.createServer((request, response) => {
  if (blockPrivateDevelopmentUploads(request, response)) return;
  const requestUrl = new URL(
    request.url || '/',
    `http://${request.headers.host || `${host}:${port}`}`,
  );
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

  const urlPath = cleanPath === '/' ? '/pages/index.html' : pageRoutes.get(cleanPath) || cleanPath;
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
