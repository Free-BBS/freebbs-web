const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { registerCalendar, renderCalendar } = require('./calendar-subscription');

const sample = {
  publicId: 'private_reference',
  title: '中文'.repeat(32) + ';a,b\r\nBEGIN:VEVENT',
  description: 'private_note',
  startAt: '2026-12-14T16:00:00Z',
  endAt: '2026-12-15T16:00:00Z',
  allDay: true,
};
test('calendar folds UTF-8, escapes titles, keeps Shanghai all-day dates and omits private fields', () => {
  const ics = renderCalendar([sample], Date.now());
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  assert.equal(ics.split('\r\nBEGIN:VEVENT').length, 2);
  assert.ok(ics.replaceAll('\r\n ', '').includes('\\;a\\,b\\nBEGIN:VEVENT'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261215\r\nDTEND;VALUE=DATE:20261216'));
  assert.ok(!ics.includes('private_'));
});
test('only authenticated owner manages hashed read-only links, rotation and revocation invalidate old links', async (t) => {
  const app = express();
  app.use(express.json());
  let stored;
  registerCalendar(app, {
    pool: {
      async execute(sql, [value, hash]) {
        if (sql.startsWith('INSERT')) stored = hash;
        if (sql.startsWith('DELETE')) stored = null;
        if (sql.startsWith('SELECT user_id'))
          return [stored?.equals(value) ? [{ user_id: 42 }] : []];
        assert.equal(value, 42);
        return [stored ? [{}] : []];
      },
    },
    requireAuth: async (req, res) => {
      if (!req.get('Authorization')) {
        res.sendStatus(401);
        return null;
      }
      return { id: 42 };
    },
    checkCalendarConsent: async (id) => assert.equal(id, 42),
    readEvents: async (id) => {
      assert.equal(id, 42);
      return [sample];
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/calendar-subscription';
  const manage = (action, consent = true) =>
    fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, consent, userId: 9 }),
    });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await manage('create', false)).status, 400);
  async function issue() {
    const { token } = await (await manage('create')).json();
    assert.equal(stored.length, 32);
    assert.notEqual(stored.toString('base64url'), token);
    return base + '/calendar-feed/' + token + '.ics';
  }
  const link = await issue();
  const response = await fetch(link);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/calendar/);
  const replacement = await issue();
  assert.equal((await fetch(link)).status, 404);
  await manage('revoke');
  assert.equal((await fetch(replacement)).status, 404);
});
