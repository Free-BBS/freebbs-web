const { lookup } = require('node:dns').promises;
const { randomUUID } = require('node:crypto');
const { isPublicAddress, normalizeModerationBaseUrl } = require('./moderation-settings');
const {
  SystemSettingsError,
  normalizeApiKey,
  normalizeModel,
  hasControlCharacters,
} = require('./system-settings');

async function publicEndpoint(value) {
  let baseUrl;
  try {
    baseUrl = normalizeModerationBaseUrl(value);
    const url = new URL(baseUrl);
    if (/\/chat\/completions$/i.test(url.pathname)) throw new Error();
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address)))
      throw new Error();
  } catch {
    throw new SystemSettingsError(
      '请填写可解析的公网 HTTPS 基础地址，不含凭据、查询参数或 /chat/completions。',
    );
  }
  return baseUrl;
}

async function prepareChange(input, current, validateUrl = publicEndpoint) {
  const { action, id, revision } = input;
  if (revision !== current.revision)
    throw new SystemSettingsError('配置已更新，请重新读取后再操作。', { status: 409 });
  const existing = current.profiles.find((p) => p.id === id);
  if (action === 'activate') {
    if (!existing?.configured) throw new SystemSettingsError('请先配置该模型的密钥。');
    if (id !== 'primary') await validateUrl(existing.baseUrl);
    return { action, id, revision };
  }
  if (action === 'remove') {
    if (!existing || id === 'primary' || id === current.activeId)
      throw new SystemSettingsError('只能删除未使用的备用模型。');
    return { action, id, revision };
  }
  if (action !== 'save' || id === 'primary' || (id !== undefined && !existing))
    throw new SystemSettingsError('无效的备用模型操作。');
  if (!existing && current.profiles.length >= 11)
    throw new SystemSettingsError('最多保存 10 个备用模型。');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (
    !name ||
    name.length > 48 ||
    hasControlCharacters(name) ||
    current.profiles.some((p) => p.id !== id && p.name === name)
  )
    throw new SystemSettingsError('请填写不重复的配置名称，最多 48 个字符。');
  const model = normalizeModel(typeof input.model === 'string' ? input.model : '');
  const baseUrl = await validateUrl(input.baseUrl);
  let apiKey;
  if (input.apiKey !== undefined && input.apiKey !== '') {
    apiKey = normalizeApiKey(typeof input.apiKey === 'string' ? input.apiKey : '');
    if (/\s/.test(apiKey) || apiKey.length <= 4)
      throw new SystemSettingsError('请检查 API key 的长度和空白字符。');
  }
  if (!apiKey && (!existing?.configured || existing.baseUrl !== baseUrl))
    throw new SystemSettingsError('新增模型或更换 API 地址时，请填写对应的 API key。');
  return { action, revision, profile: { id: id ?? randomUUID(), name, model, baseUrl }, apiKey };
}

function mountModelProfiles(app, { requireAdmin, store, sendError }) {
  const path = '/api/admin/system-settings/model/profiles';
  const read = async () => {
    const { profiles, activeId, revision } = await store.readSettings({ includeProfiles: true });
    return { profiles, activeId, revision };
  };
  for (const method of ['get', 'post']) {
    app[method](path, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const admin = await requireAdmin(req, res);
        if (!admin) return;
        if (method === 'post') {
          const change = await prepareChange(req.body || {}, await read());
          await store.changeModelProfile(change, admin.id);
        }
        res.json(await read());
      } catch (error) {
        sendError(res, error, 'MAX 模型配置操作失败');
      }
    });
  }
}
module.exports = { mountModelProfiles, prepareChange };
