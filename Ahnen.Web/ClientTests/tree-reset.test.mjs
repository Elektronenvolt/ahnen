import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = mkdtempSync(join(tmpdir(), 'ahnen-reset-tests-'));
after(() => rmSync(directory, { recursive: true, force: true }));
const output = join(directory, 'tree.mjs');
const mocks = {
  topola: `
    const h = () => globalThis.treeHarness;
    export class AncestorChart {}
    export class DescendantChart {}
    export class HourglassChart {}
    export class RelativesChart {}
    export const ChartColors = {};
    export class JsonDataProvider {}
    export class DetailedRenderer { getCss() { return ''; } }
    export function createChart(options) {
      let data = options.json;
      h().onClick = options.indiCallback;
      return {
        setData(next) { data = next; },
        render(args) {
          h().renders.push({ kind: options.chartType.name, data, args });
          return { size: [1000, 600], animationPromise: h().animation ?? Promise.resolve() };
        }
      };
    }
  `,
  'd3-selection': `
    class Selection {
      append() { return new Selection(); }
      attr(name, value) { globalThis.treeHarness.attributes.push([name, value]); return this; }
      text() { return this; }
      selectAll() { return this; }
      each() { return this; }
      interrupt() { return this; }
      remove() { return this; }
      on() { return this; }
      transition() { return this; }
      duration() { return this; }
      call(fn, ...args) { fn(this, ...args); return this; }
      node() {
        return {
          getBoundingClientRect: () => ({ width: 800, height: 600 }),
          transform: { baseVal: { consolidate: () => ({ matrix: globalThis.treeHarness.matrix }) } }
        };
      }
    }
    export const select = () => new Selection();
  `,
  'd3-transition': '',
  'd3-zoom': `
    export const zoomIdentity = {
      translate(x, y) { return { scale(k) { return { x, y, k }; } }; }
    };
    export function zoom() {
      const behavior = () => {};
      behavior.scaleExtent = () => behavior;
      behavior.on = (_, callback) => { globalThis.treeHarness.onZoom = callback; return behavior; };
      behavior.transform = (_, t) => {
        globalThis.treeHarness.transforms.push(t);
        globalThis.treeHarness.matrix = { e: t.x, f: t.y, a: t.k };
      };
      return behavior;
    }
  `,
  './tree-minimap': `
    export class Minimap {
      constructor(host, pan) { globalThis.treeHarness.panMinimap = pan; }
      setModel() {}
      setView(view) { globalThis.treeHarness.minimapViews.push(view); }
      destroy() {}
    }
  `,
  './tree-overview': `
    export function applyDetailLevel(_, scale) { globalThis.treeHarness.detailScales.push(scale); }
    export function markSelected() {}
    export function overviewModel() { return { bounds: { x: -20, y: -10, width: 100, height: 100 }, rects: [] }; }
    export async function renderOverview(data, root, renderer, horizontal, extra) {
      const h = globalThis.treeHarness;
      h.overviews.push({ data, root, horizontal, scale: extra.scale });
      if (h.layoutPending) await h.layoutPending;
      if (!extra.isCurrent()) return null;
      if (h.layoutError) throw new Error('Layout initialization failed');
      h.overviewDraws.push(data);
      extra.onWarnings(new Set(h.warnings ?? []));
      return { size: [2000, 1000], animationPromise: Promise.resolve() };
    }
  `,
  './tree3d': `
    export function clearSelection3d() { globalThis.treeHarness.clears++; }
    export function focus3d(id) { globalThis.treeHarness.focus3d.push(id); }
    export function destroy3d() {}
    export function fit3d() {}
    export function init3d() {}
    export function update3d() {}
    export function zoom3d() {}
  `
};
await build({
  entryPoints: [fileURLToPath(new URL('../ClientSrc/tree.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', outfile: output,
  plugins: [{
    name: 'browser-boundaries',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, args =>
        Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: 'mock' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }));
    }
  }]
});
const tree = await import(pathToFileURL(output).href);
const data = { indis: [{ id: 'root' }, { id: 'child' }, { id: 'unrelated' }], fams: [] };
const preferences = { chartType: 'descendants', horizontal: true, colors: 'generation', showIds: true, showSex: false, depth: 0, viewMode: '2d' };
const settle = () => new Promise(resolve => setImmediate(resolve));

async function initialize() {
  globalThis.document ??= { getElementById: () => null };
  tree.destroy();
  const h = globalThis.treeHarness = {
    renders: [], overviews: [], transforms: [], clears: 0, focus3d: [], calls: [], timers: [],
    attributes: [], minimapViews: [], detailScales: [], overviewDraws: [],
    matrix: { e: 42, f: -10, a: 0.2 }, saved: null
  };
  h.status = { hidden: true, textContent: '', dataset: { loading: 'Arranging', error: 'Could not draw', cycle: 'Cycle', conflict: 'Conflict' } };
  globalThis.document = { getElementById: id => id === 'familyChartStatus' ? h.status : { innerHTML: '' } };
  globalThis.localStorage = {
    getItem: () => JSON.stringify(preferences),
    setItem: (_, value) => { h.saved = JSON.parse(value); }
  };
  globalThis.ResizeObserver = class {
    constructor(callback) { h.resize = callback; }
    observe() {}
    disconnect() {}
  };
  globalThis.window = {
    setTimeout(callback) { h.timers.push(callback); return h.timers.length; },
    clearTimeout() {}
  };
  const options = tree.init('chart', data, 'root', {
    async invokeMethodAsync(...args) { h.calls.push(args); }
  }, 'en');
  await settle();
  h.transforms.length = 0;
  h.matrix = { e: 42, f: -10, a: 0.2 };
  return { h, options };
}

test('reset shows all data, preserves zoom/preferences/root, and suppresses resize fitting', async () => {
  const { h, options } = await initialize();
  await tree.resetSelection('root');
  assert.equal(h.overviews.length, 1);
  assert.equal(h.overviews[0].root, 'root');
  assert.deepEqual(h.overviews[0].data.indis.map(person => person.id), ['root', 'child', 'unrelated']);
  assert.equal(h.overviews[0].horizontal, true);
  assert.deepEqual(options, preferences);
  assert.equal(h.saved, null);
  assert.equal(h.clears, 1);
  h.resize();
  h.timers.forEach(callback => callback());
  assert.deepEqual(h.transforms, []);
  assert.deepEqual(h.matrix, { e: 42, f: -10, a: 0.2 });
  await tree.resetSelection('root');
  assert.equal(h.overviews.length, 2);
});

test('content scale is independent of zoom and applied only once across rerenders', async () => {
  const { h, options } = await initialize();
  const scales = () => h.attributes.filter(([name, value]) => name === 'transform' && value === 'scale(1.2)');
  assert.equal(scales().length, 1);
  tree.setOptions(options);
  tree.updateData(data, 'root');
  await tree.resetSelection('root');
  tree.setViewMode('3d');
  tree.setViewMode('2d');
  await tree.refresh2d();
  assert.equal(scales().length, 1);
  assert.equal(h.overviews.at(-1).scale, 0.24);
  h.onZoom({ transform: { k: 0.6, toString: () => 'translate(42,-10) scale(0.6)' } });
  assert.equal(h.detailScales.at(-1), 0.72);
});

test('fit uses enlarged bounds in person charts and overview', async () => {
  const { h } = await initialize();
  tree.fit();
  assert.equal(h.transforms.at(-1).k, Math.min(800 / 1200, 600 / 720));
  await tree.resetSelection('root');
  tree.fit();
  assert.equal(h.transforms.at(-1).k, Math.min(800 / 2400, 600 / 1200));
});

test('minimap viewport and panning convert through the content scale without changing zoom', async () => {
  const { h } = await initialize();
  await tree.resetSelection('root');
  const view = h.minimapViews.at(-1);
  assert.equal(view.x, -42 / 0.24 - 20);
  assert.equal(view.y, 10 / 0.24 - 10);
  assert.equal(view.width, 800 / 0.24);
  assert.equal(view.height, 600 / 0.24);
  h.panMinimap(100, 50);
  assert.deepEqual(h.transforms.at(-1), { x: 400 - 120 * 0.2 * 1.2, y: 300 - 60 * 0.2 * 1.2, k: 0.2 });
});

test('overview survives settings, data refresh and view switching; selecting restores preferred chart', async () => {
  const { h, options } = await initialize();
  await tree.resetSelection('root');
  tree.setOptions({ ...options, showSex: true });
  tree.updateData({ ...data, indis: [...data.indis, { id: 'new' }] }, 'root');
  assert.equal(h.overviews.at(-1).data.indis.length, 4);
  tree.setViewMode('3d');
  await tree.resetSelection('root');
  tree.setViewMode('2d');
  await tree.refresh2d();
  await settle();
  assert.deepEqual(h.transforms, []);
  tree.setMain('child');
  await settle();
  assert.equal(h.renders.at(-1).kind, 'DescendantChart');
  assert.equal(h.renders.at(-1).args.startIndi, 'child');
  assert.equal(h.saved.chartType, 'descendants');
  assert.equal(h.matrix.a, 0.2);
});

test('chart clicks distinguish Shift details from normal selection', async () => {
  const { h } = await initialize();
  h.onClick({ id: 'child', modifiers: { shiftKey: true } });
  h.onClick({ id: 'child', modifiers: { shiftKey: false } });
  assert.deepEqual(h.calls, [['OnPersonClicked', 'child', false], ['OnPersonClicked', 'child', true]]);
});

test('reset prevents an older render from re-centering afterward', async () => {
  const { h } = await initialize();
  let finish;
  h.animation = new Promise(resolve => { finish = resolve; });
  tree.setMain('child');
  await tree.resetSelection('root');
  finish();
  await settle();
  h.resize();
  h.timers.forEach(callback => callback());
  assert.deepEqual(h.transforms, []);
});

test('reset in 3D clears selection without camera focus and resets the hidden 2D overview', async () => {
  const { h } = await initialize();
  tree.setViewMode('3d');
  await tree.resetSelection('root');
  assert.equal(h.clears, 1);
  assert.deepEqual(h.focus3d, []);
  assert.equal(h.overviews.length, 0);
  tree.setViewMode('2d');
  await tree.refresh2d();
  assert.equal(h.overviews.at(-1).root, 'root');
  tree.setViewMode('3d');
  tree.setMain('child');
  await settle();
  assert.deepEqual(h.focus3d, ['child']);
  tree.setViewMode('2d');
  await tree.refresh2d();
  assert.equal(h.renders.at(-1).args.startIndi, 'child');
  assert.deepEqual(h.transforms, []);
});

test('a pending overview cannot overwrite a newer focused chart', async () => {
  const { h } = await initialize();
  let finish;
  h.layoutPending = new Promise(resolve => { finish = resolve; });
  const pending = tree.resetSelection('root');
  tree.setMain('child');
  finish();
  await pending;
  await settle();
  assert.equal(h.overviewDraws.length, 0);
  assert.equal(h.renders.at(-1).args.startIndi, 'child');
  assert.equal(h.status.hidden, true);
});

test('only the newest pending data update draws an overview', async () => {
  const { h } = await initialize();
  let finish;
  h.layoutPending = new Promise(resolve => { finish = resolve; });
  const pending = tree.resetSelection('root');
  tree.updateData({ ...data, indis: [...data.indis, { id: 'new' }] }, 'root');
  finish();
  await pending;
  await settle();
  assert.equal(h.overviewDraws.length, 1);
  assert.equal(h.overviewDraws[0].indis.length, 4);
});

test('switching to 3D invalidates an in-flight overview before drawing', async () => {
  const { h } = await initialize();
  let finish;
  h.layoutPending = new Promise(resolve => { finish = resolve; });
  const pending = tree.resetSelection('root');
  tree.setViewMode('3d');
  finish();
  await pending;
  assert.equal(h.overviewDraws.length, 0);
});

test('overview initialization errors are logged and visibly reported without an empty success chart', async () => {
  const { h } = await initialize();
  h.layoutError = true;
  const original = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await tree.resetSelection('root');
    assert.equal(h.overviewDraws.length, 0);
    assert.equal(h.status.textContent, 'Could not draw');
    assert.equal(h.status.hidden, false);
    assert.equal(errors.length, 1);
  } finally {
    console.error = original;
  }
});

test('empty data and destruction invalidate a pending overview', async () => {
  for (const action of [() => tree.updateData({ indis: [], fams: [] }, null), () => tree.destroy()]) {
    const { h } = await initialize();
    let finish;
    h.layoutPending = new Promise(resolve => { finish = resolve; });
    const pending = tree.resetSelection('root');
    action();
    finish();
    await pending;
    assert.equal(h.overviewDraws.length, 0);
    assert.equal(h.status.hidden, true);
  }
});

test('a later reset or settings change supersedes a pending overview', async () => {
  for (const action of [
    () => tree.resetSelection('child'),
    () => tree.setOptions({ ...preferences, horizontal: false })
  ]) {
    const { h } = await initialize();
    let finish;
    h.layoutPending = new Promise(resolve => { finish = resolve; });
    const pending = tree.resetSelection('root');
    action();
    finish();
    await pending;
    await settle();
    assert.equal(h.overviewDraws.length, 1);
    assert.equal(h.status.hidden, true);
  }
});

test('genealogy warnings remain visible after a successful overview render', async () => {
  for (const [warning, expected] of [['cycle', 'Cycle'], ['conflicting-levels', 'Conflict']]) {
    const { h } = await initialize();
    h.warnings = [warning];
    await tree.resetSelection('root');
    assert.equal(h.status.textContent, expected);
    assert.equal(h.status.hidden, false);
  }
});
