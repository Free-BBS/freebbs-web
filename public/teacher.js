(() => {
  const el = (id) => document.getElementById(id);
  const token = localStorage.getItem('free_bbs_auth_token');
  const admin = location.hash === '#manage';
  const sections = ['manage', 'overview', 'profile'];
  let details;
  let version = 0;
  function show(id) {
    for (const name of sections) el(name).hidden = name !== id;
  }
  async function api(path, method = 'GET', body) {
    if (!token || localStorage.getItem('free_bbs_auth_token') !== token)
      throw new Error('登录状态已改变，请刷新');
    const response = await fetch('/api' + path, {
      method,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || '请求未完成，请稍后重试');
    return data;
  }
  const service = (path, ...rest) => api('/teacher-observer' + path, ...rest);
  function table(id, rows, columns) {
    const body = el(id);
    body.replaceChildren();
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = columns;
      cell.textContent = '暂无可展示数据';
    }
    for (const values of rows) {
      const tr = body.insertRow();
      for (const value of values) {
        const cell = tr.insertCell();
        if (value instanceof Node) cell.append(value);
        else cell.textContent = value ?? '不展示';
      }
    }
  }
  async function overview(days) {
    const current = ++version;
    el('notice').textContent = '正在获取学情概览…';
    try {
      const data = await service('/overview?days=' + days);
      if (current !== version) return;
      el('notice').textContent = '';
      el('total').textContent = data.students ?? '不展示';
      el('active').textContent = data.active ?? '不展示';
      el('course-count').textContent = data.courses.length;
      el('points').textContent = data.courses.reduce((n, c) => n + c.points, 0);
      table(
        'courses',
        data.courses.map((c) => {
          const count = document.createElement('div');
          count.className = 'progress';
          const bar = document.createElement('progress');
          bar.max = c.points || 1;
          bar.value = c.documents;
          bar.setAttribute('aria-label', c.name + '正文覆盖');
          count.append(bar, c.documents + ' / ' + c.points);
          return [c.name, count, c.learners];
        }),
        3,
      );
      table(
        'boards',
        data.boards.map((b) => [b.name, b.posts, b.replies, b.participants]),
        4,
      );
      table(
        'events',
        data.events.map((e) => [e.title, e.registrations]),
        2,
      );
      document
        .querySelectorAll('[data-days]')
        .forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days)));
      show('overview');
    } catch (error) {
      if (current !== version) return;
      show('');
      el('notice').textContent = error.message;
    }
  }
  function select() {
    if (!details) return;
    version++;
    const profile = location.hash === '#profile' || !details.canObserve;
    el('notice').textContent = '';
    el('tabs')
      .querySelectorAll('a')
      .forEach((a) =>
        a.classList.toggle('selected', a.hash === (profile ? '#profile' : '#overview')),
      );
    if (profile) show('profile');
    else overview(30);
  }
  el('teacher-info').onsubmit = async (e) => {
    e.preventDefault();
    const save = e.target.querySelector('button');
    save.disabled = true;
    try {
      await service('/me', 'PUT', {
        displayName: el('alias').value,
        education: el('education').value,
        publishEducation: el('publish').checked,
      });
      el('saved').textContent = '资料已保存';
    } catch (error) {
      el('saved').textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
  document
    .querySelectorAll('[data-days]')
    .forEach((b) => (b.onclick = () => overview(Number(b.dataset.days))));
  async function roster() {
    const data = await service('/manage');
    table(
      'accounts',
      data.accounts.map((account) => {
        const action = document.createElement('button');
        action.textContent = account.enabled ? '撤销' : '授予查看权';
        action.disabled = account.pending && !account.enabled;
        action.onclick = async () => {
          if (
            !confirm(
              '确认' +
                action.textContent +
                '：' +
                account.username +
                '？' +
                (account.pending ? '初始密码将同时失效。' : ''),
            )
          )
            return;
          action.disabled = true;
          try {
            await service('/manage/' + encodeURIComponent(account.uid), 'PUT', {
              enabled: !account.enabled,
            });
            await roster();
          } catch (error) {
            el('result').textContent = error.message;
            action.disabled = false;
          }
        };
        return [
          account.username,
          account.pending
            ? account.enabled
              ? account.expired
                ? '已过期'
                : '待首次登录'
              : '已撤销'
            : account.enabled && account.active
              ? '可查看'
              : '未授权',
          action,
        ];
      }),
      3,
    );
  }
  let manifest;
  const submit = el('batch').querySelector('button');
  el('file').onchange = async () => {
    submit.disabled = true;
    manifest = null;
    const file = el('file').files[0];
    if (!file) return;
    try {
      if (file.size > 10000) throw new Error();
      const parsed = JSON.parse(await file.text());
      if (file !== el('file').files[0]) return;
      if (
        !Array.isArray(parsed.accounts) ||
        !parsed.accounts.length ||
        parsed.accounts.length > 15 ||
        parsed.accounts.some(
          (a) =>
            !/^ee_teacher_[a-z0-9]{6}_[0-9]{2}$/.test(a.username) ||
            !/^[a-f0-9]{64}$/.test(a.digest),
        )
      )
        throw new Error();
      manifest = {
        accounts: parsed.accounts.map(({ username, digest }) => ({ username, digest })),
      };
      el('result').textContent = manifest.accounts.map((a) => a.username).join('、');
      submit.textContent = '确认创建 ' + manifest.accounts.length + ' 个账号';
      submit.disabled = false;
    } catch {
      el('result').textContent = '请选择有效的开户清单';
    }
  };
  el('batch').onsubmit = async (e) => {
    e.preventDefault();
    if (!manifest || submit.disabled) return;
    submit.disabled = true;
    el('file').disabled = true;
    try {
      const data = await service('/manage', 'POST', manifest);
      el('result').textContent = '已创建 ' + data.created + ' 个管理教师账号，初始密码 30 天内有效';
      manifest = null;
      e.target.reset();
      await roster();
    } catch (error) {
      el('result').textContent = error.message;
    } finally {
      el('file').disabled = false;
      submit.disabled = !manifest;
    }
  };
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === 'free_bbs_auth_token') location.reload();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload();
  });
  async function start() {
    if (!token) {
      location.replace(admin ? '/login' : '/teacher-login');
      return;
    }
    const { user } = await api('/auth/me');
    el('identity').textContent = '@' + user.username;
    if (admin) {
      el('heading').textContent = '管理教师';
      await roster();
      show('manage');
      el('notice').textContent = '';
      return;
    }
    details = await service('/me');
    el('overview-link').hidden = !details.canObserve;
    el('tabs').hidden = false;
    el('alias').value = details.displayName;
    el('education').value = details.education;
    el('publish').checked = details.publishEducation;
    window.addEventListener('hashchange', select);
    select();
  }
  start().catch((error) => {
    el('notice').textContent = error.message;
  });
})();
