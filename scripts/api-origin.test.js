const assert = require('node:assert/strict');
const test = require('node:test');
const { getApiBase, getApiRoot } = require('../public/shared/api');

test('browser API requests stay on the page origin, including forwarded local ports', () => {
  for (const origin of [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3100',
    'https://free-bbs.cn',
  ]) {
    const scope = { location: new URL(origin) };
    assert.equal(getApiBase(scope), `${origin}/api`);
    assert.equal(getApiRoot(scope), origin);
  }
  assert.equal(getApiBase({ location: { protocol: 'file:' } }), 'http://127.0.0.1:3001/api');
  assert.equal(getApiBase({ FREEBBS_API_BASE: '/test-api/' }), '/test-api');
  assert.equal(getApiRoot({ FREEBBS_API_BASE: '/api' }), '');
});
