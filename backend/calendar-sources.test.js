const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const express = require('express');
const { calendarsAPI, start, exchange } = require('./calendar-oauth');
const { loadFeed } = require('./calendar-feed-reader');
const { registerSources } = require('./calendar-sources');

const from = Date.parse('2026-12-15T00:00:00Z');
const to = from + 86400000;
const ics = (date) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:meeting\r\nDTSTART:${date}T080000Z\r\nDTEND:${date}T090000Z\r\nLOCATION:hall\r\nSUMMARY:local\r\nDESCRIPTION:hidden\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
test('provider authorization uses PKCE, fixed redirect, offline read only access and rotating refresh tokens', async () => {
  for (const provider of ['google', 'outlook']) {
    const app = { clientId: 'example', secret: 'private' };
    const { link, state, verifier } = start(provider, app);
    const parsed = new URL(link);
    assert.equal(parsed.searchParams.get('state'), state);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(
      parsed.searchParams.get('redirect_uri'),
      'https://dev.free-bbs.cn/calendar-callback.html',
    );
    assert.doesNotMatch(link, /private|write/i);
    const response = await exchange(
      provider,
      app,
      { code: 'test', code_verifier: verifier },
      async (url, init) => {
        assert.equal(init.body.get('code_verifier'), verifier);
        assert.equal(init.redirect, 'error');
        return Response.json({ access_token: 'access', refresh_token: 'rotated' });
      },
    );
    assert.equal(response.refresh, 'rotated');
  }
});
test('Google and Microsoft query only selected calendars, omit titles under busy grants and honor free/cancelled records', async () => {
  for (const provider of ['google', 'outlook']) {
    const google = provider === 'google';
    let details = false;
    const api = calendarsAPI(provider, 'token', async (address, init) => {
      assert.equal(init.headers.Authorization, 'Bearer token');
      assert.equal(init.redirect, 'error');
      const url = new URL(address);
      if (url.pathname.endsWith(google ? 'calendarList' : 'calendars')) {
        const calendars = [{ id: 'work@school', summary: 'work', name: 'work' }];
        return Response.json(google ? { items: calendars } : { value: calendars });
      }
      assert.ok(url.pathname.includes('work%40school'));
      if (details) {
        assert.match(url.search, /location/);
        assert.doesNotMatch(url.search, /summary|subject|body/);
        if (google) assert.match(url.search, /description/);
      } else assert.doesNotMatch(url.search, /summary|subject|location|description/);
      const dateTime = (ms) => ({
        dateTime: new Date(ms).toISOString().replace(google ? /never/ : /Z$/, ''),
      });
      const event = {
        start: dateTime(from),
        end: dateTime(from + 3600000),
        subject: 'hidden',
        summary: 'hidden',
        description: 'hidden',
        location: google ? 'hall' : { displayName: 'hall' },
      };
      const records = [
        event,
        { ...event, isCancelled: true, status: 'cancelled' },
        { ...event, showAs: 'free', transparency: 'transparent' },
      ];
      return Response.json(google ? { items: records } : { value: records });
    });
    const list = await api.list();
    assert.equal(list[0].name, 'work');
    assert.deepEqual(await api.events(list, from, to, {}), [
      { start: from, end: from + 3600000, allDay: false },
    ]);
    details = true;
    assert.deepEqual(await api.events(list, from, to, { locations: true, notes: google }), [
      {
        start: from,
        end: from + 3600000,
        allDay: false,
        location: 'hall',
        ...(google ? { note: 'hidden' } : {}),
      },
    ]);
  }
});
test('subscription reader checks host, path and redirect policy; user links stay in their source', async () => {
  let calls = 0;
  const request = async (url, init) => {
    calls += 1;
    assert.equal(init.redirect, 'error');
    return new Response(ics('20261215'));
  };
  await assert.rejects(
    loadFeed('google', 'https://example.org/calendar/ical/x.ics', from, to, false, request),
  );
  await assert.rejects(
    loadFeed('outlook', 'https://outlook.office.com/other.ics', from, to, false, request),
  );
  const events = await loadFeed(
    'google',
    'https://calendar.google.com/calendar/ical/name/private-X/basic.ics',
    from,
    to,
    false,
    request,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].title, undefined);
  assert.equal(calls, 1);
});
test('Huawei file import keeps encrypted allowed slots only and disconnect invalidates revisions', async (t) => {
  let saved;
  const pool = {
    async execute(sql, args) {
      if (sql.startsWith('SELECT')) return [saved ? [saved] : []];
      if (sql.startsWith('DELETE')) saved = undefined;
      else {
        const [revision, ciphertext, iv, authTag, userId, provider] = args;
        assert.equal(userId, 4);
        saved = { revision, ciphertext, iv, auth_tag: authTag, provider };
      }
      return [{ affectedRows: 1 }];
    },
  };
  const app = express();
  app.use(express.json());
  registerSources(app, {
    pool,
    encryptionKey: randomBytes(32),
    requireAuth: async () => ({ id: 4 }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => {
    server.once('listening', resolve);
  });
  const call = (body) =>
    fetch(`http://127.0.0.1:${server.address().port}/calendar-sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'huawei', model: 'system', ...body }),
    });
  assert.equal((await call({ provider: 'google', action: 'configure' })).status, 403);
  const date = new Date().toISOString().slice(0, 10);
  const lower = Date.parse(date);
  const setup = {
    action: 'connect',
    mode: 'file',
    files: [ics(date.replaceAll('-', ''))],
    titles: true,
    locations: true,
  };
  assert.equal((await call(setup)).status, 400);
  const result = await (await call({ ...setup, consent: true })).json();
  assert.ok(result.revision);
  assert.equal(saved.ciphertext.includes('local'), false);
  const query = { action: 'events', revision: result.revision, from: lower, to: lower + 86400000 };
  assert.equal((await call({ ...query, model: 'claude' })).status, 400);
  const data = await (await call(query)).json();
  assert.equal(data.events[0].title, 'local');
  assert.equal(data.events[0].location, 'hall');
  assert.doesNotMatch(JSON.stringify(data), /hidden/);
  await call({ action: 'disconnect', revision: result.revision });
  assert.equal((await call(query)).status, 409);
});
