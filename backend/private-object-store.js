const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest();

// Opaque identifiers only. Never use a display name, expose a URL, or share
// an object between records with independent deletion lifetimes.
function createPrivateObjectStore(uploadDir) {
  const directory = path.resolve(uploadDir, '.private-objects');

  async function filename(key) {
    if (typeof key !== 'string' || !/^[0-9a-f]{32}$/.test(key))
      throw new Error('Invalid object key');
    const stat = await fs.lstat(directory);
    // eslint-disable-next-line no-bitwise
    if (!stat.isDirectory() || (process.platform !== 'win32' && stat.mode & 0o077)) {
      throw new Error('Private storage must be a private directory');
    }
    return path.join(directory, key);
  }

  async function remove(key) {
    try {
      await fs.unlink(await filename(key));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async function put(bytes) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const fileKey = crypto.randomBytes(16).toString('hex');
    const file = await fs.open(await filename(fileKey), 'wx', 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      return { fileKey, byteSize: bytes.length, sha256: digest(bytes) };
    } catch (error) {
      await remove(fileKey);
      throw error;
    }
  }

  async function get({ fileKey, byteSize, sha256 }, limit) {
    if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > limit)
      throw new Error('Invalid object size');
    const target = await filename(fileKey);
    // eslint-disable-next-line no-bitwise
    const file = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== byteSize) throw new Error('Invalid stored object');
      const bytes = await file.readFile();
      if (bytes.length !== byteSize || !digest(bytes).equals(sha256))
        throw new Error('Object checksum mismatch');
      return bytes;
    } finally {
      await file.close();
    }
  }

  return { put, get, remove };
}

module.exports = { createPrivateObjectStore };
