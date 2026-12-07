import type { Graph, Viz } from '@viz-js/viz';
import type { JsonFam, JsonGedcomData, JsonIndi } from 'topola';
import { createTreeLayout, generationIdentifier, type TreeLayout } from './tree3d-layout';

export interface OverviewIndi extends JsonIndi {
  birthYear?: number | null;
  deceased?: boolean | null;
}

export interface OverviewFam extends JsonFam {
  status?: string;
  marriageYear?: number | null;
  pedigrees?: Record<string, string> | null;
}

export interface OverviewOptions {
  cardWidth: number;
  cardHeight: number;
  cardSizes?: ReadonlyMap<string, { width: number; height: number }>;
  horizontal: boolean;
}

export interface OverviewCard {
  id: string;
  person: string;
  x: number;
  y: number;
  width: number;
  height: number;
  generation: number;
}

export interface OverviewJunction {
  family: string;
  x: number;
  y: number;
  status: string;
  hasChildren: boolean;
}

export interface OverviewLink {
  kind: 'spouse' | 'child' | 'connector';
  family: string;
  person: string;
  status: string;
  adopted?: boolean;
  points: [number, number][];
}

export interface OverviewLane {
  generation: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverviewLayout {
  cards: OverviewCard[];
  junctions: OverviewJunction[];
  links: OverviewLink[];
  lanes: OverviewLane[];
  bounds: { x: number; y: number; width: number; height: number };
  warnings: Set<string>;
  base: TreeLayout;
}

export const COUPLE_GAP = 36;
export const LANE_GAP = 88;
export const GUTTER = 72;
export const MARGIN = 40;
const POINTS_PER_INCH = 72;

let engine: Promise<Viz> | undefined;

async function graphviz(): Promise<Viz> {
  engine ??= import('@viz-js/viz').then(module => module.instance());
  try {
    return await engine;
  } catch (error) {
    engine = undefined;
    throw error;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numbers(value: unknown, length: number): number[] {
  if (typeof value !== 'string') throw new Error('Graphviz returned a missing coordinate.');
  const result = value.split(',').map(Number);
  if (result.length !== length || !result.every(Number.isFinite))
    throw new Error('Graphviz returned an invalid coordinate.');
  return result;
}

function generations(
  base: TreeLayout, families: OverviewFam[], warnings: Set<string>
): Map<string, number> {
  const edges = new Map([...base.people.keys()].map(id =>
    [id, [] as { person: string; delta: number }[]]));
  const connect = (a: string, b: string, delta: number) => {
    edges.get(a)!.push({ person: b, delta });
    edges.get(b)!.push({ person: a, delta: -delta });
  };
  for (const family of families) {
    const parents = partners(family, base);
    const children = family.children ?? [];
    if (parents.length === 2) connect(parents[0], parents[1], 0);
    if (parents.length === 0)
      for (const child of children.slice(1)) connect(children[0], child, 0);
    for (const parent of parents)
      for (const child of children) connect(parent, child, 1);
  }
  const result = new Map<string, number>();
  const starts = [...base.people.keys()];
  if (base.rootId) starts.unshift(base.rootId);
  for (const start of starts) {
    if (result.has(start)) continue;
    result.set(start, 0);
    const queue = [start];
    let conflict = false;
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      for (const edge of edges.get(current)!) {
        const next = result.get(current)! + edge.delta;
        if (result.has(edge.person)) {
          if (result.get(edge.person) !== next) conflict = true;
        } else {
          result.set(edge.person, next);
          queue.push(edge.person);
        }
      }
    }
    if (conflict) {
      warnings.add('conflicting-levels');
      // Inconsistent pedigrees cannot satisfy exact steps; retain the shared graph's ancestry order.
      for (const id of queue) result.set(id, base.positions.get(id)!.generation);
    }
  }
  return result;
}

function partners(family: OverviewFam, base: TreeLayout): string[] {
  return [...new Set([family.husb, family.wife]
    .filter((id): id is string => !!id && base.people.has(id)))];
}

function crossesCard(from: [number, number], to: [number, number], card: OverviewCard): boolean {
  let low = 0;
  let high = 1;
  for (const [axis, center, size] of [[0, card.x, card.width], [1, card.y, card.height]] as const) {
    const min = center - size / 2;
    const max = center + size / 2;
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
  return low < high && high > 0 && low < 1;
}

function connectPartners(
  cards: OverviewCard[], junctions: OverviewJunction[], links: OverviewLink[]
): void {
  const cardsByPerson = new Map(cards.map(card => [card.person, card]));
  for (const junction of junctions) {
    const spouses = links.filter(link => link.family === junction.family && link.kind === 'spouse');
    if (spouses.length !== 2) continue;
    const first = cardsByPerson.get(spouses[0].person)!;
    const second = cardsByPerson.get(spouses[1].person)!;
    if (first.y !== second.y) continue;
    const [left, right] = first.x < second.x ? [first, second] : [second, first];
    const start: [number, number] = [left.x + left.width / 2, left.y];
    const end: [number, number] = [right.x - right.width / 2, right.y];
    if (start[0] >= end[0] || cards.some(card => crossesCard(start, end, card))) continue;
    const midpoint: [number, number] = [(start[0] + end[0]) / 2, start[1]];
    let connector: [number, number][] | undefined;
    if (junction.hasChildren) {
      const target: [number, number] = [junction.x, junction.y];
      const candidates: [number, number][][] = [
        [midpoint, [midpoint[0], target[1]], target],
        [midpoint, [target[0], midpoint[1]], target]
      ];
      connector = candidates.find(points => points.slice(1).every((point, index) =>
        !cards.some(card => crossesCard(points[index], point, card))));
      if (!connector) continue;
    }
    for (const spouse of spouses) {
      const card = cardsByPerson.get(spouse.person)!;
      spouse.points = [card === left ? start : end, midpoint];
    }
    if (connector) links.push({
      kind: 'connector', family: junction.family, person: spouses[0].person,
      status: junction.status, points: connector
    });
  }
}

export async function layoutOverview(
  input: JsonGedcomData, rootId: string | null, options: OverviewOptions
): Promise<OverviewLayout> {
  if (![options.cardWidth, options.cardHeight].every(value => Number.isFinite(value) && value >= 0))
    throw new Error('Overview card dimensions must be finite and nonnegative.');
  for (const size of options.cardSizes?.values() ?? []) {
    if (![size.width, size.height].every(value => Number.isFinite(value) && value >= 0))
      throw new Error('Overview card dimensions must be finite and nonnegative.');
  }
  const base = createTreeLayout(input, rootId);
  const warnings = new Set<string>(base.warnings.has('cycle') ? ['cycle'] : []);
  const families: OverviewFam[] = [...input.fams].sort((a, b) => a.id.localeCompare(b.id))
    .map(family => ({
      ...family,
      children: [...new Set((family.children ?? []).filter(id => base.people.has(id)))]
    }));
  const ranks = generations(base, families, warnings);
  const cards: OverviewCard[] = [...base.people.keys()].map(id => ({
    id, person: id, generation: ranks.get(id)!, x: 0, y: 0,
    ...(options.cardSizes?.get(id) ?? { width: options.cardWidth, height: options.cardHeight })
  }));
  const bounds = { x: -MARGIN, y: -MARGIN, width: 2 * MARGIN, height: 2 * MARGIN };
  if (cards.length === 0)
    return { cards, junctions: [], links: [], lanes: [], bounds, warnings, base };

  const depth = options.horizontal ? options.cardWidth : options.cardHeight;
  const nodes = new Map(cards.map((card, index) => [card.person, `p${index}`]));
  const levels = [...new Set(ranks.values())].sort((a, b) => a - b);
  const minLevel = levels[0];
  const maxLevel = levels[levels.length - 1];
  const firstRank = Math.min(minLevel * 2, ...families
    .filter(family => partners(family, base).length === 0 && family.children?.length)
    .map(family => Math.min(...family.children!.map(id => ranks.get(id)!)) * 2 - 1));
  const graph: Graph = {
    directed: true,
    graphAttributes: {
      rankdir: 'TB', newrank: true, splines: 'polyline',
      nodesep: COUPLE_GAP / POINTS_PER_INCH,
      ranksep: LANE_GAP / 2 / POINTS_PER_INCH,
      ordering: 'out', outputorder: 'edgesfirst'
    },
    nodeAttributes: { shape: 'box', fixedsize: true, label: '' },
    edgeAttributes: { dir: 'none' },
    nodes: cards.map(card => ({
      name: nodes.get(card.person)!,
      attributes: {
        width: (options.horizontal ? card.height : card.width) / POINTS_PER_INCH,
        height: (options.horizontal ? card.width : card.height) / POINTS_PER_INCH
      }
    })),
    edges: [], subgraphs: []
  };
  // Invisible half-generation anchors keep every component on the same global ranks.
  for (let level = firstRank; level <= maxLevel * 2 + 1; level++) {
    const anchor = `r${level}`;
    graph.nodes!.push({
      name: anchor,
      attributes: { shape: 'box', width: 0, height: level % 2 === 0 ? depth / POINTS_PER_INCH : 0, style: 'invis' }
    });
    graph.subgraphs!.push({
      name: `rank${level}`, graphAttributes: { rank: 'same' },
      nodes: [{ name: anchor }, ...cards.filter(card => card.generation * 2 === level)
        .map(card => ({ name: nodes.get(card.person)! }))]
    });
    if (level > firstRank)
      graph.edges!.push({ tail: `r${level - 1}`, head: anchor, attributes: { style: 'invis', weight: 100 } });
  }

  const familyNodes = new Map<string, string>();
  const edgeLinks = new Map<string, Omit<OverviewLink, 'points'>>();
  for (const [index, family] of families.entries()) {
    const parents = partners(family, base);
    const children = family.children ?? [];
    if (parents.length === 0 && children.length === 0) continue;
    const name = `f${index}`;
    const familyLevel = parents.length
      ? Math.max(...parents.map(id => ranks.get(id)!)) * 2 + 1
      : Math.min(...children.map(id => ranks.get(id)!)) * 2 - 1;
    familyNodes.set(family.id, name);
    graph.nodes!.push({
      name, attributes: { shape: 'point', width: 0.1, height: 0.1 }
    });
    const rank = graph.subgraphs!.find(group => group.name === `rank${familyLevel}`);
    if (rank) rank.nodes!.push({ name });
    else graph.subgraphs!.push({
      name: `rank${familyLevel}`, graphAttributes: { rank: 'same' }, nodes: [{ name }]
    });
    const status = family.status ?? 'NONE';
    const addEdge = (person: string, kind: 'spouse' | 'child') => {
      const id = `e${edgeLinks.size}`;
      const parent = kind === 'spouse';
      graph.edges!.push({
        tail: parent ? nodes.get(person)! : name,
        head: parent ? name : nodes.get(person)!,
        attributes: {
          id, constraint: parent ? ranks.get(person)! * 2 < familyLevel : familyLevel < ranks.get(person)! * 2,
          weight: parent ? 2 : 1,
          ...(parent ? { headclip: false, tailport: 's' } : { tailclip: false, headport: 'n' })
        }
      });
      edgeLinks.set(id, {
        family: family.id, person, kind, status,
        ...(parent ? {} : { adopted: (family.pedigrees?.[person] ?? 'BIRTH') !== 'BIRTH' })
      });
    };
    for (const parent of parents) addEdge(parent, 'spouse');
    for (const child of children) addEdge(child, 'child');
  }

  const viz = await graphviz();
  const output: unknown = viz.renderJSON(graph);
  if (!record(output) || !Array.isArray(output.objects))
    throw new Error('Graphviz did not return overview nodes.');
  const [, , graphWidth, graphHeight] = numbers(output.bb, 4);
  const positions = new Map<string, [number, number]>();
  for (const item of output.objects) {
    if (record(item) && typeof item.name === 'string' && typeof item.pos === 'string') {
      const [x, y] = numbers(item.pos, 2);
      positions.set(item.name, [x + GUTTER, graphHeight - y]);
    }
  }
  const position = (name: string): [number, number] => {
    const result = positions.get(name);
    if (!result) throw new Error(`Graphviz omitted overview node ${name}.`);
    return result;
  };
  for (const card of cards) [card.x, card.y] = position(nodes.get(card.person)!);
  const junctions: OverviewJunction[] = families.filter(family => familyNodes.has(family.id)).map(family => {
    const [x, y] = position(familyNodes.get(family.id)!);
    return { family: family.id, x, y, status: family.status ?? 'NONE', hasChildren: !!family.children?.length };
  });
  const links: OverviewLink[] = [];
  for (const item of Array.isArray(output.edges) ? output.edges : []) {
    if (!record(item) || typeof item.id !== 'string' || !edgeLinks.has(item.id)) continue;
    if (!Array.isArray(item._draw_)) throw new Error('Graphviz omitted an overview route.');
    const points: [number, number][] = [];
    for (const draw of item._draw_) {
      if (!record(draw) || draw.op !== 'b' || !Array.isArray(draw.points)) continue;
      for (const point of draw.points) {
        if (!Array.isArray(point) || point.length !== 2 ||
          !point.every(value => typeof value === 'number' && Number.isFinite(value)))
          throw new Error('Graphviz returned an invalid overview route.');
        points.push([point[0] + GUTTER, graphHeight - point[1]]);
      }
    }
    if (points.length < 2) throw new Error('Graphviz returned an empty overview route.');
    const link = edgeLinks.get(item.id)!;
    // Graphviz rounds port offsets to whole points; snap the port end onto the card border.
    const card = cards.find(card => card.person === link.person)!;
    const border = card.y + (link.kind === 'spouse' ? 1 : -1) * (options.horizontal ? card.width : card.height) / 2;
    const end = link.kind === 'spouse' ? [0, 1] : [points.length - 1, points.length - 2];
    for (const index of end) if (Math.abs(points[index][1] - border) <= 2) points[index][1] = border;
    links.push({ ...link, points });
  }
  if (links.length !== edgeLinks.size) throw new Error('Graphviz omitted overview relationships.');
  if (!options.horizontal) connectPartners(cards, junctions, links);

  const lanes: OverviewLane[] = levels.map(generation => {
    const card = cards.find(card => card.generation === generation)!;
    return {
      generation, label: generationIdentifier(generation),
      x: 0, y: card.y - depth / 2 - 8,
      width: graphWidth + 2 * GUTTER, height: depth + 16
    };
  });
  const turn = (x: number, y: number): [number, number] => options.horizontal ? [y, x] : [x, y];
  for (const card of cards) [card.x, card.y] = turn(card.x, card.y);
  for (const junction of junctions) [junction.x, junction.y] = turn(junction.x, junction.y);
  for (const link of links) link.points = link.points.map(([x, y]) => turn(x, y));
  for (const lane of lanes) {
    [lane.x, lane.y] = turn(lane.x, lane.y);
    if (options.horizontal) [lane.width, lane.height] = [lane.height, lane.width];
  }
  const width = graphWidth + 2 * GUTTER;
  const height = graphHeight;
  bounds.width += options.horizontal ? height : width;
  bounds.height += options.horizontal ? width : height;
  return { cards, junctions, links, lanes, bounds, warnings, base };
}
