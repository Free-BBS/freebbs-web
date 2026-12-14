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
