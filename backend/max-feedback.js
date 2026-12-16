const { sendWithPriority } = require('./mailer');

const inbox = 'feedback@free-bbs.cn';
const reviewer = 'wjiang0415@outlook.com';
const keyPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// Only the authenticated Max service can call this endpoint over the local socket.
// The browser cannot choose the sender, recipients or conversation URL.
function createFeedbackHandler({ pool, mailSettings }) {
  const recent = new Map();
  return async (request, response) => {
    const { userId, consent, key, text } = request.body || {};
    if (
      !Number.isSafeInteger(userId) ||
      userId < 1 ||
      consent !== true ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 4000 ||
      (key !== null && (typeof key !== 'string' || !keyPattern.test(key)))
    )
      return response.sendStatus(400);

    const now = Date.now();
    for (const [id, until] of recent) if (until <= now) recent.delete(id);
    if (recent.has(userId)) return response.sendStatus(429);
    recent.set(userId, now + 30000);
    try {
      const [[user]] = await pool.execute(
        'SELECT email FROM users WHERE id = ? AND email_verified_at IS NOT NULL',
        [userId],
      );
      const email = user?.email?.trim().toLowerCase();
      if (!email || !/^[^\s@,;<>:"\\()]+@[-a-z0-9.]+\.[a-z]{2,}$/i.test(email)) {
        recent.delete(userId);
        return response.sendStatus(422);
      }
      const cc = [...new Set([reviewer, email])].filter((address) => address !== inbox);
      const info = await sendWithPriority(await mailSettings.forPurpose('notification'), {
        to: inbox,
        cc,
        replyTo: email,
        subject: 'FREE-BBS · Max 用户反馈',
        text: [
          '请管理员核查以下反馈并回复用户。',
          key
            ? '查看本次对话（需管理员登录） https://dev.free-bbs.cn/#feedback=' + key
            : '本次反馈没有关联对话。',
          '',
          text.trim(),
        ].join('\n'),
      });
      if (info?.rejected?.length) return response.sendStatus(502);
      return response.sendStatus(204);
    } catch {
      return response.sendStatus(503);
    }
  };
}

module.exports = { createFeedbackHandler };
