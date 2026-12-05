const workbenchGreeting = document.getElementById('workbench-greeting');

const workbenchDate = document.getElementById('workbench-date');

const workbenchContinueTitle = document.getElementById('workbench-continue-title');

const workbenchContinueDescription = document.getElementById('workbench-continue-description');

const workbenchContinueLink = document.getElementById('workbench-continue-link');

const workbenchPriorityList = document.getElementById('workbench-priority-list');

const workbenchNotificationList = document.getElementById('workbench-notification-list');

const workbenchScheduleList = document.getElementById('workbench-schedule-list');

const workbenchAgentAction = document.getElementById('workbench-agent-action');

function getStoredLearningRoute() {
  const fallback = {
    href: '/world',
    title: '从学习世界开始',
    description: '选择一门课程，先从课程地图了解知识结构。',
  };

  try {
    const stored = JSON.parse(localStorage.getItem(WORKBENCH_LAST_LEARNING_KEY) || 'null');
    const pathname = String(stored?.pathname || '');
    const meta = getLearningRouteMeta(pathname);
    const url = new URL(String(stored?.href || ''), window.location.origin);

    if (!meta || url.origin !== window.location.origin || url.pathname !== pathname) {
      return fallback;
    }

    return {
      href: `${url.pathname}${url.search}`,
      ...meta,
    };
  } catch {
    return fallback;
  }
}

const WORKBENCH_TIME_ZONE = 'Asia/Shanghai';

const WORKBENCH_CATEGORY_LABELS = {
  course: '课程',
  organization: '组织',
  personal: '个人',
  system: '系统',
  activity: '活动',
};

const WORKBENCH_PRIORITY_LABELS = {
  low: '低优先级',
  normal: '普通',
  high: '重要',
  urgent: '紧急',
};

const workbenchDashboardState = {
  ownerKey: '',
  requestVersion: 0,
  status: 'idle',
  summary: null,
};

function getWorkbenchOwnerKey() {
  return String(userState.uid || userState.username || '');
}

function setWorkbenchListBusy(list, isBusy) {
  list?.setAttribute('aria-busy', String(Boolean(isBusy)));
}

function truncateWorkbenchText(value, maxLength = 88) {
  const normalized = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function normalizeWorkbenchActionUrl(value) {
  const raw = String(value || '').trim();

  if (!raw) {
    return '';
  }

  try {
    const url = new URL(raw, window.location.origin);

    if (url.username || url.password) {
      return '';
    }

    if (url.origin === window.location.origin) {
      return `${url.pathname}${url.search}${url.hash}`;
    }

    return url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function createWorkbenchDataItem({ eyebrow, title, description, href }) {
  const item = document.createElement('li');
  item.className = 'workbench-state-item';

  const itemEyebrow = document.createElement('span');
  itemEyebrow.textContent = eyebrow;

  const itemTitle = document.createElement('strong');
  itemTitle.textContent = title;

  const safeHref = normalizeWorkbenchActionUrl(href);
  if (safeHref) {
    const link = document.createElement('a');
    link.className = 'workbench-state-link';
    link.href = safeHref;
    link.append(itemTitle);

    if (new URL(safeHref, window.location.origin).origin !== window.location.origin) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }

    item.append(itemEyebrow, link);
  } else {
    item.append(itemEyebrow, itemTitle);
  }

  const itemDescription = document.createElement('small');
  itemDescription.textContent = description;
  item.append(itemDescription);
  return item;
}

function replaceWorkbenchDataItems(list, items) {
  if (!list) {
    return;
  }

  setWorkbenchListBusy(list, false);
  list.replaceChildren(...items);
}

function formatWorkbenchMoment(value, allDay = false) {
  if (!value) {
    return '时间待确认';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '时间待确认';
  }

  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: WORKBENCH_TIME_ZONE,
    month: 'long',
    day: 'numeric',
    weekday: 'short',
    ...(allDay ? {} : { hour: '2-digit', minute: '2-digit' }),
  }).format(date);
}

function formatWorkbenchScheduleWindow(item) {
  if (item.allDay) {
    return `${formatWorkbenchMoment(item.startAt, true)} · 全天`;
  }

  const start = formatWorkbenchMoment(item.startAt);
  const end = formatWorkbenchMoment(item.endAt);
  return start === '时间待确认' ? start : `${start} — ${end}`;
}

function renderWorkbenchImportantItems(items) {
  const records = Array.isArray(items) ? items.slice(0, 4) : [];

  if (!records.length) {
    replaceWorkbenchList(
      workbenchPriorityList,
      '重要事项',
      '暂无重要事项',
      '新建事项或从通知中确认后，会按截止时间显示在这里。',
    );
    setWorkbenchListBusy(workbenchPriorityList, false);
    return;
  }

  replaceWorkbenchDataItems(
    workbenchPriorityList,
    records.map((item) => {
      const details = [
        item.dueAt ? `截止：${formatWorkbenchMoment(item.dueAt)}` : '暂未设置截止时间',
        truncateWorkbenchText(item.description),
      ].filter(Boolean);

      return createWorkbenchDataItem({
        eyebrow: WORKBENCH_PRIORITY_LABELS[item.priority] || '重要事项',
        title: item.title || '未命名事项',
        description: details.join(' · '),
        href: item.actionUrl,
      });
    }),
  );
}

function renderWorkbenchNotifications(items) {
  const records = Array.isArray(items) ? items.slice(0, 4) : [];

  if (!records.length) {
    replaceWorkbenchList(
      workbenchNotificationList,
      '通知',
      '暂无新通知',
      '接入课程或组织通知源后，最新内容会显示在这里。',
    );
    setWorkbenchListBusy(workbenchNotificationList, false);
    return;
  }

  replaceWorkbenchDataItems(
    workbenchNotificationList,
    records.map((item) => {
      const category = WORKBENCH_CATEGORY_LABELS[item.category] || '通知';
      const stateLabel = item.readAt || item.isRead ? category : `未读 · ${category}`;
      const details = [
        item.publishedAt ? formatWorkbenchMoment(item.publishedAt) : '',
        truncateWorkbenchText(item.body),
      ].filter(Boolean);

      return createWorkbenchDataItem({
        eyebrow: stateLabel,
        title: item.title || '未命名通知',
        description: details.join(' · ') || '发布时间待确认',
        href: item.actionUrl,
      });
    }),
  );
}

function renderWorkbenchScheduleItems(items) {
  const records = Array.isArray(items) ? items.slice(0, 4) : [];

  if (!records.length) {
    replaceWorkbenchList(
      workbenchScheduleList,
      '本周时间表',
      '本周暂无已确认日程',
      '手动添加或确认计划草稿后，日程才会进入时间表。',
    );
    setWorkbenchListBusy(workbenchScheduleList, false);
    return;
  }

  replaceWorkbenchDataItems(
    workbenchScheduleList,
    records.map((item) =>
      createWorkbenchDataItem({
        eyebrow: item.allDay ? '全天' : '已确认',
        title: item.title || '未命名日程',
        description: [formatWorkbenchScheduleWindow(item), truncateWorkbenchText(item.description)]
          .filter(Boolean)
          .join(' · '),
        href: item.actionUrl,
      }),
    ),
  );
}

function renderWorkbenchSummary(summary) {
  const payload = summary && typeof summary === 'object' ? summary : {};
  renderWorkbenchImportantItems(payload.importantItems);
  renderWorkbenchNotifications(payload.notifications);
  renderWorkbenchScheduleItems(payload.scheduleItems);
}

function renderWorkbenchLoadingState() {
  [
    [workbenchPriorityList, '重要事项', '正在加载个人事项'],
    [workbenchNotificationList, '通知', '正在加载通知摘要'],
    [workbenchScheduleList, '本周时间表', '正在加载已确认日程'],
  ].forEach(([list, eyebrow, title]) => {
    replaceWorkbenchList(list, eyebrow, title, '正在读取你的个人工作台数据。');
    setWorkbenchListBusy(list, true);
  });
}

function renderWorkbenchErrorState() {
  [
    [workbenchPriorityList, '重要事项'],
    [workbenchNotificationList, '通知'],
    [workbenchScheduleList, '本周时间表'],
  ].forEach(([list, eyebrow]) => {
    replaceWorkbenchList(list, eyebrow, '暂时无法加载', '请检查后端服务或稍后重试。');
    setWorkbenchListBusy(list, false);

    const retryButton = document.createElement('button');
    retryButton.className = 'workbench-retry-action';
    retryButton.type = 'button';
    retryButton.dataset.workbenchRetry = 'true';
    retryButton.textContent = '重新加载';
    list?.firstElementChild?.append(retryButton);
  });
}

function resetWorkbenchDashboardState(ownerKey = '') {
  workbenchDashboardState.requestVersion += 1;
  workbenchDashboardState.ownerKey = ownerKey;
  workbenchDashboardState.status = 'idle';
  workbenchDashboardState.summary = null;
}

async function loadWorkbenchSummary(force = false) {
  if (document.body.dataset.workbenchController === 'standalone') {
    return;
  }

  if (!workbenchGreeting || !userState.isLoggedIn) {
    return;
  }

  const ownerKey = getWorkbenchOwnerKey();

  if (!ownerKey) {
    return;
  }

  if (workbenchDashboardState.ownerKey !== ownerKey) {
    resetWorkbenchDashboardState(ownerKey);
  }

  if (!force && workbenchDashboardState.status === 'loading') {
    return;
  }

  const requestVersion = workbenchDashboardState.requestVersion + 1;
  workbenchDashboardState.requestVersion = requestVersion;
  workbenchDashboardState.status = 'loading';
  renderWorkbenchLoadingState();

  try {
    const payload = await callApi('/workbench/summary', { method: 'GET' });

    if (
      requestVersion !== workbenchDashboardState.requestVersion ||
      !userState.isLoggedIn ||
      getWorkbenchOwnerKey() !== ownerKey
    ) {
      return;
    }

    workbenchDashboardState.status = 'loaded';
    workbenchDashboardState.summary = payload;
    renderWorkbenchSummary(payload);
  } catch (error) {
    if (
      requestVersion !== workbenchDashboardState.requestVersion ||
      getWorkbenchOwnerKey() !== ownerKey
    ) {
      return;
    }

    if (error.status === 401) {
      clearSession();
      return;
    }

    workbenchDashboardState.status = 'error';
    workbenchDashboardState.summary = null;
    renderWorkbenchErrorState();
  }
}

function handleWorkbenchRetry(event) {
  if (!event.target.closest('[data-workbench-retry]')) {
    return;
  }

  loadWorkbenchSummary(true);
}

function replaceWorkbenchList(list, eyebrow, title, description) {
  if (!list) {
    return;
  }

  const item = document.createElement('li');
  item.className = 'workbench-state-item';
  const itemEyebrow = document.createElement('span');
  itemEyebrow.textContent = eyebrow;
  const itemTitle = document.createElement('strong');
  itemTitle.textContent = title;
  const itemDescription = document.createElement('small');
  itemDescription.textContent = description;
  item.append(itemEyebrow, itemTitle, itemDescription);
  list.replaceChildren(item);
}

function renderWorkbenchDashboard() {
  if (!workbenchGreeting || !workbenchDate) {
    return;
  }

  const today = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
  const learningRoute = getStoredLearningRoute();
  const displayName = userState.fullName || userState.username || '同学';
  const hasStandaloneWorkbenchController =
    document.body.dataset.workbenchController === 'standalone';

  document.body.classList.toggle('is-workbench-authenticated', userState.isLoggedIn);
  workbenchDate.textContent = window.FreeBbsAcademicCalendar?.format() || today;
  workbenchGreeting.textContent = userState.isLoggedIn
    ? `${displayName}，今天从哪里继续？`
    : '把今天要做的事放在一个地方';

  if (workbenchContinueTitle) {
    workbenchContinueTitle.textContent = learningRoute.title;
  }
  if (workbenchContinueDescription) {
    workbenchContinueDescription.textContent = learningRoute.description;
  }
  if (workbenchContinueLink) {
    workbenchContinueLink.href = learningRoute.href;
    workbenchContinueLink.textContent =
      learningRoute.href === '/world' ? '进入学习世界' : '继续上次学习';
  }

  if (hasStandaloneWorkbenchController) {
    // The page controller owns the three data lists and their CRUD state.
  } else if (userState.isLoggedIn) {
    const ownerKey = getWorkbenchOwnerKey();

    if (workbenchDashboardState.ownerKey !== ownerKey) {
      resetWorkbenchDashboardState(ownerKey);
    }

    if (workbenchDashboardState.status === 'loaded') {
      renderWorkbenchSummary(workbenchDashboardState.summary);
    } else if (workbenchDashboardState.status === 'loading') {
      renderWorkbenchLoadingState();
    } else if (workbenchDashboardState.status === 'error') {
      renderWorkbenchErrorState();
    } else {
      loadWorkbenchSummary();
    }
  } else {
    if (workbenchDashboardState.ownerKey || workbenchDashboardState.status !== 'idle') {
      resetWorkbenchDashboardState();
    }

    replaceWorkbenchList(
      workbenchPriorityList,
      '登录后可用',
      '查看个人重要事项',
      '登录后按截止时间汇总需要处理的内容。',
    );
    replaceWorkbenchList(
      workbenchNotificationList,
      '登录后可用',
      '查看分类通知',
      '课程、组织和个人通知会在这里集中展示。',
    );
    replaceWorkbenchList(
      workbenchScheduleList,
      '登录后可用',
      '查看个人时间表',
      '登录后查看并调整自己的本周安排。',
    );
    setWorkbenchListBusy(workbenchPriorityList, false);
    setWorkbenchListBusy(workbenchNotificationList, false);
    setWorkbenchListBusy(workbenchScheduleList, false);
  }

  if (workbenchAgentAction) {
    const prompt = encodeURIComponent('请根据我本周的学习目标，生成一份可确认的时间计划草稿');
    workbenchAgentAction.href = userState.isLoggedIn ? `/aichat?prompt=${prompt}` : '/login';
    workbenchAgentAction.innerHTML = userState.isLoggedIn
      ? '让工作管家帮我规划 <span aria-hidden="true"><img class="ui-icon" src="/assets/icons/arrow-up-right.svg" alt="" aria-hidden="true" /></span>'
      : '登录后使用工作管家 <span aria-hidden="true"><img class="ui-icon" src="/assets/icons/arrow-up-right.svg" alt="" aria-hidden="true" /></span>';
    workbenchAgentAction.setAttribute(
      'aria-label',
      userState.isLoggedIn ? '让工作管家生成计划草稿' : '登录后使用工作管家',
    );
  }
}

window.addEventListener('freebbs:user-rendered', renderWorkbenchDashboard);

window.FreeBbsFeatures.workbench = {
  initialize() {
    document.querySelector('.workbench-shell')?.addEventListener('click', handleWorkbenchRetry);
  },
};
