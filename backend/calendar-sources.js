const { randomBytes } = require('node:crypto');
const { calendarFields, validFields, visibleEvent } = require('./calendar-fields');
const { encryptSecret, decryptSecret } = require('./system-settings');
const { start, exchange, calendarsAPI } = require('./calendar-oauth');
const { parseEvents } = require('./icloud-dav');
const { loadFeed } = require('./calendar-feed-reader');

const CALENDAR_SOURCES = `CREATE TABLE IF NOT EXISTS workbench_calendar_sources (
 user_id BIGINT NOT NULL,
 provider VARCHAR(16) NOT NULL,
 revision CHAR(32) NOT NULL,
 ciphertext MEDIUMBLOB NOT NULL,
 iv BINARY(12) NOT NULL,
 auth_tag BINARY(16) NOT NULL,
 PRIMARY KEY (user_id,provider),
 CONSTRAINT fk_calendar_source_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`;
const providers = ['google', 'outlook'];
const day = 86400000;
const names = (calendars) => calendars?.map(({ id, name }) => ({ id, name }));
const visible = ({ provider, revision, model, mode, calendars, ids, range, ...record }) => ({
  provider,
  revision,
  model,
  ...calendarFields(record),
  mode,
  calendars: names(calendars),
  ids,
  range,
});
function registerSources(router, { pool, requireAuth, encryptionKey, request = fetch }) {
  const pending = new Map();
  const limits = new Map();
  const working = new Set();
  const invalid = (res) => res.status(400).json({ message: '请检查日历来源和授权范围。' });
  const stale = (res) => res.status(409).json({ message: '日历授权已变化，请刷新重试。' });
  const appKey = (provider) => `max_calendar_oauth_${provider}`;
  async function application(provider) {
    const [rows] = await pool.execute(
      'SELECT ciphertext,iv,auth_tag FROM system_secret_settings WHERE setting_key=?',
      [appKey(provider)],
    );
    return rows[0] ? JSON.parse(decryptSecret(rows[0], encryptionKey, appKey(provider))) : null;
  }
  async function handle(req, res) {
    res.set('Cache-Control', 'private, no-store');
    let lock;
    try {
      const user = await requireAuth(req, res);
      if (!user) return;
      const uid = user.id;
      const key = (p, revision) => `calendar-source:${uid}:${p}:${revision}`;
      const decode = (row) => ({
        ...JSON.parse(decryptSecret(row, encryptionKey, key(row.provider, row.revision))),
        provider: row.provider,
        revision: row.revision,
      });
      if (req.method !== 'POST') {
        const [rows] = await pool.execute(
          'SELECT provider,revision,ciphertext,iv,auth_tag FROM workbench_calendar_sources WHERE user_id=?',
          [uid],
        );
        const [apps] = await pool.execute(
          'SELECT setting_key FROM system_secret_settings WHERE setting_key IN (?,?)',
          providers.map(appKey),
        );
        return res.json({
          connections: rows.map((row) => visible(decode(row))),
          available: providers.filter((p) => apps.some((a) => a.setting_key === appKey(p))),
        });
      }
      const b = req.body || {};
      const { provider, action, model, revision, mode } = b;
      const oauth = providers.includes(provider);
      if (!oauth && provider !== 'huawei' && provider !== 'other') return invalid(res);
      if (action === 'configure') {
        if (!user.is_admin) return res.status(403).json({ message: '需要管理员权限' });
        if (
          !oauth ||
          typeof b.clientId !== 'string' ||
          !/^[-.a-zA-Z0-9_]{8,256}$/.test(b.clientId) ||
          typeof b.secret !== 'string' ||
          b.secret.length > 4096 ||
          b.secret.length < 8 ||
          b.consent !== true
        )
          return invalid(res);
        const { ciphertext, iv, authTag } = encryptSecret(
          JSON.stringify({ clientId: b.clientId, secret: b.secret }),
          encryptionKey,
          appKey(provider),
        );
        await pool.execute(
          `INSERT INTO system_secret_settings(setting_key,ciphertext,iv,auth_tag,updated_by)
        VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE ciphertext=VALUES(ciphertext),iv=VALUES(iv),auth_tag=VALUES(auth_tag),updated_by=VALUES(updated_by)`,
          [appKey(provider), ciphertext, iv, authTag, uid],
        );
        return res.json({ configured: true });
      }
      if (!['events', 'begin', 'finish', 'connect', 'disconnect', 'update'].includes(action))
        return invalid(res);
      const now = Date.now();
      for (const [id, entry] of pending) if (entry.until <= now) pending.delete(id);
      for (const [id, entry] of limits) if (entry.until <= now) limits.delete(id);
      const id = `${uid}:${provider}`;
      const count = limits.get(uid) || { calls: 0, until: now + 60000 };
      count.calls += 1;
      limits.set(uid, count);
      const busyKey = `${id}:${action}`;
      if (count.calls > 100 || working.size >= 30 || working.has(busyKey))
        return res.status(429).json({ message: '读取繁忙，请稍后重试。' });
      lock = busyKey;
      working.add(lock);
      const load = async () => {
        const [rows] = await pool.execute(
          'SELECT provider,revision,ciphertext,iv,auth_tag FROM workbench_calendar_sources WHERE user_id=? AND provider=?',
          [uid, provider],
        );
        return rows[0];
      };
      const row = await load();
      if ((row?.revision ?? null) !== (revision ?? null)) return stale(res);
      if (action === 'disconnect') {
        pending.delete(id);
        if (row) {
          const [result] = await pool.execute(
            'DELETE FROM workbench_calendar_sources WHERE user_id=? AND provider=? AND revision=?',
            [uid, provider, revision],
          );
          if (!result.affectedRows) return stale(res);
        }
        return res.json({ disconnected: true });
      }
      const store = async (record, version) => {
        const { ciphertext, iv, authTag } = encryptSecret(
          JSON.stringify(record),
          encryptionKey,
          key(provider, version),
        );
        const args = [version, ciphertext, iv, authTag, uid, provider];
        if (row) {
          const [result] = await pool.execute(
            'UPDATE workbench_calendar_sources SET revision=?,ciphertext=?,iv=?,auth_tag=? WHERE user_id=? AND provider=? AND revision=? AND iv=?',
            [...args, revision, row.iv],
          );
          return Boolean(result.affectedRows);
        }
        await pool.execute(
          'INSERT INTO workbench_calendar_sources (revision,ciphertext,iv,auth_tag,user_id,provider) VALUES (?,?,?,?,?,?)',
          args,
        );
        return true;
      };
      if (action === 'begin' || action === 'finish') {
        if (!oauth || row) return invalid(res);
        const app = await application(provider);
        if (!app) return res.status(503).json({ message: '管理员尚未配置此登录方式。' });
        if (action === 'begin') {
          const { link, state, verifier } = start(provider, app);
          pending.set(id, { state, verifier, until: now + 600000 });
          return res.json({ link, state });
        }
        const item = pending.get(id);
        if (
          !item?.verifier ||
          item.state !== b.state ||
          typeof b.code !== 'string' ||
          !b.code ||
          b.code.length > 8192
        )
          return invalid(res);
        pending.delete(id);
        const { access, refresh } = await exchange(
          provider,
          app,
          { code: b.code, code_verifier: item.verifier },
          request,
        );
        const calendars = await calendarsAPI(provider, access, request).list();
        if (!calendars.length) throw Error();
        pending.set(id, { state: item.state, calendars, refresh, until: now + 600000 });
        return res.json({ calendars: names(calendars) });
      }
      const saved = row ? decode(row) : null;
      if (action === 'events') {
        const { from, to } = b;
        if (
          !saved ||
          model !== saved.model ||
          !Number.isSafeInteger(from) ||
          !Number.isSafeInteger(to) ||
          to <= from ||
          to - from > 93 * day ||
          from < Date.UTC(1900, 0, 1) ||
          to > Date.UTC(2200, 0, 1)
        )
          return invalid(res);
        const fields = calendarFields(saved);
        let events;
        if (saved.mode === 'link')
          events = await loadFeed(provider, saved.link, from, to, fields, request);
        else if (saved.mode === 'file') {
          if (from < saved.range.from || to > saved.range.to)
            return res.status(422).json({ message: '超出导入日期范围，请更新日历文件。' });
          events = saved.events.filter((event) => event.start < to && event.end > from);
        } else {
          const app = await application(provider);
          const { access, refresh } = await exchange(
            provider,
            app,
            { refresh_token: saved.refresh },
            request,
          );
          if (refresh !== saved.refresh && !(await store({ ...saved, refresh }, revision)))
            return stale(res);
          events = await calendarsAPI(provider, access, request).events(
            saved.calendars.filter((c) => saved.ids.includes(c.id)),
            from,
            to,
            fields,
          );
        }
        if ((await load())?.revision !== revision) return stale(res);
        return res.json({ events: events.map((item) => visibleEvent(item, fields)) });
      }
      if (
        b.consent !== true ||
        !validFields(b) ||
        (provider === 'outlook' && mode === 'oauth' && b.notes === true) ||
        !['system', 'codex', 'claude', 'gemini'].includes(model)
      )
        return invalid(res);
      const fields = calendarFields(b);
      const next = { provider, model, ...fields, mode };
      if (action === 'update' && (!saved || mode !== saved.mode)) return invalid(res);
      if (mode === 'oauth' && oauth) {
        const item = saved || pending.get(id);
        if (
          !item?.refresh ||
          (!saved && item.state !== b.state) ||
          !Array.isArray(b.ids) ||
          !b.ids.length ||
          b.ids.length > 12 ||
          new Set(b.ids).size !== b.ids.length ||
          !b.ids.every((cid) => item.calendars.some((c) => c.id === cid))
        )
          return invalid(res);
        Object.assign(next, { calendars: item.calendars, refresh: item.refresh, ids: b.ids });
      } else if (mode === 'link' && oauth) {
        const link = b.link || saved?.link;
        if (typeof link !== 'string' || link.length > 4096) return invalid(res);
        if (link !== saved?.link) await loadFeed(provider, link, now, now + day, {}, request);
        next.link = link;
      } else if (mode === 'file') {
        if (
          !Array.isArray(b.files) ||
          !b.files.length ||
          b.files.length > 16 ||
          b.files.some((f) => typeof f !== 'string') ||
          Buffer.byteLength(JSON.stringify(b.files)) > 750000
        )
          return invalid(res);
        const today = Math.floor(now / day) * day;
        next.range = { from: today - 31 * day, to: today + 366 * day };
        next.events = await parseEvents(b.files, next.range.from, next.range.to, fields);
        if (!next.events.length)
          return res.status(422).json({ message: '没有找到过去 30 天到未来一年内的有效日程。' });
      } else return invalid(res);
      const version = randomBytes(16).toString('hex');
      if (!(await store(next, version))) return stale(res);
      pending.delete(id);
      return res.json(visible({ ...next, revision: version }));
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') return stale(res);
      return res.status(503).json({
        message: error.expired
          ? '授权失效或权限不足，请重新连接。'
          : '无法读取此日历，请检查授权、订阅地址或文件后重试。',
      });
    } finally {
      if (lock) working.delete(lock);
    }
  }
  router.get('/calendar-sources', handle);
  router.post('/calendar-sources', handle);
}
module.exports = { CALENDAR_SOURCES, registerSources };
