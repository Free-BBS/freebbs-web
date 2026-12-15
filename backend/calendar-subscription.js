const { createHash, randomBytes } = require('node:crypto');

const CALENDAR_SUBSCRIPTIONS = `CREATE TABLE IF NOT EXISTS workbench_calendar_subscriptions (
 user_id BIGINT NOT NULL PRIMARY KEY,
 token_hash BINARY(32) NOT NULL UNIQUE,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT fk_calendar_subscriber FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`;
const digest = (value) => createHash('sha256').update(value).digest();
const day = 86400000;
const stamp = (value) =>
  new Date(value)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const localDate = (value) => stamp(new Date(value).getTime() + 8 * 3600000).slice(0, 8);

function escapeText(text) {
  return String(text)
    .replaceAll('\\', '\\\\')
    .replace(/\r\n|[\r\n]/g, '\\n')
    .replace(/[,;]/g, '\\$&');
}

// RFC 5545 folds on octets, without splitting a UTF-8 code point.
function fold(line) {
  let length = 0;
  let result = '';
  for (const ch of line) {
    const width = Buffer.byteLength(ch);
    if (length + width > 75) {
      result += '\r\n ';
      length = 1;
    }
    result += ch;
    length += width;
  }
  return result;
}

function renderCalendar(events, now) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FREE-BBS//Max Calendar//ZH',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:FREE-BBS 日程',
    'X-WR-TIMEZONE:Asia/Shanghai',
  ];
  for (const event of events) {
    const start = new Date(event.startAt);
    const end = new Date(event.endAt);
    if (!event.publicId || !Number.isFinite(start.getTime()) || !(end > start)) continue;
    const uid = digest(event.publicId).toString('hex');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@free-bbs.cn`,
      `DTSTAMP:${stamp(event.updatedAt || now)}`,
    );
    if (event.allDay) {
      const last = localDate(end.getTime() - 1 + day);
      lines.push('DTSTART;VALUE=DATE:' + localDate(start), 'DTEND;VALUE=DATE:' + last);
    } else lines.push('DTSTART:' + stamp(start), 'DTEND:' + stamp(end));
    lines.push('SUMMARY:' + escapeText(event.title));
    if (event.kind === 'course' && event.sourceType === 'network_classroom' && event.description)
      lines.push('LOCATION:' + escapeText(event.description));
    lines.push('CLASS:PRIVATE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function registerCalendar(router, { pool, requireAuth, checkCalendarConsent, readEvents }) {
  async function manage(req, res) {
    res.set('Cache-Control', 'private, no-store');
    try {
      const user = await requireAuth(req, res);
      if (!user) return;
      if (req.method === 'GET' || req.method === 'HEAD') {
        const [rows] = await pool.execute(
          'SELECT created_at FROM workbench_calendar_subscriptions WHERE user_id=?',
          [user.id],
        );
        return res.json({ enabled: rows.length > 0 });
      }
      if (req.body?.action === 'revoke') {
        await pool.execute('DELETE FROM workbench_calendar_subscriptions WHERE user_id=?', [
          user.id,
        ]);
        return res.json({ enabled: false });
      }
      if (req.body?.action !== 'create' || req.body?.consent !== true)
        return res.status(400).json({ message: '请确认创建只读日历订阅' });
      const token = randomBytes(32).toString('base64url');
      const hash = digest(token);
      await pool.execute(
        `INSERT INTO workbench_calendar_subscriptions (user_id,token_hash) VALUES (?,?)
       ON DUPLICATE KEY UPDATE token_hash=?,created_at=CURRENT_TIMESTAMP`,
        [user.id, hash, hash],
      );
      return res.json({ enabled: true, token });
    } catch {
      return res.status(503).json({ message: '无法管理日历订阅，请稍后重试' });
    }
  }
  router.get('/calendar-subscription', manage);
  router.post('/calendar-subscription', manage);
  router.get('/calendar-feed/:token.ics', async (req, res) => {
    res.removeHeader('Access-Control-Allow-Origin');
    res.set({
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    });
    const token = req.params.token;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return res.sendStatus(404);
    try {
      const [rows] = await pool.execute(
        'SELECT user_id FROM workbench_calendar_subscriptions WHERE token_hash=?',
        [digest(token)],
      );
      if (!rows.length) return res.sendStatus(404);
      const id = rows[0].user_id;
      await checkCalendarConsent(id);
      const now = Date.now();
      const events = await readEvents(id, {
        start: new Date(now - 30 * day),
        end: new Date(now + 180 * day),
      });
      return res
        .set('Content-Type', 'text/calendar; charset=utf-8')
        .send(renderCalendar(events, now));
    } catch {
      return res.sendStatus(503);
    }
  });
}
module.exports = { CALENDAR_SUBSCRIPTIONS, registerCalendar, renderCalendar };
