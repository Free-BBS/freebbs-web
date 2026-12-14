(() => {
  const app = window.freeBbsApp;
  const byId = (id) => document.getElementById(id);
  const list = byId('max-list');
  const form = byId('system-model-form');
  const fields = form.elements;
  const add = byId('max-add');
  const reload = byId('max-reload');
  const clear = byId('system-model-api-key-clear');
  const toggle = byId('system-model-api-key-toggle');
  const message = byId('system-model-message');
  const path = '/admin/system-settings/model';
  let data;
  let owner;
  let editing;
  let busy = false;
  let generation = 0;

  function report(text, error = false) {
    message.classList.toggle('is-error', error);
    message.textContent = text;
  }

  function closeEditor() {
    form.hidden = true;
    form.reset();
    fields.apiKey.value = '';
    fields.apiKey.type = 'password';
    toggle.textContent = '显示';
    toggle.setAttribute('aria-pressed', 'false');
    editing = null;
  }

  function updateControls() {
    list.inert = busy || !form.hidden || !data;
    form.inert = busy;
    const full = data?.profiles.length >= 11;
    add.disabled = busy || !form.hidden || !data || full;
    add.textContent = full ? '已达 10 个备用模型' : '添加备用模型';
    reload.disabled = busy;
  }

  function edit(profile) {
    if (busy || !data || !form.hidden) return;
    const primary = profile?.id === 'primary';
    editing = profile;
    byId('max-edit-title').textContent = profile ? `编辑 · ${profile.name}` : '添加备用模型';
    byId('max-fields').hidden = primary;
    for (const input of byId('max-fields').querySelectorAll('input')) input.disabled = primary;
    fields.label.value = profile?.name || '';
    fields.model.value = profile?.model || '';
    fields.baseUrl.value = profile?.baseUrl || '';
    fields.apiKey.required = primary || !profile?.configured;
    byId('max-key-help').textContent = primary
      ? '主模型的地址和模型 ID 由部署环境管理。'
      : profile
        ? '留空保留原密钥。'
        : '密钥加密保存，仅显示末四位。';
    byId('max-save').textContent = primary
      ? '保存主模型密钥'
      : profile?.id === data.activeId
        ? '保存并更新当前模型'
        : '保存备用模型';
    clear.hidden = !primary || !profile.configured;
    form.hidden = false;
    report('');
    updateControls();
    (primary ? fields.apiKey : fields.label).focus();
  }

  function make(tag, text, css) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (css) el.className = css;
    return el;
  }

  function render() {
    list.replaceChildren();
    for (const profile of data.profiles) {
      const { id, name, baseUrl, model, configured, lastFour } = profile;
      const active = id === data.activeId;
      const row = make('li');
      const info = make('div', null, 'max-info');
      const title = make('strong', name);
      if (active)
        title.append(make('span', configured ? '使用中' : '当前选择 · 缺少密钥', 'max-active'));
      info.append(
        title,
        make('span', model),
        make('small', `${baseUrl} · ${configured ? `密钥 ••••${lastFour}` : '未配置密钥'}`),
      );
      const actions = make('div', null, 'system-settings-form-actions');
      const button = (label, tone, callback) => {
        const control = make('button', label, 'bbs-action');
        control.type = 'button';
        control.dataset.actionTone = tone;
        control.setAttribute('aria-label', `${label} ${name}`);
        control.addEventListener('click', callback);
        actions.append(control);
      };
      if (!active && configured)
        button('切换使用', 'primary', () => {
          if (
            window.confirm(
              `将全站 MAX 切换到「${name}」？\n${model}\n${baseUrl}\n后续请求会发送至该服务。`,
            )
          )
            change(
              { action: 'activate', id },
              `已切换至「${name}」。Agent 缓存刷新后生效，通常约 30 秒。`,
            );
        });
      button(id === 'primary' ? '管理密钥' : '编辑', 'secondary', () => edit(profile));
      if (!active && id !== 'primary')
        button('删除', 'danger', () => {
          if (window.confirm(`删除「${name}」和对应密钥？`))
            change({ action: 'remove', id }, '已删除备用模型。');
        });
      row.append(info, actions);
      list.append(row);
    }
  }

  async function request(operation, success) {
    if (busy || !owner || owner !== app.userState.token || !app.userState.isAdmin) return;
    generation += 1;
    const ticket = generation;
    busy = true;
    updateControls();
    report('正在更新模型配置…');
    try {
      const result = await operation();
      if (generation !== ticket) return;
      closeEditor();
      data = result;
      render();
      reload.hidden = true;
      report(success);
    } catch (error) {
      if (generation !== ticket) return;
      if (error.status === 409 || !data) {
        closeEditor();
        data = null;
        list.replaceChildren();
        reload.hidden = false;
      }
      report(error.message, true);
    } finally {
      if (generation === ticket) {
        busy = false;
        updateControls();
      }
    }
  }
  const read = () => app.callApi(`${path}/profiles`, { method: 'GET' });
  function change(input, success) {
    return request(
      () =>
        app.callApi(`${path}/profiles`, {
          method: 'POST',
          body: JSON.stringify({ ...input, revision: data.revision }),
        }),
      success,
    );
  }
  function primaryKey(remove) {
    const body = JSON.stringify({
      revision: data.revision,
      ...(remove ? {} : { apiKey: fields.apiKey.value.trim() }),
    });
    return request(
      async () => {
        await app.callApi(path + (remove ? '/api-key' : ''), {
          method: remove ? 'DELETE' : 'PATCH',
          body,
        });
        if (owner !== app.userState.token) return null;
        closeEditor();
        data = null;
        return read();
      },
      remove ? '主模型密钥已清除。' : '主模型密钥已更新。',
    );
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!data || busy || form.hidden) return;
    if (editing?.id === 'primary') {
      primaryKey(false);
      return;
    }
    const baseUrl = fields.baseUrl.value.trim();
    if (
      editing?.id === data.activeId &&
      !window.confirm('保存后将更新全站 MAX 当前使用的配置。确认保存？')
    )
      return;
    change(
      {
        action: 'save',
        id: editing?.id,
        name: fields.label.value.trim(),
        model: fields.model.value.trim(),
        baseUrl,
        apiKey: fields.apiKey.value.trim(),
      },
      editing ? '模型配置已更新。' : '备用模型已保存。需要使用时，请点击“切换使用”。',
    );
  });
  clear.addEventListener('click', () => {
    if (editing?.id === 'primary' && window.confirm('清除主模型密钥？主模型将无法继续提供服务。'))
      primaryKey(true);
  });
  toggle.addEventListener('click', () => {
    const show = fields.apiKey.type === 'password';
    fields.apiKey.type = show ? 'text' : 'password';
    toggle.textContent = show ? '隐藏' : '显示';
    toggle.setAttribute('aria-pressed', String(show));
  });
  byId('max-cancel').addEventListener('click', () => {
    closeEditor();
    report('');
    updateControls();
  });
  add.addEventListener('click', () => edit(null));
  reload.addEventListener('click', () => request(read, ''));
  function reset() {
    generation += 1;
    owner = '';
    busy = false;
    data = null;
    closeEditor();
    list.replaceChildren();
    reload.hidden = true;
    report('');
    updateControls();
  }
  function sync() {
    const { token, isAdmin, isLoggedIn } = app.userState;
    const session = isAdmin && isLoggedIn ? token : '';
    if (session === owner) return;
    reset();
    owner = session;
    if (owner) request(read, '');
  }
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === 'free_bbs_auth_token') reset();
  });
  window.addEventListener('freebbs:session-change', sync);
  Promise.resolve(app.sessionReady).then(sync);
})();
