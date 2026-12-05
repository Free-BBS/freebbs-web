const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const nodePath = require('node:path');
const vm = require('./helpers/frontend-vm');
const {
  VERSION,
  FLOATING_PATHS,
  hasBlockingModal,
  initialGuideDecision,
  TASKS,
  STEPS,
  emptyProgress,
  normalizeProgress,
  mergeGuest,
  taskForPath,
  tourUrl,
  safeGuideHref,
  tourGeometry,
  stepsFor,
  createProgressClient,
  createRewardClient,
  createController,
} = require('../public/features/max/max-guide');
const { GUIDE_VERSION, TASK_IDS, mergeProgress } = require('../backend/onboarding');
const { RELEASES, LATEST_RELEASE, LEGACY_GUIDE_VERSIONS } = require('../public/features/max/max-guide-releases');
const {
  STATIONS,
  ARCHIVED_STEPS,
  ARCHIVED_STATIONS,
  LEGACY_V4_STEPS,
  RELEASE_STEP_IDS,
} = require('../public/features/max/max-guide-stations');

const fixed = Date.parse('2026-09-20T10:00:00Z');
const serverReply = (patch = {}) => ({ ...emptyProgress(), ...patch });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('reward requests coalesce duplicate claims and reject stale responses after token changes', async () => {
  let owner = { key: 'member', token: 'first-token' };
  const pending = deferred();
  const calls = [];
  const reward = createRewardClient({
    identity: () => owner,
    request(method, account) {
      calls.push({ method, account });
      return pending.promise;
    },
  });
  const first = reward.claim();
  const same = reward.claim();
  assert.equal(first, same);
  const rejected = assert.rejects(first, { name: 'AbortError' });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, 1);
  owner = { key: 'member', token: 'second-token' };
  pending.resolve({ eligible: true, claimed: true, awarded: true });
  await rejected;
  assert.equal(reward.snapshot(), null);
  assert.equal(calls[0].account.token, 'first-token');
});

test('reward clients keep GET read-only, reject incomplete grant confirmations and never call as guests', async () => {
  let owner = { key: 'member', token: 'token' };
  let response = { eligible: true, claimed: false, claimedAt: null };
  const calls = [];
  const reward = createRewardClient({
    identity: () => owner,
    async request(method) {
      calls.push(method);
      return response;
    },
  });
  await reward.load();
  assert.deepEqual(calls, ['GET']);
  await assert.rejects(reward.claim(), /奖励状态暂未确认/);
  assert.equal(reward.snapshot().claimed, false);
  response = { eligible: true, claimed: true, awarded: false };
  await reward.claim();
  assert.equal(reward.snapshot().claimed, true);
  owner = { key: 'guest', token: '' };
  assert.equal(reward.snapshot(), null);
  await assert.rejects(reward.claim(), { name: 'AbortError' });
  assert.deepEqual(calls, ['GET', 'POST', 'POST']);
});

test('guide paths are fixed same-origin routes and exploration tasks match the account API', () => {
  assert.equal(VERSION, GUIDE_VERSION);
  assert.deepEqual(
    TASKS.map((task) => task.id),
    [...TASK_IDS],
  );
  for (const task of TASKS) assert.equal(taskForPath(task.route), task.id);
  for (const path of [
    '/login',
    '/api/checkin',
    'https://evil.test/world',
    '//evil.test',
    '/world/../admin',
  ])
    assert.equal(taskForPath(path), null);
  for (let index = 0; index < STEPS.length; index += 1) {
    const url = new URL(tourUrl(index), 'https://www.free-bbs.cn');
    assert.equal(url.origin, 'https://www.free-bbs.cn');
    assert.equal(url.pathname, STEPS[index].route);
    assert.equal(url.search, '?guideTour=1');
  }
  for (const index of [-1, STEPS.length, '1', NaN, 2.5, '//evil.test'])
    assert.throws(() => tourUrl(index));
});

test('archived v3 wool step follows the standalone ranch without losing identity or saved progress', () => {
  const index = ARCHIVED_STEPS.findIndex((step) => step.id === 'profile-wool');
  assert.equal(ARCHIVED_STEPS[index - 1].id, 'profile-ranch');
  assert.equal(ARCHIVED_STEPS[index].station, 'profile');
  assert.equal(ARCHIVED_STEPS[index].route, '/ranch');
  assert.deepEqual(ARCHIVED_STEPS[index].prepare, [
    {
      selector: '[data-ranch-open="ranch-wool-dialog"]',
      whenMissing: '#ranch-wool-dialog[open]',
    },
  ]);
  const url = new URL(
    tourUrl(index, 'max-v3', {
      uid: 'current-member',
      '/ranch': '/ranch?uid=previous-member',
    }),
    'https://www.free-bbs.cn',
  );
  assert.equal(url.pathname, '/ranch');
  assert.equal(url.searchParams.get('uid'), 'current-member');
  assert.equal(url.searchParams.get('guideTour'), '1');
  assert.doesNotMatch(
    JSON.stringify(ARCHIVED_STEPS[index].prepare),
    /feed|shear|rub_wool|purchase/,
  );
});

test('a rebuilt prepared dialog transfers ownership without covering guide controls or adopting unrelated UI', () => {
  const source = fs.readFileSync(nodePath.join(__dirname, '../public/features/max/max-guide.js'), 'utf8');
  const start = source.indexOf('function adoptReplacedTargetDialog(');
  const end = source.indexOf('function refreshStepTarget(', start);
  const previous = { id: 'ranch-wool-dialog', isConnected: false };
  const openedDialogs = new Set([previous]);
  const dialog = {
    open: true,
    close() {
      this.open = false;
    },
  };
  let promotions = 0;
  const context = {
    openedDialogs,
    dialog,
    showDialog() {
      promotions += 1;
      dialog.open = true;
    },
  };
  vm.runInNewContext(source.slice(start, end), context);
  const replacement = { id: previous.id, isConnected: true };
  const target = { closest: () => replacement };
  context.adoptReplacedTargetDialog(target);
  assert.deepEqual([...openedDialogs], [replacement]);
  assert.equal(promotions, 1);
  context.adoptReplacedTargetDialog(target);
  context.adoptReplacedTargetDialog({ closest: () => ({ id: 'unrelated', isConnected: true }) });
  assert.equal(promotions, 1, 'do not loop or steal focus from unrelated dialogs');
  dialog.open = false;
  replacement.isConnected = false;
  const afterPause = { id: previous.id, isConnected: true };
  context.adoptReplacedTargetDialog({ closest: () => afterPause });
  assert.equal(promotions, 1, 'do not resume a paused guide');
});

test('unknown versions and statuses fail closed; task IDs are a strict array whitelist', () => {
  assert.throws(() => normalizeProgress({ ...emptyProgress(), version: 'v2' }));
  assert.throws(() => normalizeProgress({ ...emptyProgress(), status: '__proto__' }));
  assert.deepEqual(
    normalizeProgress(serverReply({ completedTasks: 'explore_world' })).completedTasks,
    [],
  );
  assert.deepEqual(
    normalizeProgress(serverReply({ completedTasks: ['meet_max', 'claim_reward', 'meet_max'] }))
      .completedTasks,
    ['meet_max'],
  );
  assert.equal(normalizeProgress(serverReply({ step: 10000 })).step, STEPS.length - 1);
  assert.equal(normalizeProgress(serverReply({ step: '3' })).step, 0);
  assert.equal(normalizeProgress(serverReply({ seenAt: {} })).seenAt, null);
});

test('guest progression follows the server rules without claiming rewards or learning completion', () => {
  let guest = emptyProgress();
  let server = emptyProgress();
  for (const patch of [
    {},
    { status: 'in_progress', step: 2 },
    { completedTasks: ['explore_world'] },
    { status: 'skipped' },
    { status: 'in_progress' },
    { status: 'completed', step: 9 },
    { status: 'in_progress', step: 0 },
    { completedTasks: ['meet_max'] },
    { restart: true, status: 'in_progress', step: 0 },
  ]) {
    guest = mergeGuest(guest, patch, fixed);
    server = mergeProgress(server, patch, fixed);
    assert.deepEqual(guest, server);
  }
  assert.equal(guest.status, 'in_progress');
  assert.equal(guest.completedTasks.length, 2);
  assert.equal(guest.reward, undefined);
  assert.equal(guest.seenAt, new Date(fixed).toISOString());
  assert.equal(guest.completedAt, new Date(fixed).toISOString());
});

function assertGeometry(geometry, viewport) {
  const { card, hole, curtains } = geometry;
  for (const box of [card, hole, ...curtains].filter(Boolean)) {
    assert.ok(box.x >= 0 && box.y >= 0, JSON.stringify(box));
    assert.ok(box.width >= 0 && box.height >= 0, JSON.stringify(box));
    assert.ok(box.x + box.width <= viewport.width + 0.001, JSON.stringify(box));
    assert.ok(box.y + box.height <= viewport.height + 0.001, JSON.stringify(box));
  }
  const covered =
    curtains.reduce((sum, box) => sum + box.width * box.height, 0) +
    (hole ? hole.width * hole.height : 0);
  assert.ok(Math.abs(covered - viewport.width * viewport.height) < 0.1);
  if (hole) {
    const overlapWidth = Math.max(
      0,
      Math.min(card.x + card.width, hole.x + hole.width) - Math.max(card.x, hole.x),
    );
    const overlapHeight = Math.max(
      0,
      Math.min(card.y + card.height, hole.y + hole.height) - Math.max(card.y, hole.y),
    );
    const overlaps = overlapWidth * overlapHeight > 0;
    assert.equal(geometry.overlap, overlaps, 'the geometry must report any occlusion honestly');
    if (geometry.layout !== 'overview')
      assert.equal(overlaps, false, 'side and compact docking cannot cover the feature');
    if (overlaps) assert.equal(geometry.layout, 'overview');
  }
}

test('spotlight curtains cover everything except the target while the card remains on screen', () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 480 },
    { width: 812, height: 375 },
  ]) {
    for (const rect of [
      null,
      { left: 20, right: 300, top: 80, bottom: 300, width: 280, height: 220 },
      { left: -30, right: 1600, top: 70, bottom: 1100, width: 1630, height: 1030 },
      { left: 250, right: 600, top: 450, bottom: 800, width: 350, height: 350 },
      { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      { left: 30, right: 100, top: -300, bottom: -200, width: 70, height: 100 },
    ]) {
      assertGeometry(tourGeometry(rect, viewport, { width: 470, height: 430 }), viewport);
    }
  }
});

test('narrow Max composer stays illuminated with the explanation placed above it', () => {
  const rect = {
    left: 14.666,
    top: 459.667,
    right: 800.667,
    bottom: 634.04,
    width: 786,
    height: 174,
  };
  for (const width of [800, 815]) {
    const viewport = { width, height: 736 };
    const geometry = tourGeometry(rect, viewport, { width: 470, height: 399.34375 });
    assertGeometry(geometry, viewport);
    assert.ok(
      geometry.hole,
      'space above the composer must not fall back to a fully dark viewport',
    );
    assert.ok(geometry.card.x >= 16 && geometry.card.x + geometry.card.width <= width - 16);
    assert.equal(geometry.placement, 'top');
    assert.equal(geometry.layout, 'side');
    assert.ok(Math.abs(geometry.card.y - 34.32325) < 0.001);
    assert.ok(geometry.card.y + geometry.card.height <= geometry.hole.y - 18 + 0.001);
    assert.equal(geometry.hole.y + geometry.hole.height, rect.bottom + 8);
  }
});

test('edge placements stay on screen without moving into or cropping the target', () => {
  const viewport = { width: 1440, height: 900 };
  for (const rect of [
    { left: 40, right: 240, top: 8, bottom: 890, width: 200, height: 882 },
    { left: 40, right: 240, top: 840, bottom: 890, width: 200, height: 50 },
    { left: 1260, right: 1430, top: 8, bottom: 890, width: 170, height: 882 },
  ]) {
    const geometry = tourGeometry(rect, viewport, { width: 470, height: 430 });
    assertGeometry(geometry, viewport);
    assert.ok(geometry.hole);
    assert.equal(geometry.hole.y, Math.max(0, rect.top - 8));
    assert.equal(
      geometry.hole.y + geometry.hole.height,
      Math.min(viewport.height, rect.bottom + 8),
    );
    assert.ok(
      geometry.card.x >= geometry.hole.x + geometry.hole.width + 18 ||
        geometry.card.x + geometry.card.width <= geometry.hole.x - 18 ||
        geometry.card.y >= geometry.hole.y + geometry.hole.height + 18 ||
        geometry.card.y + geometry.card.height <= geometry.hole.y - 18,
    );
  }
});

test('oversized targets retain their entire visible hole and explicitly request compact remeasurement', () => {
  const viewport = { width: 390, height: 844 };
  const rect = { left: 10, right: 380, top: 80, bottom: 420, width: 370, height: 340 };
  const full = tourGeometry(rect, viewport, { width: 358, height: 430 });
  assertGeometry(full, viewport);
  assert.equal(full.layout, 'overview');
  assert.equal(full.needsCompact, true);
  assert.deepEqual(full.hole, { x: 2, y: 72, width: 386, height: 356, radius: 16 });
  const compact = tourGeometry(rect, viewport, { width: 358, height: 120 }, { compact: true });
  assertGeometry(compact, viewport);
  assert.deepEqual(compact.hole, full.hole, 'shrinking the card must never shrink the target');
  assert.equal(compact.layout, 'dock');
  assert.equal(compact.needsCompact, false);
  assert.equal(compact.overlap, false);
  const all = tourGeometry(
    { left: -100, top: -100, right: 490, bottom: 944 },
    viewport,
    { width: 358, height: 120 },
    { compact: true },
  );
  assertGeometry(all, viewport);
  assert.equal(all.layout, 'overview');
  assert.equal(all.overlap, true);
  assert.equal(all.needsCompact, false);
  assert.deepEqual(all.hole, { x: 0, y: 0, width: 390, height: 844, radius: 16 });
});

test('guide versions resolve current, archived v3 and immutable release catalogues', () => {
  assert.equal(stepsFor(), STEPS);
  assert.equal(stepsFor(VERSION), STEPS);
  assert.equal(STEPS.length, 17);
  assert.equal(new Set(STEPS.map((step) => step.id)).size, STEPS.length);
  assert.equal(stepsFor('max-v3'), ARCHIVED_STEPS);
  assert.equal(ARCHIVED_STEPS.length, 58);
  for (const release of RELEASES) {
    const ids = release.stepIds || RELEASE_STEP_IDS;
    assert.ok(ids.length > 0 && ids.length < ARCHIVED_STEPS.length);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids)
      assert.ok(
        [...STEPS, ...ARCHIVED_STEPS].some((step) => step.id === id),
        `missing release step: ${id}`,
      );
    assert.deepEqual(
      stepsFor(release.id).map((step) => step.id),
      ids,
    );
    assert.equal(
      normalizeProgress({ ...emptyProgress(release.id), step: 999 }, release.id).step,
      ids.length - 1,
    );
  }
  for (const version of [
    'unknown',
    '__proto__',
    '',
    null,
    ...LEGACY_GUIDE_VERSIONS.filter((id) => !['max-v3', 'max-v4'].includes(id)),
  ]) {
    assert.throws(() => stepsFor(version), `unknown client catalogue: ${version}`);
    assert.throws(() => tourUrl(0, version));
    assert.throws(() =>
      createProgressClient({ version, identity: () => ({ key: 'guest', token: '' }) }),
    );
  }
});

test('v5 has one frame per other page and preserves every published v3 and v4 numeric position', () => {
  assert.equal(VERSION, 'max-v5');
  assert.deepEqual(
    STATIONS.map((station) => station.id),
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
  assert.equal(STEPS.length, 17);
  assert.equal(stepsFor('max-v4'), LEGACY_V4_STEPS);
  assert.equal(LEGACY_V4_STEPS.length, 16);
  assert.deepEqual(
    STEPS.filter((step, index) => index === 0 || step.station !== STEPS[index - 1].station).map(
      (step) => step.station,
    ),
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
  assert.equal(ARCHIVED_STEPS.length, 58);
  const expected = [
    'shell',
    'home',
    'world',
    'course',
    'knowledge',
    'discussion',
    'workbench',
    'laboratory',
    'creative',
    'pbl',
    'max',
    'activities',
    'development',
    'assets',
    'shop',
    'inventory',
    'settings',
    'profile',
    'handbook',
  ];
  assert.deepEqual(
    ARCHIVED_STATIONS.map((station) => station.id),
    expected,
  );
  assert.deepEqual(
    ARCHIVED_STEPS.filter(
      (step, i) => i === 0 || step.station !== ARCHIVED_STEPS[i - 1].station,
    ).map((step) => step.station),
    expected,
  );
  assert.equal(ARCHIVED_STEPS[0].id, 'shell-search');
  assert.equal(STEPS[0].id, 'home-launchpad');
  assert.throws(() => tourUrl(23, 'max-v2'));
  const oldLink = new URL(
    tourUrl(0, VERSION, { '/': '/?guideVersion=max-v2&guideTour=1' }),
    'https://www.free-bbs.cn',
  );
  assert.equal(oldLink.searchParams.has('guideVersion'), false);
  assert.equal(emptyProgress().step, 0);
  const original = RELEASES.find((release) => release.id === 'guide-depth-2026-09');
  assert.deepEqual(original.stepIds, [
    'world-atlas',
    'world-mathematics',
    'world-island-overview',
    'workbench-ai-plan',
    'inventory-recycling',
    'inventory-ledger-entry',
    'inventory-ledger',
    'profile-ranch',
    'profile-wool',
  ]);
  assert.notEqual(LATEST_RELEASE.id, original.id);
  const completed = normalizeProgress(
    { ...emptyProgress('max-v3'), status: 'completed', step: 42 },
    'max-v3',
  );
  assert.equal(completed.status, 'completed');
  assert.equal(completed.step, 42);
  assert.equal(stepsFor('max-v3')[completed.step].id, ARCHIVED_STEPS[42].id);
  assert.equal(
    new URL(tourUrl(42, 'max-v3'), 'https://www.free-bbs.cn').searchParams.get('guideVersion'),
    'max-v3',
  );
  const originalProgress = normalizeProgress(
    { ...emptyProgress(original.id), status: 'in_progress', step: 6 },
    original.id,
  );
  assert.equal(stepsFor(original.id)[originalProgress.step].id, 'inventory-ledger');
});

test('development and activity steps use compact public targets and never act on signup forms', () => {
  const additions = stepsFor('guide-community-2026-09');
  assert.deepEqual(
    additions.map((step) => step.station),
    ['development', 'development', 'activities', 'activities', 'activities'],
  );
  for (const step of additions) {
    assert.equal(step.action, undefined);
    assert.equal(step.prepare, undefined);
    assert.equal(step.target.includes('form'), false);
    assert.equal(['.main-content', '#content', '.development-hero'].includes(step.target), false);
  }
  assert.match(additions[1].body, /独立入口.*发展端上线后.*整合进入发展端.*尚未完成整合/);
  assert.match(additions[2].body, /独立.*发展端上线后.*整合进入发展端/);
  assert.match(additions.at(-1).body, /下载.*回执.*查询结果/);
  assert.equal(additions.at(-1).emptyTarget, '.activity-hero-links');
});

test('safe guide links reject off-origin and wrong-route destinations without losing course deep links', () => {
  const origin = 'https://www.free-bbs.cn';
  for (const href of [
    'https://evil.test/course?course=math',
    '//evil.test/course',
    'javascript:alert(1)', // eslint-disable-line no-script-url -- Explicitly reject script destinations.
    'data:text/html,test',
    '/api/users',
    '/course/../admin',
    '/knowledge?course=math',
    '/course/extra',
    'https://www.free-bbs.cn:444/course',
  ])
    assert.throws(() => safeGuideHref(href, origin, '/course'), href);
  const course =
    '/course?course=math&point=MA-01-1&query=a%2Bb&guideTour=0&guideVersion=unknown#chapter';
  const safe = safeGuideHref(course, origin, '/course');
  const clean = new URL(safe, origin);
  assert.equal(clean.searchParams.get('guideTour'), null);
  assert.equal(clean.searchParams.get('guideVersion'), null);
  assert.equal(clean.searchParams.get('course'), 'math');
  assert.equal(clean.searchParams.get('point'), 'MA-01-1');
  assert.equal(clean.searchParams.get('query'), 'a+b');
  assert.equal(clean.hash, '#chapter');
  const index = STEPS.findIndex((step) => step.route === '/course');
  const continuation = new URL(tourUrl(index, VERSION, { '/course': course }), origin);
  assert.equal(continuation.searchParams.get('guideTour'), '1');
  assert.equal(continuation.searchParams.get('guideVersion'), null);
  for (const key of ['course', 'point', 'query'])
    assert.equal(continuation.searchParams.get(key), clean.searchParams.get(key));
  assert.equal(continuation.hash, '#chapter');
  for (const remembered of ['https://evil.test/course?course=math', '/inventory?course=math']) {
    const fallback = new URL(tourUrl(index, VERSION, { '/course': remembered }), origin);
    assert.equal(fallback.origin, origin);
    assert.equal(fallback.pathname, '/course');
    assert.equal(fallback.searchParams.has('course'), false);
  }
  const knowledgeIndex = STEPS.findIndex((step) => step.route === '/knowledge');
  const knowledge = new URL(
    tourUrl(knowledgeIndex, VERSION, {
      '/knowledge': '/knowledge?course=math&point=MA-01-1&query=limits#section-2',
    }),
    origin,
  );
  assert.equal(knowledge.searchParams.get('point'), 'MA-01-1');
  assert.equal(knowledge.searchParams.get('course'), 'math');
  assert.equal(knowledge.hash, '#section-2');
  const releaseVersion = 'guide-depth-2026-09';
  const releaseSteps = stepsFor(releaseVersion);
  const releaseIndex = releaseSteps.findIndex((step) => step.route === '/world');
  const release = new URL(
    tourUrl(releaseIndex, releaseVersion, {
      '/world': '/world?view=orbit&guideTour=0&guideVersion=unknown',
    }),
    origin,
  );
  assert.equal(release.searchParams.get('guideVersion'), releaseVersion);
  assert.equal(release.searchParams.get('guideTour'), '1');
  assert.equal(release.searchParams.get('view'), 'orbit');
  const profile = new URL(
    tourUrl(
      ARCHIVED_STEPS.findIndex((step) => step.route === '/profile'),
      'max-v3',
      {
        uid: 'my-user',
        '/profile': '/profile?uid=someone-else',
      },
    ),
    origin,
  );
  assert.equal(profile.searchParams.get('uid'), 'my-user');
});

test('archived v3: world overview stations reset concealed planets and never reuse a different island modal', () => {
  const math = '.island-orbit-item[data-world-id="mathematics"]';
  const physics = '.island-orbit-item[data-world-id="physics"]';
  const visiblePlanets = `#world-orbit:has(${math}:not([aria-hidden="true"])):has(${physics}:not([aria-hidden="true"]))`;
  for (const id of ['world-coming-islands', 'world-mathematics', 'world-island-overview']) {
    const step = ARCHIVED_STEPS.find((entry) => entry.id === id);
    for (const initial of [
      { stage: true, modal: false, hidden: true, world: 'signals' },
      { stage: false, modal: true, hidden: true, world: 'signals' },
      { stage: false, modal: true, hidden: false, world: 'mathematics' },
    ]) {
      const state = { ...initial };
      const visible = (selector) => {
        if (selector === 'body:not(:has(#world-modal[open]))') return !state.modal;
        if (selector === '#world-explorer:not([hidden])' || selector === '#world-orbit')
          return !state.stage;
        if (selector === visiblePlanets) return !state.stage && !state.hidden;
        if (selector === '#island-course-back') return state.stage;
        if (
          selector === '#world-modal[open] [data-close-modal]' ||
          selector === '#world-modal[open]'
        )
          return state.modal;
        if (selector === math) return !state.stage && !state.hidden;
        return false;
      };
      const actions = [];
      for (const action of step.prepare) {
        if (visible(action.whenMissing)) continue;
        assert.ok(visible(action.selector), `${id}: missing ${action.selector}`);
        actions.push(action.selector);
        if (action.selector === '#world-modal[open] [data-close-modal]') state.modal = false;
        else if (action.selector === '#island-course-back') state.stage = false;
        else if (action.selector === '#world-orbit') {
          assert.equal(action.key, 'Home');
          state.hidden = false;
        } else if (action.selector === math)
          Object.assign(state, { modal: true, world: 'mathematics' });
        assert.ok(visible(action.whenMissing));
      }
      assert.equal(state.stage, false);
      assert.equal(state.hidden, false);
      assert.equal(state.modal, id === 'world-island-overview');
      if (state.modal) assert.equal(state.world, 'mathematics');
      assert.equal(actions.includes('#world-orbit'), initial.hidden);
    }
  }
});

test('workbench guidance follows the visible week or mobile list without changing the chosen view', () => {
  const step = LEGACY_V4_STEPS.find((entry) => entry.id === 'workbench-week');
  assert.equal(step.target, '#workbench-week-grid, #workbench-schedule-list');
  assert.match(step.body, /手机默认显示列表.*七天视图/);
  assert.equal(step.action, undefined);
  assert.ok(!step.prepare.some((action) => action.selector === '#workbench-view-toggle'));
  const mobile = fs.readFileSync(nodePath.join(__dirname, '../public/features/profile/mobile-personal.js'), 'utf8');
  const workbench = fs.readFileSync(nodePath.join(__dirname, '../public/features/workbench/workbench.js'), 'utf8');
  assert.match(mobile, /media\.matches[\s\S]*workbench-view-toggle[\s\S]*toggle\.click\(\)/);
  assert.match(workbench, /state\.listView \? '七天视图' : '列表视图'/);
});

test('resumed mathematics course step returns from another island instead of accepting its course stage', () => {
  const step = STEPS.find((entry) => entry.id === 'world-course-orbit');
  const mathOrbit = '#island-course-orbit[data-world-id="mathematics"]';
  const mathPlanet = '.island-orbit-item[data-world-id="mathematics"]';
  for (const initial of [
    { stage: true, world: 'circuits', modal: false },
    { stage: true, world: 'circuits', modal: false, hidden: true },
    { stage: true, world: 'mathematics', modal: false },
    { stage: false, world: 'signals', modal: true },
  ]) {
    const state = { ...initial };
    const clicked = [];
    const visible = (selector) =>
      selector.split(',').some((part) => {
        switch (part.trim()) {
          case '#world-explorer:not([hidden])':
          case '#world-orbit':
            return !state.stage;
          case 'body:not(:has(#world-modal[open]))':
            return !state.modal;
          case '#world-modal:not([open])':
            return false; // Closed native dialogs never have a visible box.
          case '#world-modal[open]':
          case '#world-modal[open] [data-close-modal]':
          case '#world-enter-island':
            return state.modal;
          case '#island-course-back':
          case '#island-course-stage:not([hidden])':
          case '#island-course-orbit':
            return state.stage;
          case mathOrbit:
            return state.stage && state.world === 'mathematics';
          case mathPlanet:
          case `${mathPlanet}:not([aria-hidden="true"])`:
            return !state.stage && !state.hidden;
          default:
            return false;
        }
      });
    for (const action of step.prepare) {
      if (visible(action.whenMissing)) continue;
      assert.ok(visible(action.selector), `missing view control: ${action.selector}`);
      clicked.push(action.selector);
      if (action.selector === '#island-course-back') state.stage = false;
      else if (action.selector === '#world-orbit') {
        assert.equal(action.key, 'Home');
        state.hidden = false;
      } else if (action.selector === '#world-modal[open] [data-close-modal]') state.modal = false;
      else if (action.selector === mathPlanet)
        Object.assign(state, { world: 'mathematics', modal: true });
      else if (action.selector === '#world-enter-island')
        Object.assign(state, { stage: true, modal: false });
      assert.ok(
        visible(action.whenMissing),
        'each preparation must finish its own view transition',
      );
    }
    assert.equal(state.world, 'mathematics');
    assert.equal(state.stage, true);
    assert.equal(step.target, mathOrbit);
    assert.ok(visible(step.target));
    if (initial.stage && initial.world === 'mathematics') assert.deepEqual(clicked, []);
    else assert.ok(clicked.includes(mathPlanet));
    if (initial.stage && initial.world !== 'mathematics')
      assert.equal(clicked[0], '#island-course-back');
    if (initial.hidden) assert.ok(clicked.includes('#world-orbit'));
    else assert.ok(!clicked.includes('#world-orbit'), 'visible math should not rotate needlessly');
  }
});

test('archived v3: comment guidance highlights the shared entry instead of a desktop-only inline editor', () => {
  const step = ARCHIVED_STEPS.find((entry) => entry.id === 'discussion-reply-max');
  const style = fs.readFileSync(nodePath.join(__dirname, '../public/features/discussion/post-reader.css'), 'utf8');
  const reader = fs.readFileSync(nodePath.join(__dirname, '../public/features/discussion/post-reader.js'), 'utf8');
  assert.match(style, /\.discussion-comments > #discussion-comment-form\s*\{\s*display: none;/);
  assert.match(reader, /write\.className = 'post-write-comment'/);
  assert.equal(step.target, '.post-write-comment');
  assert.match(step.body, /从「写评论…」进入编辑器/);
  assert.ok(step.prepare.every((action) => action.selector !== step.target));
  assert.equal(step.action.selector, '[data-action="close-detail"]');
});

test('publishing guidance includes the mobile create menu without navigating or auto-opening it', () => {
  const step = LEGACY_V4_STEPS.find((entry) => entry.id === 'discussion-composer');
  assert.equal(step.target, '#discussion-create-toggle, .mobile-publish');
  assert.match(step.body, /手机上先点底部「＋」，再选「发帖」/);
  assert.equal(step.action, undefined);
  assert.deepEqual(step.prepare, [
    {
      selector: '#discussion-detail [data-action="close-detail"]',
      whenMissing: 'body:not(.post-reading)',
    },
  ]);
});

test('course guide preparation cannot navigate away while the real map API is pending', async () => {
  const html = fs.readFileSync(nodePath.join(__dirname, '../public/pages/course.html'), 'utf8');
  const source = fs.readFileSync(nodePath.join(__dirname, '../public/features/course/course-map.js'), 'utf8');
  const location = new URL('https://www.free-bbs.cn/course?course=math&guideTour=1');
  const pendingMap = deferred();
  const requests = [];
  const controls = new Map();
  // Model native defaults from the actual HTML, not an already-hydrated preview.
  // In particular, an unbound anchor follows href when the guide clicks it.
  for (const match of html.matchAll(/<(a|button)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const [, tag, attributes, id] = match;
    const handlers = [];
    controls.set(id, {
      addEventListener(type, handler) {
        if (type === 'click') handlers.push(handler);
      },
      click() {
        const event = {
          prevented: false,
          preventDefault() {
            this.prevented = true;
          },
        };
        handlers.forEach((handler) => handler(event));
        if (tag === 'a' && !event.prevented) {
          const href = attributes.match(/\bhref="([^"]+)"/)?.[1];
          if (href) location.href = new URL(href, location).href;
        }
      },
    });
  }
  const doc = {
    querySelector: (selector) => (selector === '[data-course-map-page]' ? {} : null),
    getElementById: (id) => controls.get(id) || {},
  };
  const app = {
    sessionReady: Promise.resolve(),
    callApi(route) {
      requests.push(route);
      return pendingMap.promise;
    },
  };
  vm.runInNewContext(source, {
    window: { location, freeBbsApp: app, addEventListener() {} },
    document: doc,
    URLSearchParams,
  });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(requests, ['/courses/math/map']);
  const step = STEPS.find((entry) => entry.id === 'course-directory');
  assert.equal(
    step.action,
    undefined,
    'The route introduction never selects a point while loading',
  );
  for (const action of step.prepare) {
    assert.equal(doc.querySelector(action.whenMissing), null, 'map has not rendered yet');
    const control = controls.get(action.selector.replace(/^#/, ''));
    if (control) control.click();
    else {
      // The only dynamic preparation control is the already-open overview's
      // close button. It is absent while loading; the engine must wait/skip,
      // never substitute the native /world anchor or an unbound route button.
      assert.equal(action.selector, '#course-knowledge-overview[open] [aria-label="关闭学习概览"]');
      assert.equal(doc.querySelector(action.selector), null);
      const overviewSource = fs.readFileSync(
        nodePath.join(__dirname, '../public/features/knowledge/knowledge-overview.js'),
        'utf8',
      );
      assert.match(overviewSource, /close\.setAttribute\('aria-label', '关闭学习概览'\)/);
      assert.match(overviewSource, /close\.addEventListener\('click', \(\) => dialog\.close\(\)\)/);
    }
  }
  assert.equal(location.pathname, '/course', 'loading must never click the /world fallback link');
  assert.equal(location.searchParams.get('course'), 'math');
  assert.equal(location.searchParams.get('guideTour'), '1');
});

test('course overview readiness distinguishes the rendered directory from a focused map or empty canvas', () => {
  const step = STEPS.find((entry) => entry.id === 'course-directory');
  assert.equal(step.target, '.course-learning-route');
  assert.deepEqual(step.prepare, [
    {
      selector: '#course-knowledge-overview[open] [aria-label="关闭学习概览"]',
      whenMissing: 'body:not(:has(#course-knowledge-overview[open])) .course-learning-route',
    },
  ]);
  assert.notEqual(step.target, '#course-map-canvas', 'the empty loading shell is not a ready map');
  const archived = LEGACY_V4_STEPS.find((entry) => entry.id === 'course-directory');
  assert.equal(
    archived.target,
    '.course-structure-picker, .course-map-directory-layout:has(.course-map-directory-panel)',
  );
  assert.deepEqual(archived.prepare, [
    {
      selector: '#course-map-reset-view',
      whenMissing: '.course-structure-picker, .course-map-directory-panel',
    },
  ]);
});

test('station actions and preparation are restricted to an audited read-only view allowlist', () => {
  const readControls = new Set([
    '.economy-shortcut-checkin',
    '#fortune-modal .fortune-close',
    '.island-orbit-item[data-world-id="mathematics"]',
    '#world-enter-island',
    '#world-modal[open] [data-close-modal]',
    '#island-course-back',
    '#world-orbit',
    '#course-map-reset-view',
    '[data-reader-node-id]',
    '.course-structure-picker [data-course-point-id], [data-reader-node-id]',
    '.course-map-focus-center [data-reader-node-id]',
    '.course-structure-details .course-structure-primary, .course-map-focus-center [data-reader-node-id]',
    '.course-structure-details .course-structure-primary, [data-course-map-arrow-help-toggle]',
    '#course-knowledge-overview[open] .knowledge-overview-drawer-footer > button',
    '#course-knowledge-overview[open] [aria-label="关闭学习概览"]',
    '.course-learning-route [data-course-route-node-id], .course-direct-find [data-course-point-id]',
    '[data-course-map-arrow-help-toggle]',
    '#knowledge-return-overview',
    '#knowledge-start-reading',
    '#knowledge-chat-tab-discussion',
    '#knowledge-chat-toggle',
    '#knowledge-chat-close',
    '#discussion-post-list .discussion-post-card:has(.discussion-pin-badge) [data-action="open-post"], #discussion-post-list:not(:has(.discussion-pin-badge)) [data-action="open-post"]',
    '[data-action="close-detail"]',
    '#discussion-detail [data-action="close-detail"]',
    '#discussion-create-toggle',
    '.max-composer-tools > summary',
    '#aichat-dialog-toggle',
    '#workbench-plan-tab',
    '#workbench-notifications-tab',
    '#shop-grid [data-action="inspect-item"]',
    '#wallet-ledger-open',
    '[data-ranch-open="ranch-wool-dialog"]',
  ]);
  const readLinks = new Map([
    ['a.island-course-planet[data-course-slug="math"]', '/course'],
    ['#course-knowledge-overview[open] .knowledge-overview-study', '/knowledge'],
    ['#settings-profile-link', '/profile'],
    ['.ranch-preview-link', '/ranch'],
  ]);
  for (const [steps, stationCatalogue] of [
    [STEPS, STATIONS],
    [ARCHIVED_STEPS, ARCHIVED_STATIONS],
  ]) {
    const stationIds = new Set(stationCatalogue.map((station) => station.id));
    for (const [index, step] of steps.entries()) {
      assert.ok(stationIds.has(step.station));
      assert.equal(
        step.route,
        step.id === 'profile-wool' ||
          (step.station === 'world' && ['/course', '/knowledge'].includes(step.route))
          ? step.route
          : stationCatalogue.find((station) => station.id === step.station).route,
      );
      assert.ok(step.target && step.title && step.body && step.caption);
      for (const view of [step, step.reveal].filter(Boolean)) {
        for (const action of view.prepare || []) {
          assert.ok(
            readControls.has(action.selector),
            `unaudited prepare control: ${action.selector}`,
          );
          assert.ok(
            action.whenMissing,
            'prepare clicks must be guarded to avoid toggling a ready view shut',
          );
          if (action.key) {
            assert.equal(action.selector, '#world-orbit');
            assert.equal(action.key, 'Home', 'only the read-only orbit reset key is audited');
          }
        }
        if (!view.action) continue;
        assert.ok(['click', 'link'].includes(view.action.kind));
        if (view.action.kind === 'click')
          assert.ok(
            readControls.has(view.action.selector),
            `unaudited click: ${view.action.selector}`,
          );
        else assert.equal(readLinks.get(view.action.selector), steps[index + 1].route);
        if (view.action.alternateSelector) {
          assert.equal(view.action.kind, 'click');
          assert.ok(readControls.has(view.action.alternateSelector));
        }
      }
    }
  }
});

test('full and release progress clients cannot override each other’s version or apply mixed replies', async () => {
  const stores = new Map(
    [VERSION, LATEST_RELEASE.id].map((version) => [version, emptyProgress(version)]),
  );
  const calls = [];
  const make = (version) =>
    createProgressClient({
      version,
      identity: () => ({ key: 'member', token: 'member-token' }),
      async request(method, patch) {
        calls.push({ method, version, patch });
        if (method === 'PATCH')
          stores.set(version, mergeProgress(stores.get(version), patch, fixed));
        return structuredClone(stores.get(version));
      },
    });
  const base = make(VERSION);
  const release = make(LATEST_RELEASE.id);
  await Promise.all([base.load(), release.load()]);
  await base.save({ status: 'in_progress', step: 12, completedTasks: ['meet_max'] });
  await release.save({ version: VERSION, status: 'completed', step: 3 });
  assert.equal(calls.at(-1).patch.version, LATEST_RELEASE.id);
  assert.equal(base.snapshot().status, 'in_progress');
  assert.equal(base.snapshot().step, 12);
  assert.deepEqual(base.snapshot().completedTasks, ['meet_max']);
  assert.equal(release.snapshot().status, 'completed');
  assert.deepEqual(release.snapshot().completedTasks, []);
  const mixed = createProgressClient({
    version: LATEST_RELEASE.id,
    identity: () => ({ key: 'member', token: 'member-token' }),
    request: async () => base.snapshot(),
  });
  await assert.rejects(mixed.load(), /版本/);
  assert.equal(mixed.isLoaded(), false);
  assert.equal(mixed.snapshot().version, LATEST_RELEASE.id);
  release.reset();
  assert.equal(base.snapshot().step, 12);
  assert.equal(release.snapshot().seenAt, null);
});

test('guest release storage rejects the full tour record and never writes the member API', async () => {
  let local = { ...emptyProgress(), status: 'completed', completedTasks: ['meet_max'] };
  const release = createProgressClient({
    version: LATEST_RELEASE.id,
    identity: () => ({ key: 'guest', token: '' }),
    request: async () => {
      assert.fail('guest must not call the account API');
    },
    guestRead: () => local,
    guestWrite: (value) => {
      local = value;
    },
    now: () => fixed,
  });
  await release.load();
  assert.equal(release.snapshot().version, LATEST_RELEASE.id);
  assert.equal(release.snapshot().status, 'not_started');
  assert.deepEqual(release.snapshot().completedTasks, []);
  await release.save({ status: 'in_progress', step: 2 });
  assert.equal(local.version, LATEST_RELEASE.id);
  assert.equal(local.step, 2);
});

test('queued updates use their captured account and apply server responses in order', async () => {
  const first = deferred();
  const seen = [];
  const client = createProgressClient({
    identity: () => ({ key: 'student-a', token: 'token-a' }),
    request(method, patch, owner) {
      seen.push({ method, patch, owner });
      if (seen.length === 1) return first.promise;
      return Promise.resolve(
        serverReply({ status: patch.status, step: patch.step, seenAt: '2026-09-20T10:00:00Z' }),
      );
    },
  });
  const load = client.load();
  const save = client.save({ status: 'in_progress', step: 3 });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(seen.length, 1);
  first.resolve(serverReply());
  await load;
  await save;
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].owner, { key: 'student-a', token: 'token-a' });
  assert.equal(seen[1].patch.version, VERSION);
  assert.equal(client.snapshot().step, 3);
});

test('switching accounts discards an old response and cancels old queued updates', async () => {
  let owner = { key: 'student-a', token: 'token-a' };
  const old = deferred();
  const seen = [];
  const client = createProgressClient({
    identity: () => owner,
    request(method, patch, captured, signal) {
      seen.push({ method, patch, captured, signal });
      return captured.key === 'student-a'
        ? old.promise
        : Promise.resolve(serverReply({ completedTasks: ['meet_max'] }));
    },
  });
  const pending = client.load();
  const queued = client.save({ completedTasks: ['explore_world'] });
  const pendingCheck = assert.rejects(pending, { name: 'AbortError' });
  const queuedCheck = assert.rejects(queued, { name: 'AbortError' });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  owner = { key: 'student-b', token: 'token-b' };
  client.reset();
  assert.equal(seen[0].signal.aborted, true);
  await client.load();
  old.resolve(serverReply({ status: 'completed', completedTasks: ['explore_world'] }));
  await Promise.all([pendingCheck, queuedCheck]);
  assert.deepEqual(client.snapshot().completedTasks, ['meet_max']);
  assert.equal(client.snapshot().status, 'not_started');
  assert.equal(seen.length, 2, 'queued previous-account update must never be sent');
});

test('token changes without an explicit reset still reject stale responses', async () => {
  let token = 'old';
  const held = deferred();
  const client = createProgressClient({
    identity: () => ({ key: 'same-user', token }),
    request: () => held.promise,
  });
  const pending = client.load();
  const check = assert.rejects(pending, { name: 'AbortError' });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  token = 'new';
  held.resolve(serverReply({ status: 'completed' }));
  await check;
  assert.equal(client.isLoaded(), false);
});

test('failed synchronization leaves the acknowledged state intact and a retry can succeed', async () => {
  let fail = true;
  const client = createProgressClient({
    identity: () => ({ key: 'member', token: 'preview' }),
    request: async (method) => {
      if (method === 'GET') return serverReply({ step: 2, status: 'in_progress' });
      if (fail) throw new Error('temporarily offline');
      return serverReply({ step: 3, status: 'in_progress' });
    },
  });
  await client.load();
  await assert.rejects(client.save({ step: 3 }), /offline/);
  assert.equal(client.snapshot().step, 2);
  fail = false;
  await client.save({ step: 3 });
  assert.equal(client.snapshot().step, 3);
});

test('guest progress uses only the supplied tab storage and is never copied to a member account', async () => {
  let guest = emptyProgress();
  let member = false;
  const calls = [];
  const client = createProgressClient({
    identity: () =>
      member ? { key: 'new-member', token: 'real-token' } : { key: 'guest', token: '' },
    request: async (...args) => {
      calls.push(args);
      return serverReply();
    },
    guestRead: () => guest,
    guestWrite: (next) => {
      guest = next;
    },
    now: () => fixed,
  });
  await client.load();
  await client.save({ completedTasks: ['explore_world'], status: 'in_progress', step: 1 });
  assert.equal(calls.length, 0);
  assert.deepEqual(guest.completedTasks, ['explore_world']);
  member = true;
  client.reset();
  await client.load();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'GET');
  assert.deepEqual(client.snapshot().completedTasks, []);
});

test('floating guide entry stays off editors and Max while remaining on the six navigation pages', () => {
  assert.deepEqual(
    [...FLOATING_PATHS],
    ['/', '/world', '/discussion', '/workbench', '/inventory', '/electromagnetic'],
  );
  for (const pathname of [
    '/aichat',
    '/circuit',
    '/circuits',
    '/course-map-editor',
    '/markdown-editor',
    '/knowledge',
    '/settings',
    '/guide',
  ])
    assert.equal(FLOATING_PATHS.has(pathname), false);
});

function modalFixture({
  native = false,
  hidden = false,
  display = 'block',
  visibility = 'visible',
} = {}) {
  return {
    hidden,
    matches: () => native,
    closest() {
      return this.hidden ? {} : null;
    },
    getBoundingClientRect: () => ({ width: 420, height: 350 }),
    style: { display, visibility },
  };
}

test('modal detection includes legacy fortune wrappers and semantic dialogs but ignores concealed panels', () => {
  let selectors;
  const win = { getComputedStyle: (node) => node.style };
  const check = (nodes, own = null) =>
    hasBlockingModal(
      {
        querySelectorAll(value) {
          selectors = value;
          return nodes;
        },
      },
      win,
      own,
    );
  assert.equal(check([modalFixture()]), true);
  assert.match(selectors, /\.fortune-modal:not\(\.hidden\)/);
  assert.match(selectors, /\.modal:not\(\.hidden\)/);
  assert.match(selectors, /\[role="dialog"\]/);
  assert.equal(check([modalFixture({ native: true })]), true);
  assert.equal(
    check([
      modalFixture({ hidden: true }),
      modalFixture({ display: 'none' }),
      modalFixture({ visibility: 'hidden' }),
    ]),
    false,
  );
  const own = modalFixture({ native: true });
  own.contains = () => false;
  assert.equal(check([own], own), false);
  const child = modalFixture();
  own.contains = (node) => node === child;
  assert.equal(check([child], own), false);
});

test('blocked first welcome preserves unseen state and visits until a safe presentation', () => {
  const progress = emptyProgress();
  const context = {
    member: true,
    pathname: '/world',
    visible: true,
    blocked: true,
    requested: false,
  };
  assert.deepEqual(initialGuideDecision(progress, context), {
    presentation: 'defer',
    saveVisit: false,
  });
  assert.equal(progress.seenAt, null);
  assert.deepEqual(initialGuideDecision(progress, { ...context, blocked: false, visible: false }), {
    presentation: 'defer',
    saveVisit: false,
  });
  assert.deepEqual(initialGuideDecision(progress, { ...context, blocked: false }), {
    presentation: 'welcome',
    saveVisit: true,
  });
  const seen = mergeProgress(progress, { completedTasks: ['explore_world'] }, fixed);
  assert.equal(initialGuideDecision(seen, { ...context, blocked: false }).presentation, 'none');
  assert.equal(initialGuideDecision(progress, { ...context, member: false }).presentation, 'none');
  assert.equal(
    initialGuideDecision(serverReply({ status: 'in_progress', step: 1 }), {
      ...context,
      requested: true,
    }).presentation,
    'defer',
  );
});

test('controller defers both automatic welcome and visit writes while an existing modal is open', async () => {
  const existingModal = modalFixture();
  const events = [];
  let watching = false;
  const doc = {
    body: { style: {} },
    visibilityState: 'visible',
    head: {},
    getElementById: () => null,
    querySelector(selector) {
      if (selector === 'link[href="/features/max/max-guide.css"]' || selector === '[data-max-guide-reopen]')
        return {};
      return null;
    },
    querySelectorAll: () => [existingModal],
    createElement: () => {
      throw new Error('Welcome must not construct a dialog while another modal is open');
    },
    addEventListener() {},
  };
  const win = {
    location: { pathname: '/world', href: 'https://www.free-bbs.cn/world' },
    getComputedStyle: (node) => node.style,
    addEventListener() {},
    cancelAnimationFrame() {},
    MutationObserver: class {
      constructor() {
        this.observe = () => {
          watching = true;
        };
        this.disconnect = () => {
          watching = false;
        };
      }
    },
  };
  const app = {
    userState: { isLoggedIn: true, uid: 'member', token: 'member-token' },
    sessionReady: Promise.resolve(),
    async callApi(route, options) {
      events.push({ route, method: options.method });
      return emptyProgress(new URL(route, 'https://www.free-bbs.cn').searchParams.get('version'));
    },
  };
  const controller = createController(win, doc, app);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(watching, true);
  assert.deepEqual(
    events,
    [VERSION].map((version) => ({
      route: `/onboarding?version=${version}`,
      method: 'GET',
    })),
  );
  assert.equal(controller.snapshot().seenAt, null);
  await controller.refresh();
  assert.equal(
    events.filter((event) => event.method === 'PATCH').length,
    0,
    'retry must not consume the pending welcome either',
  );
  assert.equal(controller.snapshot().seenAt, null);
});
