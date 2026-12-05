const moderationImagePreviews = new Map();

const moderationImageRequests = new Map();

let moderationPreviewGeneration = 0;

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
  if (!isCurrentPath('/aichat')) {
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
      script.src = '/features/labs/lab-results.js';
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
      script.src = '/features/tools/tool-embeds.js';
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
      script.src = '/features/circuit/circuit-embeds.js';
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

window.addEventListener('freebbs:session-change', clearModerationImagePreviews);

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY || event.key === null) clearModerationImagePreviews();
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

document.addEventListener('click', handleCodeCopyClick);

document.addEventListener('click', handleCodeRunClick);
