const test = require('node:test');
const assert = require('node:assert/strict');
const { target, install, guardPublisher, redirect } = require('./discussion-cutover');

test('only discussion pages transfer safe references', () => {
  const link = (path) => target(new URL(path, 'https://www.free-bbs.cn'));
  for (const path of ['/discussion', '/discussion.html', '/mobile/discussion.html', '/discussion/']) {
    assert.equal(
      link(`${path}?board=daily&post=p_1&comment=7&token=private`),
      'https://dev.free-bbs.cn/discussion?board=daily&post=p_1&comment=7',
    );
  }
  assert.equal(link('/discussion?board=//bad.site'), 'https://dev.free-bbs.cn/discussion');
  assert.equal(link('/course'), null);
});

test('stop old clients and queued publications before copying', async () => {
  let state;
  const db = {
    async execute() {
      if (!state) throw Object.assign(new Error(), { code: 'ER_NO_SUCH_TABLE' });
      return [state];
    },
  };
  let handler;
  install({ get() {}, use(paths, fn) { handler = fn; } }, db);
  const publish = guardPublisher(async () => 'published');
  const send = () => handler({ method: 'POST' }, { status: (code) => ({ json: () => code }) }, () => 200);
  assert.equal(await publish(db), 'published');
  assert.equal(await send(), 200);
  state = [];
  assert.equal(await send(), 503);
  await assert.rejects(publish(db), { status: 409 });
  state = [{ imported: 1 }];
  assert.equal(await send(), 410);
  await assert.rejects(publish(db), { status: 409 });
});

test('switch only after the import commits', async (t) => {
  let phase = 'legacy';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ phase }));
  const response = { writeHead(status) { this.status = status; }, end() {} };
  assert.equal(await redirect('https://dev.free-bbs.cn/discussion', response), false);
  phase = 'copying';
  await redirect('https://dev.free-bbs.cn/discussion', response);
  assert.equal(response.status, 503);
  phase = 'ready';
  await redirect('https://dev.free-bbs.cn/discussion', response);
  assert.equal(response.status, 302);
});

test('published images use current visibility and never fall back to stale posts', async () => {
  const { attachmentAccess } = require('./discussion-cutover');
  const db = (links) => ({
    async execute(sql) {
      return sql.includes('max_forum_state') ? [[{ imported: 1 }]] : [links];
    },
  });
  const image = { id: 'image', published_id: 7 };
  assert.equal(await attachmentAccess(db([]), image, 1), false);
  assert.equal(await attachmentAccess(db([]), { id: 'draft' }, 1), null);
  assert.equal(await attachmentAccess(db([{ visible: 0 }]), image, null), false);
  assert.equal(await attachmentAccess(db([{ visible: 1 }]), image, 1), true);
});
