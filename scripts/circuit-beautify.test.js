const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const engine = require('../public/features/circuit/circuit-engine');
const renderer = require('../public/features/circuit/circuit-renderer');
const layout = require('../public/features/circuit/circuit-layout');
const historyModel = require('../public/features/circuit/circuit-history');
const plot = require('../public/features/circuit/circuit-plot');

const clone = (value) => JSON.parse(JSON.stringify(value));
const source = fs.readFileSync(require.resolve('../public/features/circuit/circuit.js'), 'utf8');
function fixture() {
  return engine.validateDocument({
    version: 1,
    components: [
      { id: 'V1', type: 'voltage', x: 203, y: 307, rotation: 90, params: { dc: 6 } },
      { id: 'R1', type: 'resistor', x: 500, y: 200, rotation: 90, params: { resistance: 1000 } },
      { id: 'R2', type: 'resistor', x: 500, y: 400, rotation: 0, params: { resistance: 2000 } },
      { id: 'G1', type: 'ground', x: 500, y: 540 },
    ],
    wires: [
      ['V1', 0, 'R1', 0],
      ['R1', 1, 'R2', 0],
      ['R2', 1, 'G1', 0],
      ['V1', 1, 'G1', 0],
    ].map(([from, a, to, b], index) => ({
      id: `w${index}`,
      from: { componentId: from, pin: a },
      to: { componentId: to, pin: b },
      points: [],
    })),
  });
}
function harness() {
  const document = fixture();
  const state = {
    document,
    editable: true,
    saving: false,
    dirty: false,
    editVersion: 1,
    history: historyModel.create(),
    result: engine.simulate(document),
    plotDisplay: { mode: 'xt' },
    plotModified: true,
    selectedId: 'R1',
    selectedWire: '',
    wirePoints: [],
    aiUndo: { prior: true },
  };
  const nodes = { title: { value: '分压电路' }, description: { value: '原说明' } };
  const calls = { persisted: 0, invalidated: 0, statuses: [] };
  const context = vm.createContext({
    state,
    engine,
    plot,
    clone,
    window: { FreeBbsCircuitLayout: layout, FreeBbsCircuitHistory: historyModel },
    document: { activeElement: null },
    $: (id) => nodes[id],
    validateParameterInputs: () => true,
    checkAgentRunContext() {},
    updateControls() {},
    persistDraft() {
      calls.persisted += 1;
    },
    invalidateResult() {
      calls.invalidated += 1;
    },
    renderInspector() {},
    renderAnalysis() {},
    renderSchematic() {},
    notifyCircuitEditor() {},
    updatePlot() {},
    setStatus(...args) {
      calls.statuses.push(args);
    },
  });
  vm.runInContext(
    source.slice(
      source.indexOf('  function changed('),
      source.indexOf('  function currentFrame()'),
    ),
    context,
  );
  context.resetHistory();
  return { context, state, calls };
}
test('one-click beautification is one undoable geometry edit and preserves measurements and plot state', () => {
  const { context, state, calls } = harness();
  const before = clone(state.document);
  const { result } = state;
  const display = state.plotDisplay;
  assert.equal(context.beautifyCircuit(), true);
  const after = clone(state.document);
  assert.notDeepEqual(after, before);
  assert.equal(after.components.find(({ id }) => id === 'R2').rotation, 90);
  assert.deepEqual(engine.buildNets(after), engine.buildNets(before));
  assert.deepEqual(engine.simulate(after).frames, engine.simulate(before).frames);
  assert.equal(state.result, result);
  assert.equal(state.plotDisplay, display);
  assert.equal(state.plotModified, true);
  assert.equal(state.aiUndo, null);
  assert.equal(state.dirty, true);
  assert.equal(calls.persisted, 1);
  assert.equal(context.beautifyCircuit(), false, 'already tidy should not add an undo entry');
  assert.equal(calls.persisted, 1);
  assert.equal(context.restoreHistory('undo'), true);
  assert.deepEqual(clone(state.document), before);
  assert.equal(context.restoreHistory('undo'), false);
  assert.equal(context.restoreHistory('redo'), true);
  assert.deepEqual(clone(state.document), after);
  assert.equal(state.result, result);
  assert.equal(calls.invalidated, 0);
});
test('read-only, unfinished wires and ongoing work cannot be beautified; failures are atomic', () => {
  for (const flags of [
    { editable: false },
    { saving: true },
    { agentRun: {} },
    { worker: {} },
    { wireStart: {} },
    { exampleBusy: true },
    { exampleLoading: true },
  ]) {
    const { context, state, calls } = harness();
    Object.assign(state, flags);
    const before = clone(state.document);
    assert.equal(context.beautifyCircuit(), false);
    assert.deepEqual(state.document, before);
    assert.equal(calls.persisted, 0);
    assert.equal(state.history.canUndo(), false);
  }
  const { context, state, calls } = harness();
  const before = clone(state.document);
  context.window.FreeBbsCircuitLayout = {
    normalizeCircuitLayout() {
      throw new Error('layout failed');
    },
  };
  assert.equal(context.beautifyCircuit(), false);
  assert.deepEqual(state.document, before);
  assert.equal(calls.persisted, 0);
  assert.equal(state.editVersion, 1);
  assert.equal(state.history.canUndo(), false);
  assert.match(calls.statuses.at(-1)[0], /美化未完成/);
});
test('browser module and recognition backend use the identical deterministic layout', () => {
  const browser = vm.createContext({
    FreeBbsCircuitEngine: engine,
    FreeBbsCircuitRenderer: renderer,
  });
  vm.runInContext(fs.readFileSync(require.resolve('../public/features/circuit/circuit-layout'), 'utf8'), browser);
  const backend = require('../backend/circuit-recognition-layout');
  const expected = backend.normalizeRecognizedCircuitLayout(fixture());
  assert.deepEqual(clone(browser.FreeBbsCircuitLayout.normalizeCircuitLayout(fixture())), expected);
  const html = fs.readFileSync(require.resolve('../public/pages/circuit.html'), 'utf8');
  assert.ok(html.indexOf('src="/features/circuit/circuit-renderer.js"') < html.indexOf('src="/features/circuit/circuit-layout.js"'));
  assert.ok(html.indexOf('src="/features/circuit/circuit-layout.js"') < html.indexOf('src="/features/circuit/circuit.js"'));
  assert.match(html, /id="circuit-beautify"/);
  assert.match(source, /\$\('beautify'\)\.addEventListener\('click', beautifyCircuit\)/);
});

test('locked challenge terminals keep their position and orientation during beautification', () => {
  const input = fixture();
  const before = new Map(
    input.components
      .filter(({ id }) => ['V1', 'G1'].includes(id))
      .map(({ id, x, y, rotation }) => [id, { x, y, rotation }]),
  );
  const after = layout.normalizeCircuitLayout(input, { lockedComponentIds: ['V1', 'G1'] });
  for (const [id, placement] of before) {
    const component = after.components.find((item) => item.id === id);
    assert.deepEqual({ x: component.x, y: component.y, rotation: component.rotation }, placement);
  }
  assert.deepEqual(engine.buildNets(after), engine.buildNets(input));
});

test('challenge flow layout forms readable left-to-right columns and keeps supply branches off the signal path', () => {
  const input = engine.validateDocument({
    version: 1,
    components: [
      { id: 'V_IN', type: 'voltage', x: 140, y: 300, rotation: 90, params: { dc: 2 } },
      { id: 'OUT', type: 'oscilloscope', x: 860, y: 300, rotation: 90, params: {} },
      { id: 'GND', type: 'ground', x: 500, y: 560, params: {} },
      { id: 'R1', type: 'resistor', x: 700, y: 460, params: { resistance: 1000 } },
      { id: 'R2', type: 'resistor', x: 260, y: 140, params: { resistance: 2000 } },
      { id: 'C1', type: 'capacitor', x: 330, y: 180, params: { capacitance: 1e-6 } },
    ],
    wires: [
      ['V_IN', 0, 'R1', 0],
      ['R1', 1, 'R2', 0],
      ['R2', 1, 'OUT', 0],
      ['OUT', 0, 'C1', 0],
      ['C1', 1, 'GND', 0],
      ['V_IN', 1, 'GND', 0],
      ['OUT', 1, 'GND', 0],
    ].map(([from, fromPin, to, toPin], index) => ({
      id: `w${index}`,
      from: { componentId: from, pin: fromPin },
      to: { componentId: to, pin: toPin },
    })),
  });
  const options = {
    lockedComponentIds: ['V_IN', 'OUT', 'GND'],
    flow: { sourceId: 'V_IN', sinkId: 'OUT', top: 120, bottom: 500, padding: 170 },
  };
  const after = layout.normalizeCircuitLayout(input, options);
  const byId = new Map(after.components.map((component) => [component.id, component]));
  assert.ok(byId.get('R1').x < byId.get('R2').x);
  assert.ok(byId.get('R1').x > byId.get('V_IN').x);
  assert.ok(byId.get('R2').x < byId.get('OUT').x);
  assert.ok(byId.get('C1').y > 300);
  assert.deepEqual(
    after.components.filter(({ id }) => ['V_IN', 'OUT', 'GND'].includes(id)),
    input.components.filter(({ id }) => ['V_IN', 'OUT', 'GND'].includes(id)),
  );
  assert.deepEqual(engine.buildNets(after), engine.buildNets(input));
  assert.deepEqual(layout.normalizeCircuitLayout(after, options), after);
});
