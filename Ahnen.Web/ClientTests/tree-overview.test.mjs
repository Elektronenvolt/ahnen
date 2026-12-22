import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const directory = mkdtempSync(join(tmpdir(), 'ahnen-overview-tests-'));
const output = join(directory, 'overview.mjs');
after(() => rmSync(directory, { recursive: true, force: true }));
const source = fileURLToPath(new URL('../ClientSrc/tree-overview.ts', import.meta.url));
buildSync({
  stdin: {
    contents: readFileSync(source, 'utf8') + '\nexport { compactBirthYear };',
    resolveDir: fileURLToPath(new URL('../ClientSrc/', import.meta.url)),
    loader: 'ts'
  },
  bundle: true, platform: 'node', format: 'esm', outfile: output
});
const { compactBirthYear, overviewNodes, renderOverview } = await import(pathToFileURL(output).href);

test('compact labels show a birth marker only when a birth year is known', () => {
  for (const deceased of [true, false, null]) {
    assert.equal(compactBirthYear({ birthYear: 1901, deceased }), '* 1901');
    assert.equal(compactBirthYear({ birthYear: null, deceased }), '');
    assert.equal(compactBirthYear({ deceased }), '');
  }
  assert.equal(compactBirthYear(undefined), '');
});

const family = (id, partners, children) => ({ id, husb: partners[0], wife: partners[1], children });
const data = (ids, fams) => ({ indis: ids.map(id => ({ id })), fams });
const renderer = {
  updateNodes(nodes) {
    nodes.forEach(node => {
      const index = [...node.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 8;
      node.data.width = 130 + index * 13;
      node.data.height = 100 + index * 7;
    });
  }
};
const ordinary = data(['grandparent', 'parent', 'partner', 'child', 'unrelated', 'other', 'isolated'], [
  family('f1', ['grandparent'], ['parent']),
  family('f2', ['parent', 'partner'], ['child']),
  family('f3', ['unrelated'], ['other'])
]);

async function assertCoverage(input, horizontal) {
  const { nodes, layout } = await overviewNodes(input, input.indis[0].id, renderer, horizontal);
  assert.deepEqual(nodes.map(node => node.data.indi.id).sort(), input.indis.map(person => person.id).sort());
  const ids = new Set(nodes.map(node => node.id));
  assert.equal(ids.size, nodes.length, 'card ids are unique');
  for (const link of layout.links.filter(item => item.kind === 'child')) {
    assert(link.points.every(point => point.every(Number.isFinite)));
  }
  for (const link of layout.links) {
    if (link.kind === 'connector') continue;
    const node = nodes.find(node => node.id === link.person);
    const endpoint = link.kind === 'spouse' ? link.points[0] : link.points.at(-1);
    assert(Math.abs(Math.abs(endpoint[0] - node.x) - node.data.width / 2) < 1 ||
      Math.abs(Math.abs(endpoint[1] - node.y) - node.data.height / 2) < 1);
  }
  for (const node of nodes) {
    assert(Number.isFinite(node.x) && Number.isFinite(node.y));
    for (const other of nodes) {
      if (node === other) continue;
      const dx = Math.abs(node.x - other.x);
      const dy = Math.abs(node.y - other.y);
      assert(dx >= (node.data.width + other.data.width) / 2 ||
        dy >= (node.data.height + other.data.height) / 2, `${node.id} overlaps ${other.id}`);
    }
  }
  return nodes;
}

for (const horizontal of [false, true]) {
  test(`overview includes disconnected families and isolated people (${horizontal ? 'horizontal' : 'vertical'})`, async () => {
    const nodes = await assertCoverage(ordinary, horizontal);
    const parent = nodes.find(node => node.id === 'parent');
    const child = nodes.find(node => node.id === 'child');
    assert(horizontal ? parent.x < child.x : parent.y < child.y);
  });

  test(`overview retains multiple partnerships and cycles (${horizontal ? 'horizontal' : 'vertical'})`, async () => {
    await assertCoverage(data(['a', 'b', 'c', 'd', 'e'], [
      family('f1', ['a', 'b'], ['c']),
      family('f2', ['a', 'd'], ['e']),
      family('f3', ['c'], ['a'])
    ]), horizontal);
  });
}

test('overview renders each person once and preserves cross-branch relationship links', async () => {
  const input = data(['a', 'b', 'a1', 'b1', 'k'], [
    family('f1', ['a'], ['a1']),
    family('f2', ['b'], ['b1']),
    family('f3', ['a1', 'b1'], ['k'])
  ]);
  const { nodes, layout } = await overviewNodes(input, 'a', renderer, false);
  const displayedPeople = nodes.map(node => node.data.indi.id);
  assert.equal(displayedPeople.length, input.indis.length);
  assert.equal(new Set(displayedPeople).size, input.indis.length);
  assert.deepEqual(displayedPeople.sort(), input.indis.map(person => person.id).sort());
  assert.equal(layout.cards.length, input.indis.length);
  assert.equal(layout.links.filter(link => link.kind === 'child').length, 3);
  assert.equal(layout.lanes.length, 3);
});

test('overview does not mutate data or depend on a selected person', async () => {
  const original = structuredClone(ordinary);
  const first = await overviewNodes(ordinary, 'parent', renderer, false);
  const second = await overviewNodes(ordinary, null, renderer, false);
  assert.equal(first.nodes.length, second.nodes.length);
  assert.deepEqual(ordinary, original);
});

test('a stale layout is discarded before creating SVG elements or reporting warnings', async () => {
  const result = await renderOverview(ordinary, 'parent', renderer, false, {
    isCurrent: () => false,
    onWarnings: () => assert.fail('stale layout must not overwrite current warnings')
  });
  assert.equal(result, null);
});
