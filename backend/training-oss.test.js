const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const assert = require('node:assert/strict');
const { createHandoutStore } = require('./training-oss');

const env = {
  TRAINING_HANDOUT_STORAGE: 'oss',
  TRAINING_OSS_BUCKET: 'handouts-fixture',
  TRAINING_OSS_REGION: 'cn-hangzhou',
};

function mockTransport() {
  const objects = new Map();
  const credentials = {
    getCredential: async () => ({
      accessKeyId: 'test-id',
      accessKeySecret: 'test-key',
      securityToken: 'test-session',
    }),
  };
  const urllib = {
    async request(url, { method, headers, content }) {
      const { origin, pathname } = new URL(url);
      assert.equal(origin, 'https://handouts-fixture.oss-cn-hangzhou-internal.aliyuncs.com');
      assert.match(pathname, /^\/training\/handouts\/oss1[0-9a-f]{28}$/);
      assert.match(headers.authorization, /^OSS4-HMAC-SHA256 /);
      assert.equal(headers['x-oss-security-token'], 'test-session');
      const key = path.basename(pathname);
      if (method === 'PUT') {
        assert.equal(headers['x-oss-object-acl'], 'private');
        assert.equal(headers['x-oss-forbid-overwrite'], 'true');
        assert.equal(headers['Content-Type'], 'application/pdf');
        objects.set(key, Buffer.from(content));
        return { status: 200, headers: {} };
      }
      if (method === 'DELETE') {
        assert.ok(objects.delete(key));
        return { status: 204, headers: {} };
      }
      assert.equal(method, 'GET');
      const body = objects.get(key);
      return {
        status: 200,
        headers: { 'content-length': String(body.length) },
        res: Readable.from([body.subarray(0, 1), body.subarray(1)]),
      };
    },
  };
  return { objects, credentials, urllib };
}

test('OSS SDK uses private signed requests and reads old disk objects after switching', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'handout-oss-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const deps = mockTransport();
  const disk = createHandoutStore(dir, {});
  const bytes = Buffer.from('%PDF-fixture');
  const local = await disk.put(bytes);
  const oss = createHandoutStore(dir, env, deps);
  assert.deepEqual(await oss.get(local, 100), bytes);
  const remote = await oss.put(bytes);
  assert.equal(remote.fileKey.length, 32);
  assert.deepEqual(await oss.get(remote, 100), bytes);
  const rollback = createHandoutStore(dir, { ...env, TRAINING_HANDOUT_STORAGE: 'local' }, deps);
  assert.deepEqual(await rollback.get(remote, 100), bytes);
  assert.match((await rollback.put(bytes)).fileKey, /^[0-9a-f]{32}$/);
  await oss.remove(local.fileKey);
  await rollback.remove(remote.fileKey);
  assert.equal(deps.objects.size, 0);
});

test('OSS rejects missing config, missing role token, invalid sizes and altered content', async () => {
  assert.throws(() => createHandoutStore('.', { TRAINING_HANDOUT_STORAGE: 'oss' }), /bucket/);
  const deps = mockTransport();
  const oss = createHandoutStore('.', env, deps);
  const record = await oss.put(Buffer.from('%PDF-fixture'));
  await assert.rejects(oss.get(record, 1), /size/);
  await assert.rejects(oss.get({ ...record, byteSize: 14 }, 100), /size/);
  await assert.rejects(oss.get({ ...record, fileKey: 'oss1../../outside' }, 100), /key/);
  deps.objects.get(record.fileKey)[0] = 0;
  await assert.rejects(oss.get(record, 100), /checksum/);
  deps.credentials.getCredential = async () => ({});
  await assert.rejects(oss.get(record, 100), { code: 'OSS_MISSING_TOKEN' });
  await assert.rejects(oss.put(Buffer.from('fixture')), { code: 'OSS_MISSING_TOKEN' });
});

test('OSS errors do not forward the provider response to course clients', async () => {
  const deps = mockTransport();
  deps.urllib.request = async () => ({
    status: 403,
    headers: {},
    data: Buffer.from(
      '<Error><Code>AccessDenied</Code><Message>private provider detail</Message></Error>',
    ),
  });
  const oss = createHandoutStore('.', env, deps);
  await assert.rejects(oss.put(Buffer.from('fixture')), (error) => {
    assert.equal(error.status, undefined);
    assert.equal(error.code, 'AccessDenied');
    assert.equal(error.message, 'Handout storage request failed');
    return true;
  });
});
