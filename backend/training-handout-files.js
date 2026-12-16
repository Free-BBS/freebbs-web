const { MAX_PDF_BYTES } = require('./training-handouts');

function createHandoutFiles(store) {
  async function remove(key) {
    try {
      await store.remove(key);
    } catch (error) {
      console.error('Handout cleanup failed', key, error.code);
    }
  }

  async function save(pool, courseId, title, bytes) {
    if (!bytes.length || bytes.length > MAX_PDF_BYTES)
      throw Object.assign(new Error('压缩后讲义不能超过 50 MB'), { status: 413 });
    const { fileKey, byteSize, sha256 } = await store.put(bytes);
    let committing = false;
    let db;
    try {
      db = await pool.getConnection();
      await db.beginTransaction();
      const [result] = await db.execute(
        'INSERT INTO training_materials (course_id, title, kind) VALUES (?, ?, ?)',
        [courseId, title, 'pdf'],
      );
      await db.execute(
        'INSERT INTO training_handout_files (material_id, file_key, byte_size, sha256) VALUES (?, ?, ?, ?)',
        [result.insertId, fileKey, byteSize, sha256],
      );
      committing = true;
      await db.commit();
      return result.insertId;
    } catch (error) {
      // A lost connection during COMMIT may mean the reference is already durable.
      if (!committing) await remove(fileKey);
      else console.error('Check handout commit outcome', fileKey);
      await db?.rollback();
      throw error;
    } finally {
      db?.release();
    }
  }

  return { read: (record) => store.get(record, MAX_PDF_BYTES), save, remove };
}

module.exports = { createHandoutFiles };
