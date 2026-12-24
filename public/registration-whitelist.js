(() => {
  // This adapter owns DOM nodes, transport credentials and the single model snapshot.
  const model = window.registrationWhitelistModel;
  const section = document.getElementById('registration-whitelist-panel');
  if (!section) return;
  const find = (selector) => section.querySelector(selector);
  const all = (selector) => section.querySelectorAll(selector);
  const item = (key) => find(`[data-whitelist-${key}]`);
  const message = find('.whitelist-message');
  const search = find('.whitelist-search-form');
  const dialog = find('dialog');
  const temp = find('.whitelist-temp-form');
  const credentials = item('credentials');
  const upload = find('.whitelist-upload-form');
  const record = find('.whitelist-record-form');
  const table = find('tbody');
  const control = (tag, properties = {}) => Object.assign(document.createElement(tag), properties);
  const fillOptions = (select, choices) =>
    select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  let state = model.initialState();
  let connection;

  async function request(spec) {
    const { apiBaseUrl, getToken } = connection;
    const { session } = state;
    const token = getToken();
    if (state.blocked || !token || !window.freeBbsApp?.userState?.isAdmin)
      throw new Error('请使用管理员账号登录后重试。');
    // Legacy servers treat /import preflight as a live import. Never fall back to that path.
    const url = `${apiBaseUrl.replace(/\/$/, '')}/admin/registration-whitelist/v2${spec.path}?${new URLSearchParams(spec.params)}`;
    const response = await fetch(url, {
      method: spec.method,
      redirect: 'error',
      ...(spec.path === '/temp' ? { cache: 'no-store' } : {}),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(spec.body ? { 'Content-Type': spec.contentType || 'application/json' } : {}),
      },
      body: spec.contentType ? spec.body : JSON.stringify(spec.body),
    });
    const payload =
      response.ok && spec.download
        ? await response.blob()
        : await response.json().catch(() => null);
    if (
      state.blocked ||
      session !== state.session ||
      token !== getToken() ||
      !window.freeBbsApp?.userState?.isAdmin
    )
      throw new Error('登录状态已变化，请重新操作。');
    if (!response.ok || !payload) throw new Error(model.errorMessage(payload, response.status));
    return payload;
  }

  function showMessage(text, failed = false) {
    message.textContent = text;
    message.classList.toggle('is-error', failed);
  }
  function link(text, handler) {
    const button = control('button', {
      type: 'button',
      className: 'whitelist-link',
      textContent: text,
    });
    button.addEventListener('click', handler);
    return button;
  }

  function configure(view) {
    all('[data-type]').forEach((button) =>
      button.setAttribute('aria-pressed', button.dataset.type === state.type),
    );
    item('rule').textContent = view.rule;
    item('temp').hidden = !view.canCreateTemp;
    search.elements.search.placeholder = view.search;
    item('year').hidden = !view.showYear;
    item('year').querySelector('span').textContent = view.year;
    item('category').textContent = view.category;
    fillOptions(search.elements.registered, view.registrationOptions);
    fillOptions(search.elements.category, view.categories);
    const heading = control('tr');
    heading.append(
      ...view.headings.map(({ label, sortable }) => {
        const cell = control('th', { scope: 'col' });
        if (!sortable) return Object.assign(cell, { textContent: label });
        const sort = link(label, () => dispatch({ kind: 'sort' }));
        sort.disabled = !state.session;
        sort.dataset.sort = label;
        cell.append(sort);
        return cell;
      }),
    );
    find('thead').replaceChildren(heading);
  }

  function renderRow({ cells, action, aria, entry }) {
    const row = control('tr');
    row.append(
      ...cells.map(({ key, label, text, note, status }) => {
        const cell = control('td', { textContent: text });
        Object.assign(cell.dataset, { field: key, label, ...(status ? { status } : {}) });
        if (note)
          cell.append(control('span', { className: 'whitelist-row-note', textContent: note }));
        return cell;
      }),
    );
    const button = link(action, () => dispatch({ kind: 'record', entry }));
    button.setAttribute('aria-label', aria);
    row.insertCell().append(button);
    return row;
  }

  function renderList(previous) {
    const fresh =
      previous.session !== state.session || previous.type !== state.type || !find('[data-sort]');
    const header = model.header(state);
    const view = model.listView(state);
    if (fresh) configure(header);
    if (fresh || state.payload) {
      fillOptions(search.elements.year, view.years);
      search.elements.year.value = state.filters.year;
    }
    if (fresh || state.filters !== previous.filters)
      Object.entries(state.filters).forEach(([key, value]) => {
        search.elements[key].value = value;
      });
    const sort = find('[data-sort]');
    sort.parentElement.setAttribute('aria-sort', header.direction);
    sort.textContent = header.sortLabel;
    item('size').value = String(state.pageSize);
    item('count').textContent = state.session ? view.count : '等待加载';
    item('result').textContent = view.result;
    item('inbox').textContent = view.inboxLabel;
    item('page').textContent = view.pageLabel;
    item('prev').disabled = !view.prev;
    item('next').disabled = !view.next;
    const conflicts = find('[data-stat="conflicts"]');
    conflicts.hidden = !view.showConflicts;
    if (conflicts.hidden) conflicts.querySelector('strong').textContent = '—';
    view.totals.forEach(({ key, pressed, value }) => {
      const button = find(`[data-stat="${key}"]`);
      button.querySelector('strong').textContent = value;
      button.disabled = view.loading;
      button.setAttribute('aria-pressed', pressed);
    });
    table.replaceChildren(...view.rows.map(renderRow));
    if (!view.loading && !view.rows.length) {
      const cell = table.insertRow().insertCell();
      cell.colSpan = header.headings.length;
      cell.className = 'whitelist-empty';
      cell.textContent = view.empty;
    }
    showMessage(
      state.error || state.notice || (state.session && view.loading ? '正在加载白名单…' : ''),
      !!state.error,
    );
  }

  function fieldControl(field) {
    const wrapper = control('label', { textContent: field.label });
    const input = field.options ? control('select') : control('input', field.input);
    if (field.options) fillOptions(input, field.options);
    const { name, required, value, disabled } = field;
    wrapper.append(Object.assign(input, { name, required, value, disabled }));
    return wrapper;
  }

  function stageButton({ id, version, selected, label, number }) {
    const button = control('button', { type: 'button' });
    button.setAttribute('aria-pressed', selected);
    button.append(
      control('span', { textContent: label }),
      control('span', { textContent: number }),
    );
    button.addEventListener('click', () => {
      dispatch({ kind: 'stage', id, version });
      item('stages').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    });
    return button;
  }

  function renderRecord(view) {
    find('h3').textContent = view.title;
    item('stage-picker').hidden = !view.stages.length;
    item('stage-label').textContent = view.stageLabel;
    item('stages').replaceChildren(...view.stages.map(stageButton));
    item('summary').textContent = view.summary;
    find('.whitelist-fields').replaceChildren(...view.fields.map(fieldControl));
    item('tip').textContent = view.tip;
    record.elements.confirmed.required = view.confirm;
    record.querySelector('.whitelist-confirm').hidden = !view.confirm;
    item('confirm-text').textContent = view.confirmText;
    const submitButton = record.querySelector('[type="submit"]');
    submitButton.textContent = view.submit;
    submitButton.classList.toggle('whitelist-danger', view.danger);
    submitButton.hidden = !view.submit;
    item('add-stage').hidden = !view.canAddStage;
    item('edit').hidden = !view.canEdit;
    item('edit').textContent = view.editLabel;
    item('disable').hidden = !view.canDisable;
  }

  function renderUpload(view) {
    find('h3').textContent = view.title;
    item('upload-rule').textContent = view.rule;
    item('reviewed').hidden = !view.allowReviewed;
    upload.elements.reviewed.checked = view.reviewed;
    item('mode-help').textContent = view.help;
    item('import').hidden = !view.ready;
    item('import').textContent = view.label;
    upload.querySelector('[type="submit"]').hidden = view.ready;
  }
  function renderTemp(view) {
    find('h3').textContent = view.title;
    item('temp-tip').textContent = view.tip;
    item('temp-note').textContent = view.note;
    temp.querySelector('[type="submit"]').hidden = !view.create;
    credentials.hidden = !view.showCredentials;
    item('copy').hidden = !view.showCredentials;
    item('close').textContent = view.showCredentials ? '关闭并清除' : '关闭';
  }
  async function copyTemp() {
    if (!credentials.value || credentials.hidden || !dialog.open) return;
    const { version } = state.dialog;
    try {
      await navigator.clipboard.writeText(credentials.value);
      if (version === state.dialog.version) item('copy').textContent = '已复制登录信息';
    } catch {
      if (version !== state.dialog.version) return;
      credentials.focus();
      credentials.select();
      item('copy').textContent = '已选中，请手动复制';
    }
  }
  function renderDialog(previous) {
    const { action, version, busy, error } = state.dialog;
    const fresh = version !== previous.dialog.version;
    if (fresh) {
      credentials.value = '';
      item('copy').textContent = '复制登录信息';
      item('close').textContent = '关闭';
      record.reset();
      upload.reset();
      find('.whitelist-fields').replaceChildren();
      item('stages').replaceChildren();
      item('summary').textContent = '';
      item('tip').textContent = '';
      item('mode-help').textContent = '';
    }
    dialog.inert = busy;
    dialog.setAttribute('aria-busy', busy);
    find('.whitelist-feedback').textContent = error;
    upload.hidden = action !== 'upload';
    const tempState = model.tempView(state);
    temp.hidden = !tempState;
    record.hidden = !action || !upload.hidden || !temp.hidden;
    if (!action) {
      if (dialog.open) dialog.close();
      return;
    }
    if (tempState) renderTemp(tempState);
    else if (!upload.hidden) renderUpload(model.uploadView(state));
    else if (fresh) renderRecord(model.recordView(state));
    if (!dialog.open) dialog.showModal();
  }
  // Rendering and fetching are consequences of a transition. Neither mutates model state.
  function dispatch(event) {
    const previous = state;
    state = model.reduce(state, event);
    if (previous === state) return;
    if (previous.session !== state.session)
      all('input,select,button').forEach((node) =>
        node.toggleAttribute('disabled', !state.session),
      );
    if (previous.dialog !== state.dialog) renderDialog(previous);
    const reload = previous.generation !== state.generation;
    if (reload || previous.payload !== state.payload || previous.error !== state.error)
      renderList(previous);
    if (!reload || !state.session) return;
    const { generation } = state;
    return request(model.listRequest(state)).then(
      (payload) => dispatch({ kind: 'loaded', generation, payload }),
      (error) => dispatch({ kind: 'failed', generation, message: error.message }),
    );
  }

  async function submit(spec) {
    if (!spec || !dialog.open) return;
    const { version } = state.dialog;
    if (spec.error) return dispatch({ kind: 'rejected', version, message: spec.error });
    dispatch({ kind: 'submit' });
    try {
      const result = await request(spec);
      if (spec.path === '/temp') {
        if (state.dialog.version !== version || !dialog.open) return;
        // Keep the initial password out of list queries, model state and persistent storage.
        const text = model.tempCredentials(result);
        dispatch({
          kind: 'tempCreated',
          version,
          username: result.username,
          complete: Boolean(text),
        });
        if (state.dialog.action === 'tempResult') {
          credentials.value = text;
          item('copy').focus();
        }
        return;
      }
      if (spec.params.preview)
        return dispatch({
          kind: 'preview',
          version,
          reviewed: spec.params.reviewed === '1',
          file: spec.body,
          result,
        });
      return dispatch({ kind: 'saved', version, result, request: spec });
    } catch (error) {
      return dispatch({ kind: 'rejected', version, message: error.message });
    }
  }

  async function downloadTemplate() {
    const { session } = state;
    const button = item('template');
    const spec = model.templateRequest(state.type);
    button.disabled = true;
    try {
      const file = await request(spec);
      if (session !== state.session) return;
      const url = URL.createObjectURL(file);
      const anchor = control('a', { href: url, download: spec.download });
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (session === state.session) showMessage(error.message, true);
    } finally {
      if (session === state.session) button.disabled = false;
    }
  }

  const onSubmit = (form, handler) =>
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      handler();
    });
  const readFilters = () => Object.fromEntries(new FormData(search));
  const runSearch = () =>
    dispatch({ kind: 'search', filters: readFilters(), pageSize: Number(item('size').value) });
  const sheet = (commit) =>
    submit(
      model.uploadRequest(state, {
        commit,
        reviewed: upload.elements.reviewed.checked,
        file: upload.elements.file.files[0],
      }),
    );

  onSubmit(search, runSearch);
  search
    .querySelectorAll('select')
    .forEach((select) => select.addEventListener('change', runSearch));
  item('size').addEventListener('change', runSearch);
  all('[data-stat]').forEach((button) =>
    button.addEventListener('click', () =>
      dispatch({ kind: 'metric', key: button.dataset.stat, filters: readFilters() }),
    ),
  );
  all('[data-type]').forEach((button) =>
    button.addEventListener('click', () => dispatch({ kind: 'select', list: button.dataset.type })),
  );
  ['clear', 'inbox', 'close', 'disable', 'edit', 'upload', 'temp'].forEach((kind) =>
    item(kind).addEventListener('click', () => dispatch({ kind })),
  );
  item('prev').addEventListener('click', () => dispatch({ kind: 'move', delta: -1 }));
  item('next').addEventListener('click', () => dispatch({ kind: 'move', delta: 1 }));
  item('retry').addEventListener('click', runSearch);
  item('template').addEventListener('click', downloadTemplate);
  item('add').addEventListener('click', () => dispatch({ kind: 'record', entry: null }));
  item('add-stage').addEventListener('click', () => dispatch({ kind: 'addStage' }));
  item('import').addEventListener('click', () => sheet(true));
  item('copy').addEventListener('click', copyTemp);
  onSubmit(temp, () => submit(model.tempRequest(state)));
  window.addEventListener('pagehide', () => dispatch({ kind: 'dismissTemp' }));
  dialog.addEventListener('close', () => {
    if (!dialog.open) dispatch({ kind: 'dismissTemp' });
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    dispatch({ kind: 'close' });
  });
  upload.addEventListener('change', (event) =>
    dispatch({
      kind: 'uploadOptions',
      reviewed: upload.elements.reviewed.checked,
      fileChanged: event.target === upload.elements.file,
    }),
  );
  onSubmit(upload, () => sheet(false));
  onSubmit(record, () => {
    if (record.reportValidity())
      submit(
        model.recordRequest(state, {
          ...Object.fromEntries(new FormData(record)),
          confirmed: record.elements.confirmed.checked,
        }),
      );
  });

  const controller = {
    refresh: () => dispatch({ kind: 'refresh' }),
    reset: () => dispatch({ kind: 'reset' }),
  };
  function syncSession(options) {
    const app = window.freeBbsApp;
    const session = model.sessionKey(app?.userState);
    if (session && session !== state.session)
      connection = options || { apiBaseUrl: app.apiBaseUrl, getToken: () => app.userState.token };
    dispatch({ kind: 'session', session });
    return controller;
  }
  window.initRegistrationWhitelist = (options) => (state.blocked ? null : syncSession(options));
  window.addEventListener('freebbs:session-change', () => syncSession());
  window.addEventListener('storage', (event) => {
    if (event.key === 'free_bbs_auth_token' || event.key === null) dispatch({ kind: 'block' });
  });
  Promise.resolve(window.freeBbsApp?.sessionReady).then(() => window.initRegistrationWhitelist());
})();
