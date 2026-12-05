(function exposeApi(root) {
  function getApiBase(scope = root) {
    if (scope.FREEBBS_API_BASE) return String(scope.FREEBBS_API_BASE).replace(/\/$/, '');
    if (scope.location?.protocol === 'file:') return 'http://127.0.0.1:3001/api';
    return `${scope.location?.origin || ''}/api`;
  }

  function getApiRoot(scope = root) {
    return getApiBase(scope).replace(/\/api$/, '');
  }

  // Auth pages send anonymous requests. The app supplies its current token per call.
  async function callApi(path, options, { apiBase, token, onPayload, runtime } = {}) {
    const isCampusConnector =
      path === '/workbench/connectors/tsinghua' ||
      path.startsWith('/workbench/connectors/tsinghua/');
    const url = `${apiBase ?? getApiBase()}${path}`;
    const init = {
      ...(isCampusConnector ? { credentials: 'include' } : {}),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options?.headers,
      },
      ...options,
    };
    const read = async (response) => ({
      response,
      payload: await response.json().catch(() => ({})),
    });
    const { response, payload } = runtime
      ? await runtime.request(url, init, read)
      : await read(await fetch(url, init));
    onPayload?.(payload);
    const circuitFailure =
      ['/ai/circuit/chat', '/ai/circuit/recognize'].includes(path) && payload.ok === false;
    if (!response.ok || circuitFailure) {
      const status =
        circuitFailure &&
        Number.isInteger(payload.status) &&
        payload.status >= 400 &&
        payload.status <= 599
          ? payload.status
          : response.status;
      const fallback =
        {
          401: '登录已失效，请重新登录。',
          403: '请求被拒绝，请检查当前账号权限。',
          413: '请求内容过大，请缩小电路或问题范围后重试。',
          429: '请求过于频繁，请稍后重试。',
          502: '服务连接失败，请稍后重试。',
          503: '服务暂时不可用，请稍后重试。',
          504: '服务器等待回答超时，请重试。',
        }[status] || `请求失败（HTTP ${status}）。`;
      const message =
        typeof payload.message === 'string' && payload.message.trim() ? payload.message : fallback;
      const detail = typeof payload.detail === 'string' ? payload.detail : '';
      const error = new Error(detail ? `${message}：${detail}` : message);
      error.status = status;
      const validCode = (value) =>
        typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value);
      error.code = validCode(payload.code) ? payload.code : 'request_failed';
      error.stage = validCode(payload.stage) ? payload.stage : '';
      throw error;
    }
    return payload;
  }

  const api = Object.freeze({
    TOKEN_KEY: 'free_bbs_auth_token',
    getApiBase,
    getApiRoot,
    callApi,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FreeBbsApi = api;
})(globalThis);
