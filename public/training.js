/* global API_BASE_URL, callApi, escapeHtml, userState */
(() => {
  const content = document.getElementById('training-content');
  const announcement = document.getElementById('training-announcement');
  const params = new URLSearchParams(window.location.search);
  const applySlug = params.get('apply');
  const reviewSlug = params.get('review');
  const pageCourseId = params.get('course');
  const manage = params.get('manage') === '1';
  const mine = params.get('mine') === '1';
  const register = params.get('register') === '1';
  if (applySlug) content.dataset.view = 'application';
  else if (pageCourseId) content.dataset.view = 'course';
  else if (register) content.dataset.view = 'application';
  const phases = {
    upcoming: '报名即将开始',
    open: '报名中',
    closed: '报名已截止',
    published: '录取已发布',
  };
  const formatDate = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    year: 'numeric',
  });
  const escape = (value) => escapeHtml(String(value ?? ''));
  const date = (value) => formatDate.format(value);
  const dateRange = (start, end) =>
    formatDate.formatRange?.(start, end) ?? `${date(start)} 至 ${date(end)}`;
  const button = (label, attributes = '', variant = '') =>
    `<button type="button" class="training-button${variant ? ` training-${variant}` : ''}" ${attributes}>${label}</button>`;
  const submit = (label) =>
    `<button type="submit" class="training-button training-primary">${label}</button>`;
  const link = (label, path, variant = '') =>
    `<a class="training-button${variant ? ` training-${variant}` : ''}" href="${escape(path)}">${escape(label)}</a>`;
  const route = (key, value) => `/training?${new URLSearchParams({ [key]: value })}`;
  const managementPage = route('manage', '1');
  const myCoursesPage = route('mine', '1');
  const coursePage = (id, managing = false) => route('course', id) + (managing ? '&manage=1' : '');
  const batchEndpoint = (slug) => `/batches/${encodeURIComponent(slug)}`;
  const courseEndpoint = `/courses/${encodeURIComponent(pageCourseId || '')}`;
  const backTo = (label, path) =>
    `<a class="training-back" href="${escape(path)}"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>${escape(label)}</a>`;
  const back = backTo('小班辅导', '/training');
  const empty = (message) => `<p class="training-empty">${escape(message)}</p>`;
  const errorField = '<p class="training-error" role="alert" hidden></p>';

  function api(path, method, payload) {
    return callApi(`/training${path}`, { method, body: JSON.stringify(payload) });
  }

  function setPage(title, markup, intro = '', actions = '', returnLink = '') {
    content.innerHTML =
      `<header class="training-heading">${returnLink ? `<div class="training-return">${returnLink}</div>` : ''}<div class="training-heading-copy">` +
      `<h1>${escape(title)}</h1>${intro ? `<p>${escape(intro)}</p>` : ''}</div>${
        actions ? `<div class="training-actions">${actions}</div>` : ''
      }</header>${markup}`;
    document.title = `${title} · FREE-BBS`;
    content.closest('main').dataset.pageTitle = title;
    const desktopTitle = document.querySelector('.desktop-header-title');
    if (desktopTitle) desktopTitle.textContent = title;
  }

  function tell(message) {
    announcement.textContent = message;
  }

  function showError(container, message) {
    const field = container.querySelector('.training-error');
    field.textContent = message;
    field.hidden = !message;
  }

  async function run(container, control, action) {
    if (control.disabled) return;
    control.disabled = true;
    const label = control.textContent;
    control.textContent = '处理中…';
    showError(container, '');
    try {
      await action();
    } catch (error) {
      showError(container, error.message);
    } finally {
      control.disabled = false;
      if (control.textContent === '处理中…') control.textContent = label;
    }
  }

  function bindForm(form, action) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      run(form, event.submitter || form.querySelector('[type=submit]'), () =>
        action(new FormData(form)),
      );
    });
  }

  function dialog(title, markup, { className = '' } = {}) {
    const windowElement = document.createElement('dialog');
    windowElement.className = `training-dialog ${className}`;
    windowElement.setAttribute('aria-label', title);
    windowElement.innerHTML = `<h2>${escape(title)}</h2>${markup}`;
    windowElement.addEventListener('close', () => windowElement.remove(), { once: true });
    windowElement
      .querySelector('[data-close]')
      ?.addEventListener('click', () => windowElement.close());
    document.body.append(windowElement);
    windowElement.showModal();
    return windowElement;
  }

  function localDate(value) {
    if (value === null || value === undefined) return '';
    return new Date(value + 8 * 3600000).toISOString().slice(0, 16);
  }

  const toTimestamp = (value) => Date.parse(`${value}:00+08:00`);

  function courseFacts(course) {
    return `<dl class="training-facts">${[
      ['任课老师', course.teacher || '待定'],
      ['讲师', course.lecturers.join('、') || '待定'],
      [
        '上课时间',
        course.startsAt === null ? '待定' : `${dateRange(course.startsAt, course.endsAt)}`,
      ],
      ['上课地点', course.location || '待定'],
    ]
      .map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`)
      .join('')}</dl>`;
  }

  async function copyLink(slug, control) {
    const url = new URL(route('apply', slug), window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      control.textContent = '已复制';
      tell('报名链接已复制');
      setTimeout(() => {
        control.textContent = '复制报名链接';
      }, 1800);
    } catch {
      const copy = dialog(
        '报名链接',
        `<input class="training-input" readonly aria-label="报名链接" value="${escape(url)}" />` +
          `<div class="training-actions">${button('关闭', 'data-close')}</div>`,
      );
      copy.querySelector('input').select();
    }
  }

  function courseCards(courses, managing = false) {
    const cards = courses.map((course) => {
      const path = coursePage(course.id, managing) + (mine && !managing ? '&mine=1' : '');
      const batch = course.batchTitle ? `<small>${escape(course.batchTitle)}</small>` : '';
      return `<a class="training-card" href="${escape(path)}">${batch}<h3>${escape(course.title)}</h3>${courseFacts(course)}</a>`;
    });
    return `<div class="training-grid">${cards.join('')}</div>`;
  }

  function openRegistrations(batches) {
    return batches.filter(({ phase }) => phase === 'open');
  }

  async function renderDirectory() {
    const { access, batches } = await api('/');
    const open = openRegistrations(batches);
    const allApplied = open.length > 0 && open.every(({ hasApplied }) => Boolean(hasApplied));
    const applyLabel = !allApplied
      ? '我要报名'
      : open.some((batch) => batch.assignedCourseId)
        ? '查看报名结果'
        : '修改填写内容';
    const apply = open.length
      ? link(
          applyLabel,
          open.length === 1 ? route('apply', open[0].slug) : route('register', '1'),
          'primary',
        )
      : `${button(
          '我要报名',
          'disabled aria-describedby="training-no-registration"',
          'primary',
        )}<span id="training-no-registration" class="training-action-note">暂无开放报名</span>`;
    const courses = batches
      .filter((batch) => batch.courses.length > 0)
      .map(
        (batch) =>
          `<section class="training-course-group"><h2>${escape(batch.title)}</h2>${courseCards(batch.courses)}</section>`,
      )
      .join('');
    setPage(
      '小班辅导',
      access.revoked ? empty('你的课程查看权限已暂停。') : courses || empty('暂无已发布课程。'),
      '',
      `<div class="training-entry">${apply}</div>${
        access.lecturer ? link('查看我的辅导', myCoursesPage) : ''
      }${access.staff ? link('管理小班辅导', managementPage) : ''}`,
    );
  }

  async function renderMyCourses() {
    const { batches } = await api('/?mine=1');
    const now = Date.now();
    const current = [];
    const upcoming = [];
    const unscheduled = [];
    const finished = [];
    for (const batch of batches) {
      for (const course of batch.courses) {
        const card = { ...course, batchTitle: batch.title };
        if (course.startsAt == null || course.endsAt == null) unscheduled.push(card);
        else if (course.endsAt <= now) finished.push(card);
        else if (course.startsAt > now) upcoming.push(card);
        else current.push(card);
      }
    }
    upcoming.sort((a, b) => a.startsAt - b.startsAt);
    finished.sort((a, b) => b.endsAt - a.endsAt);
    const groups = [
      ['正在上课', current],
      ['即将上课', upcoming],
      ['时间待定', unscheduled],
      ['已结束', finished],
    ];
    const sections = groups
      .filter(([, courses]) => courses.length)
      .map(
        ([title, courses]) =>
          `<section class="training-course-group"><h2>${title}</h2>${courseCards(courses)}</section>`,
      )
      .join('');
    setPage('我的辅导', sections || empty('暂无分配给你的课程。'), '', '', back);
  }

  async function renderRegistration() {
    const { batches } = await api('/');
    const open = openRegistrations(batches);
    const options = open.map(
      (batch) =>
        `<li class="training-row"><div><h2>${escape(batch.title)}</h2><p>截止时间：${date(
          batch.closesAt,
        )}（北京时间）</p></div>${link(
          batch.hasApplied && batch.assignedCourseId
            ? '查看录取结果'
            : batch.hasApplied
              ? '修改填写内容'
              : '填写报名',
          route('apply', batch.slug),
          'primary',
        )}</li>`,
    );
    setPage(
      '讲师报名',
      options.length
        ? `<ul class="training-rows">${options.join('')}</ul>`
        : empty('目前没有开放的报名。'),
      options.length > 1 ? '选择要报名的批次。' : '',
      '',
      backTo('小班辅导', '/training'),
    );
  }

  const toHex = (bytes) => Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');

  function readTrace(data) {
    // Try the non-printing page prefix, then the gray and blue pixel channels.
    for (const stride of [0, 1, 3]) {
      if (!stride && (data[0] !== 113 || data[1] !== 10)) continue;
      const available = stride
        ? Math.floor(data.length / (stride * 8))
        : Math.floor((data.length - 2) / 9);
      const header = [70, 66, 84, 49]; // FBT1
      const bytes = [];
      let limit = 6;
      for (let i = 0; i < limit && i < available; i += 1) {
        let value = 0;
        for (let j = 0; j < 8; j += 1) {
          const at = stride ? (i * 8 + j + 1) * stride - 1 : 2 + i * 9 + j;
          value = value * 2 + (data[at] % 2);
        }
        if (i < 4 && value !== header[i]) break;
        bytes.push(value);
        if (i === 5) {
          const size = bytes[4] * 256 + value;
          if (size < 29 || size > 2048) break;
          limit += size;
        }
      }
      if (limit > 6 && bytes.length === limit) return toHex(bytes.slice(6));
    }
    return null;
  }

  async function streamTrace(chunk) {
    if (chunk[0] !== 120) return readTrace(chunk);
    if (!window.DecompressionStream) return null;
    // Inspect just the beginning of each compressed stream, never render a PDF.
    const reader = new Blob([chunk])
      .stream()
      .pipeThrough(new DecompressionStream('deflate'))
      .getReader();
    const data = new Uint8Array(50000);
    let used = 0;
    try {
      while (used < data.length) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value.subarray(0, data.length - used);
        data.set(part, used);
        used += part.length;
        const mark = readTrace(data.subarray(0, used));
        if (mark) return mark;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return null;
  }

  async function hiddenTrace(bytes) {
    const marker = new TextEncoder().encode('stream');
    let remaining = 64;
    for (let i = bytes.indexOf(115); i >= 0 && remaining > 0; i = bytes.indexOf(115, i + 1)) {
      if (bytes[i - 1] === 100 || !marker.every((n, j) => bytes[i + j] === n)) continue;
      let start = i + marker.length;
      if (bytes[start] === 13) start += 1;
      if (bytes[start] !== 10) continue;
      start += 1;
      remaining -= 1;
      // Bound work on malformed or unrelated files. A short stream ends at
      // endstream; for a large illustration only its leading pixels are needed.
      let end = Math.min(bytes.length, start + 65536);
      for (let j = start; j < end; j += 1) {
        if (
          bytes[j] === 101 &&
          bytes[j + 1] === 110 &&
          bytes[j + 2] === 100 &&
          marker.every((n, k) => bytes[j + 3 + k] === n)
        ) {
          end = j;
          if (bytes[end - 1] === 10) end -= 1;
          if (bytes[end - 1] === 13 && bytes[start - 2] === 13) end -= 1;
          break;
        }
      }
      const mark = await streamTrace(bytes.subarray(start, end)).catch(() => null);
      if (mark) return mark;
    }
    return null;
  }

  async function handoutProof(file) {
    if (!file.size || file.size > 64 * 1024 * 1024)
      throw new Error('请选择不超过 64 MB 的讲义 PDF');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const marker = new TextEncoder().encode('<fb:ReceiptV1>');
    const suffix = '</fb:ReceiptV1>';
    const proof = {};
    for (let i = bytes.indexOf(marker[0]); i >= 0; i = bytes.indexOf(marker[0], i + 1)) {
      if (!marker.every((value, offset) => bytes[i + offset] === value)) continue;
      const start = i + marker.length;
      const end = start + 4096;
      const decoder = new TextDecoder();
      const receipt = decoder.decode(bytes.subarray(start, end));
      if (
        /^[a-f0-9]{4096}$/.test(receipt) &&
        decoder.decode(bytes.subarray(end, end + suffix.length)) === suffix
      ) {
        proof.receipt = receipt;
        // Restore the placeholder used when the server sealed the PDF.
        bytes.fill(48, start, end);
        proof.digest = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
      }
      break;
    }
    proof.trace = await hiddenTrace(bytes);
    if (!proof.trace && !proof.receipt)
      throw new Error('未找到下载记录或隐藏标记。旧版讲义或经过处理的文件可能无法核验。');
    return proof;
  }

  function openHandoutVerification() {
    const modal = dialog(
      '核验讲义下载账号',
      `<form class="training-form">` +
        `<p>请选择本站下载的原始 PDF。仅发送加密记录和文件摘要，不上传讲义。</p>` +
        `<label>讲义文件<input required type="file" name="pdf" accept=".pdf,application/pdf"></label>` +
        `<div role="status"></div>${
          errorField
        }<div class="training-actions">${button('关闭', 'data-close')}${submit('核验')}</div></form>`,
    );
    const form = modal.querySelector('form');
    const input = form.elements.pdf;
    const result = form.querySelector('[role=status]');
    input.addEventListener('change', () => {
      result.replaceChildren();
      showError(form, '');
    });
    bindForm(form, async (data) => {
      result.replaceChildren();
      input.disabled = true;
      try {
        const proof = await handoutProof(data.get('pdf'));
        const { record, intact } = await api('/downloads/verify', 'POST', proof);
        result.innerHTML = `${
          intact
            ? '<p><strong>原始文件核验通过</strong></p>'
            : '<p><strong>仅找到隐藏标记，文件完整性未通过核验。</strong> 标记可能被复制，以下信息仅供排查。</p>'
        }<dl class="training-facts">${[
          ['下载人', record.fullName],
          ['学号', record.studentId],
          ['用户 ID', record.userId],
          ['讲义', record.title],
          ['下载时间', `${date(record.issuedAt)}（北京时间）`],
        ]
          .map(([key, value]) => `<div><dt>${key}</dt><dd>${escape(value)}</dd></div>`)
          .join('')}</dl><p>核验结果仅表明下载时使用的账号，无法判断是谁转发了文件。</p>`;
      } finally {
        input.disabled = false;
      }
    });
  }

  async function renderManagement() {
    const { access, batches } = await api('/?manage=1');
    const actions =
      (access.minister ? button('新建报名批次', 'id="training-new"', 'primary') : '') +
      (access.minister && !access.revoked ? button('核验讲义', 'id="training-verify"') : '') +
      (access.admin ? link('用户管理', '/adminusers') : '');
    const reviewLabels = { open: '讲师分配', published: '录取名单', closed: '审核与排班' };
    const markup = batches
      .map((batch) => {
        const reviewLabel = reviewLabels[batch.phase] || '查看已提交人员';
        const tools =
          (access.minister ? link(reviewLabel, route('review', batch.slug), 'primary') : '') +
          (access.minister ? button('复制报名链接', `data-copy="${escape(batch.slug)}"`) : '') +
          (access.minister
            ? button('修改发布状态', `data-edit-status="${escape(batch.slug)}"`)
            : '') +
          (access.minister && batch.phase !== 'published'
            ? button('修改截止日期', `data-edit-deadline="${escape(batch.slug)}"`)
            : '') +
          link('打开报名页', route('apply', batch.slug)) +
          (access.admin && batch.phase === 'open'
            ? button('截止报名', `data-close-registration="${escape(batch.slug)}"`, 'danger')
            : '');
        return (
          `<section class="training-batch"><header class="training-section-heading">` +
          `<div><div class="training-batch-title"><h2>${escape(batch.title)}</h2>` +
          `<span class="training-phase" data-phase="${escape(batch.phase)}">${phases[batch.phase]}</span></div>` +
          `<p>报名时间：${date(batch.opensAt)} 至 ${date(batch.closesAt)}（北京时间）</p></div>` +
          `<div class="training-actions">${tools}</div></header>${
            batch.courses.length ? courseCards(batch.courses, true) : ''
          }</section>`
        );
      })
      .join('');
    setPage(
      '管理小班辅导',
      markup || empty('暂无小班辅导批次。'),
      '',
      actions,
      backTo('小班辅导', '/training'),
    );
    content.querySelector('#training-verify')?.addEventListener('click', openHandoutVerification);
    content.querySelector('#training-new')?.addEventListener('click', openBatchForm);
    content.querySelectorAll('[data-copy]').forEach((control) => {
      control.addEventListener('click', () => copyLink(control.dataset.copy, control));
    });
    content.querySelectorAll('[data-edit-status]').forEach((control) => {
      const batch = batches.find(({ slug }) => slug === control.dataset.editStatus);
      control.addEventListener('click', () => openStatusDialog(batch, renderManagement));
    });
    content.querySelectorAll('[data-edit-deadline]').forEach((control) => {
      const batch = batches.find(({ slug }) => slug === control.dataset.editDeadline);
      control.addEventListener('click', () => openDeadlineDialog(batch));
    });
    content.querySelectorAll('[data-close-registration]').forEach((control) => {
      const batch = batches.find(({ slug }) => slug === control.dataset.closeRegistration);
      control.addEventListener('click', () => openCloseRegistrationDialog(batch));
    });
  }

  function openCloseRegistrationDialog(batch) {
    const modal = dialog(
      '截止报名',
      `<form class="training-form"><p>「${escape(batch.title)}」将立即停止接收新报名，随后可进入审核与排班。</p>` +
        `${errorField}<div class="training-actions">${button('取消', 'data-close')}${submit(
          '确认截止',
        )}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async () => {
      await api(`${batchEndpoint(batch.slug)}/close`, 'POST');
      modal.close();
      await renderManagement();
      tell('报名已截止');
    });
  }

  function openStatusDialog(batch, onUpdated = renderManagement) {
    const defaultStatus = batch.phase === 'open' || batch.phase === 'published' ? 'closed' : 'open';
    const withdrawNotice =
      batch.phase === 'published'
        ? '<p>撤回「录取已发布」状态后，将清除已发布的录取分配和讲师邀请，保留全部已提交报名名单、志愿与审核决定，可重新排班并再次发布。</p>'
        : '';
    const defaultCloseValue = batch.closesAt > Date.now() ? localDate(batch.closesAt) : '';
    const modal = dialog(
      '修改发布状态',
      `<form class="training-form">` +
        `<p>「${escape(batch.title)}」当前状态：${escape(phases[batch.phase])}（报名时间：${date(
          batch.opensAt,
        )} 至 ${date(batch.closesAt)}，北京时间）。</p>` +
        `${withdrawNotice}` +
        `<label>目标发布状态<select name="status">` +
        `<option value="open" ${defaultStatus === 'open' ? 'selected' : ''}>报名中（开放讲师报名）</option>` +
        `<option value="closed" ${defaultStatus === 'closed' ? 'selected' : ''}>报名已截止（停止报名，进入审核与排班）</option>` +
        `</select></label>` +
        `<label data-status-deadline>报名截止时间（北京时间）<input name="closesAt" type="datetime-local" value="${defaultCloseValue}"></label>` +
        `<p>如需设为「录取已发布」，请切换为「报名已截止」后进入「审核与排班」完成排班并发布。</p>` +
        `${errorField}<div class="training-actions">${button('取消', 'data-close')}${submit(
          '保存发布状态',
        )}</div></form>`,
    );
    const form = modal.querySelector('form');
    const select = form.querySelector('select[name="status"]');
    const deadlineRow = form.querySelector('[data-status-deadline]');
    const deadlineInput = deadlineRow.querySelector('input');
    function syncDeadlineVisibility() {
      const opening = select.value === 'open';
      deadlineRow.hidden = !opening;
      deadlineInput.required = opening;
    }
    syncDeadlineVisibility();
    select.addEventListener('change', syncDeadlineVisibility);
    bindForm(form, async (values) => {
      const status = values.get('status');
      const closesAtValue = values.get('closesAt');
      const payload =
        status === 'open'
          ? { status, closesAt: closesAtValue ? toTimestamp(closesAtValue) : null }
          : { status };
      await api(`${batchEndpoint(batch.slug)}/status`, 'PUT', payload);
      modal.close();
      await onUpdated();
      tell('发布状态已更新');
    });
  }

  function openDeadlineDialog(batch) {
    const reopenHint =
      batch.phase === 'closed' ? '将截止时间调整到当前时间之后，将重新开放本期讲师报名。' : '';
    const modal = dialog(
      '修改报名截止日期',
      `<form class="training-form"><p>「${escape(batch.title)}」当前报名时间为 ${date(
        batch.opensAt,
      )} 至 ${date(batch.closesAt)}（北京时间）。${reopenHint}</p>` +
        `<label>新的报名截止时间（北京时间）<input name="closesAt" type="datetime-local" value="${localDate(
          batch.closesAt,
        )}" required></label>${errorField}<div class="training-actions">${button(
          '取消',
          'data-close',
        )}${submit('保存截止时间')}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async (values) => {
      await api(`${batchEndpoint(batch.slug)}/deadline`, 'PUT', {
        closesAt: toTimestamp(values.get('closesAt')),
      });
      modal.close();
      await renderManagement();
      tell('报名截止时间已更新');
    });
  }

  function openBatchForm() {
    const modal = dialog(
      '新建报名批次',
      `<form class="training-form">` +
        `<label>批次名称<input name="title" maxlength="100" required></label>` +
        `<div class="training-columns"><label>报名开始（北京时间）<input name="opensAt" type="datetime-local" required></label>` +
        `<label>报名截止（北京时间）<input name="closesAt" type="datetime-local" required></label></div>` +
        `<fieldset><legend>所需课堂</legend><div id="training-offered" class="training-stack"></div>${button(
          '添加课堂',
          'data-add',
        )}</fieldset>${errorField}<div class="training-actions">${button(
          '取消',
          'data-close',
        )}${submit('创建报名批次')}</div></form>`,
    );
    const form = modal.querySelector('form');
    const offered = form.querySelector('#training-offered');
    const add = form.querySelector('[data-add]');
    function addCourse() {
      const row = document.createElement('div');
      row.className = 'training-offered-row';
      row.innerHTML =
        `<label>科目<input name="courseTitle" maxlength="100" required></label>` +
        `<label>任课老师<input name="teacher" maxlength="100"></label>` +
        `<label>讲师名额<input name="capacity" type="number" min="1" max="20" value="1" required></label>${button(
          '移除',
          'data-remove',
        )}`;
      row.querySelector('[data-remove]').addEventListener('click', () => {
        if (offered.childElementCount > 1) row.remove();
        add.disabled = false;
      });
      offered.append(row);
      add.disabled = offered.childElementCount >= 40;
      return row;
    }
    addCourse();
    form.elements.opensAt.value = localDate(Date.now());
    add.addEventListener('click', () => addCourse().querySelector('input').focus());
    bindForm(form, async (values) => {
      const teachers = values.getAll('teacher');
      const capacities = values.getAll('capacity');
      await api('/batches', 'POST', {
        title: values.get('title'),
        opensAt: toTimestamp(values.get('opensAt')),
        closesAt: toTimestamp(values.get('closesAt')),
        courses: values.getAll('courseTitle').map((title, index) => ({
          title,
          teacher: teachers[index],
          capacity: Number(capacities[index]),
        })),
      });
      modal.close();
      await renderManagement();
      tell('报名批次已创建');
    });
  }

  function normalizeStrokes(value) {
    let current = value;
    for (let depth = 0; depth < 2 && typeof current === 'string'; depth += 1) {
      try {
        current = JSON.parse(current);
      } catch {
        return [];
      }
    }
    if (current && !Array.isArray(current) && Array.isArray(current.strokes)) {
      current = current.strokes;
    }
    if (!Array.isArray(current)) return [];
    return current.filter(
      (stroke) =>
        Array.isArray(stroke) &&
        stroke.length > 0 &&
        stroke.every(
          (point) =>
            Array.isArray(point) &&
            point.length === 2 &&
            Number.isFinite(point[0]) &&
            Number.isFinite(point[1]),
        ),
    );
  }

  function paintSignature(canvas, strokes) {
    const validStrokes = normalizeStrokes(strokes);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#19343b';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    validStrokes.forEach((stroke) => {
      ctx.beginPath();
      stroke.forEach(([x, y], index) => {
        const point = [(x * canvas.width) / 1000, (y * canvas.height) / 1000];
        if (index) ctx.lineTo(...point);
        else ctx.moveTo(...point);
      });
      if (stroke.length === 1) {
        const [[x, y]] = stroke;
        ctx.arc((x * canvas.width) / 1000, (y * canvas.height) / 1000, 2, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.stroke();
    });
  }

  function captureSignature(previous, onSave) {
    const modal = dialog(
      '手写签名',
      `<canvas class="training-canvas" width="1000" height="360" aria-label="手写签名区域"></canvas>${
        errorField
      }<div class="training-actions">${button('取消', 'data-close')}${button(
        '清除',
        'data-clear',
      )}${button('使用此签名', 'data-save')}</div>`,
      { className: 'training-signature' },
    );
    const canvas = modal.querySelector('canvas');
    const strokes = structuredClone(normalizeStrokes(previous));
    let current = null;
    let pointer = null;
    const redraw = () => paintSignature(canvas, strokes);
    function record(event) {
      const rect = canvas.getBoundingClientRect();
      const rotated = matchMedia('(pointer: coarse) and (orientation: portrait)').matches;
      const x = rotated
        ? (event.clientY - rect.top) / rect.height
        : (event.clientX - rect.left) / rect.width;
      const y = rotated
        ? (rect.right - event.clientX) / rect.width
        : (event.clientY - rect.top) / rect.height;
      const point = [x, y].map((coordinate) =>
        Math.round(Math.max(0, Math.min(1, coordinate)) * 1000),
      );
      const last = current.at(-1);
      if (!last || last[0] !== point[0] || last[1] !== point[1]) current.push(point);
      redraw();
    }
    canvas.addEventListener('pointerdown', (event) => {
      if (pointer !== null || event.button !== 0) return;
      if (strokes.length >= 100 || strokes.flat().length >= 5000) return;
      pointer = event.pointerId;
      current = [];
      strokes.push(current);
      canvas.setPointerCapture(pointer);
      record(event);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (event.pointerId === pointer && strokes.flat().length < 5000) record(event);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => {
      canvas.addEventListener(type, (event) => {
        if (event.pointerId === pointer) {
          current = null;
          pointer = null;
        }
      });
    });
    modal.querySelector('[data-clear]').addEventListener('click', () => {
      strokes.length = 0;
      redraw();
    });
    modal.querySelector('[data-save]').addEventListener('click', () => {
      if (
        !strokes.some(([first, ...rest]) =>
          rest.some(([x, y]) => Math.hypot(x - first[0], y - first[1]) >= 15),
        )
      ) {
        showError(modal, '请在签名区域完成手写签名');
        return;
      }
      modal.close();
      onSave(strokes);
    });
    redraw();
  }

  function showSignature(container, strokes) {
    const canvas = container?.querySelector('canvas');
    if (!canvas) return;
    paintSignature(canvas, normalizeStrokes(strokes));
    canvas.hidden = false;
  }

  async function renderApplication() {
    const endpoint = batchEndpoint(applySlug);
    const batch = await api(endpoint);
    const { application } = batch;
    const intro = `${date(batch.opensAt)} 至 ${date(batch.closesAt)}（北京时间）`;
    if (application?.assignedCourses?.length) {
      setPage(
        `${batch.title} · 讲师报名`,
        `<section class="training-panel"><h2>已录取的课程</h2><ul class="training-rows">${application.assignedCourses
          .map(
            (course) =>
              `<li class="training-row"><strong>${escape(course.title)}</strong>${link('管理课程', coursePage(course.id, true))}</li>`,
          )
          .join('')}</ul></section>`,
        intro,
        link('我的辅导', myCoursesPage, 'primary'),
        back,
      );
      return;
    }
    if (application && batch.phase !== 'open') {
      let status = '报名已提交。录取发布后可在这里查看结果。';
      if (batch.phase === 'published') {
        status = application.assignedCourse
          ? `你已被录取为「${application.assignedCourse}」的讲师。`
          : '本期报名未录取。';
      }
      setPage(`${batch.title} · 讲师报名`, empty(status), intro, '', back);
      return;
    }
    if (batch.phase !== 'open') {
      setPage(`${batch.title} · 讲师报名`, empty(phases[batch.phase]), intro, '', back);
      return;
    }
    const editing = Boolean(application);
    const submittedNote = editing
      ? `<p>你已提交本期报名（上次提交：${date(application.submittedAt)}），报名截止前可随时修改填写内容并保存。</p>`
      : '';
    const yesChecked = editing && application.isLexue === true ? 'checked' : '';
    const noChecked = editing && application.isLexue === false ? 'checked' : '';
    const markup =
      `<form class="training-form training-panel">` +
      `${submittedNote}${
        application?.releasedPreferences?.length
          ? `<p>以下志愿已公布讲师，不再参与排班：${escape(application.releasedPreferences.join('、'))}。你仍可调整其他志愿。</p>`
          : ''
      }<fieldset><legend>报名课堂</legend><p>同一讲师可同时讲授多门课，请只填写愿意讲授的科目。用「上移」「下移」调整志愿顺位。</p>` +
      `<div class="training-inline"><label class="visually-hidden" for="training-pick">选择报名科目</label>` +
      `<select id="training-pick"><option value="">选择科目</option>${batch.courses
        .map(({ id, title }) => `<option value="${id}">${escape(title)}</option>`)
        .join('')}<option value="custom">其他，请输入</option></select>${button(
        '添加志愿',
        'id="training-add-preference"',
      )}</div>` +
      `<div id="training-custom" hidden class="training-inline"><label class="visually-hidden" for="training-custom-title">自选科目</label>` +
      `<input id="training-custom-title" placeholder="输入科目名称" maxlength="100"></div>` +
      `<ol id="training-preferences" class="training-stack"></ol></fieldset>` +
      `<label>自我介绍<textarea name="introduction" rows="5" maxlength="5000" required ` +
      `placeholder="请说明你的报名原因和优势，包括但不限于成绩、辅导经验等">${
        editing ? escape(application.introduction || '') : ''
      }</textarea></label>` +
      `<fieldset><legend>是否乐学讲师</legend><p>本题仅用于确认补助发放方式，不作为报名审核参考。</p>` +
      `<div class="training-options"><label><input type="radio" name="lexue" value="yes" ${yesChecked} required>是</label>` +
      `<label><input type="radio" name="lexue" value="no" ${noChecked} required>否</label></div></fieldset>` +
      `<fieldset><legend>签字确认</legend><p>我保证本次问卷为（${escape(
        batch.fullName,
      )}）本人填写，若被录取为讲师，如无特殊原因将听从电子系学生科协学培部对于讲授科目的安排。</p>` +
      `<canvas class="training-signature-preview" width="500" height="180" aria-label="签名预览" hidden></canvas>${button(
        '手写签名',
        'id="training-sign"',
      )}</fieldset>${errorField}<div class="training-actions">${submit(
        editing ? '保存修改' : '提交报名',
      )}</div></form>`;
    setPage(`${batch.title} · ${editing ? '修改填写内容' : '讲师报名'}`, markup, intro, '', back);
    const form = content.querySelector('form');
    const pick = form.querySelector('#training-pick');
    const custom = form.querySelector('#training-custom');
    const titleInput = custom.querySelector('input');
    const list = form.querySelector('ol');
    const preferences = editing
      ? (application.preferences || []).map(({ courseId: preferredId, title, offered }) => ({
          title,
          value: offered ? preferredId : title,
        }))
      : [];
    const initialStrokes = editing ? normalizeStrokes(application.signature) : [];
    let signed = initialStrokes.length ? initialStrokes : null;

    function renderPreferences() {
      list.innerHTML = preferences
        .map(
          ({ title }, index) =>
            `<li class="training-preference"><strong>${index + 1}. ${escape(title)}</strong>` +
            `<div class="training-actions">${button(
              '上移',
              `data-change="-1" ${index === 0 ? 'disabled' : ''}`,
            )}${button(
              '下移',
              `data-change="1" ${index === preferences.length - 1 ? 'disabled' : ''}`,
            )}${button('移除', 'data-change="0"')}</div></li>`,
        )
        .join('');
    }
    renderPreferences();
    pick.addEventListener('change', () => {
      custom.hidden = pick.value !== 'custom';
      if (!custom.hidden) titleInput.focus();
    });
    form.querySelector('#training-add-preference').addEventListener('click', () => {
      const item = batch.courses.find(({ id }) => String(id) === pick.value);
      const title = item?.title || (pick.value === 'custom' ? titleInput.value.trim() : '');
      if (!title) {
        showError(form, '请选择科目或输入自选科目名称');
        return;
      }
      const key = (value) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
      if (preferences.some((preference) => key(preference.title) === key(title))) {
        showError(form, '该科目已经添加');
        return;
      }
      if (preferences.length >= 20) {
        showError(form, '最多可填写 20 个志愿');
        return;
      }
      preferences.push({ title, value: item?.id || title });
      titleInput.value = '';
      showError(form, '');
      renderPreferences();
    });
    titleInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        form.querySelector('#training-add-preference').click();
      }
    });
    list.addEventListener('click', (event) => {
      const control = event.target.closest('[data-change]');
      if (!control) return;
      const index = Array.from(list.children).indexOf(control.closest('li'));
      const delta = Number(control.dataset.change);
      const [moved] = preferences.splice(index, 1);
      if (delta) preferences.splice(index + delta, 0, moved);
      renderPreferences();
      list.children[Math.min(index + delta, list.children.length - 1)]
        ?.querySelector('button:not(:disabled)')
        ?.focus();
    });
    const sign = form.querySelector('#training-sign');
    if (signed) {
      showSignature(form, signed);
      sign.textContent = '重新签名';
    }
    sign.addEventListener('click', () =>
      captureSignature(signed, (strokes) => {
        signed = strokes;
        showSignature(form, signed);
        sign.textContent = '重新签名';
      }),
    );
    bindForm(form, async (values) => {
      if (!preferences.length) throw new Error('请添加至少一个报名科目');
      if (!signed) throw new Error('请完成手写签名');
      await api(`${endpoint}/applications`, editing ? 'PUT' : 'POST', {
        introduction: values.get('introduction'),
        isLexue: values.get('lexue') === 'yes',
        preferences: preferences.map(({ value }) => value),
        signature: signed,
      });
      await renderApplication();
      tell(editing ? '报名内容已更新' : '讲师报名问卷填写成功');
    });
  }

  async function renderInvitation() {
    const endpoint = `/invitations/${encodeURIComponent(params.get('invitation'))}`;
    const invitation = await api(endpoint);
    const { title, batchTitle, courseId, startsAt, endsAt, location, confirmedAt } = invitation;
    setPage(
      '小班辅导讲师邀请',
      `<section class="training-panel"><h2>${escape(title)}</h2><p>${escape(batchTitle)}</p>` +
        `<p>${startsAt && endsAt ? dateRange(startsAt, endsAt) : '时间待定'} · ${escape(location || '地点待定')}</p>${
          confirmedAt
            ? `<p>你已确认担任本课讲师。</p>${link('管理课程', coursePage(courseId, true), 'primary')}`
            : `<p>确认后，你的姓名会出现在课程讲师名单中，你可以管理本课的上课安排和资料。</p>${errorField}` +
              `<div class="training-actions">${button('确认授课', 'data-confirm', 'primary')}</div>`
        }</section>`,
      '',
      '',
      back,
    );
    const confirm = content.querySelector('[data-confirm]');
    confirm?.addEventListener('click', () =>
      run(content, confirm, async () => {
        await api(`${endpoint}/confirm`, 'POST', {});
        await renderInvitation();
      }),
    );
  }

  function openInvitationDialog(course, batch, invited) {
    const modal = dialog(
      `${course.title} · 邀请讲师`,
      '<p>搜索全站用户。对方会收到邮件和站内通知，确认授课后才会列入讲师名单。</p>' +
        '<form class="training-inline"><label>姓名、用户名或学号<input type="search" name="q" maxlength="64" required></label>' +
        `${submit('搜索')}${errorField}</form>` +
        '<form class="training-form"><div class="training-stack training-candidates" data-results aria-live="polite"></div>' +
        `${errorField}<div class="training-actions">${button('更多结果', 'data-more hidden')}${button('取消', 'data-close')}${submit('发送邀请')}</div></form>`,
    );
    const [search, send] = modal.querySelectorAll('form');
    const results = send.querySelector('[data-results]');
    const more = send.querySelector('[data-more]');
    const action = send.querySelector('[type=submit]');
    let query;
    let offset;
    action.disabled = true;
    async function load() {
      const data = await api(`/lecturer-candidates?${new URLSearchParams({ q: query, offset })}`);
      results.insertAdjacentHTML(
        'beforeend',
        data.users
          .map((item) => {
            const reason = invited.some((i) => i.userId === item.id) ? '已邀请' : item.unavailable;
            return (
              `<label><input type="radio" required name="user" value="${item.id}" ${reason ? 'disabled' : ''}>` +
              `<span>${escape(item.fullName)} · @${escape(item.username)}${reason ? ` · ${escape(reason)}` : ''}</span></label>`
            );
          })
          .join('') || empty('没有匹配的用户，请换个关键词。'),
      );
      offset += data.users.length;
      more.hidden = !data.hasMore;
    }
    bindForm(search, async (values) => {
      query = values.get('q').trim();
      offset = 0;
      results.replaceChildren();
      more.hidden = true;
      action.disabled = true;
      showError(send, '');
      await load();
    });
    more.addEventListener('click', () =>
      run(send, more, async () => {
        const searchButton = search.querySelector('[type=submit]');
        searchButton.disabled = true;
        try {
          await load();
        } finally {
          searchButton.disabled = false;
        }
      }),
    );
    send.addEventListener('change', () => {
      action.disabled = false;
    });
    bindForm(send, async (values) => {
      const result = await api(
        `${batchEndpoint(batch.slug)}/courses/${course.id}/invitations`,
        'POST',
        {
          revision: batch.revision,
          userId: Number(values.get('user')),
        },
      );
      await renderReview();
      modal.close();
      tell(result.message);
    });
  }

  function invitationPanel(courses, applications, invitations, batch) {
    const taken = new Set(applications.flatMap((app) => app.preferences.map((p) => p.courseId)));
    const vacant = courses.filter((course) => course.capacity && !taken.has(course.id));
    const markup = vacant.length
      ? `<section class="training-panel"><h2>无人报名的课程</h2>` +
        `<p>可从全站用户中邀请讲师。报名期间如有人先报名，未确认的邀请将失效。</p>` +
        `<ul class="training-stack training-placements">${vacant
          .map((course) => {
            const invited = invitations.filter((i) => i.courseId === course.id);
            return `<li class="training-row"><div><h3>${escape(course.title)}</h3><p>剩余可邀请名额 ${course.capacity - invited.length} / ${course.capacity}</p></div>${
              invited.length < course.capacity
                ? button(
                    '邀请讲师',
                    `data-invite="${course.id}" aria-label="邀请讲师 · ${escape(course.title)}"`,
                  )
                : ''
            }</li>${invited
              .map(
                (item) =>
                  `<li class="training-row"><div><strong>${escape(item.fullName)}</strong> · @${escape(item.username)} · ${item.confirmedAt ? '已确认' : '等待确认'}</div>${button(
                    item.confirmedAt ? '撤回分配' : '撤回邀请',
                    `data-withdraw="${item.id}"`,
                  )}</li>`,
              )
              .join('')}`;
          })
          .join('')}</ul></section>`
      : '';
    function bind() {
      content.querySelectorAll('[data-invite]').forEach((control) => {
        const course = vacant.find((c) => c.id === Number(control.dataset.invite));
        control.addEventListener('click', () =>
          openInvitationDialog(
            course,
            batch,
            invitations.filter((i) => i.courseId === course.id),
          ),
        );
      });
      content.querySelectorAll('[data-withdraw]').forEach((control) => {
        control.addEventListener('click', () => {
          const item = invitations.find((i) => i.id === Number(control.dataset.withdraw));
          const course = vacant.find((c) => c.id === item.courseId);
          const modal = dialog(
            control.textContent,
            `<form class="training-form"><p>确定撤回「${escape(course.title)}」对 ${escape(item.fullName)} 的讲师安排吗？原邀请链接将失效。</p>` +
              `${errorField}<div class="training-actions">${button('取消', 'data-close')}${submit('确认撤回')}</div></form>`,
          );
          bindForm(modal.querySelector('form'), async () => {
            await api(`${batchEndpoint(batch.slug)}/invitations/${item.id}`, 'DELETE', {
              revision: batch.revision,
            });
            await renderReview();
            modal.close();
            tell('已撤回讲师安排');
          });
        });
      });
    }
    return { markup, bind };
  }

  function earlyLecturers(courses, applications, batch, endpoint, placements, open) {
    const byCourse = new Map(
      courses.map((course) => [course.id, { course, candidates: [], names: [] }]),
    );
    for (const applicant of applications) {
      applicant.preferences.forEach(({ courseId, decision }, index) => {
        const row = byCourse.get(courseId);
        const selected = placements.has(`${applicant.id}:${courseId}`);
        const unavailable = decision === 'deny' ? '已否决' : '';
        row.candidates.push({ applicant, rank: index + 1, selected, unavailable });
        if (selected) row.names.push(applicant.fullName);
      });
    }

    const rows = [...byCourse.values()].filter((row) =>
      open ? row.candidates.length : row.names.length,
    );
    const markup = !rows.length
      ? ''
      : `<section class="training-panel"><h2>${open ? '提前分配讲师' : '已提前发布的课程'}</h2>${
          open
            ? '<p>发布后立即公开本课和讲师，并通知录取者。本课停止报名，其他课程继续开放。同一讲师可讲授多门课。</p>'
            : '<p>统一排班会保留以下安排。若要重新排班，请先撤回对应课程。</p>'
        }<ul class="training-stack training-placements">${rows
          .map(
            ({ course, candidates, names }) =>
              `<li class="training-row"><div><h3>${escape(course.title)}${course.offered ? '' : '（自选）'}${course.teacher ? ` <small>${escape(course.teacher)}</small>` : ''}</h3>` +
              `<p>${names.length ? '已发布' : `${candidates.length} 人报名`} · ${course.capacity ? `${course.capacity} 个讲师名额` : '待设名额'}</p></div>${
                names.length ? `<strong>${escape(names.join('、'))}</strong>` : ''
              }${button(
                names.length ? '调整分配' : '分配讲师',
                `data-lecturers="${course.id}" aria-label="${names.length ? '调整分配' : '分配讲师'} · ${escape(course.title)}"`,
              )}</li>`,
          )
          .join('')}</ul></section>`;

    function edit({ course, candidates, names }) {
      const modal = dialog(
        `${course.title} · 分配讲师`,
        `<form class="training-form">${
          course.capacity
            ? `<p>最多选 ${course.capacity} 人。发布后立即公布讲师名单，录取或被替换的讲师会收到站内通知。${names.length ? '取消全部勾选可撤回本课。' : ''}</p>`
            : '<label>自选课讲师名额<input name="capacity" type="number" min="1" max="20" value="1" required></label>'
        }<div class="training-stack training-candidates">${candidates
          .sort((a, b) => a.rank - b.rank)
          .map(
            ({ applicant, rank, selected, unavailable }) =>
              `<label><input type="checkbox" name="lecturer" value="${applicant.id}" ${selected ? 'checked' : ''} ${unavailable ? 'disabled' : ''}>` +
              `<span>${escape(applicant.fullName)}（${escape(applicant.studentId)}）· 第 ${rank} 志愿` +
              `${unavailable ? ` · ${escape(unavailable)}` : ''}</span></label>`,
          )
          .join(
            '',
          )}</div>${errorField}<div class="training-actions">${button('取消', 'data-close')}${submit('确认发布')}</div></form>`,
      );
      const form = modal.querySelector('form');
      const action = form.querySelector('[type=submit]');
      const selectedIds = () => new FormData(form).getAll('lecturer').map(Number);
      function updateAction() {
        showError(form, '');
        const selected = selectedIds();
        action.textContent = names.length && !selected.length ? '确认撤回' : '确认发布';
        action.disabled =
          selected.length === names.length &&
          selected.every((id) => placements.has(`${id}:${course.id}`));
      }
      form.addEventListener('change', updateAction);
      updateAction();
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (action.disabled) return;
        const applicationIds = selectedIds();
        const capacity = course.capacity || Number(new FormData(form).get('capacity'));
        if (applicationIds.length > capacity) {
          showError(form, `最多选择 ${capacity} 人，请先取消多余的勾选`);
          return;
        }
        run(form, action, async () => {
          await api(`${endpoint}/courses/${course.id}/lecturers`, 'PUT', {
            revision: batch.revision,
            applicationIds,
            ...(!course.capacity ? { capacity } : {}),
          });
          await renderReview();
          modal.close();
          content.querySelector(`[data-lecturers="${course.id}"]`)?.focus({ preventScroll: true });
          tell(`${course.title}的讲师安排已${applicationIds.length ? '发布' : '撤回'}`);
        });
      });
    }
    return { markup, edit: (id) => edit(byCourse.get(id)) };
  }

  async function renderReview() {
    const endpoint = batchEndpoint(reviewSlug);
    const {
      batch,
      phase: responsePhase,
      courses,
      applications,
      published,
      earlyAssignments = [],
      invitations = [],
    } = await api(`${endpoint}/review`);
    const currentPhase = responsePhase || (published ? 'published' : 'closed');
    const canReview = currentPhase === 'closed';
    const placements = new Set(
      earlyAssignments.map((item) => `${item.applicationId}:${item.courseId}`),
    );
    const confirmed = invitations.filter((i) => i.confirmedAt);
    const released = new Set([...earlyAssignments, ...confirmed].map((item) => item.courseId));
    const manual = invitationPanel(courses, applications, invitations, batch);
    const early =
      currentPhase === 'open' || placements.size
        ? earlyLecturers(
            courses,
            applications,
            batch,
            endpoint,
            placements,
            currentPhase === 'open',
          )
        : null;
    function bindEarly() {
      manual.bind();
      content.querySelectorAll('[data-lecturers]').forEach((control) => {
        control.addEventListener('click', () => early.edit(Number(control.dataset.lecturers)));
      });
    }
    const courseById = new Map(courses.map((course) => [course.id, course]));
    const applicationById = new Map(
      applications.map((application) => [application.id, application]),
    );
    const expanded = new Set(
      Array.from(content.querySelectorAll('details[open]'), (item) => item.id),
    );
    const disabled = canReview ? '' : 'disabled';
    const selected = (value, actual) => (value === actual ? 'selected' : '');
    const courseList = courses
      .filter((course) => !released.has(course.id))
      .map(
        (course) =>
          `<form class="training-inline training-review-row" data-course="${course.id}">` +
          `<strong>${escape(course.title)}${course.offered ? '' : '（自选）'}</strong>` +
          `<label>任课老师<input name="teacher" maxlength="100" value="${escape(course.teacher)}" ${
            disabled
          }></label>` +
          `<label>讲师名额<input name="capacity" type="number" min="${
            course.offered ? 1 : 0
          }" max="20" value="${course.capacity}" required ${disabled}></label>${
            canReview ? submit('保存') : ''
          }${errorField}</form>`,
      )
      .join('');
    const decisions = { accept: '保送', deny: '否决' };
    function preferenceStatus(applicantId, courseId, decision) {
      if (placements.has(`${applicantId}:${courseId}`)) return '已提前录取';
      if (released.has(courseId)) return '本课已公布讲师';
      return decisions[decision] || (published ? '常规排班' : '待报名截止后审核');
    }
    const applicationList = applications
      .map(
        (application) =>
          `<details class="training-applicant" id="application-${application.id}" ${
            expanded.has(`application-${application.id}`) ? 'open' : ''
          }><summary>` +
          `<strong>${escape(application.fullName)}</strong> <span>${escape(
            application.studentId,
          )}</span></summary>` +
          `<div class="training-applicant-body"><p>邮箱 ${escape(
            application.email || '未提供',
          )}</p>${
            application.submittedAt
              ? `<p>提交时间 ${escape(date(application.submittedAt))}（北京时间）</p>`
              : ''
          }` +
          `<p class="training-preserve">${escape(application.introduction)}</p>${
            published ? `<p>乐学讲师 ${application.isLexue ? '是' : '否'}</p>` : ''
          }<canvas class="training-signature-preview" width="500" height="180" aria-label="报名签名"></canvas>` +
          `<ol class="training-stack">${application.preferences
            .map(
              ({ courseId: preference, decision }, index) =>
                `<li><form class="training-inline training-review-row" data-application="${
                  application.id
                }" data-preference="${preference}"><strong>${index + 1}. ${escape(
                  courseById.get(preference).title,
                )}</strong>${
                  canReview && !released.has(preference)
                    ? `<label>审核决定<select name="decision">` +
                      `<option value="" ${selected(null, decision)}>按志愿排班</option>` +
                      `<option value="accept" ${selected('accept', decision)}>保送</option>` +
                      `<option value="deny" ${selected(
                        'deny',
                        decision,
                      )}>否决</option></select></label>${submit('保存')}`
                    : `<span>${preferenceStatus(application.id, preference, decision)}</span>`
                }${errorField}</form></li>`,
            )
            .join('')}</ol></div></details>`,
      )
      .join('');

    function resultMarkup(assignments) {
      const names = new Map();
      const placed = new Set();
      assignments.forEach(({ applicationId, courseId: assignedCourseId }) => {
        placed.add(applicationId);
        if (!names.has(assignedCourseId)) names.set(assignedCourseId, []);
        names.get(assignedCourseId).push(applicationById.get(applicationId).fullName);
      });
      for (const item of confirmed) {
        if (!names.has(item.courseId)) names.set(item.courseId, []);
        names.get(item.courseId).push(item.fullName);
      }
      const results = courses
        .filter(({ capacity }) => capacity > 0)
        .map(
          ({ id, title, capacity }) =>
            `<div><dt>${escape(title)}（${names.get(id)?.length || 0}/${
              capacity
            }）</dt><dd>${escape(names.get(id)?.join('、') || '暂无讲师')}</dd></div>`,
        )
        .join('');
      const invitedLecturers = new Set(confirmed.map((item) => item.userId));
      const unassigned = applications
        .filter(({ id, userId }) => !placed.has(id) && !invitedLecturers.has(userId))
        .map(({ fullName }) => fullName);
      return `${results ? `<dl class="training-results">${results}</dl>` : ''}<p>未分配 ${escape(
        unassigned.join('、') || '无',
      )}</p>`;
    }

    const headerActions = button('修改发布状态', 'id="training-edit-status"');
    const applicationsPanel =
      `<section class="training-panel"><h2>报名名单（${applications.length}）</h2>` +
      `<div class="training-stack">${applicationList || empty('本期暂无报名。')}</div></section>`;
    const coursesPanel = `<section class="training-panel"><h2>排班科目</h2>${
      canReview ? '<p>自选科目设置至少一个名额后即可参与排班。</p>' : ''
    }<div class="training-stack">${courseList}</div></section>`;

    if (!canReview && !published) {
      setPage(
        `${batch.title} · ${early ? '讲师分配' : '已提交报名人员'}`,
        early ? early.markup + manual.markup + applicationsPanel : applicationsPanel + coursesPanel,
        `${phases[currentPhase]} · ${date(batch.opensAt)} 至 ${date(batch.closesAt)}（北京时间）`,
        headerActions,
        backTo('管理小班辅导', managementPage),
      );
      bindEarly();
      content
        .querySelector('#training-edit-status')
        ?.addEventListener('click', () =>
          openStatusDialog({ ...batch, phase: currentPhase }, renderReview),
        );
      applications.forEach((application) => {
        showSignature(
          content.querySelector(`#application-${application.id}`),
          application.signature,
        );
      });
      return;
    }

    const schedule = `<section class="training-panel" id="training-schedule"><h2>录取名单</h2>${
      published
        ? `${resultMarkup(published.assignments)}<p>已由 ${escape(
            published.signature.fullName,
          )} 确认发布</p>`
        : `<div id="training-schedule-preview"></div><div class="training-actions">${button(
            '一键排班',
            'id="training-start"',
            'primary',
          )}${button('继续排班', 'id="training-continue" hidden')}${button(
            '确认发布',
            'id="training-publish" hidden',
            'primary',
          )}</div>${errorField}`
    }</section>`;
    setPage(
      `${batch.title} · ${published ? '录取名单' : '审核与排班'}`,
      `${early?.markup || ''}${manual.markup}${courseList ? coursesPanel : ''}${applicationsPanel}${schedule}`,
      '',
      headerActions,
      backTo('管理小班辅导', managementPage),
    );
    content
      .querySelector('#training-edit-status')
      ?.addEventListener('click', () =>
        openStatusDialog({ ...batch, phase: currentPhase }, renderReview),
      );
    applications.forEach((application) => {
      showSignature(content.querySelector(`#application-${application.id}`), application.signature);
    });
    bindEarly();
    const schedulePanel = content.querySelector('#training-schedule');
    if (published) return;
    content.querySelectorAll('form[data-course]').forEach((form) =>
      bindForm(form, async (values) => {
        await api(`${endpoint}/courses/${form.dataset.course}`, 'PUT', {
          revision: batch.revision,
          teacher: values.get('teacher'),
          capacity: Number(values.get('capacity')),
        });
        await renderReview();
        tell('科目已保存');
      }),
    );
    content.querySelectorAll('form[data-application]').forEach((form) =>
      bindForm(form, async (values) => {
        await api(
          `${endpoint}/applications/${form.dataset.application}/preferences/${
            form.dataset.preference
          }`,
          'PUT',
          { revision: batch.revision, decision: values.get('decision') || null },
        );
        await renderReview();
        tell('审核决定已保存');
      }),
    );

    let choices = {};
    const start = schedulePanel.querySelector('#training-start');
    const resume = schedulePanel.querySelector('#training-continue');
    const publish = schedulePanel.querySelector('#training-publish');
    async function preview() {
      const result = await api(`${endpoint}/schedule`, 'POST', {
        revision: batch.revision,
        choices,
      });
      const panel = schedulePanel.querySelector('#training-schedule-preview');
      publish.hidden = Boolean(result.conflict);
      resume.hidden = !result.conflict;
      panel.innerHTML = result.conflict
        ? empty('有志愿冲突等待处理。')
        : resultMarkup(result.assignments);
      if (!result.conflict) {
        tell('排班已生成，等待发布');
        return;
      }

      const { key, courseId: conflictedCourse, rank, seats, candidateIds } = result.conflict;
      const modal = dialog(
        '处理志愿冲突',
        `<form class="training-form"><p>「${escape(courseById.get(conflictedCourse).title)}」有 ${
          candidateIds.length
        } 位第 ${rank} 志愿申请者，剩余 ${seats} 个名额。请选择 ${seats} 人。</p>` +
          `<div class="training-stack training-candidates">${candidateIds
            .map((candidateId) => {
              const candidate = applicationById.get(candidateId);
              return `<label><input type="${
                seats === 1 ? 'radio' : 'checkbox'
              }" name="candidate" value="${candidateId}"> ${escape(candidate.fullName)}（${escape(
                candidate.studentId,
              )}）</label>`;
            })
            .join('')}</div>${errorField}<div class="training-actions">${button(
            '稍后处理',
            'data-close',
          )}${submit('确认选择')}</div></form>`,
      );
      bindForm(modal.querySelector('form'), async (values) => {
        const chosen = values.getAll('candidate').map(Number);
        if (chosen.length !== seats) throw new Error(`请选择 ${seats} 人`);
        choices[key] = chosen;
        modal.close();
        await run(schedulePanel, resume, preview);
      });
    }

    start.addEventListener('click', () =>
      run(schedulePanel, start, () => {
        choices = {};
        publish.hidden = true;
        resume.hidden = true;
        schedulePanel.querySelector('#training-schedule-preview').replaceChildren();
        return preview();
      }),
    );
    resume.addEventListener('click', () => run(schedulePanel, resume, preview));
    publish.addEventListener('click', () =>
      run(schedulePanel, publish, async () => {
        await api(`${endpoint}/publish`, 'POST', {
          revision: batch.revision,
          choices,
        });
        await renderReview();
        tell('录取名单已发布，已向新录取讲师发送站内通知');
      }),
    );
  }

  function watchWatermark(downloadId, headers, update) {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    async function poll() {
      try {
        const response = await fetch(`${API_BASE_URL}/training/downloads/${downloadId}/progress`, {
          headers,
          signal,
          cache: 'no-store',
        });
        if (response.ok) {
          const { progress } = await response.json();
          if (!signal.aborted && progress) {
            const { completed, total } = progress;
            if (completed === total) {
              update('正在生成 PDF', `已处理 ${total} 页`);
              return;
            }
            update('正在添加水印', `${completed} / ${total} 页`, completed, total);
          }
        }
      } catch {
        // The PDF request can still succeed if a progress check is interrupted.
      }
      if (!signal.aborted) timer = setTimeout(poll, 800);
    }
    timer = setTimeout(poll, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }

  async function receiveHandout(response, update) {
    const total = Number(response.headers.get('Content-Length'));
    const knownSize = total > 0 && !response.headers.get('Content-Encoding');
    const size = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
    update('正在下载讲义', knownSize ? `共 ${size(total)} MB` : '');
    if (!response.body || typeof TransformStream !== 'function') return response.blob();
    let received = 0;
    let lastUpdate = 0;
    const stream = response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          const now = performance.now();
          if (now - lastUpdate >= 100 || received === total) {
            lastUpdate = now;
            const detail = knownSize
              ? `${size(received)} / ${size(total)} MB`
              : `已接收 ${size(received)} MB`;
            update('正在下载讲义', detail, received, knownSize ? total : 0);
          }
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(stream, { headers: { 'Content-Type': 'application/pdf' } }).blob();
  }

  function downloadMaterial(materialId, title) {
    const modal = dialog(
      '讲义下载须知',
      `<form class="training-form">` +
        `<p>讲义含有你的姓名和学号水印，文件元数据和内容中会嵌入加密的下载账号、讲义信息和下载时间。禁止随意传播讲义，否则将取消你的查看权限。</p>` +
        `<div class="training-download-progress" hidden>` +
        `<div><strong role="status"></strong><span data-detail></span></div>` +
        `<progress aria-label="讲义下载进度"></progress></div>${errorField}` +
        `<div class="training-actions">${button('取消', 'data-close')}${submit('我已知悉，下载讲义')}</div></form>`,
    );
    const panel = modal.querySelector('.training-download-progress');
    const status = panel.querySelector('[role=status]');
    const detail = panel.querySelector('[data-detail]');
    const bar = panel.querySelector('progress');
    const submitButton = modal.querySelector('[type=submit]');
    const cancel = modal.querySelector('[data-close]');
    function update(label, text, value, total) {
      if (status.textContent !== label) status.textContent = label;
      detail.textContent = text;
      bar.setAttribute('aria-label', label);
      if (total) {
        bar.max = total;
        bar.value = value;
        detail.textContent += ` · ${Math.floor((value / total) * 100)}%`;
      } else {
        bar.removeAttribute('value');
      }
    }
    bindForm(modal.querySelector('form'), async () => {
      const downloadId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
      const headers = { Authorization: `Bearer ${userState.token}` };
      const controller = new AbortController();
      const abort = () => controller.abort();
      modal.addEventListener('close', abort, { once: true });
      update('正在准备讲义', '请稍候');
      panel.hidden = false;
      submitButton.hidden = true;
      cancel.textContent = '取消下载';
      cancel.focus();
      const stopWatching = watchWatermark(downloadId, headers, update);
      try {
        const response = await fetch(
          `${API_BASE_URL}/training${courseEndpoint}/materials/${materialId}/download`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ acknowledged: true, downloadId }),
            signal: controller.signal,
          },
        );
        stopWatching();
        if (!response.ok)
          throw new Error(
            (await response.json().catch(() => ({}))).message || '下载失败，请稍后重试',
          );
        const file = await receiveHandout(response, update);
        if (!modal.open) return;
        const url = URL.createObjectURL(file);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${title.replace(/\.pdf$/i, '')}.pdf`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        modal.close();
      } finally {
        stopWatching();
        modal.removeEventListener('close', abort);
        if (modal.open) {
          panel.hidden = true;
          submitButton.hidden = false;
          cancel.textContent = '取消';
        }
      }
    });
  }

  function openSessionForm(course) {
    const modal = dialog(
      '编辑课程信息',
      `<form class="training-form">${
        course.canEditTeacher
          ? `<label>任课老师<input name="teacher" value="${escape(
              course.teacher,
            )}" maxlength="100"></label>`
          : ''
      }<div class="training-columns"><label>上课时间（北京时间）<input name="startsAt" type="datetime-local" value="${localDate(
        course.startsAt,
      )}" required></label><label>下课时间（北京时间）<input name="endsAt" type="datetime-local" value="${localDate(
        course.endsAt,
      )}" required></label></div><label>上课地点<input name="location" maxlength="160" value="${escape(
        course.location,
      )}" required></label>${errorField}<div class="training-actions">${button(
        '取消',
        'data-close',
      )}${submit('保存课程信息')}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async (values) => {
      await api(`${courseEndpoint}/session`, 'PUT', {
        teacher: values.get('teacher') ?? undefined,
        location: values.get('location'),
        startsAt: toTimestamp(values.get('startsAt')),
        endsAt: toTimestamp(values.get('endsAt')),
      });
      modal.close();
      await renderCourse();
      tell('课程信息已保存');
    });
  }

  function fileContent(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('读取讲义失败'));
      reader.readAsDataURL(file);
    });
  }

  const maxInlineBytes = 12 * 1024 * 1024;
  const maxHandoutBytes = 50 * 1024 * 1024;
  const maxLocalPdfBytes = 200 * 1024 * 1024;

  function prepareHandout(form) {
    const { file, kind } = form.elements;
    const control = form.querySelector('[type=submit]');
    const panel = form.querySelector('[data-compression]');
    const status = panel.querySelector('[role=status]');
    const bar = panel.querySelector('progress');
    const preview = panel.querySelector('a');
    const size = (blob) => (blob.size / (1024 * 1024)).toFixed(1);
    let controller;
    let compressed;

    function reset() {
      controller?.abort();
      compressed = null;
      if (preview.hasAttribute('href')) URL.revokeObjectURL(preview.href);
      preview.removeAttribute('href');
      preview.hidden = true;
      panel.hidden = true;
      control.disabled = false;
      control.textContent = '添加资料';
      showError(form, '');
    }

    async function prepare() {
      reset();
      const [source] = file.files;
      if (kind.value !== 'pdf' || !source || source.size <= maxInlineBytes) return;
      control.disabled = true;
      if (!/\.pdf$/i.test(source.name) && source.type !== 'application/pdf') {
        showError(form, 'JPG、PNG 图片不能超过 12 MB');
        return;
      }
      if (source.size > maxLocalPdfBytes) {
        showError(form, '本地压缩支持 200 MB 以内的 PDF，请拆分后上传');
        return;
      }
      controller = new AbortController();
      const { signal } = controller;
      panel.hidden = false;
      bar.hidden = false;
      bar.removeAttribute('value');
      bar.setAttribute('aria-label', '讲义压缩进度');
      status.textContent = '正在本机读取 PDF…';
      try {
        // Browser module URLs need the file extension.
        // eslint-disable-next-line import/extensions
        const { default: compressHandout } = await import('./training-handout.mjs');
        const result = await compressHandout(source, {
          maxBytes: maxHandoutBytes,
          signal,
          onProgress(page, total) {
            status.textContent = `正在本机压缩第 ${page} / ${total} 页`;
            bar.max = total;
            bar.value = page - 1;
          },
        });
        if (signal.aborted) return;
        compressed = { source, result };
        status.textContent = `原件 ${size(source)} MB · 上传版 ${size(result)} MB`;
        bar.hidden = true;
        preview.href = URL.createObjectURL(result);
        preview.hidden = false;
        control.textContent = '上传压缩版';
        control.disabled = false;
      } catch (error) {
        if (signal.aborted) return;
        panel.hidden = true;
        showError(
          form,
          error.name === 'HandoutError'
            ? error.message
            : '本机压缩失败，请使用未加密的 PDF，或拆分后上传',
        );
      }
    }

    file.addEventListener('change', prepare);
    kind.addEventListener('change', prepare);
    form.closest('dialog').addEventListener('close', reset, { once: true });
    return () => {
      const [source] = file.files;
      if (compressed && compressed.source === source)
        return { blob: compressed.result, optimized: true };
      if (!source?.size || source.size > maxInlineBytes)
        throw new Error('请选择 12 MB 以内的文件，或等待 PDF 压缩完成');
      return { blob: source, optimized: false };
    };
  }

  async function uploadCompressedPdf(modal, blob, title) {
    const uploadId = crypto.randomUUID();
    const chunkSize = 8 * 1024 * 1024;
    const controller = new AbortController();
    const abort = () => controller.abort();
    modal.addEventListener('close', abort, { once: true });
    const bar = modal.querySelector('progress');
    const status = modal.querySelector('[role=status]');
    const summary = status.textContent;
    bar.hidden = false;
    bar.setAttribute('aria-label', '讲义上传进度');
    bar.max = blob.size;
    try {
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        bar.value = offset;
        status.textContent = `正在上传压缩版 ${Math.floor((offset * 100) / blob.size)}%`;
        const end = Math.min(blob.size, offset + chunkSize);
        const response = await fetch(`${API_BASE_URL}/training${courseEndpoint}/materials`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${userState.token}`,
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-Upload-Title': encodeURIComponent(title),
            'X-Upload-Offset': String(offset),
            'X-Upload-Size': String(blob.size),
          },
          body: blob.slice(offset, end),
          signal: controller.signal,
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || '讲义上传失败，请重试');
        if (end === blob.size ? !result.id : result.received !== end)
          throw new Error('上传未完成，请重试');
      }
    } finally {
      modal.removeEventListener('close', abort);
      bar.hidden = true;
      status.textContent = summary;
    }
  }

  function openMaterialForm() {
    const modal = dialog(
      '添加课程资料',
      `<form class="training-form">` +
        `<label>资料类型<select name="kind"><option value="pdf">讲义</option><option value="replay">腾讯会议回放</option></select></label>` +
        `<label>资料名称<input name="title" maxlength="180" required></label>` +
        `<div data-pdf class="training-stack"><label>讲义文件<input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required></label>` +
        `<small>PDF 最多 500 页、200 MB。超过 12 MB 时自动在本机压缩，压缩版最多 50 MB。JPG、PNG 限 12 MB。</small>` +
        `<div class="training-download-progress" data-compression hidden>` +
        `<div><strong role="status"></strong><a class="training-button" target="_blank" rel="noopener" hidden>预览压缩版</a></div>` +
        `<progress aria-label="讲义压缩进度"></progress>` +
        `<span>压缩后每页转为图片，文字不可搜索，手写批注无法单独编辑。请预览确认清晰度。</span></div></div>` +
        `<label data-replay hidden>腾讯会议回放链接<input name="replayUrl" type="url" maxlength="2048"></label>${
          errorField
        }<div class="training-actions">${button('取消', 'data-close')}${submit(
          '添加资料',
        )}</div></form>`,
    );
    const form = modal.querySelector('form');
    const getHandout = prepareHandout(form);
    form.elements.kind.addEventListener('change', () => {
      const pdf = form.elements.kind.value === 'pdf';
      form.querySelector('[data-pdf]').hidden = !pdf;
      form.querySelector('[data-replay]').hidden = pdf;
      form.elements.file.required = pdf;
      form.elements.replayUrl.required = !pdf;
    });
    bindForm(form, async (values) => {
      const kind = values.get('kind');
      const title = values.get('title');
      const payload = { kind, title };
      form.elements.file.disabled = true;
      form.elements.kind.disabled = true;
      try {
        const handout = kind === 'pdf' ? getHandout() : null;
        if (handout?.optimized) {
          await uploadCompressedPdf(modal, handout.blob, title);
        } else {
          if (handout) payload.content = await fileContent(handout.blob);
          else payload.replayUrl = values.get('replayUrl');
          if (!modal.open) return;
          await api(`${courseEndpoint}/materials`, 'POST', payload);
        }
      } finally {
        form.elements.file.disabled = false;
        form.elements.kind.disabled = false;
      }
      modal.close();
      await renderCourse();
      tell('课程资料已添加');
    });
  }

  function removeMaterial(material) {
    const modal = dialog(
      '删除课程资料',
      `<form class="training-form"><p>删除「${escape(
        material.title,
      )}」后，课程主页将移除此资料。</p>${errorField}<div class="training-actions">${button(
        '取消',
        'data-close',
      )}${submit('删除资料')}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async () => {
      await api(`${courseEndpoint}/materials/${material.id}`, 'DELETE');
      modal.close();
      await renderCourse();
      tell('课程资料已删除');
    });
  }

  function openFeedbackForm(course) {
    const fields = course.questions
      .map(
        (question, index) =>
          `<fieldset><legend>${escape(question)}</legend><div class="training-options">${[
            1, 2, 3, 4, 5,
          ]
            .map(
              (score) =>
                `<label><input type="radio" name="score${index}" value="${score}" required>${
                  score
                } 分</label>`,
            )
            .join('')}</div></fieldset>`,
      )
      .join('');
    const modal = dialog(
      '填写反馈问卷',
      `<form class="training-form">${
        fields
      }<label>其他建议和意见（选填）<textarea name="suggestion" maxlength="2000" rows="4"></textarea></label>${
        errorField
      }<div class="training-actions">${button('取消', 'data-close')}${submit(
        '提交反馈',
      )}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async (values) => {
      await api(`${courseEndpoint}/feedback`, 'POST', {
        feedbackVersion: course.feedbackVersion,
        scores: course.questions.map((_, index) => Number(values.get(`score${index}`))),
        suggestion: values.get('suggestion'),
      });
      modal.close();
      await renderCourse();
      tell('反馈问卷已提交');
    });
  }

  function openFeedbackQuestions(course) {
    const modal = dialog(
      '设置反馈问卷',
      `<form class="training-form"><label>评分题（每行一道，均为 1–5 分）` +
        `<textarea name="questions" rows="7" maxlength="1500" required>${escape(
          course.questions.join('\n'),
        )}</textarea></label><p>问卷收到反馈后，评分题将锁定。</p>${
          errorField
        }<div class="training-actions">${button('取消', 'data-close')}${submit(
          '保存评分题',
        )}</div></form>`,
    );
    bindForm(modal.querySelector('form'), async (values) => {
      await api(`${courseEndpoint}/feedback/questions`, 'PUT', {
        feedbackVersion: course.feedbackVersion,
        questions: values
          .get('questions')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      });
      modal.close();
      await renderCourse();
      tell('反馈评分题已保存');
    });
  }

  async function openFeedbackStats() {
    const feedback = await api(`${courseEndpoint}/feedback`);
    const stats = feedback.statistics
      .map(
        ({ question, average, distribution }) =>
          `<section><h3>${escape(question)}</h3><p>${
            average === null ? '暂无评分' : `平均 ${average.toFixed(2)} 分`
          }</p><ul class="training-stats">${distribution
            .map(
              (count, index) =>
                `<li><span>${index + 1} 分</span><progress value="${count}" max="${Math.max(
                  1,
                  feedback.count,
                )}" aria-label="${index + 1} 分的人数"></progress><span>${count} 人</span></li>`,
            )
            .join('')}</ul></section>`,
      )
      .join('');
    const comments = feedback.suggestions
      .map((text) => `<li class="training-preserve">${escape(text)}</li>`)
      .join('');
    dialog(
      '反馈统计',
      `<div class="training-stack"><p>共收到 ${feedback.count} 份反馈</p>${
        stats
      }<h3>其他建议和意见</h3>${
        comments ? `<ul class="training-stack">${comments}</ul>` : empty('暂无留言。')
      }<div class="training-actions">${button('关闭', 'data-close')}</div></div>`,
    );
  }

  async function downloadFeedbackQr(course) {
    // The static server exposes browser modules under /vendor/.
    const qrModule = '/vendor/qr/index.js';
    const { default: encodeQR } = await import(qrModule);
    const url = new URL(coursePage(course.id), window.location.origin);
    url.searchParams.set('feedback', '1');
    const matrix = encodeQR(url.href, 'raw', { ecc: 'quartile', border: 4 });
    const scale = 20;
    const canvas = document.createElement('canvas');
    canvas.width = matrix.length * scale;
    canvas.height = canvas.width;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000';
    matrix.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) ctx.fillRect(x * scale, y * scale, scale, scale);
      }),
    );
    const anchor = document.createElement('a');
    anchor.href = canvas.toDataURL('image/png');
    anchor.download = `${course.title}-反馈问卷二维码.png`;
    anchor.click();
  }

  async function renderCourse(showFeedback = false) {
    const course = await api(courseEndpoint + (manage ? '?manage=1' : ''));
    const { canEdit, canEditFeedback } = course;
    const canRespond = !manage && course.feedbackOpen && !course.feedbackSubmitted;
    const materials = course.materials
      .map((material) => {
        let action;
        if (material.kind === 'pdf') {
          action = button('下载讲义', `data-download="${material.id}"`);
        } else if (material.replayUrl && (canEdit || course.feedbackSubmitted)) {
          action = `<a class="training-button" href="${escape(
            material.replayUrl,
          )}" target="_blank" rel="noopener noreferrer">观看回放</a>`;
        } else {
          action = canRespond
            ? button('填写问卷后观看', 'data-write-feedback')
            : '<small>回放暂不可用</small>';
        }
        return (
          `<li class="training-material"><div><strong>${escape(material.title)}</strong>` +
          `<small>${material.kind === 'pdf' ? 'PDF 讲义' : '腾讯会议回放'}</small></div>` +
          `<div class="training-actions">${action}${
            canEdit ? button('删除', `data-delete="${material.id}"`) : ''
          }</div></li>`
        );
      })
      .join('');
    setPage(
      course.title,
      `<section class="training-panel" aria-label="上课安排">${courseFacts(course)}${
        canEdit
          ? `<div class="training-actions">${button(
              '编辑课程信息',
              'id="training-edit-session"',
            )}</div>`
          : ''
      }</section><section class="training-panel"><header class="training-section-heading"><h2>课程资料</h2>${
        canEdit ? button('添加资料', 'id="training-add-material"') : ''
      }</header>${
        materials
          ? `<ul class="training-stack training-materials">${materials}</ul>`
          : empty('暂无课程资料。')
      }</section><section class="training-panel" id="training-feedback"><h2>课程反馈</h2>${
        !manage && course.feedbackSubmitted ? '<p>反馈已提交</p>' : ''
      }<div class="training-actions">${
        canRespond
          ? button('填写反馈问卷', 'id="training-write-feedback" data-write-feedback', 'primary')
          : ''
      }${canEdit ? button('下载反馈问卷二维码', 'id="training-feedback-qr"') : ''}${canEdit ? button('查看反馈统计', 'id="training-stats"') : ''}${
        canEditFeedback ? button('设置反馈问卷', 'id="training-edit-feedback"') : ''
      }</div>${errorField}</section>`,
      course.batchTitle,
      '',
      manage
        ? course.canEditTeacher
          ? backTo('管理小班辅导', managementPage)
          : backTo('返回课程', coursePage(course.id))
        : mine
          ? backTo('我的辅导', myCoursesPage)
          : back,
    );
    content
      .querySelector('#training-edit-session')
      ?.addEventListener('click', () => openSessionForm(course));
    content.querySelector('#training-add-material')?.addEventListener('click', openMaterialForm);
    const feedback = content.querySelector('#training-feedback');
    content.querySelectorAll('[data-write-feedback]').forEach((control) => {
      control.addEventListener('click', () => openFeedbackForm(course));
    });
    const qr = content.querySelector('#training-feedback-qr');
    qr?.addEventListener('click', () => run(feedback, qr, () => downloadFeedbackQr(course)));
    content
      .querySelector('#training-edit-feedback')
      ?.addEventListener('click', () => openFeedbackQuestions(course));
    const stats = content.querySelector('#training-stats');
    stats?.addEventListener('click', () => run(feedback, stats, openFeedbackStats));
    course.materials.forEach((material) => {
      content
        .querySelector(`[data-download="${material.id}"]`)
        ?.addEventListener('click', () => downloadMaterial(material.id, material.title));
      content
        .querySelector(`[data-delete="${material.id}"]`)
        ?.addEventListener('click', () => removeMaterial(material));
    });
    if (showFeedback) {
      feedback.scrollIntoView({ block: 'center' });
      if (canRespond) openFeedbackForm(course);
    }
  }

  async function init() {
    if (params.has('invitation')) await renderInvitation();
    else if (applySlug) await renderApplication();
    else if (reviewSlug) await renderReview();
    else if (pageCourseId) await renderCourse(params.get('feedback') === '1');
    else if (params.has('people')) window.location.replace('/adminusers');
    else if (manage) await renderManagement();
    else if (mine) await renderMyCourses();
    else if (register) await renderRegistration();
    else await renderDirectory();
  }

  const initialToken = userState.token;
  function resetPage() {
    content.replaceChildren();
    document.querySelectorAll('.training-dialog').forEach((modal) => modal.remove());
    window.location.reload();
  }
  window.addEventListener('freebbs:session-change', (event) => {
    if (!event.detail.user && initialToken) resetPage();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'free_bbs_auth_token' && event.newValue !== initialToken) resetPage();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && (localStorage.getItem('free_bbs_auth_token') || '') !== initialToken) {
      resetPage();
    }
  });

  init().catch((error) => {
    if (error.status === 401) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      setPage(
        '小班辅导',
        empty('登录后即可查看课程与报名。'),
        '',
        link('登录', `/login?next=${next}`),
      );
      return;
    }
    setPage('小班辅导', empty(error.message), '', '', back);
  });
})();
