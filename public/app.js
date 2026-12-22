const API_BASE_URL = (() => {
  if (window.FREEBBS_API_BASE) return window.FREEBBS_API_BASE;
  if (window.location.protocol === 'file:') return 'http://127.0.0.1:3001/api';
  // The frontend server forwards /api to the backend, including local development.
  return `${window.location.origin}/api`;
})();
const API_ROOT = API_BASE_URL.replace(/\/api$/, '');
const moderationImagePreviews = new Map();
const moderationImageRequests = new Map();
let moderationPreviewGeneration = 0;
const moderationSubmissionIntents = new Map();
let moderationEntryToken = null;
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
const MAX_AGENT_AVATAR = '/assets/max_the_agent_avatar.webp';

const STORAGE_KEY = 'free_bbs_auth_token';
const THEME_STORAGE_KEY = 'free_bbs_theme_mode';
const WORKBENCH_LAST_LEARNING_KEY = 'free_bbs_last_learning_route';
const DISCUSSION_REQUEST_TIMEOUT_MS = 5000;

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
const ADMIN_ROLE_OPTIONS = Object.entries(USER_ROLE_LABELS).filter(([role]) => role !== 'admin');
const userState = {
  isLoggedIn: false,
  token: getStoredAuthToken(),
  uid: '',
  username: '',
  fullName: '',
  studentId: '',
  identityType: '',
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
let economyShopItems = [];
const economyShortcutLinks = [];
let adminPermissionCatalog = { boards: [], courses: [] };
const adminUsersLoadState = { owner: '', requestId: 0, status: 'idle' };
let adminExpandedUserId = '';
let adminMessageTimer = 0;
let sessionReady = Promise.resolve();
let sessionRestored = false;
let discussionReady = Promise.resolve();

const userName = document.getElementById('user-name');
const userRole = document.getElementById('user-role');
const userStatus = document.getElementById('user-status');
const userSettingsButton = document.getElementById('user-settings-button');
const userLogoutButton = document.getElementById('user-logout-button');
const adminSection = document.getElementById('admin-section');
const adminUsers = document.getElementById('admin-users');
const adminMessage = document.getElementById('admin-message');
const adminAddUserButton = document.getElementById('admin-add-user');
const adminExportAiDialogsButton = document.getElementById('admin-export-ai-dialogs');
const adminUserSearch = document.getElementById('admin-user-search');
const adminUserRoleFilter = document.getElementById('admin-user-role-filter');
const adminUserScopeFilter = document.getElementById('admin-user-scope-filter');
const adminUserVisibleCount = document.getElementById('admin-user-visible-count');
const adminUserCountLabel = document.getElementById('admin-user-count-label');
const adminUserEmpty = document.getElementById('admin-user-empty');
const fortuneBonusToggle = document.getElementById('fortune-bonus-toggle');
const manageLinks = document.querySelectorAll('.manage-link');
const fortuneLinks = document.querySelectorAll('.fortune-link');
const avatarImages = document.querySelectorAll('.avatar-image');
const avatarButtons = document.querySelectorAll('.avatar');
const electromagneticLinks = Array.from(document.querySelectorAll('.electromagnetic-link'));
const inventoryLinks = Array.from(document.querySelectorAll('.inventory-link'));
const settingsForm = document.getElementById('settings-form');
const settingsMessage = document.getElementById('settings-message');
const settingsFullName = document.getElementById('settings-full-name');
const settingsBio = document.getElementById('settings-bio');
const settingsWebsiteUrl = document.getElementById('settings-website-url');
const settingsAvatarImage = document.getElementById('settings-avatar-image');
const settingsLogoutButton = document.getElementById('settings-logout-button');
const settingsPasswordForm = document.getElementById('settings-password-form');
const settingsPasswordMessage = document.getElementById('settings-password-message');
const settingsCurrentPassword = document.getElementById('settings-current-password');
const settingsNewPassword = document.getElementById('settings-new-password');
const settingsNewPasswordConfirm = document.getElementById('settings-new-password-confirm');
const settingsFontPreset = document.getElementById('settings-font-preset');
const settingsTypeScale = document.getElementById('settings-type-scale');
const settingsTypographyPreview = document.getElementById('settings-typography-preview');
const publicProfileAvatar = document.getElementById('public-profile-avatar');
const publicProfileName = document.getElementById('public-profile-name');
const publicProfileStudentId = document.getElementById('public-profile-student-id');
const publicProfileMajor = document.getElementById('public-profile-major');
const publicProfilePostCount = document.getElementById('public-profile-post-count');
const publicProfileLikeCount = document.getElementById('public-profile-like-count');
const publicProfileBio = document.getElementById('public-profile-bio');
const publicProfileWebsite = document.getElementById('public-profile-website');
const publicProfileMessage = document.getElementById('public-profile-message');
const homeDiscussionList = document.getElementById('home-discussion-list');
const homeFeedToggle = document.getElementById('home-feed-toggle');
const homeFeedModeLabel = document.getElementById('home-feed-mode-label');
const homeFeedStatus = document.getElementById('home-feed-status');
const homeBoardActivity = document.getElementById('home-board-activity');
const homeBoardStatus = document.getElementById('home-board-status');
const homeHeatList = document.getElementById('landing-heat-list');
const homeHeatStatus = document.getElementById('home-heat-status');
const homeBoardDesktopMedia = window.matchMedia('(min-width: 901px)');
const discussionLayout = document.querySelector('.discussion-layout');
const discussionBoardList = document.getElementById('discussion-board-list');
const discussionPostList = document.getElementById('discussion-post-list');
const discussionDetail = document.getElementById('discussion-detail');
const discussionCreateToggle = document.getElementById('discussion-create-toggle');
const discussionComposeForm = document.getElementById('discussion-compose-form');
const discussionComposeBoard = document.getElementById('discussion-compose-board');
const discussionComposeTitle = document.getElementById('discussion-compose-title');
const discussionComposeContent = document.getElementById('discussion-compose-content');
const discussionComposeMessage = document.getElementById('discussion-compose-message');
const discussionInsertImage = document.getElementById('discussion-insert-image');
const discussionImageInput = document.getElementById('discussion-image-input');
const discussionBoardAboutTitle = document.getElementById('discussion-board-about-title');
const discussionBoardAboutBody = document.getElementById('discussion-board-about-body');
const discussionBoardEdit = document.getElementById('discussion-board-edit');
const discussionBoardModerators = document.getElementById('discussion-board-moderators');
const discussionFilterControls = Array.from(document.querySelectorAll('[data-discussion-sort]'));
const discussionFilterStatus = document.getElementById('discussion-filter-status');
const workbenchGreeting = document.getElementById('workbench-greeting');
const workbenchDate = document.getElementById('workbench-date');
const workbenchContinueTitle = document.getElementById('workbench-continue-title');
const workbenchContinueDescription = document.getElementById('workbench-continue-description');
const workbenchContinueLink = document.getElementById('workbench-continue-link');
const workbenchPriorityList = document.getElementById('workbench-priority-list');
const workbenchNotificationList = document.getElementById('workbench-notification-list');
const workbenchScheduleList = document.getElementById('workbench-schedule-list');
const workbenchAgentAction = document.getElementById('workbench-agent-action');
const aiChatForm = document.getElementById('aichat-form');
const aiChatInput = document.getElementById('aichat-input');
const aiChatThread = document.getElementById('aichat-thread');
const aiChatStatus = document.getElementById('aichat-status');
const aiChatSend = document.getElementById('aichat-send');
const aiChatDialogList = document.getElementById('aichat-dialog-list');
const aiChatNewDialog = document.getElementById('aichat-new-dialog');
const aiChatDialogId = document.getElementById('aichat-dialog-id');
const aiChatShell = document.querySelector('.aichat-shell');
const aiChatDialogToggle = document.getElementById('aichat-dialog-toggle');
const aiChatDialogBackdrop = document.querySelector('.aichat-dialog-backdrop');
const aiChatDialogs = document.getElementById('aichat-dialogs');
const aiChatDialogClose = document.querySelector('.aichat-dialog-close');
const aiChatMain = document.querySelector('.aichat-main');
const aiChatDrawerMedia = window.matchMedia('(max-width: 900px)');
const discussionState = {
  scope: 'public',
  sessionVersion: 0,
  initialized: false,
  sessionStale: false,
  nextMyCursor: '',
  boards: [],
  boardsRequestId: 0,
  posts: [],
  postsStatus: 'idle',
  postsErrorMessage: '',
  postsByBoard: new Map(),
  postsHashByBoard: {},
  postsRequestId: 0,
  postRequestId: 0,
  postCache: new Map(),
  activeBoard: 'all',
  activePostId: '',
  isFallback: false,
  activePost: null,
  comments: [],
  commentsStatus: 'idle',
  commentsRequestId: 0,
  maxProgress: [],
  viewMode: 'latest',
  showDeleted: false,
  commentActionsPending: new Set(),
  expandedReplyThreads: new Set(),
  collapsedReplyThreads: new Set(),
};

function createDiscussionRequestSignal() {
  return typeof window.AbortSignal?.timeout === 'function'
    ? window.AbortSignal.timeout(DISCUSSION_REQUEST_TIMEOUT_MS)
    : undefined;
}
const DISCUSSION_COMMENT_PREVIEW_DELAY_MS = 160;
const DISCUSSION_COMMENT_DRAFT_LIMIT = 40;
const discussionCommentDrafts = new Map();
const discussionOpenReplyByPost = new Map();
const discussionCommentPreviewTimers = new WeakMap();
const homeDashboardState = {
  feedMode: 'balanced',
  feedCache: new Map(),
  feedRequestId: 0,
};
const aiChatState = {
  currentDid: '',
  pendingSend: null,
  dialogs: [],
  messages: [],
  isSending: false,
  statusTimer: 0,
  backgroundTaskId: '',
  dialogOwner: '',
  dialogSessionVersion: 0,
  dialogSessionStale: false,
  dialogsRequestId: 0,
  dialogRequestId: 0,
  requestedDid: '',
  dialogsStatus: 'idle',
  dialogsError: '',
};

function getStoredThemeMode() {
  if (window.freeBbsTheme) return window.freeBbsTheme.getCurrentMode();
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return document.body.classList.contains('theme-light') ? 'light' : 'dark';
  }
}

function applyThemeMode(mode) {
  if (window.freeBbsTheme) {
    window.freeBbsTheme.applyMode(mode);
    return;
  }
  const normalizedMode = mode === 'light' ? 'light' : 'dark';
  document.body.classList.toggle('theme-light', normalizedMode === 'light');
  document.body.classList.toggle('theme-dark', normalizedMode !== 'light');

  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    const isLight = normalizedMode === 'light';
    button.setAttribute('aria-pressed', String(isLight));
    button.innerHTML = `
      <img class="nav-icon theme-toggle-icon" src="/assets/icons/${isLight ? 'moon' : 'sun'}.svg" alt="" aria-hidden="true" />
      <span>${isLight ? '暗色模式' : '明亮模式'}</span>
    `;
    button.setAttribute('aria-label', isLight ? '切换到暗色模式' : '切换到明亮模式');
    button.title = isLight ? '切换到暗色模式' : '切换到明亮模式';
  });
}

function applyThemeModeWithTransition(mode, event) {
  const button = event?.currentTarget;

  button?.classList.add('is-theme-switching');
  applyThemeMode(mode);

  if (button) {
    window.setTimeout(() => {
      button.classList.remove('is-theme-switching');
    }, 620);
  }
}

function toggleThemeMode(event) {
  const nextMode = document.body.classList.contains('theme-light') ? 'dark' : 'light';
  if (window.freeBbsTheme) window.freeBbsTheme.saveMode(nextMode);
  else {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextMode);
    } catch {
      // A blocked preference store must not prevent the current page changing theme.
    }
  }
  applyThemeModeWithTransition(nextMode, event);
}

function getStoredTypographyPreferences() {
  return window.freeBbsTypography.getStoredPreferences();
}

function applyTypographyPreferences(preferences, { persist = true } = {}) {
  const normalized = window.freeBbsTypography.applyPreferences(preferences);
  const preset = TYPOGRAPHY_PRESETS[normalized.fontPreset];
  const scale = TYPE_SCALE_PRESETS[normalized.typeScale];

  if (settingsFontPreset) {
    settingsFontPreset.value = normalized.fontPreset;
  }
  if (settingsTypeScale) {
    settingsTypeScale.value = normalized.typeScale;
  }
  if (settingsTypographyPreview) {
    settingsTypographyPreview.textContent = `${preset.name}：${preset.description} ${scale.name}字号：${scale.description}`;
  }
  if (persist) {
    window.freeBbsTypography.savePreferences(normalized);
  }
}

function initializeTypographyPreferences() {
  applyTypographyPreferences(window.freeBbsTypography.getCurrentPreferences(), { persist: false });

  settingsFontPreset?.addEventListener('change', () => {
    applyTypographyPreferences({
      ...window.freeBbsTypography.getCurrentPreferences(),
      fontPreset: settingsFontPreset.value,
    });
  });
  settingsTypeScale?.addEventListener('change', () => {
    applyTypographyPreferences({
      ...window.freeBbsTypography.getCurrentPreferences(),
      typeScale: settingsTypeScale.value,
    });
  });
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
    '/system-settings/mail': '发件邮箱',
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
    {
      href: '/teacher',
      icon: 'book',
      label: '教师工作台',
      className: 'teacher-workspace-link hidden',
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
const FALLBACK_DISCUSSION_BOARDS = [
  {
    id: -1,
    slug: 'daily',
    name: '日常',
    description: '本地测试版块',
    descriptionMarkdown: '本地测试版块。后端连接失败时显示。',
    canModerate: false,
    canManageModerators: false,
    sortOrder: 10,
  },
];
const FALLBACK_DISCUSSION_POST = {
  id: 'local-test-post',
  title: '测试帖子',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  board: {
    slug: 'daily',
    name: '日常',
  },
  isPinned: false,
  isFeatured: false,
  canFeature: false,
  canPin: false,
  canDelete: false,
  author: {
    id: -1,
    uid: 'u_local_admin',
    username: 'admin',
    fullName: '管理员',
    displayName: '管理员',
    avatarPath: '',
  },
  likeCount: 0,
  lightCount: 0,
  fireworksCount: 0,
  commentCount: 0,
  likedByMe: false,
  lightedByMe: false,
  fireworksByMe: false,
  contentMarkdown: [
    '这是一篇本地测试帖子，用于接口请求失败时占位。',
    '',
    '支持 **Markdown**，也支持 KaTeX：$E=mc^2$。',
    '',
    '$$',
    '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
    '$$',
  ].join('\n'),
};
const DISCUSSION_REACTIONS = {
  smile: {
    countKey: 'likeCount',
    activeKey: 'likedByMe',
    label: '令人高兴',
    inactiveIcon: '/assets/icons/smile.svg',
    activeIcon: '/assets/icons/smile.svg',
  },
  light: {
    countKey: 'lightCount',
    activeKey: 'lightedByMe',
    label: '有启发性',
    inactiveIcon: '/assets/icons/light-off.svg',
    activeIcon: '/assets/icons/light-on.svg',
  },
  fireworks: {
    countKey: 'fireworksCount',
    activeKey: 'fireworksByMe',
    label: '恭喜',
    inactiveIcon: '/assets/icons/fireworks.svg',
    activeIcon: '/assets/icons/fireworks.svg',
  },
};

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
      const draft =
        settingsForm && userState.uid === payload.user.uid
          ? { bio: settingsBio.value, website: settingsWebsiteUrl.value }
          : null;
      saveSession(userState.token, payload.user);
      if (draft) {
        settingsBio.value = draft.bio;
        settingsWebsiteUrl.value = draft.website;
      }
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
      loadHeatLeaderboard();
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
async function getCurrentAssets() {
  const payload = await callApi('/electromagnetic', { method: 'GET' });
  return payload.assets || [];
}

function renderEconomyBalances(target, user = userState) {
  if (!target) {
    return;
  }

  target.innerHTML = [
    renderCurrency('electric', user.electrons ?? 0),
    renderCurrency('magnetic', user.manetrons ?? 0),
    renderCurrency('heat', user.heat ?? 0),
  ].join('');
}

function renderShopCost(cost = {}, priceMode = 'alternative') {
  const parts = [];

  if (Number(cost.electric || 0) > 0) {
    parts.push(`${Number(cost.electric)} 电元`);
  }

  if (Number(cost.magnetic || 0) > 0) {
    parts.push(`${Number(cost.magnetic)} 磁元`);
  }

  return parts.join(priceMode === 'combined' ? ' ＋ ' : ' 或 ') || '未定价';
}

function renderShopItemMedia(item, { id = '', fallback = '/assets/icons/battery.svg' } = {}) {
  const extras = window.FreeBbsProfileExtras;
  const preview =
    item.key === 'max_pet' ? extras?.ranchPreview?.() : extras?.cosmeticPreview?.(item.key);
  if (preview) return preview;
  return `<img ${id ? `id="${escapeHtml(id)}"` : ''} src="${escapeHtml(item.image || fallback)}" alt="" aria-hidden="true" loading="lazy" decoding="async" width="512" height="512" />`;
}

function ensureShopInspectModal() {
  let modal = document.getElementById('shop-inspect-modal');

  if (modal) {
    return modal;
  }

  modal = document.createElement('div');
  modal.id = 'shop-inspect-modal';
  modal.className = 'fortune-modal shop-inspect-modal hidden';
  modal.innerHTML = `
    <div class="fortune-backdrop" data-action="close-shop-inspect"></div>
    <section class="fortune-panel shop-inspect-panel" role="dialog" aria-modal="true" aria-labelledby="shop-inspect-title" tabindex="-1">
      <button class="fortune-close" type="button" data-action="close-shop-inspect" aria-label="关闭"><img class="ui-icon" src="/assets/icons/close.svg" alt="" aria-hidden="true" /></button>
      <div class="shop-inspect-layout">
        <div class="shop-inspect-image">
          <img id="shop-inspect-image" src="/assets/icons/battery.svg" alt="" aria-hidden="true" />
        </div>
        <div class="shop-inspect-copy">
          <p class="discussion-kicker" id="shop-inspect-class"></p>
          <h2 id="shop-inspect-title"></h2>
          <p id="shop-inspect-desc"></p>
          <strong id="shop-inspect-price"></strong>
        </div>
        <div class="shop-inspect-actions" id="shop-inspect-actions"></div>
        <p class="discussion-message" id="shop-inspect-message" role="status" aria-live="polite"></p>
      </div>
    </section>
  `;
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeShopInspectModal();
      event.stopPropagation();
    }
    if (event.key !== 'Tab') return;
    const controls = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
  document.body.append(modal);
  return modal;
}

function showShopInspectModal(modal) {
  if (modal.classList.contains('hidden')) modal.returnFocus = document.activeElement;
  modal.classList.remove('hidden');
  modal.querySelector('.fortune-close').focus();
}

function closeShopInspectModal() {
  const modal = document.getElementById('shop-inspect-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  if (modal.returnFocus?.isConnected) modal.returnFocus.focus();
  else {
    // Buying or using an item re-renders the cards, replacing the original trigger.
    const triggerData = modal.returnFocus?.dataset;
    const replacement = [
      ...document.querySelectorAll(
        '[data-action="inspect-item"], [data-action="inspect-inventory-item"]',
      ),
    ].find(
      (element) =>
        triggerData &&
        element.dataset.action === triggerData.action &&
        element.dataset.itemKey === triggerData.itemKey &&
        element.dataset.assetKey === triggerData.assetKey,
    );
    replacement?.focus();
  }
}

function getCurrencyOwned(currency) {
  if (currency === 'electric') {
    return Number(userState.electrons || 0);
  }

  if (currency === 'magnetic') {
    return Number(userState.manetrons || 0);
  }

  return 0;
}

function renderActivationButton(item, currency) {
  if ((item.requiresPersonalPrice && !item.purchasePolicy) || item.purchasePolicy?.soldOut)
    return '';
  if (item.priceMode === 'combined') {
    if (currency !== 'electric') return '';
    const electric = Number(item.cost?.electric || 0);
    const magnetic = Number(item.cost?.magnetic || 0);
    if (!electric || !magnetic) return '';
    const disabled =
      getCurrencyOwned('electric') < electric || getCurrencyOwned('magnetic') < magnetic;
    return `<button class="electromagnetic-button economy-activation-button" data-action="purchase-item" data-item-key="${escapeHtml(item.key)}" data-currency="combined" type="button" ${disabled ? 'disabled' : ''}><span><b>合价购买 · ${electric} 电元 ＋ ${magnetic} 磁元</b><small>同时支付两种货币${disabled ? ' · 余额不足' : ''}</small></span></button>`;
  }
  const price = Number(item.cost?.[currency] || 0);

  if (!price) {
    return '';
  }

  const icon = currency === 'electric' ? 'electron' : 'magnetron';
  const label = currency === 'electric' ? '电元购买' : '磁元购买';
  const unit = currency === 'electric' ? '电元' : '磁元';
  const owned = getCurrencyOwned(currency);

  return `
    <button
      class="electromagnetic-button economy-activation-button"
      data-action="purchase-item"
      data-item-key="${escapeHtml(item.key)}"
      data-currency="${currency}"
      ${owned < price ? 'disabled' : ''}
      type="button"
    >
      <img src="/assets/icons/${icon}.svg" alt="" aria-hidden="true" />
      <span><b>${label} · ${price} ${unit}</b><small>持有 ${owned}${owned < price ? ' · 余额不足' : ''}</small></span>
    </button>
  `;
}

function normalizeShopCatalogItem(item) {
  const key = String(item?.key || '').trim();

  return {
    ...item,
    key,
    assetKey: String(item?.assetKey || key).trim(),
    name: String(item?.name || key).trim(),
    class: String(item?.class || 'usable').trim(),
    description: String(item?.description || '').trim(),
    desc: String(item?.desc || item?.description || '').trim(),
    image: String(item?.image || '').trim(),
    isGift: !(item?.isgift === false || item?.is_gift === false || item?.isGift === false),
    cost:
      item?.requiresPersonalPrice && !item?.purchasePolicy
        ? {}
        : item?.cost && typeof item.cost === 'object'
          ? item.cost
          : {},
  };
}

function renderShopItemPrice(item) {
  if (item.requiresPersonalPrice && !item.purchasePolicy) return '请刷新以获取账号价格';
  if (item.purchasePolicy?.soldOut) return '已达购买上限';
  return renderShopCost(item.cost, item.priceMode);
}

function renderPurchaseProgress(item) {
  if (!item.purchasePolicy || item.purchasePolicy.purchaseLimit === null) return '';
  const { purchasedCount, purchaseLimit, soldOut } = item.purchasePolicy;
  return `<p class="shop-purchase-progress">累计计数 ${Number(purchasedCount)} / ${Number(purchaseLimit)}${soldOut ? ' · 不可再购买' : ` · 下次购买第 ${Number(purchasedCount) + 1} 个`}</p>`;
}

function renderShopPurchaseActions(item) {
  if (item.key === 'laser' && item.laser?.owned)
    return '<p class="fortune-record-empty">已拥有激光器。<a href="/inventory">前往仓库充值</a></p>';
  return (
    [renderActivationButton(item, 'electric'), renderActivationButton(item, 'magnetic')].join('') ||
    `<p class="fortune-record-empty">${item.purchasePolicy?.soldOut ? '已达到该物品的购买上限，已有物品仍保留在仓库。' : '商品价格暂不可用，请刷新后再试。'}</p>`
  );
}

function renderShopRules(item) {
  const hint =
    item.key === 'golden_name_card'
      ? `<p class="shop-purchase-progress">购买后请到<a href="/inventory">仓库</a>点击「使用黄金名片」，使用时才开始计算 7 天有效期。</p>`
      : '';
  return (
    hint +
    (item.rules
      ? `<details class="shop-trade-rules" open><summary>购买与使用说明</summary><p>${escapeHtml(item.rules)}</p></details>`
      : '')
  );
}

async function resolveShopCatalog(payload) {
  // Personalized prices and sold-out state must not be overwritten by the static JSON catalog.
  if (Array.isArray(payload.shopItems)) return payload.shopItems.map(normalizeShopCatalogItem);
  return loadShopCatalogFromJson();
}

async function loadShopCatalogFromJson() {
  try {
    const response = await fetch('/data/shop-items.json', {
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error('shop catalog unavailable');
    }

    const payload = await response.json();
    const items = Array.isArray(payload.items) ? payload.items : [];
    return items
      .filter((item) => item.enabled !== false)
      .map(normalizeShopCatalogItem)
      .filter((item) => item.key);
  } catch {
    return [];
  }
}

function openShopInspectModal(itemKey) {
  const item = economyShopItems.find((shopItem) => shopItem.key === itemKey);

  if (!item) {
    return;
  }

  const modal = ensureShopInspectModal();
  modal.dataset.itemKey = item.key;
  modal.querySelector('.shop-inspect-image').innerHTML = renderShopItemMedia(item, {
    id: 'shop-inspect-image',
  });
  modal.querySelector('#shop-inspect-class').textContent =
    item.class === 'useless' ? '无用类' : '资产';
  modal.querySelector('#shop-inspect-title').textContent = item.name || item.key;
  modal.querySelector('#shop-inspect-desc').textContent = item.desc || item.description || '';
  modal.querySelector('#shop-inspect-price').textContent = renderShopItemPrice(item);
  modal.querySelector('#shop-inspect-message').textContent = '';
  modal.querySelector('#shop-inspect-actions').innerHTML =
    renderShopRules(item) + renderPurchaseProgress(item) + renderShopPurchaseActions(item);
  showShopInspectModal(modal);
}

function renderLaserControls(item) {
  if (item.key !== 'laser') return '';
  const { laser } = item;
  if (!laser?.owned) return '<p>请刷新仓库以获取激光器状态。</p>';
  const end = new Date(laser.expiresAtMs).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
  const active = laser.expiresAtMs > laser.serverNowMs;
  return `<section class="laser-controls" aria-label="激光器充值">
    <strong>${active ? '柔光已开启' : '激光器待充电'}</strong>
    <p>${active ? `发光至 ${escapeHtml(end)}（北京时间）` : '激发后即可开启柔光。'}<br />每 ${Number(laser.dailyPrice)} 电元＋${Number(laser.dailyMagnetic)} 磁元激发 24 小时，可累加时长。</p>
    <div>${[1, 7, 30]
      .map(
        (days) => `<button class="electromagnetic-button" type="button"
      data-action="charge-laser" data-days="${days}" ${getCurrencyOwned('electric') < days * laser.dailyPrice || getCurrencyOwned('magnetic') < days * laser.dailyMagnetic ? 'disabled' : ''}>
      激发 ${days} 天 · ${days * laser.dailyPrice} 电元＋${days * laser.dailyMagnetic} 磁元</button>`,
      )
      .join('')}</div>
    <p>提前充值会延长到期时间；停止充值不会消耗钱包余额。</p>
  </section>`;
}

async function handleLaserCharge(button) {
  const modal = ensureShopInspectModal();
  if (modal.dataset.charging === 'true') return;
  const item = economyShopItems.find((entry) => entry.key === 'laser');
  if (!item?.laser?.owned) return;
  const days = Number(button.dataset.days);
  const { dailyPrice, dailyMagnetic } = item.laser;
  const { token } = userState;
  // Retain the same request after an ambiguous failure, even if the modal is reopened.
  const scope = `${days}:${dailyPrice}:${dailyMagnetic}`;
  if (modal.laserIntent?.scope !== scope || modal.laserIntent?.token !== token)
    modal.laserIntent = { scope, token, key: window.crypto.randomUUID() };
  if (
    !window.confirm(
      `确认支付 ${days * dailyPrice} 电元＋${days * dailyMagnetic} 磁元，激发 ${days} 天？不会自动续费。`,
    )
  )
    return;
  modal.dataset.charging = 'true';
  modal.querySelectorAll('[data-action="charge-laser"]').forEach((node) => {
    node.disabled = true;
  });
  const message = modal.querySelector('#shop-inspect-message');
  message.textContent = '正在充值…';
  try {
    const payload = await callApi('/electromagnetic/laser/charge', {
      method: 'POST',
      body: JSON.stringify({
        currency: 'combined',
        days,
        quotedDailyPrice: dailyPrice,
        quotedDailyMagnetic: dailyMagnetic,
        requestKey: modal.laserIntent.key,
      }),
    });
    if (token !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) saveSession(token, payload.user);
    if (Array.isArray(payload.shopItems))
      economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
    delete modal.laserIntent;
    await loadInventoryPage();
    if (token !== userState.token || !userState.isLoggedIn) return;
    const asset = (window.freeBbsInventoryAssets || []).find((entry) => entry.key === 'laser');
    if (asset && modal.dataset.assetKey === 'laser' && !modal.classList.contains('hidden')) {
      openInventoryInspectModal(asset);
      modal.querySelector('#shop-inspect-message').textContent = payload.purchase.replayed
        ? '已确认原订单，没有重复扣款。'
        : '充值成功，发光时间已更新。';
    }
  } catch (error) {
    if (token !== userState.token || !userState.isLoggedIn) return;
    if (error.status === 409) {
      await loadInventoryPage();
      delete modal.laserIntent;
    }
    if (modal.dataset.assetKey === 'laser') message.textContent = error.message;
  } finally {
    delete modal.dataset.charging;
    if (token === userState.token) {
      modal.querySelectorAll('[data-action="charge-laser"]').forEach((node) => {
        node.disabled =
          getCurrencyOwned('magnetic') < Number(node.dataset.days) * dailyMagnetic ||
          getCurrencyOwned('electric') <
            Number(node.dataset.days) *
              (economyShopItems.find((entry) => entry.key === 'laser')?.laser?.dailyPrice ||
                dailyPrice);
      });
    }
  }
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

function formatGoldenNameExpiry(value) {
  const expiresAtMs = Number(value || 0);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return '未知时间';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(expiresAtMs));
}

function openInventoryInspectModal(asset) {
  if (!asset) {
    return;
  }

  const catalogItem = economyShopItems.find(
    (shopItem) => shopItem.assetKey === asset.key || shopItem.key === asset.key,
  );
  const item = catalogItem || asset.item || asset.metadata || {};
  const modal = ensureShopInspectModal();
  modal.dataset.itemKey = '';
  modal.dataset.assetKey = asset.key;
  modal.querySelector('.shop-inspect-image').innerHTML = renderShopItemMedia(
    { ...item, key: item.key || asset.key },
    { id: 'shop-inspect-image', fallback: '/assets/icons/inventory.svg' },
  );
  modal.querySelector('#shop-inspect-class').textContent =
    item.class === 'useless' ? '无用类' : '资产';
  modal.querySelector('#shop-inspect-title').textContent = item.name || asset.key || '资产';
  modal.querySelector('#shop-inspect-desc').textContent =
    item.desc || item.description || '这个资产还没有说明。';
  modal.querySelector('#shop-inspect-price').textContent = `持有 ${Number(asset.quantity || 0)} 个`;
  modal.querySelector('#shop-inspect-message').textContent = '';
  const canGift = Boolean(catalogItem) && catalogItem.isGift !== false;
  const converterActions =
    asset.key === 'differential_converter'
      ? `
      <button class="electromagnetic-button" data-action="convert" data-direction="electric_to_magnetic" type="button" title="10 电元转 10 磁元">电 → 磁</button>
      <button class="electromagnetic-button" data-action="convert" data-direction="magnetic_to_electric" type="button" title="10 磁元转 10 电元">磁 → 电</button>
    `
      : '';
  const goldenNameActions =
    asset.key === 'golden_name_card'
      ? `
      <div class="inventory-golden-name-actions">
        <p class="fortune-record-empty">${
          isGoldenNameActive(catalogItem?.goldenName)
            ? `当前黄金名片有效至 ${escapeHtml(formatGoldenNameExpiry(catalogItem.goldenName.expiresAtMs))}；再次使用会顺延 7 天。`
            : '使用后，名字将在接下来的 7 天显示为黄金色泽。'
        }</p>
        <button class="electromagnetic-button" data-action="use-golden-name" type="button">使用黄金名片</button>
      </div>
    `
      : '';
  const giftActions = canGift
    ? `
      <div class="inventory-gift-form" data-gift-asset-key="${escapeHtml(asset.key)}">
        <input class="inventory-gift-input" type="text" aria-label="接收者 UID 或昵称" placeholder="输入 UID 或昵称" maxlength="64" />
        <button class="electromagnetic-button" data-action="gift-inventory-item" data-asset-key="${escapeHtml(asset.key)}" type="button">赠与</button>
      </div>
    `
    : `<p class="fortune-record-empty">这个资产不能赠与。</p>`;
  modal.querySelector('#shop-inspect-actions').innerHTML = [
    renderShopRules(item),
    renderPurchaseProgress(item),
    renderLaserControls(item),
    window.FreeBbsProfileExtras?.inventoryActions(asset.key),
    goldenNameActions,
    converterActions,
    giftActions,
  ]
    .filter(Boolean)
    .join('');
  showShopInspectModal(modal);
}

function refreshOpenShopInspectActions(itemKey) {
  const modal = document.getElementById('shop-inspect-modal');

  if (!modal || modal.classList.contains('hidden') || modal.dataset.itemKey !== itemKey) {
    return;
  }

  const item = economyShopItems.find((shopItem) => shopItem.key === itemKey);
  const actions = modal.querySelector('#shop-inspect-actions');

  if (!item || !actions) {
    return;
  }

  const focusedCurrency = document.activeElement?.closest?.('[data-action="purchase-item"]')
    ?.dataset.currency;
  modal.querySelector('#shop-inspect-price').textContent = renderShopItemPrice(item);
  actions.innerHTML =
    renderShopRules(item) + renderPurchaseProgress(item) + renderShopPurchaseActions(item);
  if (focusedCurrency) {
    const next = [...actions.querySelectorAll('button:not(:disabled)')].find(
      (element) => element.dataset.currency === focusedCurrency,
    );
    (next || modal.querySelector('.fortune-close')).focus();
  }
}

function groupShopItems(items) {
  const groups = [
    {
      key: 'appearance',
      title: '装扮',
      description: '给每一次相遇，添一点自己的颜色。',
      items: [],
    },
    {
      key: 'collection',
      title: '收藏',
      description: '把好奇与发现，留在自己的收藏里。',
      items: [],
    },
    {
      key: 'consumables',
      title: '消耗品',
      description: '为下一次尝试，准备一点小小的助力。',
      items: [],
    },
    { key: 'companions', title: '伙伴', description: '一位新邻居，和草地上的小日常。', items: [] },
  ];
  const classes = {
    avatar_frame: 0,
    profile_card: 0,
    nameplate: 0,
    name_effect: 0,
    device: 0,
    collectible: 1,
    scholar_relic: 1,
    converter: 2,
    consumable: 2,
    pet: 3,
    pet_food: 3,
    pet_tool: 3,
    decoration: 3,
  };
  const order = [
    'frame_orbit',
    'frame_aurora',
    'card_blueprint',
    'card_twilight',
    'plate_observer',
    'plate_maxwell',
    'golden_name_card',
    'laser',
    'mysterious_fragment',
    'maxwell_spectacles',
    'faraday_ring',
    'shannon_coin',
    'hertz_resonator',
    'differential_converter',
    'fortune_bag',
    'max_pet',
    'fish',
    'fishbone',
  ];
  const rank = (item) => (order.includes(item.key) ? order.indexOf(item.key) : order.length);
  items
    .filter((item) => item.enabled !== false)
    .forEach((item) => {
      groups[classes[item.class] ?? 2].items.push(item);
    });
  groups.forEach((group) => group.items.sort((a, b) => rank(a) - rank(b)));
  return groups.filter((group) => group.items.length);
}

async function loadElectromagneticPage() {
  if (!isElectromagneticPage() && !isCurrentPath('/ranch')) {
    return;
  }

  const grid = document.getElementById('shop-grid');
  const message = document.getElementById('economy-message');

  if (!userState.isLoggedIn) {
    return;
  }

  const sessionToken = userState.token;
  try {
    if (message) {
      message.textContent = '正在加载商店...';
    }
    const payload = await callApi('/electromagnetic', { method: 'GET' });
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) {
      saveSession(userState.token, payload.user);
    }
    const catalog = await resolveShopCatalog(payload);
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    economyShopItems = catalog;
    const assetQuantityByKey = new Map(
      (payload.assets || []).map((asset) => [asset.key, Number(asset.quantity || 0)]),
    );
    if (grid) {
      grid.innerHTML =
        groupShopItems(economyShopItems)
          .map(
            (group) => `
        <section class="shop-section" data-shop-section="${group.key}" aria-labelledby="shop-section-${group.key}">
          <header class="shop-section-heading">
            <h2 id="shop-section-${group.key}">${group.title}</h2>
            <p>${group.description}</p>
          </header>
          <div class="shop-grid">
        ${group.items
          .map(
            (item) => `
        <article class="shop-item-card" data-item-key="${escapeHtml(item.key)}" data-product-class="${escapeHtml(item.class)}">
          <span class="asset-quantity-badge">已拥有 ${assetQuantityByKey.get(item.assetKey || item.key) || 0}</span>
          <div class="shop-item-image">
            ${renderShopItemMedia(item)}
          </div>
          <div class="shop-item-copy">
            <span class="shop-category">${escapeHtml({ avatar_frame: '头像框', nameplate: '铭牌', name_effect: '名字特效', profile_card: '主页主题', pet: '牧场伙伴', pet_food: '牧场食物', pet_tool: '牧场工具', scholar_relic: '学者收藏', collectible: '神秘收藏', decoration: '牧场纪念', device: '发光设备', converter: '货币转换', consumable: '消耗品' }[item.class] || '小物件')}</span>
            <h2>${escapeHtml(item.name)}</h2>
            <p>${escapeHtml(item.description || '查看详情，了解这个物品。')}</p>
            <strong class="shop-item-price">${escapeHtml(renderShopItemPrice(item))}</strong>
            ${renderPurchaseProgress(item)}
          </div>
          <div class="shop-item-actions">
            <button class="electromagnetic-button" data-action="inspect-item" data-item-key="${escapeHtml(item.key)}" type="button" aria-label="查看${escapeHtml(item.name)}详情">端详物品</button>
          </div>
        </article>
      `,
          )
          .join('')}
          </div>
        </section>`,
          )
          .join('') || `<p class="fortune-record-empty">暂无商品。</p>`;
    }
    if (message) {
      message.textContent = '';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

async function loadInventoryPage() {
  if (!isInventoryPage()) {
    return;
  }

  const list = document.getElementById('inventory-list');
  const message = document.getElementById('inventory-message');
  const balances = document.getElementById('inventory-balance-row');

  if (!userState.isLoggedIn) {
    return;
  }

  const sessionToken = userState.token;
  try {
    if (message) {
      message.textContent = '正在加载仓库...';
    }
    const payload = await callApi('/electromagnetic', { method: 'GET' });
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) {
      saveSession(userState.token, payload.user);
    }
    const catalog = await resolveShopCatalog(payload);
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    economyShopItems = catalog;
    const shopItemByAsset = new Map(
      economyShopItems.flatMap((item) => [
        [item.assetKey || item.key, item],
        [item.key, item],
      ]),
    );
    const assets = (payload.assets || []).map((asset) => {
      const catalogItem = shopItemByAsset.get(asset.key);
      return catalogItem
        ? {
            ...asset,
            item: catalogItem,
            isGift: catalogItem.isGift !== false,
          }
        : asset;
    });
    window.freeBbsInventoryAssets = assets;
    window.dispatchEvent(new CustomEvent('freebbs:inventory-change', { detail: { assets } }));
    renderEconomyBalances(balances);
    if (list) {
      list.innerHTML =
        assets
          // Earned bones have their own quantity/quote controls in the recycling section.
          .filter((asset) => !['ordinary_fishbone', 'golden_fishbone'].includes(asset.key))
          .map((asset) => {
            const item = asset.item || asset.metadata || {};
            return `
          <article class="inventory-item-row" data-asset-key="${escapeHtml(asset.key)}">
            <span class="asset-quantity-badge">已拥有 ${Number(asset.quantity || 0)}</span>
            <div class="inventory-item-image">
              ${renderShopItemMedia({ ...item, key: item.key || asset.key }, { fallback: '/assets/icons/inventory.svg' })}
            </div>
            <div class="inventory-item-copy">
              <h2>${escapeHtml(item.name || asset.key)}</h2>
              <p>${escapeHtml(item.description || '查看物品详情与可用操作。')}</p>
              ${renderPurchaseProgress(item)}
            </div>
            <div class="inventory-item-actions">
              <button class="electromagnetic-button" data-action="inspect-inventory-item" data-asset-key="${escapeHtml(asset.key)}" type="button" aria-label="查看${escapeHtml(item.name || asset.key)}详情">端详物品</button>
            </div>
          </article>
        `;
          })
          .join('') || `<p class="fortune-record-empty">仓库里还没有物品。</p>`;
    }
    if (message) {
      message.textContent = '';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

async function handleElectromagneticPageClick(event) {
  const closeInspect = event.target.closest("[data-action='close-shop-inspect']");
  if (closeInspect) {
    closeShopInspectModal();
    return;
  }

  const button = event.target.closest('[data-action]');

  if (
    !button ||
    button.disabled ||
    (!isElectromagneticPage() && !isCurrentPath('/ranch')) ||
    !['inspect-item', 'purchase-item'].includes(button.dataset.action)
  ) {
    return;
  }

  const message = document.getElementById('economy-message');
  if (button.dataset.action === 'inspect-item') {
    if (isCurrentPath('/ranch')) {
      const token = userState.token;
      await loadElectromagneticPage();
      if (token !== userState.token || !userState.isLoggedIn) return;
    }
    openShopInspectModal(button.dataset.itemKey || '');
    return;
  }
  const inspectModal = ensureShopInspectModal();
  if (inspectModal.dataset.purchasing === 'true') return;
  inspectModal.dataset.purchasing = 'true';
  inspectModal.querySelectorAll('[data-action="purchase-item"]').forEach((action) => {
    action.disabled = true;
  });
  inspectModal.querySelector('#shop-inspect-message').textContent = '正在激发...';
  if (message) {
    message.textContent = '处理中...';
  }

  const sessionToken = userState.token;
  try {
    if (button.dataset.action === 'purchase-item') {
      const itemKey = button.dataset.itemKey || '';
      const body = { currency: button.dataset.currency };
      const item = economyShopItems.find((entry) => entry.key === itemKey);
      if (item?.requiresPersonalPrice || item?.purchasePolicy) {
        if (!item?.purchasePolicy || item.purchasePolicy.soldOut) {
          throw new Error('请刷新商品，确认购买次数和价格后再试');
        }
        body.expectedPurchaseCount = item.purchasePolicy.purchasedCount;
        body.quotedCost = item.cost;
        const scope = `${itemKey}:${body.currency}:${body.expectedPurchaseCount}:${JSON.stringify(item.cost)}`;
        if (
          inspectModal.dataset.purchaseScope !== scope ||
          inspectModal.purchaseSession !== sessionToken
        ) {
          inspectModal.dataset.purchaseScope = scope;
          inspectModal.dataset.purchaseRequestKey = window.crypto.randomUUID();
          inspectModal.purchaseSession = sessionToken;
        }
        body.requestKey = inspectModal.dataset.purchaseRequestKey;
      }
      const payload = await callApi(
        `/electromagnetic/shop/${encodeURIComponent(itemKey)}/purchase`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
      );
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (payload.user) {
        saveSession(userState.token, payload.user);
      }
      if (Array.isArray(payload.shopItems))
        economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
      if (payload.purchase?.unlocked?.includes('plate_fishbone_master'))
        window.dispatchEvent(
          new CustomEvent('freebbs:achievement-unlocked', {
            detail: { key: 'plate_fishbone_master', uid: userState.uid, token: sessionToken },
          }),
        );
      await loadElectromagneticPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const modal = document.getElementById('shop-inspect-modal');
      const modalMessage = modal?.querySelector('#shop-inspect-message');
      if (modalMessage && modal.dataset.itemKey === itemKey) {
        modalMessage.textContent = payload.purchase
          ? `${item?.name || '物品'}已到账，花费 ${renderShopCost(payload.purchase.cost || { electric: payload.purchase.amount }, 'combined')}${payload.purchase.replayed ? '（已确认原订单，未重复扣款）' : ''}`
          : '已激发';
        if (payload.purchase?.unlocked?.includes('plate_fishbone_master'))
          modalMessage.textContent += ' 已解锁成就铭牌「鱼骨达人」，可前往个人主页佩戴。';
        if (itemKey === 'golden_name_card')
          modalMessage.textContent +=
            ' 尚未启用：请前往仓库，点击「使用黄金名片」后名字才会变为金色。';
      }
    }

    if (message) {
      message.textContent = '已更新';
    }
  } catch (error) {
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (error.status === 409) {
      await loadElectromagneticPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    }
    if (message) {
      message.textContent = error.message;
    }
    if (inspectModal.dataset.itemKey === button.dataset.itemKey) {
      inspectModal.querySelector('#shop-inspect-message').textContent = error.message;
    }
  } finally {
    delete inspectModal.dataset.purchasing;
    if (sessionToken === userState.token && userState.isLoggedIn)
      refreshOpenShopInspectActions(inspectModal.dataset.itemKey);
  }
}

// Keep unresolved inventory intents across modal closes/reopens, scoped to the login session.
const inventoryGiftIntents = new Map();
let inventoryGiftSession = null;
let goldenNameUseIntent = null;
async function handleInventoryPageClick(event) {
  const closeInspect = event.target.closest("[data-action='close-shop-inspect']");
  if (closeInspect) {
    closeShopInspectModal();
    return;
  }

  const button = event.target.closest('[data-action]');

  if (!button || button.disabled || !isInventoryPage()) {
    return;
  }

  const message = document.getElementById('inventory-message');

  if (button.dataset.action === 'inspect-inventory-item') {
    const assets = window.freeBbsInventoryAssets || [];
    openInventoryInspectModal(assets.find((asset) => asset.key === button.dataset.assetKey));
    if (message) {
      message.textContent = '';
    }
    return;
  }

  if (button.dataset.action === 'charge-laser') {
    await handleLaserCharge(button);
    return;
  }

  if (button.dataset.action === 'use-golden-name') {
    const sessionToken = userState.token;
    if (!userState.isLoggedIn) return;
    if (!goldenNameUseIntent || goldenNameUseIntent.sessionToken !== sessionToken) {
      goldenNameUseIntent = {
        requestKey: window.crypto.randomUUID(),
        sessionToken,
        pending: false,
      };
    }
    if (goldenNameUseIntent.pending) return;
    goldenNameUseIntent.pending = true;
    button.disabled = true;
    const modal = document.getElementById('shop-inspect-modal');
    const modalMessage = modal?.querySelector('#shop-inspect-message');
    if (message) message.textContent = '正在使用黄金名片…';
    if (modalMessage) modalMessage.textContent = '正在使用黄金名片…';
    try {
      const payload = await callApi('/electromagnetic/golden-name/use', {
        method: 'POST',
        body: JSON.stringify({ requestKey: goldenNameUseIntent.requestKey }),
      });
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (payload.user) saveSession(sessionToken, payload.user);
      if (Array.isArray(payload.shopItems)) {
        economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
      }
      goldenNameUseIntent = null;
      await loadInventoryPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const asset = (window.freeBbsInventoryAssets || []).find(
        (entry) => entry.key === 'golden_name_card',
      );
      if (asset && modal && !modal.classList.contains('hidden')) {
        openInventoryInspectModal(asset);
      } else if (modal && !asset) {
        modal.classList.add('hidden');
      }
      const success = payload.use?.replayed
        ? '已确认原操作，没有重复消耗名片。'
        : `黄金名片已生效，有效至 ${formatGoldenNameExpiry(payload.use?.expiresAtMs)}。`;
      if (message) message.textContent = success;
      const refreshedMessage = document.getElementById('shop-inspect-message');
      if (refreshedMessage) refreshedMessage.textContent = success;
    } catch (error) {
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (error.status === 409) {
        await loadInventoryPage();
        goldenNameUseIntent = null;
      }
      if (message) message.textContent = error.message;
      if (modalMessage) modalMessage.textContent = error.message;
    } finally {
      if (goldenNameUseIntent) goldenNameUseIntent.pending = false;
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action === 'gift-inventory-item') {
    const sessionToken = userState.token;
    if (!userState.isLoggedIn) return;
    if (inventoryGiftSession !== sessionToken) {
      inventoryGiftIntents.clear();
      inventoryGiftSession = sessionToken;
    }
    const modal = document.getElementById('shop-inspect-modal');
    const modalMessage = modal?.querySelector('#shop-inspect-message');
    const targetInput = modal?.querySelector('.inventory-gift-input');
    const target = targetInput?.value.trim() || '';

    if (!target) {
      if (modalMessage) {
        modalMessage.textContent = '请输入接收者 UID 或昵称';
      }
      return;
    }

    const assetKey = button.dataset.assetKey || '';
    const scope = JSON.stringify([assetKey, target]);
    let intent = inventoryGiftIntents.get(scope);
    if (!intent) {
      intent = { requestKey: window.crypto.randomUUID(), pending: false };
      inventoryGiftIntents.set(scope, intent);
    }
    if (intent.pending) return;
    intent.pending = true;
    button.disabled = true;
    if (message) {
      message.textContent = '正在赠与...';
    }
    if (modalMessage) {
      modalMessage.textContent = '正在赠与...';
    }

    try {
      const payload = await callApi(
        `/electromagnetic/assets/${encodeURIComponent(assetKey)}/gift`,
        {
          method: 'POST',
          body: JSON.stringify({ target, requestKey: intent.requestKey }),
        },
      );
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      await loadInventoryPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const assets = window.freeBbsInventoryAssets || [];
      const activeAsset = assets.find((asset) => asset.key === assetKey);
      if (activeAsset) {
        openInventoryInspectModal(activeAsset);
      } else {
        modal?.classList.add('hidden');
      }
      const recipient = payload.recipient?.username || payload.recipient?.uid || target;
      if (message) {
        message.textContent = `已赠与给 ${recipient}`;
      }
      const refreshedMessage = document.getElementById('shop-inspect-message');
      if (refreshedMessage) {
        refreshedMessage.textContent = `已赠与给 ${recipient}`;
      }
      // Only a confirmed, displayed success starts a new gift intent.
      inventoryGiftIntents.delete(scope);
    } catch (error) {
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (message) {
        message.textContent = error.message;
      }
      if (modalMessage) {
        modalMessage.textContent = error.message;
      }
    } finally {
      intent.pending = false;
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action !== 'convert') {
    return;
  }

  button.disabled = true;
  if (message) {
    message.textContent = '正在转换...';
  }

  try {
    await callApi('/electromagnetic/convert', {
      method: 'POST',
      body: JSON.stringify({
        direction: button.dataset.direction,
        requestKey: getEconomyIntent(`convert:${button.dataset.direction}`),
      }),
    });
    economyIntents.delete(`convert:${button.dataset.direction}`);
    await loadInventoryPage();
    const modal = document.getElementById('shop-inspect-modal');
    const activeAssetKey =
      modal && !modal.classList.contains('hidden') ? 'differential_converter' : '';
    if (activeAssetKey) {
      const assets = window.freeBbsInventoryAssets || [];
      const activeAsset = assets.find((asset) => asset.key === activeAssetKey);
      if (activeAsset) {
        openInventoryInspectModal(activeAsset);
      } else {
        modal.classList.add('hidden');
      }
    }
    if (message) {
      message.textContent = '已转换';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
}

function renderHeatLeaderboard(users) {
  if (!homeHeatList) {
    return;
  }

  if (!users.length) {
    window.freeBbsUiState.render(homeHeatList, {
      kind: 'empty',
      tag: 'li',
      message: '还没有用户进入热力榜。',
    });
    return;
  }

  window.freeBbsUiState.set(homeHeatList, 'ready');
  homeHeatList.innerHTML = users
    .map((user, index) => {
      const displayName = user.nickname || user.username || '匿名用户';
      return `
        <li class="home-heat-item">
          <a href="/profile?uid=${encodeURIComponent(user.uid || user.username)}">
            <span class="home-heat-rank">${index + 1}</span>
            <img src="${escapeHtml(getAvatarUrl(user.avatarPath))}" alt="" />
            <span class="home-heat-user-copy">
              <strong>${escapeHtml(displayName)}</strong>
              <small>${index === 0 ? '本期领跑' : '社区贡献'}</small>
            </span>
            <span class="home-heat-score">
              <strong>${Number(user.heat || 0)}</strong>
              <small>热力</small>
            </span>
          </a>
        </li>
      `;
    })
    .join('');
}

function renderHeatLeaderboardLoading() {
  if (!homeHeatList) {
    return;
  }

  window.freeBbsUiState.set(homeHeatList, 'loading');
  homeHeatList.innerHTML = Array.from(
    { length: 5 },
    () => `
      <li class="home-heat-loading-item" aria-hidden="true">
        <span class="home-loading-rank"></span>
        <span class="home-loading-avatar"></span>
        <span class="home-loading-meta"></span>
      </li>
    `,
  ).join('');
}

async function loadHeatLeaderboard() {
  if (!homeHeatList) {
    return;
  }

  homeHeatList.setAttribute('aria-busy', 'true');
  renderHeatLeaderboardLoading();
  if (homeHeatStatus) {
    homeHeatStatus.textContent = '正在加载热力榜…';
  }

  try {
    const payload = await callApi('/leaderboard/heat?limit=10', {
      method: 'GET',
    });
    const users = payload.users || [];
    renderHeatLeaderboard(users);
    if (homeHeatStatus) {
      homeHeatStatus.textContent = `已加载热力榜前 ${users.length} 名`;
    }
  } catch {
    window.freeBbsUiState.render(homeHeatList, {
      kind: 'error',
      tag: 'li',
      message: '热力榜暂时无法加载。',
      action: { label: '重新加载', key: 'retry-home-heat' },
    });
    if (homeHeatStatus) {
      homeHeatStatus.textContent = '热力榜加载失败';
    }
  } finally {
    homeHeatList.setAttribute('aria-busy', 'false');
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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

document.querySelector('.workbench-shell')?.addEventListener('click', handleWorkbenchRetry);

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
  syncModerationEntry();
  if (isAiChatPage()) {
    document.body.classList.add('is-ai-session-ready');
    document.body.classList.toggle('is-ai-authenticated', userState.isLoggedIn);
  }

  if (isEconomyPage()) {
    document.body.classList.toggle('is-economy-authenticated', userState.isLoggedIn);
  }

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
    document.querySelectorAll('.aichat-message-user .aichat-avatar-image').forEach((image) => {
      image.src = DEFAULT_AVATAR;
    });
    renderAiDialogList();
    renderDiscussionComposerState();
    renderWorkbenchDashboard();
    return;
  }

  userName.textContent = userState.username;
  userName.title = userState.username;
  userName.disabled = true;
  syncGoldenNameElement(userName, userState.goldenName);
  if (userRole) {
    userRole.textContent = userState.isAdmin
      ? '管理员'
      : getAccountRoleLabel(userState.role, userState.identityType);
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
  document.querySelectorAll('.aichat-message-user .aichat-avatar-image').forEach((image) => {
    image.src = getAvatarUrl(userState.avatarPath);
  });
  renderAiDialogList();

  if (settingsAvatarImage) {
    settingsAvatarImage.src = getAvatarUrl(userState.avatarPath);
  }

  renderDiscussionComposerState();
  renderWorkbenchDashboard();
}

function setAdminMessage(message, autoHideDelay = 0) {
  window.clearTimeout(adminMessageTimer);
  adminMessageTimer = 0;
  if (adminMessage) {
    adminMessage.textContent = message || '';
  }
  if (adminMessage && message && autoHideDelay > 0) {
    adminMessageTimer = window.setTimeout(() => {
      if (adminMessage.textContent === message) {
        adminMessage.textContent = '';
      }
      adminMessageTimer = 0;
    }, autoHideDelay);
  }
}

function setSettingsMessage(message) {
  if (settingsMessage) {
    settingsMessage.textContent = message || '';
  }
}

function setSettingsPasswordMessage(message) {
  if (settingsPasswordMessage) {
    settingsPasswordMessage.textContent = message || '';
  }
}

function setDiscussionMessage(message) {
  if (discussionComposeMessage) {
    discussionComposeMessage.textContent = message || '';
  }
}

function moderationSubmissionRequestId(kind, body) {
  const key = `${kind}:${body.postId || ''}:${body.parentCommentId || ''}`;
  const fingerprint = JSON.stringify([userState.token, body]);
  if (moderationSubmissionIntents.get(key)?.fingerprint !== fingerprint)
    moderationSubmissionIntents.set(key, { fingerprint, requestId: crypto.randomUUID() });
  return moderationSubmissionIntents.get(key).requestId;
}

function completeModerationSubmission(requestId) {
  for (const [key, intent] of moderationSubmissionIntents)
    if (intent.requestId === requestId) moderationSubmissionIntents.delete(key);
}

function showModerationSubmitted(payload, target = discussionComposeMessage) {
  const submission = payload.moderation;
  if (!submission) return false;
  if (!submission.id || !['pending', 'approved', 'rejected', 'expired'].includes(submission.status))
    throw new Error('内容处理结果暂时无法确认，请保留草稿后重试。');
  if (target) {
    target.dataset.moderationSubmissionId = submission.id;
    if (!showModerationSubmissionResult(submission, target, submission.id)) {
      target.textContent = '内容已提交，正在处理，请稍候。';
      const link = document.createElement('a');
      link.href = `/moderation?mine=1&id=${encodeURIComponent(submission.id)}`;
      link.textContent = '查看处理详情';
      target.append(document.createTextNode(' '), link);
      observeModerationSubmission(submission.id, target);
    }
  }
  return true;
}

function showModerationSubmissionResult(submission, target, id) {
  const detailUrl = `/moderation?mine=1&id=${encodeURIComponent(id)}`;
  let href = detailUrl;
  let caption = '查看处理详情';
  let text;
  if (submission?.status === 'approved') {
    const published = submission.publishedUrl;
    if (typeof published === 'string' && published.startsWith('/') && !published.startsWith('//')) {
      try {
        const parsed = new URL(published, window.location.origin);
        if (parsed.origin === window.location.origin && parsed.pathname === '/discussion') {
          href = `${parsed.pathname}${parsed.search}${parsed.hash}`;
          caption = '查看已发布内容';
        }
      } catch {
        // A malformed publication link must not hide the saved submission result.
      }
    }
    text = '发布成功。';
  } else if (submission?.status === 'rejected') {
    text = submission.publishedId
      ? '内容已撤回，请查看处理说明。'
      : '内容未予发布，请查看处理说明。';
  } else if (submission?.status === 'expired' || submission?.evidenceExpired) {
    text = '相关材料已到期，请查看处理详情。';
  } else {
    return false;
  }
  target.textContent = text;
  const link = document.createElement('a');
  link.href = href;
  link.textContent = caption;
  target.append(document.createTextNode(' '), link);
  return true;
}

async function observeModerationSubmission(id, target) {
  const token = userState.token;
  const current = () =>
    userState.isLoggedIn &&
    userState.token === token &&
    target.isConnected !== false &&
    target.dataset.moderationSubmissionId === id;
  const detailUrl = `/moderation?mine=1&id=${encodeURIComponent(id)}`;
  const display = (text, href = detailUrl, caption = '查看处理详情') => {
    target.textContent = text;
    const link = document.createElement('a');
    link.href = href;
    link.textContent = caption;
    target.append(document.createTextNode(' '), link);
  };
  // A short bounded refresh lets fast publication appear in the composer. Longer
  // running work continues on the server and reaches the author through notices.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => {
      window.setTimeout(resolve, 1000);
    });
    if (!current()) return;
    try {
      const result = await callApi(`/moderation/submissions/${encodeURIComponent(id)}`);
      if (!current()) return;
      if (showModerationSubmissionResult(result.submission, target, id)) return;
    } catch {
      // A status lookup failure never changes the outcome of the submission.
      break;
    }
  }
  if (current()) display('内容正在处理，如需进一步处理会通过站内通知告知。');
}

async function syncModerationEntry() {
  const host = document.getElementById('discussion-moderation-links');
  if (!host) return;
  const token = userState.isLoggedIn ? userState.token : '';
  if (moderationEntryToken === token) return;
  moderationEntryToken = token;
  host.hidden = true;
  host.replaceChildren();
  if (!token) return;
  try {
    const session = await callApi('/moderation/session');
    if (
      moderationEntryToken !== token ||
      userState.token !== token ||
      !userState.isLoggedIn ||
      !session.enabled ||
      session.reviewer !== true
    )
      return;
    for (const [href, label] of [['/moderation', '审核工作台']]) {
      const link = document.createElement('a');
      link.href = href;
      link.textContent = label;
      link.className = 'discussion-filter-chip';
      link.dataset.moderationEntry = '';
      host.append(link);
    }
    host.hidden = false;
  } catch {
    if (moderationEntryToken !== token || userState.token !== token) return;
    moderationEntryToken = null;
    host.hidden = true;
    host.replaceChildren();
    // An unavailable optional moderation endpoint must not block the existing page.
  }
}

function moderationAttachmentId(value) {
  try {
    const url = new URL(value, window.location.origin);
    const api = new URL(API_BASE_URL, window.location.origin);
    const prefix = `${api.pathname.replace(/\/$/, '')}/moderation/attachments/`;
    const id = url.pathname.slice(prefix.length);
    return url.origin === api.origin &&
      url.pathname.startsWith(prefix) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? id
      : '';
  } catch {
    return '';
  }
}

async function loadModerationImagePreview(image, id) {
  const token = userState.token;
  const generation = moderationPreviewGeneration;
  const cached = moderationImagePreviews.get(id);
  image.removeAttribute('src');
  image.dataset.moderationImage = id;
  try {
    let url = cached?.token === token ? cached.url : '';
    if (!url) {
      const key = JSON.stringify([generation, token, id]);
      if (!moderationImageRequests.has(key)) {
        const pending = (async () => {
          const response = await fetch(`${API_BASE_URL}/moderation/attachments/${id}`, {
            cache: 'no-store',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (!response.ok) throw new Error('图片暂不可用');
          const blob = await response.blob();
          if (generation !== moderationPreviewGeneration || token !== userState.token) return '';
          if (!/^image\/(?:webp|png|jpeg|gif)$/.test(blob.type) || blob.size > 5 * 1024 * 1024)
            throw new Error('图片格式无效');
          const objectUrl = URL.createObjectURL(blob);
          moderationImagePreviews.set(id, { token, url: objectUrl });
          return objectUrl;
        })().finally(() => moderationImageRequests.delete(key));
        moderationImageRequests.set(key, pending);
      }
      url = await moderationImageRequests.get(key);
    }
    if (
      url &&
      generation === moderationPreviewGeneration &&
      token === userState.token &&
      image.isConnected
    )
      image.src = url;
  } catch {
    if (token === userState.token && image.isConnected) image.alt = '图片暂不可用，请刷新后重试';
  }
}

function clearModerationImagePreviews() {
  moderationPreviewGeneration += 1;
  moderationImageRequests.clear();
  for (const { url } of moderationImagePreviews.values())
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  moderationImagePreviews.clear();
  document
    .querySelectorAll('[data-moderation-image]')
    .forEach((image) => image.removeAttribute('src'));
  document.getElementById('discussion-upload-previews')?.replaceChildren();
}

function hydrateModerationImages(root) {
  const images = [...(root.querySelectorAll?.('img[src]') || [])];
  if (root.matches?.('img[src]')) images.push(root);
  for (const image of images) {
    const id = moderationAttachmentId(image.getAttribute('src'));
    if (id) loadModerationImagePreview(image, id);
  }
}

function renderDiscussionUploadPreviews() {
  if (!discussionComposeContent) return;
  let tray = document.getElementById('discussion-upload-previews');
  if (!tray) {
    tray = document.createElement('div');
    tray.id = 'discussion-upload-previews';
    tray.setAttribute('aria-label', '已上传的待审图片预览');
    discussionComposeContent.insertAdjacentElement('afterend', tray);
  }
  tray.replaceChildren();
  const paths =
    discussionComposeContent.value.match(
      /(?:https?:\/\/[^\s)]+)?\/api\/moderation\/attachments\/[0-9a-f-]{36}/gi,
    ) || [];
  const ids = new Set(paths.map(moderationAttachmentId).filter(Boolean));
  for (const id of ids) {
    const image = document.createElement('img');
    image.alt = '已上传图片（待审核）';
    image.style.maxWidth = '180px';
    image.style.maxHeight = '140px';
    image.style.objectFit = 'contain';
    image.style.margin = '8px';
    tray.append(image);
    loadModerationImagePreview(image, id);
  }
}

function openModal(mode = 'login') {
  window.location.href = mode === 'register' ? '/register' : '/login';
}

function saveSession(token, user) {
  Object.assign(userState, sessionFields(userState, token, user));
  if (localStorage.getItem(STORAGE_KEY) !== token) {
    try {
      sessionStorage.removeItem('freebbs_activity_receipts_v2');
    } catch {
      /* Storage may be blocked. */
    }
  }
  localStorage.setItem(STORAGE_KEY, token);
  aiChatState.dialogSessionStale = false;
  syncAiDialogSession();
  renderUser();
  window.dispatchEvent(new CustomEvent('freebbs:session-change', { detail: { user } }));
  if (user.requiresUsernameChange) {
    window.freeBbsAccount?.requireValidUsername(user);
    return;
  }
  loadAiDialogs();
  renderSettingsForm();
  renderAdminSection();
}

function sessionFields(previous, token, user) {
  const current = user || {};
  const uid = current.uid || '';
  const sameAccount = uid && uid === previous.uid;
  return {
    isLoggedIn: Boolean(user),
    token,
    uid,
    username: current.username || '',
    fullName: current.fullName || '',
    studentId: current.studentId || '',
    identityType: current.identityType || (sameAccount && previous.identityType) || '',
    role: user ? current.role || 'student' : '',
    isAdmin: Boolean(current.isAdmin || current.role === 'admin'),
    avatarPath: current.avatarPath || '',
    cosmetics: current.cosmetics || (sameAccount && previous.cosmetics) || {},
    bio: current.bio || '',
    websiteUrl: current.websiteUrl || '',
    goldenName: current.goldenName || null,
    electrons: current.electrons ?? 0,
    manetrons: current.manetrons ?? 0,
    heat: current.heat ?? 0,
  };
}

function clearSession() {
  Object.assign(userState, sessionFields(userState, '', null));
  try {
    sessionStorage.removeItem('freebbs_activity_receipts_v2');
  } catch {
    /* Storage may be blocked. */
  }
  localStorage.removeItem(STORAGE_KEY);
  resetAiDialogSession('');
  window.dispatchEvent(new CustomEvent('freebbs:session-change', { detail: { user: null } }));
  setCheckinShortcutState(false);
  aiChatState.currentDid = '';
  aiChatState.dialogs = [];
  aiChatState.messages = [];
  aiChatState.pendingSend = null;
  renderUser();
  renderAiChatThread();
  renderSettingsForm();
  renderAdminSection();
}

async function callApi(path, options = {}) {
  const isCampusConnectorRequest =
    path === '/workbench/connectors/tsinghua' || path.startsWith('/workbench/connectors/tsinghua/');
  const { response, payload } = await window.freeBbsRequests.request(
    `${API_BASE_URL}${path}`,
    {
      ...(isCampusConnectorRequest ? { credentials: 'include' } : {}),
      headers: {
        'Content-Type': 'application/json',
        ...(userState.token ? { Authorization: `Bearer ${userState.token}` } : {}),
        ...(options.headers || {}),
      },
      ...options,
    },
    async (result) => ({ response: result, payload: await result.json().catch(() => ({})) }),
  );

  if (typeof window !== 'undefined') window.FreeBbsPostLaser?.sync(payload);

  const circuitFailure =
    ['/ai/circuit/chat', '/ai/circuit/recognize'].includes(path) && payload.ok === false;
  if (!response.ok || circuitFailure) {
    const status =
      circuitFailure &&
      Number.isInteger(payload.status) &&
      payload.status >= 400 &&
      payload.status <= 599
        ? payload.status
        : response.status;
    const fallback =
      {
        401: '登录已失效，请重新登录。',
        403: '请求被拒绝，请检查当前账号权限。',
        413: '请求内容过大，请缩小电路或问题范围后重试。',
        429: '请求过于频繁，请稍后重试。',
        502: '服务连接失败，请稍后重试。',
        503: '服务暂时不可用，请稍后重试。',
        504: '服务器等待回答超时，请重试。',
      }[status] || `请求失败（HTTP ${status}）。`;
    const message =
      typeof payload.message === 'string' && payload.message.trim() ? payload.message : fallback;
    const detail = typeof payload.detail === 'string' ? payload.detail : '';
    const error = new Error(detail ? `${message}：${detail}` : message);
    error.status = status;
    error.code =
      typeof payload.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(payload.code)
        ? payload.code
        : 'request_failed';
    if (
      path === '/workbench/connectors/tsinghua/direct-login' &&
      error.code === 'cas_interactive_verification_required'
    ) {
      error.challenge = payload.challenge;
    }
    error.stage =
      typeof payload.stage === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(payload.stage)
        ? payload.stage
        : '';
    throw error;
  }

  return payload;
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

  if (fortuneBonusToggle) {
    fortuneBonusToggle.checked = userState.fortuneBonusEnabled;
  }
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

function isDiscussionPage() {
  return isCurrentPath('/discussion');
}

function isAiChatPage() {
  return isCurrentPath('/aichat');
}

function isElectromagneticPage() {
  return isCurrentPath('/electromagnetic');
}

function isInventoryPage() {
  return isCurrentPath('/inventory');
}

function isEconomyPage() {
  return isElectromagneticPage() || isInventoryPage();
}

function isPublicProfilePage() {
  return isCurrentPath('/profile') || isCurrentPath('/ranch');
}

function isCurrentPath(pagePath) {
  const pathname = window.location.pathname.replace(/\/$/, '') || '/';
  return pathname === pagePath || pathname === `${pagePath}.html`;
}

function getProfileUidFromQuery() {
  const params = new URLSearchParams(window.location.search);
  return String(params.get('uid') || params.get('studentId') || '').trim();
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

function setPublicProfileMessage(message) {
  if (publicProfileMessage) {
    publicProfileMessage.textContent = message || '';
  }
}

function getDiscussionQueryState() {
  const params = new URLSearchParams(window.location.search);
  return {
    scope: params.get('scope') === 'mine' ? 'mine' : 'public',
    board:
      String(params.get('board') || 'all')
        .trim()
        .toLowerCase() || 'all',
    postId: String(params.get('post') || '').trim(),
  };
}

function updateDiscussionQuery({ board, postId } = {}) {
  if (!isDiscussionPage()) {
    return;
  }

  const url = new URL(window.location.href);
  if (discussionState.scope === 'mine') url.searchParams.set('scope', 'mine');
  else url.searchParams.delete('scope');

  if (board && board !== 'all') {
    url.searchParams.set('board', board);
  } else {
    url.searchParams.delete('board');
  }

  if (postId) {
    url.searchParams.set('post', String(postId));
  } else {
    url.searchParams.delete('post');
  }

  window.history.replaceState({}, '', url);
}

function setHomeFeedStatus(message) {
  if (homeFeedStatus) {
    homeFeedStatus.textContent = message || '';
  }
}

function updateHomeFeedToggle() {
  if (!homeFeedToggle || !homeFeedModeLabel) {
    return;
  }

  const labels = { balanced: '综合', latest: '最新', hot: '热帖' };
  homeFeedModeLabel.textContent = '排序';
  homeFeedToggle.value = homeDashboardState.feedMode;
  homeFeedToggle.setAttribute(
    'aria-label',
    `讨论区动态排序：${labels[homeDashboardState.feedMode]}`,
  );
}

function renderHomeFeedLoading() {
  if (!homeDiscussionList) {
    return;
  }

  window.freeBbsUiState.set(homeDiscussionList, 'loading');
  homeDiscussionList.innerHTML = Array.from(
    { length: 5 },
    () => `
      <article class="home-feed-loading-item" aria-hidden="true">
        <span class="home-loading-kicker"></span>
        <span class="home-loading-title"></span>
        <span class="home-loading-meta"></span>
      </article>
    `,
  ).join('');
}

function getHomePostReactionCount(post) {
  return (
    Number(post.likeCount || 0) + Number(post.lightCount || 0) + Number(post.fireworksCount || 0)
  );
}

function renderHomeDiscussionPosts(posts, mode = homeDashboardState.feedMode) {
  if (!homeDiscussionList) {
    return;
  }
  homeDiscussionList.dataset.sort = mode;

  if (!posts.length) {
    window.freeBbsUiState.render(homeDiscussionList, {
      kind: 'empty',
      message: '暂时没有可显示的帖子',
      action: { label: '进入讨论区发帖', href: '/discussion' },
    });
    return;
  }

  window.freeBbsUiState.set(homeDiscussionList, 'ready');
  homeDiscussionList.innerHTML = posts
    .map((post) => {
      const reactionCount = getHomePostReactionCount(post);
      const commentCount = Number(post.commentCount || 0);
      const authorName =
        post.author?.displayName || post.author?.fullName || post.author?.username || '匿名用户';
      const goldenNameExpiry = getActiveGoldenNameExpiry(post.author?.goldenName);
      const boardSlug = post.board?.slug || 'all';
      const boardName = post.board?.name || '全部';

      return `
        <a
          class="home-feed-item"
          role="listitem"
          href="/discussion?board=${encodeURIComponent(boardSlug)}&post=${encodeURIComponent(post.id)}"
        >
          <span class="home-feed-item-top">
            <span class="home-feed-board">r/${escapeHtml(boardName)}</span>
            ${post.isPinned ? '<span class="home-feed-badge">置顶</span>' : ''}
            ${post.isFeatured ? '<span class="home-feed-badge">精华</span>' : ''}
            <time datetime="${escapeHtml(post.createdAt)}">${escapeHtml(formatDateOnly(post.createdAt))}</time>
          </span>
          <h3 class="home-feed-title">${escapeHtml(post.title)}</h3>
          <span class="home-feed-meta">
            <span class="home-feed-author ${goldenNameExpiry ? 'has-golden-name' : ''}"${goldenNameExpiry ? ` data-golden-name-expires="${goldenNameExpiry}"` : ''}>${escapeHtml(authorName)}</span>
            ${window.FreeBbsIdentityBadges?.markup(post.author) || ''}
            <span
              class="home-feed-signals"
              aria-label="${commentCount} 条评论，${reactionCount} 个反应"
            >
              <span class="home-feed-signal">评论 ${commentCount}</span>
              <span class="home-feed-signal">反应 ${reactionCount}</span>
            </span>
          </span>
        </a>
      `;
    })
    .join('');
}

function renderHomeDiscussionError() {
  if (!homeDiscussionList) {
    return;
  }

  window.freeBbsUiState.render(homeDiscussionList, {
    kind: 'error',
    message: '帖子暂时无法加载。',
    action: { label: '重新加载', key: 'retry-home-feed' },
  });
}

function renderHomeBoardActivity(boards) {
  if (!homeBoardActivity) {
    return;
  }

  if (!boards.length) {
    window.freeBbsUiState.render(homeBoardActivity, {
      kind: 'empty',
      message: '还没有分区互动记录。',
    });
    return;
  }

  window.freeBbsUiState.set(homeBoardActivity, 'ready');
  const maxInteractions = Math.max(
    1,
    ...boards.map((board) => Number(board.interactionCount || 0)),
  );

  homeBoardActivity.innerHTML = boards
    .map((board) => {
      const postCount = Number(board.postCount || 0);
      const commentCount = Number(board.commentCount || 0);
      const reactionCount = Number(board.reactionCount || 0);
      const interactionCount = Number(board.interactionCount ?? commentCount + reactionCount);

      return `
        <a
          class="home-board-item"
          role="listitem"
          href="/discussion?board=${encodeURIComponent(board.slug || 'all')}"
        >
          <span class="home-board-item-head">
            <strong class="home-board-name"># ${escapeHtml(board.name || board.slug)}</strong>
            <span class="home-board-interactions">${interactionCount} 次互动</span>
          </span>
          <progress
            class="home-board-progress"
            max="${maxInteractions}"
            value="${interactionCount}"
            aria-hidden="true"
          >${interactionCount}</progress>
          <span class="home-board-meta">
            ${postCount} 帖 · ${commentCount} 评论 · ${reactionCount} 反应
          </span>
        </a>
      `;
    })
    .join('');
}

function useFallbackDiscussionData() {
  discussionState.boards = FALLBACK_DISCUSSION_BOARDS;
  discussionState.posts = [];
  discussionState.activeBoard = 'daily';
  discussionState.isFallback = true;
}

function renderDiscussionBoards() {
  if (!discussionBoardList) {
    return;
  }

  const boards = [
    {
      slug: 'all',
      name: '全部',
      description: '所有版块的最新帖子',
    },
    ...discussionState.boards,
  ];

  discussionBoardList.innerHTML = boards
    .map(
      (board) => `
    <button
      class="discussion-board-chip ${discussionState.activeBoard === board.slug ? 'is-active' : ''}"
      type="button"
      data-board-slug="${board.slug}"
      title="${escapeHtml(board.description || board.name)}"
      aria-pressed="${discussionState.activeBoard === board.slug ? 'true' : 'false'}"
    >
      <span class="discussion-board-name">${escapeHtml(board.name)}</span>
    </button>
  `,
    )
    .join('');
  if (discussionState.isFallback)
    discussionBoardList.innerHTML +=
      '<button class="bbs-action" type="button" data-action="retry-discussion-boards" data-action-tone="secondary">重试加载版块</button>';

  renderDiscussionBoardAbout();
}

function getActiveDiscussionBoard() {
  if (discussionState.activeBoard === 'all') {
    return {
      slug: 'all',
      name: '全部',
      descriptionMarkdown: '所有版块的最新帖子。',
      canModerate: false,
    };
  }

  return discussionState.boards.find((board) => board.slug === discussionState.activeBoard) || null;
}

function renderDiscussionBoardAbout() {
  if (!discussionBoardAboutTitle || !discussionBoardAboutBody) {
    return;
  }

  const board = getActiveDiscussionBoard();
  const aboutBox = document.getElementById('discussion-board-about');

  if (!board || board.slug === 'all') {
    aboutBox?.classList.add('hidden');
    return;
  }

  aboutBox?.classList.remove('hidden');
  aboutBox?.classList.remove('is-editing', 'is-managing-moderators');
  discussionBoardAboutTitle.textContent = `${board.name}版块`;
  discussionBoardAboutBody.innerHTML = renderMarkdownContent(
    board.descriptionMarkdown || board.description || '暂无说明。',
  );
  enhanceMarkdownContent(discussionBoardAboutBody);

  if (discussionBoardEdit) {
    discussionBoardEdit.classList.toggle('hidden', !board.canModerate);
    discussionBoardEdit.textContent = '编辑';
  }

  if (discussionBoardModerators) {
    discussionBoardModerators.classList.toggle('hidden', !board.canManageModerators);
    discussionBoardModerators.textContent = '管理版主';
  }
}

function syncDiscussionAnonymousOption() {
  const input = document.getElementById('discussion-anonymous');
  const option = document.getElementById('discussion-anonymous-option');
  const allowed = discussionComposeBoard?.value === 'daily';
  option?.classList.toggle('hidden', !allowed);
  if (input) {
    input.disabled = !allowed;
    if (!allowed) input.checked = false;
  }
}

function renderDiscussionComposeBoards() {
  if (!discussionComposeBoard) {
    return;
  }

  const previousBoard = discussionComposeBoard.value;
  const availableBoards = discussionState.boards.filter(
    (board) => board.slug !== 'changelog' || userState.isAdmin,
  );

  discussionComposeBoard.innerHTML = availableBoards
    .map(
      (board) => `
    <option value="${board.slug}">${escapeHtml(board.name)}</option>
  `,
    )
    .join('');

  const preferredBoard =
    discussionState.activeBoard !== 'all' &&
    availableBoards.some((board) => board.slug === discussionState.activeBoard)
      ? discussionState.activeBoard
      : availableBoards[0]?.slug;

  if (preferredBoard) {
    discussionComposeBoard.value = preferredBoard;
  }
  if (
    discussionComposeForm?.dataset.circuitHandoff &&
    availableBoards.some((board) => board.slug === previousBoard)
  ) {
    discussionComposeBoard.value = previousBoard;
  }
  syncDiscussionAnonymousOption();
}

function getDiscussionPostEngagement(post) {
  return (
    Number(post.commentCount || 0) * 2 +
    Number(post.likeCount || 0) +
    Number(post.lightCount || 0) +
    Number(post.fireworksCount || 0)
  );
}

function applyDiscussionPostsPayload(boardSlug, payload) {
  if (payload.notModified) {
    discussionState.posts = discussionState.postsByBoard.get(boardSlug) || [];
    return;
  }

  const posts = (payload.posts || []).filter(
    (post) =>
      !post.isDeleted ||
      (userState.isAdmin && discussionState.showDeleted && discussionState.scope === 'public'),
  );
  discussionState.posts = posts;
  discussionState.postsByBoard.set(boardSlug, posts);
  discussionState.postsHashByBoard[boardSlug] = payload.hash || '';

  posts.forEach((post) => {
    const cachedPost = discussionState.postCache.get(post.id);
    discussionState.postCache.set(post.id, {
      ...(cachedPost || {}),
      ...post,
    });
  });
}

function restoreDiscussionBoardPosts(boardSlug) {
  const cachedPosts = discussionState.postsByBoard.get(boardSlug);
  discussionState.posts = cachedPosts || [];
  discussionState.postsStatus = cachedPosts ? 'ready' : 'loading';
  discussionState.postsErrorMessage = '';

  if (cachedPosts) {
    renderDiscussionPosts();
    return;
  }

  if (discussionPostList) {
    discussionPostList.innerHTML = `
      <article class="discussion-empty" role="status">
        <p>正在加载帖子...</p>
      </article>
    `;
    const content = discussionPostList.firstElementChild;
    if (content) window.freeBbsUiState?.render(discussionPostList, { kind: 'loading', content });
  }
}

function updateCachedDiscussionPost(postId, updates) {
  delete discussionState.postsHashByBoard[discussionState.activeBoard || 'all'];

  for (const [boardSlug, posts] of discussionState.postsByBoard) {
    if (!posts.some((post) => post.id === postId)) {
      continue;
    }

    discussionState.postsByBoard.set(
      boardSlug,
      posts.map((post) => (post.id === postId ? { ...post, ...updates } : post)),
    );
    delete discussionState.postsHashByBoard[boardSlug];
  }

  const cachedPost = discussionState.postCache.get(postId);
  if (cachedPost) {
    discussionState.postCache.set(postId, { ...cachedPost, ...updates });
  }
}

function getDiscussionVisiblePosts() {
  const mode = discussionState.viewMode;
  let posts = discussionState.posts.filter(
    (post) =>
      (!post.isDeleted ||
        (userState.isAdmin && discussionState.showDeleted && discussionState.scope === 'public')) &&
      (discussionState.scope === 'mine' || !post.isHidden),
  );

  if (mode === 'unanswered') {
    posts = posts.filter((post) => Number(post.commentCount || 0) === 0);
  } else if (mode === 'answered') {
    posts = posts.filter((post) => Number(post.commentCount || 0) > 0);
  }

  return posts.sort((left, right) => {
    const pinnedOrder = Number(Boolean(right.isPinned)) - Number(Boolean(left.isPinned));
    if (pinnedOrder) {
      return pinnedOrder;
    }

    if (mode === 'hot') {
      const engagementOrder =
        getDiscussionPostEngagement(right) - getDiscussionPostEngagement(left);
      if (engagementOrder) {
        return engagementOrder;
      }
    }

    return new Date(right.createdAt || 0).getTime() - new Date(left.createdAt || 0).getTime();
  });
}

function getDiscussionViewLabel(mode) {
  return (
    {
      latest: '最新',
      hot: '热门',
      unanswered: '待回复',
      answered: '有回复',
    }[mode] || '最新'
  );
}

function updateDiscussionFilterControls(visibleCount) {
  const moreButton = document.getElementById('discussion-my-more');
  if (moreButton)
    moreButton.hidden = discussionState.scope !== 'mine' || !discussionState.nextMyCursor;
  document.querySelectorAll('[data-discussion-scope]').forEach((control) => {
    const active = control.dataset.discussionScope === discussionState.scope;
    control.classList.toggle('is-active', active);
    control.setAttribute('aria-pressed', String(active));
  });
  const scopeHint = document.getElementById('discussion-scope-hint');
  if (scopeHint)
    scopeHint.textContent =
      discussionState.scope === 'mine'
        ? '自己的公开与隐藏帖子；隐藏帖子仅自己可见。可按版块筛选。'
        : '查看公开讨论。';
  const deletedFilter = document.getElementById('discussion-deleted-filter');
  deletedFilter?.classList.toggle('hidden', !userState.isAdmin || discussionState.scope === 'mine');
  if (!userState.isAdmin) discussionState.showDeleted = false;
  discussionFilterControls.forEach((control) => {
    const isActive = control.dataset.discussionSort === discussionState.viewMode;
    control.classList.toggle('is-active', isActive);
    control.setAttribute('aria-pressed', String(isActive));
  });

  if (discussionFilterStatus) {
    // Fallback only describes board navigation, never API-loaded post data.
    discussionFilterStatus.textContent = `讨论区 · 当前列表 ${getDiscussionViewLabel(
      discussionState.viewMode,
    )} · ${visibleCount} 帖`;
    if (discussionState.postsErrorMessage)
      discussionFilterStatus.textContent = discussionState.postsErrorMessage;
  }
}

function createDiscussionPostExcerpt(post) {
  const source = String(post.excerpt || post.contentPreview || post.contentMarkdown || '');
  const plainText = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~$\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!plainText) {
    return '';
  }

  return plainText.length > 96 ? `${plainText.slice(0, 96)}…` : plainText;
}

function renderDiscussionPosts() {
  if (!discussionPostList) {
    return;
  }

  const visiblePosts = getDiscussionVisiblePosts();
  updateDiscussionFilterControls(visiblePosts.length);

  if (!discussionState.posts.length) {
    renderDiscussionPostsState(
      ['loading', 'error'].includes(discussionState.postsStatus)
        ? discussionState.postsStatus
        : discussionState.postsStatus === 'idle'
          ? 'loading'
          : 'empty',
    );
    return;
  }

  if (!visiblePosts.length) {
    renderDiscussionPostsState('empty', { filtered: true });
    return;
  }

  window.freeBbsUiState?.set(
    discussionPostList,
    ['loading', 'error'].includes(discussionState.postsStatus)
      ? discussionState.postsStatus
      : 'ready',
  );

  discussionPostList.innerHTML = visiblePosts
    .map((post) => {
      const excerpt = createDiscussionPostExcerpt(post);
      const preview =
        window.FreeBbsDiscussionPreviews?.markup(post.preview, post.id, {
          resolveAssetUrl,
        }) || '';
      const replyCount = Number(post.commentCount || 0);
      const replyLabel = replyCount > 0 ? `${replyCount} 条回复` : '待回复';

      return `
    <article
      class="discussion-post-card ${post.isDeleted ? 'is-deleted' : ''} ${discussionState.activePostId === post.id ? 'is-active' : ''} ${replyCount > 0 ? 'is-answered' : 'is-unanswered'}"
      data-post-id="${escapeHtml(post.id)}"
      ${window.FreeBbsPostLaser?.attributes(post.laser, post.author?.id) || ''}
      role="listitem"
    >
      <div class="discussion-post-author">
        ${renderAuthorProfileLink(post.author, 'discussion-author-link discussion-author-link-avatar', true)}
      </div>
      <div class="discussion-post-card-main ${preview ? 'has-preview' : ''}">
        <div class="discussion-post-source">
          <span class="discussion-post-board">r/${escapeHtml(post.board.name)}</span>
          ${post.isDeleted ? '<span class="discussion-deleted-badge">已删除</span>' : ''}
          ${post.isPinned ? `<span class="discussion-pin-badge">置顶</span>` : ''}
          ${post.isFeatured ? `<span class="discussion-feature-badge">精华</span>` : ''}
          <span class="discussion-feed-avatar">${renderAuthorProfileLink(post.author, 'discussion-author-link discussion-author-link-avatar', true)}</span>
          ${renderAuthorProfileLink(post.author, 'discussion-author-link')}
          <span>${escapeHtml(formatDateOnly(post.createdAt))}</span>
          <span class="discussion-post-reply-state">${escapeHtml(replyLabel)}</span>
          ${post.isHidden ? '<span class="discussion-hidden-badge">已隐藏 · 仅自己可见</span>' : ''}
        </div>
        <h3>
          <button
            class="discussion-post-title"
            type="button"
            data-action="open-post"
            data-post-id="${escapeHtml(post.id)}"
          >
            ${escapeHtml(post.title)}
          </button>
        </h3>
        ${excerpt ? `<p class="discussion-post-excerpt">${escapeHtml(excerpt)}</p>` : ''}
        ${preview}
        <div class="discussion-post-actions">
          <span class="discussion-comment-count" title="评论">
            <img src="/assets/icons/chats.svg" alt="" aria-hidden="true" />
            <strong>${replyCount}</strong>
          </span>
          <div class="discussion-inline-reactions" aria-label="帖子反应">
            ${renderDiscussionReactionButton(post, 'smile')}
            ${renderDiscussionReactionButton(post, 'light')}
            ${renderDiscussionReactionButton(post, 'fireworks')}
          </div>
          ${post.canDelete ? `<button class="discussion-delete-action" type="button" data-action="delete-post" data-post-id="${escapeHtml(post.id)}"><img class="discussion-action-icon" src="/assets/icons/trash.svg" alt="" aria-hidden="true" /><span>删除</span></button>` : ''}
        </div>
      </div>
      <span class="discussion-post-open" aria-hidden="true"><img class="ui-icon" src="/assets/icons/arrow-up-right.svg" alt="" aria-hidden="true" /></span>
    </article>
  `;
    })
    .join('');
  window.FreeBbsDiscussionPreviews?.enhance(discussionPostList, { apiBase: API_BASE_URL });
  window.FreeBbsMotion?.feed(
    discussionPostList,
    `${discussionState.scope}:${discussionState.activeBoard}:${discussionState.viewMode}`,
  );
}

function handleDiscussionFilterClick(event) {
  const control = event.currentTarget;
  const nextMode = String(control.dataset.discussionSort || 'latest');

  if (!['latest', 'hot', 'unanswered', 'answered'].includes(nextMode)) {
    return;
  }

  discussionState.viewMode = nextMode;

  if (
    discussionState.activePostId &&
    !getDiscussionVisiblePosts().some((post) => post.id === discussionState.activePostId)
  ) {
    discussionState.activePostId = '';
    renderDiscussionDetail(null);
    updateDiscussionQuery({
      board: discussionState.activeBoard,
      postId: '',
    });
  }

  renderDiscussionPosts();
}

function renderDiscussionReactionButton(post, reactionType) {
  const reaction = DISCUSSION_REACTIONS[reactionType];

  if (!reaction) {
    return '';
  }

  const active = Boolean(post[reaction.activeKey]);
  const icon = active ? reaction.activeIcon : reaction.inactiveIcon;

  return `
    <button
      class="discussion-reaction-button ${active ? 'is-reacted' : ''}"
      type="button"
      data-action="toggle-reaction"
      data-reaction-type="${reactionType}"
      data-post-id="${escapeHtml(post.id)}"
      aria-label="${escapeHtml(reaction.label)}"
      aria-pressed="${active ? 'true' : 'false'}"
      title="${escapeHtml(reaction.label)}"
      ${post.isDeleted || post.isHidden ? 'disabled' : ''}
    >
      <img src="${escapeHtml(icon)}" alt="" aria-hidden="true" />
      <strong>${post[reaction.countKey] || 0}</strong>
    </button>
  `;
}

function protectMarkdownMath(markdown, placeholderPrefix) {
  const mathBlocks = [];
  const reserveMath = (expression, displayMode) => {
    const token = `${placeholderPrefix}${mathBlocks.length}`;
    mathBlocks.push({
      displayMode,
      expression: String(expression || '').trim(),
    });
    return token;
  };
  const protectedMarkdown = String(markdown || '')
    .replace(
      /\$\$([\s\S]+?)\$\$/g,
      (_match, expression) => `\n\n${reserveMath(expression, true)}\n\n`,
    )
    .replace(
      /\\\[([\s\S]+?)\\\]/g,
      (_match, expression) => `\n\n${reserveMath(expression, true)}\n\n`,
    )
    .replace(
      /(^|[^\\$])\$([^\n$]+?)\$/g,
      (_match, prefix, expression) => `${prefix}${reserveMath(expression, false)}`,
    )
    .replace(/\\\(([^\n]+?)\\\)/g, (_match, expression) => reserveMath(expression, false));

  return { mathBlocks, protectedMarkdown };
}

function renderMarkdownContent(markdown) {
  const placeholderNonce =
    window.crypto?.randomUUID?.().replace(/-/g, '') ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const placeholderPrefix = `FREE_BBS_MATH_TOKEN_${placeholderNonce}_`;
  const { mathBlocks, protectedMarkdown } = protectMarkdownMath(markdown, placeholderPrefix);

  const renderedMarkdown = window.marked?.parse
    ? window.marked.parse(protectedMarkdown, {
        gfm: true,
        breaks: true,
      })
    : escapeHtml(protectedMarkdown).replace(/\n/g, '<br />');

  const safeRenderedMarkdown = sanitizeRenderedMarkdown(renderedMarkdown);

  const renderMathBlock = (index) => {
    const mathBlock = mathBlocks[Number(index)];

    if (!mathBlock) {
      return null;
    }

    if (window.katex?.renderToString) {
      return window.katex.renderToString(mathBlock.expression, {
        displayMode: mathBlock.displayMode,
        throwOnError: false,
        trust: false,
      });
    }

    const delimiter = mathBlock.displayMode ? '$$' : '$';
    return `${delimiter}${escapeHtml(mathBlock.expression)}${delimiter}`;
  };

  if (typeof document === 'undefined') {
    return safeRenderedMarkdown;
  }

  const resultTemplate = document.createElement('template');
  resultTemplate.innerHTML = safeRenderedMarkdown;
  const mathTokenPattern = new RegExp(`${placeholderPrefix}(\\d+)`, 'g');
  const standaloneMathTokenPattern = new RegExp(`^\\s*${placeholderPrefix}(\\d+)\\s*$`);
  const textNodes = [];
  const walker = document.createTreeWalker(resultTemplate.content, window.NodeFilter.SHOW_TEXT);

  while (walker.nextNode()) {
    textNodes.push(walker.currentNode);
  }

  const createMathFragment = (index) => {
    const renderedMath = renderMathBlock(index);

    if (renderedMath === null) {
      return null;
    }

    const mathTemplate = document.createElement('template');
    mathTemplate.innerHTML = renderedMath;
    return mathTemplate.content;
  };

  textNodes.forEach((textNode) => {
    const text = textNode.nodeValue || '';
    mathTokenPattern.lastIndex = 0;

    if (!mathTokenPattern.test(text)) {
      return;
    }

    const standaloneMatch = text.match(standaloneMathTokenPattern);
    const parent = textNode.parentElement;

    if (standaloneMatch && parent?.tagName === 'P' && parent.childNodes.length === 1) {
      const mathFragment = createMathFragment(standaloneMatch[1]);

      if (mathFragment) {
        parent.replaceWith(mathFragment);
      }
      return;
    }

    const replacement = document.createDocumentFragment();
    let previousIndex = 0;
    mathTokenPattern.lastIndex = 0;

    text.replace(mathTokenPattern, (match, index, offset) => {
      replacement.append(document.createTextNode(text.slice(previousIndex, offset)));
      const mathFragment = createMathFragment(index);

      if (mathFragment) {
        replacement.append(mathFragment);
      } else {
        replacement.append(document.createTextNode(match));
      }

      previousIndex = offset + match.length;
      return match;
    });

    replacement.append(document.createTextNode(text.slice(previousIndex)));
    textNode.replaceWith(replacement);
  });

  resultTemplate.content.querySelectorAll('table').forEach((table) => {
    const scroller = document.createElement('div');
    const headings = Array.from(table.querySelectorAll('thead th'))
      .map((cell) => String(cell.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join('、');

    scroller.className = 'discussion-table-scroll';
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', headings ? `表格：${headings}` : '表格，可横向滚动');
    table.replaceWith(scroller);
    scroller.append(table);
  });

  return resultTemplate.innerHTML;
}

const SAFE_MARKDOWN_TAGS = new Set([
  'a',
  'blockquote',
  'br',
  'code',
  'del',
  'details',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'input',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'strong',
  'summary',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);
const DROP_MARKDOWN_TAGS = new Set([
  'base',
  'button',
  'embed',
  'form',
  'iframe',
  'link',
  'meta',
  'noscript',
  'object',
  'script',
  'select',
  'style',
  'template',
  'textarea',
]);
const SAFE_MARKDOWN_ATTRIBUTES_BY_TAG = {
  a: new Set(['href', 'title']),
  code: new Set(['class']),
  img: new Set(['alt', 'src', 'title']),
  input: new Set(['checked', 'disabled', 'type']),
  li: new Set(['class', 'value']),
  ol: new Set(['class', 'reversed', 'start', 'type']),
  p: new Set(['class']),
  pre: new Set(['class']),
  table: new Set(['class']),
  td: new Set(['align', 'colspan', 'rowspan']),
  th: new Set(['align', 'colspan', 'rowspan']),
  ul: new Set(['class']),
};

function isSafeRenderedMarkdownUrl(value, attributeName) {
  const rawValue = String(value || '').trim();
  const hasUnsafeControlCharacter = Array.from(rawValue).some((character) => {
    const codePoint = character.codePointAt(0);
    return (codePoint >= 0 && codePoint <= 31) || (codePoint >= 127 && codePoint <= 159);
  });

  if (!rawValue || hasUnsafeControlCharacter) {
    return false;
  }

  if (attributeName === 'href' && rawValue.startsWith('#')) {
    return true;
  }

  try {
    const url = new URL(rawValue, window.location.href);
    const allowedProtocols =
      attributeName === 'src'
        ? new Set(['http:', 'https:'])
        : new Set(['http:', 'https:', 'mailto:', 'tel:']);
    return allowedProtocols.has(url.protocol);
  } catch {
    return false;
  }
}

function sanitizeRenderedMarkdown(html) {
  if (typeof document === 'undefined') {
    return escapeHtml(String(html || ''));
  }

  const template = document.createElement('template');
  template.innerHTML = String(html || '');

  Array.from(template.content.querySelectorAll('*')).forEach((element) => {
    const tagName = element.tagName.toLowerCase();

    if (!SAFE_MARKDOWN_TAGS.has(tagName)) {
      if (DROP_MARKDOWN_TAGS.has(tagName)) {
        element.remove();
      } else {
        element.replaceWith(...Array.from(element.childNodes));
      }
      return;
    }

    const allowedAttributes = SAFE_MARKDOWN_ATTRIBUTES_BY_TAG[tagName] || new Set();
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value || '';

      if (!allowedAttributes.has(name)) {
        element.removeAttribute(attribute.name);
        return;
      }

      if ((name === 'href' || name === 'src') && !isSafeRenderedMarkdownUrl(value, name)) {
        element.removeAttribute(attribute.name);
        return;
      }

      if (name === 'class') {
        const safeClasses = value
          .split(/\s+/)
          .filter(
            (className) =>
              /^(?:contains-task-list|task-list-item)$/.test(className) ||
              /^language-[\w#+.-]{1,48}$/.test(className),
          );

        if (safeClasses.length) {
          element.setAttribute('class', safeClasses.join(' '));
        } else {
          element.removeAttribute('class');
        }
        return;
      }

      if (name === 'align' && !/^(?:left|center|right)$/i.test(value)) {
        element.removeAttribute(attribute.name);
        return;
      }

      if (
        ['colspan', 'rowspan'].includes(name) &&
        (!/^\d{1,2}$/.test(value) || Number(value) < 1)
      ) {
        element.removeAttribute(attribute.name);
        return;
      }

      if (['start', 'value'].includes(name) && !/^-?\d{1,9}$/.test(value)) {
        element.removeAttribute(attribute.name);
        return;
      }

      if (tagName === 'ol' && name === 'type' && !/^[1aAiI]$/.test(value)) {
        element.removeAttribute(attribute.name);
      }
    });

    if (tagName === 'input') {
      if (element.getAttribute('type') !== 'checkbox') {
        element.remove();
        return;
      }

      element.setAttribute('disabled', '');
    }
  });

  return template.innerHTML;
}

function shouldWaitForMaxReply(contentMarkdown) {
  return /(^|[^\p{L}\p{N}_])@max(?=$|[^\p{L}\p{N}_])/iu.test(String(contentMarkdown || ''));
}

function applyMathRendering(root) {
  if (!root || typeof window.renderMathInElement !== 'function') {
    return;
  }

  window.renderMathInElement(root, {
    delimiters: [
      { left: '$$', right: '$$', display: true },
      { left: '$', right: '$', display: false },
      { left: '\\(', right: '\\)', display: false },
      { left: '\\[', right: '\\]', display: true },
    ],
    throwOnError: false,
    trust: false,
  });
}

function addCodeCopyButtons(root) {
  root?.querySelectorAll('pre').forEach((pre) => {
    if (pre.querySelector('.code-copy-button')) {
      return;
    }

    const code = pre.querySelector('code');
    const language = getCodeBlockLanguage(code);
    const button = document.createElement('button');
    button.className = 'code-copy-button';
    button.type = 'button';
    button.dataset.action = 'toggle-code-copy-menu';
    button.title = '复制代码';
    button.setAttribute('aria-label', '复制代码');
    button.dataset.code = code?.textContent || pre.textContent || '';
    button.dataset.language = language;
    button.innerHTML = `<img src="/assets/icons/copy.svg" alt="" aria-hidden="true" />`;
    pre.append(button);
    pre.append(createCodeCopyMenu());
  });
}

function createCodeCopyMenu() {
  const menu = document.createElement('div');
  menu.className = 'code-copy-menu hidden';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <button type="button" role="menuitem" data-action="copy-code" data-copy-format="text">纯文本</button>
    <button type="button" role="menuitem" data-action="copy-code" data-copy-format="latex">LaTeX</button>
    <button type="button" role="menuitem" data-action="copy-code" data-copy-format="word">Word</button>
  `;
  return menu;
}

function normalizeCodeLanguageName(language) {
  const value = String(language || '')
    .trim()
    .toLowerCase();

  if (value === 'python' || value === 'py' || value === 'python3') {
    return 'python';
  }

  if (value === 'matlab' || value === 'm') {
    return 'matlab';
  }

  if (value === 'java') {
    return 'java';
  }

  if (value === 'c' || value === 'gcc') {
    return 'c';
  }

  if (
    value === 'cpp' ||
    value === 'c++' ||
    value === 'cplusplus' ||
    value === 'cc' ||
    value === 'cxx' ||
    value === 'g++'
  ) {
    return 'cpp';
  }

  if (
    value === 'bash' ||
    value === 'sh' ||
    value === 'shell' ||
    value === 'zsh' ||
    value === 'terminal' ||
    value === 'console'
  ) {
    return 'bash';
  }

  return value;
}

function getCodeBlockLanguage(code) {
  const className = code?.className || '';
  const languageMatch = className.match(/(?:^|\s)language-([^\s]+)/);
  return normalizeCodeLanguageName(languageMatch?.[1] || code?.dataset.language || '');
}

function applyCodeHighlighting(root) {
  const highlighter = window.hljs;

  if (!root || !highlighter?.highlightElement) {
    return;
  }

  highlighter.configure?.({
    ignoreUnescapedHTML: true,
    languages: [
      'python',
      'matlab',
      'java',
      'c',
      'cpp',
      'bash',
      'javascript',
      'json',
      'css',
      'html',
      'xml',
    ],
  });
  highlighter.registerAliases?.(['py', 'python3'], { languageName: 'python' });
  highlighter.registerAliases?.(['m'], { languageName: 'matlab' });
  highlighter.registerAliases?.(['c++', 'cplusplus', 'cc', 'cxx', 'g++'], { languageName: 'cpp' });
  highlighter.registerAliases?.(['gcc'], { languageName: 'c' });
  highlighter.registerAliases?.(['sh', 'shell', 'zsh', 'terminal', 'console'], {
    languageName: 'bash',
  });

  root.querySelectorAll('pre code').forEach((code) => {
    const language = getCodeBlockLanguage(code);

    if (language && highlighter.getLanguage?.(language)) {
      code.className = code.className.replace(/(?:^|\s)language-[^\s]+/g, '').trim();
      code.classList.add(`language-${language}`);
      code.dataset.language = language;
    }

    if (!code.dataset.highlighted) {
      highlighter.highlightElement(code);
    }
  });
}

function normalizeRunnableCodeLanguage(code) {
  const language = getCodeBlockLanguage(code);

  if (language === 'python') {
    return 'python';
  }

  if (language === 'c' || language === 'cpp') {
    return 'cpp';
  }

  return '';
}

function addCodeRunButtons(root) {
  if (!isAiChatPage()) {
    return;
  }

  root?.querySelectorAll('pre').forEach((pre) => {
    if (pre.querySelector('.code-run-button')) {
      return;
    }

    const code = pre.querySelector('code');
    const language = normalizeRunnableCodeLanguage(code);

    if (!language) {
      return;
    }

    const button = document.createElement('button');
    button.className = 'code-run-button';
    button.type = 'button';
    button.dataset.action = 'run-code';
    button.dataset.language = language;
    button.dataset.code = code?.textContent || '';
    button.title = '运行代码';
    button.setAttribute('aria-label', '运行代码');
    button.innerHTML = `<img src="/assets/icons/run.svg" alt="" aria-hidden="true" />`;
    pre.append(button);
  });
}

let circuitReferenceLoader;
let toolReferenceLoader;

let labReferenceLoader;
function enhanceLabReferences(root) {
  if (!root.querySelector('a[href*="/code-lab"]')) return;
  if (window.FreeBbsLabResults) {
    window.FreeBbsLabResults.enhance(root, { apiBase: API_BASE_URL });
    return;
  }
  if (!labReferenceLoader) {
    labReferenceLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/lab-results.js';
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        labReferenceLoader = null;
        reject(new Error('实验预览加载失败'));
      };
      document.head.append(script);
    });
  }
  labReferenceLoader
    .then(() => window.FreeBbsLabResults.enhance(root, { apiBase: API_BASE_URL }))
    .catch(() => {});
}

function enhanceToolReferences(root) {
  enhanceLabReferences(root);
  if (!root.querySelector('a[href*="/tool-workshop"]')) return;
  if (window.FreeBbsToolEmbeds) {
    window.FreeBbsToolEmbeds.enhance(root, { apiBase: API_BASE_URL });
    return;
  }
  if (!toolReferenceLoader) {
    toolReferenceLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/tool-embeds.js?v=20260930-viewport-1';
      script.async = true;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        toolReferenceLoader = null;
        reject(new Error('小工具引用组件载入失败'));
      };
      document.head.append(script);
    });
  }
  toolReferenceLoader
    .then(() => window.FreeBbsToolEmbeds?.enhance(root, { apiBase: API_BASE_URL }))
    .catch(() => {
      // Leave the original workshop link usable if the optional embed cannot load.
    });
}

function enhanceCircuitReferences(root) {
  if (!root.querySelector('a[href*="/circuit?"]')) return;
  if (window.FreeBbsCircuitEmbeds) {
    window.FreeBbsCircuitEmbeds.enhance(root);
    return;
  }
  if (!circuitReferenceLoader) {
    circuitReferenceLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/circuit-embeds.js';
      script.async = true;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        circuitReferenceLoader = null;
        reject(new Error('电路引用组件载入失败'));
      };
      document.head.append(script);
    });
  }
  circuitReferenceLoader
    .then(() => window.FreeBbsCircuitEmbeds?.enhance(root))
    .catch(() => {
      // The ordinary circuit link remains available if the optional preview cannot load.
    });
}

function enhanceMarkdownContent(root, { interactiveCodeControls = true } = {}) {
  if (!root) {
    return;
  }

  applyMathRendering(root);
  applyCodeHighlighting(root);
  if (interactiveCodeControls) {
    addCodeCopyButtons(root);
    addCodeRunButtons(root);
  }
  root.querySelectorAll('a').forEach((link) => {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
  root.querySelectorAll('img').forEach((image) => {
    const source = image.getAttribute('src') || '';
    const moderationId = moderationAttachmentId(source);
    if (moderationId) loadModerationImagePreview(image, moderationId);
    if (source.startsWith('/uploads/')) {
      image.src = `${API_ROOT}${source}`;
    }
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
  });
  window.FreeBbsMaxImageResults?.enhanceImages?.(root);
  enhanceCircuitReferences(root);
  enhanceToolReferences(root);
}

function setAiChatStatus(message) {
  if (aiChatStatus) {
    aiChatStatus.textContent = message || '';
    aiChatStatus.classList.toggle(
      'is-thinking',
      Boolean(message && /^Max 正在(?:思考|输入)/.test(message)),
    );
  }
}

function clearAiChatStatusTimer() {
  if (aiChatState.statusTimer) {
    window.clearTimeout(aiChatState.statusTimer);
    aiChatState.statusTimer = 0;
  }
}

function startAiChatThinkingStatus() {
  clearAiChatStatusTimer();
  setAiChatStatus('Max 正在思考......');
  aiChatState.statusTimer = window.setTimeout(
    () => {
      setAiChatStatus('Max 正在输入......');
      aiChatState.statusTimer = 0;
    },
    1000 + Math.floor(Math.random() * 4001),
  );
}

function stopAiChatThinkingStatus(message = '') {
  clearAiChatStatusTimer();
  setAiChatStatus(message);
}

function setAiChatThinkingBubble(article, message, { imageGeneration = false } = {}) {
  const bubble = article?.querySelector('.aichat-bubble');

  if (!bubble || article?.dataset.markdown) {
    return;
  }

  if (imageGeneration && window.FreeBbsMaxImageResults) {
    window.FreeBbsMaxImageResults.showProgress(article, message);
  } else {
    bubble.innerHTML = `<span class="aichat-thinking-inline">${escapeHtml(message)}</span>`;
  }
  scrollAiChatToBottom();
}

function setAiDialogId(did) {
  if (aiChatDialogId) {
    aiChatDialogId.textContent = did ? `did: ${did}` : '';
  }
}

function setAiDialogsOpen(isOpen, { restoreFocus = false } = {}) {
  if (!aiChatShell) {
    return;
  }

  const shouldOpen = Boolean(isOpen && aiChatDrawerMedia.matches);
  const inertTargets = [
    document.querySelector('.topbar'),
    document.querySelector('.mobile-nav'),
    aiChatDialogToggle,
    aiChatMain,
  ].filter(Boolean);

  aiChatShell.classList.toggle('is-dialogs-open', shouldOpen);
  aiChatDialogToggle?.setAttribute('aria-expanded', String(shouldOpen));
  inertTargets.forEach((element) => element.toggleAttribute('inert', shouldOpen));

  if (shouldOpen) {
    aiChatDialogs?.setAttribute('role', 'dialog');
    aiChatDialogs?.setAttribute('aria-modal', 'true');
    window.requestAnimationFrame(() => aiChatDialogClose?.focus());
  } else {
    aiChatDialogs?.removeAttribute('role');
    aiChatDialogs?.removeAttribute('aria-modal');
  }

  if (restoreFocus && !shouldOpen && aiChatDrawerMedia.matches) {
    aiChatDialogToggle?.focus();
  }
}

function scrollAiChatToBottom() {
  if (aiChatThread) {
    aiChatThread.scrollTop = aiChatThread.scrollHeight;
  }
}

function resizeAiChatInput() {
  if (!aiChatInput) {
    return;
  }

  if (!aiChatInput.value) {
    aiChatInput.style.height = '';
    return;
  }

  aiChatInput.style.height = 'auto';
  aiChatInput.style.height = `${Math.min(aiChatInput.scrollHeight, 180)}px`;
}

function addAiMessageCopyControls(article) {
  if (
    !article ||
    !article.classList.contains('aichat-message-assistant') ||
    article.querySelector('.aichat-copy-control')
  ) {
    return;
  }

  const control = document.createElement('div');
  control.className = 'aichat-copy-control';
  control.innerHTML = `
    <button class="aichat-copy-button" type="button" data-action="toggle-ai-copy-menu" aria-label="复制 Max 回复" title="复制">
      <img src="/assets/icons/copy.svg" alt="" aria-hidden="true" />
    </button>
    <div class="aichat-copy-menu hidden" role="menu">
      <button type="button" role="menuitem" data-action="copy-ai-message" data-copy-format="markdown">Markdown</button>
      <button type="button" role="menuitem" data-action="copy-ai-message" data-copy-format="word">Word</button>
      <button type="button" role="menuitem" data-action="copy-ai-message" data-copy-format="text">纯文本</button>
      <button type="button" role="menuitem" data-action="copy-ai-message" data-copy-format="latex">LaTeX</button>
    </div>
  `;
  article.append(control);
}

function appendAiChatMessage(role, content = '') {
  if (!aiChatThread) {
    return null;
  }

  const article = document.createElement('article');
  article.className = `aichat-message aichat-message-${role}`;
  const avatarUrl = role === 'user' ? getAvatarUrl(userState.avatarPath) : MAX_AGENT_AVATAR;
  const avatarAlt = role === 'user' ? '你的头像' : 'Max 的头像';
  article.innerHTML = `
    <div class="aichat-avatar">
      <img class="aichat-avatar-image" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(avatarAlt)}" />
    </div>
    <div class="aichat-bubble discussion-markdown-body"></div>
  `;

  aiChatThread.append(article);
  addAiMessageCopyControls(article);
  updateAiChatMessage(article, content);
  scrollAiChatToBottom();
  return article;
}

function renderAiWelcomeMessage() {
  if (!aiChatThread) {
    return;
  }

  aiChatThread.innerHTML = `
    <article class="aichat-message aichat-message-assistant">
      <div class="aichat-avatar">
        <img class="aichat-avatar-image" src="${escapeHtml(MAX_AGENT_AVATAR)}" alt="Max 的头像" />
      </div>
      <div class="aichat-bubble discussion-markdown-body">
        <p>有什么想一起解决的？</p>
      </div>
    </article>
  `;
  const welcome = aiChatThread.querySelector('.aichat-message-assistant');
  if (welcome) {
    welcome.dataset.markdown = '有什么想一起解决的？';
    addAiMessageCopyControls(welcome);
  }
}

function renderAiChatThread() {
  if (!aiChatThread) {
    return;
  }

  renderAiWelcomeMessage();
  aiChatState.messages.forEach((message) => {
    const article = appendAiChatMessage(message.role, message.content);
    if (message.role === 'assistant') window.FreeBbsMaxArtifacts?.mount(article, message.artifact);
    if (message.role === 'user') {
      window.FreeBbsMaxImages?.show(article?.querySelector('.aichat-bubble'), message.images || []);
      window.FreeBbsFilePreview?.mount(
        article?.querySelector('.aichat-bubble'),
        window.FreeBbsFilePreview.split(message.content).files,
        message.filePages || [],
        message.documents || [],
      );
    }
    if (message.role === 'assistant' && message.navigation) {
      renderMaxNavigationRoutes(article, message.navigation);
    }
    if (message.role === 'assistant' && message.rag) {
      renderMaxSubagentResult(article, { subagent: message.rag });
    }
  });
  setAiDialogId(aiChatState.currentDid);
  scrollAiChatToBottom();
}

function updateAiChatMessage(article, content) {
  const bubble = article?.querySelector('.aichat-bubble');

  if (!bubble) {
    return;
  }

  window.FreeBbsMaxTetris?.dispose(article);
  article.dataset.markdown = content || '';
  if (content) {
    const attachment = article.classList.contains('aichat-message-user')
      ? window.FreeBbsFilePreview?.split(content)
      : null;
    bubble.innerHTML = renderMarkdownContent(attachment ? attachment.text : content);
    enhanceMarkdownContent(bubble);
    window.FreeBbsMaxImageResults?.decorate(article);
    if (attachment) window.FreeBbsFilePreview.mount(bubble, attachment.files);
  } else {
    bubble.innerHTML = `<span class="aichat-thinking-inline">Max 正在思考......</span>`;
  }
  addAiMessageCopyControls(article);
  scrollAiChatToBottom();
}

function buildAiChatPayload(userMessage) {
  const recentMessages = aiChatState.messages
    .slice(-13)
    .map(({ images, filePages, documents, artifact, ...message }) => message);

  return {
    agent: 'navigation',
    execute_subagent: 'auto',
    combine_general_chat: true,
    source: 'direct_chat',
    channel: 'aichat',
    did: aiChatState.currentDid || '',
    messages: [
      ...recentMessages,
      {
        role: 'user',
        content: userMessage,
      },
    ],
    stream: false,
    temperature: 0.6,
  };
}

const MAX_NAVIGATION_PATHS = new Set([
  '/search',
  '/knowledge',
  '/workbench',
  '/discussion',
  '/course',
  '/development',
  '/profile',
]);

function normalizeMaxNavigationUrl(value) {
  try {
    const url = new URL(String(value || ''), window.location.origin);
    if (!MAX_NAVIGATION_PATHS.has(url.pathname)) {
      return '';
    }
    // Agent 服务可能使用容器或回环地址；只保留可信站内路径并切回当前站点域名。
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

function createAiNavigationSnapshot(navigationResult) {
  let routes = [];
  if (Array.isArray(navigationResult?.navigation_routes)) {
    routes = navigationResult.navigation_routes;
  } else if (Array.isArray(navigationResult?.navigation?.routes)) {
    routes = navigationResult.navigation.routes;
  } else if (Array.isArray(navigationResult?.routes)) {
    routes = navigationResult.routes;
  }
  const navigationAnswer =
    navigationResult?.navigation_answer || navigationResult?.navigation?.answer || '';

  return {
    navigation_answer: String(navigationAnswer).trim(),
    routes: routes
      .map((route) => ({
        title: String(route?.title || '').trim(),
        reason: String(route?.reason || '').trim(),
        url: normalizeMaxNavigationUrl(route?.url),
      }))
      .filter((route) => route.title && route.url)
      .slice(0, 3),
  };
}

function createAiRagSnapshot(navigationResult) {
  const subagent = navigationResult?.subagent;
  const agentName = String(
    subagent?.agent || navigationResult?.delegation?.selected || '',
  ).toUpperCase();

  if (agentName !== 'RAG' || !subagent || typeof subagent !== 'object') {
    return null;
  }

  let course = {};
  if (subagent.course && typeof subagent.course === 'object') {
    course = subagent.course;
  } else if (
    navigationResult?.course_context &&
    typeof navigationResult.course_context === 'object'
  ) {
    course = navigationResult.course_context;
  }
  const sources = Array.isArray(subagent.sources)
    ? subagent.sources
        .map((source) => ({
          chunk_id: String(source?.chunk_id || '')
            .trim()
            .slice(0, 240),
          doc_id: String(source?.doc_id || '')
            .trim()
            .slice(0, 240),
          source: String(source?.source || '')
            .trim()
            .slice(0, 2000),
        }))
        .filter((source) => source.chunk_id || source.doc_id || source.source)
        .slice(0, 8)
    : [];

  return {
    agent: 'rag',
    status: String(subagent.status || navigationResult?.delegation?.status || 'completed')
      .trim()
      .slice(0, 40),
    course: {
      slug: String(course.slug || '')
        .trim()
        .slice(0, 120),
      name: String(course.name || '')
        .trim()
        .slice(0, 240),
      board: String(course.board || '')
        .trim()
        .slice(0, 120),
    },
    sources,
  };
}

function wrapMaxAnswerPanel(bubble) {
  if (bubble.querySelector(':scope > .aichat-response-answer')) {
    return;
  }

  const panel = document.createElement('section');
  panel.className = 'aichat-response-panel aichat-response-answer';
  panel.innerHTML = '<h3>Max 回答</h3>';
  const content = document.createElement('div');
  content.className = 'aichat-response-content';
  while (bubble.firstChild) {
    content.append(bubble.firstChild);
  }
  panel.append(content);
  bubble.append(panel);
}

function renderMaxNavigationRoutes(article, navigationResult) {
  const bubble = article?.querySelector('.aichat-bubble');
  if (!bubble) {
    return;
  }

  const navigation = createAiNavigationSnapshot(navigationResult);
  const validRoutes = [...navigation.routes];

  if (!validRoutes.length) return;

  wrapMaxAnswerPanel(bubble);
  bubble.querySelector(':scope > .aichat-response-navigation')?.remove();

  const panel = document.createElement('section');
  panel.className = 'aichat-response-panel aichat-response-navigation';
  const heading = document.createElement('h3');
  heading.textContent = '页面导航';
  panel.append(heading);

  const navigationAnswer = navigation.navigation_answer;
  if (navigationAnswer) {
    const summary = document.createElement('p');
    summary.className = 'aichat-navigation-summary';
    summary.textContent = navigationAnswer;
    panel.append(summary);
  }

  const actions = document.createElement('nav');
  actions.className = 'aichat-navigation-actions';
  actions.setAttribute('aria-label', 'Max 推荐入口');

  for (const route of validRoutes) {
    const link = document.createElement('a');
    link.className = 'aichat-navigation-action';
    link.href = route.url;
    link.innerHTML = `<strong>${escapeHtml(route.title)}</strong>${
      route.reason ? `<span>${escapeHtml(route.reason)}</span>` : ''
    }`;
    actions.append(link);
  }

  panel.append(actions);
  bubble.append(panel);
}

function normalizeCourseMention(value) {
  return String(value || '')
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s\-_()（）《》与]/g, '');
}

function extractCourseMention(value) {
  return normalizeCourseMention(value).replace(
    /请|麻烦|帮我|把我|带我|领我|导引|引导|导航|打开|进入|跳转|前往|到|去|一下|对应的|课程|知识图谱|知识地图|页面|模块|功能|入口/g,
    '',
  );
}

async function addMentionedCourseMapRoute(navigationResult, userMessage) {
  const wantsLinks =
    !/不(?:要|用|需要).{0,8}(?:链接|导航|入口)/.test(userMessage) &&
    /导航|打开|进入|入口|链接|页面|在哪|哪里|怎么去|带我去|去.*(?:讨论区|课程)|推荐.*(?:帖|资料|课程)|找.*(?:帖|资料|课程)/.test(
      userMessage,
    );
  if (!wantsLinks)
    return {
      ...navigationResult,
      navigation_routes: [],
      routes: [],
      navigation: { routes: [] },
      navigation_answer: '',
    };
  const normalizedMessage = normalizeCourseMention(userMessage);
  if (!normalizedMessage) {
    return navigationResult;
  }

  const courseMention = extractCourseMention(userMessage);
  const structuredCourse =
    navigationResult?.course_context ||
    navigationResult?.subagent?.course ||
    navigationResult?.navigation?.course_context;

  try {
    let course = structuredCourse;
    if (!course?.slug || !course?.name) {
      if (!userState.token) {
        return navigationResult;
      }
      const catalog = await callApi('/courses', { method: 'GET' });
      const courses = Array.isArray(catalog?.courses) ? catalog.courses : [];
      course = courses.find((item) =>
        [item?.name, item?.code, item?.slug]
          .map(normalizeCourseMention)
          .filter((candidate) => candidate.length >= 2)
          .some(
            (candidate) =>
              normalizedMessage.includes(candidate) ||
              (courseMention.length >= 2 && candidate.includes(courseMention)),
          ),
      );
    }
    if (!course?.slug || !course?.name) {
      return navigationResult;
    }

    const board = String(course.board || course.boardSlug || '').trim();
    let sourceRoutes = [];
    if (Array.isArray(navigationResult?.navigation_routes)) {
      sourceRoutes = navigationResult.navigation_routes;
    } else if (Array.isArray(navigationResult?.routes)) {
      sourceRoutes = navigationResult.routes;
    }
    let didSpecialize = false;
    const updatedRoutes = sourceRoutes.map((route) => {
      const intent = String(route?.intent || '');
      if (intent === 'course_discussion' && board) {
        didSpecialize = true;
        return {
          ...route,
          title: `${course.name}讨论区`,
          url: `/discussion?board=${encodeURIComponent(board)}`,
          reason: `进入${course.name}对应的课程讨论版。`,
        };
      }
      if (intent === 'course_graph' || (intent === 'knowledge_search' && structuredCourse)) {
        didSpecialize = true;
        return {
          ...route,
          intent: 'course_graph',
          module: 'course_graph',
          title: `${course.name}课程学习`,
          url: `/course?course=${encodeURIComponent(course.slug)}`,
          reason: `进入${course.name}课程岛屿和知识地图继续学习。`,
        };
      }
      return route;
    });
    if (!didSpecialize) {
      return navigationResult;
    }

    return {
      ...navigationResult,
      course_context: structuredCourse || {
        slug: course.slug,
        name: course.name,
        board,
      },
      navigation_answer: `已定位到「${course.name}」，下面是对应的课程入口。`,
      needs_clarification: false,
      routes: updatedRoutes,
      navigation_routes: updatedRoutes,
    };
  } catch {
    return navigationResult;
  }
}

function infoResultItems(envelope) {
  const result = envelope?.result;
  if (!result || !Array.isArray(result.info)) {
    return [];
  }
  return result.info.slice(0, 8).map((item) => ({
    title: String(
      item?.title || item?.name || item?.courseName || item?.course_name || '信息条目',
    ).trim(),
    detail: String(item?.summary || item?.content || item?.description || '').trim(),
  }));
}

function renderMaxSubagentResult(article, navigationResult) {
  const bubble = article?.querySelector('.aichat-bubble');
  const subagent = navigationResult?.subagent;
  if (!bubble || !subagent || typeof subagent !== 'object') {
    return null;
  }

  const oldPanel = bubble.querySelector('.aichat-subagent-result');
  oldPanel?.remove();

  const panel = document.createElement('section');
  panel.className = 'aichat-subagent-result';
  const agentName = String(
    subagent.agent || navigationResult.delegation?.selected || '',
  ).toUpperCase();
  if (agentName === 'RAG') {
    const sources = Array.isArray(subagent.sources)
      ? subagent.sources
          .map((source) => ({
            href: normalizeMaxNavigationUrl(source?.source),
            id: String(source?.doc_id || source?.chunk_id || '').trim(),
            label: String(source?.source || source?.doc_id || source?.chunk_id || '').trim(),
          }))
          .filter((source) => source.label)
          .filter(
            (source, index, allSources) =>
              allSources.findIndex(
                (candidate) => candidate.href === source.href && candidate.label === source.label,
              ) === index,
          )
          .slice(0, 8)
      : [];
    const courseName = String(
      navigationResult.course_context?.name || subagent.course?.name || '',
    ).trim();

    if (!sources.length) return null;
    panel.classList.add('is-rag');
    panel.innerHTML = `
      <details><summary>参考资料（${sources.length}）</summary>
      <p>${escapeHtml(courseName ? `本回答优先参考了「${courseName}」的已索引资料。` : '本回答优先参考了当前课程知识库。')}</p>
      ${
        sources.length
          ? `<ul>${sources
              .map(
                (source, index) =>
                  `<li>${
                    source.href
                      ? `<a href="${escapeHtml(source.href)}">查看课程资料 ${index + 1}</a>`
                      : `<span class="aichat-rag-source-name">${escapeHtml(source.label)}</span>`
                  }${source.id ? `<span>${escapeHtml(source.id)}</span>` : ''}</li>`,
              )
              .join('')}</ul>`
          : ''
      }
      </details>
    `;
    bubble.append(panel);
    return panel;
  }
  const status = String(subagent.status || navigationResult.delegation?.status || 'completed');
  const items = infoResultItems(subagent);
  const summary = String(subagent.result?.summary || '').trim();
  const pending = status === 'pending';

  panel.innerHTML = `
    <header><strong>${escapeHtml(agentName || '子 Agent')}</strong><span>${escapeHtml(status)}</span></header>
    ${pending ? '<p>需要完成认证；任务已启动，页面会自动查询进度。</p>' : ''}
    ${summary ? `<p>${escapeHtml(summary)}</p>` : ''}
    ${
      items.length
        ? `<ul>${items
            .map(
              (item) =>
                `<li><strong>${escapeHtml(item.title)}</strong>${
                  item.detail ? `<span>${escapeHtml(item.detail)}</span>` : ''
                }</li>`,
            )
            .join('')}</ul>`
        : ''
    }
  `;
  bubble.append(panel);
  return panel;
}

async function requestInfoJob(jobId) {
  const response = await fetch(`${API_BASE_URL}/ai/info/jobs/get`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userState.token}`,
    },
    body: JSON.stringify({ job_id: jobId, did: aiChatState.currentDid || '' }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 202) {
    throw new Error(result.message || result.error?.message || 'Info 任务查询失败');
  }
  return result;
}

async function pollInfoJob(article, navigationResult) {
  const jobId = String(navigationResult?.subagent?.execution?.job_id || '').trim();
  if (!jobId) {
    return;
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => {
      window.setTimeout(resolve, 2000);
    });
    try {
      const envelope = await requestInfoJob(jobId);
      const status = String(envelope.status || 'pending');
      renderMaxSubagentResult(article, {
        delegation: { selected: 'info', status },
        subagent: { ...envelope, agent: 'info' },
      });
      if (status !== 'pending') {
        return;
      }
    } catch (error) {
      const panel = article?.querySelector('.aichat-subagent-result');
      panel?.insertAdjacentHTML(
        'beforeend',
        `<p class="is-error">${escapeHtml(error.message)}</p>`,
      );
      return;
    }
  }
}

async function requestMaxNavigation(
  payload,
  onReasoning,
  onProgress = () => {},
  { isCurrent = () => true } = {},
) {
  if (!userState.token) throw new Error('请先登录后再使用问问 Max');
  if (!isCurrent()) return null;
  const body = {
    ...payload,
    ...(window.FreeBbsMaxModels ? await window.FreeBbsMaxModels.chatOptions(payload) : {}),
  };
  if (!isCurrent()) return null;
  let task = await startAiBackgroundTask('max', payload.did || '', body);
  if (!isCurrent()) return null;
  rememberMaxBackgroundTask(task.id);
  while (['queued', 'running'].includes(task.status)) {
    if (!isCurrent()) return null;
    onProgress(
      task.progress?.message || 'Max 正在后台思考，离开页面也会继续…',
      task.progress?.phase,
    );
    await new Promise((resolve) => {
      window.setTimeout(resolve, 1500);
    });
    if (!isCurrent()) return null;
    task = await getAiBackgroundTask(task.id, { watching: !document.hidden });
    if (!isCurrent()) return null;
  }
  if (task.status !== 'completed') throw new Error(task.error || 'Max 后台任务未能完成。');
  onReasoning({ done: true });
  return { ...(task.result || {}), background_task_id: task.id };
}

function maxBackgroundTaskKey() {
  return `free_bbs_max_background_task_v1:${userState.uid || 'user'}`;
}

function rememberMaxBackgroundTask(id) {
  aiChatState.backgroundTaskId = id || '';
  try {
    if (id) localStorage.setItem(maxBackgroundTaskKey(), id);
    else localStorage.removeItem(maxBackgroundTaskKey());
  } catch {
    // Server persistence remains authoritative when local storage is unavailable.
  }
}

async function waitForMaxBackgroundTask(
  task,
  assistantArticle,
  { imageGeneration = false, isCurrent = () => true } = {},
) {
  if (!isCurrent()) return null;
  rememberMaxBackgroundTask(task.id);
  let current = task;
  let showingImage = imageGeneration;
  while (['queued', 'running'].includes(current.status)) {
    if (!isCurrent()) return null;
    const message = current.progress?.message || 'Max 正在后台思考，离开页面也会继续…';
    showingImage ||= Boolean(
      window.FreeBbsMaxImageResults?.isGenerationPhase(current.progress?.phase),
    );
    setAiChatThinkingBubble(assistantArticle, message, { imageGeneration: showingImage });
    setAiChatStatus(showingImage ? '正在生成图片…' : message);
    await new Promise((resolve) => {
      window.setTimeout(resolve, 1500);
    });
    if (!isCurrent()) return null;
    current = await getAiBackgroundTask(current.id, { watching: !document.hidden });
    if (!isCurrent()) return null;
  }
  if (current.status !== 'completed') {
    throw new Error(current.error || 'Max 后台任务未能完成。');
  }
  return current;
}

async function applyMaxBackgroundResult(
  task,
  assistantArticle,
  userMessage,
  { isCurrent = () => true } = {},
) {
  if (!isCurrent()) return;
  const result = await addMentionedCourseMapRoute(task.result || {}, userMessage);
  if (!isCurrent()) return;
  const replyModel =
    typeof result.model === 'string' && /^[A-Za-z0-9_./:+-]{1,120}$/.test(result.model)
      ? result.model
      : '未返回模型信息';
  const assistantContent = `${String(result.answer || '').trim() || 'Max 暂时没有生成回答。'}\n\n---\n\n回复模型：${replyModel}`;
  window.FreeBbsReasoning?.finish(assistantArticle);
  updateAiChatMessage(assistantArticle, assistantContent);
  window.FreeBbsMaxImageResults?.finish(assistantArticle, result);
  const navigation = createAiNavigationSnapshot(result);
  const rag = createAiRagSnapshot(result);
  renderMaxNavigationRoutes(assistantArticle, navigation);
  renderMaxSubagentResult(assistantArticle, result);
  if (result.subagent?.status === 'pending') pollInfoJob(assistantArticle, result);
  aiChatState.messages.push({ role: 'assistant', content: assistantContent, navigation, rag });
  aiChatState.pendingSend = null;
  window.FreeBbsMaxImages?.clear();
  window.FreeBbsMaxFiles?.clear();
  stopAiChatThinkingStatus();
  await saveAiDialog();
  if (!isCurrent()) return;
  await acknowledgeAiBackgroundTask(task.id).catch(() => {});
  if (!isCurrent()) return;
  rememberMaxBackgroundTask('');
}

async function resumeMaxBackgroundTask() {
  if (!isAiChatPage() || !userState.token || aiChatState.isSending) return;
  const did = getAiDialogIdFromUrl() || aiChatState.currentDid;
  if (!did || did !== aiChatState.currentDid) return;
  const owner = getAiDialogOwner();
  if (!owner || aiChatState.dialogSessionStale) return;
  const version = aiChatState.dialogSessionVersion;
  let generation = aiChatState.dialogRequestId;
  const selectedDid = aiChatState.currentDid;
  const messages = aiChatState.messages;
  const isCurrent = () =>
    owner === getAiDialogOwner() &&
    version === aiChatState.dialogSessionVersion &&
    generation === aiChatState.dialogRequestId &&
    selectedDid === aiChatState.currentDid &&
    did === (getAiDialogIdFromUrl() || aiChatState.currentDid) &&
    messages === aiChatState.messages &&
    !aiChatState.dialogSessionStale;
  let task;
  try {
    task = await getLatestAiBackgroundTask('max', did);
  } catch {
    return;
  }
  if (!isCurrent() || !task || task.acknowledged) return;
  invalidateAiDialogDetail();
  generation = aiChatState.dialogRequestId;
  aiChatState.isSending = true;
  const userMessage =
    aiChatState.messages.findLast((message) => message.role === 'user')?.content ||
    '继续之前的问题';
  const assistantArticle = appendAiChatMessage('assistant', '');
  startAiChatThinkingStatus();
  try {
    const finished = await waitForMaxBackgroundTask(task, assistantArticle, {
      imageGeneration: window.FreeBbsMaxImageResults?.isRequest(userMessage),
      isCurrent,
    });
    if (!isCurrent()) return;
    await applyMaxBackgroundResult(finished, assistantArticle, userMessage, { isCurrent });
  } catch (error) {
    if (!isCurrent()) return;
    updateAiChatMessage(assistantArticle, `后台任务未完成：${error.message}`);
    stopAiChatThinkingStatus(error.message);
    if (task?.id) await acknowledgeAiBackgroundTask(task.id).catch(() => {});
    if (!isCurrent()) return;
    rememberMaxBackgroundTask('');
  } finally {
    if (isCurrent()) aiChatState.isSending = false;
  }
}

function getAiDialogTitle(messages = aiChatState.messages) {
  const firstUserMessage =
    messages.find((message) => message.role === 'user')?.content || '新的对话';
  return firstUserMessage.replace(/\s+/g, ' ').trim().slice(0, 32) || '新的对话';
}

function getAiDialogIdFromUrl() {
  return String(new URLSearchParams(window.location.search).get('did') || '').trim();
}

function updateAiDialogUrl(did, { replace = false } = {}) {
  if (!isAiChatPage()) {
    return;
  }

  const url = new URL(window.location.href);

  if (did) {
    url.searchParams.set('did', did);
  } else {
    url.searchParams.delete('did');
  }

  const method = replace ? 'replaceState' : 'pushState';
  window.history[method]({}, '', url);
}

function getAiDialogOwner() {
  return userState.isLoggedIn && userState.token ? `${userState.uid}:${userState.token}` : '';
}

function invalidateAiDialogDetail() {
  aiChatState.dialogRequestId = (aiChatState.dialogRequestId || 0) + 1;
  aiChatState.requestedDid = '';
  clearAiChatStatusTimer();
  if (aiChatState.isSending) {
    aiChatState.isSending = false;
    window.FreeBbsMaxImages?.setBusy(false);
    window.FreeBbsMaxFiles?.setBusy(false);
    if (aiChatInput) aiChatInput.disabled = false;
    if (aiChatSend) aiChatSend.disabled = false;
  }
  window.freeBbsUiState?.set(aiChatThread, 'ready');
}

function resetAiDialogSession(owner = getAiDialogOwner()) {
  aiChatState.dialogOwner = owner;
  aiChatState.dialogSessionVersion = (aiChatState.dialogSessionVersion || 0) + 1;
  aiChatState.dialogSessionStale = false;
  aiChatState.dialogsRequestId = (aiChatState.dialogsRequestId || 0) + 1;
  invalidateAiDialogDetail();
  aiChatState.dialogsStatus = 'idle';
  aiChatState.dialogsError = '';
  aiChatState.currentDid = '';
  aiChatState.dialogs = [];
  aiChatState.messages = [];
  aiChatState.pendingSend = null;
  // Leave the previous owner's persisted task intact, but never track it with
  // the next owner's visibility/pagehide handlers.
  aiChatState.backgroundTaskId = '';
}

function syncAiDialogSession() {
  const owner = getAiDialogOwner();
  if (owner === aiChatState.dialogOwner) return;
  resetAiDialogSession(owner);
  window.FreeBbsMaxImages?.clear();
  window.FreeBbsMaxFiles?.clear();
  renderAiChatThread();
  setAiChatStatus('');
}

function renderAiDialogListState(kind, message, { append = false, retry = false } = {}) {
  if (!aiChatDialogList) return;
  const doc = aiChatDialogList.ownerDocument;
  const content = doc.createElement('p');
  content.className = 'aichat-dialog-empty';
  content.textContent = message;
  if (retry) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'bbs-action';
    button.dataset.actionTone = 'secondary';
    button.dataset.action = 'retry-ai-dialogs';
    button.textContent = '重试';
    content.append(button);
  }
  if (append) {
    const slot = doc.createElement('div');
    window.freeBbsUiState.render(slot, { kind, content });
    aiChatDialogList.append(content);
    window.freeBbsUiState.set(aiChatDialogList, kind);
  } else window.freeBbsUiState.render(aiChatDialogList, { kind, content });
}

function renderAiDialogList() {
  if (!aiChatDialogList) {
    return;
  }

  syncAiDialogSession();
  if (aiChatState.dialogSessionStale) {
    renderAiDialogListState('error', '登录状态已变化，请刷新页面后继续。');
    setAiDialogId('');
    return;
  }

  if (!userState.isLoggedIn) {
    renderAiDialogListState('empty', '登录后保存最近对话。');
    setAiDialogId('');
    return;
  }

  if (!aiChatState.dialogs.length) {
    const status = aiChatState.dialogsStatus;
    if (status === 'error')
      renderAiDialogListState('error', aiChatState.dialogsError || '对话列表加载失败，请重试。', {
        retry: true,
      });
    else if (status === 'ready') renderAiDialogListState('empty', '还没有保存的对话。');
    else renderAiDialogListState('loading', '正在加载对话列表...');
    setAiDialogId(aiChatState.currentDid);
    return;
  }

  aiChatDialogList.innerHTML = aiChatState.dialogs
    .map(
      (dialog) => `
    <button class="aichat-dialog-item ${dialog.did === aiChatState.currentDid ? 'is-active' : ''}" type="button" data-did="${escapeHtml(dialog.did)}">
      <span>${escapeHtml(dialog.title || '新的对话')}</span>
      <small>${escapeHtml(formatDateTime(dialog.updatedAt || dialog.createdAt))}</small>
    </button>
  `,
    )
    .join('');
  if (aiChatState.dialogsStatus === 'error')
    renderAiDialogListState('error', aiChatState.dialogsError, { append: true, retry: true });
  else
    window.freeBbsUiState.set(
      aiChatDialogList,
      aiChatState.dialogsStatus === 'loading' ? 'loading' : 'ready',
    );
  setAiDialogId(aiChatState.currentDid);
}

async function loadAiDialogs() {
  if (!isAiChatPage() || !aiChatDialogList) return;
  syncAiDialogSession();
  if (!userState.isLoggedIn || !userState.token || aiChatState.dialogSessionStale) {
    renderAiDialogList();
    return;
  }

  const owner = getAiDialogOwner();
  const version = aiChatState.dialogSessionVersion;
  const requestId = (aiChatState.dialogsRequestId || 0) + 1;
  aiChatState.dialogsRequestId = requestId;
  const detailRequest = aiChatState.dialogRequestId;
  const selectedDid = aiChatState.currentDid;
  const urlDid = getAiDialogIdFromUrl();
  const isCurrent = () =>
    owner === getAiDialogOwner() &&
    version === aiChatState.dialogSessionVersion &&
    requestId === aiChatState.dialogsRequestId &&
    !aiChatState.dialogSessionStale;
  aiChatState.dialogsStatus = 'loading';
  aiChatState.dialogsError = '';
  if (!aiChatState.dialogs.length) renderAiDialogList();
  else window.freeBbsUiState.set(aiChatDialogList, 'loading');
  try {
    const payload = await callApi('/ai/dialogs?limit=20', {
      method: 'GET',
    });
    if (!isCurrent()) return;
    aiChatState.dialogs = payload.dialogs || [];
    aiChatState.dialogsStatus = 'ready';
  } catch (error) {
    if (!isCurrent()) return;
    if (error.status === 401 || error.status === 403) {
      resetAiDialogSession(owner);
      renderAiChatThread();
    }
    aiChatState.dialogsStatus = 'error';
    aiChatState.dialogsError = '对话列表加载失败，请重试。';
    renderAiDialogList();
    return;
  }

  renderAiDialogList();

  if (
    urlDid &&
    urlDid !== aiChatState.currentDid &&
    detailRequest === aiChatState.dialogRequestId &&
    selectedDid === aiChatState.currentDid &&
    urlDid === getAiDialogIdFromUrl() &&
    !aiChatState.isSending
  ) {
    await loadAiDialog(urlDid, { updateUrl: false });
  }
}

async function saveAiDialog({ throwOnError = false } = {}) {
  if (!userState.token || !aiChatState.messages.length || aiChatState.dialogSessionStale) {
    renderAiDialogList();
    return;
  }

  const owner = `${userState.uid}:${userState.token}`;
  const version = aiChatState.dialogSessionVersion || 0;
  const generation = aiChatState.dialogRequestId || 0;
  let savedDid = aiChatState.currentDid;
  const messages = aiChatState.messages;
  const isCurrent = () =>
    owner === `${userState.uid}:${userState.token}` &&
    version === (aiChatState.dialogSessionVersion || 0) &&
    generation === (aiChatState.dialogRequestId || 0) &&
    savedDid === aiChatState.currentDid &&
    messages === aiChatState.messages &&
    !aiChatState.dialogSessionStale;
  try {
    // Keep the same identity if the server saved the dialog but its response was lost.
    aiChatState.currentDid ||= window.crypto.randomUUID();
    savedDid = aiChatState.currentDid;
    const payload = await callApi('/ai/dialogs', {
      method: 'POST',
      body: JSON.stringify({
        did: aiChatState.currentDid || undefined,
        title: getAiDialogTitle(),
        messages: aiChatState.messages,
      }),
    });
    if (!isCurrent()) return;

    // A confirmed save supersedes only an outstanding history GET.
    aiChatState.dialogsRequestId = (aiChatState.dialogsRequestId || 0) + 1;
    aiChatState.dialogsStatus = 'ready';
    aiChatState.dialogsError = '';
    aiChatState.currentDid = payload.dialog.did;
    updateAiDialogUrl(aiChatState.currentDid, { replace: true });
    const rest = aiChatState.dialogs.filter((dialog) => dialog.did !== payload.dialog.did);
    aiChatState.dialogs = [payload.dialog, ...rest].slice(0, 20);
    renderAiDialogList();
  } catch (error) {
    if (!isCurrent()) return;
    setAiChatStatus(`对话未保存：${error.message}`);
    if (throwOnError) throw new Error(`对话未保存：${error.message}`);
  }
}

async function loadAiDialog(did, { updateUrl = true } = {}) {
  if (!did || aiChatState.isSending) {
    return;
  }

  syncAiDialogSession();
  if (!getAiDialogOwner() || aiChatState.dialogSessionStale) return;
  const owner = getAiDialogOwner();
  const version = aiChatState.dialogSessionVersion;
  const requestId = (aiChatState.dialogRequestId || 0) + 1;
  aiChatState.dialogRequestId = requestId;
  const requestedDid = String(did);
  aiChatState.requestedDid = requestedDid;
  const selectedDid = aiChatState.currentDid;
  const messages = aiChatState.messages;
  const isCurrent = () =>
    owner === getAiDialogOwner() &&
    version === aiChatState.dialogSessionVersion &&
    requestId === aiChatState.dialogRequestId &&
    requestedDid === aiChatState.requestedDid &&
    selectedDid === aiChatState.currentDid &&
    messages === aiChatState.messages &&
    !aiChatState.isSending &&
    !aiChatState.dialogSessionStale;
  window.freeBbsUiState.set(aiChatThread, 'loading');
  try {
    setAiChatStatus('正在加载对话...');
    const payload = await callApi(`/ai/dialogs/${encodeURIComponent(did)}`, {
      method: 'GET',
    });
    if (!isCurrent()) return;
    if (String(payload.dialog?.did || '') !== requestedDid) throw new Error('对话标识不匹配');
    window.FreeBbsMaxImages?.clear();
    window.FreeBbsMaxFiles?.clear();
    aiChatState.currentDid = payload.dialog.did;
    aiChatState.messages = payload.dialog.messages || [];
    aiChatState.pendingSend = null;
    aiChatState.requestedDid = '';
    window.freeBbsUiState.set(aiChatThread, 'ready');
    if (updateUrl) {
      updateAiDialogUrl(aiChatState.currentDid);
    }
    renderAiChatThread();
    renderAiDialogList();
    setAiChatStatus('');
  } catch (error) {
    if (!isCurrent()) return;
    if (error.status === 401 || error.status === 403) {
      resetAiDialogSession(owner);
      aiChatState.dialogsStatus = 'error';
      aiChatState.dialogsError = '对话暂时无法读取，请重新登录或重试。';
      renderAiChatThread();
      renderAiDialogList();
    }
    window.freeBbsUiState.set(aiChatThread, 'error');
    if (aiChatStatus) {
      const content = aiChatStatus.ownerDocument.createElement('span');
      content.textContent = '对话加载失败，请重试。';
      const button = aiChatStatus.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = 'bbs-action';
      button.dataset.action = 'retry-ai-dialog';
      button.dataset.did = requestedDid;
      button.dataset.actionTone = 'secondary';
      button.textContent = '重试';
      content.append(button);
      window.freeBbsUiState.render(aiChatStatus, { kind: 'error', content });
    }
  }
}

async function handleAiDialogListClick(event) {
  if (event.target.closest('[data-action="retry-ai-dialogs"]')) {
    await loadAiDialogs();
    return;
  }
  const button = event.target.closest('.aichat-dialog-item');
  if (button) {
    setAiDialogsOpen(false, { restoreFocus: true });
    await loadAiDialog(button.dataset.did || '');
  }
}

async function handleAiDialogDetailRetry(event) {
  const button = event.target.closest('[data-action="retry-ai-dialog"]');
  if (button) await loadAiDialog(button.dataset.did || '');
}

function startNewAiDialog() {
  if (aiChatState.isSending) {
    return;
  }

  invalidateAiDialogDetail();
  clearAiChatStatusTimer();
  window.FreeBbsMaxImages?.clear();
  window.FreeBbsMaxFiles?.clear();
  aiChatState.currentDid = '';
  aiChatState.messages = [];
  aiChatState.pendingSend = null;
  updateAiDialogUrl('');
  renderAiChatThread();
  renderAiDialogList();
  setAiDialogsOpen(false);
  setAiChatStatus('');
  aiChatInput?.focus();
}

async function streamAgentChatResponse(endpoint, payload, onDelta) {
  if (!userState.token) {
    throw new Error('请先登录后再使用问问 Max');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(userState.token ? { Authorization: `Bearer ${userState.token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorPayload = await response.json().catch(() => ({}));
    throw new Error(
      errorPayload.detail
        ? `${errorPayload.message}：${errorPayload.detail}`
        : errorPayload.message || 'AI 请求失败',
    );
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const events = buffer.split('\n\n');
    buffer = events.pop() || '';

    for (const eventText of events) {
      const dataLine = eventText.split('\n').find((line) => line.startsWith('data:'));

      if (!dataLine) {
        continue;
      }

      const eventPayload = JSON.parse(dataLine.replace(/^data:\s*/, ''));

      if (eventPayload.error) {
        throw new Error(eventPayload.error.message || 'AI 服务返回错误');
      }

      if (eventPayload.delta) {
        onDelta(eventPayload.delta);
      }
    }

    if (done) {
      break;
    }
  }
}

async function streamAiChatResponse(payload, onDelta) {
  return streamAgentChatResponse('/ai/chat', payload, onDelta);
}

async function streamKnowledgeRagResponse(payload, onDelta) {
  return streamAgentChatResponse('/ai/knowledge/chat', payload, onDelta);
}

async function handleAiChatSubmit(event) {
  event.preventDefault();

  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  if (!aiChatInput || aiChatState.isSending) {
    return;
  }

  if (aiChatState.dialogSessionStale) {
    setAiChatStatus('登录状态已变化，请刷新页面后继续。');
    return;
  }

  let images;
  try {
    images = window.FreeBbsMaxImages?.snapshot() || [];
  } catch (error) {
    setAiChatStatus(error.message);
    return;
  }
  let fileContext;
  try {
    fileContext = window.FreeBbsMaxFiles?.snapshot() || '';
  } catch (error) {
    setAiChatStatus(error.message);
    return;
  }
  const filePages = window.FreeBbsMaxFiles?.pages() || [];
  const documents = window.FreeBbsMaxFiles?.documents?.() || [];
  const composerMessage = aiChatInput.value.trim();
  const generationMode = window.FreeBbsMaxArtifacts?.mode() || 'chat';
  if (
    ['circuit', 'tool'].includes(generationMode) &&
    (images.length || fileContext || documents.length)
  ) {
    setAiChatStatus('生成作品目前使用文字需求，请移除附件后生成，或切回「对话」分析附件。');
    return;
  }
  const userMessage =
    (composerMessage ||
      (images.length ? '请帮我分析这些图片。' : fileContext ? '请分析附件内容。' : '')) +
    fileContext;

  if (!userMessage) {
    return;
  }

  const sendOwner = `${userState.uid}:${userState.token}`;
  const sendVersion = aiChatState.dialogSessionVersion || 0;
  // A pending detail GET cannot replace the turn about to be sent.
  aiChatState.dialogRequestId = (aiChatState.dialogRequestId || 0) + 1;
  aiChatState.requestedDid = '';
  window.freeBbsUiState?.set(aiChatThread, 'ready');
  const sendGeneration = aiChatState.dialogRequestId;
  const sendMessages = aiChatState.messages;
  let sendDid = aiChatState.currentDid;
  const isCurrent = () =>
    sendOwner === `${userState.uid}:${userState.token}` &&
    sendVersion === (aiChatState.dialogSessionVersion || 0) &&
    sendGeneration === aiChatState.dialogRequestId &&
    sendDid === aiChatState.currentDid &&
    sendMessages === aiChatState.messages &&
    !aiChatState.dialogSessionStale;
  aiChatState.isSending = true;
  window.FreeBbsMaxImages?.setBusy(true);
  window.FreeBbsMaxFiles?.setBusy(true);
  aiChatInput.value = '';
  resizeAiChatInput();
  aiChatInput.disabled = true;
  if (aiChatSend) {
    aiChatSend.disabled = true;
  }
  const previousAttempt = aiChatState.pendingSend;
  const retrying =
    previousAttempt &&
    (previousAttempt.artifactMode || 'chat') === generationMode &&
    aiChatState.messages.at(-1) === previousAttempt.message &&
    previousAttempt.message.content === userMessage &&
    JSON.stringify(previousAttempt.message.images || []) === JSON.stringify(images) &&
    JSON.stringify(previousAttempt.message.filePages || []) === JSON.stringify(filePages) &&
    JSON.stringify(previousAttempt.message.documents || []) === JSON.stringify(documents);
  if (retrying) {
    // Re-render the stored user turn and discard the previous error placeholder.
    renderAiChatThread();
  } else {
    const requestPayload = {
      ...buildAiChatPayload(userMessage),
      vision_images: [...images, ...filePages],
      documents: documents.length
        ? documents
        : aiChatState.messages.findLast(
            (message) => message.role === 'user' && message.documents?.length,
          )?.documents || [],
    };
    const message = {
      role: 'user',
      content: userMessage,
      ...(images.length ? { images } : {}),
      ...(filePages.length ? { filePages } : {}),
      ...(documents.length ? { documents } : {}),
    };
    aiChatState.messages.push(message);
    aiChatState.pendingSend = {
      message,
      requestPayload,
      artifactMode: generationMode,
    };
    const userArticle = appendAiChatMessage('user', userMessage);
    window.FreeBbsMaxImages?.show(userArticle?.querySelector('.aichat-bubble'), images);
    window.FreeBbsFilePreview?.mount(
      userArticle?.querySelector('.aichat-bubble'),
      window.FreeBbsFilePreview.split(userMessage).files,
      filePages,
      documents,
    );
  }
  const assistantArticle = appendAiChatMessage('assistant', '');
  let imageGeneration = Boolean(window.FreeBbsMaxImageResults?.isRequest(userMessage));
  startAiChatThinkingStatus();
  setAiChatThinkingBubble(assistantArticle, 'Max 正在思考......', { imageGeneration });
  if (imageGeneration) setAiChatStatus('正在生成图片…');
  const bubbleTimer = window.setTimeout(
    () => {
      if (!isCurrent()) return;
      setAiChatThinkingBubble(assistantArticle, 'Max 正在输入......', { imageGeneration });
    },
    1000 + Math.floor(Math.random() * 4001),
  );
  try {
    const { requestPayload } = aiChatState.pendingSend;
    const saving = saveAiDialog({ throwOnError: true });
    sendDid = aiChatState.currentDid;
    await saving;
    if (!isCurrent()) return;
    requestPayload.did = aiChatState.currentDid || '';
    let artifactMode = aiChatState.pendingSend.artifactMode || 'chat';
    if (artifactMode === 'auto') {
      // Attachments stay in the normal multimodal conversation until generators
      // support them; never silently discard a user's files.
      artifactMode = 'chat';
      if (!images.length && !fileContext && !documents.length) {
        setAiChatStatus('Max 正在选择回答方式…');
        const intent = await callApi('/ai/creation-intent', {
          method: 'POST',
          body: JSON.stringify({
            prompt: userMessage,
            previousKind: aiChatState.messages.findLast((message) => message.artifact)?.artifact
              .kind,
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (!isCurrent()) return;
        artifactMode = ['circuit', 'tool'].includes(intent.mode) ? intent.mode : 'chat';
      }
    }
    if (!isCurrent()) return;
    const rawResult =
      artifactMode !== 'chat'
        ? await window.FreeBbsMaxArtifacts.generate({
            kind: artifactMode,
            prompt: userMessage,
            article: assistantArticle,
            previous: aiChatState.messages.findLast(
              (message) => message.artifact?.kind === artifactMode,
            )?.artifact,
            onReasoning: (progress) => {
              if (isCurrent()) window.FreeBbsReasoning.update(assistantArticle, progress);
            },
            onStatus: (message) => {
              if (!isCurrent()) return;
              window.clearTimeout(bubbleTimer);
              setAiChatStatus(message);
            },
          })
        : await requestMaxNavigation(
            requestPayload,
            (progress) => {
              if (!isCurrent()) return;
              window.FreeBbsReasoning.update(assistantArticle, progress);
            },
            (message, phase) => {
              if (!isCurrent()) return;
              window.clearTimeout(bubbleTimer);
              imageGeneration ||= Boolean(window.FreeBbsMaxImageResults?.isGenerationPhase(phase));
              setAiChatThinkingBubble(assistantArticle, message, { imageGeneration });
              setAiChatStatus(imageGeneration ? '正在生成图片…' : message);
            },
            { isCurrent },
          );
    if (!isCurrent()) return;
    window.FreeBbsReasoning.finish(assistantArticle);
    const result = await addMentionedCourseMapRoute(rawResult, userMessage);
    if (!isCurrent()) return;
    window.clearTimeout(bubbleTimer);
    let assistantContent = String(result.answer || '').trim() || 'Max 暂时没有生成回答。';
    const replyModel =
      typeof result.model === 'string' && /^[A-Za-z0-9_./:+-]{1,120}$/.test(result.model)
        ? result.model
        : '未返回模型信息';
    assistantContent += `\n\n---\n\n回复模型：${replyModel}`;
    updateAiChatMessage(assistantArticle, assistantContent);
    window.FreeBbsMaxArtifacts?.mount(assistantArticle, result.artifact);
    window.FreeBbsMaxImageResults?.finish(assistantArticle, result);
    const navigation = createAiNavigationSnapshot(result);
    const rag = createAiRagSnapshot(result);
    renderMaxNavigationRoutes(assistantArticle, navigation);
    renderMaxSubagentResult(assistantArticle, result);
    if (result.subagent?.status === 'pending') pollInfoJob(assistantArticle, result);
    aiChatState.messages.push({
      role: 'assistant',
      content: assistantContent,
      navigation,
      rag,
      ...(result.artifact ? { artifact: result.artifact } : {}),
    });
    aiChatState.pendingSend = null;
    window.FreeBbsMaxImages?.clear();
    window.FreeBbsMaxFiles?.clear();
    stopAiChatThinkingStatus();
    await saveAiDialog();
    if (!isCurrent()) return;
    if (result.background_task_id) {
      await acknowledgeAiBackgroundTask(result.background_task_id).catch(() => {});
      if (!isCurrent()) return;
      rememberMaxBackgroundTask('');
    }
  } catch (error) {
    window.clearTimeout(bubbleTimer);
    if (!isCurrent()) return;
    window.FreeBbsReasoning?.finish(assistantArticle, { stopped: true });
    updateAiChatMessage(assistantArticle, `请求失败：${error.message}`);
    aiChatInput.value = composerMessage;
    resizeAiChatInput();
    stopAiChatThinkingStatus(error.message);
  } finally {
    window.clearTimeout(bubbleTimer);
    if (isCurrent()) {
      aiChatState.isSending = false;
      window.FreeBbsMaxImages?.setBusy(false);
      window.FreeBbsMaxFiles?.setBusy(false);
      aiChatInput.disabled = false;
      if (aiChatSend) {
        aiChatSend.disabled = false;
      }
      aiChatInput.focus();
    }
  }
}

function initializeAiChatPage() {
  if (!isAiChatPage()) {
    return;
  }

  const prompt = new URLSearchParams(window.location.search).get('prompt')?.trim();
  if (aiChatInput && prompt && !aiChatInput.value) {
    aiChatInput.value = prompt.slice(0, 2000);
  }

  aiChatInput?.addEventListener('input', resizeAiChatInput);
  aiChatInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      aiChatForm?.requestSubmit();
    }
  });
  aiChatForm?.addEventListener('submit', handleAiChatSubmit);
  aiChatNewDialog?.addEventListener('click', startNewAiDialog);
  aiChatDialogToggle?.addEventListener('click', () => {
    setAiDialogsOpen(!aiChatShell?.classList.contains('is-dialogs-open'));
  });
  aiChatDialogClose?.addEventListener('click', () =>
    setAiDialogsOpen(false, { restoreFocus: true }),
  );
  aiChatDialogBackdrop?.addEventListener('click', () =>
    setAiDialogsOpen(false, { restoreFocus: true }),
  );
  aiChatDialogList?.addEventListener('click', handleAiDialogListClick);
  aiChatStatus?.addEventListener('click', handleAiDialogDetailRetry);
  aiChatDrawerMedia.addEventListener('change', (event) => {
    if (!event.matches) {
      setAiDialogsOpen(false);
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && aiChatShell?.classList.contains('is-dialogs-open')) {
      setAiDialogsOpen(false, { restoreFocus: true });
    }
  });
  window.addEventListener('popstate', () => {
    const did = getAiDialogIdFromUrl();
    if (did) {
      invalidateAiDialogDetail();
      loadAiDialog(did, { updateUrl: false });
    } else {
      invalidateAiDialogDetail();
      aiChatState.currentDid = '';
      aiChatState.messages = [];
      aiChatState.pendingSend = null;
      renderAiChatThread();
      renderAiDialogList();
    }
  });
  window.addEventListener('pagehide', () => {
    leaveAiBackgroundTask(aiChatState.backgroundTaskId);
  });
  document.addEventListener('visibilitychange', () => {
    if (!aiChatState.backgroundTaskId) return;
    if (document.hidden) leaveAiBackgroundTask(aiChatState.backgroundTaskId);
    else setAiBackgroundTaskPresence(aiChatState.backgroundTaskId, true).catch(() => {});
  });
  renderAiChatThread();
  loadAiDialogs().then(() => resumeMaxBackgroundTask());
  resizeAiChatInput();
}

function setDiscussionDetailView(isDetailView) {
  discussionLayout?.classList.toggle('is-detail-view', Boolean(isDetailView));
  document.body.classList.toggle('post-reading', Boolean(isDetailView));
  if (!isDetailView) window.FreeBbsPostReader?.close();
}

function getDiscussionCommentDraftKey(postId, parentCommentId = 0) {
  return JSON.stringify([String(postId || ''), Number(parentCommentId || 0)]);
}

function getDiscussionCommentDraft(postId, parentCommentId = 0) {
  return discussionCommentDrafts.get(getDiscussionCommentDraftKey(postId, parentCommentId)) || '';
}

function rememberDiscussionCommentDraft(postId, parentCommentId, value) {
  const key = getDiscussionCommentDraftKey(postId, parentCommentId);
  const draft = String(value || '');

  if (!draft.trim()) {
    discussionCommentDrafts.delete(key);
    return;
  }

  // Reinsert existing drafts so the map also acts as a small LRU cache.
  discussionCommentDrafts.delete(key);
  discussionCommentDrafts.set(key, draft);

  while (discussionCommentDrafts.size > DISCUSSION_COMMENT_DRAFT_LIMIT) {
    discussionCommentDrafts.delete(discussionCommentDrafts.keys().next().value);
  }
}

function clearDiscussionCommentDraft(postId, parentCommentId = 0) {
  discussionCommentDrafts.delete(getDiscussionCommentDraftKey(postId, parentCommentId));
}

const discussionMentionSearch = {
  input: null,
  range: null,
  users: [],
  activeIndex: 0,
  timer: 0,
  controller: null,
  sequence: 0,
};

function isDiscussionMentionInput(input) {
  return Boolean(
    input &&
    (input === discussionComposeContent || input.classList?.contains('discussion-comment-input')),
  );
}

function ensureDiscussionMentionPicker() {
  let picker = document.getElementById('discussion-mention-picker');
  if (picker) return picker;
  picker = document.createElement('div');
  picker.id = 'discussion-mention-picker';
  picker.className = 'discussion-mention-picker';
  picker.setAttribute('role', 'listbox');
  picker.setAttribute('aria-label', '搜索并选择要提到的用户');
  picker.hidden = true;
  picker.addEventListener('pointerdown', (event) => event.preventDefault());
  picker.addEventListener('click', (event) => {
    const option = event.target.closest('[data-mention-username]');
    if (option) selectDiscussionMention(option.dataset.mentionUsername);
  });
  document.body.append(picker);
  return picker;
}

function getDiscussionMentionRange(input) {
  const cursor = Number(input?.selectionStart);
  if (!Number.isInteger(cursor)) return null;
  const before = input.value.slice(0, cursor);
  const match = before.match(/(^|[^A-Za-z0-9_@])@([\p{Script=Han}A-Za-z0-9_]*)$/u);
  if (!match) return null;
  return {
    start: cursor - match[2].length - 1,
    end: cursor,
    query: match[2],
  };
}

function positionDiscussionMentionPicker() {
  const picker = document.getElementById('discussion-mention-picker');
  const input = discussionMentionSearch.input;
  if (!picker || picker.hidden || !input?.isConnected) return;
  const rect = input.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop || 0;
  const bottom = top + (viewport?.height || window.innerHeight);
  const viewportWidth = viewport?.width || document.documentElement.clientWidth;
  const width = Math.min(340, Math.max(220, rect.width), viewportWidth - 24);
  const left = Math.min(Math.max(12, rect.left), Math.max(12, viewportWidth - width - 12));
  const roomBelow = bottom - rect.bottom;
  picker.style.maxHeight = `${Math.max(80, Math.min(288, (viewport?.height || window.innerHeight) * 0.48))}px`;
  picker.style.width = `${width}px`;
  picker.style.left = `${left}px`;
  picker.style.top =
    roomBelow >= Math.min(260, picker.offsetHeight + 12)
      ? `${Math.max(top + 6, Math.min(bottom - picker.offsetHeight - 12, rect.bottom + 6))}px`
      : `${Math.max(top + 6, Math.min(bottom - picker.offsetHeight - 12, rect.top - picker.offsetHeight - 6))}px`;
}

function hideDiscussionMentionPicker() {
  window.clearTimeout(discussionMentionSearch.timer);
  discussionMentionSearch.timer = 0;
  discussionMentionSearch.controller?.abort();
  discussionMentionSearch.controller = null;
  const picker = document.getElementById('discussion-mention-picker');
  if (picker) picker.hidden = true;
  if (discussionMentionSearch.input) {
    discussionMentionSearch.input.setAttribute('aria-expanded', 'false');
    discussionMentionSearch.input.removeAttribute('aria-activedescendant');
  }
  discussionMentionSearch.input = null;
  discussionMentionSearch.range = null;
  discussionMentionSearch.users = [];
}

function renderDiscussionMentionPicker(status = '') {
  const picker = ensureDiscussionMentionPicker();
  const users = discussionMentionSearch.users;
  if (!discussionMentionSearch.input) {
    hideDiscussionMentionPicker();
    return;
  }
  const host = discussionMentionSearch.input.closest('dialog[open]') || document.body;
  if (picker.parentElement !== host) host.append(picker);
  picker.innerHTML =
    users
      .map((user, index) => {
        const optionId = `discussion-mention-option-${index}`;
        const goldenNameExpiry = getActiveGoldenNameExpiry(user.goldenName);
        return `
        <button
          id="${optionId}"
          class="discussion-mention-option ${index === discussionMentionSearch.activeIndex ? 'is-active' : ''}"
          type="button"
          role="option"
          aria-selected="${index === discussionMentionSearch.activeIndex}"
          data-mention-username="${escapeHtml(user.username)}"
        >
          <img src="${escapeHtml(getAvatarUrl(user.avatarPath))}" alt="" />
          <span class="${goldenNameExpiry ? 'has-golden-name' : ''}"${goldenNameExpiry ? ` data-golden-name-expires="${goldenNameExpiry}"` : ''}>@${escapeHtml(user.username)}</span>
        </button>`;
      })
      .join('') ||
    `<p class="discussion-mention-status" role="status">${escapeHtml(status || '没有找到用户，继续输入用户名试试')}</p>`;
  picker.hidden = false;
  const input = discussionMentionSearch.input;
  input.setAttribute('aria-controls', picker.id);
  input.setAttribute('aria-haspopup', 'listbox');
  input.setAttribute('aria-expanded', 'true');
  if (users.length)
    input.setAttribute(
      'aria-activedescendant',
      `discussion-mention-option-${discussionMentionSearch.activeIndex}`,
    );
  else input.removeAttribute('aria-activedescendant');
  positionDiscussionMentionPicker();
}

async function searchDiscussionMentions(input, range) {
  discussionMentionSearch.sequence += 1;
  const { sequence } = discussionMentionSearch;
  discussionMentionSearch.controller?.abort();
  const controller = new AbortController();
  discussionMentionSearch.controller = controller;
  try {
    const payload = await callApi(
      `/discussion/users/search?q=${encodeURIComponent(range.query)}&limit=8`,
      { method: 'GET', signal: controller.signal },
    );
    if (
      sequence !== discussionMentionSearch.sequence ||
      input !== discussionMentionSearch.input ||
      getDiscussionMentionRange(input)?.query !== range.query
    )
      return;
    discussionMentionSearch.users = payload.users || [];
    discussionMentionSearch.activeIndex = 0;
    renderDiscussionMentionPicker();
  } catch (error) {
    if (error.name !== 'AbortError' && sequence === discussionMentionSearch.sequence) {
      discussionMentionSearch.users = [];
      renderDiscussionMentionPicker('搜索暂时不可用，请继续输入重试');
    }
  }
}

function handleDiscussionMentionInput(event) {
  const input = event.target;
  if (!isDiscussionMentionInput(input) || event.isComposing || !userState.isLoggedIn) return;
  const range = getDiscussionMentionRange(input);
  if (!range) {
    hideDiscussionMentionPicker();
    return;
  }
  discussionMentionSearch.input = input;
  discussionMentionSearch.range = range;
  discussionMentionSearch.sequence += 1;
  discussionMentionSearch.controller?.abort();
  discussionMentionSearch.users = [];
  renderDiscussionMentionPicker(range.query ? '正在搜索…' : '选择用户，或继续输入用户名搜索…');
  window.clearTimeout(discussionMentionSearch.timer);
  discussionMentionSearch.timer = window.setTimeout(
    () => searchDiscussionMentions(input, range),
    180,
  );
}

function selectDiscussionMention(username) {
  const input = discussionMentionSearch.input;
  const range = discussionMentionSearch.range;
  if (!input || !range || !username) return;
  const replacement = `@${username} `;
  input.setRangeText(replacement, range.start, range.end, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  hideDiscussionMentionPicker();
  input.focus();
}

function handleDiscussionMentionKeydown(event) {
  if (event.isComposing || event.target !== discussionMentionSearch.input) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    hideDiscussionMentionPicker();
    return;
  }
  if (!discussionMentionSearch.users.length) return;
  if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'Enter' || event.key === 'Tab') {
    selectDiscussionMention(
      discussionMentionSearch.users[discussionMentionSearch.activeIndex]?.username,
    );
    return;
  }
  const count = discussionMentionSearch.users.length;
  discussionMentionSearch.activeIndex =
    (discussionMentionSearch.activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
  renderDiscussionMentionPicker();
}

function renderDiscussionCommentComposerFields({
  postId,
  parentCommentId = 0,
  rows = 4,
  placeholder,
  ariaLabel,
  inputId = '',
}) {
  const previewId = parentCommentId
    ? `discussion-comment-preview-${Number(parentCommentId)}`
    : 'discussion-comment-preview';
  const draft = getDiscussionCommentDraft(postId, parentCommentId);

  return `
    <div class="discussion-comment-editor">
      <textarea
        class="discussion-comment-input"
        ${inputId ? `id="${escapeHtml(inputId)}"` : ''}
        rows="${Number(rows)}"
        maxlength="5000"
        placeholder="${escapeHtml(placeholder)}"
        aria-label="${escapeHtml(ariaLabel)}"
        aria-controls="${previewId}"
        required
      >${escapeHtml(draft)}</textarea>
      <section class="discussion-comment-preview is-empty" data-comment-preview aria-label="Markdown 实时预览">
        <div class="discussion-comment-preview-head" aria-hidden="true">
          <strong>实时预览</strong>
          <span>Markdown</span>
        </div>
        <div
          class="discussion-comment-preview-body discussion-markdown-body is-empty"
          id="${previewId}"
          data-comment-preview-body
        >
          <p class="discussion-comment-preview-empty">输入 Markdown 后将在这里预览。</p>
        </div>
      </section>
    </div>
  `;
}

function getDiscussionCommentFormContext(inputOrForm) {
  const form = inputOrForm?.closest?.('.discussion-comment-form');

  if (!form) {
    return null;
  }

  return {
    form,
    input: form.querySelector('.discussion-comment-input'),
    parentCommentId: Number(form.dataset.parentCommentId || 0),
    postId: String(
      form.dataset.postId || discussionDetail?.dataset.postId || discussionState.activePostId || '',
    ),
  };
}

function updateDiscussionCommentPreview(form) {
  const context = getDiscussionCommentFormContext(form);
  const preview = context?.form.querySelector('[data-comment-preview]');
  const previewBody = context?.form.querySelector('[data-comment-preview-body]');

  if (!context?.input || !preview || !previewBody) {
    return;
  }

  const markdown = context.input.value;
  const isEmpty = !markdown.trim();
  preview.classList.toggle('is-empty', isEmpty);
  previewBody.classList.toggle('is-empty', isEmpty);

  if (isEmpty) {
    previewBody.innerHTML =
      '<p class="discussion-comment-preview-empty">输入 Markdown 后将在这里预览。</p>';
    return;
  }

  previewBody.innerHTML = renderMarkdownContent(markdown);
  enhanceMarkdownContent(previewBody, {
    interactiveCodeControls: false,
  });
}

function initializeDiscussionCommentComposer(form) {
  const context = getDiscussionCommentFormContext(form);

  if (!context?.input) {
    return;
  }

  rememberDiscussionCommentDraft(context.postId, context.parentCommentId, context.input.value);
  updateDiscussionCommentPreview(context.form);
}

function scheduleDiscussionCommentPreview(input, delay = DISCUSSION_COMMENT_PREVIEW_DELAY_MS) {
  const context = getDiscussionCommentFormContext(input);

  if (!context?.input) {
    return;
  }

  rememberDiscussionCommentDraft(context.postId, context.parentCommentId, context.input.value);

  const pendingTimer = discussionCommentPreviewTimers.get(context.input);
  if (pendingTimer) {
    window.clearTimeout(pendingTimer);
  }

  const timer = window.setTimeout(() => {
    discussionCommentPreviewTimers.delete(context.input);

    if (context.input.isConnected) {
      updateDiscussionCommentPreview(context.form);
    }
  }, delay);
  discussionCommentPreviewTimers.set(context.input, timer);
}

function clearDiscussionCommentComposer(form) {
  const context = getDiscussionCommentFormContext(form);

  if (!context?.input) {
    return;
  }

  const pendingTimer = discussionCommentPreviewTimers.get(context.input);
  if (pendingTimer) {
    window.clearTimeout(pendingTimer);
    discussionCommentPreviewTimers.delete(context.input);
  }

  context.input.value = '';
  clearDiscussionCommentDraft(context.postId, context.parentCommentId);
  updateDiscussionCommentPreview(context.form);
}

function handleDiscussionCommentInput(event) {
  const input = event.target.closest?.('.discussion-comment-input');

  if (!input) {
    return;
  }

  const context = getDiscussionCommentFormContext(input);
  if (context) {
    rememberDiscussionCommentDraft(context.postId, context.parentCommentId, context.input.value);
  }

  if (event.isComposing || input.dataset.isComposing === 'true') {
    return;
  }

  scheduleDiscussionCommentPreview(input);
}

function handleDiscussionCommentCompositionStart(event) {
  const input = event.target.closest?.('.discussion-comment-input');
  if (input) {
    input.dataset.isComposing = 'true';
  }
}

function handleDiscussionCommentCompositionEnd(event) {
  const input = event.target.closest?.('.discussion-comment-input');

  if (!input) {
    return;
  }

  delete input.dataset.isComposing;
  // Let the browser commit the final IME value before rendering the preview.
  scheduleDiscussionCommentPreview(input, 0);
}

function getDiscussionCommentById(commentId) {
  return discussionState.comments.find((comment) => String(comment.id) === String(commentId));
}

function getDiscussionCommentAuthorName(comment) {
  return (
    comment?.author?.displayName ||
    comment?.author?.fullName ||
    comment?.author?.username ||
    '这条评论'
  );
}

function getDiscussionReplyThreadKey(rootCommentId) {
  return `${discussionState.activePostId}:${Number(rootCommentId)}`;
}

function getDiscussionRootCommentId(commentId, commentsById = null) {
  const lookup =
    commentsById || new Map(discussionState.comments.map((comment) => [comment.id, comment]));
  let comment = lookup.get(Number(commentId));
  const visited = new Set();
  while (comment?.parentCommentId && !visited.has(comment.id)) {
    visited.add(comment.id);
    const parent = lookup.get(Number(comment.parentCommentId));
    if (!parent) break;
    comment = parent;
  }
  return comment?.id || Number(commentId) || 0;
}

function expandDiscussionReplyThreadForComment(commentId) {
  const lookup = new Map(discussionState.comments.map((comment) => [Number(comment.id), comment]));
  let comment = lookup.get(Number(commentId));
  const visited = new Set();
  while (comment && !visited.has(Number(comment.id))) {
    visited.add(Number(comment.id));
    const key = getDiscussionReplyThreadKey(comment.id);
    discussionState.expandedReplyThreads.add(key);
    discussionState.collapsedReplyThreads.delete(key);
    comment = lookup.get(Number(comment.parentCommentId));
  }
}

function discussionBranchExpanded(comment) {
  const key = getDiscussionReplyThreadKey(comment.id);
  return comment.parentCommentId
    ? !discussionState.collapsedReplyThreads.has(key)
    : discussionState.expandedReplyThreads.has(key);
}

function updateDiscussionThreadVisibility() {
  const lookup = new Map(discussionState.comments.map((comment) => [Number(comment.id), comment]));
  const list = document.getElementById('discussion-comment-list');
  if (!list) return;
  list.querySelectorAll('.discussion-comment[data-comment-id]').forEach((article) => {
    const ancestors = new Set();
    let parent = lookup.get(Number(article.dataset.parentCommentId));
    let hidden = false;
    while (parent && !ancestors.has(Number(parent.id))) {
      ancestors.add(Number(parent.id));
      if (!discussionBranchExpanded(parent)) hidden = true;
      parent = lookup.get(Number(parent.parentCommentId));
    }
    article.hidden = hidden;
  });
  list.querySelectorAll('button[data-action="toggle-comment-thread"]').forEach((button) => {
    const comment = lookup.get(Number(button.dataset.threadRoot));
    if (!comment) return;
    const expanded = discussionBranchExpanded(comment);
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute(
      'aria-label',
      `${expanded ? '收起' : '展开'}${getDiscussionCommentAuthorName(comment)}这条评论的 ${button.dataset.replyCount || ''} 条回复`,
    );
    const label = button.querySelector('.discussion-thread-count');
    if (label) label.textContent = expanded ? '' : `${button.dataset.replyCount} 条回复`;
    button.title = `${expanded ? '收起' : '展开'}这条评论的回复`;
  });
  list.querySelectorAll('[data-comment-thread-root]').forEach((thread) => {
    const comment = lookup.get(Number(thread.dataset.commentThreadRoot));
    thread.dataset.threadExpanded = String(Boolean(comment && discussionBranchExpanded(comment)));
  });
  window.FreeBbsDiscussionThreads?.schedule();
}

window.addEventListener('hashchange', () => {
  const id = /^#comment-(\d+)$/.exec(window.location.hash)?.[1];
  const list = document.getElementById('discussion-comment-list');
  if (!id || !list || !getDiscussionCommentById(Number(id))) return;
  delete list.dataset.scrolledAnchor;
  renderDiscussionComments();
});

function renderDiscussionReplyForm(postId, commentId, authorName) {
  return `
    <form
      class="discussion-comment-form discussion-reply-form"
      data-post-id="${escapeHtml(postId)}"
      data-parent-comment-id="${Number(commentId)}"
    >
      ${renderDiscussionCommentComposerFields({
        postId,
        parentCommentId: commentId,
        rows: 3,
        placeholder: `回复 ${authorName}，支持 Markdown 和 KaTeX`,
        ariaLabel: `回复 ${authorName}`,
      })}
      <div class="discussion-compose-actions">
        <p class="discussion-message discussion-comment-message" role="status" aria-live="polite"></p>
        <button class="auth-submit discussion-submit" type="submit">发布回复</button>
      </div>
    </form>
  `;
}

function mountDiscussionReplyForm(slot, postId, commentId, authorName, { focus = false } = {}) {
  slot.innerHTML = renderDiscussionReplyForm(postId, commentId, authorName);
  const form = slot.querySelector('.discussion-reply-form');
  initializeDiscussionCommentComposer(form);

  if (focus) {
    form?.querySelector('.discussion-comment-input')?.focus();
  }
}

function restoreOpenDiscussionReplyComposer() {
  if (discussionState.activePost?.isHidden) return;
  const postId = String(discussionState.activePostId || '');
  const commentId = discussionOpenReplyByPost.get(postId);

  if (!postId || !commentId) {
    return;
  }

  const comment = getDiscussionCommentById(commentId);
  const slot = discussionDetail?.querySelector(`[data-reply-slot="${Number(commentId)}"]`);

  if (!comment || !slot) {
    discussionOpenReplyByPost.delete(postId);
    return;
  }

  mountDiscussionReplyForm(slot, postId, commentId, getDiscussionCommentAuthorName(comment));
}

function renderDiscussionComments() {
  const list = document.getElementById('discussion-comment-list');

  if (!list) {
    return;
  }

  if (discussionState.commentsStatus === 'error') {
    window.freeBbsUiState.render(list, {
      kind: 'error',
      message: '评论暂时无法加载。',
      action: { label: '重新加载', key: 'retry-comments' },
    });
    return;
  }

  if (!discussionState.comments.length) {
    const loading = discussionState.commentsStatus === 'loading';
    window.freeBbsUiState.render(list, {
      kind: loading ? 'loading' : 'empty',
      message: loading ? '正在加载评论…' : '还没有评论。',
    });
    return;
  }

  window.freeBbsUiState.set(list, 'ready');
  const commentsByParent = new Map();
  const commentsById = new Map();
  discussionState.comments.forEach((comment) => {
    const parentId = comment.parentCommentId || 0;
    commentsByParent.set(parentId, [...(commentsByParent.get(parentId) || []), comment]);
    commentsById.set(comment.id, comment);
  });

  const commentAnchor = window.location.hash;
  const anchoredCommentId = /^#comment-(\d+)$/.exec(commentAnchor)?.[1];
  if (anchoredCommentId && list.dataset.scrolledAnchor !== commentAnchor)
    expandDiscussionReplyThreadForComment(anchoredCommentId);

  const descendantIds = (id, visited = new Set()) => {
    if (visited.has(id)) return [];
    visited.add(id);
    return (commentsByParent.get(id) || []).flatMap((child) => [
      child.id,
      ...descendantIds(child.id, visited),
    ]);
  };
  const branchToggle = (comment) => {
    const ids = descendantIds(comment.id);
    if (!ids.length) return '';
    const expanded = discussionBranchExpanded(comment);
    return `<button class="discussion-comment-thread-toggle" type="button" data-action="toggle-comment-thread" data-thread-root="${Number(comment.id)}" data-reply-count="${ids.length}" aria-expanded="${expanded}" aria-controls="${ids.map((id) => `comment-${Number(id)}`).join(' ')}"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M6 10h8"/><path class="discussion-thread-plus" d="M10 6v8"/></svg><span class="discussion-thread-count">${expanded ? '' : `${ids.length} 条回复`}</span></button>`;
  };

  const renderComment = (comment, depth = 0, { hidden = false } = {}) => {
    const displayDepth = Math.min(depth, 4);
    const parentComment = depth > 0 ? getDiscussionCommentById(comment.parentCommentId) : null;
    const parentAuthorName = parentComment?.author
      ? `@${getDiscussionCommentAuthorName(parentComment)}`
      : '上一条评论';
    const replyContext = parentComment
      ? `<a class="discussion-comment-parent" href="#comment-${Number(parentComment.id)}" aria-label="查看所回复的评论"><span>回复</span><strong>${escapeHtml(parentAuthorName)}</strong></a>`
      : '';

    const current = `
    <article id="comment-${comment.id}" class="discussion-comment ${depth > 0 ? 'discussion-comment-reply' : ''}" data-comment-id="${comment.id}" data-parent-comment-id="${Number(comment.parentCommentId || 0)}" data-comment-depth="${displayDepth}" style="--comment-depth: ${displayDepth}" ${hidden ? 'hidden' : ''} ${!comment.isDeleted ? window.FreeBbsPostLaser?.attributes(comment.laser, comment.author?.id) || '' : ''}>
      ${branchToggle(comment)}
      ${renderAuthorProfileLink(comment.author, 'discussion-comment-author-link', true)}
      <div class="discussion-comment-body">
        <div class="discussion-comment-meta">
          ${renderAuthorProfileLink(comment.author, 'discussion-author-link')}
          <span>${escapeHtml(formatDateTime(comment.createdAt))}</span>
          ${comment.isFeatured && !comment.isDeleted ? '<span class="discussion-feature-badge">精华回帖</span>' : ''}
        </div>
        ${replyContext}
        <div class="discussion-comment-content discussion-markdown-body">${renderMarkdownContent(comment.contentMarkdown)}</div>
        <div class="discussion-comment-tools">
          ${
            comment.isDeleted ||
            discussionState.activePost?.isDeleted ||
            discussionState.activePost?.isHidden
              ? ''
              : `<div class="discussion-comment-actions">
            <button class="discussion-comment-action ${comment.likedByMe ? 'is-active' : ''}" type="button" data-action="like-comment" data-comment-id="${comment.id}" aria-pressed="${Boolean(comment.likedByMe)}" aria-label="${comment.likedByMe ? '取消点赞评论' : '点赞评论'}" ${discussionState.commentActionsPending?.has(comment.id) ? 'disabled' : ''}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M7 10v11H3V10Zm0 0 5-8c3 0 3 3 1 7h7l-2 12H7"/></svg><span>${Number(comment.likeCount || 0)}</span>
            </button>
            <button class="discussion-comment-reply-button" type="button" data-action="reply-comment" data-comment-id="${comment.id}" data-author-name="${escapeHtml(comment.author?.displayName || comment.author?.username || '匿名用户')}">回复</button>
            ${comment.canDelete ? `<button class="discussion-comment-action" type="button" data-action="delete-comment" data-comment-id="${comment.id}">删除</button>` : ''}
            ${comment.canFeature ? `<button class="discussion-comment-action" type="button" data-action="feature-comment" data-featured="${comment.isFeatured ? '1' : '0'}" data-comment-id="${comment.id}">${comment.isFeatured ? '取消精华' : '设为精华'}</button>` : ''}
          </div>`
          }
        </div>
        <div class="discussion-comment-reply-slot" data-reply-slot="${comment.id}"></div>
      </div>
    </article>
  `;

    return current;
  };

  const flattenReplies = (parentId, depth = 1, visited = new Set()) =>
    (commentsByParent.get(parentId) || []).flatMap((reply) => {
      if (visited.has(reply.id)) return [];
      visited.add(reply.id);
      return [{ comment: reply, depth }, ...flattenReplies(reply.id, depth + 1, visited)];
    });

  const renderThread = (rootComment) => {
    const replies = flattenReplies(rootComment.id);
    if (!replies.length) return renderComment(rootComment);
    const threadKey = getDiscussionReplyThreadKey(rootComment.id);
    const expanded = discussionState.expandedReplyThreads.has(threadKey);
    const replyMarkup = replies
      .map(({ comment, depth }) => renderComment(comment, depth, { hidden: !expanded }))
      .join('');
    return `<div class="discussion-thread-group">${renderComment(rootComment)}<div id="comment-thread-${Number(rootComment.id)}" class="discussion-comment-replies" data-comment-thread-root="${Number(rootComment.id)}" data-thread-expanded="${expanded}">${replyMarkup}</div></div>`;
  };

  list.innerHTML = (commentsByParent.get(0) || []).map((comment) => renderThread(comment)).join('');
  updateDiscussionThreadVisibility();

  list
    .querySelectorAll('.discussion-comment-content')
    .forEach((node) => enhanceMarkdownContent(node));
  list
    .querySelectorAll('.discussion-comment')
    .forEach((article) => window.FreeBbsMaxImageResults?.decorate(article));
  restoreOpenDiscussionReplyComposer();
  window.FreeBbsDiscussionThreads?.refresh(list);
  if (/^#comment-\d+$/.test(commentAnchor) && list.dataset.scrolledAnchor !== commentAnchor) {
    const target = document.getElementById(commentAnchor.slice(1));
    if (target) {
      target.scrollIntoView({ block: 'center' });
      list.dataset.scrolledAnchor = commentAnchor;
    }
  }
}

function renderDiscussionDetail(post) {
  if (!discussionDetail) {
    return;
  }

  if (!post) {
    setDiscussionDetailView(false);
    discussionDetail.classList.add('hidden');
    discussionDetail.innerHTML = '';
    delete discussionDetail.dataset.laserExpires;
    discussionDetail.classList.remove('has-laser-glow');
    discussionState.activePost = null;
    discussionState.comments = [];
    return;
  }

  setDiscussionDetailView(true);
  discussionDetail.classList.remove('hidden');
  discussionDetail.dataset.postId = String(post.id);
  discussionState.activePost = post;
  delete discussionDetail.dataset.laserExpires;
  discussionDetail.classList.remove('has-laser-glow');
  discussionDetail.innerHTML = `
    <div class="discussion-post-surface" ${!post.isDeleted ? window.FreeBbsPostLaser?.attributes(post.laser, post.author?.id) || '' : ''}>
    <header class="discussion-detail-head">
      ${post.isDeleted ? '<p class="discussion-deleted-notice"><strong>已删除</strong> · 以下为原始内容，仅管理员可见</p>' : ''}
      <div class="discussion-detail-toolbar">
        <button class="discussion-detail-back" type="button" data-action="close-detail">
          <img class="discussion-action-icon" src="/assets/icons/return.svg" alt="" aria-hidden="true" />
          <span>返回帖子</span>
        </button>
        ${
          post.canPin || post.canFeature || post.canDelete || post.canHide || userState.isAdmin
            ? `
          <details class="post-manage-menu"><summary aria-label="帖子管理">•••</summary><div class="discussion-moderator-actions">
            ${userState.isAdmin && !post.isDeleted ? `<button type="button" class="discussion-visibility-button" data-action="reward-post-author" data-post-id="${escapeHtml(post.id)}">奖励作者</button>` : ''}
            ${!post.isDeleted && (post.canHide || userState.isAdmin) ? `<label class="discussion-option"><input type="checkbox" data-action="toggle-login-required" data-post-id="${escapeHtml(post.id)}" ${post.loginRequired ? 'checked' : ''} />登录后可见</label>` : ''}
            ${post.canHide ? `<button class="discussion-visibility-button" type="button" data-action="toggle-visibility" data-post-id="${escapeHtml(post.id)}" data-hidden="${post.isHidden ? '1' : '0'}">${post.isHidden ? '恢复公开' : '隐藏帖子'}</button>` : ''}
            ${post.canPin ? `<button class="discussion-detail-pin ${post.isPinned ? 'is-active' : ''}" type="button" data-action="toggle-pin" data-post-id="${escapeHtml(post.id)}" data-pinned="${post.isPinned ? '1' : '0'}"><img class="discussion-action-icon" src="/assets/icons/top.svg" alt="" aria-hidden="true" /><span>${post.isPinned ? '取消置顶' : '置顶文章'}</span></button>` : ''}
            ${post.canFeature ? `<button class="discussion-detail-feature ${post.isFeatured ? 'is-active' : ''}" type="button" data-action="toggle-feature" data-post-id="${escapeHtml(post.id)}" data-featured="${post.isFeatured ? '1' : '0'}"><img class="discussion-action-icon" src="/assets/icons/star.svg" alt="" aria-hidden="true" /><span>${post.isFeatured ? '取消精华' : '加精华'}</span></button>` : ''}
            ${post.canDelete ? `<button class="discussion-detail-delete" type="button" data-action="delete-post" data-post-id="${escapeHtml(post.id)}"><img class="discussion-action-icon" src="/assets/icons/trash.svg" alt="" aria-hidden="true" /><span>删除帖子</span></button>` : ''}
          </div></details>
        `
            : ''
        }
      </div>
      <h2 id="discussion-detail-title" tabindex="-1">${escapeHtml(post.title)}</h2>
      ${post.isHidden ? '<p class="discussion-privacy-note" role="status">已隐藏 · 仅自己可见。恢复公开后可继续评论与回应。</p>' : ''}
      <div class="discussion-detail-meta">
        <span class="post-author-avatar">${renderAuthorProfileLink(post.author, 'discussion-author-link', true)}</span>
        <span class="discussion-detail-board">#${escapeHtml(post.board.name)}</span>
        ${renderAuthorProfileLink(post.author, 'discussion-author-link')}
        ${post.isAnonymous && userState.isAdmin ? '<button class="discussion-comment-action" type="button" data-action="inspect-anonymous-author">查询发帖人（管理）</button><span id="discussion-anonymous-author-result" role="status"></span>' : ''}
        <span class="discussion-detail-time">${escapeHtml(formatDateTime(post.createdAt))}</span>
        <div class="discussion-detail-reactions">
          ${renderDiscussionReactionButton(post, 'smile')}
          ${renderDiscussionReactionButton(post, 'light')}
          ${renderDiscussionReactionButton(post, 'fireworks')}
        <span class="discussion-comment-count" title="评论">
          <img src="/assets/icons/chats.svg" alt="" aria-hidden="true" />
          <strong>${post.commentCount || 0}</strong>
        </span>
        </div>
      </div>
    </header>
    <div class="discussion-markdown-body" id="discussion-markdown-body">${renderMarkdownContent(post.contentMarkdown)}</div>
    </div>
    <section class="discussion-comments" aria-label="评论">
      <div class="discussion-comments-head">
        <h3>评论</h3><p id="discussion-comment-action-status" role="status" aria-live="polite"></p>
      </div>
      <form
        class="discussion-comment-form ${post.isDeleted ? 'hidden' : ''}"
        id="discussion-comment-form"
        ${post.isHidden ? 'hidden' : ''}
        data-post-id="${escapeHtml(post.id)}"
        data-parent-comment-id=""
      >
        ${renderDiscussionCommentComposerFields({
          postId: post.id,
          rows: 4,
          placeholder: '写评论，或 @max 请教问题（可读取本站电路链接）',
          ariaLabel: '评论内容',
          inputId: 'discussion-comment-input',
        })}
        <div class="discussion-compose-actions">
          <p class="discussion-message discussion-comment-message" id="discussion-comment-message" role="status" aria-live="polite"></p>
          <button class="auth-submit discussion-submit" type="submit">发表评论</button>
        </div>
      </form>
      <div class="discussion-comment-list" id="discussion-comment-list">
        <p class="discussion-stats-muted">正在加载评论...</p>
      </div>
    </section>
  `;

  const markdownBody = document.getElementById('discussion-markdown-body');
  enhanceMarkdownContent(markdownBody);
  window.FreeBbsMaxImageResults?.decorate(discussionDetail);
  initializeDiscussionCommentComposer(document.getElementById('discussion-comment-form'));
  window.FreeBbsPostReader?.mount(discussionDetail, post);
  loadDiscussionComments(post.id);
}

function renderDiscussionComposerState() {
  if (!discussionCreateToggle || !discussionComposeForm) {
    return;
  }

  if (userState.isLoggedIn) {
    discussionCreateToggle.textContent = discussionState.isFallback ? '重试发布' : '发布帖子';
    discussionCreateToggle.disabled = false;
    return;
  }

  discussionCreateToggle.textContent = '登录后发帖';
  discussionCreateToggle.disabled = false;
  if (!discussionComposeForm.dataset.circuitHandoff) {
    discussionComposeForm.classList.add('hidden');
  }
}

async function loadHomeDiscussionPosts(mode = homeDashboardState.feedMode, { force = false } = {}) {
  if (!homeDiscussionList) {
    return;
  }

  const normalizedMode = ['latest', 'hot'].includes(mode) ? mode : 'balanced';
  const modeLabel = { balanced: '综合动态', hot: '热帖', latest: '最新帖' }[normalizedMode];
  homeDashboardState.feedMode = normalizedMode;
  updateHomeFeedToggle();

  const cachedPosts = homeDashboardState.feedCache.get(normalizedMode);
  if (cachedPosts && !force) {
    renderHomeDiscussionPosts(cachedPosts, normalizedMode);
    homeDiscussionList.setAttribute('aria-busy', 'false');
    setHomeFeedStatus(`已显示${modeLabel}，可上下滚动查看`);
    return;
  }

  const requestId = homeDashboardState.feedRequestId + 1;
  homeDashboardState.feedRequestId = requestId;
  homeFeedToggle.disabled = true;
  renderHomeFeedLoading();
  setHomeFeedStatus(`正在加载${modeLabel}…`);

  try {
    const query = new URLSearchParams({
      board: 'all',
      limit: '24',
      sort: normalizedMode,
    });
    const payload = await callApi(`/discussion/posts?${query.toString()}`, {
      method: 'GET',
    });

    if (requestId !== homeDashboardState.feedRequestId) {
      return;
    }

    const posts = payload.posts || [];
    homeDashboardState.feedCache.set(normalizedMode, posts);
    renderHomeDiscussionPosts(posts, normalizedMode);
    setHomeFeedStatus(`已显示 ${posts.length} 条${modeLabel}，可上下滚动查看`);
  } catch {
    if (requestId === homeDashboardState.feedRequestId) {
      renderHomeDiscussionError();
      setHomeFeedStatus('帖子加载失败');
    }
  } finally {
    if (requestId === homeDashboardState.feedRequestId) {
      homeDiscussionList.setAttribute('aria-busy', 'false');
      homeFeedToggle.disabled = false;
    }
  }
}

function renderHomeBoardLoading() {
  if (!homeBoardActivity) {
    return;
  }

  homeBoardActivity.innerHTML = Array.from(
    { length: 5 },
    () => `
      <div class="home-board-loading-item" aria-hidden="true">
        <span class="home-loading-title"></span>
        <span class="home-loading-meta"></span>
      </div>
    `,
  ).join('');
}

async function loadHomeBoardActivity() {
  if (!homeBoardActivity || homeBoardActivity.dataset.loading === 'true') {
    return;
  }

  homeBoardActivity.dataset.loading = 'true';
  window.freeBbsUiState.set(homeBoardActivity, 'loading');
  renderHomeBoardLoading();
  if (homeBoardStatus) {
    homeBoardStatus.textContent = '正在加载分区互动数据…';
  }

  try {
    const payload = await callApi('/discussion/stats', {
      method: 'GET',
    });
    const boards = payload.boards || [];
    renderHomeBoardActivity(boards);
    homeBoardActivity.dataset.loaded = 'true';
    if (homeBoardStatus) {
      homeBoardStatus.textContent = `已加载 ${boards.length} 个分区的互动数据`;
    }
  } catch {
    window.freeBbsUiState.render(homeBoardActivity, {
      kind: 'error',
      message: '分区互动暂时无法加载。',
      action: { label: '重新加载', key: 'retry-home-boards' },
    });
    if (homeBoardStatus) {
      homeBoardStatus.textContent = '分区互动数据加载失败';
    }
  } finally {
    homeBoardActivity.setAttribute('aria-busy', 'false');
    delete homeBoardActivity.dataset.loading;
  }
}

function loadHomeBoardActivityForViewport(event = homeBoardDesktopMedia) {
  if (event.matches && homeBoardActivity?.dataset.loaded !== 'true') {
    loadHomeBoardActivity();
  }
}

function handleHomeFeedToggleClick() {
  homeDiscussionList.scrollTop = 0;
  loadHomeDiscussionPosts(homeFeedToggle.value);
}

function handleHomeDashboardRetry(event) {
  const button = event.target.closest('button[data-action]');

  if (!button) {
    return;
  }

  if (button.dataset.action === 'retry-home-feed') {
    loadHomeDiscussionPosts(homeDashboardState.feedMode, { force: true });
  } else if (button.dataset.action === 'retry-home-boards') {
    loadHomeBoardActivity();
  } else if (button.dataset.action === 'retry-home-heat') {
    loadHeatLeaderboard();
  }
}

async function loadDiscussionBoards() {
  const requestId = (discussionState.boardsRequestId || 0) + 1;
  discussionState.boardsRequestId = requestId;
  const version = discussionState.sessionVersion;
  window.freeBbsUiState?.set(discussionBoardList, 'loading');
  try {
    const payload = await callApi('/discussion/boards', {
      method: 'GET',
      signal: createDiscussionRequestSignal(),
    });
    if (requestId !== discussionState.boardsRequestId || version !== discussionState.sessionVersion)
      return;
    discussionState.boards = payload.boards || [];
    discussionState.isFallback = false;
  } catch (error) {
    if (requestId !== discussionState.boardsRequestId || version !== discussionState.sessionVersion)
      return;
    // Keep known board metadata on a transient refresh failure. Fallback is only
    // a navigation aid; the API still validates every read and publishing right.
    if (!discussionState.boards.length || (error.status && error.status < 500)) {
      discussionState.boards = FALLBACK_DISCUSSION_BOARDS;
    }
    // Preserve the existing publish preflight: unavailable board metadata never
    // authorizes a write, even when its last successful labels remain visible.
    discussionState.isFallback = true;
    window.freeBbsUiState?.set(discussionBoardList, 'error');
    renderDiscussionBoards();
    renderDiscussionComposeBoards();
    renderDiscussionComposerState();
    return;
  } finally {
    // A session switch invalidates metadata without leaving the old request's
    // busy marker behind; a newer metadata request still owns its own marker.
    if (requestId === discussionState.boardsRequestId && version !== discussionState.sessionVersion)
      window.freeBbsUiState?.set(discussionBoardList, 'ready');
  }

  window.freeBbsUiState?.set(discussionBoardList, 'ready');
  renderDiscussionBoards();
  renderDiscussionComposeBoards();
  renderDiscussionComposerState();
}

async function loadDiscussionComments(postId) {
  if (discussionState.sessionStale) return;
  const version = discussionState.sessionVersion;
  const detailRequest = discussionState.postRequestId;
  const requestId = (discussionState.commentsRequestId || 0) + 1;
  discussionState.commentsRequestId = requestId;
  discussionState.commentsStatus = 'loading';
  if (!discussionState.comments.length) renderDiscussionComments();
  let comments = [];
  let maxProgress = [];
  let status = 'ready';
  try {
    const payload = await callApi(`/discussion/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'GET',
    });
    comments = payload.comments || [];
    maxProgress = payload.maxProgress || [];
  } catch {
    // Fail closed: never retain comments from a previous post or user.
    status = 'error';
  }
  if (
    version !== discussionState.sessionVersion ||
    requestId !== discussionState.commentsRequestId ||
    detailRequest !== discussionState.postRequestId ||
    String(postId) !== String(discussionState.activePostId)
  )
    return;
  discussionState.comments = comments;
  discussionState.commentsStatus = status;
  discussionState.maxProgress = maxProgress;
  renderDiscussionComments();
}

function pollDiscussionCommentsForMax(
  postId,
  triggerCommentId,
  messageNode,
  { imageGeneration = false } = {},
) {
  let attempts = 0;
  let polling = false;
  let finished = false;
  const sessionVersion = discussionState.sessionVersion;
  const startedAt = Date.now();
  const isCurrent = () =>
    sessionVersion === discussionState.sessionVersion &&
    String(postId) === String(discussionState.activePostId);
  const latestCommentId = Math.max(
    0,
    ...discussionState.comments.map((comment) => Number(comment.id) || 0),
  );
  let showingImage = imageGeneration;
  let placeholder = null;
  const showPlaceholder = (message) => {
    if (messageNode) messageNode.textContent = message;
    const list = document.getElementById('discussion-comment-list');
    if (list && !placeholder) {
      placeholder = document.createElement('article');
      placeholder.className = 'max-image-discussion-pending';
      placeholder.innerHTML = '<div class="aichat-bubble"></div>';
      list.before(placeholder);
    }
    if (placeholder) window.FreeBbsMaxImageResults?.showProgress(placeholder, message);
  };
  if (imageGeneration) showPlaceholder('Max 正在思考…');
  const clearPlaceholder = () => {
    window.FreeBbsMaxTetris?.dispose(placeholder);
    placeholder?.remove();
  };
  const timer = window.setInterval(async () => {
    if (finished) return;
    if (!isCurrent()) {
      finished = true;
      window.clearInterval(timer);
      clearPlaceholder();
      return;
    }
    if (Date.now() - startedAt >= 120000) {
      finished = true;
      window.clearInterval(timer);
      clearPlaceholder();
      if (messageNode) messageNode.textContent = '评论已发布，Max 可能稍后回复';
      return;
    }
    // A slow request must finish before another timer can supersede it.
    // The shared loading state also serializes polling for multiple Max replies.
    if (polling || discussionState.commentsStatus === 'loading') return;
    polling = true;
    attempts += 1;
    try {
      await loadDiscussionComments(postId);
      if (finished || !isCurrent()) {
        finished = true;
        window.clearInterval(timer);
        clearPlaceholder();
        return;
      }
      const phase = discussionState.maxProgress.find(
        (item) => Number(item.commentId) === Number(triggerCommentId),
      )?.phase;
      if (!showingImage && window.FreeBbsMaxImageResults?.isGenerationPhase(phase)) {
        showingImage = true;
      }
      if (showingImage) {
        showPlaceholder(
          phase === 'saving_image'
            ? '图片已经生成，正在保存到评论…'
            : phase === 'image_generating'
              ? 'Max 已开始生成图片…'
              : 'Max 正在思考…',
        );
      }
      const maxReply = discussionState.comments.find(
        (comment) =>
          Number(comment.id) > latestCommentId && comment.author?.username === 'max_the_agent',
      );
      if (maxReply) {
        finished = true;
        window.clearInterval(timer);
        clearPlaceholder();
        if (messageNode) {
          messageNode.textContent = /\/uploads\/max-image-/.test(maxReply.contentMarkdown)
            ? 'Max 的图片已生成，见下方评论'
            : showingImage
              ? 'Max 已回复，但没有生成图片，请查看评论'
              : 'Max 已回复';
        }
        return;
      }
    } catch {
      // loadDiscussionComments already handles display fallback.
    } finally {
      polling = false;
    }

    if (attempts >= 48 || Date.now() - startedAt >= 120000) {
      finished = true;
      window.clearInterval(timer);
      clearPlaceholder();
      if (messageNode) {
        messageNode.textContent = '评论已发布，Max 可能稍后回复';
      }
    }
  }, 2500);
}

function updatePostReactionState(postId, reactionType, active, counts) {
  const reaction = DISCUSSION_REACTIONS[reactionType];

  if (!reaction) {
    return;
  }

  const updates = {
    [reaction.activeKey]: active,
    likeCount: Number(counts.likeCount || 0),
    lightCount: Number(counts.lightCount || 0),
    fireworksCount: Number(counts.fireworksCount || 0),
  };

  discussionState.posts = discussionState.posts.map((post) =>
    post.id === postId
      ? {
          ...post,
          ...updates,
        }
      : post,
  );

  if (discussionState.activePost?.id === postId) {
    discussionState.activePost = {
      ...discussionState.activePost,
      ...updates,
    };
  }
}

async function toggleDiscussionReaction(postId, reactionType = 'smile') {
  if (!postId) {
    return;
  }

  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  const payload = await callApi(`/discussion/posts/${encodeURIComponent(postId)}/like`, {
    method: 'POST',
    body: JSON.stringify({ reactionType }),
  });

  updatePostReactionState(postId, reactionType, Boolean(payload.active), payload);
  renderDiscussionPosts();

  if (discussionState.activePost?.id === postId) {
    renderDiscussionDetail(discussionState.activePost);
  }
}

function showDiscussionLoginDialog(postId) {
  const dialog = document.getElementById('discussion-login-dialog');
  if (!dialog) return;
  const next = `/discussion?${new URLSearchParams({ post: postId })}`;
  dialog.querySelector('a').href = `/login?${new URLSearchParams({ next })}`;
  if (!dialog.open) dialog.showModal();
}

async function loadDiscussionDetail(postId) {
  if (discussionState.sessionStale) return;
  if (!discussionDetail || !postId) return;
  const requestId = discussionState.postRequestId + 1;
  discussionState.postRequestId = requestId;
  const version = discussionState.sessionVersion;
  const requestedBoard = discussionState.activeBoard;
  if (!discussionState.activePostId) {
    discussionState.listReturnPosition = {
      board: requestedBoard,
      scope: discussionState.scope,
      top: window.scrollY,
    };
  }
  if (String(discussionState.activePostId || '') !== String(postId)) {
    discussionState.expandedReplyThreads?.clear();
    discussionState.collapsedReplyThreads?.clear();
  }
  discussionState.activePostId = String(postId);
  discussionState.activePost = null;
  discussionState.comments = [];
  // Revalidate visibility before rendering; cached content may have been hidden/deleted.
  setDiscussionDetailView(true);
  discussionDetail.classList.remove('hidden');
  discussionDetail.innerHTML =
    '<div class="discussion-detail-empty"><p>正在加载帖子详情...</p></div>';
  try {
    const payload = await callApi(
      `/discussion/posts/${encodeURIComponent(postId)}${userState.isAdmin && discussionState.showDeleted && discussionState.scope === 'public' ? '?includeDeleted=1' : ''}`,
      {
        method: 'GET',
      },
    );
    if (
      requestId !== discussionState.postRequestId ||
      version !== discussionState.sessionVersion ||
      requestedBoard !== discussionState.activeBoard
    )
      return;
    if (
      !payload.post ||
      (payload.post.isDeleted &&
        !(userState.isAdmin && discussionState.showDeleted && discussionState.scope === 'public'))
    )
      throw new Error('帖子不存在或暂不可见');
    discussionState.activePostId = payload.post.id;
    discussionState.postCache.set(payload.post.id, payload.post);
    renderDiscussionPosts();
    renderDiscussionDetail(payload.post);
    discussionDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    updateDiscussionQuery({ board: discussionState.activeBoard, postId: payload.post.id });
  } catch (error) {
    if (requestId !== discussionState.postRequestId || version !== discussionState.sessionVersion)
      return;
    discussionState.postCache.delete(postId);
    discussionState.activePost = null;
    discussionState.comments = [];
    if (error.status === 401 && error.code === 'post_login_required') {
      discussionState.activePostId = postId;
      updateDiscussionQuery({ board: discussionState.activeBoard, postId });
      discussionDetail.innerHTML =
        '<button class="discussion-detail-back" type="button" data-action="close-detail">返回帖子列表</button><p role="status">这篇帖子仅登录后可见。</p><button type="button" data-action="login-to-read">登录后阅读</button>';
      showDiscussionLoginDialog(postId);
      return;
    }
    discussionDetail.innerHTML =
      '<button class="discussion-detail-back" type="button" data-action="close-detail">返回帖子列表</button><p role="status">帖子不存在、暂不可见或加载失败，请返回列表刷新后重试。</p>';
  }
}

function renderDiscussionPostsState(kind, { filtered = false } = {}) {
  if (!discussionPostList) return;
  const title =
    kind === 'error'
      ? '帖子加载失败'
      : kind === 'loading'
        ? ''
        : filtered
          ? '当前筛选下没有帖子'
          : discussionState.scope === 'mine'
            ? '此范围内还没有自己的帖子'
            : '这个版块还没有帖子';
  const message =
    kind === 'loading'
      ? '正在加载帖子...'
      : kind === 'error'
        ? '请重试；查看自己的帖子需要先登录。'
        : filtered
          ? '当前列表没有符合条件的帖子，可以返回最新内容继续浏览。'
          : '可以发布第一个问题，或切换到其他版块继续浏览。';
  discussionPostList.innerHTML = `
    <article class="discussion-empty" role="${kind === 'error' ? 'alert' : 'status'}">
      ${title ? `<strong>${title}</strong>` : ''}
      <p>${message}</p>
      ${kind === 'error' ? '<button class="bbs-action" type="button" data-action="retry-discussion-posts" data-action-tone="secondary">重试</button>' : ''}
      ${filtered ? '<button class="bbs-action" type="button" data-action="reset-discussion-filter" data-action-tone="secondary">返回最新</button>' : ''}
    </article>
  `;
  const content = discussionPostList.firstElementChild;
  if (content) window.freeBbsUiState?.render(discussionPostList, { kind, content });
  const containerKind =
    kind === 'empty' && ['loading', 'error'].includes(discussionState.postsStatus)
      ? discussionState.postsStatus
      : kind;
  window.freeBbsUiState?.set(discussionPostList, containerKind);
  discussionPostList.setAttribute('aria-busy', String(containerKind === 'loading'));
}

async function loadDiscussionPosts({ autoOpen = false, more = false } = {}) {
  if (discussionState.sessionStale) return;
  if (!discussionPostList) {
    return;
  }

  const requestId = discussionState.postsRequestId + 1;
  discussionState.postsRequestId = requestId;
  const version = discussionState.sessionVersion;
  const scope = discussionState.scope;
  const activeBoard = discussionState.activeBoard || 'all';
  const isCurrent = () =>
    requestId === discussionState.postsRequestId &&
    version === discussionState.sessionVersion &&
    scope === discussionState.scope &&
    activeBoard === (discussionState.activeBoard || 'all');
  discussionState.postsStatus = 'loading';
  discussionState.postsErrorMessage = '';
  window.freeBbsUiState?.set(discussionPostList, 'loading');
  discussionPostList.setAttribute('aria-busy', 'true');

  const hasCachedPosts = discussionState.postsByBoard.has(activeBoard);
  const currentHash = hasCachedPosts ? discussionState.postsHashByBoard[activeBoard] || '' : '';
  const append = Boolean(more && discussionState.scope === 'mine' && discussionState.nextMyCursor);

  if (!discussionState.posts.length) {
    renderDiscussionPostsState('loading');
  }

  try {
    const query = new URLSearchParams({
      board: activeBoard,
      limit: '50',
      scope,
    });
    if (append) {
      query.set('cursor', discussionState.nextMyCursor);
    }

    if (userState.isAdmin && discussionState.showDeleted && discussionState.scope === 'public')
      query.set('includeDeleted', '1');

    if (currentHash) {
      query.set('hash', currentHash);
    }

    const payload = await callApi(`/discussion/posts?${query.toString()}`, {
      method: 'GET',
      signal: createDiscussionRequestSignal(),
    });

    if (requestId !== discussionState.postsRequestId) {
      return;
    }
    if (!isCurrent()) {
      return;
    }

    if (append) {
      payload.posts = [
        ...new Map(
          [...discussionState.posts, ...(payload.posts || [])].map((post) => [post.id, post]),
        ).values(),
      ];
      payload.hash = '';
    }
    discussionState.nextMyCursor = payload.nextCursor || '';
    applyDiscussionPostsPayload(activeBoard, payload);
    discussionState.postsStatus = 'ready';
  } catch (error) {
    if (!isCurrent()) {
      return;
    }

    discussionState.postsStatus = 'error';
    window.freeBbsUiState?.set(discussionPostList, 'error');
    // A transient refresh must not discard the pages already on screen.
    // Access failures still clear private content rather than retaining stale access.
    const transientFailure = !error.status || error.status >= 500;
    if (discussionState.posts.length && transientFailure) {
      if (!append) discussionState.nextMyCursor = '';
      const moreButton = window.document?.getElementById('discussion-my-more');
      if (moreButton) moreButton.hidden = !discussionState.nextMyCursor;
      discussionState.postsErrorMessage = append
        ? '更多帖子加载失败，已保留当前列表。请点击“加载更多”重试。'
        : '帖子刷新失败，已保留当前列表。可重新选择当前版块重试。';
      if (discussionFilterStatus)
        discussionFilterStatus.textContent = discussionState.postsErrorMessage;
      discussionPostList.setAttribute('aria-busy', 'false');
      return;
    }

    discussionState.nextMyCursor = '';
    discussionState.posts = [];
    discussionState.postsByBoard.clear();
    discussionState.postsHashByBoard = {};
    discussionState.postCache.clear();
    discussionState.postRequestId += 1;
    discussionState.activePostId = '';
    discussionState.comments = [];
    renderDiscussionDetail(null);
    renderDiscussionPostsState('error');
    return;
  }

  if (
    discussionState.activePostId &&
    !discussionState.posts.some((post) => post.id === discussionState.activePostId)
  ) {
    discussionState.activePostId = '';
  }

  renderDiscussionBoards();
  renderDiscussionComposeBoards();
  window.freeBbsUiState?.set(discussionPostList, discussionState.posts.length ? 'ready' : 'empty');
  renderDiscussionPosts();
  discussionPostList.setAttribute('aria-busy', 'false');

  if (!autoOpen) {
    updateDiscussionQuery({
      board: discussionState.activeBoard,
      postId: discussionState.activePostId,
    });
    return;
  }

  if (discussionState.activePostId) {
    await loadDiscussionDetail(discussionState.activePostId);
    return;
  }

  if (discussionState.posts[0]) {
    await loadDiscussionDetail(discussionState.posts[0].id);
    return;
  }

  renderDiscussionDetail(null);
  updateDiscussionQuery({
    board: discussionState.activeBoard,
    postId: '',
  });
}

async function initializeDiscussionPage() {
  if (isCurrentPath('/publish')) {
    await sessionReady;
    discussionState.activeBoard =
      new URLSearchParams(window.location.search).get('board') || 'daily';
    await loadDiscussionBoards();
    return { boards: discussionState.boards, isFallback: discussionState.isFallback };
  }
  if (!isDiscussionPage()) return;
  if (new URLSearchParams(window.location.search).get('compose') === 'circuit') {
    window.location.replace(`/publish${window.location.search}`);
    return;
  }
  await sessionReady;
  const version = discussionState.sessionVersion;
  try {
    const query = getDiscussionQueryState();
    discussionState.scope = query.scope;
    discussionState.activeBoard = query.board || 'all';
    discussionState.activePostId = '';
    // Both endpoints validate access independently; the feed need not wait for board metadata.
    await Promise.all([loadDiscussionBoards(), loadDiscussionPosts({ autoOpen: false })]);
    if (version !== discussionState.sessionVersion) return;
    if (query.postId) await loadDiscussionDetail(query.postId);
  } catch {
    if (version !== discussionState.sessionVersion) return;
    discussionState.posts = [];
    renderDiscussionDetail(null);
    if (discussionPostList)
      discussionPostList.innerHTML =
        '<article class="discussion-empty" role="status"><p>讨论区加载失败，请刷新重试。</p></article>';
  } finally {
    if (version === discussionState.sessionVersion) discussionState.initialized = true;
  }
  return { boards: discussionState.boards, isFallback: discussionState.isFallback };
}

function resetDiscussionData() {
  discussionState.nextMyCursor = '';
  discussionState.sessionVersion += 1;
  discussionState.postsRequestId += 1;
  discussionState.postRequestId += 1;
  discussionState.posts = [];
  discussionState.postsStatus = 'idle';
  discussionState.postsErrorMessage = '';
  discussionState.comments = [];
  discussionState.commentsStatus = 'idle';
  discussionState.commentsRequestId = (discussionState.commentsRequestId || 0) + 1;
  discussionState.activePostId = '';
  discussionState.postsByBoard.clear();
  discussionState.postsHashByBoard = {};
  discussionState.postCache.clear();
  discussionCommentDrafts.clear();
  discussionOpenReplyByPost.clear();
  discussionState.expandedReplyThreads?.clear();
  discussionState.collapsedReplyThreads?.clear();
  renderDiscussionDetail(null);
  renderDiscussionPosts();
}

async function changeDiscussionScope(scope) {
  if (discussionState.sessionStale) {
    window.alert('登录状态已变化，请刷新页面后继续。');
    return;
  }
  if (scope === 'mine' && !userState.isLoggedIn) {
    openModal('login');
    return;
  }
  resetDiscussionData();
  discussionState.scope = scope === 'mine' ? 'mine' : 'public';
  updateDiscussionQuery({ board: discussionState.activeBoard, postId: '' });
  renderDiscussionPosts();
  await loadDiscussionPosts();
}

async function toggleDiscussionVisibility(button) {
  if (discussionState.sessionStale) return;
  if (!userState.isLoggedIn || button.disabled) return;
  const { postId } = button.dataset;
  const hidden = button.dataset.hidden !== '1';
  const prompt = hidden
    ? '隐藏后只有自己可见，暂停评论和回应，并取消置顶与精华。已被他人阅读或收取的邮件无法撤回。确认隐藏？'
    : '确认恢复公开？所有人将可重新阅读这篇帖子及其评论。';
  if (!window.confirm(prompt)) return;
  const version = discussionState.sessionVersion;
  button.disabled = true;
  try {
    await callApi(`/discussion/posts/${encodeURIComponent(postId)}/visibility`, {
      method: 'PATCH',
      body: JSON.stringify({ hidden }),
    });
    if (version !== discussionState.sessionVersion) return;
    resetDiscussionData();
    discussionState.scope = 'mine';
    const refreshedVersion = discussionState.sessionVersion;
    updateDiscussionQuery({ board: discussionState.activeBoard, postId: '' });
    await loadDiscussionPosts();
    if (
      refreshedVersion === discussionState.sessionVersion &&
      userState.isLoggedIn &&
      discussionState.scope === 'mine'
    )
      await loadDiscussionDetail(postId);
  } catch (error) {
    if (version === discussionState.sessionVersion) window.alert(error.message);
  } finally {
    button.disabled = false;
  }
}

let publicProfileRequestVersion = 0;

async function loadPublicProfile() {
  if (!isPublicProfilePage()) {
    return;
  }

  publicProfileRequestVersion += 1;
  const version = publicProfileRequestVersion;
  let profileUid = getProfileUidFromQuery();
  const profileQuery = new URLSearchParams(window.location.search);
  const ownRanch =
    document.body.classList.contains('ranch-page') &&
    !profileQuery.has('uid') &&
    !profileQuery.has('studentId');

  if (ownRanch) {
    setPublicProfileMessage('正在确认登录状态…');
    await sessionReady;
    if (version !== publicProfileRequestVersion) return;
    if (!userState.isLoggedIn || !isValidPublicUid(userState.uid)) {
      setPublicProfileMessage(
        userState.token
          ? '暂时无法确认登录状态，请刷新重试'
          : '登录后即可照顾你的 Max，请点击右上角头像登录',
      );
      return;
    }
    profileUid = userState.uid;
    profileQuery.set('uid', profileUid);
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}?${profileQuery}${window.location.hash}`,
    );
  }

  if (!isValidPublicUid(profileUid)) {
    if (publicProfileName) {
      publicProfileName.textContent = '未找到用户';
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = '请从帖子作者头像进入个人主页。';
    }
    setPublicProfileMessage('无效用户 UID');
    return;
  }

  setPublicProfileMessage(
    document.body.classList.contains('ranch-page') ? '正在走进牧场…' : '正在加载个人主页...',
  );
  const profileSessionToken = userState.token;

  try {
    const payload = await callApi(`/users/${encodeURIComponent(profileUid)}/public-profile`, {
      method: 'GET',
    });
    if (version !== publicProfileRequestVersion || profileSessionToken !== userState.token) return;
    const profile = payload.profile || {};

    if (publicProfileAvatar) {
      publicProfileAvatar.src = getAvatarUrl(profile.avatarPath);
    }
    if (publicProfileName) {
      publicProfileName.textContent = profile.teacherDisplayName
        ? `${profile.teacherDisplayName}（@${profile.username}）`
        : profile.username || '未命名用户';
      syncGoldenNameElement(publicProfileName, profile.goldenName);
    }
    window.FreeBbsIdentityBadges?.mount(publicProfileName, profile);
    if (publicProfileStudentId) {
      publicProfileStudentId.textContent = profile.uid ? `UID ${profile.uid}` : '未公开 UID';
    }
    if (publicProfileMajor) {
      const majorParts = [profile.grade, profile.major].filter(Boolean);
      publicProfileMajor.textContent = majorParts.join(' · ');
      publicProfileMajor.hidden = !majorParts.length;
    }
    if (publicProfilePostCount) {
      publicProfilePostCount.textContent = String(profile.postCount ?? 0);
    }
    if (publicProfileLikeCount) {
      publicProfileLikeCount.textContent = String(profile.likeCount ?? 0);
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = profile.bio || '这个人很神秘，什么都没写。';
      if (profile.teacherEducation) {
        const education = document.createElement('p');
        education.textContent = `学习经历（本人填写）：${profile.teacherEducation}`;
        education.style.whiteSpace = 'pre-wrap';
        publicProfileBio.append(education);
      }
    }
    if (publicProfileWebsite) {
      const websiteUrl = normalizeWebsiteUrl(profile.websiteUrl);
      publicProfileWebsite.closest('.public-profile-website-row').hidden = !websiteUrl;
      if (websiteUrl) {
        publicProfileWebsite.innerHTML = `<a href="${escapeHtml(websiteUrl)}" target="_blank" rel="noreferrer">${escapeHtml(profile.websiteUrl)}</a>`;
      } else {
        publicProfileWebsite.textContent = '未填写';
      }
    }

    setPublicProfileMessage('');
    window.FreeBbsProfileActivity?.render(profile.activity);
    await window.FreeBbsProfileExtras?.renderProfile(profile);
  } catch (error) {
    if (version !== publicProfileRequestVersion || profileSessionToken !== userState.token) return;
    if (publicProfileName) {
      publicProfileName.textContent = '加载失败';
      window.FreeBbsIdentityBadges?.mount(publicProfileName, null);
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = '暂时无法获取该用户的公开资料。';
    }
    setPublicProfileMessage(error.message);
  }
}

function normalizeAdminRole(role) {
  return ADMIN_ROLE_OPTIONS.some(([value]) => value === role) ? role : 'student';
}

function getAccountRoleLabel(role, identityType) {
  if (role === 'student') {
    if (identityType === 'alumni') return '系友';
    if (identityType === 'external') return '外系学生';
    if (identityType === 'student') return '本系学生';
    if (identityType === 'teacher') return '普通成员';
  }
  return USER_ROLE_LABELS[role] || USER_ROLE_LABELS.student;
}

function getAdminCertifiedCompanyName(user) {
  return (
    user.certifications?.find((certification) => certification.type === 'company')?.companyName ||
    ''
  );
}

function getAdminUserInitial(user) {
  return String(user.fullName || user.username || '?')
    .trim()
    .slice(0, 1)
    .toUpperCase();
}

function renderAdminRoleOptions(selectedRole = 'student', identityType = '') {
  const normalizedRole = normalizeAdminRole(selectedRole);
  return ADMIN_ROLE_OPTIONS.map(
    ([role]) =>
      `<option value="${role}" ${normalizedRole === role ? 'selected' : ''}>${getAccountRoleLabel(role, identityType)}</option>`,
  ).join('');
}

function renderAdminScopeBadges(boardCount, courseCount, isAdmin = false) {
  const badges = [];
  if (isAdmin) {
    badges.push('<span class="admin-user-badge is-admin">管理员</span>');
  }
  if (boardCount > 0) {
    badges.push(`<span class="admin-user-badge">讨论区负责人 · ${Number(boardCount)}</span>`);
  }
  if (courseCount > 0) {
    badges.push(`<span class="admin-user-badge">课程负责人 · ${Number(courseCount)}</span>`);
  }
  if (!badges.length) {
    badges.push('<span class="admin-user-badge is-muted">普通成员</span>');
  }
  return badges.join('');
}

function renderAdminPermissionGroup(title, type, options, activeSlugs = []) {
  const active = new Set(activeSlugs);
  return `
    <fieldset class="admin-permission-group" data-permission-group="${escapeHtml(type)}">
      <legend>
        <span>${escapeHtml(title)}</span>
        <small data-permission-count="${escapeHtml(type)}">${active.size} / ${options.length}</small>
      </legend>
      <div class="admin-permission-options">
        ${
          options.length
            ? options
                .map(
                  (option) => `
            <label class="admin-permission-toggle">
              <input
                type="checkbox"
                data-permission="${escapeHtml(type)}"
                value="${escapeHtml(option.slug)}"
                ${active.has(option.slug) ? 'checked' : ''}
              />
              <span>${escapeHtml(option.name)}</span>
            </label>
          `,
                )
                .join('')
            : '<p class="admin-permission-empty">暂无可分配项目</p>'
        }
      </div>
    </fieldset>
  `;
}

function renderAdminTextField({
  label,
  field,
  value = '',
  type = 'text',
  readonly = false,
  placeholder = '',
  autocomplete = '',
  className = '',
  ownerLabel = '',
}) {
  return `
    <label class="admin-user-field ${className}">
      <span>${escapeHtml(label)}</span>
      <input
        data-field="${escapeHtml(field)}"
        type="${escapeHtml(type)}"
        value="${escapeHtml(value)}"
        ${readonly ? 'readonly' : ''}
        ${placeholder ? `placeholder="${escapeHtml(placeholder)}"` : ''}
        ${autocomplete ? `autocomplete="${escapeHtml(autocomplete)}"` : ''}
        aria-label="${escapeHtml(ownerLabel ? `${ownerLabel}的${label}` : label)}"
      />
    </label>
  `;
}

function renderAdminUserEditor(user, permissionCatalog) {
  const ownerLabel = user.username || '用户';
  const companyName =
    getAdminCertifiedCompanyName(user) || (user.role === 'enterprise' ? user.fullName : '') || '';
  return `
    <div class="admin-user-editor" id="admin-user-editor-${user.id}" hidden>
      <section class="admin-user-editor-section">
        <header>
          <div>
            <h3>账号资料</h3>
            <p>姓名可以修改，其余账号标识保持只读。</p>
          </div>
        </header>
        <div class="admin-user-fields-grid">
          ${renderAdminTextField({
            label: '姓名',
            field: 'fullName',
            value: user.fullName,
            ownerLabel,
          })}
          ${renderAdminTextField({
            label: '用户名',
            field: 'username',
            value: user.username,
            readonly: true,
            ownerLabel,
          })}
          ${renderAdminTextField({
            label: '学号',
            field: 'studentId',
            value: user.studentId,
            readonly: true,
            ownerLabel,
          })}
          ${renderAdminTextField({
            label: '邮箱',
            field: 'email',
            value: user.email,
            type: 'email',
            readonly: true,
            className: 'is-wide',
            ownerLabel,
          })}
        </div>
      </section>

      <section class="admin-user-editor-section">
        <header>
          <div>
            <h3>身份与账户数值</h3>
            <p>管理员权限与教学身份相互独立。</p>
          </div>
        </header>
        <div class="admin-user-access-grid">
          <label class="admin-user-field">
            <span>身份</span>
            <select data-field="role" aria-label="${escapeHtml(ownerLabel)}的身份">
              ${renderAdminRoleOptions(user.role, user.identityType)}
            </select>
          </label>
          <label class="admin-admin-toggle">
            <input data-field="isAdmin" type="checkbox" ${user.isAdmin ? 'checked' : ''} />
            <span class="admin-admin-toggle-control" aria-hidden="true"></span>
            <span>
              <strong>管理员</strong>
              <small>允许管理全站用户与设置</small>
            </span>
          </label>
          <div data-admin-company-field style="grid-column: 1 / -1" ${user.role === 'enterprise' ? '' : 'hidden'}>
            <label class="admin-user-field">
              <span>企业名称</span>
              <input
                data-field="companyName"
                type="text"
                value="${escapeHtml(companyName)}"
                placeholder="请核实企业全称，2–128 个字符"
                autocomplete="organization"
                maxlength="256"
                aria-label="${escapeHtml(ownerLabel)}的企业名称"
                aria-describedby="admin-company-note-${user.id}"
                ${user.role === 'enterprise' ? '' : 'disabled'}
              />
            </label>
          </div>
          <p data-admin-company-note id="admin-company-note-${user.id}" style="grid-column: 1 / -1" ${user.role === 'enterprise' ? '' : 'hidden'}>
            ${getAdminCertifiedCompanyName(user) ? '保存时将同步企业认证，请核实企业名称。' : '该企业账号尚无已认证企业名称，请核实后保存。'}
          </p>
          <div class="admin-user-balance-fields">
            ${renderAdminTextField({
              label: '电元',
              field: 'electrons',
              value: user.electrons,
              type: 'number',
              ownerLabel,
            })}
            ${renderAdminTextField({
              label: '磁元',
              field: 'manetrons',
              value: user.manetrons,
              type: 'number',
              ownerLabel,
            })}
            ${renderAdminTextField({
              label: '热力',
              field: 'heat',
              value: user.heat || 0,
              type: 'number',
              ownerLabel,
            })}
          </div>
        </div>
      </section>

      <section class="admin-user-editor-section">
        <header>
          <div>
            <h3>负责范围</h3>
            <p>设置讨论板块、课程资料和小班辅导权限。</p>
          </div>
        </header>
        <div class="admin-user-permissions">
          ${renderAdminPermissionGroup(
            '讨论区板块负责人',
            'board',
            permissionCatalog.boards || [],
            user.boardModeratorSlugs || [],
          )}
          ${renderAdminPermissionGroup(
            '课程资料负责人',
            'course',
            permissionCatalog.courses || [],
            user.courseManagerSlugs || [],
          )}
          <fieldset class="admin-permission-group" data-admin-training-access
            data-saved-staff-role="${escapeHtml(user.trainingAccess?.staffRole || '')}"
            data-saved-revoked="${Boolean(user.trainingAccess?.revoked)}" ${user.isAdmin ? 'disabled' : ''}>
            <legend>小班辅导权限</legend>
            <p data-admin-training-inherited ${user.isAdmin ? '' : 'hidden'}>主站管理员继承全部学培权限。</p>
            <div class="admin-permission-options">
              <label class="admin-user-field">
                <span>学培身份</span>
                <select data-field="trainingStaffRole" aria-label="${escapeHtml(ownerLabel)}的学培身份">
                  <option value="">未分配学培身份</option>
                  <option value="member" ${user.trainingAccess?.staffRole === 'member' ? 'selected' : ''}>学培部部员</option>
                  <option value="minister" ${user.trainingAccess?.staffRole === 'minister' ? 'selected' : ''}>学培部部长</option>
                </select>
              </label>
              <label class="admin-permission-toggle">
                <input data-field="trainingRevoked" type="checkbox" ${user.trainingAccess?.revoked ? 'checked' : ''} />
                <span>暂停小班辅导课程查看</span>
              </label>
            </div>
          </fieldset>
        </div>
      </section>

      <footer class="admin-user-editor-actions">
        <p class="admin-user-card-status" role="status" aria-live="polite">尚未修改</p>
        <div>
          <button class="admin-button admin-button-danger" data-action="delete" type="button">
            删除账号
          </button>
          ${['teacher', 'enterprise'].includes(user.role) && !user.isAdmin ? '<button class="admin-button admin-button-secondary" data-action="reset-teacher-password" type="button">重置账号密码</button>' : ''}
          <button class="admin-button admin-button-primary" data-action="save" type="button">
            保存修改
          </button>
        </div>
      </footer>
    </div>
  `;
}

function renderAdminUserCard(user, permissionCatalog) {
  const boardCount = (user.boardModeratorSlugs || []).length;
  const courseCount = (user.courseManagerSlugs || []).length;
  const normalizedRole = normalizeAdminRole(user.role);
  const searchIndex = [user.uid, user.username, user.fullName, user.studentId, user.email]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return `
    <article
      class="admin-user-row"
      data-user-id="${user.id}"
      data-role="${escapeHtml(normalizedRole)}"
      data-identity-type="${escapeHtml(user.identityType || '')}"
      data-saved-role="${escapeHtml(normalizedRole)}"
      data-is-admin="${user.isAdmin ? 'true' : 'false'}"
      data-board-count="${boardCount}"
      data-course-count="${courseCount}"
      data-search-index="${escapeHtml(searchIndex)}"
      role="listitem"
    >
      <header class="admin-user-summary">
        <button
          class="admin-user-disclosure"
          data-admin-ui-action="toggle-editor"
          type="button"
          aria-expanded="false"
          aria-controls="admin-user-editor-${user.id}"
        >
          <span class="admin-user-avatar">
            <img
              src="${escapeHtml(getAvatarUrl(user.avatarPath))}"
              alt="${escapeHtml(user.fullName || user.username)}的头像"
            />
            <span aria-hidden="true">${escapeHtml(getAdminUserInitial(user))}</span>
          </span>
          <span class="admin-user-summary-copy">
            <strong data-admin-summary-name>${escapeHtml(user.fullName || user.username)}</strong>
            <small data-admin-summary-meta
              >@${escapeHtml(user.username)} · ${escapeHtml(user.studentId || user.uid || '无学号')}</small
            >
          </span>
          <span class="admin-user-role-badge" data-admin-summary-role>
            ${escapeHtml(getAccountRoleLabel(normalizedRole, user.identityType))}
          </span>
          <span class="admin-user-summary-scopes" data-admin-summary-scopes>
            ${renderAdminScopeBadges(boardCount, courseCount, user.isAdmin)}
          </span>
          <span class="admin-user-disclosure-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6" /></svg>
          </span>
        </button>
      </header>
      ${renderAdminUserEditor(user, permissionCatalog)}
    </article>
  `;
}

function setAdminUserCardExpanded(card, expanded) {
  const disclosure = card?.querySelector('[data-admin-ui-action="toggle-editor"]');
  const editor = card?.querySelector('.admin-user-editor');
  if (!card || !disclosure || !editor) {
    return;
  }
  card.classList.toggle('is-expanded', expanded);
  disclosure.setAttribute('aria-expanded', String(expanded));
  editor.hidden = !expanded;
}

function updateAdminUserListFilters() {
  if (!adminUsers) {
    return;
  }
  const query = String(adminUserSearch?.value || '')
    .trim()
    .toLowerCase();
  const roleFilter = adminUserRoleFilter?.value || 'all';
  const scopeFilter = adminUserScopeFilter?.value || 'all';
  const cards = Array.from(
    adminUsers.querySelectorAll('.admin-user-row:not(.admin-user-row-draft)'),
  );
  const filters = { query, roleFilter, scopeFilter };
  const results = cards.map((card) => ({
    card,
    visible:
      card.classList.contains('is-expanded') ||
      card.classList.contains('is-dirty') ||
      matchesAdminUser({ ...card.dataset }, filters),
  }));
  const visibleCount = results.filter(({ visible }) => visible).length;
  results.forEach(({ card, visible }) => {
    card.hidden = !visible;
  });

  if (adminUserVisibleCount) {
    adminUserVisibleCount.textContent = String(visibleCount);
  }
  if (adminUserCountLabel) {
    adminUserCountLabel.textContent =
      visibleCount === cards.length ? '位用户' : ` / ${cards.length} 位用户`;
  }
  adminUserEmpty?.classList.toggle(
    'hidden',
    adminUsersLoadState.status !== 'ready' ||
      visibleCount > 0 ||
      Boolean(adminUsers.querySelector('.admin-user-row-draft')),
  );
  if (adminUsersLoadState.status === 'ready') {
    window.freeBbsUiState?.set(adminUserEmpty, 'empty');
    adminUserEmpty?.setAttribute('role', 'status');
    window.freeBbsUiState?.set(
      adminUsers,
      visibleCount > 0 || adminUsers.querySelector('.admin-user-row-draft') ? 'ready' : 'empty',
    );
  }
}

function matchesAdminRole({ isAdmin, identityType, role }, filter) {
  if (filter === 'all') return true;
  if (filter === 'admin') return isAdmin === 'true';
  if (['student', 'external', 'alumni'].includes(filter)) {
    return role === 'student' && (identityType || role) === filter;
  }
  return role === filter;
}

function matchesAdminUser(account, { query, roleFilter, scopeFilter }) {
  const boards = Number(account.boardCount || 0);
  const courses = Number(account.courseCount || 0);
  const matchesScope =
    scopeFilter === 'all' ||
    (scopeFilter === 'board' && boards > 0) ||
    (scopeFilter === 'course' && courses > 0) ||
    (scopeFilter === 'none' && boards === 0 && courses === 0);
  return (
    matchesScope &&
    matchesAdminRole(account, roleFilter) &&
    (!query || String(account.searchIndex || '').includes(query))
  );
}

function renderAdminUsers(users, permissionCatalog = adminPermissionCatalog) {
  if (!adminUsers) {
    return;
  }

  adminUsers.innerHTML = users.map((user) => renderAdminUserCard(user, permissionCatalog)).join('');
  if (adminExpandedUserId) {
    const expandedCard = Array.from(adminUsers.querySelectorAll('.admin-user-row')).find(
      (card) => card.dataset.userId === String(adminExpandedUserId),
    );
    setAdminUserCardExpanded(expandedCard, true);
  }
  updateAdminUserListFilters();
}

function renderAdminDraftEditor() {
  return `
    <article
      class="admin-user-row admin-user-row-draft is-expanded"
      data-user-id="draft"
      data-role="student"
      data-is-admin="false"
      data-board-count="0"
      data-course-count="0"
      role="listitem"
    >
      <header class="admin-user-summary is-draft">
        <span class="admin-user-avatar is-new" aria-hidden="true">+</span>
        <span class="admin-user-summary-copy">
          <strong>创建新用户</strong>
          <small>填写登录资料和初始账户设置</small>
        </span>
        <span class="admin-user-badge is-new">新账号</span>
      </header>
      <div class="admin-user-editor">
        <section class="admin-user-editor-section">
          <header>
            <div>
              <h3>登录资料</h3>
              <p>选择教师或企业身份时，学号和邮箱可暂不填写；企业姓名填写公司名称。创建后请复制初始登录信息交给本人。</p>
            </div>
          </header>
          <div class="admin-user-fields-grid">
            ${renderAdminTextField({
              label: '用户名',
              field: 'username',
              placeholder: '3–64 位英文字母、数字或下划线',
              autocomplete: 'off',
              ownerLabel: '新用户',
            })}
            ${renderAdminTextField({
              label: '姓名',
              field: 'fullName',
              placeholder: '真实姓名',
              ownerLabel: '新用户',
            })}
            ${renderAdminTextField({
              label: '学号',
              field: 'studentId',
              placeholder: '20 开头的 10 位学号；教师、企业选填',
              ownerLabel: '新用户',
            })}
            ${renderAdminTextField({
              label: '邮箱',
              field: 'email',
              type: 'email',
              placeholder: 'name@example.com；教师、企业选填',
              ownerLabel: '新用户',
            })}
            ${renderAdminTextField({
              label: '初始密码',
              field: 'password',
              type: 'password',
              placeholder: '至少 6 位',
              autocomplete: 'new-password',
              className: 'is-wide',
              ownerLabel: '新用户',
            })}
          </div>
        </section>

        <section class="admin-user-editor-section">
          <header>
            <div>
              <h3>身份与初始数值</h3>
              <p>负责范围可在账号创建完成后设置。</p>
            </div>
          </header>
          <div class="admin-user-access-grid">
            <label class="admin-user-field">
              <span>身份</span>
              <select data-field="role" aria-label="新用户的身份">
                ${renderAdminRoleOptions('student')}
              </select>
            </label>
            <label class="admin-admin-toggle">
              <input data-field="isAdmin" type="checkbox" />
              <span class="admin-admin-toggle-control" aria-hidden="true"></span>
              <span>
                <strong>管理员</strong>
                <small>允许管理全站用户与设置</small>
              </span>
            </label>
            <div class="admin-user-balance-fields">
              ${renderAdminTextField({
                label: '电元',
                field: 'electrons',
                value: 0,
                type: 'number',
                ownerLabel: '新用户',
              })}
              ${renderAdminTextField({
                label: '磁元',
                field: 'manetrons',
                value: 0,
                type: 'number',
                ownerLabel: '新用户',
              })}
              ${renderAdminTextField({
                label: '热力',
                field: 'heat',
                value: 0,
                type: 'number',
                ownerLabel: '新用户',
              })}
            </div>
          </div>
        </section>

        <footer class="admin-user-editor-actions">
          <p class="admin-user-card-status" role="status" aria-live="polite">
            创建后即可配置负责范围
          </p>
          <div>
            <button class="admin-button admin-button-secondary" data-action="cancel" type="button">
              取消
            </button>
            <button class="admin-button admin-button-primary" data-action="create" type="button">
              创建用户
            </button>
          </div>
        </footer>
      </div>
    </article>
  `;
}

function insertAdminDraftRow() {
  if (!adminUsers) {
    return;
  }
  const existingDraft = adminUsers.querySelector('.admin-user-row-draft');
  if (existingDraft) {
    existingDraft.scrollIntoView({ behavior: 'smooth', block: 'start' });
    existingDraft.querySelector('[data-field="username"]')?.focus();
    return;
  }

  const dirtyCard = adminUsers.querySelector('.admin-user-row:not(.admin-user-row-draft).is-dirty');
  if (dirtyCard) {
    adminUsers
      .querySelectorAll('.admin-user-row:not(.admin-user-row-draft).is-expanded')
      .forEach((card) => setAdminUserCardExpanded(card, false));
    setAdminUserCardExpanded(dirtyCard, true);
    adminExpandedUserId = dirtyCard.dataset.userId || '';
    setAdminUserCardStatus(dirtyCard, '请先保存当前修改，再创建新用户', 'dirty');
    setAdminMessage('请先保存当前账号的修改', 3200);
    dirtyCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  adminUsers.insertAdjacentHTML('afterbegin', renderAdminDraftEditor());
  const draft = adminUsers.querySelector('.admin-user-row-draft');
  adminExpandedUserId = 'draft';
  adminUsers
    .querySelectorAll('.admin-user-row:not(.admin-user-row-draft).is-expanded')
    .forEach((card) => setAdminUserCardExpanded(card, false));
  updateAdminUserListFilters();
  requestAnimationFrame(() => {
    draft?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    draft?.querySelector('[data-field="username"]')?.focus();
  });
}

function setAdminUserCardStatus(card, message, tone = '') {
  const status = card?.querySelector('.admin-user-card-status');
  if (!status) {
    return;
  }
  status.textContent = message;
  status.dataset.tone = tone;
}

function getAdminUserCardValues(card) {
  return {
    fullName: card.querySelector('[data-field="fullName"]')?.value.trim() || '',
    companyName: card.querySelector('[data-field="companyName"]')?.value.trim() || '',
    role: card.querySelector('[data-field="role"]')?.value || 'student',
    isAdmin: Boolean(card.querySelector('[data-field="isAdmin"]')?.checked),
    electrons: Number(card.querySelector('[data-field="electrons"]')?.value || 0),
    manetrons: Number(card.querySelector('[data-field="manetrons"]')?.value || 0),
    heat: Number(card.querySelector('[data-field="heat"]')?.value || 0),
    boardModeratorSlugs: Array.from(
      card.querySelectorAll('[data-permission="board"]:checked'),
      (input) => input.value,
    ),
    courseManagerSlugs: Array.from(
      card.querySelectorAll('[data-permission="course"]:checked'),
      (input) => input.value,
    ),
  };
}

function refreshAdminCompanyField(card) {
  const role = card.querySelector('[data-field="role"]')?.value;
  const companyGroup = card.querySelector('[data-admin-company-field]');
  const companyField = card.querySelector('[data-field="companyName"]');
  const note = card.querySelector('[data-admin-company-note]');
  if (!companyGroup || !companyField || !note) return;
  const enterprise = role === 'enterprise';
  const wasEnterprise = card.dataset.savedRole === 'enterprise';
  companyGroup.hidden = !enterprise;
  companyField.disabled = !enterprise;
  note.hidden = !enterprise && !wasEnterprise;
  if (enterprise) {
    note.textContent = wasEnterprise
      ? '保存时将同步企业认证，请核实企业名称。'
      : '改为企业账号将同步企业认证并关闭旧待审申请，请核实企业全称。';
  } else if (wasEnterprise) {
    note.textContent = '改为其他身份将移除企业认证并关闭待审核企业申请；其他学历认证保留。';
  }
}

function refreshAdminPermissionCounts(card) {
  ['board', 'course'].forEach((type) => {
    const output = card.querySelector(`[data-permission-count="${type}"]`);
    if (!output) {
      return;
    }
    const total = card.querySelectorAll(`[data-permission="${type}"]`).length;
    const active = card.querySelectorAll(`[data-permission="${type}"]:checked`).length;
    output.textContent = `${active} / ${total}`;
  });
}

function refreshAdminUserCardSummary(card) {
  if (!card || card.classList.contains('admin-user-row-draft')) {
    return;
  }

  const values = getAdminUserCardValues(card);
  const username = card.querySelector('[data-field="username"]')?.value.trim() || '';
  const studentId = card.querySelector('[data-field="studentId"]')?.value.trim() || '';
  const email = card.querySelector('[data-field="email"]')?.value.trim() || '';
  const boardCount = values.boardModeratorSlugs.length;
  const courseCount = values.courseManagerSlugs.length;
  const normalizedRole = normalizeAdminRole(values.role);

  card.dataset.role = normalizedRole;
  card.dataset.isAdmin = String(values.isAdmin);
  card.dataset.boardCount = String(boardCount);
  card.dataset.courseCount = String(courseCount);
  card.dataset.searchIndex = [username, values.fullName, studentId, email]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const summaryName = card.querySelector('[data-admin-summary-name]');
  const summaryRole = card.querySelector('[data-admin-summary-role]');
  const summaryScopes = card.querySelector('[data-admin-summary-scopes]');
  if (summaryName) {
    summaryName.textContent = values.fullName || username;
  }
  if (summaryRole) {
    summaryRole.textContent = getAccountRoleLabel(normalizedRole, card.dataset.identityType);
  }
  if (summaryScopes) {
    summaryScopes.innerHTML = renderAdminScopeBadges(boardCount, courseCount, values.isAdmin);
  }

  refreshAdminPermissionCounts(card);
  updateAdminUserListFilters();
}

function resetAdminDeleteConfirmation(button, card) {
  if (!button) {
    return;
  }
  window.clearTimeout(button.adminDeleteConfirmationTimer);
  button.adminDeleteConfirmationTimer = null;
  button.dataset.confirming = 'false';
  button.classList.remove('is-confirming');
  button.textContent = '删除账号';
  if (card?.classList.contains('is-dirty')) {
    setAdminUserCardStatus(card, '有未保存的修改', 'dirty');
  } else {
    setAdminUserCardStatus(
      card,
      button.dataset.previousStatus || '尚未修改',
      button.dataset.previousTone || '',
    );
  }
  delete button.dataset.previousStatus;
  delete button.dataset.previousTone;
}

function handleAdminUserFieldInput(event) {
  const field = event.target.closest('[data-field], [data-permission]');
  const card = field?.closest('.admin-user-row');
  if (!field || !card) {
    return;
  }

  const adminToggle = card.querySelector('[data-field="isAdmin"]');
  const roleField = card.querySelector('[data-field="role"]');
  if (field === adminToggle && !adminToggle.checked && roleField?.value === 'admin') {
    roleField.value = 'student';
  }
  if (field === adminToggle) {
    const trainingFields = card.querySelector('[data-admin-training-access]');
    if (trainingFields) {
      trainingFields.disabled = adminToggle.checked;
      trainingFields.querySelector('[data-admin-training-inherited]').hidden = !adminToggle.checked;
    }
  }
  if (field.dataset.field === 'companyName') field.setCustomValidity('');
  refreshAdminCompanyField(card);

  if (card.classList.contains('admin-user-row-draft')) {
    setAdminUserCardStatus(card, '正在填写新账号', 'dirty');
    return;
  }

  card.classList.add('is-dirty');
  resetAdminDeleteConfirmation(card.querySelector('[data-action="delete"]'), card);
  setAdminUserCardStatus(card, '有未保存的修改', 'dirty');
  refreshAdminUserCardSummary(card);
}

function toggleAdminUserEditor(card) {
  if (!card || card.classList.contains('admin-user-row-draft')) {
    return;
  }
  const draft = adminUsers?.querySelector('.admin-user-row-draft');
  if (draft) {
    setAdminUserCardStatus(draft, '请先创建或取消新用户，再编辑其他账号', 'dirty');
    setAdminMessage('请先完成或取消新用户', 3200);
    draft.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    draft.querySelector('[data-field="username"]')?.focus();
    return;
  }
  const shouldExpand = !card.classList.contains('is-expanded');
  adminUsers
    ?.querySelectorAll('.admin-user-row:not(.admin-user-row-draft).is-expanded')
    .forEach((otherCard) => setAdminUserCardExpanded(otherCard, false));
  setAdminUserCardExpanded(card, shouldExpand);
  adminExpandedUserId = shouldExpand ? card.dataset.userId || '' : '';
  updateAdminUserListFilters();
}

function resetAdminUsersLoadState(owner = '') {
  adminUsersLoadState.owner = owner;
  adminUsersLoadState.requestId += 1;
  adminUsersLoadState.status = 'idle';
  adminPermissionCatalog = { boards: [], courses: [] };
  adminExpandedUserId = '';
  if (adminUsers) {
    adminUsers.replaceChildren();
    window.freeBbsUiState?.set(adminUsers, 'ready');
  }
  adminUserEmpty?.classList.add('hidden');
}

function renderAdminUsersLoadError({ retain = false } = {}) {
  if (!adminUsers) return;
  adminUsers.querySelector('[data-admin-list-state]')?.remove();
  const options = {
    kind: 'error',
    message: retain ? '用户列表刷新失败，已保留当前列表。' : '用户列表加载失败，请重试。',
    action: { key: 'retry-admin-users', label: '重试' },
  };
  if (retain) {
    const notice = adminUsers.ownerDocument.createElement('div');
    notice.dataset.adminListState = 'true';
    window.freeBbsUiState?.render(notice, options);
    adminUsers.append(notice);
    window.freeBbsUiState?.set(adminUsers, 'error');
  } else {
    const notice = window.freeBbsUiState?.render(adminUsers, options);
    if (notice) notice.dataset.adminListState = 'true';
  }
}

async function loadAdminUsers() {
  if (
    !adminSection ||
    !adminUsers ||
    !isAdminUsersPage() ||
    !userState.isLoggedIn ||
    !userState.isAdmin
  ) {
    return;
  }

  const owner = `${userState.uid}:${userState.token}`;
  if (adminUsersLoadState.owner !== owner) resetAdminUsersLoadState(owner);
  const requestId = adminUsersLoadState.requestId + 1;
  adminUsersLoadState.requestId = requestId;
  adminUsersLoadState.status = 'loading';
  const isCurrent = () =>
    requestId === adminUsersLoadState.requestId &&
    owner === `${userState.uid}:${userState.token}` &&
    userState.isLoggedIn &&
    userState.isAdmin;
  const hasRows = Boolean(adminUsers.querySelector('.admin-user-row'));
  adminUsers.querySelector('[data-admin-list-state]')?.remove();
  adminUserEmpty?.classList.add('hidden');
  window.freeBbsUiState?.set(adminUsers, 'loading');
  if (!hasRows) {
    const notice = window.freeBbsUiState?.render(adminUsers, {
      kind: 'loading',
      message: '正在加载用户...',
    });
    if (notice) notice.dataset.adminListState = 'true';
  }

  try {
    const payload = await callApi('/admin/users', { method: 'GET' });
    if (!isCurrent()) return;
    adminUsersLoadState.status = 'ready';
    adminPermissionCatalog = payload.permissionCatalog || { boards: [], courses: [] };
    // A read refresh must not overwrite edits made while its response was pending.
    if (
      adminUsers.querySelector(
        '.admin-user-row.is-dirty, .admin-user-row-draft:not(.is-saving), .admin-user-row:not(.admin-user-row-draft).is-saving',
      )
    ) {
      adminUsers.querySelector('[data-admin-list-state]')?.remove();
      updateAdminUserListFilters();
      return;
    }
    renderAdminUsers(payload.users || [], adminPermissionCatalog);
  } catch (error) {
    if (!isCurrent()) return;
    adminUsersLoadState.status = 'error';
    const transientFailure = !error.status || error.status >= 500;
    if (!transientFailure) {
      adminPermissionCatalog = { boards: [], courses: [] };
      adminExpandedUserId = '';
    }
    renderAdminUsersLoadError({
      retain: Boolean(adminUsers.querySelector('.admin-user-row')) && transientFailure,
    });
  }
}

async function handleAdminAiDialogExport() {
  if (!isAdminUsersPage() || !userState.isAdmin || !adminExportAiDialogsButton) return;
  if (!window.FreeBbsAiExport) {
    setAdminMessage('导出窗口加载失败，请刷新页面后重试');
    return;
  }
  window.FreeBbsAiExport.open();
}

function renderAdminSection() {
  const isAdmin = userState.isLoggedIn && userState.isAdmin;
  if (isAdmin && isAdminUsersPage()) {
    window.initRegistrationWhitelist?.({
      apiBaseUrl: API_BASE_URL,
      getToken: () => userState.token,
    });
  }
  const showEconomyNavigation = userState.isLoggedIn;
  const shouldHideEconomyLink = (link) =>
    !showEconomyNavigation && !link.hasAttribute('data-workbench-economy-entry');

  manageLinks.forEach((link) => {
    link.classList.toggle('hidden', !isAdmin);
  });
  document.querySelectorAll('.teacher-workspace-link').forEach((link) => {
    link.classList.toggle('hidden', !userState.isLoggedIn || userState.role !== 'teacher');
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

  if (!adminSection) {
    return;
  }

  adminSection.classList.toggle('hidden', !isAdmin);
  const adminOwner = isAdmin ? `${userState.uid}:${userState.token}` : '';
  if (adminUsersLoadState.owner !== adminOwner) resetAdminUsersLoadState(adminOwner);

  if (fortuneBonusToggle) {
    fortuneBonusToggle.checked = userState.fortuneBonusEnabled;
    fortuneBonusToggle.disabled = !isAdmin;
  }

  if (isAdmin && isAdminUsersPage() && adminUsersLoadState.status === 'idle') {
    loadAdminUsers();
  }
}

function renderSettingsForm() {
  if (!settingsForm) {
    return;
  }

  settingsFullName.value = userState.fullName || '';
  settingsBio.value = userState.bio || '';
  settingsWebsiteUrl.value = userState.websiteUrl || '';
  settingsAvatarImage.src = getAvatarUrl(userState.avatarPath);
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

function handleSettingsLogout() {
  if (!isSettingsPage() || !userState.isLoggedIn) {
    return;
  }

  if (window.confirm(`确认退出 ${userState.fullName || userState.username}？`)) {
    clearSession();
    window.location.href = '/';
  }
}

async function handleSettingsSubmit(event) {
  if (!isSettingsPage()) {
    return;
  }

  event.preventDefault();
  setSettingsMessage('正在保存设置...');

  try {
    const payload = await callApi('/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        bio: settingsBio.value.trim(),
        websiteUrl: settingsWebsiteUrl.value.trim(),
      }),
    });

    saveSession(userState.token, payload.user);
    renderSettingsForm();
    setSettingsMessage(payload.message || '个人设置已保存');
  } catch (error) {
    setSettingsMessage(error.message);
  }
}

async function handleSettingsPasswordSubmit(event) {
  if (!isSettingsPage()) {
    return;
  }

  event.preventDefault();

  const currentPassword = settingsCurrentPassword.value;
  const newPassword = settingsNewPassword.value;
  const newPasswordConfirm = settingsNewPasswordConfirm.value;

  if (newPassword.length < 6) {
    setSettingsPasswordMessage('新密码长度至少为 6 位');
    return;
  }

  if (newPassword !== newPasswordConfirm) {
    setSettingsPasswordMessage('两次输入的新密码不一致');
    return;
  }

  setSettingsPasswordMessage('正在更新密码...');

  try {
    const payload = await callApi('/profile/password', {
      method: 'PATCH',
      body: JSON.stringify({
        currentPassword,
        newPassword,
      }),
    });

    settingsPasswordForm.reset();
    setSettingsPasswordMessage(payload.message || '密码已更新');
  } catch (error) {
    setSettingsPasswordMessage(error.message);
  }
}

function initializeAvatarUpload() {
  const root = document.getElementById('settings-avatar-editor');
  if (!root || !window.freeBbsAvatar) return;

  window.freeBbsAvatar.createController({
    root,
    upload: (imageDataUrl) =>
      callApi('/profile/avatar', {
        method: 'POST',
        body: JSON.stringify({ imageDataUrl }),
      }),
    onSaved: (payload) => {
      // Updating an avatar does not save the profile draft or change the auth token.
      userState.avatarPath = payload.user.avatarPath || '';
      renderUser();
    },
  });
}

async function handleAdminUsersClick(event) {
  if (!isAdminUsersPage()) {
    return;
  }

  const disclosure = event.target.closest('[data-admin-ui-action="toggle-editor"]');
  if (disclosure) {
    toggleAdminUserEditor(disclosure.closest('.admin-user-row'));
    return;
  }

  const button = event.target.closest('button[data-action]');

  if (!button) {
    return;
  }

  if (button.dataset.action === 'retry-admin-users') {
    await loadAdminUsers();
    return;
  }

  const card = button.closest('.admin-user-row');
  const userId = card?.dataset.userId;

  if (!card || !userId) {
    return;
  }

  const { action } = button.dataset;

  if (action === 'reset-teacher-password') {
    window.FreeBbsAdminAccounts?.openReset({
      id: userId,
      username: card.querySelector('[data-field="username"]').value,
    });
    return;
  }

  if (action === 'cancel') {
    card.remove();
    adminExpandedUserId = '';
    updateAdminUserListFilters();
    setAdminMessage('');
    adminAddUserButton?.focus();
    return;
  }

  if (action === 'delete' && button.dataset.confirming !== 'true') {
    const currentStatus = card.querySelector('.admin-user-card-status');
    button.dataset.previousStatus = currentStatus?.textContent.trim() || '尚未修改';
    button.dataset.previousTone = currentStatus?.dataset.tone || '';
    button.dataset.confirming = 'true';
    button.classList.add('is-confirming');
    button.textContent = '再次点击确认';
    setAdminUserCardStatus(
      card,
      `即将删除“${
        card.querySelector('[data-admin-summary-name]')?.textContent.trim() || '该用户'
      }”，请再次点击确认`,
      'danger',
    );
    button.adminDeleteConfirmationTimer = window.setTimeout(() => {
      resetAdminDeleteConfirmation(button, card);
    }, 5000);
    return;
  }

  const values = getAdminUserCardValues(card);
  if (action === 'save' && values.role === 'enterprise') {
    const companySize = Array.from(values.companyName).length;
    if (
      companySize < 2 ||
      companySize > 128 ||
      Array.from(values.companyName).some(
        (character) => character.codePointAt(0) < 32 || character.codePointAt(0) === 127,
      )
    ) {
      const message = '请填写核实后的企业名称，长度为 2–128 个字符';
      const companyField = card.querySelector('[data-field="companyName"]');
      companyField?.setCustomValidity(message);
      companyField?.reportValidity();
      setAdminUserCardStatus(card, message, 'danger');
      return;
    }
  }
  const actionButtons = Array.from(card.querySelectorAll('button[data-action]'));
  const mutableFields = Array.from(card.querySelectorAll('input:not([readonly]), select')).map(
    (field) => ({
      field,
      wasDisabled: field.disabled,
    }),
  );
  actionButtons.forEach((actionButton) => {
    actionButton.disabled = true;
  });
  mutableFields.forEach(({ field }) => {
    field.disabled = true;
  });
  card.classList.add('is-saving');
  card.setAttribute('aria-busy', 'true');

  try {
    if (action === 'create') {
      setAdminUserCardStatus(card, '正在创建账号…');
      setAdminMessage('正在创建用户...');
      const initialPassword = card.querySelector('[data-field="password"]').value;
      const creationOwner = `${userState.uid}:${userState.token}`;
      const payload = await callApi('/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: card.querySelector('[data-field="username"]').value.trim(),
          fullName: values.fullName,
          studentId: card.querySelector('[data-field="studentId"]').value.trim(),
          email: card.querySelector('[data-field="email"]').value.trim(),
          password: initialPassword,
          role: values.role,
          companyName: values.role === 'enterprise' ? values.fullName : undefined,
          isAdmin: values.isAdmin,
          electrons: values.electrons,
          manetrons: values.manetrons,
          heat: values.heat,
        }),
      });
      if (`${userState.uid}:${userState.token}` !== creationOwner || !userState.isAdmin) return;
      adminExpandedUserId = String(payload.user?.id || '');
      card.querySelector('[data-field="password"]').value = '';
      window.FreeBbsAdminAccounts?.showCreated({
        username: payload.user.username,
        password: initialPassword,
      });
      setAdminMessage('用户创建成功', 3200);
      await loadAdminUsers();
      const createdCard = Array.from(adminUsers?.querySelectorAll('.admin-user-row') || []).find(
        (item) => item.dataset.userId === adminExpandedUserId,
      );
      if (createdCard) {
        setAdminUserCardStatus(createdCard, '账号已创建', 'success');
        createdCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }

    if (action === 'save') {
      setAdminUserCardStatus(card, '正在保存…');
      setAdminMessage('正在保存用户...');
      const updateOwner = `${userState.uid}:${userState.token}`;
      const trainingFields = card.querySelector('[data-admin-training-access]');
      let trainingAccess;
      if (trainingFields && !trainingFields.disabled) {
        const staffRole = trainingFields.querySelector('[data-field="trainingStaffRole"]').value;
        const revoked = trainingFields.querySelector('[data-field="trainingRevoked"]').checked;
        if (
          staffRole !== trainingFields.dataset.savedStaffRole ||
          String(revoked) !== trainingFields.dataset.savedRevoked
        ) {
          trainingAccess = { staffRole: staffRole || null, revoked };
        }
      }
      const payload = await callApi(`/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: values.fullName,
          role: values.role,
          companyName: values.role === 'enterprise' ? values.companyName : undefined,
          isAdmin: values.isAdmin,
          electrons: values.electrons,
          manetrons: values.manetrons,
          heat: values.heat,
          boardModeratorSlugs: values.boardModeratorSlugs,
          courseManagerSlugs: values.courseManagerSlugs,
          trainingAccess,
        }),
      });
      if (`${userState.uid}:${userState.token}` !== updateOwner || !userState.isAdmin) return;
      let savedUser = payload.user;
      let refreshFailed = false;
      if (!Array.isArray(savedUser?.certifications)) {
        try {
          const directory = await callApi('/admin/users', { method: 'GET' });
          savedUser = directory.users?.find((user) => String(user.id) === userId) || savedUser;
        } catch {
          refreshFailed = true;
        }
      }
      if (`${userState.uid}:${userState.token}` !== updateOwner || !userState.isAdmin) return;
      card.dataset.savedRole = savedUser?.role || values.role;
      if (trainingFields && savedUser?.trainingAccess) {
        const { staffRole, revoked } = savedUser.trainingAccess;
        trainingFields.dataset.savedStaffRole = staffRole || '';
        trainingFields.dataset.savedRevoked = String(revoked);
        trainingFields.querySelector('[data-field="trainingStaffRole"]').value = staffRole || '';
        trainingFields.querySelector('[data-field="trainingRevoked"]').checked = revoked;
      }
      if (Array.isArray(savedUser?.certifications)) {
        const savedCompanyName = getAdminCertifiedCompanyName(savedUser);
        const companyField = card.querySelector('[data-field="companyName"]');
        if (companyField) companyField.value = savedCompanyName;
      }
      card.classList.remove('is-dirty');
      refreshAdminCompanyField(card);
      refreshAdminUserCardSummary(card);
      setAdminUserCardStatus(
        card,
        `已保存 · ${new Intl.DateTimeFormat('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date())}`,
        'success',
      );
      setAdminMessage(
        refreshFailed ? '用户已保存，企业认证信息未能刷新，请刷新页面核对' : '用户已更新',
        refreshFailed ? 0 : 3200,
      );
      return;
    }

    if (action === 'delete') {
      window.clearTimeout(button.adminDeleteConfirmationTimer);
      setAdminUserCardStatus(card, '正在删除账号…', 'danger');
      setAdminMessage('正在删除用户...');
      await callApi(`/admin/users/${userId}`, {
        method: 'DELETE',
      });
      card.remove();
      adminExpandedUserId = '';
      updateAdminUserListFilters();
      setAdminMessage('用户已删除', 3200);
    }
  } catch (error) {
    if (action === 'delete') {
      resetAdminDeleteConfirmation(button, card);
    }
    setAdminUserCardStatus(card, error.message, 'danger');
    setAdminMessage(error.message);
  } finally {
    card.classList.remove('is-saving');
    card.removeAttribute('aria-busy');
    if (card.isConnected) {
      actionButtons.forEach((actionButton) => {
        actionButton.disabled = false;
      });
      mutableFields.forEach(({ field, wasDisabled }) => {
        field.disabled = wasDisabled;
      });
    }
  }
}

async function handleFortuneBonusToggle(event) {
  if (!isAdminUsersPage() || !userState.isAdmin || !fortuneBonusToggle) {
    return;
  }

  const enabled = event.target.checked;
  fortuneBonusToggle.disabled = true;
  setAdminMessage('正在更新运势开关...');

  try {
    const payload = await callApi('/admin/fortune-config', {
      method: 'PATCH',
      body: JSON.stringify({
        fortuneBonusEnabled: enabled,
      }),
    });

    userState.fortuneBonusEnabled = Boolean(payload.fortuneBonusEnabled);
    fortuneBonusToggle.checked = userState.fortuneBonusEnabled;
    setAdminMessage(userState.fortuneBonusEnabled ? '运势加成已开启' : '运势加成已关闭', 3200);
  } catch (error) {
    fortuneBonusToggle.checked = userState.fortuneBonusEnabled;
    setAdminMessage(error.message);
  } finally {
    fortuneBonusToggle.disabled = false;
  }
}

async function handleDiscussionBoardClick(event) {
  if (event.target.closest('[data-action="retry-discussion-boards"]')) {
    await loadDiscussionBoards();
    return;
  }
  const button = event.target.closest('[data-board-slug]');

  if (!button) {
    return;
  }

  discussionState.activeBoard = button.dataset.boardSlug || 'all';
  discussionState.nextMyCursor = '';
  discussionState.activePostId = '';
  discussionState.postRequestId += 1;
  renderDiscussionDetail(null);
  renderDiscussionBoards();
  renderDiscussionComposeBoards();
  restoreDiscussionBoardPosts(discussionState.activeBoard);
  await loadDiscussionPosts({
    autoOpen: false,
  });
}

async function handleDiscussionPostClick(event) {
  if (event.target.closest("[data-action='open-profile']")) {
    return;
  }

  if (event.target.closest("[data-action='retry-discussion-posts']")) {
    await Promise.all([
      discussionState.isFallback ? loadDiscussionBoards() : Promise.resolve(),
      loadDiscussionPosts(),
    ]);
    return;
  }

  if (event.target.closest("[data-action='reset-discussion-filter']")) {
    discussionState.viewMode = 'latest';
    renderDiscussionPosts();
    discussionFilterControls
      .find((control) => control.dataset.discussionSort === 'latest')
      ?.focus();
    return;
  }

  const likeButton = event.target.closest("[data-action='toggle-reaction']");

  if (likeButton) {
    event.preventDefault();
    event.stopPropagation();
    await toggleDiscussionReaction(
      likeButton.dataset.postId || '',
      likeButton.dataset.reactionType || 'smile',
    );
    return;
  }

  const pinButton = event.target.closest("[data-action='toggle-pin']");

  if (pinButton) {
    await toggleDiscussionPin(pinButton.dataset.postId || '', pinButton.dataset.pinned === '1');
    return;
  }

  const featureButton = event.target.closest("[data-action='toggle-feature']");

  if (featureButton) {
    await toggleDiscussionFeature(
      featureButton.dataset.postId || '',
      featureButton.dataset.featured === '1',
    );
    return;
  }

  const deleteButton = event.target.closest("[data-action='delete-post']");

  if (deleteButton) {
    event.preventDefault();
    event.stopPropagation();
    await deleteDiscussionPost(deleteButton.dataset.postId || '');
    return;
  }

  const button = event.target.closest('[data-post-id]');

  if (!button) {
    return;
  }

  const postId = button.dataset.postId || '';

  if (!postId) {
    return;
  }

  event.preventDefault();
  await loadDiscussionDetail(postId);
  window.requestAnimationFrame(() => {
    document.getElementById('discussion-detail-title')?.focus({
      preventScroll: true,
    });
  });
}

async function deleteDiscussionPost(postId) {
  if (!postId || !userState.isLoggedIn) {
    return;
  }

  if (!window.confirm('确认删除这篇帖子？')) {
    return;
  }

  const version = discussionState.sessionVersion;
  try {
    await callApi(`/discussion/posts/${encodeURIComponent(postId)}`, {
      method: 'DELETE',
    });

    if (version !== discussionState.sessionVersion) return;
    resetDiscussionData();
    if (!discussionState.activePostId) {
      discussionState.activePostId = '';
      renderDiscussionDetail(null);
      updateDiscussionQuery({
        board: discussionState.activeBoard,
        postId: '',
      });
    }

    renderDiscussionPosts();
    await loadDiscussionPosts({
      autoOpen: false,
    });
  } catch (error) {
    window.alert(error.message);
  }
}

async function toggleDiscussionPin(postId, pinned) {
  if (!postId || !userState.isLoggedIn) {
    return;
  }

  try {
    const payload = await callApi(`/discussion/posts/${encodeURIComponent(postId)}/pin`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned: !pinned }),
    });

    discussionState.posts = discussionState.posts.map((post) =>
      post.id === postId ? { ...post, isPinned: Boolean(payload.isPinned) } : post,
    );
    updateCachedDiscussionPost(postId, { isPinned: Boolean(payload.isPinned) });

    if (discussionState.activePost?.id === postId) {
      discussionState.activePost = {
        ...discussionState.activePost,
        isPinned: Boolean(payload.isPinned),
      };
      renderDiscussionDetail(discussionState.activePost);
    }

    await loadDiscussionPosts({ autoOpen: false });
  } catch (error) {
    window.alert(error.message);
  }
}

async function toggleDiscussionFeature(postId, featured) {
  if (!postId || !userState.isLoggedIn) {
    return;
  }

  try {
    const payload = await callApi(`/discussion/posts/${encodeURIComponent(postId)}/feature`, {
      method: 'PATCH',
      body: JSON.stringify({ featured: !featured }),
    });

    discussionState.posts = discussionState.posts.map((post) =>
      post.id === postId ? { ...post, isFeatured: Boolean(payload.isFeatured) } : post,
    );
    updateCachedDiscussionPost(postId, { isFeatured: Boolean(payload.isFeatured) });

    if (discussionState.activePost?.id === postId) {
      discussionState.activePost = {
        ...discussionState.activePost,
        isFeatured: Boolean(payload.isFeatured),
      };
      renderDiscussionDetail(discussionState.activePost);
    }

    await loadDiscussionPosts({ autoOpen: false });
  } catch (error) {
    window.alert(error.message);
  }
}

async function editActiveBoardDescription() {
  const board = getActiveDiscussionBoard();

  if (!board || board.slug === 'all' || !board.canModerate) {
    return;
  }

  const aboutBox = document.getElementById('discussion-board-about');

  if (!aboutBox || !discussionBoardAboutBody) {
    return;
  }

  if (aboutBox.classList.contains('is-editing')) {
    renderDiscussionBoardAbout();
    return;
  }

  const currentMarkdown = board.descriptionMarkdown || board.description || '';
  aboutBox.classList.add('is-editing');
  discussionBoardEdit.textContent = '取消';
  discussionBoardAboutBody.innerHTML = `
    <div class="discussion-board-edit-grid">
      <textarea class="discussion-board-description-input" rows="7" maxlength="10000">${escapeHtml(currentMarkdown)}</textarea>
      <div class="discussion-board-description-preview discussion-markdown-body"></div>
    </div>
    <div class="discussion-board-edit-actions">
      <p class="discussion-message" id="discussion-board-edit-message"></p>
      <button class="discussion-board-save" type="button" data-action="save-board-description">保存说明</button>
    </div>
  `;

  const input = discussionBoardAboutBody.querySelector('.discussion-board-description-input');
  const preview = discussionBoardAboutBody.querySelector('.discussion-board-description-preview');

  const renderPreview = () => {
    preview.innerHTML = renderMarkdownContent(input.value || '暂无说明。');
    enhanceMarkdownContent(preview);
  };

  input.addEventListener('input', renderPreview);
  renderPreview();
  input.focus();
}

async function saveActiveBoardDescription() {
  const board = getActiveDiscussionBoard();
  const aboutBox = document.getElementById('discussion-board-about');
  const input = discussionBoardAboutBody?.querySelector('.discussion-board-description-input');
  const message = document.getElementById('discussion-board-edit-message');

  if (!board || !board.canModerate || !input) {
    return;
  }

  const trimmed = input.value.trim();

  if (!trimmed) {
    if (message) {
      message.textContent = '版块说明不能为空';
    }
    return;
  }

  try {
    if (message) {
      message.textContent = '正在保存...';
    }

    const payload = await callApi(
      `/discussion/boards/${encodeURIComponent(board.slug)}/description`,
      {
        method: 'PATCH',
        body: JSON.stringify({ descriptionMarkdown: trimmed }),
      },
    );

    discussionState.boards = discussionState.boards.map((item) =>
      item.slug === board.slug ? { ...item, ...(payload.board || {}), canModerate: true } : item,
    );
    aboutBox?.classList.remove('is-editing');
    renderDiscussionBoards();
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

function renderModeratorUserRow(user) {
  const title = user.username || user.uid || `用户 ${user.id}`;
  const meta = [
    user.uid ? `uid ${user.uid}` : '',
    user.studentId ? `学号 ${user.studentId}` : '',
    user.email || '',
    user.fullName || '',
  ]
    .filter(Boolean)
    .join(' · ');

  return `
    <article class="discussion-moderator-row" data-user-id="${user.id}">
      <img class="discussion-moderator-avatar" src="${escapeHtml(getAvatarUrl(user.avatarPath))}" alt="${escapeHtml(title)} 的头像" />
      <div class="discussion-moderator-copy">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(meta || '无更多信息')}</span>
      </div>
      <button
        class="discussion-moderator-toggle ${user.isModerator ? 'is-active' : ''}"
        type="button"
        data-action="toggle-board-moderator"
        data-user-id="${user.id}"
        data-is-moderator="${user.isModerator ? '1' : '0'}"
      >${user.isModerator ? '移出版主' : '设为版主'}</button>
    </article>
  `;
}

async function loadBoardModeratorList(board) {
  const list = discussionBoardAboutBody?.querySelector('#discussion-moderator-list');
  const message = discussionBoardAboutBody?.querySelector('#discussion-moderator-message');

  if (!list) {
    return;
  }

  try {
    if (message) {
      message.textContent = '正在加载版主名单...';
    }

    const payload = await callApi(
      `/discussion/boards/${encodeURIComponent(board.slug)}/moderators`,
      {
        method: 'GET',
      },
    );
    const moderators = payload.moderators || [];
    list.innerHTML = moderators.length
      ? moderators.map(renderModeratorUserRow).join('')
      : `<p class="discussion-stats-muted">这个版块还没有单独设置版主。</p>`;

    if (message) {
      message.textContent = '';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

async function openBoardModeratorsPanel() {
  const board = getActiveDiscussionBoard();
  const aboutBox = document.getElementById('discussion-board-about');

  if (!board || board.slug === 'all' || !board.canManageModerators || !discussionBoardAboutBody) {
    return;
  }

  if (aboutBox?.classList.contains('is-managing-moderators')) {
    renderDiscussionBoardAbout();
    return;
  }

  aboutBox?.classList.remove('is-editing');
  aboutBox?.classList.add('is-managing-moderators');
  if (discussionBoardEdit) {
    discussionBoardEdit.textContent = '编辑';
  }
  if (discussionBoardModerators) {
    discussionBoardModerators.textContent = '关闭名单';
  }

  discussionBoardAboutBody.innerHTML = `
    <div class="discussion-moderator-panel">
      <div class="discussion-moderator-search">
        <input id="discussion-moderator-query" type="search" placeholder="按 uid、学号、用户名、邮箱或姓名搜索" />
        <button class="discussion-board-save" type="button" data-action="search-board-moderator">搜索</button>
      </div>
      <p class="discussion-message" id="discussion-moderator-message"></p>
      <div class="discussion-moderator-results" id="discussion-moderator-results"></div>
      <h3>当前版主</h3>
      <div class="discussion-moderator-list" id="discussion-moderator-list"></div>
    </div>
  `;

  discussionBoardAboutBody.querySelector('#discussion-moderator-query')?.focus();
  await loadBoardModeratorList(board);
}

async function searchBoardModeratorCandidates() {
  const board = getActiveDiscussionBoard();
  const input = discussionBoardAboutBody?.querySelector('#discussion-moderator-query');
  const results = discussionBoardAboutBody?.querySelector('#discussion-moderator-results');
  const message = discussionBoardAboutBody?.querySelector('#discussion-moderator-message');
  const query = input?.value.trim() || '';

  if (!board || !results || !message) {
    return;
  }

  if (query.length < 2) {
    message.textContent = '请输入至少 2 个字符';
    return;
  }

  try {
    message.textContent = '正在搜索...';
    const payload = await callApi(
      `/discussion/boards/${encodeURIComponent(board.slug)}/moderator-candidates?query=${encodeURIComponent(query)}`,
      {
        method: 'GET',
      },
    );
    const users = payload.users || [];
    results.innerHTML = users.length
      ? users.map(renderModeratorUserRow).join('')
      : `<p class="discussion-stats-muted">没有找到匹配用户。</p>`;
    message.textContent = '';
  } catch (error) {
    message.textContent = error.message;
  }
}

async function toggleBoardModerator(button) {
  const board = getActiveDiscussionBoard();
  const userId = Number(button.dataset.userId || 0);
  const isModerator = button.dataset.isModerator === '1';
  const message = discussionBoardAboutBody?.querySelector('#discussion-moderator-message');

  if (!board || !userId) {
    return;
  }

  button.disabled = true;

  try {
    if (message) {
      message.textContent = '正在更新版主名单...';
    }

    const payload = await callApi(
      `/discussion/boards/${encodeURIComponent(board.slug)}/moderators/${userId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isModerator: !isModerator }),
      },
    );

    button.dataset.isModerator = payload.isModerator ? '1' : '0';
    button.classList.toggle('is-active', Boolean(payload.isModerator));
    button.textContent = payload.isModerator ? '移出版主' : '设为版主';
    await loadBoardModeratorList(board);

    if (message) {
      message.textContent = '版主名单已更新';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
}

async function handleDiscussionCommentAction(button) {
  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }
  const commentId = Number(button.dataset.commentId);
  const deleting = button.dataset.action === 'delete-comment';
  const featuring = button.dataset.action === 'feature-comment';
  const postId = discussionState.activePostId;
  const { uid } = userState;
  if (discussionState.commentActionsPending.has(commentId)) return;
  if (deleting && !window.confirm('删除这条评论？已有回复会保留。')) return;
  discussionState.commentActionsPending.add(commentId);
  button.disabled = true;
  try {
    const payload = await callApi(
      `/discussion/comments/${commentId}${featuring ? '/feature' : deleting ? '' : '/like'}`,
      {
        method: featuring ? 'PATCH' : deleting ? 'DELETE' : 'POST',
        ...(featuring
          ? { body: JSON.stringify({ featured: button.dataset.featured !== '1' }) }
          : {}),
      },
    );
    if (postId !== discussionState.activePostId || uid !== userState.uid) return;
    if (featuring) {
      discussionState.comments = discussionState.comments.map((comment) =>
        comment.id === commentId ? { ...comment, isFeatured: payload.isFeatured } : comment,
      );
    } else if (deleting) {
      discussionOpenReplyByPost.delete(String(postId));
      const count = Number(payload.commentCount);
      updateCachedDiscussionPost(postId, { commentCount: count });
      if (discussionState.activePost) discussionState.activePost.commentCount = count;
      const countNode = discussionDetail.querySelector('.discussion-comment-count strong');
      if (countNode) countNode.textContent = count;
      await loadDiscussionComments(postId);
      renderDiscussionPosts();
    } else {
      discussionState.comments = discussionState.comments.map((comment) =>
        comment.id === commentId
          ? { ...comment, likedByMe: payload.active, likeCount: payload.likeCount }
          : comment,
      );
    }
    const message = document.getElementById('discussion-comment-action-status');
    if (message) message.textContent = deleting ? '评论已删除，已有回复保留。' : '';
  } catch (error) {
    if (postId === discussionState.activePostId && uid === userState.uid) {
      const message = document.getElementById('discussion-comment-action-status');
      if (message) message.textContent = error.message;
    }
  } finally {
    discussionState.commentActionsPending.delete(commentId);
    button.disabled = false;
    if (postId === discussionState.activePostId && uid === userState.uid)
      renderDiscussionComments();
  }
}

async function handleDiscussionDetailClick(event) {
  const retryComments = event.target.closest('[data-action="retry-comments"]');
  if (retryComments) {
    await loadDiscussionComments(discussionState.activePostId);
    return;
  }
  const loginButton = event.target.closest('[data-action="login-to-read"]');
  if (loginButton) {
    showDiscussionLoginDialog(discussionState.activePostId);
    return;
  }
  const loginRequiredInput = event.target.closest('[data-action="toggle-login-required"]');
  if (loginRequiredInput) {
    const version = discussionState.sessionVersion;
    const postId = loginRequiredInput.dataset.postId;
    const loginRequired = loginRequiredInput.checked;
    loginRequiredInput.disabled = true;
    try {
      const payload = await callApi(
        `/discussion/posts/${encodeURIComponent(postId)}/login-required`,
        {
          method: 'PATCH',
          body: JSON.stringify({ loginRequired }),
        },
      );
      if (version !== discussionState.sessionVersion) return;
      updateCachedDiscussionPost(postId, { loginRequired: payload.loginRequired });
      if (discussionState.activePost?.id === postId)
        discussionState.activePost.loginRequired = payload.loginRequired;
    } catch (error) {
      loginRequiredInput.checked = !loginRequired;
      window.alert(error.message);
    } finally {
      loginRequiredInput.disabled = false;
    }
    return;
  }
  const visibilityButton = event.target.closest('[data-action="toggle-visibility"]');
  if (visibilityButton) {
    await toggleDiscussionVisibility(visibilityButton);
    return;
  }
  const threadToggle = event.target.closest('[data-action="toggle-comment-thread"]');
  if (threadToggle) {
    const rootCommentId = Number(threadToggle.dataset.threadRoot || 0);
    const comment = getDiscussionCommentById(rootCommentId);
    if (!comment || !rootCommentId) return;
    event.preventDefault();
    const expanded = !discussionBranchExpanded(comment);
    const threadKey = getDiscussionReplyThreadKey(rootCommentId);
    if (expanded) {
      discussionState.expandedReplyThreads.add(threadKey);
      discussionState.collapsedReplyThreads.delete(threadKey);
    } else {
      discussionState.expandedReplyThreads.delete(threadKey);
      discussionState.collapsedReplyThreads.add(threadKey);
    }
    const anchor = document.getElementById(`comment-${rootCommentId}`);
    const beforeTop = anchor?.getBoundingClientRect().top;
    updateDiscussionThreadVisibility();
    if (!expanded && anchor) {
      const headerToggle = anchor.querySelector('.discussion-comment-thread-toggle');
      headerToggle?.focus({ preventScroll: true });
      const desiredTop = Math.max(140, Math.min(beforeTop, window.innerHeight - 100));
      window.scrollBy({
        top: anchor.getBoundingClientRect().top - desiredTop,
        behavior: 'instant',
      });
    }
    return;
  }
  const commentAction = event.target.closest(
    '[data-action="like-comment"], [data-action="delete-comment"], [data-action="feature-comment"]',
  );
  if (commentAction) {
    await handleDiscussionCommentAction(commentAction);
    return;
  }
  const inspect = event.target.closest('[data-action="inspect-anonymous-author"]');
  if (inspect) {
    const postId = discussionState.activePostId;
    const { uid } = userState;
    inspect.disabled = true;
    try {
      const payload = await callApi(
        `/admin/discussion/posts/${encodeURIComponent(postId)}/author`,
        { method: 'GET' },
      );
      if (postId !== discussionState.activePostId || uid !== userState.uid || !userState.isAdmin)
        return;
      const node = document.getElementById('discussion-anonymous-author-result');
      if (node)
        node.textContent = `${payload.author.username} · ${payload.author.uid} · ${payload.author.student_id || ''}`;
    } catch (error) {
      if (postId === discussionState.activePostId) {
        const node = document.getElementById('discussion-anonymous-author-result');
        if (node) node.textContent = error.message;
      }
    } finally {
      inspect.disabled = false;
    }
    return;
  }
  const replyButton = event.target.closest("[data-action='reply-comment']");

  if (replyButton) {
    if (!userState.isLoggedIn) {
      openModal('login');
      return;
    }

    const commentId = Number(replyButton.dataset.commentId || 0);
    const authorName = replyButton.dataset.authorName || '这条评论';
    const slot = discussionDetail.querySelector(`[data-reply-slot="${commentId}"]`);

    if (!slot) {
      return;
    }

    const postId = String(discussionState.activePostId || '');
    if (slot.innerHTML.trim()) {
      discussionOpenReplyByPost.delete(postId);
      slot.innerHTML = '';
      return;
    }

    discussionDetail.querySelectorAll('.discussion-reply-form').forEach((form) => {
      const context = getDiscussionCommentFormContext(form);
      if (context?.input) {
        rememberDiscussionCommentDraft(
          context.postId,
          context.parentCommentId,
          context.input.value,
        );
      }
    });
    discussionDetail.querySelectorAll('.discussion-comment-reply-slot').forEach((node) => {
      node.innerHTML = '';
    });
    discussionOpenReplyByPost.set(postId, commentId);
    mountDiscussionReplyForm(slot, postId, commentId, authorName, {
      focus: true,
    });
    return;
  }

  const likeButton = event.target.closest("[data-action='toggle-reaction']");

  if (likeButton) {
    await toggleDiscussionReaction(
      likeButton.dataset.postId || '',
      likeButton.dataset.reactionType || 'smile',
    );
    return;
  }

  const pinButton = event.target.closest("[data-action='toggle-pin']");

  if (pinButton) {
    await toggleDiscussionPin(pinButton.dataset.postId || '', pinButton.dataset.pinned === '1');
    return;
  }

  const featureButton = event.target.closest("[data-action='toggle-feature']");

  if (featureButton) {
    await toggleDiscussionFeature(
      featureButton.dataset.postId || '',
      featureButton.dataset.featured === '1',
    );
    return;
  }

  const deleteButton = event.target.closest("[data-action='delete-post']");

  if (deleteButton) {
    await deleteDiscussionPost(deleteButton.dataset.postId || '');
    return;
  }

  const button = event.target.closest("[data-action='close-detail']");

  if (!button) {
    return;
  }

  const previousPostId = String(discussionState.activePostId || '');
  const returnPosition = discussionState.listReturnPosition;
  discussionState.postRequestId += 1;
  discussionState.activePostId = '';
  renderDiscussionPosts();
  renderDiscussionDetail(null);
  updateDiscussionQuery({
    board: discussionState.activeBoard,
    postId: '',
  });
  window.requestAnimationFrame(() => {
    if (
      returnPosition &&
      returnPosition.board === discussionState.activeBoard &&
      returnPosition.scope === discussionState.scope
    ) {
      window.scrollTo({ top: returnPosition.top, behavior: 'instant' });
    } else {
      discussionLayout?.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
    const titleButton = Array.from(
      discussionPostList?.querySelectorAll('.discussion-post-title') || [],
    ).find((candidate) => candidate.dataset.postId === previousPostId);
    titleButton?.focus({
      preventScroll: true,
    });
  });
}

async function handleDiscussionCommentSubmit(event) {
  const form = event.target.closest('.discussion-comment-form');

  if (!form || !discussionState.activePostId) {
    return;
  }

  event.preventDefault();

  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  const input = form.querySelector('.discussion-comment-input');
  const message = form.querySelector('.discussion-comment-message');
  const parentCommentId = Number(form.dataset.parentCommentId || 0);
  const submittedInput = input?.value || '';
  const contentMarkdown = submittedInput.trim();
  const postId = String(form.dataset.postId || discussionState.activePostId);
  const submitButton = form.querySelector('[type="submit"]');
  const submittedToken = userState.token;
  const submissionBody = { contentMarkdown, parentCommentId: parentCommentId || undefined };
  let requestId;
  const submittedUid = userState.uid;
  const submittedVersion = discussionState.sessionVersion;
  const detailRequest = discussionState.postRequestId;
  const isCurrent = () =>
    userState.isLoggedIn &&
    submittedToken === userState.token &&
    submittedUid === userState.uid &&
    submittedVersion === discussionState.sessionVersion &&
    detailRequest === discussionState.postRequestId &&
    postId === String(discussionState.activePostId);

  if (!contentMarkdown) {
    if (message) {
      message.textContent = parentCommentId ? '请输入回复内容' : '请输入评论内容';
    }
    input?.focus();
    return;
  }

  rememberDiscussionCommentDraft(postId, parentCommentId, input?.value || '');

  if (message) {
    message.dataset.moderationSubmissionId = '';
    message.textContent = parentCommentId ? '正在发布回复...' : '正在发布评论...';
  }
  form.setAttribute('aria-busy', 'true');
  if (submitButton) {
    submitButton.disabled = true;
  }

  try {
    if (typeof window.FreeBbsModerationNotice?.confirm !== 'function')
      throw new Error('审核说明尚未加载，请刷新页面后重试。');
    const moderationNoticeVersion = await window.FreeBbsModerationNotice.confirm({
      callApi,
      isCurrent,
    });
    if (!isCurrent()) return;
    requestId = moderationSubmissionRequestId('comment', {
      postId,
      ...submissionBody,
      moderationNoticeVersion,
    });
    const payload = await callApi(`/discussion/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        ...submissionBody,
        requestId,
        moderationNoticeVersion,
      }),
    });

    if (!isCurrent()) return;
    if (payload.moderation) {
      showModerationSubmitted(payload, message);
      completeModerationSubmission(requestId);
      if (
        ['pending', 'approved'].includes(payload.moderation.status) &&
        !payload.moderation.evidenceExpired &&
        input?.value === submittedInput
      )
        clearDiscussionCommentComposer(form);
      return;
    }
    completeModerationSubmission(requestId);
    const refreshComments = discussionState.commentsStatus !== 'ready';
    const newComments = [payload.comment].filter(Boolean);
    discussionState.comments = [...discussionState.comments, ...newComments];
    const addedCommentCount = newComments.length;
    if (discussionState.activePost) {
      discussionState.activePost.commentCount =
        Number(discussionState.activePost.commentCount || 0) + addedCommentCount;
    }
    discussionState.posts = discussionState.posts.map((post) =>
      post.id === discussionState.activePostId
        ? {
            ...post,
            commentCount: Number(post.commentCount || 0) + addedCommentCount,
          }
        : post,
    );
    clearDiscussionCommentComposer(form);
    form.dispatchEvent(new CustomEvent('discussion:comment-published', { bubbles: true }));
    if (parentCommentId) {
      discussionOpenReplyByPost.delete(postId);
      expandDiscussionReplyThreadForComment(parentCommentId);
    }
    if (message) {
      message.textContent = payload.message || (parentCommentId ? '回复已发布' : '评论已发布');
    }
    renderDiscussionPosts();
    if (refreshComments) await loadDiscussionComments(postId);
    else renderDiscussionComments();
    if (!isCurrent()) return;
    if (payload.maxPending || shouldWaitForMaxReply(contentMarkdown)) {
      pollDiscussionCommentsForMax(discussionState.activePostId, payload.comment?.id, message, {
        imageGeneration: window.FreeBbsMaxImageResults?.isRequest(contentMarkdown),
      });
    }
  } catch (error) {
    if (isCurrent() && message) {
      message.textContent = error.message;
    }
  } finally {
    form.removeAttribute('aria-busy');
    if (submitButton) {
      submitButton.disabled = false;
    }
  }
}

async function handleDiscussionCreateToggle() {
  if (!isCurrentPath('/publish')) {
    window.location.href = `/publish?board=${encodeURIComponent(discussionState.activeBoard)}`;
    return;
  }
  if (!discussionComposeForm) {
    return;
  }

  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  if (discussionState.isFallback) {
    setDiscussionMessage('正在重新连接讨论后端...');
    await loadDiscussionBoards();

    if (discussionState.isFallback) {
      setDiscussionMessage('讨论后端暂不可用，请确认后端已启动并刷新重试');
      return;
    }

    setDiscussionMessage('');
  }

  discussionComposeForm.classList.toggle('hidden');
  if (!discussionComposeForm.classList.contains('hidden')) {
    discussionComposeTitle?.focus();
  }
}

async function handleDiscussionComposeSubmit(event) {
  if (!discussionComposeForm) {
    return;
  }

  event.preventDefault();
  if (discussionComposeForm.dataset.submitting === 'true') return;

  if (!userState.isLoggedIn) {
    openModal('login');
    return;
  }

  if (discussionState.isFallback) {
    setDiscussionMessage('讨论后端暂不可用，无法发布帖子');
    return;
  }

  if (discussionComposeMessage) discussionComposeMessage.dataset.moderationSubmissionId = '';
  setDiscussionMessage('正在发布帖子...');
  const submittedUid = userState.uid;
  const submittedToken = userState.token;
  const draftSnapshot = () =>
    JSON.stringify([
      discussionComposeBoard.value,
      discussionComposeTitle.value,
      discussionComposeContent.value,
      document.getElementById('discussion-login-required')?.checked,
      document.getElementById('discussion-anonymous')?.checked,
    ]);
  const submittedDraft = draftSnapshot();
  const submissionBody = {
    boardSlug: discussionComposeBoard.value,
    loginRequired: document.getElementById('discussion-login-required')?.checked !== false,
    isAnonymous:
      discussionComposeBoard.value === 'daily' &&
      Boolean(document.getElementById('discussion-anonymous')?.checked),
    title: discussionComposeTitle.value.trim(),
    contentMarkdown: discussionComposeContent.value,
  };
  let requestId;
  const submitButton =
    discussionComposeForm.querySelector('button[type="submit"]') ||
    document.querySelector('button[form="discussion-compose-form"]');
  discussionComposeForm.dataset.submitting = 'true';
  discussionComposeForm.setAttribute('aria-busy', 'true');
  if (submitButton) submitButton.disabled = true;

  try {
    const isCurrent = () =>
      userState.isLoggedIn && userState.uid === submittedUid && userState.token === submittedToken;
    if (typeof window.FreeBbsModerationNotice?.confirm !== 'function')
      throw new Error('审核说明尚未加载，请刷新页面后重试。');
    const moderationNoticeVersion = await window.FreeBbsModerationNotice.confirm({
      callApi,
      isCurrent,
    });
    if (!isCurrent()) return;
    requestId = moderationSubmissionRequestId('post', {
      ...submissionBody,
      moderationNoticeVersion,
    });
    const payload = await callApi('/discussion/posts', {
      method: 'POST',
      body: JSON.stringify({
        ...submissionBody,
        requestId,
        moderationNoticeVersion,
      }),
    });

    if (
      !userState.isLoggedIn ||
      userState.uid !== submittedUid ||
      userState.token !== submittedToken
    )
      return;
    if (showModerationSubmitted(payload)) {
      completeModerationSubmission(requestId);
      if (
        ['pending', 'approved'].includes(payload.moderation.status) &&
        !payload.moderation.evidenceExpired &&
        draftSnapshot() === submittedDraft
      ) {
        discussionComposeForm.dispatchEvent(new CustomEvent('discussion:submitted'));
        discussionComposeForm.reset();
        renderDiscussionUploadPreviews();
      }
      return;
    }
    completeModerationSubmission(requestId);
    setDiscussionMessage(payload.message || '帖子发布成功');
    discussionComposeForm.dispatchEvent(
      new CustomEvent('discussion:published', { detail: { post: payload.post } }),
    );
    discussionComposeForm.reset();
    if (isCurrentPath('/publish')) {
      window.location.href = `/discussion?post=${encodeURIComponent(payload.post.id)}&board=${encodeURIComponent(payload.post.board.slug)}`;
      return;
    }
    syncDiscussionAnonymousOption();
    discussionComposeForm.classList.add('hidden');
    discussionState.activeBoard = payload.post.board.slug;
    discussionState.activePostId = payload.post.id;
    await loadDiscussionPosts({
      autoOpen: false,
    });
    renderDiscussionDetail(payload.post);
    updateDiscussionQuery({
      board: discussionState.activeBoard,
      postId: discussionState.activePostId,
    });
  } catch (error) {
    if (!userState.isLoggedIn || userState.uid !== submittedUid) return;
    setDiscussionMessage(error.message);
    discussionComposeForm.classList.remove('hidden');
  } finally {
    delete discussionComposeForm.dataset.submitting;
    discussionComposeForm.removeAttribute('aria-busy');
    if (submitButton) submitButton.disabled = false;
  }
}

function insertTextAtTextarea(textarea, text) {
  if (!textarea) {
    return;
  }

  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  const prefix = before && !before.endsWith('\n') ? '\n' : '';
  const suffix = after && !after.startsWith('\n') ? '\n' : '';
  textarea.value = `${before}${prefix}${text}${suffix}${after}`;
  const cursor = before.length + prefix.length + text.length;
  textarea.focus();
  textarea.setSelectionRange(cursor, cursor);
}

async function resizeImageFileToWebp(file) {
  if (!file?.type?.startsWith('image/')) {
    throw new Error('请选择图片文件');
  }

  const readOriginalFile = () =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });

  let source;

  try {
    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(file);
    } else {
      source = await new Promise((resolve, reject) => {
        const image = new Image();
        const objectUrl = URL.createObjectURL(file);
        image.onload = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(image);
        };
        image.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          reject(new Error('读取图片失败'));
        };
        image.src = objectUrl;
      });
    }
  } catch {
    return readOriginalFile();
  }

  if (!source?.width || !source?.height) {
    return readOriginalFile();
  }

  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');

  if (!context) {
    source.close?.();
    return readOriginalFile();
  }

  context.drawImage(source, 0, 0, width, height);
  source.close?.();

  const blob = await new Promise((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/webp', 0.82);
  });

  if (!blob || !blob.type || blob.type.toLowerCase() !== 'image/webp') {
    return readOriginalFile();
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

async function uploadDiscussionImage(file) {
  if (!userState.isLoggedIn) {
    openModal('login');
    return '';
  }

  setDiscussionMessage(`正在处理图片：${file.name || 'image'}`);
  const imageDataUrl = await resizeImageFileToWebp(file);
  const uploadToken = userState.token;
  setDiscussionMessage(`正在上传图片：${file.name || 'image'}`);
  const payload = await callApi('/discussion/uploads/images', {
    method: 'POST',
    body: JSON.stringify({ imageDataUrl }),
  });

  if (uploadToken !== userState.token || !userState.isLoggedIn)
    throw new Error('登录状态已变化，请重新上传。');
  const id = moderationAttachmentId(payload.url);
  if (id) moderationImagePreviews.set(id, { token: uploadToken, url: imageDataUrl });
  return payload.url || '';
}

async function insertDiscussionImages(files) {
  const imageFiles = Array.from(files || []).filter((file) => file.type.startsWith('image/'));

  if (!imageFiles.length) {
    return;
  }

  try {
    for (const file of imageFiles) {
      const url = await uploadDiscussionImage(file);

      if (url) {
        insertTextAtTextarea(
          discussionComposeContent,
          `![${file.name ? file.name.replace(/\.[^.]+$/, '') : '图片'}](${getAvatarUrl(url)})`,
        );
      }
    }

    setDiscussionMessage('图片已插入正文');
    renderDiscussionUploadPreviews();
  } catch (error) {
    setDiscussionMessage(error.message);
  }
}

async function handleDiscussionPaste(event) {
  const files = Array.from(event.clipboardData?.files || []).filter((file) =>
    file.type.startsWith('image/'),
  );

  if (!files.length) {
    return;
  }

  event.preventDefault();
  await insertDiscussionImages(files);
}

async function writeClipboardText(text) {
  await navigator.clipboard.writeText(String(text || ''));
}

async function writeClipboardHtml(html, text) {
  if (navigator.clipboard?.write && window.ClipboardItem) {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      }),
    ]);
    return;
  }

  await writeClipboardText(text);
}

function markdownToPlainText(markdown) {
  return String(markdown || '')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_match, code) => `\n${code.trimEnd()}\n`)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '- ')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .trim();
}

function hasCjkText(value) {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ''));
}

function normalizeWordStrongSpacing(root) {
  root.querySelectorAll('strong, b').forEach((strong) => {
    strong.textContent = strong.textContent.trim();

    const previous = strong.previousSibling;
    if (
      previous?.nodeType === Node.TEXT_NODE &&
      /\s$/.test(previous.textContent || '') &&
      hasCjkText(`${previous.textContent}${strong.textContent}`)
    ) {
      previous.textContent = previous.textContent.replace(/\s+$/, '');
    }

    const next = strong.nextSibling;
    if (
      next?.nodeType === Node.TEXT_NODE &&
      /^\s/.test(next.textContent || '') &&
      hasCjkText(`${strong.textContent}${next.textContent}`)
    ) {
      next.textContent = next.textContent.replace(/^\s+/, '');
    }
  });
}

function applyWordThreeLineTables(root) {
  root.querySelectorAll('table').forEach((table) => {
    table.setAttribute('width', '100%');
    table.setAttribute(
      'style',
      'border-collapse:collapse;width:100%;margin:8pt 0;border-top:1.5pt solid #000;border-bottom:1.5pt solid #000;mso-table-lspace:0pt;mso-table-rspace:0pt;',
    );

    table.querySelectorAll('th, td').forEach((cell) => {
      cell.setAttribute(
        'style',
        'padding:5pt 6pt;border-left:0;border-right:0;border-top:0;border-bottom:0;vertical-align:top;',
      );
    });

    const headerCells = table.querySelectorAll('thead th');
    headerCells.forEach((cell) => {
      cell.setAttribute(
        'style',
        'padding:5pt 6pt;border-left:0;border-right:0;border-top:0;border-bottom:1pt solid #000;vertical-align:top;font-weight:bold;',
      );
    });

    if (!headerCells.length) {
      table.querySelectorAll('tr:first-child th, tr:first-child td').forEach((cell) => {
        cell.setAttribute(
          'style',
          'padding:5pt 6pt;border-left:0;border-right:0;border-top:0;border-bottom:1pt solid #000;vertical-align:top;font-weight:bold;',
        );
      });
    }
  });
}

function buildWordHighlightedCodeNodes(code, rawText) {
  return buildWordHighlightedCodeNodesForLanguage(getCodeBlockLanguage(code), rawText);
}

function buildWordHighlightedCodeNodesForLanguage(language, rawText) {
  const highlighter = window.hljs;

  if (language && highlighter?.highlight && highlighter.getLanguage?.(language)) {
    const template = document.createElement('template');
    template.innerHTML = highlighter.highlight(String(rawText || ''), {
      language,
      ignoreIllegals: true,
    }).value;
    return Array.from(template.content.childNodes);
  }

  return [document.createTextNode(String(rawText || ''))];
}

function appendWordCodeWithBreaks(cell, nodes) {
  const appendTextWithBreaks = (text) => {
    String(text || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .forEach((line, index) => {
        if (index) {
          cell.append(document.createElement('br'));
        }
        const chunks = String(line || ' ').match(/.{1,72}/g) || [' '];
        chunks.forEach((chunk, chunkIndex) => {
          if (chunkIndex) {
            cell.append(document.createElement('wbr'));
          }
          cell.append(document.createTextNode(chunk));
        });
      });
  };

  nodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      appendTextWithBreaks(node.textContent);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const span = document.createElement('span');
    span.className = node.className || '';
    span.innerHTML = '';
    appendWordCodeWithBreaks(span, Array.from(node.childNodes));
    cell.append(span);
  });
}

function createWordCodeTable(text, language = '') {
  const table = document.createElement('table');
  table.setAttribute('width', '100%');
  table.setAttribute('border', '1');
  table.setAttribute('cellspacing', '0');
  table.setAttribute('cellpadding', '0');
  table.setAttribute(
    'style',
    'border-collapse:collapse;width:100%;max-width:100%;table-layout:fixed;margin:8pt 0;mso-width-percent:1000;mso-table-lspace:0pt;mso-table-rspace:0pt;border:1pt solid #8a8f98;mso-border-alt:solid #8a8f98 .75pt;',
  );
  table.innerHTML = `
    <colgroup>
      <col width="100%" style="width:100%;" />
    </colgroup>
    <tbody>
      <tr>
        <td width="100%" style="width:100%;max-width:100%;border:1pt solid #8a8f98;mso-border-alt:solid #8a8f98 .75pt;padding:8pt;background:transparent;font-family:Consolas,'Courier New',monospace;font-size:9.5pt;line-height:1.35;word-break:break-word;word-wrap:break-word;overflow-wrap:break-word;"></td>
      </tr>
    </tbody>
  `;
  appendWordCodeWithBreaks(
    table.querySelector('td'),
    buildWordHighlightedCodeNodesForLanguage(normalizeCodeLanguageName(language), text),
  );
  return table;
}

function buildWordDocumentHtml(bodyHtml) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body,p,li,td,th{font-family:"Times New Roman",SimSun,serif;mso-ascii-font-family:"Times New Roman";mso-hansi-font-family:"Times New Roman";mso-fareast-font-family:SimSun;} strong,b{font-weight:bold;}.hljs-keyword,.hljs-selector-tag,.hljs-built_in{color:#cf222e;}.hljs-title,.hljs-title.function_{color:#8250df;}.hljs-string,.hljs-attr{color:#0a3069;}.hljs-number,.hljs-literal{color:#0550ae;}.hljs-comment{color:#6e7781;font-style:italic;}.hljs-meta,.hljs-preprocessor{color:#953800;}.hljs-type,.hljs-class .hljs-title{color:#116329;}</style></head><body style="font-family:'Times New Roman',SimSun,serif;mso-ascii-font-family:'Times New Roman';mso-hansi-font-family:'Times New Roman';mso-fareast-font-family:SimSun;font-size:11pt;line-height:1.55;">${bodyHtml}</body></html>`;
}

function buildWordHtmlFromMarkdown(markdown) {
  const template = document.createElement('template');
  template.innerHTML = renderMarkdownContent(markdown);
  normalizeWordStrongSpacing(template.content);
  applyWordThreeLineTables(template.content);

  template.content.querySelectorAll('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    const text = code?.textContent || pre.textContent || '';
    pre.replaceWith(createWordCodeTable(text, getCodeBlockLanguage(code)));
  });

  template.content.querySelectorAll('code').forEach((code) => {
    code.setAttribute(
      'style',
      "font-family:Consolas,'Courier New',monospace;background:transparent;padding:0;",
    );
  });

  return buildWordDocumentHtml(template.innerHTML);
}

function escapeLatexText(value) {
  return String(value || '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%#_{}])/g, '\\$1')
    .replace(/\$/g, '\\$')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function escapeLatexInline(value) {
  return String(value || '')
    .split(/(\$\$[\s\S]+?\$\$|\$[^\n$]+?\$)/g)
    .map((part) => {
      if (/^\$\$[\s\S]+\$\$$/.test(part) || /^\$[^\n$]+\$$/.test(part)) {
        return part;
      }

      return escapeLatexText(part)
        .replace(/\*\*([^*]+)\*\*/g, '\\textbf{$1}')
        .replace(/\*([^*]+)\*/g, '\\emph{$1}')
        .replace(/`([^`]+)`/g, '\\texttt{$1}')
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 (\\url{$2})');
    })
    .join('');
}

function latexListingLanguage(language) {
  const normalized = normalizeCodeLanguageName(language);

  if (normalized === 'python') {
    return 'Python';
  }

  if (normalized === 'java') {
    return 'Java';
  }

  if (normalized === 'c') {
    return 'C';
  }

  if (normalized === 'cpp') {
    return 'C++';
  }

  if (normalized === 'matlab') {
    return 'Matlab';
  }

  return '';
}

function markdownToLatexBody(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const output = [];
  let inCode = false;
  let codeLanguage = '';
  let inList = false;

  const closeList = () => {
    if (inList) {
      output.push('\\end{itemize}');
      inList = false;
    }
  };

  lines.forEach((line) => {
    const fence = line.match(/^```([^\s`]*)/);

    if (fence) {
      if (inCode) {
        output.push('\\end{lstlisting}');
        inCode = false;
        codeLanguage = '';
      } else {
        closeList();
        codeLanguage = latexListingLanguage(fence[1]);
        output.push(`\\begin{lstlisting}${codeLanguage ? `[language=${codeLanguage}]` : ''}`);
        inCode = true;
      }
      return;
    }

    if (inCode) {
      output.push(line);
      return;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeList();
      const command =
        heading[1].length === 1
          ? 'section'
          : heading[1].length === 2
            ? 'subsection'
            : 'subsubsection';
      output.push(`\\${command}{${escapeLatexInline(heading[2])}}`);
      return;
    }

    const listItem = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.+)$/);
    if (listItem) {
      if (!inList) {
        output.push('\\begin{itemize}');
        inList = true;
      }
      output.push(`\\item ${escapeLatexInline(listItem[1])}`);
      return;
    }

    closeList();

    if (!line.trim()) {
      output.push('');
      return;
    }

    output.push(escapeLatexInline(line.replace(/^>\s?/, '')));
  });

  if (inCode) {
    output.push('\\end{lstlisting}');
  }
  closeList();
  return output.join('\n');
}

function buildLatexDocument(markdown) {
  const author = userState.username || userState.fullName || 'FREE-BBS 用户';

  return `\\documentclass[UTF8]{ctexart}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
\\usepackage{hyperref}
\\usepackage{listings}
\\lstset{
  basicstyle=\\ttfamily\\small,
  breaklines=true,
  frame=single,
  columns=fullflexible
}
\\title{Max 回复}
\\author{${escapeLatexText(author)}}
\\date{\\today}

\\begin{document}
\\maketitle

${markdownToLatexBody(markdown)}

\\end{document}
`;
}

function closeAiCopyMenus(exceptMenu = null) {
  document.querySelectorAll('.aichat-copy-menu').forEach((menu) => {
    if (menu !== exceptMenu) {
      menu.classList.add('hidden');
    }
  });
}

function closeCodeCopyMenus(exceptMenu = null) {
  document.querySelectorAll('.code-copy-menu').forEach((menu) => {
    if (menu !== exceptMenu) {
      menu.classList.add('hidden');
    }
  });
}

function buildCodeLatexListing(code, language = '') {
  const listingLanguage = latexListingLanguage(language);
  return `\\begin{lstlisting}${listingLanguage ? `[language=${listingLanguage}]` : ''}
${String(code || '').replace(/\\end\{lstlisting\}/g, '\\end {lstlisting}')}
\\end{lstlisting}
`;
}

function buildCodeWordHtml(code, language = '') {
  const container = document.createElement('div');
  container.append(createWordCodeTable(code, language));
  return buildWordDocumentHtml(container.innerHTML);
}

async function copyCodeText(code, language, format) {
  if (format === 'latex') {
    await writeClipboardText(buildCodeLatexListing(code, language));
    return;
  }

  if (format === 'word') {
    await writeClipboardHtml(buildCodeWordHtml(code, language), code);
    return;
  }

  await writeClipboardText(code);
}

async function copyAiMessage(article, format) {
  const markdown = article?.dataset.markdown || '';

  if (format === 'markdown') {
    await writeClipboardText(markdown);
    return;
  }

  if (format === 'word') {
    await writeClipboardHtml(buildWordHtmlFromMarkdown(markdown), markdownToPlainText(markdown));
    return;
  }

  if (format === 'latex') {
    await writeClipboardText(buildLatexDocument(markdown));
    return;
  }

  await writeClipboardText(markdownToPlainText(markdown));
}

async function handleAiMessageCopyClick(event) {
  const toggle = event.target.closest("[data-action='toggle-ai-copy-menu']");

  if (toggle) {
    const menu = toggle.closest('.aichat-copy-control')?.querySelector('.aichat-copy-menu');
    if (!menu) {
      return;
    }

    const isHidden = menu.classList.contains('hidden');
    closeAiCopyMenus(menu);
    menu.classList.toggle('hidden', !isHidden);
    event.stopPropagation();
    return;
  }

  const option = event.target.closest("[data-action='copy-ai-message']");

  if (!option) {
    closeAiCopyMenus();
    return;
  }

  const article = option.closest('.aichat-message-assistant');
  const button = article?.querySelector('.aichat-copy-button');
  const originalTitle = button?.title || '复制';

  try {
    const format = option.dataset.copyFormat;
    await copyAiMessage(article, format);
    showCopySuccessPopup(format);
    if (button) {
      button.title = '已复制';
      window.setTimeout(() => {
        button.title = originalTitle;
      }, 1200);
    }
  } catch {
    if (button) {
      button.title = '复制失败';
      window.setTimeout(() => {
        button.title = originalTitle;
      }, 1200);
    }
  } finally {
    closeAiCopyMenus();
  }
}

async function handleCodeCopyClick(event) {
  const toggle = event.target.closest("[data-action='toggle-code-copy-menu']");

  if (toggle) {
    const menu = toggle.parentElement?.querySelector('.code-copy-menu');
    if (!menu) {
      return;
    }

    const isHidden = menu.classList.contains('hidden');
    closeCodeCopyMenus(menu);
    menu.classList.toggle('hidden', !isHidden);
    event.stopPropagation();
    return;
  }

  const option = event.target.closest("[data-action='copy-code']");

  if (!option) {
    closeCodeCopyMenus();
    return;
  }

  const container = option.closest('pre, .code-run-result');
  const button = container?.querySelector("[data-action='toggle-code-copy-menu']");
  const code = button?.dataset.code || '';
  const language = button?.dataset.language || '';
  const originalTitle = button?.title || '复制代码';

  try {
    const format = option.dataset.copyFormat;
    await copyCodeText(code, language, format);
    showCopySuccessPopup(format);
    if (button) {
      button.title = '已复制';
    }
    window.setTimeout(() => {
      if (button) {
        button.title = originalTitle;
      }
    }, 1200);
  } catch {
    if (button) {
      button.title = '复制失败';
    }
    window.setTimeout(() => {
      if (button) {
        button.title = originalTitle;
      }
    }, 1200);
  } finally {
    closeCodeCopyMenus();
  }
}

function isImageOutputFile(file) {
  return /\.(?:png|jpg|jpeg|webp|gif)(?:$|\?)/i.test(String(file || ''));
}

function revokeCodeRunObjectUrls(result) {
  result?.querySelectorAll('img[data-object-url]').forEach((image) => {
    URL.revokeObjectURL(image.dataset.objectUrl);
  });
}

function addCodeRunResultCopyControls(result, text) {
  const copyButton = document.createElement('button');
  copyButton.className = 'code-result-copy-button';
  copyButton.type = 'button';
  copyButton.dataset.action = 'toggle-code-copy-menu';
  copyButton.dataset.code = String(text || '');
  copyButton.dataset.language = '';
  copyButton.title = '复制运行结果';
  copyButton.setAttribute('aria-label', '复制运行结果');
  copyButton.innerHTML = `<img src="/assets/icons/copy.svg" alt="" aria-hidden="true" />`;
  result.append(copyButton);
  result.append(createCodeCopyMenu());
}

async function loadAuthenticatedCodeRunImage(image, file) {
  try {
    const response = await fetch(`${API_ROOT}${file}`, {
      headers: {
        ...(userState.token ? { Authorization: `Bearer ${userState.token}` } : {}),
      },
    });

    if (!response.ok) {
      throw new Error('图片加载失败');
    }

    const objectUrl = URL.createObjectURL(await response.blob());
    image.dataset.objectUrl = objectUrl;
    image.src = objectUrl;
  } catch (error) {
    image.replaceWith(
      Object.assign(document.createElement('p'), {
        className: 'code-run-image-error',
        textContent: error.message,
      }),
    );
  }
}

function renderCodeRunResult(result, payload) {
  revokeCodeRunObjectUrls(result);
  result.innerHTML = '';

  const stdout = String(payload?.stdout || '');
  const stderr = String(payload?.stderr || '');
  const files = (Array.isArray(payload?.files) ? payload.files : []).filter(isImageOutputFile);
  const exitCode = Number(payload?.exit_code ?? payload?.exitCode ?? 0);
  const isSuccess = Number.isFinite(exitCode) && exitCode === 0 && !stderr;
  const output =
    [stdout ? `stdout:\n${stdout.trimEnd()}` : '', stderr ? `stderr:\n${stderr.trimEnd()}` : '']
      .filter(Boolean)
      .join('\n\n') ||
    (isSuccess ? '' : `代码执行结束，exit code: ${payload?.exit_code ?? 'unknown'}`);
  result.classList.toggle('is-code-run-success', isSuccess);
  result.classList.toggle('is-code-run-error', !isSuccess);
  const copyText = output.trimEnd();
  addCodeRunResultCopyControls(result, copyText);

  [
    ['stdout', stdout],
    ['stderr', stderr],
  ].forEach(([label, value]) => {
    if (!value) {
      return;
    }

    const block = document.createElement('div');
    block.className = 'code-run-output-block';
    block.innerHTML = `<span class="code-run-output-label">${label}</span>`;
    const text = document.createElement('pre');
    text.className = 'code-run-result-text';
    text.textContent = String(value).trimEnd();
    block.append(text);
    result.append(block);
  });

  if (!stdout && !stderr && !isSuccess) {
    const block = document.createElement('div');
    block.className = 'code-run-output-block';
    const text = document.createElement('pre');
    text.className = 'code-run-result-text';
    text.textContent = output;
    block.append(text);
    result.append(block);
  }

  if (files.length) {
    const gallery = document.createElement('div');
    gallery.className = 'code-run-gallery';

    files.forEach((file) => {
      const image = document.createElement('img');
      image.alt = '代码生成的图片';
      image.loading = 'lazy';
      image.decoding = 'async';
      gallery.append(image);
      loadAuthenticatedCodeRunImage(image, file);
    });

    result.append(gallery);
  }
}

async function handleCodeRunClick(event) {
  const button = event.target.closest("[data-action='run-code']");

  if (!button) {
    return;
  }

  const pre = button.closest('pre');
  let result = pre?.nextElementSibling?.classList?.contains('code-run-result')
    ? pre.nextElementSibling
    : null;

  if (!result) {
    result = document.createElement('div');
    result.className = 'code-run-result';
    pre?.after(result);
  }

  button.disabled = true;
  button.title = '运行中';
  result.textContent = '正在执行代码...';

  try {
    const payload = await callApi('/code/run', {
      method: 'POST',
      body: JSON.stringify({
        language: button.dataset.language,
        code: button.dataset.code || '',
        timeout: 10,
      }),
    });
    renderCodeRunResult(result, payload);
  } catch (error) {
    const { message } = error;
    result.innerHTML = '';
    result.classList.remove('is-code-run-success');
    result.classList.add('is-code-run-error');
    addCodeRunResultCopyControls(result, message);
    result.append(
      Object.assign(document.createElement('pre'), {
        className: 'code-run-result-text',
        textContent: error.message,
      }),
    );
  } finally {
    button.disabled = false;
    button.title = '运行代码';
  }
}

function initializeLandingMotion() {
  const landingMain = document.querySelector('.landing-main');
  if (!landingMain) {
    return;
  }

  const revealSelectors = [
    '.landing-hero .hero-copy > *',
    '.landing-hero .hero-visual',
    '.landing-bridge',
    '.landing-section-copy > *',
    '.landing-mission-path article',
    '.landing-product-card',
    '.landing-roadmap-track article',
  ];
  const revealElements = document.querySelectorAll(revealSelectors.join(','));
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  revealElements.forEach((element, index) => {
    element.classList.add('landing-reveal');
    element.style.setProperty('--reveal-index', String(index % 6));

    if (prefersReducedMotion) {
      element.classList.add('is-visible');
    }
  });

  if (!prefersReducedMotion && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) {
            return;
          }

          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        });
      },
      {
        rootMargin: '0px 0px -12% 0px',
        threshold: 0.16,
      },
    );

    revealElements.forEach((element) => observer.observe(element));
  } else {
    revealElements.forEach((element) => element.classList.add('is-visible'));
  }

  document.querySelectorAll('.landing-product-card').forEach((card) => {
    card.addEventListener('pointermove', (event) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
      card.style.setProperty('--my', `${event.clientY - rect.top}px`);
    });
  });
}

function streamCircuitChatResponse(payload, { signal, onProgress } = {}) {
  if (!window.CircuitChat) throw new Error('流式回答组件未加载，请刷新后重试。');
  return window.CircuitChat.request({
    url: `${API_BASE_URL}/ai/circuit/chat`,
    token: userState.token,
    payload,
    signal,
    onProgress,
  });
}

async function startAiBackgroundTask(kind, scopeId, payload) {
  return (
    await callApi('/ai/tasks', {
      method: 'POST',
      body: JSON.stringify({ kind, scopeId: scopeId || '', payload }),
    })
  ).task;
}

async function getAiBackgroundTask(id, { watching = true } = {}) {
  return (
    await callApi(`/ai/tasks/${encodeURIComponent(id)}?watching=${watching ? '1' : '0'}`, {
      method: 'GET',
    })
  ).task;
}

async function getLatestAiBackgroundTask(kind, scopeId = '') {
  const query = new URLSearchParams({ kind, scopeId });
  return (await callApi(`/ai/tasks/latest?${query}`, { method: 'GET' })).task;
}

async function setAiBackgroundTaskPresence(id, watching) {
  if (!id || !userState.token) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/presence`, {
    method: 'POST',
    body: JSON.stringify({ watching }),
  });
}

function leaveAiBackgroundTask(id) {
  if (!id || !userState.token) return;
  fetch(`${API_BASE_URL}/ai/tasks/${encodeURIComponent(id)}/presence`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userState.token}`,
    },
    body: JSON.stringify({ watching: false }),
    keepalive: true,
  }).catch(() => {});
}

async function acknowledgeAiBackgroundTask(id) {
  if (!id) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/acknowledge`, {
    method: 'POST',
    body: '{}',
  });
}

async function resumeAiBackgroundTask(id, payload) {
  return (
    await callApi(`/ai/tasks/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      body: JSON.stringify({ payload }),
    })
  ).task;
}

async function cancelAiBackgroundTask(id) {
  if (!id) return;
  await callApi(`/ai/tasks/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: '{}',
  });
}

window.freeBbsApp = {
  apiBaseUrl: API_BASE_URL,
  callApi,
  refreshEconomy: loadInventoryPage,
  syncWallet: (() => {
    let blocked = false;
    window.addEventListener('storage', (event) => {
      if (event.key === STORAGE_KEY || event.key === null) blocked = true;
    });
    window.addEventListener('freebbs:session-change', () => {
      blocked = false;
    });
    return (user, token) => {
      // Use the fresh response user, never a replayed transaction's old balance snapshot.
      // A cross-tab credential change invalidates even an unchanged in-memory token.
      if (
        blocked ||
        !userState.isLoggedIn ||
        token !== userState.token ||
        user?.uid !== userState.uid
      )
        return false;
      for (const field of ['electrons', 'manetrons', 'heat']) {
        const value = Number(user[field]);
        if (Number.isFinite(value) && value >= 0) userState[field] = value;
      }
      renderUser();
      return true;
    };
  })(),
  toggleThemeMode,
  renderHeaderBalances,
  openFortuneModal,
  clearSession,
  enhanceMarkdownContent,
  get sessionReady() {
    return sessionReady;
  },
  get discussionReady() {
    return discussionReady;
  },
  getStoredTypographyPreferences,
  applyTypographyPreferences,
  typographyPresets: TYPOGRAPHY_PRESETS,
  typeScalePresets: TYPE_SCALE_PRESETS,
  get userState() {
    return userState;
  },
  renderMarkdownContent,
  resolveAssetUrl,
  streamAiChatResponse,
  streamKnowledgeRagResponse,
  streamCircuitChatResponse,
  startAiBackgroundTask,
  getAiBackgroundTask,
  getLatestAiBackgroundTask,
  setAiBackgroundTaskPresence,
  leaveAiBackgroundTask,
  acknowledgeAiBackgroundTask,
  resumeAiBackgroundTask,
  cancelAiBackgroundTask,
};

userName.addEventListener('click', handleAuthEntry);
avatarButtons.forEach((button) => button.addEventListener('click', handleAvatarEntry));
userStatus?.addEventListener('click', (event) => {
  if (event.target.closest('[data-currency-guide]')) openElectromagneticModal();
});
userStatus?.addEventListener('keydown', (event) => {
  if (
    event.target === userStatus &&
    userStatus.getAttribute('role') === 'button' &&
    ['Enter', ' '].includes(event.key)
  ) {
    event.preventDefault();
    openElectromagneticModal();
  }
});
userSettingsButton?.addEventListener('click', handleUserSettingsClick);
userLogoutButton?.addEventListener('click', handleUserLogoutClick);
fortuneLinks.forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    openFortuneModal();
  });
});
document.addEventListener('click', (event) => {
  const economyLink = event.target.closest('.electromagnetic-link, .inventory-link');

  if (!economyLink || userState.isLoggedIn) {
    return;
  }

  event.preventDefault();
  openModal('login');
});
adminAddUserButton?.addEventListener('click', insertAdminDraftRow);
adminExportAiDialogsButton?.addEventListener('click', handleAdminAiDialogExport);
adminUsers?.addEventListener('click', handleAdminUsersClick);
adminUsers?.addEventListener('input', handleAdminUserFieldInput);
adminUserSearch?.addEventListener('input', updateAdminUserListFilters);
adminUserRoleFilter?.addEventListener('change', updateAdminUserListFilters);
adminUserScopeFilter?.addEventListener('change', updateAdminUserListFilters);
fortuneBonusToggle?.addEventListener('change', handleFortuneBonusToggle);
settingsForm?.addEventListener('submit', handleSettingsSubmit);
settingsPasswordForm?.addEventListener('submit', handleSettingsPasswordSubmit);
initializeAvatarUpload();
settingsLogoutButton?.addEventListener('click', handleSettingsLogout);
discussionBoardList?.addEventListener('click', (event) => {
  handleDiscussionBoardClick(event);
});
discussionFilterControls.forEach((control) => {
  control.addEventListener('click', handleDiscussionFilterClick);
});
document.querySelectorAll('[data-discussion-scope]').forEach((control) => {
  control.addEventListener('click', () => changeDiscussionScope(control.dataset.discussionScope));
});
document.getElementById('discussion-my-more')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await loadDiscussionPosts({ more: true });
  } finally {
    button.disabled = false;
  }
});
window.addEventListener('freebbs:session-change', async () => {
  moderationSubmissionIntents.clear();
  clearModerationImagePreviews();
  if (isPublicProfilePage()) {
    window.FreeBbsProfileActivity?.render(null);
    loadPublicProfile();
  }
  if (!isDiscussionPage()) return;
  const pendingPost = getDiscussionQueryState().postId;
  discussionState.showDeleted = false;
  const deletedToggle = document.getElementById('discussion-show-deleted');
  if (deletedToggle) deletedToggle.checked = false;
  resetDiscussionData();
  discussionState.sessionStale = false;
  if (!discussionState.initialized) return;
  discussionState.scope = 'public';
  updateDiscussionQuery({ board: discussionState.activeBoard, postId: pendingPost });
  const version = discussionState.sessionVersion;
  await loadDiscussionPosts();
  if (version === discussionState.sessionVersion && pendingPost && userState.isLoggedIn)
    await loadDiscussionDetail(pendingPost);
});
window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    moderationSubmissionIntents.clear();
    clearModerationImagePreviews();
    moderationEntryToken = null;
    document.getElementById('discussion-moderation-links')?.setAttribute('hidden', '');
    document.querySelectorAll('[data-moderation-entry]').forEach((link) => link.remove());
  }
  if (isAiChatPage() && (event.key === STORAGE_KEY || event.key === null)) {
    resetAiDialogSession();
    aiChatState.dialogSessionStale = true;
    renderAiChatThread();
    renderAiDialogList();
    setAiChatStatus('登录状态已变化，请刷新页面后继续。');
  }
  if (isPublicProfilePage() && (event.key === STORAGE_KEY || event.key === null)) {
    publicProfileRequestVersion += 1;
    window.FreeBbsProfileActivity?.render(null);
    setPublicProfileMessage('登录状态已变化，请刷新页面查看当前可见的足迹。');
  }
  if (!isDiscussionPage() || (event.key !== STORAGE_KEY && event.key !== null)) return;
  // Do not retain a hidden post after another tab logs out/switches accounts.
  resetDiscussionData();
  discussionState.sessionStale = true;
  discussionPostList.innerHTML = '<p role="status">登录状态已变化，请刷新页面后继续。</p>';
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && isDiscussionPage()) {
    resetDiscussionData();
    window.location.reload();
  }
});
window.addEventListener('pagehide', clearModerationImagePreviews);
if (typeof MutationObserver !== 'undefined') {
  const moderationImageObserver = new MutationObserver((records) => {
    for (const record of records)
      for (const added of record.addedNodes) hydrateModerationImages(added);
  });
  moderationImageObserver.observe(document.body, { childList: true, subtree: true });
  hydrateModerationImages(document.body);
}
discussionComposeContent?.addEventListener('change', renderDiscussionUploadPreviews);
discussionComposeForm?.addEventListener(
  'discussion:draft-restored',
  renderDiscussionUploadPreviews,
);
discussionPostList?.addEventListener('click', (event) => {
  handleDiscussionPostClick(event);
});
discussionDetail?.addEventListener('click', handleDiscussionDetailClick);
discussionDetail?.addEventListener('submit', handleDiscussionCommentSubmit);
discussionDetail?.addEventListener('input', handleDiscussionCommentInput);
discussionDetail?.addEventListener('compositionstart', handleDiscussionCommentCompositionStart);
discussionDetail?.addEventListener('compositionend', handleDiscussionCommentCompositionEnd);
document.addEventListener('input', handleDiscussionMentionInput);
document.addEventListener('compositionend', handleDiscussionMentionInput);
document.addEventListener('click', (event) => {
  if (isDiscussionMentionInput(event.target)) handleDiscussionMentionInput(event);
});
document.addEventListener('keydown', handleDiscussionMentionKeydown, true);
document.addEventListener('pointerdown', (event) => {
  const picker = document.getElementById('discussion-mention-picker');
  if (
    discussionMentionSearch.input &&
    event.target !== discussionMentionSearch.input &&
    !picker?.contains(event.target)
  ) {
    hideDiscussionMentionPicker();
  }
});
window.addEventListener('resize', positionDiscussionMentionPicker);
window.addEventListener('scroll', positionDiscussionMentionPicker, true);
window.visualViewport?.addEventListener('resize', positionDiscussionMentionPicker);
window.visualViewport?.addEventListener('scroll', positionDiscussionMentionPicker);
discussionCreateToggle?.addEventListener('click', handleDiscussionCreateToggle);
discussionComposeForm?.addEventListener('submit', handleDiscussionComposeSubmit);
discussionComposeBoard?.addEventListener('change', syncDiscussionAnonymousOption);
document.getElementById('discussion-show-deleted')?.addEventListener('change', async (event) => {
  discussionState.showDeleted = userState.isAdmin && event.target.checked;
  discussionState.postsByBoard.clear();
  discussionState.postCache.clear();
  discussionState.postsHashByBoard = {};
  if (discussionState.activePost?.isDeleted && !discussionState.showDeleted) {
    discussionState.activePostId = '';
    renderDiscussionDetail(null);
  }
  await loadDiscussionPosts({ autoOpen: false });
  if (discussionState.activePostId) await loadDiscussionDetail(discussionState.activePostId);
});
discussionBoardEdit?.addEventListener('click', editActiveBoardDescription);
discussionBoardModerators?.addEventListener('click', openBoardModeratorsPanel);
discussionBoardAboutBody?.addEventListener('click', (event) => {
  if (event.target.closest("[data-action='save-board-description']")) {
    saveActiveBoardDescription();
    return;
  }

  if (event.target.closest("[data-action='search-board-moderator']")) {
    searchBoardModeratorCandidates();
    return;
  }

  const moderatorToggle = event.target.closest("[data-action='toggle-board-moderator']");
  if (moderatorToggle) {
    toggleBoardModerator(moderatorToggle);
  }
});
discussionBoardAboutBody?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.closest('#discussion-moderator-query')) {
    event.preventDefault();
    searchBoardModeratorCandidates();
  }
});
discussionInsertImage?.addEventListener('click', () => discussionImageInput?.click());
discussionImageInput?.addEventListener('change', async (event) => {
  await insertDiscussionImages(event.target.files);
  event.target.value = '';
});
discussionComposeContent?.addEventListener('paste', handleDiscussionPaste);
homeFeedToggle?.addEventListener('change', handleHomeFeedToggleClick);
homeBoardDesktopMedia.addEventListener('change', loadHomeBoardActivityForViewport);
document.addEventListener('click', handleCodeCopyClick);
document.addEventListener('click', handleCodeRunClick);
document.addEventListener('click', handleAiMessageCopyClick);
document.addEventListener('click', handleElectromagneticPageClick);
document.addEventListener('click', handleInventoryPageClick);
document.addEventListener('click', handleHomeDashboardRetry);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.getElementById('fortune-modal')?.classList.add('hidden');
    closeAiCopyMenus();
    closeCodeCopyMenus();
  }
});
recordRecentLearningRoute();
renderUser();
loadFortuneConfig();
sessionReady = restoreSession().finally(() => {
  sessionRestored = true;
  renderAdminSection();
  loadCheckinShortcutState();
  loadElectromagneticPage();
  loadInventoryPage();
});
renderAdminSection();
renderSettingsForm();
renderDiscussionComposerState();
initializeDashboardShell();
initializeThemeMode();
initializeTypographyPreferences();
initializeEconomyNavigation();
initializeUserEconomyShortcuts();
// One shared guide controller follows the user across existing pages.
async function loadMaxGuide() {
  if (loadMaxGuide.pending) return loadMaxGuide.pending;
  loadMaxGuide.modules ||= new Map();
  const modules = loadMaxGuide.modules;
  const loadScript = (source) => {
    const versionedSource = `${source}?v=${source === '/max-guide-stations.js' ? '20261016-route-2' : '20261008-1'}`;
    if (modules.has(versionedSource)) return modules.get(versionedSource);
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
          modules.delete(versionedSource);
          reject(error);
        } else resolve();
      };
      const timer = setTimeout(() => {
        finish(new Error('Guide module loading timed out'));
      }, 10000);
      script.src = versionedSource;
      script.onload = () => finish();
      script.onerror = () => finish(new Error('Guide module unavailable'));
      document.head.append(script);
    });
    modules.set(versionedSource, pending);
    return pending;
  };
  const pending = (async () => {
    // A recovery keeps successful downloads and never runs two controllers.
    await Promise.all(
      ['/max-guide-releases.js', '/max-guide-stations.js', '/max-guide-geometry.js'].map(
        loadScript,
      ),
    );
    await loadScript('/max-guide.js');
  })();
  loadMaxGuide.pending = pending;
  try {
    await pending;
  } finally {
    if (loadMaxGuide.pending === pending) loadMaxGuide.pending = null;
  }
}
loadMaxGuide().catch(() => {
  const status =
    document.getElementById('guide-module-status') || document.getElementById('guide-sync-status');
  if (!status) return;
  status.hidden = false;
  status.textContent = '导引暂未加载，其他功能可照常使用。';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.id = 'guide-module-retry';
  retry.className = 'max-tour-later';
  retry.textContent = '重新加载导引';
  retry.addEventListener('click', async () => {
    if (retry.disabled) return;
    retry.disabled = true;
    status.textContent = '正在加载导引…';
    try {
      await loadMaxGuide();
      status.textContent = '';
      if (status.id === 'guide-module-status') status.hidden = true;
      retry.remove();
    } catch {
      status.textContent = '网络暂不可用，稍后可重新加载导引。';
      retry.disabled = false;
    }
  });
  status.after(retry);
});
renderAdminSection();
loadHomeDiscussionPosts();
loadHomeBoardActivityForViewport();
loadHeatLeaderboard();
initializeLandingMotion();
discussionReady = initializeDiscussionPage();
initializeAiChatPage();
loadPublicProfile();
sessionReady.then(() => {
  const link = document.getElementById('inventory-profile-link');
  if (link && userState.isLoggedIn && isValidPublicUid(userState.uid)) {
    link.href = getProfileHref(userState.uid);
    link.hidden = false;
  }
});

function handleAccountIdentityUpdated(event) {
  // A nickname change must not overwrite an unsaved profile draft.
  const draft = settingsForm ? { bio: settingsBio.value, website: settingsWebsiteUrl.value } : null;
  try {
    saveSession(event.detail.token || userState.token, event.detail.user);
  } finally {
    if (draft) {
      settingsBio.value = draft.bio;
      settingsWebsiteUrl.value = draft.website;
    }
  }
}
window.addEventListener('freebbs:username-updated', handleAccountIdentityUpdated);
window.addEventListener('freebbs:identity-updated', handleAccountIdentityUpdated);

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    try {
      sessionStorage.removeItem('freebbs_activity_receipts_v2');
    } catch {
      /* Storage may be blocked. */
    }
  }
});
