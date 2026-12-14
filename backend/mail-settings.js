const { randomUUID } = require('node:crypto');
const {
  encryptSecret,
  decryptSecret,
  SystemSettingsError,
  hasControlCharacters,
} = require('./system-settings');
const { createMailTransport } = require('./mailer');

const KEY = 'smtp_accounts_v1';
const PURPOSES = {
  register: '注册验证码',
  bind_email: '邮箱绑定',
  reset_password: '找回密码',
  notification: '互动通知',
  announcement: '公告',
  weekly_digest: '每周摘要',
  ai_task: 'AI 任务',
};
const VERIFICATION = ['register', 'bind_email', 'reset_password'];
const HOSTS = [
  'smtp.163.com',
  'smtp.126.com',
  'smtp.yeah.net',
  'smtp.qq.com',
  'smtp.exmail.qq.com',
  'smtp.feishu.cn',
  'smtp.gmail.com',
];
const conflict = () =>
  new SystemSettingsError('配置已由其他管理员更新，请重新加载后再保存。', { status: 409 });

function check(value, message) {
  if (!value) throw new SystemSettingsError(message);
}

function publicSettings({ accounts, revision }) {
  return {
    revision,
    purposes: PURPOSES,
    hosts: HOSTS,
    accounts: accounts.map(({ id, enabled, purposes, builtIn, mail }) => ({
      id,
      enabled,
      purposes,
      builtIn,
      host: mail.host,
      port: mail.port,
      email: mail.from,
    })),
  };
}

function createMailSettingsStore({ pool, config }) {
  // Environment accounts reference their live credentials. Never copy those into the database.
  const defaults = new Map();
  function addDefault(id, mail, purposes) {
    if (mail?.host && mail.user && mail.pass && mail.from) {
      defaults.set(id, { id, mail, builtIn: true, enabled: true, purposes });
    }
  }
  addDefault('primary', config.mail, Object.keys(PURPOSES));
  addDefault('fallback', config.verificationFallback, VERIFICATION);

  async function load() {
    const [[row]] = await pool.execute(
      'SELECT ciphertext, iv, auth_tag FROM system_secret_settings WHERE setting_key = ?',
      [KEY],
    );
    const saved = row ? JSON.parse(decryptSecret(row, config.settingsEncryptionKey, KEY)) : [];
    const accounts = [];
    const remaining = new Map(defaults);
    for (const item of saved) {
      if (item.builtIn) {
        const original = remaining.get(item.id);
        if (original) accounts.push({ ...item, mail: original.mail });
        remaining.delete(item.id);
      } else accounts.push(item);
    }
    accounts.push(...remaining.values());
    return { accounts, revision: row ? row.iv.toString('hex') : 'initial' };
  }

  function normalize(input, previous) {
    check(input && typeof input.enabled === 'boolean', '请确认邮箱的启用状态。');
    const { enabled, purposes } = input;
    check(
      Array.isArray(purposes) &&
        purposes.length > 0 &&
        purposes.length <= Object.keys(PURPOSES).length &&
        purposes.every((p) => typeof p === 'string' && Object.hasOwn(PURPOSES, p)),
      '请为每个邮箱选择发信用途。',
    );
    const old = previous.get(input.id);
    check(!input.id || old, '邮箱记录已失效，请重新加载。');
    const base = { id: old?.id || randomUUID(), enabled, purposes: [...new Set(purposes)] };
    if (old?.builtIn) {
      check(
        !input.pass &&
          input.email === old.mail.from &&
          input.host === old.mail.host &&
          input.port === old.mail.port,
        '服务器邮箱只能调整用途、顺序和启用状态。',
      );
      return { ...old, ...base };
    }
    const email = typeof input.email === 'string' ? input.email.trim() : '';
    check(
      email.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email),
      '请输入有效的发件邮箱地址。',
    );
    const { host, port } = input;
    check(HOSTS.includes(host) && [465, 587].includes(port), '请选择支持的 SMTP 服务和端口。');
    const unchanged =
      old && old.mail.host === host && old.mail.port === port && old.mail.user === email;
    const pass = input.pass || (unchanged && old.mail.pass);
    check(
      typeof pass === 'string' && pass.trim() && pass.length <= 1024 && !hasControlCharacters(pass),
      '新增邮箱或更换地址、服务、端口时，请输入 SMTP 授权码。',
    );
    return { ...base, builtIn: false, mail: { host, port, user: email, from: email, pass } };
  }

  async function save(input, actorId) {
    check(
      Array.isArray(input?.accounts) && input.accounts.length <= 20,
      '最多可以配置 20 个发件邮箱。',
    );
    const current = await load();
    if (current.revision !== input.revision) throw conflict();
    const previous = new Map(current.accounts.map((account) => [account.id, account]));
    const accounts = input.accounts.map((item) => normalize(item, previous));
    const ids = new Set(accounts.map((a) => a.id));
    check(
      ids.size === accounts.length && [...defaults.keys()].every((id) => ids.has(id)),
      '服务器邮箱只能停用，不能移除或重复添加。',
    );
    const addresses = accounts.map((a) => a.mail.from.toLowerCase());
    check(new Set(addresses).size === addresses.length, '发件邮箱地址不能重复。');
    for (const purpose of Object.keys(PURPOSES)) {
      const serves = (a) => a.enabled && a.purposes.includes(purpose);
      if (current.accounts.some(serves) && !accounts.some(serves)) {
        throw new SystemSettingsError(`请先为「${PURPOSES[purpose]}」指定其他启用的邮箱。`);
      }
    }
    const records = accounts.map(({ id, enabled, purposes, builtIn, mail }) => ({
      id,
      enabled,
      purposes,
      builtIn,
      ...(builtIn ? {} : { mail }),
    }));
    const { ciphertext, iv, authTag } = encryptSecret(
      JSON.stringify(records),
      config.settingsEncryptionKey,
      KEY,
    );
    const values = [ciphertext, iv, authTag, actorId, KEY];
    // Compare the previous random IV to reject concurrent edits, including stale removals.
    if (current.revision === 'initial') {
      try {
        await pool.execute(
          'INSERT INTO system_secret_settings (ciphertext, iv, auth_tag, updated_by, setting_key) VALUES (?, ?, ?, ?, ?)',
          values,
        );
      } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') throw conflict();
        throw error;
      }
    } else {
      const [result] = await pool.execute(
        'UPDATE system_secret_settings SET ciphertext=?, iv=?, auth_tag=?, updated_by=? WHERE setting_key=? AND iv=?',
        [...values, Buffer.from(current.revision, 'hex')],
      );
      if (!result.affectedRows) throw conflict();
    }
    return publicSettings({ accounts, revision: iv.toString('hex') });
  }

  async function forPurpose(purpose) {
    const { accounts } = await load();
    return accounts.filter((a) => a.enabled && a.purposes.includes(purpose)).map((a) => a.mail);
  }

  async function verify(id) {
    const { accounts } = await load();
    const account = accounts.find((a) => a.id === id);
    check(account, '未找到发件邮箱，请重新加载。');
    try {
      await createMailTransport(account.mail).verify();
    } catch {
      throw new SystemSettingsError('SMTP 连接或认证失败，请检查邮箱地址、服务和授权码。', {
        status: 502,
      });
    }
    return { ok: true };
  }
  return { read: async () => publicSettings(await load()), save, forPurpose, verify };
}

function mountMailSettingsRoutes(app, { requireAdmin, store, sendError }) {
  const path = '/api/admin/system-settings/mail';
  function route(method, suffix, action) {
    app[method](path + suffix, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const admin = await requireAdmin(req, res);
        if (admin) res.json(await action(req, admin));
      } catch (error) {
        sendError(res, error, '发件邮箱配置操作失败');
      }
    });
  }
  route('get', '', () => store.read());
  route('put', '', (req, admin) => store.save(req.body, admin.id));
  route('post', '/:id/verify', (req) => store.verify(req.params.id));
}

module.exports = { createMailSettingsStore, mountMailSettingsRoutes };
