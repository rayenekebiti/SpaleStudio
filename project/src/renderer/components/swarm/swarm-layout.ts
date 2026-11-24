import type { SwarmRole } from '../../lib/swarm/types';
import { isPairRoster } from '../../lib/swarm/types';
import { fitInto, project } from './board-fit';
import type { Bounds, FitOptions, FitTarget, Room } from './board-fit';

export interface Box { x: number; y: number; w: number; h: number }

export interface LayoutAgent { label: string; role: SwarmRole }

export interface LayoutRoom {
  width: number;
  height: number;
  centerX: number;
  top: number;
}

export interface LayoutOptions {
  compact?: boolean;
  heightOf?: (label: string) => number | undefined;
  subsOf?: (label: string) => number;
}

export interface BoardTile extends Box {
  label: string;
  role: SwarmRole;
  core: boolean;
  lane: string | null;
  band: number;
  top: boolean;
}

export interface BoardLane extends Box {
  key: string;
  title: string;
  count: number;
}

export interface BoardLink {
  from: string;
  to: string;
  kind: 'bus' | 'facing';
  fromTop?: boolean;
}

export interface BoardLayout {
  tiles: Map<string, BoardTile>;
  lanes: BoardLane[];
  links: BoardLink[];
  busY: number[];
  trunkX: number | null;
  zoom: number;
  bounds: Bounds;
}

export const COLUMN_GAP = 12;
export const TILE_GAP = 6;
export const LANE_HEAD_H = 22;
export const LANE_HEAD_GAP = 4;
export const BUS_DROP = 9;
export const TRUNK_INSET = 12;
export const PAIR_GAP = 40;
export const SUB_H = 28;
export const SUB_GAP = 4;
export const SUB_INDENT = 14;
const SUB_MAX_W = 360;

interface TileSize { minWidth: number; maxWidth: number; tile: number; strip: number }
const STANDARD: TileSize = { minWidth: 260, maxWidth: 720, tile: 84, strip: 58 };
const COMPACT: TileSize = { minWidth: 176, maxWidth: 320, tile: 32, strip: 36 };

const ZOOM_STEPS = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];
const LEAST_FULL_TILE_ZOOM = 0.7;

export const LANE_ORDER: ReadonlyArray<{ key: SwarmRole; title: string }> = [
  { key: 'builder', title: 'Builders' },
  { key: 'scout', title: 'Scouts' },
  { key: 'reviewer', title: 'Reviewers' },
  { key: 'verifier', title: 'Verifiers' },
  { key: 'custom', title: 'Custom' },
];

interface LaneDraft { key: string; title: string; agents: LayoutAgent[]; columns: number }

interface Plan {
  bands: LaneDraft[][];
  wrapped: boolean;
  grid: number;
  tileWidth: number;
  height: number;
  zoom: number;
}

const chunk = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

function lanesOf(workers: LayoutAgent[]): LaneDraft[] {
  const known = new Set<string>(LANE_ORDER.map((l) => l.key));
  return LANE_ORDER.map((lane) => ({
    key: lane.key,
    title: lane.title,
    columns: 1,
    agents: workers.filter((a) => (known.has(a.role) ? a.role === lane.key : lane.key === 'custom')),
  })).filter((lane) => lane.agents.length > 0);
}

function stackHeight(lane: LaneDraft, block: (a: LayoutAgent) => number): number {
  const columns = new Array<number>(lane.columns).fill(0);
  lane.agents.forEach((a, i) => { columns[i % lane.columns] += block(a) + TILE_GAP; });
  return Math.max(...columns) - TILE_GAP;
}

function bandsHeight(bands: LaneDraft[][], block: (a: LayoutAgent) => number, stripsHeight: number): number {
  let height = stripsHeight + (stripsHeight === 0 && bands.flat().length > 1 ? BUS_DROP : 0);
  bands.forEach((band, i) => {
    if (i > 0 || stripsHeight > 0) height += BUS_DROP * 2;
    height += LANE_HEAD_H + LANE_HEAD_GAP + Math.max(...band.map((lane) => stackHeight(lane, block)));
  });
  return height;
}

function arrange(
  lanes: LaneDraft[], perBand: number, width: number, height: number, size: TileSize,
  block: (a: LayoutAgent) => number, stripsHeight: number, zoom: number,
): Plan | null {
  const wrapped = perBand < lanes.length;
  const usable = width - (wrapped ? TRUNK_INSET : 0);
  const room = Math.max(1, Math.floor((usable + COLUMN_GAP) / (size.minWidth + COLUMN_GAP)));
  if (perBand > room) return null;
  const bands = chunk(lanes.map((lane) => ({ ...lane })), perBand);
  const columnsIn = (band: LaneDraft[]) => band.reduce((sum, lane) => sum + lane.columns, 0);
  const grid = () => Math.max(...bands.map(columnsIn));
  const tileWidth = () => (usable - (grid() - 1) * COLUMN_GAP) / grid();
  const spread = (): boolean => {
    let pick: LaneDraft | null = null;
    let rows = 0;
    for (const band of bands) {
      if (columnsIn(band) >= room) continue;
      for (const lane of band) {
        if (lane.columns >= lane.agents.length) continue;
        const r = Math.ceil(lane.agents.length / lane.columns);
        if (r > rows) { rows = r; pick = lane; }
      }
    }
    if (!pick) return false;
    pick.columns += 1;
    return true;
  };
  while (tileWidth() > size.maxWidth && spread()) { }
  while (bandsHeight(bands, block, stripsHeight) > height && spread()) { }
  return {
    bands, wrapped, grid: grid(), zoom,
    tileWidth: Math.max(1, Math.floor(Math.min(size.maxWidth, tileWidth()))),
    height: bandsHeight(bands, block, stripsHeight),
  };
}

function stripRows(cores: LayoutAgent[], width: number, size: TileSize): LayoutAgent[][] {
  if (cores.length === 0) return [];
  const fits = Math.floor((width + COLUMN_GAP) / (size.minWidth + COLUMN_GAP));
  return chunk(cores, Math.max(1, Math.min(cores.length, fits)));
}

function stripsWidth(rows: LayoutAgent[][], roomWidth: number, size: TileSize): number {
  const widest = Math.max(0, ...rows.map((row) => row.length));
  return Math.min(roomWidth, widest * size.minWidth + Math.max(0, widest - 1) * COLUMN_GAP);
}

function choosePlan(
  lanes: LaneDraft[], cores: LayoutAgent[], room: LayoutRoom, size: TileSize,
  block: (a: LayoutAgent) => number, stripBlock: (a: LayoutAgent) => number,
): Plan {
  let last: Plan | null = null;
  for (const zoom of ZOOM_STEPS) {
    const width = room.width / zoom;
    const height = room.height / zoom;
    const stripsHeight = stripRows(cores, width, size)
      .reduce((sum, row, i) => sum + (i > 0 ? COLUMN_GAP : 0) + Math.max(...row.map(stripBlock)), 0);
    let best: Plan | null = null;
    for (let perBand = lanes.length; perBand >= 1; perBand--) {
      const plan = arrange(lanes, perBand, width, height, size, block, stripsHeight, zoom);
      if (!plan) continue;
      if (plan.height <= height) { best = plan; break; }
      if (!best || plan.height < best.height) best = plan;
    }
    if (best) {
      last = best;
      if (best.height <= height) return best;
    }
  }
  return last as Plan;
}

function boundsOfBoxes(boxes: Box[], fallback: { x: number; y: number }): Bounds {
  if (boxes.length === 0) return { minX: fallback.x, maxX: fallback.x, minY: fallback.y, maxY: fallback.y };
  return {
    minX: Math.min(...boxes.map((b) => b.x)),
    maxX: Math.max(...boxes.map((b) => b.x + b.w)),
    minY: Math.min(fallback.y, ...boxes.map((b) => b.y)),
    maxY: Math.max(...boxes.map((b) => b.y + b.h)),
  };
}

export function inScreenOrder<T extends { label: string }>(agents: readonly T[], layout: Pick<BoardLayout, 'tiles'>): T[] {
  const places = new Map([...layout.tiles.keys()].map((label, i) => [label, i]));
  const place = (agent: T) => places.get(agent.label) ?? places.size;
  return [...agents].sort((a, b) => place(a) - place(b));
}

export function subBox(parent: Box & { core?: boolean }, index: number): Box {
  const room = parent.core ? parent.w / 2 - SUB_INDENT * 2 : parent.w - SUB_INDENT;
  return {
    x: parent.x + SUB_INDENT,
    y: parent.y + parent.h + SUB_GAP + index * (SUB_H + SUB_GAP),
    w: Math.min(SUB_MAX_W, Math.max(1, Math.floor(room))),
    h: SUB_H,
  };
}

function placePair(agents: LayoutAgent[], room: LayoutRoom, size: TileSize, drawn: (a: LayoutAgent) => number, under: (a: LayoutAgent) => number): BoardLayout {
  const [first, second] = [...agents].sort((a, b) => Number(a.role === 'reviewer') - Number(b.role === 'reviewer'));
  const side = room.width >= size.minWidth * 2 + PAIR_GAP;
  const w = Math.floor(Math.min(size.maxWidth, side ? (room.width - PAIR_GAP) / 2 : room.width));
  const width = side ? w * 2 + PAIR_GAP : w;
  const left = room.centerX - width / 2;
  const a: Box = { x: left, y: room.top, w, h: drawn(first) };
  const b: Box = side
    ? { x: left + w + PAIR_GAP, y: room.top, w, h: drawn(second) }
    : { x: left, y: room.top + a.h + under(first) + PAIR_GAP, w, h: drawn(second) };
  const tile = (agent: LayoutAgent, box: Box): BoardTile => ({ ...box, label: agent.label, role: agent.role, core: false, lane: null, band: 0, top: true });
  return {
    tiles: new Map([[first.label, tile(first, a)], [second.label, tile(second, b)]]),
    lanes: [],
    links: [{ from: first.label, to: second.label, kind: 'facing' }],
    busY: [room.top],
    trunkX: null,
    zoom: 1,
    bounds: boundsOfBoxes([{ ...a, h: a.h + under(first) }, { ...b, h: b.h + under(second) }], { x: room.centerX, y: room.top }),
  };
}

export function layoutSwarm(agents: LayoutAgent[], room: LayoutRoom, options: LayoutOptions = {}): BoardLayout {
  const size = options.compact ? COMPACT : STANDARD;
  const measured = (a: LayoutAgent) => { const h = options.heightOf?.(a.label); return h !== undefined && h > 0 ? h : undefined; };
  const under = (a: LayoutAgent) => Math.max(0, options.subsOf?.(a.label) ?? 0) * (SUB_H + SUB_GAP);
  const tileHeight = (a: LayoutAgent) => measured(a) ?? size.tile;
  const stripHeight = (a: LayoutAgent) => measured(a) ?? size.strip;
  if (isPairRoster(agents)) return placePair(agents, room, size, tileHeight, under);

  const cores = agents.filter((a) => a.role === 'coordinator');
  const lanes = lanesOf(agents.filter((a) => a.role !== 'coordinator'));
  const plan = lanes.length > 0
    ? choosePlan(lanes, cores, room, size, () => size.tile, () => size.strip)
    : null;
  const inset = plan?.wrapped ? TRUNK_INSET : 0;
  const rows = stripRows(cores, room.width / (plan?.zoom ?? 1), size);
  const lanesWidth = plan ? plan.grid * plan.tileWidth + (plan.grid - 1) * COLUMN_GAP + inset : 0;
  const width = plan
    ? Math.max(lanesWidth, stripsWidth(rows, room.width / plan.zoom, size))
    : Math.min(room.width, cores.length * size.maxWidth + (cores.length - 1) * COLUMN_GAP);
  const left = room.centerX - width / 2;
  const lanesLeft = room.centerX - lanesWidth / 2;

  const tiles = new Map<string, BoardTile>();
  const lanesOut: BoardLane[] = [];
  const blocks: Box[] = [];
  const busY: number[] = [];
  let y = room.top;

  rows.forEach((row, i) => {
    if (i > 0) y += COLUMN_GAP;
    const w = Math.floor((width - (row.length - 1) * COLUMN_GAP) / row.length);
    let bottom = y;
    row.forEach((a, j) => {
      const box: Box = { x: left + j * (w + COLUMN_GAP), y, w, h: stripHeight(a) };
      tiles.set(a.label, { ...box, label: a.label, role: a.role, core: true, lane: null, band: 0, top: true });
      const block = { ...box, h: box.h + under(a) };
      blocks.push(block);
      bottom = Math.max(bottom, block.y + block.h);
    });
    y = bottom;
  });

  if (rows.length === 0 && lanes.length > 1) y += BUS_DROP;
  plan?.bands.forEach((band, b) => {
    if (b > 0 || rows.length > 0) y += BUS_DROP * 2;
    busY.push(y - BUS_DROP);
    let x = lanesLeft + inset;
    let bottom = y + LANE_HEAD_H;
    for (const lane of band) {
      const w = lane.columns * plan.tileWidth + (lane.columns - 1) * COLUMN_GAP;
      const head: BoardLane = { x, y, w, h: LANE_HEAD_H, key: lane.key, title: lane.title, count: lane.agents.length };
      lanesOut.push(head);
      blocks.push(head);
      const columns = new Array<number>(lane.columns).fill(y + LANE_HEAD_H + LANE_HEAD_GAP);
      lane.agents.forEach((a, i) => {
        const c = i % lane.columns;
        const box: Box = { x: x + c * (plan.tileWidth + COLUMN_GAP), y: columns[c], w: plan.tileWidth, h: tileHeight(a) };
        tiles.set(a.label, { ...box, label: a.label, role: a.role, core: false, lane: lane.key, band: b, top: i < lane.columns });
        const block = { ...box, h: box.h + under(a) };
        blocks.push(block);
        columns[c] = block.y + block.h + TILE_GAP;
        bottom = Math.max(bottom, block.y + block.h);
      });
      x += w + COLUMN_GAP;
    }
    y = bottom;
  });
  if (busY.length === 0) busY.push(y + BUS_DROP);

  const links: BoardLink[] = [];
  rows.forEach((row, r) => {
    row.slice(1).forEach((a, i) => links.push({ from: row[i].label, to: a.label, kind: 'facing' }));
    if (r > 0) links.push({ from: rows[r - 1][0].label, to: row[0].label, kind: 'facing' });
  });
  const lastRow = (rows[rows.length - 1] ?? []).map((a) => tiles.get(a.label) as BoardTile);
  for (const lane of lanesOut) {
    const cx = lane.x + lane.w / 2;
    if (lastRow.length > 0) {
      const near = lastRow.reduce((a, b) => (Math.abs(b.x + b.w / 2 - cx) < Math.abs(a.x + a.w / 2 - cx) ? b : a));
      links.push({ from: near.label, to: `lane:${lane.key}`, kind: 'bus' });
    } else if (lane !== lanesOut[0]) {
      links.push({ from: `lane:${lanesOut[0].key}`, to: `lane:${lane.key}`, kind: 'bus', fromTop: true });
    }
  }

  return {
    tiles,
    lanes: lanesOut,
    links,
    busY,
    trunkX: plan?.wrapped ? lanesLeft + TRUNK_INSET / 2 : null,
    zoom: plan?.zoom ?? 1,
    bounds: boundsOfBoxes(blocks, { x: room.centerX, y: room.top }),
  };
}


type Point = [number, number];

function pathOf(points: Point[]): string {
  const distinct = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
  const corners = distinct.filter((p, i) => {
    const a = distinct[i - 1]; const b = distinct[i + 1];
    return !a || !b || !((a[0] === p[0] && b[0] === p[0]) || (a[1] === p[1] && b[1] === p[1]));
  });
  return corners.map((p, i) => `${i === 0 ? 'M' : 'L'} ${+p[0].toFixed(2)} ${+p[1].toFixed(2)}`).join(' ');
}

export function busPath(from: Box, to: Box, route: { fromTop?: boolean; firstBus: number; trunkX: number | null }): string {
  const cx = from.x + from.w / 2;
  const tx = to.x + to.w / 2;
  const bus = to.y - BUS_DROP;
  const points: Point[] = [[cx, route.fromTop ? from.y : from.y + from.h]];
  if (route.trunkX !== null && Math.abs(bus - route.firstBus) >= 1) {
    points.push([cx, route.firstBus], [route.trunkX, route.firstBus], [route.trunkX, bus]);
  } else {
    points.push([cx, bus]);
  }
  points.push([tx, bus], [tx, to.y]);
  return pathOf(points);
}

function facingPoints(a: Box, b: Box): Point[] | null {
  const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
  const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
  if (gapX < 0 && gapY < 0) return null;
  if (gapX >= gapY) {
    const right = a.x <= b.x;
    const x1 = right ? a.x + a.w : a.x;
    const x2 = right ? b.x : b.x + b.w;
    const y1 = a.y + a.h / 2;
    const y2 = b.y + b.h / 2;
    const mid = (x1 + x2) / 2;
    return [[x1, y1], [mid, y1], [mid, y2], [x2, y2]];
  }
  const down = a.y <= b.y;
  const y1 = down ? a.y + a.h : a.y;
  const y2 = down ? b.y : b.y + b.h;
  const x1 = a.x + a.w / 2;
  const x2 = b.x + b.w / 2;
  const mid = y2 + (down ? -1 : 1) * Math.min(Math.abs(y2 - y1) / 2, COLUMN_GAP / 2);
  return [[x1, y1], [x1, mid], [x2, mid], [x2, y2]];
}

export function facingPath(a: Box, b: Box): string | null {
  const points = facingPoints(a, b);
  return points && pathOf(points);
}

export function spurPath(parent: Box, sub: Box): string {
  const x = parent.x + SUB_INDENT / 2;
  const y = sub.y + sub.h / 2;
  return pathOf([[x, parent.y + parent.h], [x, y], [sub.x, y]]);
}

export interface MailRoute {
  d: string;
  end: { x: number; y: number };
  length: number;
}

interface StripRuns {
  rows: number[];
  rail: number;
}

function stripRuns(layout: BoardLayout): StripRuns {
  const strips = [...layout.tiles.values()].filter((t) => t.core);
  return {
    rows: [...new Set(strips.map((t) => t.y))].sort((a, b) => a - b),
    rail: Math.min(...strips.map((t) => t.x)) - COLUMN_GAP / 2,
  };
}

const runUnder = (layout: BoardLayout, runs: StripRuns, row: number): number =>
  (row + 1 < runs.rows.length ? runs.rows[row + 1] - COLUMN_GAP / 2 : layout.busY[0]);

function stripToBus(layout: BoardLayout, runs: StripRuns, tile: BoardTile, box: Box): Point[] {
  const cx = box.x + box.w / 2;
  const row = runs.rows.indexOf(tile.y);
  const start: Point = [cx, box.y + box.h];
  if (row === runs.rows.length - 1) return [start, [cx, layout.busY[0]]];
  const run = runUnder(layout, runs, row);
  return [start, [cx, run], [runs.rail, run], [runs.rail, layout.busY[0]]];
}

function stripToStrip(layout: BoardLayout, runs: StripRuns, a: BoardTile, boxA: Box, b: BoardTile, boxB: Box): Point[] | null {
  const rowA = runs.rows.indexOf(a.y);
  const rowB = runs.rows.indexOf(b.y);
  const cx = (box: Box) => box.x + box.w / 2;
  if (rowA === rowB) {
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const between = [...layout.tiles.values()].some((t) => t.core && t.y === a.y && t.x > left && t.x < right);
    if (!between) return facingPoints(boxA, boxB);
    const run = runUnder(layout, runs, rowA);
    return [[cx(boxA), boxA.y + boxA.h], [cx(boxA), run], [cx(boxB), run], [cx(boxB), boxB.y + boxB.h]];
  }
  const down = rowA < rowB;
  const [upper, lower] = down ? [boxA, boxB] : [boxB, boxA];
  const first = runUnder(layout, runs, Math.min(rowA, rowB));
  const last = runUnder(layout, runs, Math.max(rowA, rowB) - 1);
  const points: Point[] = [[cx(upper), upper.y + upper.h], [cx(upper), first]];
  if (first !== last) points.push([runs.rail, first], [runs.rail, last]);
  points.push([cx(lower), last], [cx(lower), lower.y]);
  return down ? points : points.reverse();
}

function mailPoints(layout: BoardLayout, from: string, to: string, boxOf: (label: string) => Box | undefined): Point[] | null {
  const a = layout.tiles.get(from);
  const b = layout.tiles.get(to);
  if (!a || !b) return null;
  const boxA = boxOf(from) ?? a;
  const boxB = boxOf(to) ?? b;
  const runs = stripRuns(layout);
  if (a.core && b.core) return stripToStrip(layout, runs, a, boxA, b, boxB);
  if (layout.lanes.length === 0) return facingPoints(boxA, boxB);
  const side = (tile: BoardTile, box: Box): { port: number; gutter: number } => (tile.x <= layout.bounds.minX + TRUNK_INSET + 0.5
    ? { port: box.x + box.w, gutter: box.x + box.w + COLUMN_GAP / 2 }
    : { port: box.x, gutter: box.x - COLUMN_GAP / 2 });
  if (a.lane !== null && a.lane === b.lane && a.x === b.x) {
    const { port, gutter } = side(a, boxA);
    const y1 = boxA.y + boxA.h / 2;
    const y2 = boxB.y + boxB.h / 2;
    return [[port, y1], [gutter, y1], [gutter, y2], [port, y2]];
  }
  const leg = (tile: BoardTile, box: Box): Point[] => {
    if (tile.core) return stripToBus(layout, runs, tile, box);
    const bus = layout.busY[tile.band] ?? layout.busY[0];
    const cx = box.x + box.w / 2;
    if (tile.top) return [[cx, box.y], [cx, bus]];
    const { port, gutter } = side(tile, box);
    const y = box.y + box.h / 2;
    return [[port, y], [gutter, y], [gutter, bus]];
  };
  const out = leg(a, boxA);
  const back = leg(b, boxB).reverse();
  const busA = out[out.length - 1][1];
  const busB = back[0][1];
  const bridge: Point[] = layout.trunkX !== null && busA !== busB
    ? [[layout.trunkX, busA], [layout.trunkX, busB]]
    : [];
  return [...out, ...bridge, ...back];
}

export function mailRoute(layout: BoardLayout, from: string, to: string, boxOf: (label: string) => Box | undefined): MailRoute | null {
  const points = mailPoints(layout, from, to, boxOf);
  if (!points) return null;
  const [x, y] = points[points.length - 1];
  const length = points.slice(1).reduce((sum, p, i) => sum + Math.abs(p[0] - points[i][0]) + Math.abs(p[1] - points[i][1]), 0);
  return { d: pathOf(points), end: { x, y }, length };
}

export function crowded(agents: LayoutAgent[], room: LayoutRoom): boolean {
  return layoutSwarm(agents, room).zoom < LEAST_FULL_TILE_ZOOM;
}


export function panForZoom(
  cursor: { x: number; y: number }, stage: { width: number; height: number },
  pan: { x: number; y: number }, from: number, to: number,
): { x: number; y: number } {
  const x = cursor.x - stage.width / 2;
  const y = cursor.y - stage.height / 2;
  return { x: x - (x - pan.x) * (to / from), y: y - (y - pan.y) * (to / from) };
}

export function zoomAnchor(
  bounds: Bounds, room: Room, stage: { width: number; height: number }, view: FitTarget, center: number,
): { x: number; y: number } {
  const seen = project(bounds, view, stage, center);
  const left = Math.max(seen.left, room.left);
  const right = Math.min(seen.right, room.right);
  const top = Math.max(seen.top, room.top);
  if (left >= right || top >= Math.min(seen.bottom, room.bottom)) {
    return { x: (room.left + room.right) / 2, y: (room.top + room.bottom) / 2 };
  }
  return { x: (left + right) / 2, y: top };
}

export function fitToTop(bounds: Bounds, room: Room, stage: { width: number; height: number }, options: FitOptions): FitTarget {
  const target = fitInto(bounds, room, stage, options);
  const drawn = (bounds.maxY - bounds.minY + options.padding * 2) * target.scale;
  const slack = room.bottom - room.top - drawn;
  return slack > 0 ? { ...target, y: target.y - slack / 2 } : target;
}
