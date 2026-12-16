const crypto = require('node:crypto');
const { createPrivateObjectStore } = require('./private-object-store');

// Disk keys are exactly 32 hex characters. Keep both kinds in the existing
// CHAR(32) column and route reads and deletes independently of new writes.
const ossKey = /^oss1[0-9a-f]{28}$/;
const prefix = 'training/handouts/';
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest();

function roleCredentials(roleName) {
  const { default: Credential, Config } = require('@alicloud/credentials');
  return new Credential(
    new Config({
      type: 'ecs_ram_role',
      roleName,
      disableIMDSv1: true,
    }),
  );
}

function createHandoutStore(uploadDir, env = process.env, dependencies = {}) {
  const disk = createPrivateObjectStore(uploadDir);
  const driver = env.TRAINING_HANDOUT_STORAGE || 'local';
  const bucket = env.TRAINING_OSS_BUCKET;
  const region = env.TRAINING_OSS_REGION;
  if (!['local', 'oss'].includes(driver)) throw new Error('Invalid handout storage');
  if (driver === 'oss' || bucket) {
    if (
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket || '') ||
      !/^[a-z]{2}-[a-z0-9-]+$/.test(region || '')
    ) {
      throw new Error('Configure a private OSS bucket and a region such as cn-hangzhou');
    }
  }

  let credentials;
  async function client() {
    if (!bucket) throw new Error('Missing OSS configuration for this handout');
    credentials ??= dependencies.credentials || roleCredentials(env.TRAINING_OSS_ROLE);
    const { accessKeyId, accessKeySecret, securityToken } = await credentials.getCredential();
    if (!securityToken)
      throw Object.assign(new Error('Missing ECS RAM role token'), { code: 'OSS_MISSING_TOKEN' });
    const OSS = require('ali-oss');
    return new OSS({
      region: `oss-${region}`,
      bucket,
      internal: true,
      secure: true,
      authorizationV4: true,
      accessKeyId,
      accessKeySecret,
      stsToken: securityToken,
      // Each operation obtains current STS credentials from the cached provider.
      refreshSTSToken: () => credentials.getCredential(),
      urllib: dependencies.urllib,
    });
  }

  // The training router returns errors with an HTTP status to the browser.
  // Keep provider responses, request details and credentials out of that path.
  async function request(operation) {
    try {
      return await operation(await client());
    } catch (cause) {
      const error = new Error('Handout storage request failed');
      error.code = /^[a-zA-Z0-9_]{1,64}$/.test(cause?.code || '') ? cause.code : 'OSS_ERROR';
      throw error;
    }
  }

  async function put(bytes) {
    if (driver === 'local') return disk.put(bytes);
    const fileKey = `oss1${crypto.randomBytes(14).toString('hex')}`;
    await request((oss) =>
      oss.put(prefix + fileKey, bytes, {
        mime: 'application/pdf',
        headers: {
          'x-oss-forbid-overwrite': 'true',
          'x-oss-object-acl': 'private',
          'Cache-Control': 'private, no-store',
        },
      }),
    );
    return { fileKey, byteSize: bytes.length, sha256: digest(bytes) };
  }

  async function get(record, limit) {
    const { fileKey, byteSize, sha256 } = record;
    if (!ossKey.test(fileKey)) return disk.get(record, limit);
    if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > limit)
      throw new Error('Invalid object size');
    const { stream, res } = await request((oss) => oss.getStream(prefix + fileKey));
    try {
      if (res.status !== 200 || Number(res.headers['content-length']) !== byteSize)
        throw new Error('Invalid stored object size');
      const bytes = Buffer.alloc(byteSize);
      let offset = 0;
      for await (const chunk of stream) {
        if (offset + chunk.length > byteSize) throw new Error('Oversized stored object');
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== byteSize || !digest(bytes).equals(sha256))
        throw new Error('Object checksum mismatch');
      return bytes;
    } finally {
      stream.destroy();
    }
  }

  async function remove(key) {
    if (!ossKey.test(key)) return disk.remove(key);
    await request((oss) => oss.delete(prefix + key));
  }

  return { put, get, remove };
}

module.exports = { createHandoutStore };
