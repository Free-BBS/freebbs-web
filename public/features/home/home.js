const homeDiscussionList = document.getElementById('home-discussion-list');

const homeFeedToggle = document.getElementById('home-feed-toggle');

const homeFeedModeLabel = document.getElementById('home-feed-mode-label');

const homeFeedStatus = document.getElementById('home-feed-status');

const homeBoardActivity = document.getElementById('home-board-activity');

const homeBoardStatus = document.getElementById('home-board-status');

const homeHeatList = document.getElementById('landing-heat-list');

const homeHeatStatus = document.getElementById('home-heat-status');

const homeBoardDesktopMedia = window.matchMedia('(min-width: 901px)');

const homeDashboardState = {
  feedMode: 'balanced',
  feedCache: new Map(),
  feedRequestId: 0,
};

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

homeFeedToggle?.addEventListener('change', handleHomeFeedToggleClick);

homeBoardDesktopMedia.addEventListener('change', loadHomeBoardActivityForViewport);

document.addEventListener('click', handleHomeDashboardRetry);

window.addEventListener('freebbs:wallet-updated', loadHeatLeaderboard);
window.FreeBbsFeatures.home = {
  initialize() {
    loadHomeDiscussionPosts();
    loadHomeBoardActivityForViewport();
    loadHeatLeaderboard();
    initializeLandingMotion();
  },
};
