(() => {
  const el = (id) => document.getElementById(id);
  const token = localStorage.getItem('free_bbs_auth_token');
  const admin = window.location.hash === '#manage';
  const sections = ['manage', 'overview', 'materials', 'profile'];
  const categories = {
    management: '本系管理教师',
    teaching: '本系教学教师',
    other: '其他院系教师',
  };
  let details;
  let version = 0;
  function show(id) {
    for (const name of sections) el(name).hidden = name !== id;
  }
  async function api(path, method = 'GET', body = undefined) {
    if (!token || localStorage.getItem('free_bbs_auth_token') !== token)
      throw new Error('登录状态已改变，请刷新');
    const response = await fetch(`/api${path}`, {
      method,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    if (localStorage.getItem('free_bbs_auth_token') !== token)
      throw new Error('登录状态已改变，请刷新');
    if (!response.ok)
      throw Object.assign(new Error(data.message || '请求未完成，请稍后重试'), {
        status: response.status,
      });
    return data;
  }
  const service = (path, ...rest) => api(`/teacher-observer${path}`, ...rest);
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
    version += 1;
    const current = version;
    el('notice').textContent = '正在获取学情概览…';
    try {
      const data = await service(`/overview?days=${days}`);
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
          bar.setAttribute('aria-label', `${c.name}正文覆盖`);
          count.append(bar, `${c.documents} / ${c.points}`);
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
  function workspaceTab({ canObserve, managedCourses }, hash) {
    if (hash === '#profile') return 'profile';
    if (hash === '#materials') return 'materials';
    if (canObserve) return 'overview';
    return managedCourses?.length ? 'materials' : 'profile';
  }
  function showCourses(courses = []) {
    el('materials-note').textContent = courses.length
      ? '选择课程，进入课程页面管理资料。'
      : '暂未分配课程资料权限。如需管理课程资料，请联系管理员。';
    el('material-links').replaceChildren(
      ...courses.map(({ slug, name }) => {
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.href = `/course?course=${encodeURIComponent(slug)}`;
        link.textContent = name;
        row.append(link);
        return row;
      }),
    );
  }
  function select() {
    if (!details) return;
    version += 1;
    const tab = workspaceTab(details, window.location.hash);
    el('notice').textContent = '';
    el('tabs')
      .querySelectorAll('a')
      .forEach((a) => a.classList.toggle('selected', a.hash === `#${tab}`));
    show(tab);
    if (tab === 'overview') overview(30);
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
    .forEach((b) => b.addEventListener('click', () => overview(Number(b.dataset.days))));
  const dialog = el('assignment');
  const access = el('course-access');
  const saveAccess = el('save-access');
  const courseSearch = el('course-search');
  const choices = el('course-options');
  const feedback = el('course-feedback');
  el('cancel-access').onclick = () => dialog.close();
  dialog.oncancel = (event) => {
    if (access.inert) event.preventDefault();
  };

  function editCourses(account, courses) {
    const previousCourseManagerSlugs = account.courseManagerSlugs;
    const previous = new Set(previousCourseManagerSlugs);
    const inputs = courses.map(({ slug, name }) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = slug;
      box.checked = previous.has(slug);
      label.append(box, name);
      return { label, box, search: `${name} ${slug}`.toLowerCase() };
    });
    const selected = () => inputs.filter(({ box }) => box.checked).map(({ box }) => box.value);
    const refresh = () => {
      const query = courseSearch.value.trim().toLowerCase();
      inputs.forEach(({ label, search }) => {
        label.toggleAttribute('hidden', !search.includes(query));
      });
      const count = inputs.filter(({ label }) => !label.hidden).length;
      el('course-count-selected').textContent =
        `已选 ${selected().length} 门，共 ${courses.length} 门${query ? `，匹配 ${count} 门` : ''}`;
      saveAccess.disabled = !inputs.some(({ box }) => box.checked !== previous.has(box.value));
    };
    el('assignment-account').textContent = `@${account.username}`;
    choices.replaceChildren(...inputs.map(({ label }) => label));
    choices.scrollTop = 0;
    feedback.textContent = '';
    courseSearch.value = '';
    courseSearch.oninput = refresh;
    choices.onchange = refresh;
    access.onsubmit = async (event) => {
      event.preventDefault();
      if (access.inert || saveAccess.disabled) return;
      const courseManagerSlugs = selected();
      access.inert = true;
      feedback.textContent = '';
      try {
        await service(`/manage/${encodeURIComponent(account.uid)}/courses`, 'PUT', {
          previousCourseManagerSlugs,
          courseManagerSlugs,
        });
        dialog.close();
        el('result').textContent =
          `已保存 @${account.username} 的课程授权，共 ${courseManagerSlugs.length} 门。`;
      } catch (error) {
        if (error.status !== 409) {
          feedback.textContent = error.message;
          return;
        }
        dialog.close();
        el('result').textContent = '课程授权已被更新，本次修改未保存。请重新打开并核对。';
      } finally {
        access.inert = false;
      }
      await roster().catch((error) => {
        el('result').textContent += ` 刷新失败，请重新加载。\n${error.message}`;
      });
    };
    refresh();
    dialog.showModal();
  }
  function courseButton(account, courses) {
    const button = document.createElement('button');
    const count = account.courseManagerSlugs?.length;
    button.textContent = `分配课程（${count ?? '—'}）`;
    button.setAttribute('aria-label', `为 @${account.username} 分配课程`);
    button.disabled = !courses?.length || !Array.isArray(account.courseManagerSlugs);
    button.onclick = () => editCourses(account, courses);
    return button;
  }
  function overviewAccess(account) {
    if (account.pending) {
      const status = account.expired ? '已过期' : '待首次登录';
      return { granted: account.enabled, status: account.enabled ? status : '已撤销' };
    }
    const granted = account.canObserve ?? (account.enabled && account.active);
    return { granted, status: granted ? '可查看' : '未授权' };
  }
  async function roster() {
    version += 1;
    const current = version;
    const data = await service('/manage');
    if (current !== version) return;
    table(
      'accounts',
      data.accounts.map((account) => {
        const action = document.createElement('button');
        const { granted, status } = overviewAccess(account);
        action.textContent = granted ? '撤销查看权' : '授予查看权';
        action.disabled = account.pending && !account.enabled;
        action.onclick = async () => {
          const prompt = `确认对 @${account.username} ${action.textContent}？`;
          const warning = account.pending ? '初始密码将同时失效。' : '';
          // Preserve the explicit confirmation before changing access or revoking an initial login.
          // eslint-disable-next-line no-alert
          if (!window.confirm(prompt + warning)) return;
          action.disabled = true;
          try {
            await service(`/manage/${encodeURIComponent(account.uid)}`, 'PUT', {
              enabled: !granted,
            });
            await roster();
          } catch (error) {
            el('result').textContent = error.message;
            action.disabled = false;
          }
        };
        return [
          account.username,
          categories[account.teacherType] || '未标注',
          status,
          action,
          courseButton(account, data.courses),
        ];
      }),
      5,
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
      submit.textContent = `确认创建 ${manifest.accounts.length} 个账号`;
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
      el('result').textContent = `已创建 ${data.created} 个管理教师账号，初始密码 30 天内有效`;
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
    if (!e.key || e.key === 'free_bbs_auth_token') window.location.reload();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) window.location.reload();
  });
  async function start() {
    if (!token) {
      window.location.replace(admin ? '/login' : '/teacher-login');
      return;
    }
    const { user } = await api('/auth/me');
    el('identity').textContent = `@${user.username}`;
    if (admin) {
      el('heading').textContent = '管理教师';
      await roster();
      show('manage');
      el('notice').textContent = '';
      return;
    }
    details = await service('/me');
    const category = categories[details.teacherType];
    if (category) el('identity').textContent = `${category} · @${user.username}`;
    showCourses(details.managedCourses);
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
