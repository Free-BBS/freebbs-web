window.FreeBbsFeatures = Object.create(null);

const API_BASE_URL = globalThis.FreeBbsApi.getApiBase(window);

const API_ROOT = globalThis.FreeBbsApi.getApiRoot(window);

function installUiStateFallback() {
  if (window.freeBbsUiState) return;
  // Emergency native-DOM fallback if the optional presentation asset fails.
  // No second style or preference table, network request, or automatic retry.
  const set = (container, kind) => {
    if (!container) return;
    container.dataset.uiState = kind;
    container.setAttribute('aria-busy', String(kind === 'loading'));
  };
  const render = (container, { kind, content, title, message, action }) => {
    if (!container) return null;
    const doc = container.ownerDocument;
    const node =
      content || doc.createElement(['UL', 'OL'].includes(container.tagName) ? 'li' : 'div');
    if (!content) {
      node.textContent = message || title || '';
      if (action?.label) {
        const button = doc.createElement('button');
        button.setAttribute('type', 'button');
        button.textContent = action.label;
        if (action.key) button.dataset.action = action.key;
        if (action.href)
          button.addEventListener('click', () => {
            window.location.href = action.href;
          });
        node.append(button);
      }
    }
    node.dataset.uiState = kind;
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    set(container, kind);
    container.replaceChildren(node);
    return node;
  };
  window.freeBbsUiState = { set, render, degraded: true };
}

installUiStateFallback();

const DEFAULT_AVATAR = '/assets/avatar_placeholder.webp';

const STORAGE_KEY = globalThis.FreeBbsApi.TOKEN_KEY;


const WORKBENCH_LAST_LEARNING_KEY = 'free_bbs_last_learning_route';

function getStoredAuthToken() {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

const TYPOGRAPHY_PRESETS = window.freeBbsTypography.presets;

const TYPE_SCALE_PRESETS = window.freeBbsTypography.typeScalePresets;

const USER_ROLE_LABELS = {
  student: '学生',
  ta: '助教',
  teacher: '教师',
  enterprise: '企业',
  admin: '管理员',
};

const userState = {
  isLoggedIn: false,
  token: getStoredAuthToken(),
  uid: '',
  username: '',
  fullName: '',
  studentId: '',
  avatarPath: '',
  bio: '',
  websiteUrl: '',
  goldenName: null,
  electrons: 0,
  manetrons: 0,
  heat: 0,
  isAdmin: false,
  fortuneBonusEnabled: false,
};

const economyShortcutLinks = [];

let sessionReady = Promise.resolve();

let sessionRestored = false;

const userName = document.getElementById('user-name');

const userRole = document.getElementById('user-role');

const userStatus = document.getElementById('user-status');

const userSettingsButton = document.getElementById('user-settings-button');

const userLogoutButton = document.getElementById('user-logout-button');

const manageLinks = document.querySelectorAll('.manage-link');

const fortuneLinks = document.querySelectorAll('.fortune-link');

const avatarImages = document.querySelectorAll('.avatar-image');

const avatarButtons = document.querySelectorAll('.avatar');

const electromagneticLinks = Array.from(document.querySelectorAll('.electromagnetic-link'));

const inventoryLinks = Array.from(document.querySelectorAll('.inventory-link'));

const { getStoredThemeMode, applyThemeMode, toggleThemeMode } = globalThis.FreeBbsThemeControls;

function getStoredTypographyPreferences() {
  return window.freeBbsTypography.getStoredPreferences();
}

function applyTypographyPreferences(preferences, { persist = true } = {}) {
  const normalized = window.freeBbsTypography.applyPreferences(preferences);
  window.dispatchEvent(new CustomEvent('freebbs:typography-applied', { detail: normalized }));
  if (persist) {
    window.freeBbsTypography.savePreferences(normalized);
  }
}

function initializeTypographyPreferences() {
  applyTypographyPreferences(window.freeBbsTypography.getCurrentPreferences(), { persist: false });
}

function createThemeToggleButton(className) {
  const button = document.createElement('button');
  button.className = className;
  button.type = 'button';
  button.dataset.themeToggle = 'true';
  button.addEventListener('click', toggleThemeMode);
  return button;
}

function initializeThemeMode() {
  const navActions = document.querySelector('.nav-actions');
  const userPanel = document.getElementById('user-panel');
  const userActions = document.getElementById('user-actions');

  if (navActions && !navActions.querySelector('[data-theme-toggle]')) {
    const themeButton = createThemeToggleButton('theme-toggle nav-link sidebar-theme-toggle');
    navActions.insertBefore(themeButton, userPanel || null);
  }

  if (userActions && !userActions.querySelector('[data-theme-toggle]')) {
    userActions.appendChild(createThemeToggleButton('theme-toggle mobile-theme-toggle'));
  } else if (userPanel && !userPanel.querySelector('[data-theme-toggle]')) {
    userPanel.appendChild(createThemeToggleButton('theme-toggle mobile-theme-toggle'));
  }

  applyThemeMode(getStoredThemeMode());
}

function createNavLink({ href = '#', icon, text, className = '' }) {
  const link = document.createElement('a');
  link.className = `nav-link ${className}`.trim();
  link.href = href;
  link.innerHTML = `
    <img class="nav-icon" src="/assets/icons/${icon}.svg" alt="" aria-hidden="true" />
    <span>${escapeHtml(text)}</span>
  `;
  return link;
}

function centerActiveMobileNavigation() {
  document.querySelectorAll('.mobile-nav').forEach((nav) => {
    const activeLink = nav.querySelector('.nav-link.is-active');

    if (!activeLink) {
      return;
    }

    window.requestAnimationFrame(() => {
      const centeredScrollLeft =
        activeLink.offsetLeft - (nav.clientWidth - activeLink.offsetWidth) / 2;
      nav.scrollLeft = Math.max(0, centeredScrollLeft);
    });
  });
}

// Allow vertical mouse-wheel gestures to navigate the horizontally scrollable shell controls.
function initializeHorizontalWheelScroll() {
  document.querySelectorAll('.mobile-nav, .discussion-board-list').forEach((nav) => {
    if (nav.dataset.wheelScrollBound === 'true') {
      return;
    }

    nav.setAttribute('data-wheel-scroll-bound', 'true');
    nav.addEventListener(
      'wheel',
      (event) => {
        if (nav.scrollWidth <= nav.clientWidth + 1) {
          return;
        }

        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (!delta) {
          return;
        }

        const maxScrollLeft = nav.scrollWidth - nav.clientWidth;
        const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, nav.scrollLeft + delta));
        if (nextScrollLeft === nav.scrollLeft) {
          return;
        }

        event.preventDefault();
        nav.scrollTo({ left: nextScrollLeft, behavior: 'auto' });
      },
      { passive: false },
    );
  });
}

function initializeDashboardShell() {
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  const pageTitles = {
    '/': '首页',
    '/about': '关于 FREE BBS',
    '/staff': '工作人员名单',
    '/world': '学习世界',
    '/course': '课程',
    '/knowledge': '知识点',
    '/discussion': '讨论区',
    '/publish': '发布讨论',
    '/course-map-editor': '课程图谱编辑',
    '/markdown-editor': '知识点编辑',
    '/circuits': '电路实验室',
    '/tool-workshop': '制作我的工具',
    '/creative-workshop': '创意工坊',
    '/laboratory': '实验室',
    '/code-lab': '代码实验室',
    '/pbl': 'PBL 计划',
    '/circuit': '电路仿真',
    '/circuit-challenge': '电路闯关',
    '/workbench': '我的工作台',
    '/training': '小班辅导',
    '/aichat': '问问 Max',
    '/search': '全站搜索',
    '/surveys': '活动报名（试用）',
    '/surveys.html': '活动报名（试用）',
    '/system-settings/surveys': '活动报名管理',
    '/development': '发展端',
    '/settings': '设置',
    '/profile': '个人主页',
    '/ranch': '电子牧场',
    '/ranch-gallery': '羊群广场',
    '/ranch-dye': '牧场染坊',
    '/adminusers': '用户管理',
    '/system-settings': '管理员端',
    '/system-settings/announcements': '公告管理',
    '/system-settings/rewards': '奖励方案',
    '/system-settings/model': '模型与密钥',
    '/system-settings/data-retention': '数据保存',
    '/system-settings/course-materials': '课程资料',
    '/electromagnetic': '电磁场',
    '/inventory': '仓库',
    '/guide': 'Max 的探索手册',
    '/login': '登录',
    '/register': '注册',
    '/remake': '找回密码',
  };
  const navItems = [
    { href: '/', icon: 'home', label: '首页' },
    { href: '/world', icon: 'map', label: '学习世界' },
    { href: '/discussion', icon: 'people', label: '讨论区' },
    { href: '/workbench', icon: 'run', label: '我的工作台' },
    { href: '/laboratory', icon: 'circuit', label: '实验室' },
    { href: '/creative-workshop', icon: 'wrench', label: '创意工坊' },
    { href: '/pbl', icon: 'star', label: 'PBL 计划' },
    { href: '/aichat', icon: 'ai', label: '问问 Max' },
    { href: '/surveys', icon: 'calendar', label: '活动报名（试用）' },
    {
      href: '/system-settings',
      icon: 'gear',
      label: '管理员端',
      className: 'system-settings-link hidden',
    },
    { href: '/development', icon: 'star', label: '发展端' },
    { href: '/settings', icon: 'gear', label: '设置' },
  ];
  let activePath = path === '/surveys.html' ? '/surveys' : path;
  if (path.startsWith('/system-settings') || path === '/adminusers') {
    activePath = '/system-settings';
  } else if (['/course', '/knowledge'].includes(path)) {
    activePath = '/world';
  } else if (['/tool-workshop', '/code-lab'].includes(path)) {
    activePath = '/laboratory';
  } else if (path === '/circuit' || path === '/circuit-challenge') {
    activePath = '/circuits';
  }

  document.body.dataset.pageTitle = pageTitles[path] || 'FREE-BBS';
  document.querySelectorAll('main').forEach((main) => {
    main.dataset.pageTitle = document.body.dataset.pageTitle;
  });

  document.querySelectorAll('.nav-actions, .mobile-nav').forEach((nav) => {
    navItems.forEach(({ href, icon, label, className = '' }) => {
      const laboratoryEntry = href === '/laboratory';
      let link = nav.querySelector(`.nav-link[href="${href}"]`);
      if (!link && laboratoryEntry) {
        link = nav.querySelector('.nav-link[href="/circuits"]');
        if (link) link.href = href;
      }
      if (!link) {
        link = createNavLink({
          href,
          icon,
          text: label,
          className: className || (href === '/settings' ? 'settings-nav-link' : ''),
        });
      }

      const navAnchor = nav.querySelector('.fortune-link, .manage-link, #user-panel');
      nav.insertBefore(link, navAnchor || null);

      const text = link.querySelector('span');
      if (text) {
        text.textContent = label;
      }

      const active =
        href === activePath ||
        (laboratoryEntry && ['/circuits', '/circuit-challenge'].includes(activePath));
      link.classList.toggle('is-active', active);
      if (active) {
        link.setAttribute('aria-current', 'page');
      } else if (link.getAttribute('aria-current') === 'page') {
        link.removeAttribute('aria-current');
      }
    });
    if (!nav.classList.contains('mobile-nav')) {
      const training = createNavLink({
        href: '/training',
        icon: 'book',
        text: '小班辅导',
        className: 'training-nav-link',
      });
      if (activePath === '/training') {
        training.classList.add('is-active');
        training.setAttribute('aria-current', 'page');
      }
      nav.querySelector('.nav-link[href="/world"]').after(training);
    }
  });

  centerActiveMobileNavigation();
  initializeHorizontalWheelScroll();
}

function initializeEconomyNavigation() {
  const path = window.location.pathname.replace(/\/$/, '') || '/';

  fortuneLinks.forEach((link) => {
    const text = link.querySelector('span');
    const icon = link.querySelector('img');
    if (text) {
      text.textContent = '签到';
    }
    if (icon) {
      icon.src = '/assets/icons/electron.svg';
    }
  });

  document.querySelectorAll('.nav-actions, .mobile-nav').forEach((nav) => {
    let electromagneticLink = nav.querySelector('.electromagnetic-link');
    if (!electromagneticLink) {
      electromagneticLink = createNavLink({
        href: '/electromagnetic',
        icon: 'battery',
        text: '电磁场',
        className: 'electromagnetic-link hidden',
      });
      const manageLink = nav.querySelector('.manage-link');
      nav.insertBefore(electromagneticLink, manageLink || null);
    }

    if (!electromagneticLinks.includes(electromagneticLink)) {
      electromagneticLinks.push(electromagneticLink);
    }
    electromagneticLink.classList.toggle('is-active', path === '/electromagnetic');
    if (path === '/electromagnetic') {
      electromagneticLink.setAttribute('aria-current', 'page');
    }

    let inventoryLink = nav.querySelector('.inventory-link');
    if (!inventoryLink) {
      inventoryLink = createNavLink({
        href: '/inventory',
        icon: 'inventory',
        text: '仓库',
        className: 'inventory-link hidden',
      });
      const manageLink = nav.querySelector('.manage-link');
      nav.insertBefore(inventoryLink, manageLink || null);
    }

    if (!inventoryLinks.includes(inventoryLink)) {
      inventoryLinks.push(inventoryLink);
    }
    inventoryLink.classList.toggle('is-active', path === '/inventory');
    if (path === '/inventory') {
      inventoryLink.setAttribute('aria-current', 'page');
    }
  });

  centerActiveMobileNavigation();
}

function createEconomyShortcut({ href, icon, text, className = '' }) {
  const link = document.createElement('a');
  link.className = `economy-shortcut ${className}`.trim();
  link.href = href;
  link.setAttribute('aria-label', text);
  link.innerHTML = `
    <img class="economy-shortcut-icon" src="/assets/icons/${icon}.svg" alt="" aria-hidden="true" />
    <span>${escapeHtml(text)}</span>
  `;
  return link;
}

function setCheckinShortcutState(isComplete) {
  const link = document.querySelector('.economy-shortcut-checkin');
  if (!link) {
    return;
  }

  const complete = Boolean(isComplete);
  link.classList.toggle('is-complete', complete);
  link.setAttribute('aria-label', complete ? '今日已签到' : '签到');
  link.title = complete ? '今日已签到' : '签到';
}

async function loadCheckinShortcutState() {
  if (!userState.isLoggedIn) {
    setCheckinShortcutState(false);
    return;
  }

  try {
    const payload = await callApi('/checkin', { method: 'GET' });
    setCheckinShortcutState(payload.checkedInToday);
  } catch {
    setCheckinShortcutState(false);
  }
}

function initializeUserEconomyShortcuts() {
  const panel = document.getElementById('user-panel');
  const status = panel?.querySelector('.user-status');
  if (!panel || !status) {
    return;
  }

  let stack = panel.querySelector('.user-economy-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'user-economy-stack';

    const shortcuts = document.createElement('div');
    shortcuts.className = 'economy-shortcuts';

    const checkinLink = createEconomyShortcut({
      href: '#checkin',
      icon: 'calendar',
      text: '签到',
      className: 'economy-shortcut-checkin',
    });
    checkinLink.addEventListener('click', (event) => {
      event.preventDefault();
      openFortuneModal();
    });

    const inventoryLink = createEconomyShortcut({
      href: '/inventory',
      icon: 'inventory',
      text: '仓库',
      className: 'economy-shortcut-inventory',
    });
    inventoryLink.addEventListener('click', (event) => {
      if (!userState.isLoggedIn) {
        event.preventDefault();
        openModal('login');
      }
    });

    const shopLink = createEconomyShortcut({
      href: '/electromagnetic',
      icon: 'shop',
      text: '商店',
      className: 'economy-shortcut-shop',
    });
    shopLink.addEventListener('click', (event) => {
      if (!userState.isLoggedIn) {
        event.preventDefault();
        openModal('login');
      }
    });

    shortcuts.append(checkinLink, inventoryLink, shopLink);
    stack.append(shortcuts, status);
    panel.insertBefore(stack, panel.querySelector('.user-summary'));
    economyShortcutLinks.push(checkinLink, inventoryLink, shopLink);
  }

  setCheckinShortcutState(false);
}

function resolveAssetUrl(assetPath) {
  const normalizedPath = String(assetPath || '').trim();
  if (!normalizedPath || /^(?:https?:|data:|blob:)/i.test(normalizedPath)) {
    return normalizedPath;
  }
  if (normalizedPath.startsWith('/uploads/')) {
    return `${API_ROOT}${normalizedPath}`;
  }
  return normalizedPath;
}

function getAvatarUrl(avatarPath) {
  return resolveAssetUrl(avatarPath) || DEFAULT_AVATAR;
}

function getTodayKey() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getFortuneResult(score, date = getTodayKey()) {
  if (score >= 90) {
    return {
      score,
      date,
      label: '祥瑞',
      colorClass: 'fortune-great',
      colorName: '金色',
      tagline: 'Absolute legend',
    };
  }

  if (score >= 70) {
    return {
      score,
      date,
      label: '大吉',
      colorClass: 'fortune-awful',
      colorName: '红色',
      tagline: 'Absolute legend',
    };
  }

  if (score >= 50) {
    return {
      score,
      date,
      label: '吉',
      colorClass: 'fortune-bad',
      colorName: '绿色',
      tagline: '闭眼写，随手推',
    };
  }

  if (score >= 20) {
    return {
      score,
      date,
      label: '顺',
      colorClass: 'fortune-good',
      colorName: '粉色',
      tagline: '人生是个泊松过程，一时的等待是为了下一次跳跃',
    };
  }

  return {
    score,
    date,
    label: '平',
    colorClass: 'fortune-neutral',
    colorName: '白色',
    tagline: '人生是个泊松过程，一时的等待是为了下一次跳跃',
  };
}

function renderCheckinCalendar(container, payload) {
  const today = payload.todayFortune?.date || payload.today?.date || getTodayKey();
  const byDate = new Map((payload.records || []).map((item) => [item.date, item]));
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - 365);
  // Only offer complete months within the available history window.
  if (first.getUTCDate() !== 1) first.setUTCMonth(first.getUTCMonth() + 1, 1);
  const oldestMonth = first.toISOString().slice(0, 7);
  const currentMonth = today.slice(0, 7);
  let month = currentMonth;
  function paint() {
    const [year, number] = month.split('-').map(Number);
    const offset = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7;
    const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
    let checked = 0;
    const cells = Array.from({ length: offset }, () => '<span aria-hidden="true"></span>');
    for (let day = 1; day <= count; day += 1) {
      const key = `${month}-${String(day).padStart(2, '0')}`;
      const record = byDate.get(key);
      if (record) checked += 1;
      const fortune = record ? getFortuneResult(record.fortuneScore, key) : null;
      const detail = record
        ? `${key} · ${fortune.label} · 连续 ${Number(record.streak || 0)} 天 · ${formatCheckinReward(record)}`
        : `${key} · ${key > today ? '尚未到来' : '未签到'}`;
      cells.push(
        `<button type="button" class="checkin-day ${fortune?.colorClass || 'is-unchecked'}${key === today ? ' is-today' : ''}" data-day="${key}" aria-label="${escapeHtml(detail)}" title="${escapeHtml(detail)}"${key === today ? ' aria-current="date"' : ''}>${day}</button>`,
      );
    }
    container.innerHTML = `<div class="checkin-month-heading"><button type="button" data-month-step="-1" aria-label="上个月" ${month <= oldestMonth ? 'disabled' : ''}><img class="ui-icon" src="/assets/icons/arrow-left.svg" alt="" aria-hidden="true" /></button><strong>${year} 年 ${number} 月</strong><button type="button" data-month-step="1" aria-label="下个月" ${month >= currentMonth ? 'disabled' : ''}><img class="ui-icon" src="/assets/icons/arrow-right.svg" alt="" aria-hidden="true" /></button></div><p class="checkin-month-summary">本月已签到 ${checked} 天 · 灰色为未签到</p><div class="checkin-calendar" aria-label="${year} 年 ${number} 月签到日历">${['一', '二', '三', '四', '五', '六', '日'].map((label) => `<span class="checkin-weekday">${label}</span>`).join('')}${cells.join('')}</div><p class="checkin-day-detail" aria-live="polite">点击日期查看签到详情 · 按北京时间记录</p>`;
    container.querySelectorAll('[data-month-step]').forEach((button) => {
      button.onclick = () => {
        month = new Date(Date.UTC(year, number - 1 + Number(button.dataset.monthStep), 1))
          .toISOString()
          .slice(0, 7);
        paint();
      };
    });
    container.querySelectorAll('[data-day]').forEach((button) => {
      button.onclick = () => {
        container.querySelector('.checkin-day-detail').textContent =
          button.getAttribute('aria-label');
      };
    });
  }
  paint();
}

function ensureFortuneModal() {
  let modal = document.getElementById('fortune-modal');

  if (modal) {
    return modal;
  }

  modal = document.createElement('div');
  modal.id = 'fortune-modal';
  modal.className = 'fortune-modal hidden';
  modal.innerHTML = `
    <div class="fortune-backdrop" data-action="close"></div>
    <section class="fortune-panel" aria-labelledby="fortune-title">
      <button class="fortune-close" type="button" data-action="close" aria-label="关闭"><img class="ui-icon" src="/assets/icons/close.svg" alt="" aria-hidden="true" /></button>
      <h2 class="fortune-title" id="fortune-title">签到</h2>
      <p class="fortune-date" id="fortune-date"></p>
      <div class="fortune-badge" id="fortune-badge"></div>
      <p class="fortune-score" id="fortune-score"></p>
      <p class="fortune-tagline" id="fortune-tagline"></p>
      <button class="fortune-checkin-button" id="fortune-checkin-button" type="button">签到</button>
      <div class="fortune-records" id="fortune-records" aria-label="签到记录">
      </div>
      <p class="fortune-chart-caption" id="fortune-chart-caption">签到记录</p>
    </section>
  `;

  document.body.append(modal);

  modal.addEventListener('click', (event) => {
    const target = event.target.closest("[data-action='close']");
    if (target) {
      modal.classList.add('hidden');
    }
  });

  return modal;
}

function drawFortuneChart(canvas, history) {
  if (!canvas || !history?.length) {
    return;
  }

  const context = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(320, Math.floor(rect.width || canvas.width));
  const height = Math.max(160, Math.floor(rect.height || canvas.height));
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);

  const padding = { top: 18, right: 18, bottom: 30, left: 36 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const scoredHistory = history.filter((item) => item.score !== null && item.score !== undefined);
  const maxScore = Math.max(120, ...scoredHistory.map((item) => Number(item.score) || 0));
  const minScore = 0;
  const xFor = (index) =>
    padding.left +
    (history.length === 1 ? chartWidth / 2 : (chartWidth * index) / (history.length - 1));
  const yFor = (score) =>
    padding.top + chartHeight - ((score - minScore) / (maxScore - minScore)) * chartHeight;

  context.lineWidth = 1;
  context.strokeStyle = 'rgba(232, 237, 243, 0.16)';
  context.fillStyle = 'rgba(232, 237, 243, 0.5)';
  context.font = '12px sans-serif';
  context.textAlign = 'right';
  context.textBaseline = 'middle';

  [0, 30, 60, 90, 120].forEach((tick) => {
    const y = yFor(tick);
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right, y);
    context.stroke();
    context.fillText(String(tick), padding.left - 8, y);
  });

  context.beginPath();
  let hasActiveLine = false;
  history.forEach((item, index) => {
    if (item.score === null || item.score === undefined) {
      hasActiveLine = false;
      return;
    }

    const x = xFor(index);
    const y = yFor(Number(item.score) || 0);
    if (!hasActiveLine) {
      context.moveTo(x, y);
      hasActiveLine = true;
    } else {
      context.lineTo(x, y);
    }
  });
  context.lineWidth = 3;
  context.lineJoin = 'round';
  context.lineCap = 'round';
  context.strokeStyle = '#ffe59a';
  context.stroke();

  history.forEach((item, index) => {
    if (item.score === null || item.score === undefined) {
      return;
    }

    const x = xFor(index);
    const y = yFor(Number(item.score) || 0);
    context.beginPath();
    context.arc(x, y, index === history.length - 1 ? 4.5 : 3, 0, Math.PI * 2);
    context.fillStyle = index === history.length - 1 ? '#ffffff' : '#ffe59a';
    context.fill();
  });

  const firstDate = history[0]?.date?.slice(5) || '';
  const lastDate = history[history.length - 1]?.date?.slice(5) || '';
  context.fillStyle = 'rgba(232, 237, 243, 0.6)';
  context.textBaseline = 'top';
  context.textAlign = 'left';
  context.fillText(firstDate, padding.left, height - 20);
  context.textAlign = 'right';
  context.fillText(lastDate, width - padding.right, height - 20);
}

function formatCheckinReward(item) {
  const magnetic = Number(item.rewardMagnetic || 0);
  const electric = Number(item.rewardElectrons || 0);
  if (magnetic > 0) return `+${magnetic} 磁元`;
  if (electric > 0) return `+${electric} 电元（历史）`;
  // Never invent a reward from the streak or mislabel a magnetic record as electric.
  return item.date >= '2026-09-16' ? '磁元奖励待核对' : '+0 电元（历史）';
}

async function openFortuneModal() {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  const modal = ensureFortuneModal();
  const badge = modal.querySelector('#fortune-badge');
  const date = modal.querySelector('#fortune-date');
  const score = modal.querySelector('#fortune-score');
  const tagline = modal.querySelector('#fortune-tagline');
  const checkinButton = modal.querySelector('#fortune-checkin-button');
  const records = modal.querySelector('#fortune-records');
  const chartCaption = modal.querySelector('#fortune-chart-caption');

  modal.classList.remove('hidden');
  badge.className = 'fortune-badge';
  badge.textContent = '加载中';
  date.textContent = '';
  score.textContent = '';
  tagline.textContent = '';
  chartCaption.textContent = '签到记录';
  records.innerHTML = `<p class="fortune-record-empty">正在加载签到记录...</p>`;
  checkinButton.disabled = true;
  checkinButton.textContent = '加载中';

  const renderCheckinPayload = (payload) => {
    userState.fortuneBonusEnabled = Boolean(payload.fortuneBonusEnabled);
    setCheckinShortcutState(payload.checkedInToday);
    if (payload.user) {
      saveSession(userState.token, payload.user, { preserveProfileDraft: userState.uid === payload.user.uid });
    }
    const today = payload.today || payload.todayFortune;
    const result = getFortuneResult(Number(today?.fortuneScore ?? today?.score ?? 0), today?.date);

    badge.className = `fortune-badge ${result.colorClass}`;
    badge.textContent = result.label;
    date.textContent = result.date;
    score.textContent = `今日运势 ${result.score}`;
    tagline.textContent = result.tagline;
    checkinButton.disabled = Boolean(payload.checkedInToday);
    checkinButton.textContent = payload.checkedInToday
      ? '今日已签到'
      : result.date >= '2026-09-16'
        ? '签到领取磁元'
        : '签到领取电元';
    renderCheckinCalendar(records, payload);
  };

  try {
    const payload = await callApi('/checkin', { method: 'GET' });
    renderCheckinPayload(payload);
    checkinButton.onclick = async () => {
      checkinButton.disabled = true;
      checkinButton.textContent = '签到中';
      try {
        const nextPayload = await callApi('/checkin', { method: 'POST' });
        renderCheckinPayload(
          nextPayload.summary ? { ...nextPayload.summary, user: nextPayload.user } : nextPayload,
        );
      } catch (error) {
        tagline.textContent = error.message || '签到未完成，请重试';
        checkinButton.disabled = false;
        checkinButton.textContent = '重试签到';
      }
    };
  } catch (error) {
    badge.className = 'fortune-badge fortune-awful';
    badge.textContent = '失败';
    tagline.textContent = error.message || '获取签到失败';
    checkinButton.disabled = false;
    checkinButton.textContent = '重试';
    checkinButton.onclick = () => openFortuneModal();
  }
}

function ensureElectromagneticModal() {
  let modal = document.getElementById('electromagnetic-modal');

  if (modal) {
    return modal;
  }

  modal = document.createElement('div');
  modal.id = 'electromagnetic-modal';
  modal.className = 'fortune-modal electromagnetic-modal hidden';
  modal.innerHTML = `
    <div class="fortune-backdrop" data-action="close"></div>
    <section class="fortune-panel electromagnetic-panel currency-guide-panel" role="dialog" aria-modal="true" aria-labelledby="electromagnetic-title">
      <button class="fortune-close" type="button" data-action="close" aria-label="关闭"><img class="ui-icon" src="/assets/icons/close.svg" alt="" aria-hidden="true" /></button>
      <h2 class="fortune-title" id="electromagnetic-title">电磁场系统</h2>
      <p class="fortune-tagline">把认真探索和日常陪伴，变成一点点积累。</p>
      <div class="electromagnetic-balances" id="electromagnetic-balances"></div>
      <section class="electromagnetic-section">
        <h3>磁元 · 日常参与</h3>
        <ul class="currency-guide-list">
          <li>连续签到第1、2、3天分别获得1、2、3磁元，之后每天3磁元；中断后从第1天重新累计。</li>
          <li>当天运势为大吉或祥瑞时，签到额外获得1磁元。</li>
          <li>日常讨论：发帖会获得1磁元，收到他人点击“令人高兴”或“恭喜”时帖子作者获得1磁元，收到“有启发性”时帖子作者获得2磁元，日常讨论每日最多累计获得3磁元。</li>
          <li>帖子或回帖被管理员设为精华，每篇获得5磁元，独立于日常参与奖励。</li>
        </ul>
      </section>
      <section class="electromagnetic-section">
        <h3>电元 · 探索与贡献</h3>
        <ul class="currency-guide-list">
          <li>公测期间，发现并提交有价值的问题，经审核可获得5–50电元奖励。</li>
          <li>照顾 Max：每次有效喂养按泊松过程随机长毛，长期平均每5条鱼约1份，并非第五次必得；按北京时间每天最多剪一份。剪下后用橡胶棒摩擦，每份获得2电元。橡胶棒7磁元购买，可反复使用。</li>
          <li>后续课程配套入驻后，将开放学习内容相关的电元奖励，具体获取方式随课程公布。</li>
        </ul>
      </section>
      <section class="electromagnetic-section">
        <h3>热力 · 你的活跃度</h3>
        <ul class="currency-guide-list">
          <li>花费电元或磁元时，会产生对应大小的热力，热力值每天减半。</li>
        </ul>
      </section>
      <section class="electromagnetic-section">
        <h3>使用与转换</h3>
        <p>电元和磁元可在商城购买装扮、收藏、消耗品与伙伴。每个微分器可将10电元转换为10磁元，或将10磁元转换为10电元，但会收取4电元或4磁元的手续费。</p>
        <a class="electromagnetic-button" href="/electromagnetic">前往商城</a>
        <a class="electromagnetic-button" href="/inventory">打开仓库</a>
      </section>
      <p class="discussion-message" id="electromagnetic-message"></p>
    </section>
  `;
  document.body.append(modal);
  modal.addEventListener('click', handleElectromagneticModalClick);
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeElectromagneticModal();
    } else if (event.key === 'Tab') {
      const focusable = [...modal.querySelectorAll('button, a[href]')].filter(
        (el) => !el.disabled && el.getClientRects().length,
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  return modal;
}

let currencyGuideTrigger;

let currencyGuideUnit;

function closeElectromagneticModal() {
  document.getElementById('electromagnetic-modal')?.classList.add('hidden');
  if (currencyGuideTrigger?.isConnected) currencyGuideTrigger.focus();
  else if (currencyGuideUnit)
    document
      .querySelector(`#user-status .currency-${currencyGuideUnit}[data-currency-guide]`)
      ?.focus();
}

function renderElectromagneticModal(payload) {
  const modal = ensureElectromagneticModal();
  const balances = modal.querySelector('#electromagnetic-balances');

  if (payload.user) {
    saveSession(userState.token, payload.user);
  }

  balances.innerHTML = [
    renderCurrency('electric', userState.electrons),
    renderCurrency('magnetic', userState.manetrons),
    renderCurrency('heat', userState.heat),
  ].join('');
}

async function openElectromagneticModal() {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  const modal = ensureElectromagneticModal();
  const message = modal.querySelector('#electromagnetic-message');
  currencyGuideTrigger = document.activeElement;
  currencyGuideUnit = currencyGuideTrigger?.classList.contains('currency-electric')
    ? 'electric'
    : 'magnetic';
  modal.classList.remove('hidden');
  modal.querySelector('.fortune-close').focus();
  message.textContent = '正在加载...';

  try {
    const payload = await callApi('/electromagnetic', { method: 'GET' });
    renderElectromagneticModal(payload);
    message.textContent = '';
  } catch (error) {
    message.textContent = error.message;
  }
}

async function handleElectromagneticModalClick(event) {
  const close = event.target.closest("[data-action='close']");
  if (close) {
    closeElectromagneticModal();
    return;
  }

  const button = event.target.closest('[data-action]');
  if (!button || button.dataset.action === 'close') {
    return;
  }

  const modal = ensureElectromagneticModal();
  const message = modal.querySelector('#electromagnetic-message');
  const { action } = button.dataset;
  button.disabled = true;
  message.textContent = '处理中...';

  try {
    let payload;
    if (action === 'buy-differentiator') {
      payload = await callApi('/electromagnetic/shop/differential-converter', {
        method: 'POST',
        body: JSON.stringify({
          currency: button.dataset.currency,
          requestKey: getEconomyIntent(`converter-buy:${button.dataset.currency}`),
        }),
      });
      economyIntents.delete(`converter-buy:${button.dataset.currency}`);
    } else if (action === 'convert') {
      payload = await callApi('/electromagnetic/convert', {
        method: 'POST',
        body: JSON.stringify({
          direction: button.dataset.direction,
          requestKey: getEconomyIntent(`convert:${button.dataset.direction}`),
        }),
      });
      economyIntents.delete(`convert:${button.dataset.direction}`);
    }

    if (payload) {
      renderElectromagneticModal(payload);
      message.textContent = '已更新';
      window.dispatchEvent(new CustomEvent('freebbs:wallet-updated'));
    }
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

const economyIntents = new Map();

function getEconomyIntent(action) {
  const existing = economyIntents.get(action);
  if (!existing || existing.token !== userState.token)
    economyIntents.set(action, { token: userState.token, key: crypto.randomUUID() });
  return economyIntents.get(action).key;
}

let goldenNameClockOffsetMs = 0;

let goldenNameLatestServerNowMs = 0;

let goldenNameRefreshTimer = 0;

let goldenNameRefreshQueued = false;

function refreshGoldenNameEffects() {
  goldenNameRefreshQueued = false;
  window.clearTimeout(goldenNameRefreshTimer);
  goldenNameRefreshTimer = 0;
  const nowMs = Date.now() + goldenNameClockOffsetMs;
  let remainingMs = Infinity;
  document.querySelectorAll('[data-golden-name-expires]').forEach((node) => {
    const expiresAtMs = Number(node.dataset.goldenNameExpires || 0);
    const active = Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
    node.classList.toggle('has-golden-name', active);
    if (active) remainingMs = Math.min(remainingMs, expiresAtMs - nowMs);
    else delete node.dataset.goldenNameExpires;
  });
  if (Number.isFinite(remainingMs)) {
    goldenNameRefreshTimer = window.setTimeout(
      refreshGoldenNameEffects,
      Math.min(remainingMs + 1, 60000),
    );
  }
}

function queueGoldenNameRefresh() {
  if (goldenNameRefreshQueued) return;
  goldenNameRefreshQueued = true;
  queueMicrotask(refreshGoldenNameEffects);
}

function getActiveGoldenNameExpiry(goldenName) {
  if (!goldenName?.active) return 0;
  const expiresAtMs = Number(goldenName.expiresAtMs || 0);
  const serverNowMs = Number(goldenName.serverNowMs || 0);
  if (Number.isFinite(serverNowMs) && serverNowMs > goldenNameLatestServerNowMs) {
    goldenNameLatestServerNowMs = serverNowMs;
    goldenNameClockOffsetMs = serverNowMs - Date.now();
  }
  const active = Number.isFinite(expiresAtMs) && expiresAtMs > Date.now() + goldenNameClockOffsetMs;
  if (active) queueGoldenNameRefresh();
  return active ? expiresAtMs : 0;
}

function isGoldenNameActive(goldenName) {
  return getActiveGoldenNameExpiry(goldenName) > 0;
}

function syncGoldenNameElement(node, goldenName) {
  if (!node) return;
  const expiresAtMs = getActiveGoldenNameExpiry(goldenName);
  node.classList.toggle('has-golden-name', expiresAtMs > 0);
  if (expiresAtMs > 0) node.dataset.goldenNameExpires = String(expiresAtMs);
  else delete node.dataset.goldenNameExpires;
}

const escapeHtml = globalThis.FreeBbsHtml.escapeHtml;

function getCopySuccessMessage(format) {
  if (format === 'word') {
    return '复制成功！请在word中粘贴使用';
  }

  if (format === 'latex') {
    return '复制成功！请复制到overleaf或其他latex编辑软件中使用';
  }

  return '复制成功';
}

function showCopySuccessPopup(format) {
  let popup = document.getElementById('copy-success-popup');

  if (!popup) {
    popup = document.createElement('div');
    popup.id = 'copy-success-popup';
    popup.className = 'copy-success-popup hidden';
    popup.setAttribute('role', 'status');
    popup.setAttribute('aria-live', 'polite');
    document.body.append(popup);
  }

  window.clearTimeout(Number(popup.dataset.timer || 0));
  popup.textContent = getCopySuccessMessage(format);
  popup.classList.remove('hidden');
  popup.classList.remove('is-visible');
  window.requestAnimationFrame(() => {
    popup.classList.add('is-visible');
  });
  popup.dataset.timer = String(
    window.setTimeout(() => {
      popup.classList.remove('is-visible');
      window.setTimeout(() => popup.classList.add('hidden'), 180);
    }, 2200),
  );
}

function renderCurrency(type, value, interactive = false) {
  const iconMap = {
    electric: 'electron',
    magnetic: 'magnetron',
    heat: 'flame',
  };
  const labelMap = {
    electric: '电元',
    magnetic: '磁元',
    heat: '热力',
  };
  const icon = iconMap[type] || 'electron';
  const label = labelMap[type] || '电元';

  const tag = interactive && type !== 'heat' ? 'button' : 'span';
  return `
    <${tag} ${tag === 'button' ? 'type="button" data-currency-guide aria-haspopup="dialog"' : ''} class="currency currency-${type}" data-tooltip="${label}" aria-label="${label}${tag === 'button' ? '：查看获取与使用规则' : ''}">
      <img class="currency-icon" src="/assets/icons/${icon}.svg" alt="${label}" />
      <span class="currency-value">${value}</span>
    </${tag}>
  `;
}

function formatDateTime(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatDateOnly(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getLearningRouteMeta(pathname) {
  return (
    {
      '/world': {
        title: '返回学习世界',
        description: '继续浏览课程入口和知识地图。',
      },
      '/course': {
        title: '继续课程知识地图',
        description: '回到最近打开的课程地图，继续定位知识点。',
      },
      '/knowledge': {
        title: '继续知识点阅读',
        description: '回到最近阅读的知识点与课程资料。',
      },
    }[pathname] || null
  );
}

function recordRecentLearningRoute() {
  const pathname = window.location.pathname.replace(/\/$/, '') || '/';
  const meta = getLearningRouteMeta(pathname);

  if (!meta) {
    return;
  }

  localStorage.setItem(
    WORKBENCH_LAST_LEARNING_KEY,
    JSON.stringify({
      href: `${pathname}${window.location.search}`,
      pathname,
    }),
  );
}

function renderHeaderBalances() {
  if (!userStatus) return;
  const desktop = window.matchMedia('(min-width: 901px)').matches;
  const values = userState.isLoggedIn
    ? [userState.electrons, userState.manetrons, userState.heat]
    : ['-', '-', '-'];
  userStatus.innerHTML = ['electric', 'magnetic', 'heat']
    .map((type, index) => renderCurrency(type, values[index], !desktop && userState.isLoggedIn))
    .join('');
  if (desktop) {
    userStatus.setAttribute('data-currency-guide', '');
    userStatus.setAttribute('role', 'button');
    userStatus.tabIndex = 0;
    userStatus.setAttribute('aria-haspopup', 'dialog');
    userStatus.setAttribute(
      'aria-label',
      `电元 ${values[0]}，磁元 ${values[1]}，热力 ${values[2]}，点击查看三种资产的说明`,
    );
  } else {
    for (const attribute of [
      'data-currency-guide',
      'role',
      'tabindex',
      'aria-haspopup',
      'aria-label',
    ])
      userStatus.removeAttribute(attribute);
  }
}

function renderUser() {
  if (!userState.isLoggedIn) {
    userName.textContent = '登录/注册';
    userName.classList.remove('has-golden-name');
    delete userName.dataset.goldenNameExpires;
    userName.title = '';
    userName.disabled = false;
    if (userRole) {
      userRole.textContent = '学生';
    }
    userSettingsButton?.classList.add('hidden');
    userLogoutButton?.classList.add('hidden');
    renderHeaderBalances();
    avatarImages.forEach((image) => {
      image.src = DEFAULT_AVATAR;
    });
    avatarButtons.forEach((button) => {
      delete button.dataset.avatarFrame;
      button.setAttribute('aria-label', '登录或注册');
    });
    window.dispatchEvent(new CustomEvent('freebbs:user-rendered'));
    return;
  }

  userName.textContent = userState.username;
  userName.title = userState.username;
  userName.disabled = true;
  syncGoldenNameElement(userName, userState.goldenName);
  if (userRole) {
    userRole.textContent = userState.isAdmin
      ? '管理员'
      : USER_ROLE_LABELS[userState.role] || '学生';
  }
  userSettingsButton?.classList.remove('hidden');
  userLogoutButton?.classList.remove('hidden');
  renderHeaderBalances();
  avatarImages.forEach((image) => {
    image.src = getAvatarUrl(userState.avatarPath);
  });
  avatarButtons.forEach((button) => {
    button.dataset.avatarFrame = ['frame_orbit', 'frame_aurora'].includes(
      userState.cosmetics?.frame,
    )
      ? userState.cosmetics.frame
      : '';
    button.setAttribute('aria-label', '打开我的个人主页');
  });
  window.dispatchEvent(new CustomEvent('freebbs:user-rendered'));
}

function openModal(mode = 'login') {
  window.location.href = mode === 'register' ? '/register' : '/login';
}

function saveSession(token, user, { preserveProfileDraft = false } = {}) {
  if (userState.uid !== (user.uid || '')) userState.cosmetics = {};
  userState.isLoggedIn = true;
  userState.token = token;
  userState.uid = user.uid || '';
  userState.username = user.username;
  userState.fullName = user.fullName || '';
  userState.studentId = user.studentId || '';
  userState.role = user.role || 'student';
  userState.isAdmin = Boolean(user.isAdmin || user.role === 'admin');
  userState.avatarPath = user.avatarPath || '';
  userState.cosmetics = user.cosmetics || userState.cosmetics || {};
  userState.bio = user.bio || '';
  userState.websiteUrl = user.websiteUrl || '';
  userState.goldenName = user.goldenName || null;
  userState.electrons = user.electrons ?? 0;
  userState.manetrons = user.manetrons ?? 0;
  userState.heat = user.heat ?? 0;
  if (localStorage.getItem(STORAGE_KEY) !== token) {
    try {
      sessionStorage.removeItem('freebbs_activity_receipts_v2');
    } catch {
      /* Storage may be blocked. */
    }
  }
  localStorage.setItem(STORAGE_KEY, token);
  window.dispatchEvent(new CustomEvent('freebbs:session-saved'));
  renderUser();
  window.dispatchEvent(new CustomEvent('freebbs:session-change', { detail: { user, preserveProfileDraft } }));
  if (user.requiresUsernameChange) {
    window.freeBbsAccount?.requireValidUsername(user);
    return;
  }
  renderAccountNavigation();
  window.dispatchEvent(new CustomEvent('freebbs:account-ready', { detail: { preserveProfileDraft } }));
}

function clearSession() {
  userState.cosmetics = {};
  userState.isLoggedIn = false;
  userState.token = '';
  userState.uid = '';
  userState.username = '';
  userState.fullName = '';
  userState.studentId = '';
  userState.role = '';
  userState.isAdmin = false;
  userState.avatarPath = '';
  userState.bio = '';
  userState.websiteUrl = '';
  userState.goldenName = null;
  userState.electrons = 0;
  userState.manetrons = 0;
  userState.heat = 0;
  try {
    sessionStorage.removeItem('freebbs_activity_receipts_v2');
  } catch {
    /* Storage may be blocked. */
  }
  localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new CustomEvent('freebbs:session-cleared'));
  window.dispatchEvent(new CustomEvent('freebbs:session-change', { detail: { user: null } }));
  setCheckinShortcutState(false);
  renderUser();
  renderAccountNavigation();
  window.dispatchEvent(new CustomEvent('freebbs:account-ready'));
}

async function callApi(path, options = {}) {
  return globalThis.FreeBbsApi.callApi(path, options, {
    apiBase: API_BASE_URL,
    token: userState.token,
    runtime: window.freeBbsRequests,
    onPayload: (payload) => window.FreeBbsPostLaser?.sync(payload),
  });
}

async function restoreSession() {
  if (!userState.token) {
    if (isSettingsPage() || isAdminManagementPage()) {
      window.location.replace('/login');
      return;
    }
    renderUser();
    return;
  }

  const restoringToken = userState.token;
  try {
    const payload = await callApi('/auth/me', {
      method: 'GET',
      timeoutMs: 8000,
    });

    if (getStoredAuthToken() !== restoringToken) return;
    saveSession(restoringToken, payload.user);

    if (isAdminManagementPage() && !userState.isAdmin) {
      window.location.replace('/');
    }
  } catch (error) {
    // A navigation abort or temporary outage does not invalidate a saved credential.
    // Ignore stale responses after another tab/account has changed the token.
    if (getStoredAuthToken() !== restoringToken) return;
    if (error.status !== 401) {
      if (userName) userName.title = '登录状态暂未确认，请刷新重试';
      return;
    }
    clearSession();
    if (isSettingsPage() || isAdminManagementPage()) {
      window.location.replace('/login');
    }
  }
}

async function loadFortuneConfig() {
  try {
    const payload = await callApi('/fortune-config', {
      method: 'GET',
    });

    userState.fortuneBonusEnabled = Boolean(payload.fortuneBonusEnabled);
  } catch {
    userState.fortuneBonusEnabled = false;
  }

  window.dispatchEvent(new CustomEvent('freebbs:fortune-config'));
}

function isSettingsPage() {
  return isCurrentPath('/settings');
}

function isAdminUsersPage() {
  return isCurrentPath('/adminusers');
}

function isSystemSettingsPage() {
  const path = window.location.pathname.replace(/\/$/, '') || '/';
  return path === '/system-settings' || path.startsWith('/system-settings/');
}

function isAdminManagementPage() {
  return isAdminUsersPage() || isSystemSettingsPage();
}

function isPublicProfilePage() {
  return isCurrentPath('/profile') || isCurrentPath('/ranch');
}

function isCurrentPath(pagePath) {
  const pathname = window.location.pathname.replace(/\/$/, '') || '/';
  return pathname === pagePath || pathname === `${pagePath}.html`;
}

function isValidPublicUid(uid) {
  const value = String(uid || '').trim();
  return /^u_?[a-z0-9]{6,32}$/i.test(value) || /^20\d{8}$/.test(value);
}

function getProfileHref(uid) {
  if (!isValidPublicUid(uid)) {
    return '';
  }

  return `/profile?uid=${encodeURIComponent(uid)}`;
}

function renderAuthorProfileLink(author, className, includeAvatar = false) {
  const displayName = escapeHtml(
    author?.displayName || author?.fullName || author?.username || '匿名用户',
  );
  const profileHref = getProfileHref(author?.uid);
  const identities = window.FreeBbsIdentityBadges?.markup(author) || '';
  const frame = window.FreeBbsProfileExtras?.frame(author?.cosmetics) || '';
  const nameplate = window.FreeBbsProfileExtras?.badge(author?.cosmetics?.nameplate) || '';
  const goldenNameExpiry = getActiveGoldenNameExpiry(author?.goldenName);
  const nameClass = goldenNameExpiry ? 'user-display-name has-golden-name' : 'user-display-name';
  const goldenNameAttribute = goldenNameExpiry
    ? ` data-golden-name-expires="${goldenNameExpiry}"`
    : '';

  if (!profileHref) {
    return includeAvatar
      ? `
        <span class="${className}">
          <img class="discussion-post-avatar" src="${escapeHtml(getAvatarUrl(author?.avatarPath))}" alt="${displayName} 的头像" />
          <span class="${nameClass}"${goldenNameAttribute}>${displayName}</span>
        </span>
      `
      : `<span class="${className}"><span class="${nameClass}"${goldenNameAttribute}>${displayName}</span>${identities}</span>`;
  }

  return includeAvatar
    ? `
      <a class="${className}" data-action="open-profile" href="${profileHref}">
        <span class="discussion-avatar-frame" data-frame="${frame}">
          <img class="discussion-post-avatar" src="${escapeHtml(getAvatarUrl(author?.avatarPath))}" alt="${displayName} 的头像" />
        </span>
        <span class="${nameClass}"${goldenNameAttribute}>${displayName}</span>
      </a>
    `
    : `<a class="${className}" data-action="open-profile" href="${profileHref}"><span class="${nameClass}"${goldenNameAttribute}>${displayName}</span>${nameplate}${identities}</a>`;
}

function normalizeWebsiteUrl(value) {
  const raw = String(value || '').trim();

  if (!raw) {
    return '';
  }

  const candidate = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`;

  try {
    return new URL(candidate).toString();
  } catch {
    return '';
  }
}

function renderAccountNavigation() {
  const isAdmin = userState.isLoggedIn && userState.isAdmin;
  const showEconomyNavigation = userState.isLoggedIn;
  const shouldHideEconomyLink = (link) =>
    !showEconomyNavigation && !link.hasAttribute('data-workbench-economy-entry');

  manageLinks.forEach((link) => {
    link.classList.toggle('hidden', !isAdmin);
  });

  document.querySelectorAll('.system-settings-link').forEach((link) => {
    link.classList.toggle('hidden', !isAdmin);
  });

  document.querySelectorAll('[data-admin-content]').forEach((content) => {
    content.classList.toggle('hidden', !isAdmin);
  });

  fortuneLinks.forEach((link) => {
    link.classList.toggle('hidden', isPublicProfilePage() || shouldHideEconomyLink(link));
  });

  electromagneticLinks.forEach((link) => {
    link.classList.toggle('hidden', shouldHideEconomyLink(link));
  });

  inventoryLinks.forEach((link) => {
    link.classList.toggle('hidden', shouldHideEconomyLink(link));
  });

  centerActiveMobileNavigation();
}

function handleAuthEntry() {
  if (!userState.isLoggedIn) {
    openModal('login');
  }
}

function handleAvatarEntry() {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  const href = getProfileHref(userState.uid);
  if (href) window.location.href = href;
}

function handleUserSettingsClick() {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  if (!isSettingsPage()) {
    window.location.href = '/settings';
  }
}

function handleUserLogoutClick() {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  if (window.confirm(`确认退出 ${userState.fullName || userState.username}？`)) {
    clearSession();
    if (isSettingsPage()) {
      window.location.href = '/';
    }
  }
}

// One shared guide controller follows the user across existing pages.
async function loadMaxGuide() {
  if (loadMaxGuide.pending) return loadMaxGuide.pending;
  loadMaxGuide.modules ||= new Map();
  const modules = loadMaxGuide.modules;
  const loadScript = (source) => {
    if (modules.has(source)) return modules.get(source);
    const pending = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        if (error) {
          script.remove();
          modules.delete(source);
          reject(error);
        } else resolve();
      };
      const timer = setTimeout(() => {
        finish(new Error('Guide module loading timed out'));
      }, 10000);
      script.src = source;
      script.onload = () => finish();
      script.onerror = () => finish(new Error('Guide module unavailable'));
      document.head.append(script);
    });
    modules.set(source, pending);
    return pending;
  };
  const pending = (async () => {
    // A recovery keeps successful downloads and never runs two controllers.
    await Promise.all(
      ['/features/max/max-guide-releases.js', '/features/max/max-guide-stations.js', '/features/max/max-guide-geometry.js'].map(
        loadScript,
      ),
    );
    await loadScript('/features/max/max-guide.js');
  })();
  loadMaxGuide.pending = pending;
  try {
    await pending;
  } finally {
    if (loadMaxGuide.pending === pending) loadMaxGuide.pending = null;
  }
}

function handleAccountIdentityUpdated(event) {
  saveSession(event.detail.token || userState.token, event.detail.user, { preserveProfileDraft: true });
}
