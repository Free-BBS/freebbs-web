const MAX_AGENT_AVATAR = '/assets/max_the_agent_avatar.webp';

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

function isAiChatPage() {
  return isCurrentPath('/aichat');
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

function closeAiCopyMenus(exceptMenu = null) {
  document.querySelectorAll('.aichat-copy-menu').forEach((menu) => {
    if (menu !== exceptMenu) {
      menu.classList.add('hidden');
    }
  });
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

window.addEventListener('storage', (event) => {
  if (isAiChatPage() && (event.key === STORAGE_KEY || event.key === null)) {
    resetAiDialogSession();
    aiChatState.dialogSessionStale = true;
    renderAiChatThread();
    renderAiDialogList();
    setAiChatStatus('登录状态已变化，请刷新页面后继续。');
  }
});

document.addEventListener('click', handleAiMessageCopyClick);

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeAiCopyMenus();
});

window.addEventListener('freebbs:user-rendered', () => {
  document.body.classList.add('is-ai-session-ready');
  document.body.classList.toggle('is-ai-authenticated', userState.isLoggedIn);
  document.querySelectorAll('.aichat-message-user .aichat-avatar-image').forEach((image) => {
    image.src = userState.isLoggedIn ? getAvatarUrl(userState.avatarPath) : DEFAULT_AVATAR;
  });
  renderAiDialogList();
});
window.addEventListener('freebbs:session-saved', () => {
  aiChatState.dialogSessionStale = false;
  syncAiDialogSession();
});
window.addEventListener('freebbs:session-cleared', () => {
  resetAiDialogSession('');
  aiChatState.currentDid = '';
  aiChatState.dialogs = [];
  aiChatState.messages = [];
  aiChatState.pendingSend = null;
  renderAiChatThread();
});
window.addEventListener('freebbs:account-ready', () => {
  if (userState.isLoggedIn) loadAiDialogs();
});
window.FreeBbsFeatures.aichat = { initialize: initializeAiChatPage };
