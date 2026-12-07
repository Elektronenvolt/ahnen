import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, buildSync } from 'esbuild';
import { generateSampleTree } from '../tools/generate-sample-tree.mjs';

const directory = mkdtempSync(join(tmpdir(), 'ahnen-overview-layout-tests-'));
const output = join(directory, 'layout.mjs');
after(() => rmSync(directory, { recursive: true, force: true }));
buildSync({
  entryPoints: [fileURLToPath(new URL('../ClientSrc/tree-overview-layout.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', outfile: output
});
const { layoutOverview, COUPLE_GAP } = await import(pathToFileURL(output).href);
const CARD = { cardWidth: 130, cardHeight: 100 };
const options = (horizontal = false) => ({ ...CARD, horizontal });
const family = (id, partners, children, extra = {}) => ({ id, husb: partners[0], wife: partners[1], children, ...extra });
const data = (ids, fams) => ({ indis: ids.map(id => ({ id })), fams });

function toTopola(tree) {
  return {
    indis: tree.persons.map(p => ({ id: p.id, sex: p.sex })),
    fams: tree.families.map(f => family(f.id, f.partnerIds, f.childRefs.map(c => c.personId), {
      pedigrees: Object.fromEntries(f.childRefs.map(c => [c.personId, c.pedigree])),
      status: f.events.some(e => e.type === 'DIV') ? 'DIV' : f.events.some(e => e.type === 'MARR') ? 'MARR' : 'NONE'
    }))
  };
}
const sample = toTopola(JSON.parse(readFileSync(new URL('../data/familytree.json', import.meta.url), 'utf8')));
const generated = toTopola(generateSampleTree(42, 200));

function entersCard(from, to, card) {
  let low = 0;
  let high = 1;
  for (const [axis, center, size] of [[0, card.x, card.width], [1, card.y, card.height]]) {
    const min = center - size / 2 + 0.1;
    const max = center + size / 2 - 0.1;
    const delta = to[axis] - from[axis];
    if (delta === 0) {
      if (from[axis] <= min || from[axis] >= max) return false;
    } else {
      const a = (min - from[axis]) / delta;
      const b = (max - from[axis]) / delta;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }
  }
  return low < high;
}

function assertGraph(layout, input, horizontal) {
  assert.deepEqual(layout.cards.map(card => card.person).sort(), input.indis.map(person => person.id).sort());
  assert.equal(new Set(layout.cards.map(card => card.id)).size, input.indis.length);
  assert.equal(new Set(layout.lanes.map(lane => lane.generation)).size, layout.lanes.length);
  const { x, y, width, height } = layout.bounds;
  const inside = (px, py) => {
    assert(Number.isFinite(px) && Number.isFinite(py));
    assert(px >= x - 0.02 && px <= x + width + 0.02, `${px} outside x bounds`);
    assert(py >= y - 0.02 && py <= y + height + 0.02, `${py} outside y bounds`);
  };
  for (const card of layout.cards) {
    inside(card.x - CARD.cardWidth / 2, card.y - CARD.cardHeight / 2);
    inside(card.x + CARD.cardWidth / 2, card.y + CARD.cardHeight / 2);
    const sameGeneration = layout.cards.filter(other => other.generation === card.generation);
    for (const other of sameGeneration)
      assert.equal(horizontal ? card.x : card.y, horizontal ? other.x : other.y);
    for (const other of layout.cards) {
      if (other.id === card.id) continue;
      assert(Math.abs(card.x - other.x) >= CARD.cardWidth ||
        Math.abs(card.y - other.y) >= CARD.cardHeight, `${card.id} overlaps ${other.id}`);
    }
  }
  for (const lane of layout.lanes) {
    inside(lane.x, lane.y);
    inside(lane.x + lane.width, lane.y + lane.height);
    assert.equal(horizontal ? lane.y : lane.x, 0);
    assert.equal(horizontal ? lane.height : lane.width,
      horizontal ? layout.lanes[0].height : layout.lanes[0].width);
  }
  const valid = new Set(input.indis.map(person => person.id));
  for (const fam of input.fams) {
    const parents = [...new Set([fam.husb, fam.wife].filter(id => valid.has(id)))];
    const children = [...new Set((fam.children ?? []).filter(id => valid.has(id)))];
    assert.equal(layout.junctions.filter(j => j.family === fam.id).length,
      parents.length || children.length ? 1 : 0);
    assert.equal(layout.links.filter(link => link.family === fam.id && link.kind === 'spouse').length, parents.length);
    assert.equal(layout.links.filter(link => link.family === fam.id && link.kind === 'child').length, children.length);
  }
  for (const junction of layout.junctions) inside(junction.x, junction.y);
  for (const link of layout.links) {
    assert(link.points.length >= 2);
    link.points.forEach(([px, py]) => inside(px, py));
    const card = layout.cards.find(card => card.person === link.person);
    const endpoint = link.kind === 'spouse' ? link.points[0] : link.points.at(-1);
    const dx = Math.abs(endpoint[0] - card.x);
    const dy = Math.abs(endpoint[1] - card.y);
    assert(Math.abs(dx - CARD.cardWidth / 2) < 1 || Math.abs(dy - CARD.cardHeight / 2) < 1,
      `${link.family} route must attach to ${link.person}'s card boundary`);
  }
}

for (const horizontal of [false, true]) {
  for (const [name, input] of [['supplied', sample], ['generated 200-person', generated]]) {
    test(`${name} graph is continuous, complete, aligned and nonoverlapping (${horizontal})`, async () => {
      const layout = await layoutOverview(input, 'I1', options(horizontal));
      assertGraph(layout, input, horizontal);
      assert.deepEqual([...layout.warnings], []);
      for (const link of layout.links) {
        for (const card of layout.cards.filter(card => card.person !== link.person)) {
          for (let i = 1; i < link.points.length; i++)
            assert(!entersCard(link.points[i - 1], link.points[i], card),
              `${link.family}'s route to ${link.person} intersects ${card.person}`);
        }
      }
    });
  }
  test(`Rosa appears once in generation 2 and her parents in generation 1 (${horizontal})`, async () => {
    const layout = await layoutOverview(sample, 'I1', options(horizontal));
    assert.equal(layout.cards.filter(c => c.person === 'I8').length, 1);
    assert.equal(layout.cards.find(c => c.person === 'I8').generation, 2);
    for (const id of ['I9', 'I10']) assert.equal(layout.cards.find(c => c.person === id).generation, 1);
  });
  test(`crowded generations expand without wrapping or duplicating lanes (${horizontal})`, async () => {
    const build = count => {
      const kids = Array.from({ length: count }, (_, i) => `kid${i}`);
      return data(['p', 'q', ...kids], [family('f', ['p', 'q'], kids)]);
    };
    const small = await layoutOverview(build(3), 'p', options(horizontal));
    const largeInput = build(60);
    const large = await layoutOverview(largeInput, 'p', options(horizontal));
    assertGraph(large, largeInput, horizontal);
    assert.equal(large.lanes.length, 2);
    assert((horizontal ? large.bounds.height : large.bounds.width) >
      (horizontal ? small.bounds.height : small.bounds.width) * 5);
    const kids = large.cards.filter(c => c.generation === 1).sort((a, b) => horizontal ? a.y - b.y : a.x - b.x);
    for (let i = 1; i < kids.length; i++)
      assert((horizontal ? kids[i].y - kids[i - 1].y : kids[i].x - kids[i - 1].x) >=
        (horizontal ? CARD.cardHeight : CARD.cardWidth) + COUPLE_GAP - 1);
  });
}

test('layout is deterministic, independent of viewport aspect and does not mutate input', async () => {
  const original = structuredClone(generated);
  const first = await layoutOverview(generated, 'I1', { ...options(), aspect: 0.4 });
  const second = await layoutOverview({
    indis: [...generated.indis].reverse(), fams: [...generated.fams].reverse()
  }, 'I1', { ...options(), aspect: 4 });
  assert.deepEqual(first.cards, second.cards);
  assert.deepEqual(first.links, second.links);
  assert.deepEqual(first.lanes, second.lanes);
  assert.deepEqual(generated, original);
});

test('cross-branch marriages and earlier partnerships attach to one real card per person', async () => {
  const input = data(['a', 'b', 'a1', 'b1', 'old', 'step', 'k'], [
    family('f1', ['a'], ['a1']), family('f2', ['b'], ['b1']),
    family('f3', ['a1', 'b1'], ['k']), family('f0', ['b1', 'old'], ['step'])
  ]);
  assertGraph(await layoutOverview(input, 'a', options()), input, false);
});

test('additional parent families, shared descendants and adopted links are never dropped', async () => {
  const input = data(['a', 'b', 'c', 'd', 'child', 'grandchild'], [
    family('f1', ['a', 'b'], ['child']),
    family('f2', ['c', 'd'], ['child'], { pedigrees: { child: 'ADOPTED' }, status: 'DIV' }),
    family('f3', ['child'], ['grandchild'])
  ]);
  const layout = await layoutOverview(input, 'a', options());
  assertGraph(layout, input, false);
  const adopted = layout.links.find(link => link.family === 'f2' && link.kind === 'child');
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.status, 'DIV');
});

test('unrelated families and isolated people share global bands without invented links', async () => {
  const input = data(['a', 'b', 'c', 'd', 'isolated'], [
    family('f1', ['a'], ['b']), family('f2', ['c'], ['d'])
  ]);
  const layout = await layoutOverview(input, 'a', options());
  assertGraph(layout, input, false);
  assert.equal(layout.lanes.length, 2);
  for (const id of ['a', 'c', 'isolated']) assert.equal(layout.cards.find(c => c.person === id).generation, 0);
  assert.equal(layout.links.length, 4);
});

test('multiple marriages, childless families and single parents remain complete', async () => {
  const input = data(['p', 'q', 'r', 's', 'a', 'b'], [
    family('f1', ['p', 'q'], ['a']), family('f2', ['p', 'r'], ['b']),
    family('f3', ['p', 's'], []), family('f4', ['a'], [])
  ]);
  assertGraph(await layoutOverview(input, 'p', options()), input, false);
});

test('cycles and conflicting ancestry preserve people and relationships and warn', async () => {
  for (const input of [
    data(['a', 'b'], [family('f1', ['a'], ['b']), family('f2', ['b'], ['a'])]),
    data(['a', 'b', 'c'], [family('f1', ['a'], ['b', 'c']), family('f2', ['b'], ['c'])])
  ]) {
    const layout = await layoutOverview(input, 'a', options());
    assertGraph(layout, input, false);
    assert(layout.warnings.size > 0);
  }
});

test('empty data, missing references, parentless families and a single person are handled', async () => {
  for (const input of [
    data([], []), data(['x'], []),
    data(['x', 'y'], [family('f', ['missing'], ['x', 'missing', 'y'])])
  ]) assertGraph(await layoutOverview(input, null, options()), input, false);
});

test('a parentless family junction precedes its children instead of sharing their band', async () => {
  const layout = await layoutOverview(data(['x', 'y'], [family('f', [], ['x', 'y'])]), 'x', options());
  assert(layout.junctions[0].y < Math.min(...layout.cards.map(card => card.y - card.height / 2)));
});

test('siblings with unknown parents share the generation established by another family', async () => {
  const input = data(['a', 'x', 'y'], [family('f1', ['a'], ['x']), family('f2', [], ['x', 'y'])]);
  const layout = await layoutOverview(input, 'a', options());
  assert.equal(layout.cards.find(card => card.person === 'x').generation, 1);
  assert.equal(layout.cards.find(card => card.person === 'y').generation, 1);
  assertGraph(layout, input, false);
});

test('deep ancestry stays in one ordered band per generation', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `p${String(i).padStart(2, '0')}`);
  const input = data(ids, ids.slice(1).map((child, i) => family(`f${i}`, [ids[i]], [child])));
  const layout = await layoutOverview(input, ids[0], options());
  assertGraph(layout, input, false);
  assert.equal(layout.lanes.length, ids.length);
  ids.forEach((id, generation) => assert.equal(layout.cards.find(card => card.person === id).generation, generation));
});

test('signed generation labels remain rooted at the preferred person', async () => {
  const layout = await layoutOverview(data(['g', 'p', 'k'], [
    family('f1', ['g'], ['p']), family('f2', ['p'], ['k'])
  ]), 'p', options());
  assert.deepEqual(layout.lanes.map(l => l.label), ['G+1', 'G0', 'G-1']);
});

test('invalid measured dimensions surface an explicit layout error', async () => {
  await assert.rejects(layoutOverview(data(['x'], []), null, { ...options(), cardWidth: NaN }), /dimensions/);
});

test('engine initialization failure is explicit and can be retried', async () => {
  const mocked = join(directory, 'initialization.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../ClientSrc/tree-overview-layout.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', outfile: mocked,
    plugins: [{
      name: 'engine-initialization',
      setup(builder) {
        builder.onResolve({ filter: /^@viz-js\/viz$/ }, () => ({ path: 'viz', namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
          let attempts = 0;
          export async function instance() {
            if (++attempts === 1) throw new Error('WASM initialization failed');
            return { renderJSON: () => ({
              bb: '0,0,130,100', objects: [{ name: 'p0', pos: '65,50' }], edges: []
            }) };
          }
        ` }));
      }
    }]
  });
  const { layoutOverview: layout } = await import(pathToFileURL(mocked).href);
  await assert.rejects(layout(data(['x'], []), null, options()), /WASM initialization failed/);
  assert.equal((await layout(data(['x'], []), null, options())).cards.length, 1);
});
