/* eslint-disable max-classes-per-file -- Native DOM and observer adapters are isolated to this fixture. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createController,
  STEPS,
  VERSION,
  emptyProgress,
  stepsFor,
} = require('../public/features/max/max-guide');
const { LATEST_RELEASE, LEGACY_GUIDE_VERSIONS } = require('../public/features/max/max-guide-releases');
const { mergeProgress } = require('../backend/onboarding');

const ARCHIVED_VERSION = 'max-v3';
const ARCHIVED_STEPS = stepsFor(ARCHIVED_VERSION);
const fixed = Date.parse('2026-09-21T10:00:00Z');
const stamp = new Date(fixed).toISOString();
const indexOf = (id, version = VERSION) => stepsFor(version).findIndex((step) => step.id === id);
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
async function settle() {
  // The client serializes saves and the controller schedules several continuations.
  for (let i = 0; i < 8; i += 1) await tick();
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

// A deliberately small, dependency-free DOM adapter. It models native dialog,
// event dispatch, focus, visibility and selector-controlled app views; it does
// not emulate rendering (the real-browser and geometry suites cover layout).
function fixture({
  href = '/guide',
  member = true,
  states = {},
  beforeRequest,
  setup,
  sessionReady = Promise.resolve(),
  observeMutations = false,
} = {}) {
  const events = [];
  const nodes = [];
  const selectors = new Map();
  const memory = new Map();
  const listeners = new Map();
  const frames = new Map();
  const observers = [];
  let frameId = 0;
  let doc;
  function mutate(record) {
    if (!observeMutations) return;
    for (const observer of observers) {
      if (!observer.mutation || !observer.active) continue;
      if (
        !observer.targets.some(
          ({ node, options }) =>
            (record.target === node || (options.subtree && node.contains(record.target))) &&
            (record.type === 'childList' ? options.childList : options.attributes) &&
            (record.type !== 'attributes' ||
              !options.attributeFilter ||
              options.attributeFilter.includes(record.attributeName)),
        )
      )
        continue;
      observer.records.push(record);
      if (observer.queued) continue;
      observer.queued = true;
      queueMicrotask(() => {
        observer.queued = false;
        const records = observer.records.splice(0);
        if (observer.active && records.length) observer.callback(records);
      });
    }
  }
  class Node {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.listeners = new Map();
      this.attributes = new Map();
      this.style = {};
      this.dataset = {};
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.isConnected = true;
      this.nodeType = 1;
      this.classList = {
        contains: (name) => this.className.split(' ').includes(name),
        add: (...names) => {
          const oldValue = this.className;
          this.className = [...new Set([...this.className.split(' '), ...names])]
            .filter(Boolean)
            .join(' ');
          mutate({ type: 'attributes', target: this, attributeName: 'class', oldValue });
        },
        remove: (...names) => {
          const oldValue = this.className;
          this.className = this.className
            .split(' ')
            .filter((name) => !names.includes(name))
            .join(' ');
          mutate({ type: 'attributes', target: this, attributeName: 'class', oldValue });
        },
        toggle: (name, force) => {
          const enabled = force ?? !this.classList.contains(name);
          this.classList[enabled ? 'add' : 'remove'](name);
          return enabled;
        },
      };
      nodes.push(this);
    }

    get parentElement() {
      return this.parent || null;
    }

    get textContent() {
      return this.text;
    }

    set textContent(value) {
      this.text = value;
      mutate({ type: 'childList', target: this, addedNodes: [], removedNodes: [] });
    }

    append(...children) {
      children.forEach((child) => {
        Object.assign(child, { parent: this });
        this.children.push(child);
      });
      mutate({ type: 'childList', target: this, addedNodes: children, removedNodes: [] });
    }

    replaceChildren(...children) {
      this.children = [];
      this.append(...children);
    }

    before(node) {
      this.parent?.append(node);
    }

    after(node) {
      this.parent?.append(node);
    }

    setAttribute(key, value) {
      this.attributes.set(key, value);
      mutate({ type: 'attributes', target: this, attributeName: key });
    }

    getAttribute(key) {
      if (key === 'class') return this.className;
      return this.attributes.get(key) ?? this[key] ?? null;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    fire(type, extra = {}) {
      const event = {
        target: this,
        prevented: false,
        stopped: false,
        preventDefault() {
          this.prevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        },
        ...extra,
      };
      for (const handler of this.listeners.get(type) || []) handler(event);
      return event;
    }

    click() {
      if (this.disabled) return;
      events.push({ type: 'click', node: this.id || this.className });
      this.onClick?.();
      this.fire('click');
    }

    dispatchEvent(event) {
      events.push({ type: 'dispatch', node: this.id || this.className, key: event.key });
      return !this.fire(event.type, event).prevented;
    }

    contains(other) {
      return this === other || this.children.some((child) => child.contains(other));
    }

    closest(selector) {
      if (selector.includes('[hidden]') || selector.includes('.hidden')) {
        if (
          this.hidden ||
          this.classList.contains('hidden') ||
          this.getAttribute('aria-hidden') === 'true'
        )
          return this;
        return this.parent?.closest(selector) || null;
      }
      return this.matches(selector) ? this : this.parent?.closest(selector) || null;
    }

    matches(selector) {
      if (selector === 'dialog[open]') return this.tagName === 'DIALOG' && this.open;
      if (selector === 'details.personal-fold')
        return this.tagName === 'DETAILS' && this.classList.contains('personal-fold');
      if (selector.startsWith('#')) return this.id === selector.slice(1);
      if (/^\.[\w-]+$/.test(selector)) return this.classList.contains(selector.slice(1));
      const data = selector.match(/^\[data-([\w-]+)\]$/);
      if (data)
        return Object.hasOwn(
          this.dataset,
          data[1].replace(/-([a-z])/g, (unused, char) => char.toUpperCase()),
        );
      return this.tagName.toLowerCase() === selector;
    }

    getBoundingClientRect() {
      const fold = this.closest('details.personal-fold');
      if (
        this.hidden ||
        (this.tagName === 'DIALOG' && !this.open) ||
        (fold && fold !== this && !fold.open && this.tagName !== 'SUMMARY')
      )
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      return this.rect || { left: 40, top: 80, right: 400, bottom: 240, width: 360, height: 160 };
    }

    focus() {
      doc.activeElement = this;
    }

    scrollIntoView() {
      events.push({ type: 'scroll-target', node: this.id || this.className });
    }

    showModal() {
      this.open = true;
      events.push({ type: 'show-modal', node: this.id || this.className });
    }

    close() {
      this.open = false;
      events.push({ type: 'close-modal', node: this.id || this.className });
    }
  }
  const body = new Node('body');
  body.style.overflow = 'auto';
  doc = {
    body,
    head: new Node('head'),
    activeElement: new Node('button'),
    visibilityState: 'visible',
    createElement: (tag) => new Node(tag),
    getElementById: (id) => nodes.find((node) => node.isConnected && node.id === id) || null,
    querySelectorAll(selector) {
      if (selectors.has(selector)) {
        const value = selectors.get(selector);
        return typeof value === 'function' ? value() : [value];
      }
      if (selector.includes('dialog[open],'))
        return nodes.filter((node) => node.tagName === 'DIALOG' && node.open);
      return nodes.filter((node) => node.matches(selector));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    addEventListener(type, fn) {
      listeners.set(`document:${type}`, fn);
    },
  };
  const location = new URL(href, 'https://www.free-bbs.cn');
  location.assign = (url) => {
    events.push({ type: 'navigate', url });
  };
  location.reload = () => {
    events.push({ type: 'reload' });
  };
  class Observer {
    constructor(callback) {
      this.callback = callback;
      this.active = false;
      this.targets = [];
      this.records = [];
      this.queued = false;
      observers.push(this);
    }

    observe(node, options = {}) {
      this.active = true;
      this.targets.push({ node, options });
    }

    disconnect() {
      this.active = false;
      this.targets = [];
      this.records = [];
    }
  }
  class MutationObserver extends Observer {
    constructor(callback) {
      super(callback);
      this.mutation = true;
    }
  }
  const win = {
    location,
    innerWidth: 1440,
    innerHeight: 900,
    sessionStorage: {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
    },
    history: {
      state: null,
      replaceState(state, unused, url) {
        location.href = new URL(url, location.origin).href;
      },
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    requestAnimationFrame(fn) {
      frameId += 1;
      frames.set(frameId, fn);
      return frameId;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    scrollBy() {},
    setTimeout,
    MutationObserver,
    ResizeObserver: Observer,
    KeyboardEvent: class KeyboardEvent {
      constructor(type, options) {
        this.type = type;
        Object.assign(this, options);
      }
    },
  };
  const server = new Map(
    [VERSION, LATEST_RELEASE.id].map((version) => [
      version,
      { ...emptyProgress(version), seenAt: stamp, ...states[version] },
    ]),
  );
  for (const [version, value] of Object.entries(states)) {
    if (!server.has(version)) server.set(version, { ...emptyProgress(version), ...value });
  }
  const rewardReceipts = new Map();
  const app = {
    userState: member ? { isLoggedIn: true, uid: 'member', token: 'member-token' } : {},
    sessionReady,
    async callApi(route, options = {}) {
      const version = new URL(route, location.origin).searchParams.get('version');
      const method = options.method || 'GET';
      const patch = options.body ? JSON.parse(options.body) : null;
      events.push({ type: 'request', route, method, version, patch });
      await beforeRequest?.({ route, method, version, patch, options });
      const token = options.headers?.Authorization?.replace(/^Bearer /, '');
      if (route === '/onboarding/reward') {
        const eligible = [VERSION, ...LEGACY_GUIDE_VERSIONS].some((id) =>
          Boolean(server.get(id)?.completedAt),
        );
        const awarded = method === 'POST' && !rewardReceipts.has(token);
        if (method === 'POST') {
          assert.deepEqual(patch, {}, 'the server alone chooses the owner and reward amounts');
          if (!eligible) throw Object.assign(new Error('完整导览尚未完成'), { status: 409 });
          if (awarded) rewardReceipts.set(token, stamp);
        }
        return {
          eligible,
          claimed: rewardReceipts.has(token),
          claimedAt: rewardReceipts.get(token) || null,
          amounts: { electric: 10, magnetic: 10 },
          ...(method === 'POST' ? { awarded } : {}),
        };
      }
      if (route === '/auth/me')
        return {
          user: {
            uid: token.replace(/-token$/, ''),
            electrons: rewardReceipts.has(token) ? 10 : 0,
            manetrons: rewardReceipts.has(token) ? 10 : 0,
          },
        };
      if (!server.has(version)) server.set(version, emptyProgress(version));
      if (method === 'PATCH') server.set(version, mergeProgress(server.get(version), patch, fixed));
      return structuredClone(server.get(version));
    },
    syncWallet(user, token) {
      if (app.userState.uid !== user.uid || app.userState.token !== token) return false;
      events.push({ type: 'sync-wallet', user, token });
      Object.assign(app.userState, user);
      return true;
    },
  };
  const value = {
    win,
    doc,
    app,
    events,
    nodes,
    selectors,
    server,
    rewardReceipts,
    memory,
    listeners,
    frames,
    observers,
    mutate,
    node(selector, { tag = 'div', click, rect } = {}) {
      const node = new Node(tag);
      if (selector.startsWith('#') && /^#[\w-]+$/.test(selector)) node.id = selector.slice(1);
      node.onClick = click;
      node.rect = rect;
      selectors.set(selector, node);
      body.append(node);
      return node;
    },
    get dialog() {
      return nodes.find((node) => node.classList.contains('max-tour'));
    },
    get next() {
      return nodes.find((node) => node.classList.contains('guide-primary'));
    },
    get retry() {
      return nodes.find((node) => node.textContent === '重试');
    },
    flushFrames() {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((fn) => fn());
    },
  };
  setup?.(value);
  value.controller = createController(win, doc, app);
  return value;
}

// Retained UI behaviours use the published full-tour version explicitly.
function archivedFixture(options = {}) {
  const url = new URL(options.href || '/guide', 'https://www.free-bbs.cn');
  url.searchParams.set('guideVersion', ARCHIVED_VERSION);
  return fixture({ ...options, href: `${url.pathname}${url.search}${url.hash}` });
}

function rewardCard(view) {
  view.node('#guide-reward-status');
  const button = view.node('#guide-reward-claim', { tag: 'button' });
  button.dataset.guideRewardClaim = '';
}
function claimReward(view) {
  view.listeners.get('document:click')({
    target: view.doc.getElementById('guide-reward-claim'),
    preventDefault() {},
  });
}
function finalStepFixture(options = {}) {
  const step = STEPS.length - 1;
  return fixture({
    href: `${STEPS[step].route}?guideTour=1`,
    states: { [VERSION]: { status: 'in_progress', step } },
    ...options,
    setup(value) {
      value.node(STEPS[step].target);
      options.setup?.(value);
    },
  });
}
const rewardWrites = (view) =>
  view.events.filter(
    (event) =>
      event.type === 'request' && event.route === '/onboarding/reward' && event.method === 'POST',
  );

test('v5 renders concise page chapters and follows core knowledge into discussion', async () => {
  const chapterView = fixture({ setup: (value) => value.node('#guide-station-list') });
  await settle();
  assert.deepEqual(
    chapterView.doc
      .querySelectorAll('[data-guide-station]')
      .map((node) => node.dataset.guideStation),
    [
      'home',
      'world',
      'discussion',
      'workbench',
      'laboratory',
      'creative',
      'pbl',
      'max',
      'development',
      'shop',
      'handbook',
    ],
  );
  const index = indexOf('knowledge-reading');
  const step = STEPS[index];
  const view = fixture({
    href: '/knowledge?course=math&point=MA-01-1&guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      value.node('#knowledge-reading:not(.hidden)');
      value.node(step.target);
    },
  });
  await settle();
  assert.equal(view.controller.snapshot().version, 'max-v5');
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, step.body);
  const chapters = view.nodes.find((node) => node.classList.contains('max-tour-stations'));
  assert.equal(chapters.children.length, 11);
  view.next.click();
  await settle();
  assert.equal(view.server.get(VERSION).step, indexOf('discussion-overview-202610'));
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.equal(new URL(navigation.url, view.win.location.origin).pathname, '/discussion');
  assert.equal(rewardWrites(view).length, 0);
  assert.ok(
    view.events
      .filter((event) => event.type === 'request')
      .every((event) => event.route.startsWith('/onboarding')),
  );
  await view.controller.pause();
});

test('a target arriving after three seconds is highlighted without the old premature unavailable state', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  let ready = false;
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      const target = value.node(STEPS[index].target);
      value.selectors.set(STEPS[index].target, () => (ready ? [target] : []));
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  t.mock.timers.tick(3000);
  await settle();
  assert.equal(view.dialog.open, true, 'the guide remains visible while the page data arrives');
  assert.equal(view.retry.hidden, true, 'three seconds is still within the target loading budget');
  assert.match(
    view.nodes
      .filter((node) => /max-tour-(?:body|status|caption)/.test(node.className))
      .map((node) => node.textContent)
      .join(' '),
    /正在|加载|等待|准备/,
  );
  ready = true;
  t.mock.timers.tick(100);
  await settle();
  view.flushFrames();
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.retry.hidden, true);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, STEPS[index].body);
  assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
});

test('a waiting guide immediately presents progress and keeps its pause button available', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
  });
  t.after(() => view.controller.pause());
  await settle();
  assert.equal(view.dialog.open, true);
  const exit = view.nodes.find((node) => node.textContent === '稍后继续');
  assert.equal(exit.disabled, false);
  assert.equal(
    view.next.disabled,
    true,
    'an unavailable target cannot be advanced as if it loaded',
  );
  exit.click();
  await settle();
  assert.equal(view.dialog.open, false);
  assert.equal(view.server.get(VERSION).status, 'skipped');
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.dialog.open, false, 'a late wait continuation cannot reopen a paused tour');
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
});

test('a waiting guide can save and navigate to another station without reviving its old wait', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
  });
  t.after(() => view.controller.pause());
  await settle();
  assert.equal(view.dialog.open, true);
  const skip = view.nodes.find((node) => node.textContent === '跳过此站');
  assert.equal(skip.hidden, false);
  assert.equal(skip.disabled, false);
  skip.click();
  await settle();
  assert.equal(view.server.get(VERSION).step, indexOf('world-atlas'));
  const navigation = view.events.filter((event) => event.type === 'navigate');
  assert.equal(navigation.length, 1);
  const destination = new URL(navigation[0].url, view.win.location.origin);
  assert.equal(destination.pathname, '/world');
  assert.equal(destination.searchParams.get('guideTour'), '1');
  view.node(STEPS[index].target);
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.dialog.open, false, 'the old page cannot reopen its guide while navigating');
  assert.equal(view.controller.activeStep, null);
  assert.equal(view.events.filter((event) => event.type === 'navigate').length, 1);
});

test('a cancelled target wait cannot clear the retry for a failed station change', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    beforeRequest({ method, patch }) {
      if (method === 'PATCH' && patch.step === indexOf('world-atlas'))
        throw new Error('站点同步失败，请重试');
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  view.nodes.find((node) => node.textContent === '跳过此站').click();
  await settle();
  assert.equal(view.retry.hidden, false);
  t.mock.timers.tick(80);
  await settle();
  assert.equal(view.retry.hidden, false, 'finishing the cancelled initialization preserves retry');
  assert.match(view.doc.querySelector('.max-tour-status').textContent, /站点同步失败/);
  assert.equal(view.server.get(VERSION).step, index);
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
});

test('a missing page region reaches one deadline and keeps retry and skip visible until recovery', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
  });
  t.after(() => view.controller.pause());
  await settle();
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.dialog.open, true);
  assert.equal(view.retry.hidden, false, 'initialization must not erase the target load failure');
  assert.match(
    view.doc.querySelector('.max-tour-status').textContent,
    /不可用|未能|超时|失败|暂无/,
  );
  const skip = view.nodes.find((node) => node.textContent === '跳过此站');
  assert.equal(skip.hidden, false);
  assert.equal(skip.disabled, false);
  assert.equal(view.server.get(VERSION).step, index);
  assert.equal(rewardWrites(view).length, 0);
  view.node(STEPS[index].target);
  view.retry.click();
  await settle();
  view.flushFrames();
  assert.equal(view.retry.hidden, true);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, STEPS[index].body);
  assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
});

test('archived v3: opening a late native feature and loading its contents share one ten-second deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('inventory-ledger', ARCHIVED_VERSION);
  let ledger;
  const view = archivedFixture({
    href: '/inventory?guideTour=1',
    states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  t.mock.timers.tick(8000);
  await settle();
  assert.equal(view.retry.hidden, true);
  view.node('#wallet-ledger-open', { tag: 'button', click: () => ledger.showModal() });
  t.mock.timers.tick(80);
  await settle();
  assert.equal(ledger.open, true, 'the real feature opened after its entry arrived');
  assert.equal(view.retry.hidden, true, 'the contents still have the remaining loading budget');
  t.mock.timers.tick(1921);
  await settle();
  assert.equal(view.retry.hidden, false, 'preparing the feature must not reset the deadline');
  assert.match(view.doc.querySelector('.max-tour-status').textContent, /不可用|超时|失败|暂无/);
  assert.equal(view.nodes.find((node) => node.textContent === '跳过此站').disabled, false);
  assert.equal(view.events.filter((event) => event.type === 'click').length, 1);
});

test('archived v3: the loading guide stays above a prepared native modal while its rows are still pending', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('inventory-ledger', ARCHIVED_VERSION);
  let ledger;
  const view = archivedFixture({
    href: '/inventory?guideTour=1',
    states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
      value.node('#wallet-ledger-open', { tag: 'button', click: () => ledger.showModal() });
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  assert.equal(ledger.open, true);
  assert.equal(view.dialog.open, true);
  assert.equal(view.next.disabled, true);
  assert.equal(
    view.events.filter((event) => event.type === 'show-modal').at(-1).node,
    'max-tour',
    'loading controls must remain in the top modal, not inert behind the prepared feature',
  );
  view.nodes.find((node) => node.textContent === '稍后继续').click();
  await settle();
  view.node(ARCHIVED_STEPS[index].target);
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.dialog.open, false);
});

test('a missing target that arrives after the deadline recovers without another navigation or save', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    observeMutations: true,
    states: { [VERSION]: { status: 'in_progress', step: index } },
  });
  t.after(() => view.controller.pause());
  await settle();
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.retry.hidden, false);
  const requests = view.events.filter((event) => event.type === 'request').length;
  view.node(STEPS[index].target);
  await settle();
  view.flushFrames();
  assert.equal(view.retry.hidden, true);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, STEPS[index].body);
  assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
  assert.equal(view.events.filter((event) => event.type === 'request').length, requests);
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
});

test('a late page class change can reveal an existing target after the loading deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  let target;
  const view = fixture({
    href: '/?guideTour=1',
    observeMutations: true,
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      target = value.node(STEPS[index].target);
      target.classList.add('hidden');
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  t.mock.timers.tick(11000);
  await settle();
  view.flushFrames();
  assert.equal(view.retry.hidden, false);
  target.classList.remove('hidden');
  await settle();
  view.flushFrames();
  assert.equal(view.retry.hidden, true, 'revealing page content need not replace its DOM node');
  assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
});

test('replacing a highlighted DOM target rebinds its spotlight and resize observation', async (t) => {
  const index = indexOf('home-launchpad');
  let original;
  const view = fixture({
    href: '/?guideTour=1',
    observeMutations: true,
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      original = value.node(STEPS[index].target);
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  view.flushFrames();
  original.isConnected = false;
  const replacement = view.node(STEPS[index].target, {
    rect: { left: 700, top: 400, right: 1000, bottom: 600, width: 300, height: 200 },
  });
  await settle();
  view.flushFrames();
  await settle();
  view.flushFrames();
  const spotlight = view.doc.querySelector('.max-tour-spotlight');
  assert.equal(spotlight.hidden, false);
  assert.ok(parseFloat(spotlight.style.left) > 600, 'the spotlight moves to the replacement');
  assert.ok(
    view.observers.some(
      (observer) =>
        !observer.mutation &&
        observer.active &&
        observer.targets.some(({ node }) => node === replacement),
    ),
  );
});

test('mutations produced by the guide dialog do not schedule an endless animation frame loop', async (t) => {
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    observeMutations: true,
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup: (value) => value.node(STEPS[index].target),
  });
  t.after(() => view.controller.pause());
  await settle();
  for (let i = 0; i < 4; i += 1) {
    view.flushFrames();
    await settle();
  }
  assert.equal(view.frames.size, 0, 'layout text must not cause layout to schedule itself');
  const expand = view.doc.querySelector('.max-tour-expand');
  const unchangedCaption = expand.textContent;
  expand.textContent = unchangedCaption;
  await settle();
  assert.equal(view.frames.size, 0, 'dialog-owned childList records are ignored');
});

test('expanding the explanation positions from its final visible height in the same frame', async (t) => {
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      const { win } = value;
      win.innerWidth = 400;
      win.innerHeight = 600;
      value.node(STEPS[index].target, {
        rect: { left: 20, top: 20, right: 380, bottom: 520, width: 360, height: 500 },
      });
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  const card = view.doc.querySelector('.max-tour-card');
  const expand = view.doc.querySelector('.max-tour-expand');
  card.getBoundingClientRect = () => {
    // The final label/font wrapping adds height after the compact class changes.
    if (card.classList.contains('is-compact')) return { width: 360, height: 180 };
    return { width: 360, height: expand.textContent === '收起说明' ? 360 : 260 };
  };
  view.dialog.scrollTop = 132;
  view.dialog.scrollLeft = 24;
  view.flushFrames();
  assert.equal(view.dialog.scrollTop, 0, 'native dialog scroll cannot offset viewport geometry');
  assert.equal(view.dialog.scrollLeft, 0);
  assert.equal(card.classList.contains('is-compact'), true);
  assert.equal(expand.hidden, false);
  view.dialog.scrollTop = 84;
  view.dialog.scrollLeft = 12;
  expand.click();
  view.flushFrames();
  assert.equal(view.dialog.scrollTop, 0, 'expanding resets any renewed wrapper scroll');
  assert.equal(view.dialog.scrollLeft, 0);
  assert.equal(card.classList.contains('is-compact'), false);
  assert.equal(expand.textContent, '收起说明');
  assert.equal(card.style.top, '224px');
  assert.ok(parseFloat(card.style.top) + card.getBoundingClientRect().height <= 584);
  expand.click();
  view.flushFrames();
  assert.equal(card.classList.contains('is-compact'), true);
  assert.equal(card.style.top, '404px');
});

test('compact layout remains stable across repeated frames until explicit expansion or viewport change', async (t) => {
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    observeMutations: true,
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      const { win } = value;
      win.innerWidth = 400;
      win.innerHeight = 600;
      value.node(STEPS[index].target, {
        rect: { left: 20, top: 20, right: 380, bottom: 220, width: 360, height: 200 },
      });
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  const card = view.doc.querySelector('.max-tour-card');
  const expand = view.doc.querySelector('.max-tour-expand');
  const measuredCompact = [];
  let normalHeight = 491;
  card.getBoundingClientRect = () => {
    const compact = card.classList.contains('is-compact');
    measuredCompact.push(compact);
    return { width: 360, height: compact ? 206 : normalHeight };
  };
  view.flushFrames();
  assert.equal(card.classList.contains('is-compact'), true);
  const compactTop = card.style.top;
  const resizeObserver = view.observers.find(
    (observer) => !observer.mutation && observer.targets.some(({ node }) => node === card),
  );
  // Changing late content measurements must not make every ResizeObserver frame
  // alternate full/compact and move the user's click target.
  normalHeight = 100;
  measuredCompact.length = 0;
  for (let i = 0; i < 4; i += 1) {
    resizeObserver.callback();
    view.flushFrames();
    await settle();
    assert.equal(card.classList.contains('is-compact'), true);
    assert.equal(card.style.top, compactTop);
  }
  assert.ok(measuredCompact.length > 0);
  assert.ok(measuredCompact.every(Boolean), 'stable frames must not temporarily measure full mode');
  assert.equal(view.frames.size, 0);
  expand.click();
  view.flushFrames();
  assert.equal(card.classList.contains('is-compact'), false);
  assert.equal(expand.textContent, '收起说明');
  assert.equal(measuredCompact.at(-1), false, 'explicit expansion remeasures full content');
  normalHeight = 491;
  expand.click();
  view.flushFrames();
  assert.equal(card.classList.contains('is-compact'), true);
  normalHeight = 100;
  view.win.innerWidth = 420;
  view.listeners.get('resize')();
  view.flushFrames();
  assert.equal(card.classList.contains('is-compact'), false);
  assert.equal(measuredCompact.at(-1), false, 'a changed viewport reconsiders full-size layout');
});

test('changing account while a target is loading clears the old tour request and delayed UI', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('home-launchpad');
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
  });
  t.after(() => view.controller.pause());
  await settle();
  view.app.userState = { isLoggedIn: true, uid: 'new-member', token: 'new-token' };
  view.listeners.get('freebbs:session-change')();
  await settle();
  view.node(STEPS[index].target);
  t.mock.timers.tick(11000);
  await settle();
  assert.equal(view.dialog.open, false);
  assert.equal(new URL(view.win.location.href).searchParams.has('guideTour'), false);
  assert.equal(view.controller.activeStep, null);
  assert.equal(rewardWrites(view).length, 0);
});

test('full guide completion saves first, claims once and refreshes the top bar from fresh account data', async () => {
  const view = finalStepFixture();
  await settle();
  view.next.click();
  view.next.click();
  await settle();
  assert.equal(view.server.get(VERSION).status, 'completed');
  assert.equal(rewardWrites(view).length, 1);
  const saved = view.events.findIndex(
    (event) => event.version === VERSION && event.patch?.status === 'completed',
  );
  const claimed = view.events.indexOf(rewardWrites(view)[0]);
  const refreshed = view.events.findIndex((event) => event.route === '/auth/me');
  assert.ok(saved < claimed && claimed < refreshed);
  assert.deepEqual(rewardWrites(view)[0].patch, {});
  assert.equal(view.app.userState.electrons, 10);
  assert.equal(view.app.userState.manetrons, 10);
  assert.equal(view.events.filter((event) => event.type === 'sync-wallet').length, 1);
  assert.equal(view.dialog.open, false);
});

test('failed completion saves never claim and retry waits for the acknowledged full record', async () => {
  let fail = true;
  const view = finalStepFixture({
    beforeRequest({ version, patch }) {
      if (version === VERSION && patch?.status === 'completed' && fail)
        throw new Error('save offline');
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(view.server.get(VERSION).completedAt, null);
  assert.equal(rewardWrites(view).length, 0);
  assert.equal(view.retry.hidden, false);
  fail = false;
  view.retry.click();
  await settle();
  assert.equal(rewardWrites(view).length, 1);
  assert.equal(view.dialog.open, false);
});

test('failed reward claims keep completed progress and expose an explicit retry without optimistic balances', async () => {
  let fail = true;
  const view = finalStepFixture({
    beforeRequest({ route, method }) {
      if (route === '/onboarding/reward' && method === 'POST' && fail)
        throw new Error('reward offline');
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(view.server.get(VERSION).status, 'completed');
  assert.equal(view.rewardReceipts.size, 0);
  assert.equal(view.app.userState.electrons, undefined);
  assert.equal(view.dialog.open, true);
  assert.equal(view.retry.hidden, false);
  assert.match(
    view.nodes.find((node) => node.classList.contains('max-tour-status')).textContent,
    /尚未确认/,
  );
  fail = false;
  view.retry.click();
  await settle();
  assert.equal(view.rewardReceipts.size, 1);
  assert.equal(view.app.userState.electrons, 10);
  assert.equal(view.dialog.open, false);
});

test('a lost award response can be retried idempotently and replays keep a single receipt', async () => {
  let value;
  let loseResponse = true;
  const view = finalStepFixture({
    setup(next) {
      value = next;
    },
    beforeRequest({ route, method }) {
      if (route === '/onboarding/reward' && method === 'POST' && loseResponse) {
        value.rewardReceipts.set('member-token', stamp);
        loseResponse = false;
        throw new Error('response lost after commit');
      }
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(view.app.userState.electrons, undefined);
  assert.equal(view.retry.hidden, false);
  view.retry.click();
  await settle();
  assert.equal(rewardWrites(view).length, 2);
  assert.equal(view.rewardReceipts.size, 1);
  assert.equal(view.app.userState.electrons, 10);
  assert.equal(view.dialog.open, false);
  const replay = finalStepFixture({
    states: { [VERSION]: { status: 'in_progress', step: STEPS.length - 1, completedAt: stamp } },
    setup(next) {
      next.rewardReceipts.set('member-token', stamp);
    },
  });
  await settle();
  replay.next.click();
  await settle();
  assert.equal(replay.rewardReceipts.size, 1);
  assert.equal(replay.app.userState.electrons, 10);
  assert.equal(replay.dialog.open, false);
});

test('legacy completed members can claim from the guide card while GET remains read-only', async () => {
  const view = fixture({
    states: { 'max-v1': { status: 'completed', completedAt: stamp, seenAt: stamp } },
    setup: rewardCard,
  });
  await settle();
  const status = view.doc.getElementById('guide-reward-status');
  const button = view.doc.getElementById('guide-reward-claim');
  assert.match(status.textContent, /老用户同样可领取/);
  assert.equal(button.disabled, false);
  assert.equal(view.rewardReceipts.size, 0);
  assert.equal(rewardWrites(view).length, 0);
  claimReward(view);
  claimReward(view);
  await settle();
  assert.equal(rewardWrites(view).length, 1);
  assert.equal(view.rewardReceipts.size, 1);
  assert.match(status.textContent, /已领取 10 电元 \+ 10 磁元/);
  assert.equal(button.disabled, true);
  await view.controller.refresh();
  assert.equal(rewardWrites(view).length, 1, 'refresh only reads the existing receipt');
});

test('all five visit ticks alone do not enable the reward', async () => {
  const view = fixture({
    states: {
      [VERSION]: {
        completedTasks: [
          'explore_world',
          'visit_discussion',
          'meet_max',
          'open_workbench',
          'visit_inventory',
        ],
      },
    },
    setup: rewardCard,
  });
  await settle();
  assert.equal(view.doc.getElementById('guide-reward-claim').disabled, true);
  assert.match(view.doc.getElementById('guide-reward-status').textContent, /完成完整新手导览后/);
  assert.equal(view.rewardReceipts.size, 0);
});

test('reward query and wallet failures have distinct retries and never repeat a confirmed grant', async () => {
  let failQuery = true;
  let failWallet = true;
  const view = fixture({
    states: { [VERSION]: { status: 'completed', completedAt: stamp } },
    setup: rewardCard,
    beforeRequest({ route, method }) {
      if (route === '/onboarding/reward' && method === 'GET' && failQuery)
        throw new Error('query offline');
      if (route === '/auth/me' && failWallet) throw new Error('wallet offline');
    },
  });
  await settle();
  const button = view.doc.getElementById('guide-reward-claim');
  assert.equal(button.textContent, '重试查询');
  failQuery = false;
  claimReward(view);
  await settle();
  assert.equal(rewardWrites(view).length, 0);
  claimReward(view);
  await settle();
  assert.equal(view.rewardReceipts.size, 1);
  assert.equal(button.textContent, '刷新余额');
  assert.match(view.doc.getElementById('guide-reward-status').textContent, /奖励已领取.*尚未刷新/);
  assert.equal(view.app.userState.electrons, undefined);
  failWallet = false;
  claimReward(view);
  await settle();
  assert.equal(rewardWrites(view).length, 1);
  assert.equal(view.app.userState.electrons, 10);
});

test('a stalled post-award balance read times out and its retry never posts another reward', async (t) => {
  let holdWallet = true;
  let signal;
  const view = finalStepFixture({
    beforeRequest({ route, options }) {
      if (route === '/auth/me' && holdWallet) {
        signal = options.signal;
        return new Promise(() => {});
      }
      return undefined;
    },
  });
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  view.next.click();
  await settle();
  assert.equal(view.rewardReceipts.size, 1);
  assert.equal(view.next.disabled, true);
  t.mock.timers.tick(10000);
  await settle();
  assert.equal(signal.aborted, true);
  assert.equal(view.next.disabled, false);
  assert.equal(view.retry.hidden, false);
  assert.match(
    view.nodes.find((node) => node.classList.contains('max-tour-status')).textContent,
    /已领取.*尚未刷新/,
  );
  holdWallet = false;
  view.retry.click();
  await settle();
  assert.equal(rewardWrites(view).length, 1);
  assert.equal(view.app.userState.electrons, 10);
  assert.equal(view.dialog.open, false);
});

test('guests completing the full guide and members completing a short release never claim', async () => {
  const step = STEPS.length - 1;
  const guest = finalStepFixture({
    member: false,
    setup(value) {
      value.memory.set(
        `freebbs_guide_guest_${VERSION}`,
        JSON.stringify({ ...emptyProgress(), status: 'in_progress', step, seenAt: stamp }),
      );
    },
  });
  await settle();
  guest.next.click();
  await settle();
  assert.equal(JSON.parse(guest.memory.get(`freebbs_guide_guest_${VERSION}`)).status, 'completed');
  assert.equal(
    guest.events.some((event) => event.type === 'request'),
    false,
  );
  const releaseSteps = stepsFor(LATEST_RELEASE.id);
  const last = releaseSteps.length - 1;
  const member = fixture({
    href: `${releaseSteps[last].route}?guideTour=1&guideVersion=${LATEST_RELEASE.id}`,
    states: { [LATEST_RELEASE.id]: { status: 'in_progress', step: last } },
    setup: (value) => {
      value.node(releaseSteps[last].target);
      for (const action of releaseSteps[last].prepare || []) value.node(action.whenMissing);
    },
  });
  await settle();
  member.next.click();
  await settle();
  assert.equal(member.server.get(LATEST_RELEASE.id).status, 'completed');
  assert.equal(member.server.get(VERSION).completedAt, null);
  assert.equal(rewardWrites(member).length, 0);
});

test('skipping the final station pauses without fabricating full completion or reward eligibility', async () => {
  const view = finalStepFixture();
  await settle();
  view.nodes.find((node) => node.textContent === '跳过此站').click();
  await settle();
  assert.equal(view.server.get(VERSION).status, 'skipped');
  assert.equal(view.server.get(VERSION).completedAt, null);
  assert.equal(rewardWrites(view).length, 0);
  assert.equal(view.dialog.open, false);
});

test('an account switch while a reward POST is pending isolates the old receipt and UI', async () => {
  const post = deferred();
  const view = fixture({
    states: { [VERSION]: { status: 'completed', completedAt: stamp } },
    setup: rewardCard,
    beforeRequest({ route, method }) {
      if (route === '/onboarding/reward' && method === 'POST') return post.promise;
      return undefined;
    },
  });
  await settle();
  claimReward(view);
  await settle();
  view.app.userState = { isLoggedIn: true, uid: 'next', token: 'next-token' };
  view.listeners.get('freebbs:session-change')();
  await settle();
  post.resolve();
  await settle();
  assert.equal(view.rewardReceipts.has('member-token'), true);
  assert.equal(view.rewardReceipts.has('next-token'), false);
  assert.match(view.doc.getElementById('guide-reward-status').textContent, /可以领取/);
  assert.equal(
    view.events.some((event) => event.type === 'sync-wallet'),
    false,
  );
  assert.equal(
    view.events.some((event) => event.route === '/auth/me'),
    false,
  );
});

test('cross-tab credential changes discard pending reward queries and balance replies', async () => {
  for (const heldRoute of ['/onboarding/reward', '/auth/me']) {
    const pending = deferred();
    let hold = heldRoute === '/onboarding/reward';
    const view = fixture({
      states: { [VERSION]: { status: 'completed', completedAt: stamp } },
      setup: rewardCard,
      beforeRequest({ route }) {
        if (route === heldRoute && hold) return pending.promise;
        return undefined;
      },
    });
    await settle();
    if (heldRoute === '/auth/me') {
      hold = true;
      claimReward(view);
      await settle();
    }
    view.listeners.get('storage')({ key: 'free_bbs_auth_token', newValue: 'other-token' });
    pending.resolve();
    await settle();
    assert.equal(view.doc.getElementById('guide-reward-claim').hidden, true);
    assert.match(view.doc.getElementById('guide-reward-status').textContent, /账号已变化/);
    assert.equal(
      view.events.some((event) => event.type === 'sync-wallet'),
      false,
    );
  }
});

test('a dynamically rendered station button keeps its station when its nested title is clicked', async () => {
  const view = fixture({ setup: (value) => value.node('#guide-station-list') });
  await settle();
  const button = view.doc
    .querySelectorAll('[data-guide-station]')
    .find((node) => node.dataset.guideStation === 'world');
  assert.ok(button);
  view.listeners.get('document:click')({ target: button.children[0], preventDefault() {} });
  await settle();
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.equal(new URL(navigation.url, view.win.location.origin).pathname, '/world');
  assert.equal(view.server.get(VERSION).step, indexOf('world-atlas'));
});

test('a station chosen while the login session restores waits and saves to the restored member', async () => {
  const ready = deferred();
  const view = fixture({
    member: false,
    sessionReady: ready.promise,
    states: { [VERSION]: { seenAt: null }, [LATEST_RELEASE.id]: { seenAt: null } },
    setup: (value) => value.node('#guide-station-list'),
  });
  const button = view.doc
    .querySelectorAll('[data-guide-station]')
    .find((node) => node.dataset.guideStation === 'world');
  view.listeners.get('document:click')({ target: button.children[0], preventDefault() {} });
  await settle();
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
    'do not navigate with guest progress while a member session is still restoring',
  );
  view.app.userState = { isLoggedIn: true, uid: 'member', token: 'member-token' };
  view.listeners.get('freebbs:session-change')();
  ready.resolve();
  await settle();
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.equal(new URL(navigation.url, view.win.location.origin).pathname, '/world');
  assert.equal(view.server.get(VERSION).step, indexOf('world-atlas'));
  assert.equal(view.server.get(VERSION).status, 'in_progress');
  assert.equal(view.memory.has(`freebbs_guide_guest_${VERSION}`), false);
});

test('native tour advances an actual course link only after its progress is acknowledged', async () => {
  const id = 'world-course-orbit';
  const index = indexOf(id);
  const step = STEPS[index];
  const saveGate = deferred();
  const view = fixture({
    href: '/world?guideTour=1',
    states: {
      [VERSION]: { status: 'in_progress', step: index, completedTasks: ['explore_world'] },
    },
    beforeRequest: ({ method, patch }) =>
      method === 'PATCH' && patch.step === index + 1 ? saveGate.promise : undefined,
    setup(value) {
      value.node(step.target);
      for (const prepare of step.prepare || []) value.node(prepare.whenMissing);
      const link = value.node(step.action.selector, { tag: 'a' });
      link.setAttribute(
        'href',
        '/course?course=math&query=a%2Bb&guideTour=0&guideVersion=stale#chapter-1',
      );
    },
  });
  await settle();
  assert.equal(view.dialog.tagName, 'DIALOG');
  assert.equal(view.dialog.open, true);
  assert.equal(view.controller.activeStep, index);
  view.next.click();
  await settle();
  assert.equal(view.events.filter((event) => event.type === 'navigate').length, 0);
  const requested = view.events.find(
    (event) => event.type === 'request' && event.method === 'PATCH',
  );
  assert.equal(requested.patch.step, index + 1);
  assert.equal(requested.patch.version, VERSION);
  saveGate.resolve();
  await settle();
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.ok(navigation);
  const url = new URL(navigation.url, view.win.location.origin);
  assert.equal(url.pathname, '/course');
  assert.equal(url.searchParams.get('course'), 'math');
  assert.equal(url.searchParams.get('query'), 'a+b');
  assert.equal(url.searchParams.get('guideTour'), '1');
  assert.equal(url.searchParams.get('guideVersion'), null);
  assert.equal(url.hash, '#chapter-1');
  assert.equal(view.server.get(VERSION).step, index + 1);
  assert.equal(
    view.events.filter((event) => event.type === 'click').length,
    1,
    'the engine navigates the validated link, not the underlying arbitrary click handler',
  );
});

test('a rotated world restores mathematics with only the approved Home shortcut before entering its course stage', async (t) => {
  const index = indexOf('world-course-orbit');
  const step = STEPS[index];
  const keyAction = step.prepare.find((action) => action.key);
  assert.equal(keyAction.selector, '#world-orbit');
  assert.equal(keyAction.key, 'Home');
  let mathematics;
  let courseStage;
  const view = fixture({
    href: '/world?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      for (const action of step.prepare.slice(0, 2)) value.node(action.whenMissing);
      courseStage = value.node(step.target);
      courseStage.hidden = true;
      const openAction = step.prepare[3];
      let overviewOpen = false;
      const overview = value.node('#world-modal', { tag: 'dialog' });
      mathematics = value.node(openAction.selector, {
        tag: 'button',
        click: () => {
          assert.equal(mathematics.hidden, false, 'the guide never clicks an off-orbit island');
          overviewOpen = true;
        },
      });
      mathematics.hidden = true;
      value.selectors.set(keyAction.whenMissing, () => (mathematics.hidden ? [] : [mathematics]));
      value.selectors.set(openAction.whenMissing, () => (overviewOpen ? [overview] : []));
      overview.getBoundingClientRect = () => ({ width: overviewOpen ? 400 : 0, height: 300 });
      const enterAction = step.prepare[4];
      value.node(enterAction.selector, {
        tag: 'button',
        click: () => {
          assert.equal(overviewOpen, true);
          courseStage.hidden = false;
        },
      });
      value.selectors.set(enterAction.whenMissing, () => (courseStage.hidden ? [] : [courseStage]));
      const orbit = value.node('#world-orbit');
      orbit.addEventListener('keydown', (event) => {
        assert.equal(event.key, 'Home');
        assert.equal(event.bubbles, true);
        mathematics.hidden = false;
      });
    },
  });
  t.after(() => view.controller.pause());
  await settle();
  view.flushFrames();
  assert.equal(mathematics.hidden, false);
  assert.equal(courseStage.hidden, false);
  assert.equal(view.retry.hidden, true);
  assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
  assert.deepEqual(
    view.events.filter((event) => event.type === 'dispatch'),
    [{ type: 'dispatch', node: 'world-orbit', key: 'Home' }],
  );
  assert.equal(view.events.filter((event) => event.type === 'click').length, 2);
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
  assert.equal(rewardWrites(view).length, 0);
});

test('archived v3: math spotlight preserves the entire island and restores its overlapping hub after leaving', async () => {
  const index = indexOf('world-mathematics', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  const rect = { left: 400, top: 200, right: 700, bottom: 600, width: 300, height: 400 };
  for (const leave of ['pause', 'next']) {
    let mathClicks = 0;
    const view = archivedFixture({
      href: '/world?guideTour=1',
      observeMutations: true,
      states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
      setup(value) {
        value.node(step.target, {
          tag: 'button',
          rect,
          click: () => {
            mathClicks += 1;
          },
        });
        const core = value.node('#world-core');
        core.className = 'world-core';
        for (const prepare of step.prepare) value.node(prepare.whenMissing);
        const next = ARCHIVED_STEPS[index + 1];
        value.node(next.target);
        for (const prepare of next.prepare) value.node(prepare.whenMissing);
      },
    });
    await settle();
    view.flushFrames();
    const core = view.doc.querySelector('#world-core');
    const island = view.doc.querySelector(step.target);
    const spotlight = view.doc.querySelector('.max-tour-spotlight');
    assert.equal(core.classList.contains('max-tour-focus-hidden'), true);
    assert.deepEqual(island.getBoundingClientRect(), rect, 'orbit geometry must remain unchanged');
    assert.equal(spotlight.style.top, '192px');
    assert.equal(spotlight.style.height, '416px', 'the full island and label remain illuminated');
    assert.equal(mathClicks, 0, 'framing the island cannot activate it');
    for (let i = 0; i < 3; i += 1) {
      await settle();
      view.flushFrames();
    }
    await settle();
    assert.equal(view.frames.size, 0, 'guide-owned focus classes cannot schedule an endless RAF');
    if (leave === 'pause') await view.controller.pause();
    else view.next.click();
    await settle();
    assert.equal(core.className, 'world-core', `${leave} must restore the hub`);
    assert.equal(mathClicks, leave === 'next' ? 1 : 0);
  }
});

test('archived v3: knowledge companions explains its small toggle before opening and closing the real panel', async () => {
  const index = indexOf('knowledge-companions', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  let panel;
  let toggle;
  const clicks = [];
  const view = archivedFixture({
    href: '/knowledge?course=math&node=MA-01-1&guideTour=1',
    states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      panel = value.node('#knowledge-chat-panel', {
        rect: { left: 700, top: 100, right: 1200, bottom: 800, width: 500, height: 700 },
      });
      toggle = value.node('#knowledge-chat-toggle', {
        tag: 'button',
        rect: { left: 1300, top: 500, right: 1350, bottom: 550, width: 50, height: 50 },
        click: () => {
          clicks.push('toggle');
          panel.hidden = !panel.hidden;
          toggle.setAttribute('aria-expanded', String(!panel.hidden));
        },
      });
      const close = value.node('#knowledge-chat-close', {
        tag: 'button',
        click: () => {
          clicks.push('close');
          panel.hidden = true;
          toggle.setAttribute('aria-expanded', 'false');
        },
      });
      panel.append(close);
      value.selectors.set('#knowledge-chat-toggle[aria-expanded="false"]', () =>
        panel.hidden ? [toggle] : [],
      );
    },
  });
  await settle();
  view.flushFrames();
  assert.equal(panel.hidden, true, 'the entry button is introduced with the panel collapsed');
  assert.equal(view.doc.querySelector('.max-tour-spotlight').style.width, '66px');
  assert.equal(view.next.textContent, '打开学习面板');
  const writes = view.events.filter((event) => event.method === 'PATCH').length;
  view.next.click();
  await settle();
  view.flushFrames();
  assert.equal(panel.hidden, false);
  assert.equal(view.controller.activeStep, index, 'opening stays within the published step');
  assert.equal(view.server.get(ARCHIVED_VERSION).step, index);
  assert.equal(view.events.filter((event) => event.method === 'PATCH').length, writes);
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
  assert.equal(view.doc.querySelector('.max-tour-spotlight').style.width, '516px');
  assert.equal(view.next.textContent, '收起面板，继续导览');
  assert.deepEqual(clicks, ['close', 'toggle']);
  for (const selector of ['.is-alternate', '.max-tour-target-action']) {
    const closeControl = view.doc.querySelector(selector);
    assert.equal(closeControl.hidden, false);
    closeControl.click();
    await settle();
    view.flushFrames();
    assert.equal(panel.hidden, true, 'both visible close controls must close the real panel');
    assert.equal(
      view.controller.activeStep,
      index,
      'closing the panel does not force a new station',
    );
    assert.equal(view.doc.querySelector('.max-tour-spotlight').style.width, '66px');
    assert.equal(view.next.textContent, '打开学习面板');
    assert.equal(
      view.events.some((event) => event.type === 'navigate'),
      false,
    );
    view.next.click();
    await settle();
    view.flushFrames();
    assert.equal(panel.hidden, false, 'the same entry remains usable after closing');
  }
  assert.equal(view.events.filter((event) => event.method === 'PATCH').length, writes);
  view.next.click();
  await settle();
  assert.equal(panel.hidden, true);
  assert.deepEqual(clicks, ['close', 'toggle', 'toggle', 'toggle', 'close', 'toggle', 'close']);
  assert.equal(view.server.get(ARCHIVED_VERSION).step, index + 1);
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.equal(new URL(navigation.url, view.win.location.origin).pathname, '/discussion');
  assert.equal(step.reveal.target, '#knowledge-chat-panel');
});

test('archived v4: desktop and mobile discussion composer entries stay read-only', async () => {
  const version = 'max-v4';
  const index = indexOf('discussion-composer', version);
  const step = stepsFor(version)[index];
  assert.equal(step.target, '#discussion-create-toggle, .mobile-publish');
  assert.deepEqual(step.prepare, [
    {
      selector: '#discussion-detail [data-action="close-detail"]',
      whenMissing: 'body:not(.post-reading)',
    },
  ]);
  assert.equal(step.action, undefined);
  for (const mobile of [false, true]) {
    let entry;
    const view = fixture({
      href: '/discussion?guideTour=1&guideVersion=max-v4',
      states: { [version]: { status: 'in_progress', step: index } },
      setup(value) {
        value.node(step.prepare[0].whenMissing);
        const options = {
          tag: 'button',
          click: () => assert.fail('the introduction must not navigate or create a publish draft'),
        };
        const desktop = value.node('#discussion-create-toggle', options);
        const phone = value.node('.mobile-publish', options);
        desktop.hidden = mobile;
        phone.hidden = !mobile;
        value.selectors.set(step.target, () => [desktop, phone]);
        entry = mobile ? phone : desktop;
      },
    });
    await settle();
    view.flushFrames();
    assert.equal(view.controller.activeStep, index);
    assert.equal(view.dialog.open, true);
    assert.equal(view.next.textContent, '下一步 →');
    assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
    assert.ok(
      view.observers.some(
        (observer) => !observer.mutation && observer.targets.some(({ node }) => node === entry),
      ),
      'the first visible desktop/mobile candidate is the actual observed target',
    );
    assert.equal(
      view.events.some((event) => event.type === 'navigate'),
      false,
    );
    assert.equal(
      view.events.some((event) => event.type === 'click'),
      false,
    );
    view.next.click();
    await settle();
    const navigation = view.events.find((event) => event.type === 'navigate');
    const url = new URL(navigation.url, view.win.location.origin);
    assert.equal(url.pathname, '/workbench');
    assert.equal(url.searchParams.get('guideTour'), '1');
    assert.equal(view.events.filter((event) => event.type === 'navigate').length, 1);
    assert.deepEqual(
      view.events.filter((event) => event.type === 'click').map((event) => event.node),
      ['guide-primary'],
    );
  }
});

test('archived v3: a late list scroll restoration is reframed once below the fixed header unless the tour was paused', async () => {
  const index = indexOf('discussion-reply-max', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  for (const paused of [false, true]) {
    let scrollY = 0;
    let framingCalls = 0;
    let composer;
    const view = archivedFixture({
      href: '/discussion?guideTour=1',
      states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
      setup(value) {
        value.node('.main-content');
        const { win } = value;
        win.getComputedStyle = (node, pseudo) =>
          pseudo === '::before'
            ? { position: 'fixed', display: 'block', height: '72px', borderBottomWidth: '0px' }
            : { display: 'block', visibility: 'visible' };
        win.scrollBy = ({ top }) => {
          scrollY += top;
        };
        value.node(step.target);
        for (const prepare of step.prepare) value.node(prepare.whenMissing);
        value.node(step.action.selector, {
          tag: 'button',
          click: () => {
            win.requestAnimationFrame(() => {
              scrollY = 575;
            });
          },
        });
        composer = value.node('#discussion-create-toggle', { tag: 'button' });
        value.selectors.set(ARCHIVED_STEPS[index + 1].target, composer);
        value.node(ARCHIVED_STEPS[index + 1].prepare[0].whenMissing);
        composer.getBoundingClientRect = () => ({
          left: 1134,
          right: 1228,
          top: 597 - scrollY,
          bottom: 641 - scrollY,
          width: 94,
          height: 44,
        });
        composer.scrollIntoView = () => {
          framingCalls += 1;
          scrollY = 169;
        };
      },
    });
    await settle();
    view.flushFrames();
    view.next.click();
    await settle();
    assert.equal(view.controller.activeStep, index + 1);
    assert.equal(framingCalls, 1);
    if (paused) await view.controller.pause();
    view.flushFrames();
    if (paused) {
      assert.equal(scrollY, 575, 'a paused tour must not fight the page scroll restoration');
      assert.equal(framingCalls, 1);
    } else {
      const rect = composer.getBoundingClientRect();
      assert.ok(rect.top >= 90, 'the real entry must remain below the fixed 72px header');
      assert.equal(framingCalls, 2, 'frame again after the page restores its list position');
      assert.equal(view.doc.querySelector('.max-tour-spotlight').style.top, `${rect.top - 8}px`);
      view.listeners.get('scroll')();
      view.flushFrames();
      assert.equal(framingCalls, 2, 'ordinary scroll updates must not repeatedly force framing');
    }
  }
});

test('archived v3: guide framing measures the new desktop header instead of the removed pseudo heading', async () => {
  const index = indexOf('settings-security', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  for (const headerBottom of [94, 138, 180]) {
    let scrollY = 0;
    let target;
    const view = archivedFixture({
      href: '/settings?guideTour=1',
      states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
      setup(value) {
        const { win } = value;
        value.node('.main-content');
        value.node('.desktop-header', {
          rect: {
            left: 220,
            right: 1440,
            top: 0,
            bottom: headerBottom,
            width: 1220,
            height: headerBottom,
          },
        });
        win.getComputedStyle = (node, pseudo) =>
          pseudo === '::before'
            ? { display: 'none', position: 'static' }
            : { display: 'block', visibility: 'visible' };
        win.scrollBy = ({ top }) => {
          scrollY += top;
        };
        target = value.node(step.target);
        target.getBoundingClientRect = () => ({
          left: 250,
          right: 1400,
          top: 500 - scrollY,
          bottom: 900 - scrollY,
          width: 1150,
          height: 400,
        });
      },
    });
    await settle();
    view.flushFrames();
    assert.equal(target.getBoundingClientRect().top, headerBottom + 18);
    assert.equal(view.doc.querySelector('.max-tour-spotlight').style.top, `${headerBottom + 10}px`);
    await view.controller.pause();
  }
});

test('archived v3: mobile personal folds open only for the current target and preserve their original state when leaving', async () => {
  const index = indexOf('settings-reading', ARCHIVED_VERSION);
  for (const originallyOpen of [false, true]) {
    for (const leave of ['next', 'pause']) {
      let readingFold;
      let passwordFold;
      let unrelatedFold;
      let fontChoice;
      const view = archivedFixture({
        href: '/settings?guideTour=1',
        states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
        setup(value) {
          readingFold = value.node('#reading-fold', { tag: 'details' });
          readingFold.className = 'personal-fold';
          readingFold.open = originallyOpen;
          const reading = value.node(ARCHIVED_STEPS[index].target, {
            tag: 'form',
            click: () => assert.fail('a tour must not click or submit the reading form'),
          });
          fontChoice = value.node('#font-choice', { tag: 'select' });
          fontChoice.value = 'existing-font';
          reading.append(fontChoice);
          readingFold.append(reading);
          passwordFold = value.node('#password-fold', { tag: 'details' });
          passwordFold.className = 'personal-fold';
          passwordFold.append(
            value.node(ARCHIVED_STEPS[index + 1].target, {
              tag: 'form',
              click: () => assert.fail('a tour must not click or submit the password form'),
            }),
          );
          unrelatedFold = value.node('#unrelated-fold', { tag: 'details' });
          unrelatedFold.className = 'personal-fold';
        },
      });
      await settle();
      view.flushFrames();
      assert.equal(readingFold.open, true, 'a closed target fold must reveal its real content');
      assert.equal(passwordFold.open, false, 'future targets must stay in their existing state');
      assert.equal(unrelatedFold.open, false);
      assert.equal(view.doc.querySelector('.max-tour-spotlight').hidden, false);
      view.listeners.get('resize')();
      view.flushFrames();
      assert.equal(readingFold.open, true, 'geometry remeasurement must not undo the reveal');
      if (leave === 'next') {
        view.next.click();
        await settle();
        view.flushFrames();
        assert.equal(view.controller.activeStep, index + 1);
        assert.equal(passwordFold.open, true, 'only the newly selected target fold opens');
        assert.equal(readingFold.open, originallyOpen);
      }
      await view.controller.pause();
      assert.equal(
        readingFold.open,
        originallyOpen,
        `${leave} must preserve the original fold state`,
      );
      assert.equal(passwordFold.open, false);
      assert.equal(unrelatedFold.open, false);
      assert.equal(fontChoice.value, 'existing-font');
      assert.equal(
        view.events.filter((event) => event.type === 'click' && event.node !== 'guide-primary')
          .length,
        0,
        'fold preparation must not click form controls',
      );
    }
  }
});

test('unsafe target hrefs neither advance saved progress nor navigate', async () => {
  const index = indexOf('course-enter-knowledge');
  const step = STEPS[index];
  const view = fixture({
    href: '/course?course=math&guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      const link = value.node(step.target, { tag: 'a' });
      value.selectors.set(step.action.selector, link);
      for (const prepare of step.prepare || []) value.selectors.set(prepare.whenMissing, link);
      link.setAttribute('href', 'https://evil.test/knowledge?course=math&point=MA-01-1');
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.server.get(VERSION).step, index);
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
  assert.equal(
    view.events.some((event) => event.type === 'request' && event.method === 'PATCH'),
    false,
  );
  assert.equal(view.retry.hidden, false);
  assert.match(
    view.nodes.find((node) => node.classList.contains('max-tour-status')).textContent,
    /入口已变化/,
  );
  await view.controller.pause();
  assert.equal(view.dialog.open, false, 'an invalid link must never trap the user in the overlay');
});

test('archived v3: resuming the ledger shows loading first then its real dialog with Max on top without toggling twice', async () => {
  const index = indexOf('inventory-ledger', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  let ledger;
  let openCount = 0;
  const view = archivedFixture({
    href: '/inventory?guideTour=1',
    states: {
      [ARCHIVED_VERSION]: {
        status: 'in_progress',
        step: index,
        completedTasks: ['visit_inventory'],
      },
    },
    setup(value) {
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      const contents = value.node(step.target);
      ledger.append(contents);
      value.selectors.set(step.target, () => (ledger.open ? [contents] : []));
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
      value.node('#wallet-ledger-open', {
        tag: 'button',
        click: () => {
          openCount += 1;
          ledger.showModal();
        },
      });
    },
  });
  await settle();
  assert.equal(openCount, 1);
  assert.equal(ledger.open, true);
  assert.equal(view.dialog.open, true);
  const opens = view.events.filter((event) => event.type === 'show-modal');
  assert.deepEqual(
    opens.map((event) => event.node),
    ['max-tour', 'wallet-ledger', 'max-tour', 'max-tour'],
  );
  assert.equal(view.controller.activeStep, index);
  view.flushFrames();
  assert.equal(
    view.nodes.find((node) => node.classList.contains('max-tour-spotlight')).hidden,
    false,
  );
  await view.controller.pause();
  assert.equal(view.dialog.open, false);
  assert.equal(view.doc.body.style.overflow, 'auto');
});

test('Escape remains available during a held save, restores focus and prevents delayed navigation', async () => {
  const index = indexOf('home-launchpad');
  const gate = deferred();
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    beforeRequest: ({ method, patch }) =>
      method === 'PATCH' && patch.step === index + 1 ? gate.promise : undefined,
    setup(value) {
      value.node(STEPS[index].target);
    },
  });
  const previousFocus = view.doc.activeElement;
  await settle();
  assert.equal(view.doc.body.style.overflow, 'hidden');
  view.next.click();
  await settle();
  assert.equal(view.next.disabled, true);
  const event = view.dialog.fire('keydown', { key: 'Escape' });
  assert.equal(event.prevented, true);
  assert.equal(view.dialog.open, false);
  assert.equal(view.doc.activeElement, previousFocus);
  assert.equal(view.doc.body.style.overflow, 'auto');
  gate.resolve();
  await settle();
  assert.equal(
    view.events.some((entry) => entry.type === 'navigate'),
    false,
  );
  assert.equal(view.server.get(VERSION).status, 'skipped');
});

test('a failed progress save leaves the highlighted step and lets Retry finish the same transition', async () => {
  const index = indexOf('home-launchpad');
  let fail = true;
  const view = fixture({
    href: '/?guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    beforeRequest({ method, patch }) {
      if (method === 'PATCH' && patch.step === index + 1 && fail)
        throw new Error('preview offline');
    },
    setup(value) {
      value.node(STEPS[index].target);
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.server.get(VERSION).step, index);
  assert.equal(
    view.events.some((entry) => entry.type === 'navigate'),
    false,
  );
  assert.equal(view.retry.hidden, false);
  fail = false;
  view.retry.click();
  await settle();
  assert.equal(view.server.get(VERSION).step, index + 1);
  assert.equal(view.events.filter((entry) => entry.type === 'navigate').length, 1);
});

test('manual welcome load errors can be retried while its native dialog remains open', async () => {
  let fail = true;
  const view = fixture({
    beforeRequest({ method, version }) {
      if (method === 'GET' && version === LATEST_RELEASE.id && fail)
        throw new Error('release offline');
    },
  });
  await settle();
  // initialize attempted the latest release once; its failure did not open a dialog.
  await view.controller.start(LATEST_RELEASE.id);
  assert.equal(view.dialog.open, true);
  assert.equal(view.retry.hidden, false);
  fail = false;
  const before = view.events.filter(
    (event) => event.type === 'request' && event.version === LATEST_RELEASE.id,
  ).length;
  view.retry.click();
  await settle();
  assert.equal(
    view.events.filter((event) => event.type === 'request' && event.version === LATEST_RELEASE.id)
      .length,
    before + 1,
  );
  assert.equal(view.retry.hidden, true);
  assert.equal(view.controller.snapshot().version, LATEST_RELEASE.id);
});

test('a manually selected release wins over a delayed first-account automatic welcome', async () => {
  const initialRead = deferred();
  const view = fixture({
    states: {
      [VERSION]: { seenAt: null },
      [LATEST_RELEASE.id]: { seenAt: null },
    },
    async beforeRequest({ method, version }) {
      if (method === 'GET' && version === VERSION) await initialRead.promise;
    },
  });
  await settle();
  await view.controller.start(LATEST_RELEASE.id);
  assert.equal(view.doc.getElementById('max-tour-title').textContent, LATEST_RELEASE.title);
  initialRead.resolve();
  await settle();
  assert.equal(view.controller.snapshot().version, LATEST_RELEASE.id);
  assert.equal(view.doc.getElementById('max-tour-title').textContent, LATEST_RELEASE.title);
  view.next.click();
  await settle();
  const navigation = view.events.find((event) => event.type === 'navigate');
  const destination = new URL(navigation.url, view.win.location.origin);
  assert.equal(destination.pathname, stepsFor(LATEST_RELEASE.id)[0].route);
  assert.equal(destination.searchParams.get('guideVersion'), LATEST_RELEASE.id);
  assert.equal(view.server.get(VERSION).status, 'not_started');
  assert.equal(view.server.get(VERSION).seenAt, null);
});

test('release replay uses its own step indexes and never changes the acknowledged full-tour position', async () => {
  const release = 'guide-depth-2026-09';
  const releaseIndex = indexOf('inventory-ledger-entry', release);
  const fullIndex = indexOf('course-relations');
  const step = stepsFor(release)[releaseIndex];
  let ledger;
  const view = fixture({
    href: `/inventory?guideTour=1&guideVersion=${release}`,
    states: {
      [VERSION]: { status: 'in_progress', step: fullIndex, completedTasks: ['visit_inventory'] },
      [release]: { status: 'in_progress', step: releaseIndex },
    },
    setup(value) {
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      const next = stepsFor(release)[releaseIndex + 1];
      const contents = value.node(next.target);
      ledger.append(contents);
      value.selectors.set(next.target, () => (ledger.open ? [contents] : []));
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
      value.node(step.target, {
        tag: 'button',
        click: () => {
          ledger.showModal();
        },
      });
    },
  });
  await settle();
  assert.equal(view.controller.snapshot().version, release);
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, releaseIndex + 1);
  assert.equal(ledger.open, true);
  assert.equal(view.server.get(release).step, releaseIndex + 1);
  assert.equal(view.server.get(VERSION).step, fullIndex);
  assert.deepEqual(view.server.get(release).completedTasks, []);
  assert.equal(
    view.events.filter((event) => event.type === 'click' && event.node === 'wallet-ledger-open')
      .length,
    1,
  );
  await view.controller.pause();
});

test('the short release keeps its prepared ledger open while the first row loads late', async () => {
  const release = 'guide-depth-2026-09';
  const index = indexOf('inventory-ledger-entry', release);
  const entry = stepsFor(release)[index];
  const details = stepsFor(release)[index + 1];
  const pendingTimers = [];
  let ledger;
  let loaded = false;
  const view = fixture({
    href: `/inventory?guideTour=1&guideVersion=${release}`,
    states: {
      [VERSION]: { completedTasks: ['visit_inventory'] },
      [release]: { status: 'in_progress', step: index },
    },
    setup(value) {
      Object.assign(value.win, { setTimeout: (callback) => pendingTimers.push(callback) });
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      const row = value.node(details.target);
      ledger.append(row);
      value.selectors.set(details.target, () => (ledger.open && loaded ? [row] : []));
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
      value.node(entry.target, { tag: 'button', click: () => ledger.showModal() });
    },
  });
  await settle();
  view.next.click();
  await settle();
  assert.equal(details.id, 'inventory-ledger', 'the release skips the ready filter-toolbar step');
  assert.equal(view.controller.activeStep, index + 1);
  assert.equal(ledger.open, true);
  assert.equal(pendingTimers.length, 1, 'Max waits for the still-pending first row');
  assert.equal(
    view.events.filter((event) => event.type === 'close-modal' && event.node === 'wallet-ledger')
      .length,
    0,
    'closing a loading ledger can invalidate its in-flight read even if it is immediately reopened',
  );
  assert.equal(
    view.events.filter((event) => event.type === 'show-modal' && event.node === 'wallet-ledger')
      .length,
    1,
  );
  loaded = true;
  pendingTimers.shift()();
  await settle();
  assert.equal(view.dialog.open, true);
  assert.equal(view.retry.hidden, true, 'late data is highlighted, not reported as unavailable');
  view.flushFrames();
  assert.equal(
    view.nodes.find((node) => node.classList.contains('max-tour-spotlight')).hidden,
    false,
  );
  await view.controller.pause();
});

test('archived v3: leaving the ledger closes its tour-opened dialog but preserves unrelated user dialogs', async () => {
  const index = indexOf('inventory-ledger', ARCHIVED_VERSION);
  const firstInventoryIndex = indexOf('inventory-assets', ARCHIVED_VERSION);
  let ledger;
  let userDialog;
  const view = archivedFixture({
    href: '/inventory?guideTour=1',
    states: {
      [ARCHIVED_VERSION]: {
        status: 'in_progress',
        step: index,
        completedTasks: ['visit_inventory'],
      },
    },
    setup(value) {
      userDialog = value.node('#user-owned-dialog', { tag: 'dialog' });
      ledger = value.node('#wallet-ledger', { tag: 'dialog' });
      const row = value.node(ARCHIVED_STEPS[index].target);
      ledger.append(row);
      value.selectors.set(ARCHIVED_STEPS[index].target, () => (ledger.open ? [row] : []));
      value.selectors.set('#wallet-ledger[open]', () => (ledger.open ? [ledger] : []));
      value.node('#wallet-ledger-open', { tag: 'button', click: () => ledger.showModal() });
      value.node(ARCHIVED_STEPS[firstInventoryIndex].target);
    },
  });
  await settle();
  assert.equal(ledger.open, true);
  userDialog.showModal();
  const stations = view.nodes.find((node) => node.classList.contains('max-tour-stations'));
  stations.value = String(firstInventoryIndex);
  stations.fire('change');
  await settle();
  assert.equal(view.controller.activeStep, firstInventoryIndex);
  assert.equal(
    ledger.open,
    false,
    'the next target and its preparations no longer need the ledger',
  );
  assert.equal(userDialog.open, true, 'only dialogs opened by this tour are owned by its cleanup');
  assert.equal(
    view.events.filter((event) => event.type === 'close-modal' && event.node === 'wallet-ledger')
      .length,
    1,
  );
  const settingsIndex = indexOf('settings-reading', ARCHIVED_VERSION);
  stations.value = String(settingsIndex);
  stations.fire('change');
  await settle();
  assert.equal(view.server.get(ARCHIVED_VERSION).step, settingsIndex);
  const navigation = view.events.find((event) => event.type === 'navigate');
  assert.equal(new URL(navigation.url, view.win.location.origin).pathname, '/settings');
  await view.controller.pause();
});

test('an unseen release invites an existing member once, then remains manually resumable after dismissal', async () => {
  const base = { status: 'in_progress', step: indexOf('course-relations'), seenAt: stamp };
  const previousRelease = { status: 'completed', step: 8, seenAt: stamp, completedAt: stamp };
  const first = fixture({
    states: {
      [VERSION]: base,
      'guide-depth-2026-09': previousRelease,
      [LATEST_RELEASE.id]: { seenAt: null },
    },
  });
  await settle();
  assert.equal(first.dialog.open, true);
  assert.equal(first.controller.snapshot().version, LATEST_RELEASE.id);
  assert.equal(first.doc.getElementById('max-tour-title').textContent, LATEST_RELEASE.title);
  assert.equal(first.server.get(LATEST_RELEASE.id).seenAt, stamp);
  assert.equal(first.server.get(VERSION).step, base.step);
  assert.equal(first.server.get('guide-depth-2026-09').status, 'completed');
  assert.equal(first.server.get('guide-depth-2026-09').step, previousRelease.step);
  await first.controller.pause();
  assert.equal(first.server.get(LATEST_RELEASE.id).status, 'skipped');
  const second = fixture({ states: Object.fromEntries(first.server) });
  await settle();
  assert.equal(second.dialog, undefined, 'seen updates must not auto-open on the next page');
  await second.controller.start(LATEST_RELEASE.id);
  assert.equal(second.dialog.open, true, 'the permanent entry can still replay the release');
  assert.equal(second.controller.snapshot().version, LATEST_RELEASE.id);
  await second.controller.pause();
  const completed = fixture({
    states: { [VERSION]: base, [LATEST_RELEASE.id]: { status: 'completed', completedAt: stamp } },
  });
  await settle();
  assert.equal(completed.dialog, undefined);
  assert.equal(
    completed.events.some((event) => event.type === 'request' && event.method === 'PATCH'),
    false,
  );
});

test('the community release crosses into activities and completes without changing prior receipts or signing up', async () => {
  const release = 'guide-community-2026-09';
  const previous = {
    [VERSION]: { status: 'completed', step: 42, completedAt: stamp },
    'guide-depth-2026-09': { status: 'completed', step: 8, completedAt: stamp },
    [release]: { status: 'in_progress', step: 1 },
  };
  const development = fixture({
    href: `/development?guideTour=1&guideVersion=${release}`,
    states: previous,
    setup(value) {
      value.node(stepsFor(release)[1].target);
    },
  });
  await settle();
  development.next.click();
  await settle();
  const navigation = development.events.find((event) => event.type === 'navigate');
  const destination = new URL(navigation.url, development.win.location.origin);
  assert.equal(destination.pathname, '/surveys');
  assert.equal(destination.searchParams.get('guideVersion'), release);
  assert.equal(destination.searchParams.has('id'), false);
  const activities = fixture({
    href: navigation.url,
    states: Object.fromEntries(development.server),
    setup(value) {
      stepsFor(release)
        .filter((step) => step.station === 'activities')
        .forEach((step) => value.node(step.target));
      value.node('#content form button', {
        tag: 'button',
        click: () => assert.fail('the guide must never submit an activity registration'),
      });
    },
  });
  await settle();
  for (let step = 2; step < stepsFor(release).length; step += 1) {
    assert.equal(activities.controller.activeStep, step);
    activities.next.click();
    await settle();
  }
  assert.equal(activities.server.get(release).status, 'completed');
  assert.equal(activities.server.get(VERSION).status, 'completed');
  assert.equal(activities.server.get(VERSION).step, 42);
  assert.equal(activities.server.get('guide-depth-2026-09').step, 8);
  assert.equal(activities.dialog.open, false);
  const writes = [...development.events, ...activities.events].filter(
    (event) => event.type === 'request' && event.method !== 'GET',
  );
  assert.ok(writes.length > 0);
  assert.ok(writes.every((event) => event.version === release));
});

test('a first full invitation explicitly requested by URL does not invite a second update after pausing', async () => {
  const first = fixture({
    href: '/world?guideTour=1',
    states: { [VERSION]: { seenAt: null }, [LATEST_RELEASE.id]: { seenAt: null } },
  });
  await settle();
  assert.equal(first.dialog.open, true);
  assert.equal(first.controller.snapshot().version, VERSION);
  assert.equal(first.server.get(VERSION).seenAt, stamp);
  assert.equal(first.server.get(LATEST_RELEASE.id).seenAt, stamp);
  assert.equal(first.server.get(LATEST_RELEASE.id).status, 'not_started');
  assert.equal(first.server.get(LATEST_RELEASE.id).completedAt, null);
  assert.equal(rewardWrites(first).length, 0);
  await first.controller.pause();
  const second = fixture({
    href: '/course?course=signals',
    states: Object.fromEntries(first.server),
  });
  await settle();
  assert.equal(
    second.dialog,
    undefined,
    'a learner who paused one invitation can browse the next page',
  );
  await second.controller.start();
  assert.equal(second.dialog.open, true, 'the complete guide remains explicitly replayable');
  await second.controller.pause();
});

test('replaying an already seen full guide does not suppress an unseen update for an existing member', async () => {
  const first = fixture({
    href: '/guide?guideTour=1',
    states: { [VERSION]: { seenAt: stamp }, [LATEST_RELEASE.id]: { seenAt: null } },
  });
  await settle();
  assert.equal(first.dialog.open, true);
  assert.equal(first.controller.snapshot().version, VERSION);
  assert.equal(first.server.get(LATEST_RELEASE.id).seenAt, null);
  await first.controller.pause();
  const second = fixture({
    href: '/course?course=signals',
    states: Object.fromEntries(first.server),
  });
  await settle();
  assert.equal(second.dialog.open, true);
  assert.equal(second.controller.snapshot().version, LATEST_RELEASE.id);
  assert.equal(second.doc.getElementById('max-tour-title').textContent, LATEST_RELEASE.title);
  assert.equal(rewardWrites(second).length, 0);
  await second.controller.pause();
});

test('a returning legacy member starts the rebuilt full guide without changing past rewards or receipts', async () => {
  const view = fixture({
    states: {
      [VERSION]: { seenAt: null },
      'max-v1': { status: 'completed', seenAt: stamp, completedAt: stamp },
      'max-v2': { status: 'in_progress', step: 23, seenAt: stamp },
      [LATEST_RELEASE.id]: { seenAt: null },
    },
  });
  await settle();
  assert.equal(view.dialog.open, true);
  assert.equal(view.controller.snapshot().version, VERSION);
  assert.equal(view.server.get(VERSION).step, 0);
  assert.equal(view.server.get(VERSION).seenAt, stamp);
  assert.equal(view.server.get('max-v1').status, 'completed');
  assert.equal(view.server.get('max-v2').step, 23);
  assert.equal(view.server.get('max-v2').status, 'in_progress');
  assert.equal(view.server.get(LATEST_RELEASE.id).seenAt, stamp);
  assert.equal(rewardWrites(view).length, 0);
  await view.controller.pause();
});

test('automatic loading waits for session readiness and cross-tab account changes discard pending replies', async () => {
  const ready = deferred();
  const read = deferred();
  const view = fixture({
    sessionReady: ready.promise,
    beforeRequest: ({ method, version }) =>
      method === 'GET' && version === VERSION ? read.promise : undefined,
    states: { [VERSION]: { seenAt: null } },
  });
  await settle();
  assert.equal(
    view.events.some((event) => event.type === 'request'),
    false,
  );
  ready.resolve();
  await settle();
  assert.equal(view.events.filter((event) => event.type === 'request').length, 1);
  view.listeners.get('storage')({ key: 'free_bbs_auth_token', newValue: 'another-account-token' });
  read.resolve();
  await settle();
  assert.equal(view.dialog, undefined);
  assert.equal(view.controller.snapshot().seenAt, null);
  assert.equal(
    view.events.some((event) => event.type === 'request' && event.method === 'PATCH'),
    false,
  );
  assert.equal(
    view.events.some((event) => event.type === 'navigate'),
    false,
  );
});

test('guests get no automatic invitation and manual exploration stays inside tab storage', async () => {
  const view = fixture({ member: false });
  await settle();
  assert.equal(view.dialog, undefined);
  assert.equal(
    view.events.some((event) => event.type === 'request'),
    false,
  );
  await view.controller.start(LATEST_RELEASE.id);
  assert.equal(view.dialog.open, true);
  assert.match(
    view.nodes.find((node) => node.classList.contains('max-tour-caption')).textContent,
    /游客体验.*当前标签页/,
  );
  view.next.click();
  await settle();
  assert.equal(
    view.events.some((event) => event.type === 'request'),
    false,
  );
  const saved = JSON.parse(view.memory.get(`freebbs_guide_guest_${LATEST_RELEASE.id}`));
  assert.equal(saved.version, LATEST_RELEASE.id);
  assert.equal(saved.status, 'in_progress');
  assert.equal(view.memory.has(`freebbs_guide_guest_${VERSION}`), false);
  assert.equal(view.events.filter((event) => event.type === 'navigate').length, 1);
});

test('archived v3: the rebuilt checkin chapter explains the entry to guests without opening login or signing in', async () => {
  const index = indexOf('shell-checkin', ARCHIVED_VERSION);
  const view = archivedFixture({
    member: false,
    href: '/?guideTour=1',
    setup(value) {
      value.memory.set(
        `freebbs_guide_guest_${ARCHIVED_VERSION}`,
        JSON.stringify({
          ...emptyProgress(ARCHIVED_VERSION),
          status: 'in_progress',
          step: index,
          seenAt: stamp,
        }),
      );
      value.node(ARCHIVED_STEPS[index].target, {
        tag: 'button',
        click: () => assert.fail('guest guide must not open login or checkin'),
      });
      value.node(ARCHIVED_STEPS[index + 1].target);
    },
  });
  await settle();
  assert.equal(view.controller.activeStep, index);
  assert.match(view.doc.getElementById('max-tour-body').textContent, /登录后/);
  assert.equal(view.next.textContent, '下一步 →');
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, index + 1);
  assert.equal(
    view.events.some((event) => event.type === 'request'),
    false,
  );
  await view.controller.pause();
});

test('archived v3: a confirmed empty activity list is immediately explained, while late real content can replace it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixed });
  const index = indexOf('activities-receipt', ARCHIVED_VERSION);
  const step = ARCHIVED_STEPS[index];
  let empty;
  const view = archivedFixture({
    href: '/surveys?guideTour=1',
    states: { [ARCHIVED_VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      empty = value.node(step.emptyReady);
    },
  });
  await settle();
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, step.emptyBody);
  assert.equal(view.next.disabled, false);
  assert.equal(view.doc.querySelector('.max-tour-status').textContent, '');
  assert.equal(view.retry.hidden, true);
  empty.hidden = true;
  view.node(step.target);
  view.observers
    .filter((observer) => observer.mutation && observer.active)
    .forEach((observer) => observer.callback([{ type: 'childList', target: view.doc.body }]));
  view.flushFrames();
  assert.equal(view.doc.getElementById('max-tour-body').textContent, step.body);
  await view.controller.pause();
});

test('archived course tour prepares the real overview drawer before highlighting knowledge relations', async () => {
  for (const version of [ARCHIVED_VERSION]) {
    const index = indexOf('course-relations', version);
    const step = stepsFor(version)[index];
    const next = stepsFor(version)[index + 1];
    let overview;
    const clicks = [];
    const view = fixture({
      href: `/course?course=math&guideTour=1&guideVersion=${version}`,
      states: { [version]: { status: 'in_progress', step: index } },
      setup(value) {
        const focused = value.node(step.target);
        focused.hidden = true;
        const study = value.node(next.target, { tag: 'a' });
        study.setAttribute('href', '/knowledge?course=math&point=MA-01-01');
        overview = value.node('#course-knowledge-overview', { tag: 'dialog' });
        value.selectors.set(step.prepare[0].whenMissing, () =>
          overview.open ? [overview] : focused.hidden ? [] : [focused],
        );
        value.selectors.set(step.prepare[1].whenMissing, () =>
          !overview.open && !focused.hidden ? [focused] : [],
        );
        value.node(step.prepare[0].selector, {
          tag: 'button',
          click: () => {
            clicks.push('open-overview');
            overview.showModal();
          },
        });
        const relations = value.node(step.prepare[1].selector, {
          tag: 'button',
          click: () => {
            clicks.push('show-relations');
            overview.close();
            focused.hidden = false;
          },
        });
        overview.append(relations);
        value.selectors.set(step.prepare[1].selector, () => (overview.open ? [relations] : []));
        value.selectors.set(next.target, () => (overview.open ? [study] : []));
        value.node(next.prepare[2].selector, {
          tag: 'button',
          click: () => {
            clicks.push('open-focused-overview');
            overview.showModal();
          },
        });
        value.node(step.action.selector, { tag: 'button' });
      },
    });
    await settle();
    assert.deepEqual(clicks, ['open-overview', 'show-relations']);
    assert.equal(overview.open, false);
    assert.equal(view.retry.hidden, true);
    assert.equal(view.doc.getElementById('max-tour-body').textContent, step.body);
    view.next.click();
    await settle();
    assert.equal(view.controller.activeStep, index + 1);
    assert.equal(view.next.textContent, '进入知识点');
    assert.equal(view.retry.hidden, true);
    assert.deepEqual(clicks, ['open-overview', 'show-relations', 'open-focused-overview']);
    assert.equal(overview.open, true, 'the study link belongs to the selected node overview');
    assert.equal(rewardWrites(view).length, 0);
    await view.controller.pause();
  }
});

test('current course tour introduces route and direct find before preparing only the knowledge overview', async () => {
  const index = indexOf('course-directory');
  const directory = stepsFor(VERSION)[index];
  const find = stepsFor(VERSION)[index + 1];
  const enter = stepsFor(VERSION)[index + 2];
  let overview;
  const clicks = [];
  const view = fixture({
    href: '/course?course=math&guideTour=1',
    states: { [VERSION]: { status: 'in_progress', step: index } },
    setup(value) {
      const route = value.node(directory.target);
      const direct = value.node(find.target);
      overview = value.node('#course-knowledge-overview', { tag: 'dialog' });
      value.selectors.set(directory.prepare[0].whenMissing, () => (overview.open ? [] : [route]));
      value.selectors.set(find.prepare[0].whenMissing, () => (overview.open ? [] : [direct]));
      const close = value.node(directory.prepare[0].selector, {
        tag: 'button',
        click: () => {
          clicks.push('close-overview');
          overview.close();
        },
      });
      overview.append(close);
      value.selectors.set(directory.prepare[0].selector, () => (overview.open ? [close] : []));
      const study = value.node(enter.target, { tag: 'a' });
      study.setAttribute('href', '/knowledge?course=math&point=MA-01-01');
      value.selectors.set(enter.target, () => (overview.open ? [study] : []));
      value.node(enter.prepare[0].selector, {
        tag: 'button',
        click: () => {
          clicks.push('open-overview');
          overview.showModal();
        },
      });
    },
  });
  await settle();
  assert.equal(view.controller.activeStep, index);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, directory.body);
  assert.deepEqual(clicks, []);
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, index + 1);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, find.body);
  assert.deepEqual(clicks, [], 'No point or search is activated to introduce either path');
  view.next.click();
  await settle();
  assert.equal(view.controller.activeStep, index + 2);
  assert.equal(view.next.textContent, '进入知识点');
  assert.deepEqual(clicks, ['open-overview']);
  assert.equal(overview.open, true);
  assert.equal(view.retry.hidden, true);
  assert.equal(rewardWrites(view).length, 0);
  await view.controller.pause();
});

test('archived v4: detail-to-composer closes the post reader without opening an editor or publishing', async () => {
  const version = 'max-v4';
  const previous = stepsFor(version);
  const index = indexOf('discussion-detail', version);
  const next = previous[index + 1];
  assert.equal(next.id, 'discussion-composer');
  let closes = 0;
  const view = fixture({
    href: '/discussion?guideTour=1&guideVersion=max-v4',
    states: { [version]: { status: 'in_progress', step: index } },
    setup(value) {
      value.doc.body.classList.add('post-reading');
      const title = value.node(previous[index].target);
      const entry = value.node(next.target, {
        tag: 'button',
        click: () => assert.fail('the tour must not open or publish a draft'),
      });
      entry.hidden = true;
      value.selectors.set(next.prepare[0].whenMissing, () =>
        value.doc.body.classList.contains('post-reading') ? [] : [value.doc.body],
      );
      value.node(next.prepare[0].selector, {
        tag: 'button',
        click: () => {
          closes += 1;
          value.doc.body.classList.remove('post-reading');
          title.hidden = true;
          entry.hidden = false;
        },
      });
    },
  });
  await settle();
  view.next.click();
  await settle();
  view.flushFrames();
  assert.equal(view.controller.activeStep, index + 1);
  assert.equal(closes, 1);
  assert.equal(view.doc.body.classList.contains('post-reading'), false);
  assert.equal(view.doc.getElementById('max-tour-body').textContent, next.body);
  assert.equal(view.retry.hidden, true);
  assert.equal(rewardWrites(view).length, 0);
  await view.controller.pause();
});
