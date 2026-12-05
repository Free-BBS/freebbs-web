// Retired WASM compiler assets stay closed; the current lab uses /features/labs/language-lab.js and an isolated server runtime.
const path = require('node:path');

function servePausedCodeLab(request, response, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const normalized = path.posix.normalize(decoded.replace(/\\/g, '/')).toLowerCase();
  const paused =
    /^\/code-lab(?:-worker)?\.(?:js|css)\/?$/.test(normalized) ||
    /^\/code-lab-assets(?:\/|$)/.test(normalized) ||
    /^\/vendor\/(?:@live-codes\/clang-wasm|@wasm-idle\/llvm-core)(?:\/|$)/.test(normalized);
  if (!paused) return false;
  response.writeHead(410, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(
    request.method === 'HEAD' ? undefined : '旧版编译资源已停用，请打开 /code-lab 使用代码实验室',
  );
  return true;
}

module.exports = { servePausedCodeLab };
