(() => {
  const app = window.freeBbsApp;
  const path = '/admin/system-settings/mail';
  const byId = (id) => document.getElementById(id);
  const list = byId('mail-list');
  const dialog = byId('mail-editor');
  const form = byId('mail-form');
  const fields = form.elements;
  const add = byId('add-mail');
  const reload = byId('reload-mail');
  const remove = byId('remove-mail');
  const message = byId('mail-message');
  const error = byId('mail-error');
  const preview = byId('mail-preview');
  let settings;
  let editing;
  let owner = '';
  let busy = false;
  let generation = 0;

  function node(tag, label, className) {
    const element = document.createElement(tag);
    if (label) element.textContent = label;
    if (className) element.className = className;
    return element;
  }

  function button(label, action) {
    const control = node('button', label, 'bbs-action');
    control.type = 'button';
    control.dataset.actionTone = 'secondary';
    control.addEventListener('click', action);
    return control;
  }

  function render(data) {
    settings = data;
    const { accounts, purposes } = settings;
    list.replaceChildren();
    if (!accounts.length)
      list.append(node('li', '还没有发件邮箱。添加邮箱后即可分配发信用途。', 'mail-empty'));
    accounts.forEach((account, index) => {
      const row = node('li');
      const info = node('div', null, 'mail-info');
      const details = [
        account.builtIn ? '服务器配置' : '后台添加',
        `${account.host} · ${account.port}`,
      ];
      info.append(node('strong', account.email), node('small', details.join(' / ')));
      const tags = node('div', null, 'mail-tags');
      account.purposes.forEach((key) => tags.append(node('span', purposes[key])));
      if (!account.enabled) {
        row.classList.add('mail-disabled');
        info.prepend(node('span', '已停用', 'mail-off'));
      }
      info.append(tags);
      const actions = node('div', null, 'mail-actions');
      const check = button('测试连接', () => verify(account));
      check.title = '验证 SMTP 连接和账号认证，不会发送邮件';
      const edit = button('编辑', () => openEditor(index));
      for (const control of [check, edit])
        control.setAttribute('aria-label', `${control.textContent} ${account.email}`);
      actions.append(check, edit);
      row.append(node('span', String(index + 1), 'mail-rank'), info, actions);
      list.append(row);
    });
    preview.replaceChildren();
    for (const [key, label] of Object.entries(purposes)) {
      const route = accounts.filter((a) => a.enabled && a.purposes.includes(key));
      const chain = node('dd');
      if (!route.length) chain.append(node('span', '未分配', 'mail-off'));
      route.forEach((a, i) => {
        if (i) chain.append(node('span', '→', 'mail-separator'));
        chain.append(node('span', a.email));
      });
      preview.append(node('dt', label), chain);
    }
    byId('mail-routes').hidden = !accounts.length;
  }

  function openEditor(index) {
    if (busy || !settings) return;
    editing = index;
    const { accounts, hosts, purposes } = settings;
    const current = accounts[index];
    const managed = Boolean(current?.builtIn);
    form.reset();
    error.textContent = '';
    byId('editor-title').textContent = current ? '编辑邮箱' : '添加邮箱';
    byId('mail-managed').hidden = !managed;
    byId('mail-managed').textContent = managed ? `${current.email} 的登录信息由服务器管理。` : '';
    byId('mail-credentials').hidden = managed;
    for (const input of [fields.email, fields.pass, fields.host, fields.port])
      input.disabled = managed;
    fields.email.value = current?.email || '';
    fields.host.replaceChildren(...hosts.map((h) => new Option(h, h)));
    fields.host.value = current?.host || hosts[0];
    fields.port.value = String(current?.port || 465);
    fields.pass.value = '';
    fields.pass.required = !current;
    fields.pass.placeholder = current ? '留空保留现有授权码' : '输入邮箱服务商提供的授权码';
    fields.enabled.checked = current?.enabled ?? true;
    const count = accounts.length + (current ? 0 : 1);
    fields.priority.replaceChildren(
      ...Array.from(
        { length: count },
        (_, i) => new Option(i === 0 ? '1 · 优先发送' : String(i + 1), String(i)),
      ),
    );
    fields.priority.value = String(index);
    const choices = byId('mail-purposes');
    choices.replaceChildren();
    const selected =
      current?.purposes ||
      (accounts.length ? ['register', 'bind_email', 'reset_password'] : Object.keys(purposes));
    for (const [key, label] of Object.entries(purposes)) {
      const wrapper = node('label', null, 'mail-check');
      const input = node('input');
      input.type = 'checkbox';
      input.name = 'purpose';
      input.value = key;
      input.checked = selected.includes(key);
      wrapper.append(input, label);
      choices.append(wrapper);
    }
    remove.hidden = !current || managed;
    remove.textContent = '移除';
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function closeEditor() {
    if (dialog.open) dialog.close();
    form.reset();
    fields.pass.value = '';
    byId('mail-managed').textContent = '';
    error.textContent = '';
  }

  async function request(suffix, options, onSuccess, pending) {
    if (busy || !owner || owner !== app.userState.token || !app.userState.isAdmin) return;
    generation += 1;
    const current = generation;
    busy = true;
    error.textContent = '';
    message.textContent = dialog.open ? '' : pending;
    message.classList.remove('is-error');
    reload.hidden = true;
    add.disabled = true;
    list.inert = true;
    form.inert = true;
    try {
      const result = await app.callApi(path + suffix, options);
      if (current === generation) onSuccess(result);
    } catch (e) {
      if (current !== generation) return;
      if (dialog.open && e.status !== 409) {
        error.textContent = e.message;
      } else {
        closeEditor();
        if (e.status === 409) settings = null;
        message.classList.add('is-error');
        message.textContent = e.message;
        reload.hidden = false;
      }
    } finally {
      if (current === generation) {
        busy = false;
        form.inert = false;
        add.disabled = !settings || settings.accounts.length >= 20;
        list.inert = !settings;
      }
    }
  }

  function load() {
    return request(
      '',
      { method: 'GET' },
      (data) => {
        render(data);
        message.textContent = '';
      },
      '正在读取发件邮箱…',
    );
  }

  function verify(account) {
    request(
      `/${encodeURIComponent(account.id)}/verify`,
      { method: 'POST', timeoutMs: 60000 },
      () => {
        message.textContent = `${account.email} 连接和认证成功，未发送邮件。`;
      },
      `正在测试 ${account.email} …`,
    );
  }

  function save(accounts) {
    request(
      '',
      {
        method: 'PUT',
        body: JSON.stringify({ revision: settings.revision, accounts }),
      },
      (data) => {
        closeEditor();
        render(data);
        message.textContent = '已保存。后续邮件将按新顺序发送。';
      },
      '正在保存…',
    );
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!settings || busy) return;
    const accounts = settings.accounts.slice();
    const [old] = accounts.splice(editing, 1);
    const purposes = new FormData(form).getAll('purpose');
    if (!purposes.length) {
      error.textContent = '请至少选择一种发信用途。';
      return;
    }
    const account = { ...old, purposes, enabled: fields.enabled.checked };
    if (!old?.builtIn)
      Object.assign(account, {
        email: fields.email.value.trim(),
        host: fields.host.value,
        port: Number(fields.port.value),
        pass: fields.pass.value,
      });
    accounts.splice(Number(fields.priority.value), 0, account);
    save(accounts);
  });
  fields.email.addEventListener('change', () => {
    if (settings.accounts[editing]) return;
    const domain = fields.email.value.split('@')[1]?.toLowerCase();
    const host = `smtp.${domain}`;
    if (settings.hosts.includes(host)) fields.host.value = host;
  });
  remove.addEventListener('click', () => {
    if (remove.textContent === '移除') {
      remove.textContent = '确认移除';
      error.textContent = '移除后会删除该邮箱的授权码。再次点击确认。';
      return;
    }
    save(settings.accounts.filter((_, i) => i !== editing));
  });
  form.addEventListener('input', () => {
    remove.textContent = '移除';
    error.textContent = '';
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!busy) closeEditor();
  });
  byId('cancel-mail').addEventListener('click', closeEditor);
  add.addEventListener('click', () => openEditor(settings.accounts.length));
  reload.addEventListener('click', load);

  function reset() {
    generation += 1;
    owner = '';
    busy = false;
    settings = null;
    closeEditor();
    add.disabled = true;
    list.replaceChildren();
    preview.replaceChildren();
    byId('mail-routes').hidden = true;
    reload.hidden = true;
    message.textContent = '';
  }
  function sync() {
    const { isLoggedIn, isAdmin, token } = app.userState;
    const session = isLoggedIn && isAdmin ? token : '';
    if (session === owner) return;
    reset();
    if (session) {
      owner = session;
      load();
    }
  }
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === 'free_bbs_auth_token') reset();
  });
  window.addEventListener('freebbs:session-change', sync);
  Promise.resolve(app.sessionReady).then(sync);
})();
