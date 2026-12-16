const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { randomBytes } = require('node:crypto');
const { cloudClient } = require('./icloud-dav');
const { registerCloud } = require('./icloud-calendar');

const auth = { email: 'test@example.org', password: 'demo-demo-demo-demo' };
const from = Date.parse('2026-12-14T16:00Z');
const to = from + 86400000;
const xml = (body) =>
  new Response(
    `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response>${body}</d:response></d:multistatus>`,
    { status: 207 },
  );
const sample = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:abc',
  'DTSTART;TZID=Asia/Shanghai:20261214T100000',
  'DTEND;TZID=Asia/Shanghai:20261214T110000',
  'RRULE:FREQ=DAILY;COUNT=5',
  'EXDATE;TZID=Asia/Shanghai:20261216T100000',
  'SUMMARY:private',
  'DESCRIPTION:hidden',
  'LOCATION:secret',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');
test('iCloud read discovers Apple hosts, expands recurrence, filters private fields and dates', async () => {
  const calls = [];
  const client = cloudClient(auth, async (url, init) => {
    calls.push([url, init.method]);
    assert.equal(init.redirect, 'manual');
    if (calls.length === 1)
      return xml(
        '<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>',
      );
    if (calls.length === 2)
      return xml(
        '<c:calendar-home-set><d:href>https://p11-caldav.icloud.com/123/calendars/</d:href></c:calendar-home-set>',
      );
    if (calls.length === 3)
      return xml(
        '<d:href>/123/calendars/work/</d:href><d:resourcetype><c:calendar/></d:resourcetype><d:displayname>work</d:displayname>',
      );
    assert.match(init.body, /start="20261214T160000Z"/);
    return xml(`<c:calendar-data>${sample}</c:calendar-data>`);
  });
  const list = await client.discover();
  assert.equal(list[0].name, 'work');
  const slots = await client.read(list, from, to + 86400000, {});
  assert.deepEqual(slots, [{ start: from + 36000000, end: from + 39600000, allDay: false }]);
  const titles = await client.read(list, from, to, { titles: true });
  assert.deepEqual(titles, [{ ...slots[0], title: 'private' }]);
  assert.deepEqual(calls[3], ['https://p11-caldav.icloud.com/123/calendars/work/', 'REPORT']);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ['PROPFIND', 'PROPFIND', 'PROPFIND', 'REPORT', 'REPORT'],
  );
  assert.deepEqual(await client.read(list, from, to, { locations: true }), [
    { ...slots[0], location: 'secret' },
  ]);
  assert.deepEqual(await client.read(list, from, to, { notes: true }), [
    { ...slots[0], note: 'hidden' },
  ]);
});
test('credentials never follow external redirects or untrusted discovery hrefs', async () => {
  for (const response of [
    new Response(null, { status: 302, headers: { location: 'https://example.org/' } }),
    xml(
      '<d:current-user-principal><d:href>https://caldav.icloud.com.example.org/</d:href></d:current-user-principal>',
    ),
  ]) {
    let calls = 0;
    await assert.rejects(
      cloudClient(auth, async () => {
        calls += 1;
        return response;
      }).discover(),
    );
    assert.equal(calls, 1);
  }
});
test('user consent pins the selected calendar, revision and model. Disconnect removes encrypted credentials', async (t) => {
  let row;
  const app = express();
  app.use(express.json());
  const pool = {
    async execute(sql, args) {
      if (sql.startsWith('SELECT')) return [args[0] === 1 && row ? [row] : []];
      if (sql.startsWith('DELETE')) row = undefined;
      else {
        const [revision, ciphertext, iv, authTag, uid] = args;
        assert.equal(uid, 1);
        row = { revision, ciphertext, iv, auth_tag: authTag };
      }
      return [{ affectedRows: 1 }];
    },
  };
  const calendars = [
    { id: 'a', name: 'Work', url: 'never-return' },
    { id: 'b', name: 'Home', url: 'hidden' },
  ];
  let reads = 0;
  registerCloud(app, {
    pool,
    encryptionKey: randomBytes(32),
    requireAuth: async (req, res) => {
      if (!req.get('Authorization')) {
        res.sendStatus(401);
        return null;
      }
      return { id: Number(req.get('Authorization')) };
    },
    client: (record) => ({
      discover: async () => calendars,
      read: async (selected, start, end, fields) => {
        reads += 1;
        assert.equal(record.password, auth.password);
        assert.deepEqual(selected, [calendars[0]]);
        assert.deepEqual(
          [start, end, fields],
          [from, to, { titles: false, locations: reads === 2, notes: false }],
        );
        return [
          {
            start,
            end,
            allDay: false,
            title: 'private',
            location: 'hall',
            note: 'private',
            attendees: ['private'],
          },
        ];
      },
    }),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => {
    server.once('listening', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}/icloud-calendar`;
  const call = (data, uid = '1') =>
    fetch(base, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: uid, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  assert.equal((await fetch(base)).status, 401);
  const setup = { action: 'connect', ...auth, ids: ['a'], titles: false, model: 'system' };
  assert.equal((await call(setup)).status, 400);
  assert.equal(row, undefined);
  const view = await (await call({ ...setup, consent: true })).json();
  assert.doesNotMatch(JSON.stringify(view), /never-return|hidden|demo|example/);
  assert.ok(!row.ciphertext.includes(auth.password));
  assert.deepEqual(await (await call(undefined, '2')).json(), { enabled: false });
  const read = { action: 'events', model: 'system', revision: view.revision, from, to };
  assert.equal((await call({ ...read, model: 'claude' })).status, 400);
  assert.equal((await call({ ...read, to: to + 100 * 86400000 })).status, 400);
  const limited = await call({ ...read, ids: ['b'], titles: true, locations: true, notes: true });
  assert.deepEqual(await limited.json(), { events: [{ start: from, end: to, allDay: false }] });
  assert.equal(reads, 1);
  const update = { ...setup, action: 'update', revision: view.revision, consent: true };
  assert.equal((await call({ ...update, locations: 'yes' })).status, 400);
  const next = await (await call({ ...update, locations: true })).json();
  assert.equal(next.locations, true);
  assert.equal(next.notes, false);
  assert.deepEqual(await (await call({ ...read, revision: next.revision })).json(), {
    events: [{ start: from, end: to, allDay: false, location: 'hall' }],
  });
  const revoked = await (await call({ ...update, revision: next.revision })).json();
  assert.equal((await call({ ...read, revision: next.revision })).status, 409);
  assert.deepEqual(await (await call({ ...read, revision: revoked.revision })).json(), {
    events: [{ start: from, end: to, allDay: false }],
  });
  assert.equal((await call(read)).status, 409);
  assert.equal((await call({ action: 'disconnect', revision: revoked.revision })).status, 200);
  assert.equal(row, undefined);
  assert.equal((await call({ ...read, revision: next.revision })).status, 409);
});
