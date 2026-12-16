const assert = require('node:assert/strict');
const test = require('node:test');
const nodemailer = require('nodemailer');
const config = require('./config');
const { sendVerificationCode, renderVerificationEmail } = require('./mailer');

test('verification email uses the shared clean card style and sanitizes the code', () => {
  const html = renderVerificationEmail('123456<script>');
  assert.match(html, /FREE-BBS · 邮箱验证/);
  assert.match(html, /border-radius:20px/);
  assert.match(html, />123456script</);
  assert.doesNotMatch(html, /<script>/);
});

function mockMail(t, errors) {
  const messages = [];
  const original = { mail: config.mail, verificationFallback: config.verificationFallback };
  t.after(() => Object.assign(config, original));
  const account = (host) => ({
    host,
    port: 465,
    user: `sender@${host}`,
    from: `sender@${host}`,
    pass: 'test',
  });
  config.mail = account('main.test');
  config.verificationFallback = account('backup.test');
  t.mock.method(nodemailer, 'createTransport', (options) => ({
    async sendMail(message) {
      const error = errors[messages.length];
      messages.push({ options, message });
      if (error) throw error;
    },
  }));
  return messages;
}

const quota = Object.assign(new Error('Message failed: 501 external recipient exceeds quota'), {
  responseCode: 501,
  response: '501 external recipient exceeds quota',
});

test('a successful primary delivery does not use the backup', async (t) => {
  const messages = mockMail(t, []);
  await sendVerificationCode('user@example.org', '123456');
  assert.deepEqual(
    messages.map(({ options }) => options.host),
    ['main.test'],
  );
});

for (const purpose of [undefined, 'bind_email', 'reset_password']) {
  test(`quota fallback preserves the ${purpose || 'registration'} code and changes sender`, async (t) => {
    const messages = mockMail(t, [quota]);
    await sendVerificationCode('user@example.org', '123456', purpose);
    assert.equal(messages.length, 2);
    const [primary, backup] = messages;
    assert.equal(backup.options.host, 'backup.test');
    assert.equal(backup.options.auth.user, 'sender@backup.test');
    assert.deepEqual(backup.message, { ...primary.message, from: 'sender@backup.test' });
  });
}

test('unrelated failures and ambiguous delivery never trigger another send', async (t) => {
  const errors = [
    Object.assign(new Error('syntax'), { responseCode: 501, response: '501 bad address' }),
    Object.assign(new Error('other'), {
      responseCode: 550,
      response: '550 external recipient exceeds quota',
    }),
    new Error('timeout'),
  ];
  const messages = mockMail(t, errors);
  for (const error of errors) {
    await assert.rejects(sendVerificationCode('user@example.org', '123456'), error);
  }
  assert.equal(messages.length, errors.length);
});

test('an incomplete backup preserves the original rejection', async (t) => {
  const messages = mockMail(t, [quota]);
  config.verificationFallback.pass = '';
  await assert.rejects(sendVerificationCode('user@example.org', '123456'), quota);
  assert.equal(messages.length, 1);
});

test('backup errors are sanitized and stop after a single retry', async (t) => {
  const messages = mockMail(t, [quota, quota]);
  await assert.rejects(sendVerificationCode('user@example.org', '123456'), {
    message: '验证码邮件发送失败，请稍后重试',
  });
  assert.equal(messages.length, 2);
});

const { createFeedbackHandler } = require('./max-feedback');

test('feedback uses verified account email and fixed recipients, requires consent, and limits repeats', async (t) => {
  const messages = mockMail(t, []);
  const handler = createFeedbackHandler({
    pool: { execute: async (_, [id]) => [id === 7 ? [{ email: 'me@example.org' }] : []] },
    mailSettings: {
      forPurpose: async (purpose) => {
        assert.equal(purpose, 'notification');
        return [config.mail];
      },
    },
  });
  const key = '15c08800-cbda-4532-8702-03edcb9e2c9c';
  const body = { key, userId: 7, text: '手动编辑后的反馈', consent: true, cc: 'other@example.org' };
  const send = (fields) =>
    handler({ body: { ...body, ...fields } }, { sendStatus: (status) => status });
  assert.equal(await send({ consent: false }), 400);
  assert.equal(await send({ key: 'bad' }), 400);
  assert.equal(await send({ userId: 8 }), 422);
  assert.equal(messages.length, 0);
  assert.equal(await send({}), 204);
  assert.equal(await send({}), 429);
  assert.equal(messages.length, 1);
  const { message } = messages[0];
  assert.equal(message.to, 'feedback@free-bbs.cn');
  assert.deepEqual(message.cc, ['wjiang0415@outlook.com', 'me@example.org']);
  assert.equal(message.replyTo, 'me@example.org');
  assert.ok(message.text.includes('#feedback=' + key));
  assert.ok(message.text.endsWith(body.text));
});

test('feedback never acknowledges a partial delivery or mail failure as sent', async (t) => {
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => ({ rejected: ['me@example.org'] }),
  }));
  const handler = createFeedbackHandler({
    pool: { execute: async () => [[{ email: 'me@example.org' }]] },
    mailSettings: {
      forPurpose: async () => [{ host: 'test', from: 'bot@test', user: 'bot', pass: 'fake' }],
    },
  });
  const body = { key: null, userId: 1, text: '反馈', consent: true };
  assert.equal(await handler({ body }, { sendStatus: (status) => status }), 502);
});
