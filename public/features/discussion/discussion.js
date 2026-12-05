const moderationSubmissionIntents = new Map();

let moderationEntryToken = null;

const DISCUSSION_REQUEST_TIMEOUT_MS = 5000;

let discussionReady = Promise.resolve();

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

function isDiscussionPage() {
  return isCurrentPath('/discussion');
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

function shouldWaitForMaxReply(contentMarkdown) {
  return /(^|[^\p{L}\p{N}_])@max(?=$|[^\p{L}\p{N}_])/iu.test(String(contentMarkdown || ''));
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
    moderationEntryToken = null;
    document.getElementById('discussion-moderation-links')?.setAttribute('hidden', '');
    document.querySelectorAll('[data-moderation-entry]').forEach((link) => link.remove());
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

window.addEventListener('freebbs:user-rendered', () => {
  syncModerationEntry();
  renderDiscussionComposerState();
});

window.FreeBbsFeatures.discussion = {
  initialize() {
    renderDiscussionComposerState();
    discussionReady = initializeDiscussionPage();
  },
  get ready() {
    return discussionReady;
  },
};
