const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const nodemailer = require('nodemailer');
const { createMailSettingsStore } = require('./mail-settings');
const { sendVerificationCode } = require('./mailer');
const { createNotificationEmailSender } = require('./notifications');
const { decryptSecret } = require('./system-settings');

function fixture() {
  const builtin = (email) => ({
    host: 'smtp.example.test',
    port: 465,
    user: email,
    from: email,
    pass: 'env-secret',
  });
  const config = {
    settingsEncryptionKey: randomBytes(32).toString('hex'),
    mail: builtin('main@example.test'),
    verificationFallback: builtin('codes@example.test'),
  };
  let row;
  const pool = {
    async execute(sql, parameters) {
      if (sql.startsWith('SELECT')) return [row ? [row] : []];
      const [ciphertext, iv, authTag] = parameters;
      row = { ciphertext, iv, authTag };
      return [{ affectedRows: 1 }];
    },
  };
  const store = createMailSettingsStore({ pool, config });
  const custom = {
    enabled: true,
    host: 'smtp.163.com',
    port: 465,
    email: 'third@example.test',
    pass: 'only-for-test',
    purposes: ['register', 'weekly_digest'],
  };
  return {
    store,
    custom,
    raw: () => decryptSecret(row, config.settingsEncryptionKey, 'smtp_accounts_v1'),
  };
}

test('mail settings preserve environment credentials and require a new secret when retargeting', async () => {
  const { store, custom, raw } = fixture();
  const initial = await store.read();
  const first = await store.save({ ...initial, accounts: [custom, ...initial.accounts] }, 1);
  assert.ok(!JSON.stringify(first).includes(custom.pass));
  assert.ok(!raw().includes('env-secret'));
  assert.ok(raw().includes(custom.pass));
  const [account, ...rest] = first.accounts;
  const change = (attrs) =>
    store.save({ ...first, accounts: [{ ...account, ...attrs }, ...rest] }, 1);
  for (const input of [
    { host: 'localhost' },
    { port: 25 },
    { purposes: ['unknown'] },
    { email: 'main@example.test', pass: 'abc' },
    { host: 'smtp.qq.com' },
    { email: 'other@example.test' },
  ]) {
    await assert.rejects(change(input), { name: 'SystemSettingsError' });
  }
  await assert.rejects(store.save({ ...first, accounts: [account] }, 1), /服务器邮箱/);
  await assert.rejects(
    store.save({ ...first, accounts: first.accounts.map((a) => ({ ...a, enabled: false })) }, 1),
    /指定其他/,
  );
  const edited = await change({ pass: '', purposes: ['bind_email'] });
  assert.equal((await store.forPurpose('bind_email'))[0].pass, custom.pass);
  const disabled = await store.save(
    { ...edited, accounts: [{ ...edited.accounts[0], enabled: false }, ...rest] },
    1,
  );
  assert.equal((await store.forPurpose('bind_email'))[0].from, 'main@example.test');
  await store.save({ ...disabled, accounts: rest }, 1);
  assert.ok(!raw().includes(custom.pass));
});

test('admins can select and save a Yeah.net sender for announcements', async () => {
  const { store, custom } = fixture();
  const initial = await store.read();
  const sender = {
    ...custom,
    email: 'admin@yeah.net',
    host: 'smtp.yeah.net',
    purposes: ['announcement'],
  };
  assert.ok(initial.hosts.includes(sender.host));
  await store.save({ ...initial, accounts: [sender, ...initial.accounts] }, 1);
  const [mail] = await store.forPurpose('announcement');
  assert.equal(mail.host, sender.host);
  assert.equal(mail.port, 465);
  assert.equal(mail.user, sender.email);
  assert.equal(mail.from, sender.email);
});

test('codes and queued notifications use live priorities, filtering unrelated purposes and retaining message identity', async (t) => {
  const { store, custom } = fixture();
  const requests = [];
  const errors = [];
  t.mock.method(nodemailer, 'createTransport', (options) => ({
    async sendMail(message) {
      requests.push({ options, message });
      if (errors.length) throw errors.shift();
    },
  }));
  const initial = await store.read();
  const notify = createNotificationEmailSender({
    mailSettings: store,
    publicWebUrl: 'https://example.test',
  });
  const item = {
    notification_id: 1,
    title: '通知',
    body: '内容',
    email: 'user@example.test',
    link: '/',
  };
  const send = async () =>
    sendVerificationCode(item.email, '123456', undefined, await store.forPurpose('register'));
  const previous = await store.save({ ...initial, accounts: [custom, ...initial.accounts] }, 1);
  const quota = { responseCode: 501, response: '501 external recipient exceeds quota' };
  errors.push(quota, { code: 'EAUTH' });
  await send();
  assert.deepEqual(
    requests.map((r) => r.message.from),
    [custom.email, 'main@example.test', 'codes@example.test'],
  );
  assert.ok(requests.every((r) => r.message.text.includes('123456')));
  assert.deepEqual(
    (await store.forPurpose('reset_password')).map((m) => m.from),
    ['main@example.test', 'codes@example.test'],
  );
  await notify({ ...item, kind: 'announcement' });
  assert.equal(requests.at(-1).message.from, 'main@example.test');
  errors.push({ code: 'ESOCKET', command: 'CONN', syscall: 'connect' });
  await notify({ ...item, kind: 'weekly_digest' });
  assert.equal(requests.at(-2).message.from, custom.email);
  assert.equal(requests.at(-1).message.from, 'main@example.test');
  assert.equal(requests.at(-1).message.messageId, requests.at(-2).message.messageId);
  const [third, main, backup] = previous.accounts;
  await store.save({ ...previous, accounts: [backup, main, third] }, 1);
  await send();
  assert.equal(requests.at(-1).message.from, 'codes@example.test');
  for (const failure of [
    { code: 'ETIMEDOUT', command: 'DATA' },
    { code: 'ETIMEDOUT', command: 'CONN', message: 'Timeout' },
    { code: 'ECONNECTION', command: 'CONN', message: 'Connection closed unexpectedly' },
    { code: 'ESOCKET', command: 'CONN', syscall: 'read' },
  ]) {
    const count = requests.length;
    errors.push(failure);
    await assert.rejects(send());
    assert.equal(requests.length, count + 1);
  }
});

test('connection test verifies saved SMTP credentials without sending mail or returning SMTP replies', async (t) => {
  const { store, custom } = fixture();
  const initial = await store.read();
  const saved = await store.save(
    { ...initial, accounts: [...initial.accounts, { ...custom, port: 587 }] },
    1,
  );
  const { id } = saved.accounts.at(-1);
  const transport = t.mock.method(nodemailer, 'createTransport', () => ({
    async verify() {
      throw new Error(custom.pass);
    },
    sendMail: () => assert.fail('unexpected delivery'),
  }));
  await assert.rejects(store.verify('nonexistent'), /未找到/);
  await assert.rejects(
    store.verify(id),
    (e) => e.status === 502 && !e.message.includes(custom.pass),
  );
  assert.equal(transport.mock.callCount(), 1);
  const [options] = transport.mock.calls[0].arguments;
  assert.equal(options.requireTLS, true);
  assert.equal(options.auth.pass, custom.pass);
});
