const { randomBytes } = require('node:crypto');
const { calendarFields, validFields, visibleEvent } = require('./calendar-fields');
const { encryptSecret, decryptSecret } = require('./system-settings');
const { cloudClient } = require('./icloud-dav');

const ICLOUD_TABLE = `CREATE TABLE IF NOT EXISTS workbench_icloud_calendars (
 user_id BIGINT NOT NULL PRIMARY KEY,
 revision CHAR(32) NOT NULL,
 ciphertext MEDIUMBLOB NOT NULL,
 iv BINARY(12) NOT NULL,
 auth_tag BINARY(16) NOT NULL,
 CONSTRAINT fk_workbench_icloud_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`;

function options(calendars) {
  return calendars.map(({ id, name }) => ({ id, name }));
}
function summary(record, revision) {
  return {
    enabled: true,
    revision,
    calendars: options(record.calendars),
    ids: record.ids,
    model: record.model,
    ...calendarFields(record),
  };
}
function registerCloud(router, { pool, requireAuth, encryptionKey, client = cloudClient }) {
  const attempts = new Map();
  const jobs = new Set();
  const conflict = (res) => res.status(409).json({ message: '日历授权已变化，请刷新重试。' });
  const invalid = (res) => res.status(400).json({ message: '请检查日历选择与授权范围。' });
  async function handle(req, res) {
    res.set('Cache-Control', 'private, no-store');
    let lock;
    try {
      const user = await requireAuth(req, res);
      if (!user) return;
      const uid = user.id;
      const body = req.method === 'POST' ? req.body || {} : { action: 'status' };
      const { action } = body;
      const load = async () => {
        const [rows] = await pool.execute(
          'SELECT revision,ciphertext,iv,auth_tag FROM workbench_icloud_calendars WHERE user_id=?',
          [uid],
        );
        return rows[0];
      };
      const row = await load();
      if (action === 'status' && !row) return res.json({ enabled: false });
      if (action !== 'status' && (row?.revision || null) !== (body.revision || null))
        return conflict(res);
      if (action === 'disconnect') {
        if (row)
          await pool.execute(
            'DELETE FROM workbench_icloud_calendars WHERE user_id=? AND revision=?',
            [uid, row.revision],
          );
        return res.json({ enabled: false });
      }
      const key = (revision) => `icloud-calendar-v1:${uid}:${revision}`;
      const saved = row ? JSON.parse(decryptSecret(row, encryptionKey, key(row.revision))) : null;
      if (action === 'status') return res.json(summary(saved, row.revision));
      if (!['discover', 'connect', 'update', 'events'].includes(action)) return invalid(res);
      const now = Date.now();
      for (const [id, entry] of attempts) if (entry.until < now) attempts.delete(id);
      const count = attempts.get(uid) || { until: now + 60000, total: 0, login: 0 };
      attempts.set(uid, count);
      count.total += 1;
      if (action === 'discover' || action === 'connect') count.login += 1;
      const job = `${uid}:${action}`;
      if (count.total > 60 || count.login > 8 || jobs.size >= 24 || jobs.has(job))
        return res.status(429).json({ message: '日历连接繁忙，请稍后重试。' });
      lock = job;
      jobs.add(job);
      if (action === 'events') {
        if (!saved || saved.model !== body.model) return invalid(res);
        const { from, to } = body;
        if (
          !Number.isSafeInteger(from) ||
          !Number.isSafeInteger(to) ||
          to <= from ||
          to - from > 93 * 86400000 ||
          from < Date.UTC(1900, 0, 1) ||
          to > Date.UTC(2200, 0, 1)
        )
          return invalid(res);
        const calendars = saved.calendars.filter((c) => saved.ids.includes(c.id));
        const events = await client(saved).read(calendars, from, to, calendarFields(saved));
        if ((await load())?.revision !== row.revision) return conflict(res);
        return res.json({ events: events.map((item) => visibleEvent(item, saved)) });
      }
      let record = saved;
      if (action === 'connect' || action === 'discover') {
        const { email, password } = body;
        if (
          saved ||
          typeof email !== 'string' ||
          email.length > 254 ||
          !/^[^\s:@]+@[^\s:@]+\.[^\s:@]+$/.test(email) ||
          typeof password !== 'string' ||
          !/^([a-z]{4}-){3}[a-z]{4}$/i.test(password)
        )
          return res
            .status(400)
            .json({ message: '请使用 Apple 账户邮箱和带连字符的 App 专用密码。' });
        const calendars = await client({ email, password }).discover();
        if (action === 'discover') return res.json({ calendars: options(calendars) });
        record = { email, password, calendars };
      }
      const { ids, model } = body;
      if (
        !record ||
        body.consent !== true ||
        !validFields(body) ||
        !['system', 'codex', 'claude', 'gemini'].includes(model) ||
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 12 ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => record.calendars.some((c) => c.id === id))
      )
        return invalid(res);
      const revision = randomBytes(16).toString('hex');
      const next = { ...record, ids, model, ...calendarFields(body) };
      const { ciphertext, iv, authTag } = encryptSecret(
        JSON.stringify(next),
        encryptionKey,
        key(revision),
      );
      const values = [revision, ciphertext, iv, authTag, uid];
      if (row) {
        const [result] = await pool.execute(
          'UPDATE workbench_icloud_calendars SET revision=?, ciphertext=?, iv=?, auth_tag=? WHERE user_id=? AND revision=?',
          [...values, row.revision],
        );
        if (!result.affectedRows) return conflict(res);
      } else {
        await pool.execute(
          'INSERT INTO workbench_icloud_calendars (revision,ciphertext,iv,auth_tag,user_id) VALUES (?,?,?,?,?)',
          values,
        );
      }
      return res.json(summary(next, revision));
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return conflict(res);
      if (err.denied)
        return res
          .status(403)
          .json({ message: 'iCloud 拒绝访问，请核对账户和 App 专用密码，必要时断开后重新连接。' });
      return res.status(503).json({ message: 'iCloud 日历暂时不可用，请稍后重试或缩短查询时段。' });
    } finally {
      if (lock) jobs.delete(lock);
    }
  }
  router.get('/icloud-calendar', handle);
  router.post('/icloud-calendar', handle);
}
module.exports = { ICLOUD_TABLE, registerCloud };
