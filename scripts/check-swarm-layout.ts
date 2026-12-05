import { readFileSync } from 'fs';
import { join } from 'path';
import {
  BUS_DROP, COLUMN_GAP, LANE_ORDER, PAIR_GAP, SUB_GAP, SUB_H, TRUNK_INSET,
  busPath, facingPath, fitToTop, inScreenOrder, layoutSwarm, mailRoute, panForZoom, spurPath, subBox, zoomAnchor,
  type BoardLane, type BoardLayout, type Box, type LayoutAgent, type LayoutRoom, crowded } from '../src/renderer/components/swarm/swarm-layout';
import { project } from '../src/renderer/components/swarm/board-fit';
import { CAPTION_MS, SIGNAL_MAX_AGE_MS, audienceOf, captionOf, circleOf, isNews, runMs, signalsOf } from '../src/renderer/components/swarm/board-signals';
import { ago, elapsed, relativeCwd, shortName } from '../src/renderer/components/swarm/swarm-ui';
import type { SwarmRole } from '../src/renderer/lib/swarm/types';

const STRIP_LEAST = 260;

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS ${name}`); return; }
  failures++;
  console.error(`FAIL ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
}

const room = (width: number, height: number): LayoutRoom => ({ width, height, centerX: 400, top: 100 });
const team = (...roles: SwarmRole[]): LayoutAgent[] => {
  const seen: Record<string, number> = {};
  return roles.map((role) => { seen[role] = (seen[role] ?? 0) + 1; return { role, label: `${role} ${seen[role]}` }; });
};
const many = (role: SwarmRole, n: number): SwarmRole[] => new Array<SwarmRole>(n).fill(role);
const hit = (a: Box, b: Box, slack = 0.01): boolean =>
  a.x < b.x + b.w - slack && a.x + a.w > b.x + slack && a.y < b.y + b.h - slack && a.y + a.h > b.y + slack;
const tileList = (l: BoardLayout): Box[] => [...l.tiles.values()];
const widthOf = (l: BoardLayout): number => l.bounds.maxX - l.bounds.minX;
const columnsOf = (l: BoardLayout, lane: BoardLane): number =>
  new Set([...l.tiles.values()].filter((t) => t.lane === lane.key).map((t) => t.x)).size;
const bandOf = (l: BoardLayout, lane: BoardLane): number =>
  [...new Set(l.lanes.map((x) => x.y))].sort((a, b) => a - b).indexOf(lane.y);
const mailPath = (l: BoardLayout, from: string, to: string): string | null => mailRoute(l, from, to, () => undefined)?.d ?? null;

const pointsOf = (d: string): Array<[number, number]> =>
  [...d.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
const rightAngled = (d: string): boolean => {
  if (/[QCAaqc]/.test(d)) return false;
  const p = pointsOf(d);
  return p.length >= 2 && p.slice(1).every((q, i) => q[0] === p[i][0] || q[1] === p[i][1]);
};
const crosses = (d: string, box: Box): boolean => {
  const p = pointsOf(d);
  for (let i = 1; i < p.length; i++) {
    const [x1, y1] = p[i - 1]; const [x2, y2] = p[i];
    for (let t = 0; t <= 40; t++) {
      const x = x1 + (x2 - x1) * t / 40; const y = y1 + (y2 - y1) * t / 40;
      if (x > box.x + 0.5 && x < box.x + box.w - 0.5 && y > box.y + 0.5 && y < box.y + box.h - 0.5) return true;
    }
  }
  return false;
};

{
  const a = layoutSwarm(team('coordinator', 'builder', 'scout', 'reviewer', 'builder'), room(1460, 760));
  const strip = a.tiles.get('coordinator 1')!;
  check('the Coordinator is a strip across the top of the composition',
    strip.core && strip.w === widthOf(a) && strip.y === 100, strip);
  check('one lane per role group, in board order', a.lanes.map((l) => l.title).join() === 'Builders,Scouts,Reviewers', a.lanes);
  check('each lane counts its agents', a.lanes.map((l) => l.count).join() === '2,1,1', a.lanes);
  check('three lanes on a wide stage take the whole width', widthOf(a) >= 1457, widthOf(a));
  const b1 = a.tiles.get('builder 1')!; const b2 = a.tiles.get('builder 2')!;
  check('two builders stand in one column of their lane, in roster order', b1.x === b2.x && b2.y > b1.y, { b1, b2 });
  check('every tile stands below the strip and its lane head',
    [...a.tiles.values()].filter((t) => !t.core).every((t) => t.y >= strip.y + strip.h && t.y >= a.lanes[0].y + a.lanes[0].h));
  check('the bus joins the strip to every lane and nothing else',
    a.links.length === 3 && a.links.every((k) => k.from === 'coordinator 1' && k.to.startsWith('lane:') && k.kind === 'bus'), a.links);
  check('it sits halfway between the strip and the lane heads',
    a.busY[0] === strip.y + strip.h + BUS_DROP && a.busY[0] === a.lanes[0].y - BUS_DROP, a.busY);
  check('nothing needs the rail while the lanes stand in one band', a.trunkX === null);
}

{
  const roles: SwarmRole[] = ['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom'];
  const all = layoutSwarm(team(...roles), room(1800, 900));
  check('every role is kept: strip plus five lanes', all.tiles.size === 6 && all.lanes.length === 5, all.lanes.map((l) => l.key));
  check('the lanes cover every role but the Coordinator', LANE_ORDER.map((l) => l.key).sort().join() === roles.slice(1).sort().join());
}

{
  const pair = layoutSwarm([{ label: 'R', role: 'reviewer' }, { label: 'B', role: 'builder' }], room(1000, 700));
  const b = pair.tiles.get('B')!; const r = pair.tiles.get('R')!;
  check('a pair stands side by side with the reviewer on the right, however it was typed', b.y === r.y && b.x + b.w + PAIR_GAP === r.x, { b, r });
  check('a pair has no strip, no lanes and one link', pair.lanes.length === 0 && pair.links.length === 1 && pair.links[0].kind === 'facing', pair.links);
  const pairNarrow = layoutSwarm([{ label: 'B', role: 'builder' }, { label: 'R', role: 'reviewer' }], room(360, 700));
  const nb = pairNarrow.tiles.get('B')!; const nr = pairNarrow.tiles.get('R')!;
  check('a pair with no width for two stacks, keeping the link', nb.x === nr.x && nr.y >= nb.y + nb.h + PAIR_GAP - 0.5 && pairNarrow.links.length === 1, { nb, nr });
  const pairCompact = layoutSwarm([{ label: 'B', role: 'builder' }, { label: 'R', role: 'reviewer' }], room(2000, 700), { compact: true });
  const pairStandard = layoutSwarm([{ label: 'B', role: 'builder' }, { label: 'R', role: 'reviewer' }], room(2000, 700));
  check('a compact pair stands closer together', pairCompact.tiles.get('B')!.w < pairStandard.tiles.get('B')!.w);

  const crew = layoutSwarm(team('builder', 'scout', 'reviewer'), room(1200, 700));
  check('no Coordinator: lanes only, no strip', [...crew.tiles.values()].every((t) => !t.core) && crew.lanes.length === 3);
  check('the lanes still share a bus, leaving from the top of the first', crew.links.length === 2 && crew.links.every((k) => k.fromTop && k.from === 'lane:builder'), crew.links);
  check('and it stands inside the composition', crew.busY[0] >= crew.bounds.minY, { bus: crew.busY, bounds: crew.bounds });

  const solo = layoutSwarm(team('builder'), room(1200, 700));
  check('a single agent is one tile, centred, not stretched across the stage',
    solo.tiles.size === 1 && solo.links.length === 0 && solo.tiles.get('builder 1')!.w <= 720 && Math.abs(solo.tiles.get('builder 1')!.x + solo.tiles.get('builder 1')!.w / 2 - 400) <= 0.5, solo.tiles.get('builder 1'));
  const lead = layoutSwarm(team('coordinator'), room(1200, 700));
  check('a lone Coordinator is a strip with nothing to join', lead.tiles.get('coordinator 1')!.core && lead.links.length === 0 && lead.lanes.length === 0);

  const two = layoutSwarm(team('coordinator', 'coordinator', 'builder', 'scout'), room(1400, 700));
  const c1 = two.tiles.get('coordinator 1')!; const c2 = two.tiles.get('coordinator 2')!;
  check('two Coordinators share the strip row and are joined to each other', c1.y === c2.y && c1.x + c1.w < c2.x && two.links.some((k) => k.kind === 'facing' && k.from === c1.label && k.to === c2.label), two.links);
  check('each lane is joined to the nearer Coordinator', two.links.filter((k) => k.kind === 'bus').map((k) => k.from).join() === 'coordinator 1,coordinator 2', two.links);

  const one = layoutSwarm(team('coordinator', ...many('builder', 3)), room(1500, 700));
  check('one lane on a wide stage spreads over columns rather than one long stack',
    columnsOf(one, one.lanes[0]) === 3 && one.lanes.length === 1 && widthOf(one) >= 1490, one.lanes[0]);
  const crowd = layoutSwarm(team('coordinator', ...many('builder', 24)), room(1000, 700));
  check('many agents in one lane take as many columns as the room has', columnsOf(crowd, crowd.lanes[0]) >= 3, crowd.lanes[0]);
  const narrowCrowd = layoutSwarm(team('coordinator', ...many('builder', 24)), room(300, 700));
  check('and with one column in the room they stack and ask for a smaller zoom', narrowCrowd.zoom < 1, narrowCrowd.zoom);
}

{
  const roster = team('coordinator', 'builder', 'scout', 'reviewer', 'builder');
  const widths = [1000, 1500, 2100].map((w) => widthOf(layoutSwarm(roster, room(w, 800))));
  check('wider rooms use more of the width', widths[0] < widths[1] && widths[1] < widths[2], widths);
  const wide = layoutSwarm(roster, room(2400, 900));
  check('a very wide room gives the tallest lane another column before stretching tiles',
    columnsOf(wide, wide.lanes.find((l) => l.key === 'builder')!) === 2, wide.lanes);
  const wrap = layoutSwarm(roster, room(620, 800));
  check('a narrow room wraps the lanes into bands', new Set(wrap.lanes.map((l) => bandOf(wrap, l))).size === 2, wrap.lanes);
  check('with the rail in the gutter it left for it',
    wrap.trunkX !== null && wrap.lanes.every((l) => l.x >= wrap.trunkX! + TRUNK_INSET / 2), { trunk: wrap.trunkX, lanes: wrap.lanes });
  const stack = layoutSwarm(roster, room(300, 900));
  check('a very narrow room stacks every lane', stack.lanes.every((l, i) => i === 0 || (l.x === stack.lanes[0].x && l.y > stack.lanes[i - 1].y)), stack.lanes);
  check('a short room keeps side by side the lanes that fit side by side',
    new Set(layoutSwarm(roster, room(900, 280)).lanes.map((l) => l.y)).size === 1);
  const short = layoutSwarm(team('coordinator', ...many('builder', 9), ...many('scout', 9)), room(1400, 420));
  check('a short room asks for more columns before it asks for a smaller zoom', short.lanes.every((l) => columnsOf(short, l) >= 2), short.lanes);
}

{
  const strips = (l: BoardLayout) => [...l.tiles.values()].filter((t) => t.core);
  const rowsOf = (l: BoardLayout) => new Set(strips(l).map((t) => t.y)).size;
  const drawnHeight = (l: BoardLayout) => l.bounds.maxY - l.bounds.minY;

  const three = layoutSwarm(team(...many('coordinator', 3), 'builder'), room(1400, 760));
  check('three Coordinators and a builder stand on one row in a room that holds them', rowsOf(three) === 1, strips(three));
  check('and no strip is narrower than a strip may be', strips(three).every((t) => t.w >= STRIP_LEAST), strips(three));
  const lone = three.tiles.get('builder 1')!;
  check('the lane stays centred under a row wider than it', Math.abs(lone.x + lone.w / 2 - 400) <= 0.5 && Math.abs(three.lanes[0].x + three.lanes[0].w / 2 - 400) <= 0.5, lone);
  const rowWidth = Math.max(...strips(three).map((t) => t.x + t.w)) - Math.min(...strips(three).map((t) => t.x));
  check('and the composition is as wide as that row', Math.abs(widthOf(three) - rowWidth) <= 3 && three.lanes[0].w < rowWidth, { rowWidth, bounds: three.bounds });

  const short = layoutSwarm(team(...many('coordinator', 6), 'builder'), room(1920, 210));
  check('six Coordinators in a short wide room draw the zoom they report', rowsOf(short) === 1 && drawnHeight(short) * short.zoom <= 210, { rows: rowsOf(short), zoom: short.zoom, drawn: drawnHeight(short) });

  let boards = 0; let rowsWrong = 0; let zoomWrong = 0;
  for (const compact of [false, true]) {
    const least = compact ? 176 : STRIP_LEAST;
    for (const leads of [0, 1, 2, 3, 4, 5, 6]) for (const crew of [1, 2, 3, 8, 12]) {
      for (const [w, h] of [[1920, 210], [1920, 900], [1400, 760], [1100, 500], [800, 600], [480, 640], [2560, 1400]] as const) {
        const l = layoutSwarm(team(...many('coordinator', leads), ...many('builder', crew)), room(w, h), { compact });
        boards++;
        const across = Math.max(1, Math.min(leads, Math.floor((w / l.zoom + COLUMN_GAP) / (least + COLUMN_GAP))));
        if (rowsOf(l) !== Math.ceil(leads / across)) { rowsWrong++; if (rowsWrong < 4) check(`${leads}+${crew} at ${w}x${h}: as few strip rows as the room allows`, false, { rows: rowsOf(l), across, zoom: l.zoom, compact }); }
        if (l.zoom > 0.2 && drawnHeight(l) * l.zoom > h + 0.5) { zoomWrong++; if (zoomWrong < 4) check(`${leads}+${crew} at ${w}x${h}: it fits at the zoom it reports`, false, { zoom: l.zoom, drawn: drawnHeight(l), compact }); }
      }
    }
  }
  check(`on ${boards} boards the strips stand on the rows the plan counted`, rowsWrong === 0, rowsWrong);
  check('and every one of them fits the room at the zoom it reports', zoomWrong === 0, zoomWrong);

  const tight = team(...many('coordinator', 6), ...many('builder', 12));
  const squeezed = layoutSwarm(tight, room(900, 150));
  check('a roster the room shrinks past reading is called crowded', squeezed.zoom < 0.7 && crowded(tight, room(900, 150)), squeezed.zoom);
}

{
  const crew = team('builder', 'scout', 'reviewer');
  const r = (height: number) => room(1200, height);
  const standing = layoutSwarm(crew, r(800));
  const height = standing.bounds.maxY - standing.bounds.minY;
  check('lanes with no strip keep their bus over their heads', standing.lanes[0].y === 100 + BUS_DROP, standing.lanes[0]);
  check('a room exactly that tall holds them at 100%', layoutSwarm(crew, r(height)).zoom === 1, height);
  for (const short of [1, 4, 8]) {
    const tight = layoutSwarm(crew, r(height - short));
    check(`a room ${short}px shorter than that is not called a fit`, tight.zoom < 1 && (tight.bounds.maxY - tight.bounds.minY) * tight.zoom <= height - short + 0.5, { zoom: tight.zoom, bounds: tight.bounds });
  }

  const placed = layoutSwarm(team('coordinator', 'builder', 'scout'), room(1200, 800));
  const boxes: Box[] = [...placed.lanes, ...placed.tiles.values()];
  check('the bounds are the box round everything placed',
    placed.bounds.minX === Math.min(...boxes.map((b) => b.x)) && placed.bounds.maxX === Math.max(...boxes.map((b) => b.x + b.w))
    && placed.bounds.minY === Math.min(...boxes.map((b) => b.y)) && placed.bounds.maxY === Math.max(...boxes.map((b) => b.y + b.h)), placed.bounds);
  const empty = layoutSwarm([], room(1200, 800));
  check('no agents, no size: the bounds close on the top of the room',
    empty.bounds.minX === empty.bounds.maxX && empty.bounds.minY === empty.bounds.maxY && empty.bounds.minY === 100, empty.bounds);
}

{
  const across = layoutSwarm(team(...many('coordinator', 3), 'builder'), room(1400, 760));
  const [first, middle, last] = ['coordinator 1', 'coordinator 2', 'coordinator 3'].map((n) => across.tiles.get(n)!);
  check('three Coordinators stand in one row here', first.y === middle.y && middle.y === last.y, [first, middle, last]);
  const near = mailPath(across, 'coordinator 1', 'coordinator 2')!;
  check('neighbours in a row meet across the gap between them', pointsOf(near)[0][1] === first.y + first.h / 2, near);
  const far = mailPath(across, 'coordinator 1', 'coordinator 3')!;
  check('with one between them mail runs under the row', rightAngled(far) && !crosses(far, middle) && pointsOf(far).some((p) => p[1] === across.busY[0]), far);

  const stacked = layoutSwarm(team(...many('coordinator', 4), 'builder'), room(300, 2400));
  const rows = new Set([...stacked.tiles.values()].filter((t) => t.core).map((t) => t.y)).size;
  check('four Coordinators in a narrow room stand one above the other', rows === 4, rows);
  const leftEdge = Math.min(...[...stacked.tiles.values()].filter((t) => t.core).map((t) => t.x));
  const round = mailPath(stacked, 'coordinator 1', 'builder 1')!;
  const between = ['coordinator 2', 'coordinator 3', 'coordinator 4'].map((n) => stacked.tiles.get(n)!);
  check('mail from the top one goes round the rows below it', rightAngled(round) && !between.some((t) => crosses(round, t)) && pointsOf(round).some((p) => p[0] < leftEdge), round);
  const back = mailPath(stacked, 'builder 1', 'coordinator 1')!;
  check('and comes back the same way', back === pointsOf(round).reverse().map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0]} ${p[1]}`).join(' '), { round, back });
  const skip = mailPath(stacked, 'coordinator 1', 'coordinator 3')!;
  check('a row between two Coordinators is gone round as well', rightAngled(skip) && !crosses(skip, stacked.tiles.get('coordinator 2')!), skip);
  const down = mailRoute(stacked, 'coordinator 1', 'coordinator 3', () => undefined)!;
  const landed = stacked.tiles.get('coordinator 3')!;
  check('and lands on the top of the addressee', down.end.y === landed.y && down.end.x === landed.x + landed.w / 2, down.end);
}

{
  const roster = team('coordinator', 'builder', 'builder', 'scout');
  const quiet = layoutSwarm(roster, room(1200, 800));
  const tall = layoutSwarm(roster, room(1200, 800), { heightOf: (l) => (l === 'builder 1' ? 160 : undefined) });
  check('a taller tile moves the one under it down by what it grew', tall.tiles.get('builder 2')!.y - quiet.tiles.get('builder 2')!.y === 160 - quiet.tiles.get('builder 1')!.h, { quiet: quiet.tiles.get('builder 2'), tall: tall.tiles.get('builder 2') });
  check('and leaves the lanes where they were', tall.lanes.every((l, i) => l.x === quiet.lanes[i].x && columnsOf(tall, l) === columnsOf(quiet, quiet.lanes[i]) && l.y === quiet.lanes[i].y));
  const taller = layoutSwarm(roster, room(1200, 800), { heightOf: (l) => (l === 'coordinator 1' ? 120 : undefined) });
  check('a taller strip takes the lanes down with it', taller.lanes[0].y - quiet.lanes[0].y === 120 - quiet.tiles.get('coordinator 1')!.h);
  check('a tile that measures nothing keeps its nominal height', layoutSwarm(roster, room(1200, 800), { heightOf: () => 0 }).tiles.get('builder 1')!.h === quiet.tiles.get('builder 1')!.h);
}

{
  const roster = team('coordinator', 'builder', 'builder');
  const plain = layoutSwarm(roster, room(700, 800));
  const withSubs = layoutSwarm(roster, room(700, 800), { subsOf: (l) => (l === 'builder 1' ? 2 : 0) });
  const parent = withSubs.tiles.get('builder 1')!;
  const first = subBox(parent, 0); const second = subBox(parent, 1);
  check('a sub-agent stands directly under its parent', first.y === parent.y + parent.h + SUB_GAP && first.x > parent.x && first.x + first.w <= parent.x + parent.w, first);
  check('the next one under that', second.y === first.y + SUB_H + SUB_GAP, second);
  check('the tile below makes room for them', withSubs.tiles.get('builder 2')!.y - plain.tiles.get('builder 2')!.y === 2 * (SUB_H + SUB_GAP));
  check('and they are inside the bounds', second.y + second.h <= withSubs.bounds.maxY);
  const spur = spurPath(parent, second);
  check('the spur is square and ends at the sub-agent', rightAngled(spur) && spur.endsWith(`L ${second.x} ${second.y + second.h / 2}`), spur);
  const lead = layoutSwarm(team('coordinator', 'builder'), room(1000, 800), { subsOf: (l) => (l === 'coordinator 1' ? 2 : 0) });
  const strip = lead.tiles.get('coordinator 1')!;
  check('sub-agents under the strip push the lanes down and leave the stem clear',
    lead.lanes[0].y > subBox(strip, 1).y + SUB_H && subBox(strip, 1).x + subBox(strip, 1).w < strip.x + strip.w / 2, { strip, lane: lead.lanes[0] });
}

{
  const roster = team('coordinator', ...many('builder', 3), ...many('scout', 3), ...many('reviewer', 2));
  for (const [w, h] of [[1400, 420], [1600, 400], [1400, 520]] as const) {
    const quiet = layoutSwarm(roster, room(w, h));
    const shape = (l: BoardLayout) => l.lanes.map((lane) => `${lane.x}:${lane.w}:${columnsOf(l, lane)}:${bandOf(l, lane)}`).join();
    const widths = (l: BoardLayout) => [...l.tiles.values()].map((t) => t.w).join();
    for (const subs of [1, 2, 3, 5, 8]) {
      const busy = layoutSwarm(roster, room(w, h), { subsOf: (label) => (label === 'builder 1' ? subs : 0) });
      check(`${subs} sub-agents at ${w}x${h} leave every lane and tile width alone`, shape(busy) === shape(quiet) && widths(busy) === widths(quiet), { quiet: shape(quiet), busy: shape(busy) });
    }
    const busy = layoutSwarm(roster, room(w, h), { subsOf: (label) => (label === 'builder 1' ? 3 : 0) });
    check(`and at ${w}x${h} the bounds still grow to hold them`, busy.bounds.maxY >= quiet.bounds.maxY && subBox(busy.tiles.get('builder 1')!, 2).y + SUB_H <= busy.bounds.maxY);
  }
}

{
  const a = layoutSwarm(team('coordinator', 'builder', 'scout', 'reviewer'), room(1460, 760));
  const strip = a.tiles.get('coordinator 1')!;
  const route = { firstBus: a.busY[0], trunkX: a.trunkX };
  for (const lane of a.lanes) {
    const d = busPath(strip, lane, route);
    const p = pointsOf(d);
    check(`the bus to ${lane.title} is right-angled with square corners`, rightAngled(d), d);
    check(`it leaves the middle of the strip's underside and lands on the middle of the lane head`,
      p[0][0] === strip.x + strip.w / 2 && p[0][1] === strip.y + strip.h && p[p.length - 1][0] === lane.x + lane.w / 2 && p[p.length - 1][1] === lane.y, p);
  }
  const shared = a.lanes.map((lane) => pointsOf(busPath(strip, lane, route)).slice(1, -1).map((q) => q[1]));
  check('all the runs share one line', new Set(shared.flat()).size === 1, shared);

  check('two boxes with air between them join across it', facingPath({ x: 0, y: 0, w: 100, h: 40 }, { x: 160, y: 0, w: 100, h: 40 }) === 'M 100 20 L 160 20');
  check('two boxes at different heights join with a square jog', rightAngled(facingPath({ x: 0, y: 0, w: 100, h: 40 }, { x: 160, y: 30, w: 100, h: 60 })!));
  check('two boxes one over the other join from underside to top', facingPath({ x: 0, y: 0, w: 100, h: 40 }, { x: 0, y: 80, w: 100, h: 40 }) === 'M 50 40 L 50 80');
  check('two boxes that overlap have no route', facingPath({ x: 0, y: 0, w: 100, h: 40 }, { x: 50, y: 20, w: 100, h: 40 }) === null);
}

{
  const rosters: Array<[string, SwarmRole[]]> = [
    ['single builder', ['builder']],
    ['lone coordinator', ['coordinator']],
    ['pair', ['builder', 'reviewer']],
    ['no coordinator', ['builder', 'scout', 'reviewer']],
    ['no coordinator, wrapped', ['builder', 'scout', 'reviewer', 'verifier', 'custom', 'builder']],
    ['one lane', ['coordinator', 'builder', 'builder']],
    ['five', ['coordinator', 'builder', 'reviewer', 'scout', 'builder']],
    ['every role', ['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom']],
    ['two coordinators', ['coordinator', 'coordinator', 'builder', 'scout', 'reviewer']],
    ['three coordinators and one builder', [...many('coordinator', 3), 'builder']],
    ['six coordinators and one builder', [...many('coordinator', 6), 'builder']],
    ['four coordinators and two lanes', [...many('coordinator', 4), 'builder', 'scout']],
    ['nine', ['coordinator', ...many('builder', 3), ...many('reviewer', 3), ...many('scout', 2)]],
    ['fourteen', ['coordinator', ...many('builder', 5), ...many('reviewer', 4), ...many('scout', 4)]],
    ['many in one lane', ['coordinator', ...many('builder', 30)]],
    ['forty', ['coordinator', ...many('builder', 15), ...many('scout', 12), ...many('reviewer', 8), ...many('verifier', 2), ...many('custom', 2)]],
  ];
  const rooms: Array<[number, number]> = [[260, 400], [320, 500], [480, 640], [600, 700], [800, 700], [1000, 640], [1400, 800], [1920, 1000], [2560, 1400]];
  let boards = 0; let wrong = 0; let clipped = 0; let bent = 0; let crossing = 0; let lost = 0;
  const note = (bad: boolean, what: string, detail: unknown) => { if (bad && failures < 6) check(what, false, detail); };
  for (const [name, roles] of rosters) {
    const agents = team(...roles);
    for (const [w, h] of rooms) {
      for (const compact of [false, true]) {
        for (const subs of [0, 2]) {
          const r = room(w, h);
          const l = layoutSwarm(agents, r, {
            compact,
            subsOf: (label) => (label.endsWith(' 1') ? subs : 0),
            heightOf: (label) => (label.endsWith(' 2') ? 130 : undefined),
          });
          boards++;
          const where = `${name} at ${w}x${h}${compact ? ' compact' : ''}${subs ? ' with subs' : ''}`;
          if (l.tiles.size !== agents.length) { lost++; note(true, `${where}: every agent has a tile`, l.tiles.size); }
          const boxes: Box[] = [...l.lanes];
          for (const t of l.tiles.values()) {
            boxes.push(t);
            if (subs && t.label.endsWith(' 1')) boxes.push(subBox(t, 0), subBox(t, 1));
          }
          for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
            if (hit(boxes[i], boxes[j])) { wrong++; note(true, `${where}: nothing overlaps`, [boxes[i], boxes[j]]); }
          }
          for (const b of boxes) {
            if (b.x < l.bounds.minX - 0.01 || b.x + b.w > l.bounds.maxX + 0.01 || b.y < l.bounds.minY - 0.01 || b.y + b.h > l.bounds.maxY + 0.01) { clipped++; note(true, `${where}: the bounds hold everything`, { b, bounds: l.bounds }); }
          }
          if (widthOf(l) > w / l.zoom + 0.5) { clipped++; note(true, `${where}: the composition fits the width it was made for`, { width: widthOf(l), room: w / l.zoom }); }

          const stage = { width: w + 96, height: h + 96 };
          const roomBox = { left: 48, right: 48 + w, top: 48, bottom: 48 + h };
          const fit = fitToTop(l.bounds, { left: 40, right: 56 + w, top: 40, bottom: 56 + h }, stage, { padding: 8, ceiling: 1, min: 0.05, max: 1.8, center: 400 });
          const seen = project(l.bounds, fit, stage, 400);
          if (seen.left < roomBox.left - 8.5 || seen.right > roomBox.right + 8.5 || seen.top < roomBox.top - 8.5 || seen.bottom > roomBox.bottom + 8.5) { clipped++; note(true, `${where}: the fit keeps all of it on the stage`, { seen, roomBox, fit }); }

          const route = { firstBus: l.busY[0], trunkX: l.trunkX };
          const box = (key: string): Box | undefined => (key.startsWith('lane:') ? l.lanes.find((x) => `lane:${x.key}` === key) : l.tiles.get(key));
          for (const link of l.links) {
            const a = box(link.from)!; const b = box(link.to)!;
            const d = link.kind === 'facing' ? facingPath(a, b)! : busPath(a, b, { ...route, fromTop: link.fromTop });
            if (!rightAngled(d)) { bent++; note(true, `${where}: every link is right-angled`, d); }
            const blockers = [...l.tiles.values()].filter((t) => t.label !== link.from && t.label !== link.to);
            if (blockers.some((t) => crosses(d, t))) { crossing++; note(true, `${where}: the bus crosses no tile`, d); }
          }
          const names = [...l.tiles.keys()];
          if (names.length <= 12) {
            for (const from of names) for (const to of names) {
              if (from === to) continue;
              const d = mailPath(l, from, to);
              if (d === null) { lost++; note(true, `${where}: mail has a route`, { from, to }); continue; }
              if (!rightAngled(d)) { bent++; note(true, `${where}: mail is right-angled`, d); }
              const blockers = [...l.tiles.values()].filter((t) => t.label !== from && t.label !== to);
              if (blockers.some((t) => crosses(d, t))) { crossing++; note(true, `${where}: mail crosses no third tile`, { from, to, d }); }
            }
          }
        }
      }
    }
  }
  check(`nothing overlaps on ${boards} boards`, wrong === 0, wrong);
  check('no tile or lane leaves the composition, the width or the stage', clipped === 0, clipped);
  check('every link and every mail route is right-angled', bent === 0, bent);
  check('no bus and no mail route runs across a third tile', crossing === 0, crossing);
  check('every agent has a tile and every pair a route', lost === 0, lost);
}

{
  const l = layoutSwarm(team('coordinator', 'builder'), room(1200, 800));
  const stage = { width: 1248, height: 848 };
  const free = { left: 16, right: 1232, top: 0, bottom: 832 };
  const target = fitToTop(l.bounds, free, stage, { padding: 8, ceiling: 1, min: 0.2, max: 1.8, center: 400 });
  const seen = project(l.bounds, target, stage, 400);
  check('a composition shorter than the room stands at the top of it', Math.abs(seen.top - (free.top + 8)) <= 0.5, seen);
  check('and it is still centred across', Math.abs((seen.left + seen.right) / 2 - (free.left + free.right) / 2) <= 0.5, seen);
  check('the fit does not magnify past 100%', target.scale === 1, target);
  const tall = fitToTop({ minX: 0, maxX: 100, minY: 0, maxY: 3000 }, free, stage, { padding: 8, ceiling: 1, min: 0.2, max: 1.8, center: 400 });
  check('a composition taller than the room scales down', tall.scale < 0.3, tall);
}

{
  const stage = { width: 1484, height: 780 };
  const screen = (world: { x: number; y: number }, pan: { x: number; y: number }, zoom: number) => ({
    x: stage.width / 2 + pan.x + (world.x - 400) * zoom,
    y: stage.height / 2 + pan.y + (world.y - 400) * zoom,
  });
  const world = { x: 523, y: 118 };
  for (const [pan, from, to] of [[{ x: 0, y: 0 }, 1, 1.54], [{ x: -37, y: 92 }, 0.62, 0.41], [{ x: 210, y: -64 }, 1.8, 0.2]] as const) {
    const before = screen(world, pan, from);
    const after = screen(world, panForZoom(before, stage, pan, from, to), to);
    check(`the point under the cursor stays there from ${from} to ${to}`, Math.hypot(after.x - before.x, after.y - before.y) < 1e-6, { before, after });
  }
  check('the same zoom moves nothing', JSON.stringify(panForZoom({ x: 300, y: 200 }, stage, { x: 12, y: -8 }, 1, 1)) === JSON.stringify({ x: 12, y: -8 }));
}

{
  const r = { width: 1468, height: 700, centerX: 400, top: 56 };
  const l = layoutSwarm(team('coordinator', 'builder', 'builder', 'scout', 'reviewer'), r);
  const stage = { width: 1500, height: 780 };
  const free = { left: 8, right: 1492, top: 44, bottom: 660 };
  const rules = { padding: 12, ceiling: 1, min: 0.2, max: 1.8, center: 400 };
  let view = fitToTop(l.bounds, free, stage, rules);
  const fitted = project(l.bounds, view, stage, 400);
  for (let i = 0; i < 8; i++) {
    const scale = Math.round((view.scale + 0.1) * 100) / 100;
    view = { scale, ...panForZoom(zoomAnchor(l.bounds, free, stage, view, 400), stage, view, view.scale, scale) };
  }
  const seen = project(l.bounds, view, stage, 400);
  check('the top of the composition stays where it stood at 180%', Math.abs(seen.top - fitted.top) < 0.5, { seen, fitted });
  check('and it grows evenly to both sides', Math.abs((seen.left + seen.right) / 2 - (fitted.left + fitted.right) / 2) < 0.5, { seen, fitted });
  const out = { left: 8, right: 1492, top: 44, bottom: 660 };
  const away = zoomAnchor(l.bounds, out, stage, { scale: 1, x: 4000, y: 0 }, 400);
  check('a composition panned off the room holds the middle of the room', away.x === 750 && away.y === 352, away);
  const partly = zoomAnchor(l.bounds, out, stage, { scale: 1, x: 900, y: -200 }, 400);
  check('one partly off holds the part still on show', partly.y === out.top && partly.x > 750, partly);
}

{
  const l = layoutSwarm(team('coordinator', 'builder', 'builder', 'scout', 'reviewer'), room(1200, 800));
  const length = (d: string) => pointsOf(d).slice(1).reduce((sum, p, i, all) => { const q = i === 0 ? pointsOf(d)[0] : all[i - 1]; return sum + Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]); }, 0);
  for (const to of ['builder 1', 'builder 2', 'scout 1', 'reviewer 1']) {
    const route = mailRoute(l, 'coordinator 1', to, () => undefined)!;
    const corners = pointsOf(route.d);
    const [x, y] = corners[corners.length - 1];
    const t = l.tiles.get(to)!;
    const onTop = y === t.y && x >= t.x && x <= t.x + t.w;
    const onSide = (x === t.x || x === t.x + t.w) && y >= t.y && y <= t.y + t.h;
    check(`the route to ${to} ends where it is drawn to`, route.end.x === x && route.end.y === y, { route, corners });
    check('and that is the edge of the tile, not its middle', onTop || onSide, { end: route.end, t });
    check('its length is measured along the corners', Math.abs(route.length - length(route.d)) < 0.5, { route, measured: length(route.d) });
  }
  check('no route to a tile that is not there', mailRoute(l, 'coordinator 1', 'nobody', () => undefined) === null);
}

{
  const l = layoutSwarm(team('coordinator', 'builder', 'builder', 'scout', 'reviewer'), room(1200, 800));
  const way = (from: string, to: string) => mailRoute(l, from, to, () => undefined);
  const direct = signalsOf({ id: 'm', fromAgentLabel: 'coordinator 1', toAgentLabel: 'builder 2', type: 'message' }, 'Take the parser next please and tell me', l.tiles.keys(), way);
  check('mail to one agent is one run with a caption', direct.length === 1 && direct[0].caption !== null, direct);
  check('its time comes from the length of the route', direct[0].ms === runMs(direct[0].route.length), direct[0]);
  check('it says the opening words', captionOf('one two three four five six seven eight') === 'one two three four five six seven…' && captionOf('short one') === 'short one');
  check('a message with no words of its own leaves the name alone on its caption', captionOf('  ') === '' && captionOf('') === '');
  const everyone = signalsOf({ id: 'b', fromAgentLabel: 'coordinator 1', toAgentLabel: '@all', type: 'message' }, 'hello', l.tiles.keys(), way);
  check('mail to everybody is a run to each other agent, with no caption', everyone.length === 4 && everyone.every((s) => s.caption === null && s.ms === runMs(s.route.length)), everyone.length);
  check('each signal has its own key', new Set(everyone.map((s) => s.key)).size === everyone.length);
  check('mail to somebody not on the board sets off nothing', signalsOf({ id: 'x', fromAgentLabel: 'coordinator 1', toAgentLabel: 'nobody', type: 'message' }, 'hello', l.tiles.keys(), way).length === 0);
  check('an escalation is an alarm and a finish is a finish',
    signalsOf({ id: 'e', fromAgentLabel: 'builder 1', toAgentLabel: 'coordinator 1', type: 'escalation' }, 'help', l.tiles.keys(), way)[0].tone === 'alarm'
    && signalsOf({ id: 'd', fromAgentLabel: 'builder 1', toAgentLabel: 'coordinator 1', type: 'worker_done' }, '', l.tiles.keys(), way)[0].tone === 'finish');
  check('a short trip and a long one take different times', runMs(100) < runMs(900), [runMs(100), runMs(900)]);
  check('a long wire does not take proportionally longer', runMs(1600) < runMs(400) * 2, [runMs(400), runMs(1600)]);
  check('no route is too quick to see or too slow to wait for', runMs(0) >= 400 && runMs(4000) <= 3000, [runMs(0), runMs(4000)]);
  check('a caption is over soon after its run arrives', CAPTION_MS > 0 && CAPTION_MS < 3000);
  const roster = ['a', 'b', 'c', 'd'];
  check('mail reaches one agent, or the whole roster but its sender', audienceOf('a', 'b', roster).join() === 'b' && audienceOf('a', '@all', roster).join() === 'b,c,d' && audienceOf('a', '@operator', roster).join() === 'b,c,d' && audienceOf('a', undefined, roster).join() === 'b,c,d');
  check('the focus circle is who an agent wrote to and who wrote to it', [...circleOf('a', [{ fromAgentLabel: 'a', toAgentLabel: 'b' }, { fromAgentLabel: 'c', toAgentLabel: 'a' }, { fromAgentLabel: 'c', toAgentLabel: 'd' }], roster)].sort().join() === 'a,b,c');
  check('and a broadcast of its own brings in everybody', circleOf('a', [{ fromAgentLabel: 'a', toAgentLabel: '@all' }], roster).size === 4);
  check('an agent nobody has written to stands alone', circleOf('a', [], roster).size === 1);
  check('a message from before the board opened is not news', !isNews({ timestamp: 900 }, 1000, 1000));
  check('and neither is one that arrived long after it was sent', !isNews({ timestamp: 2000 }, 1000, 2000 + SIGNAL_MAX_AGE_MS + 1));
  check('one sent just now is', isNews({ timestamp: 2000 }, 1000, 2100));
}

{
  const crowd = team('coordinator', ...many('builder', 12), ...many('scout', 12), ...many('reviewer', 12));
  check('a big roster in a small room asks for small tiles', crowded(crowd, room(900, 500)));
  check('the same roster in a big room keeps full ones', !crowded(crowd, room(2560, 1300)));
  check('a small roster is never crowded in an ordinary window', !crowded(team('coordinator', 'builder', 'scout'), room(1100, 600)));
}

{
  const H = 3_600_000; const D = 24 * H;
  check('an age under a minute is now', ago(0, 59_000) === 'just now');
  check('an age is counted in whole units, never rounded up', ago(0, 60_000) === '1m ago' && ago(0, 119_000) === '1m ago' && ago(0, H - 1000) === '59m ago' && ago(0, H) === '1h ago');
  check('each unit holds until the next reads better', ago(0, 47 * H) === '47h ago' && ago(0, 2 * D) === '2d ago' && ago(0, 13 * D) === '13d ago' && ago(0, 14 * D) === '2w ago' && ago(0, 90 * D) === '3mo ago' && ago(0, 730 * D) === '2y ago');
  check('a time from the future or no time at all reads as now', ago(10_000, 0) === 'just now' && ago(Number.NaN, 0) === 'just now');
  check('a clock reads in seconds, then minutes, then hours', elapsed(0, 12_000) === '12s' && elapsed(0, 302_000) === '5m 02s' && elapsed(0, 5_760_000) === '1h 36m' && elapsed(5000, 0) === '0s');
  check('a folder inside the root is said from the root', relativeCwd('C:\\app\\src\\ui', 'C:/App') === 'src/ui' && relativeCwd('C:/app', 'C:/app') === '.');
  check('a folder that only starts like the root is not inside it', relativeCwd('C:/app-two/src', 'C:/app') === 'src');
  check('no folder, no line', relativeCwd(undefined, 'C:/app') === null && relativeCwd('C:/app', undefined) === null);
  check('a name is the last part of a path, either slash', shortName('C:\\a\\b\\') === 'b' && shortName('a/b.ts') === 'b.ts' && shortName('plain') === 'plain' && shortName('/') === '');
}

{
  const l = layoutSwarm(team('coordinator', 'builder', 'builder', 'scout', 'scout'), room(1200, 800));
  const d = mailPath(l, 'coordinator 1', 'builder 2')!;
  const leftmost = Math.min(...pointsOf(d).map((p) => p[0]));
  check('mail to a tile at the left edge does not run outside the board', leftmost >= l.bounds.minX, { d, bounds: l.bounds });
  const other = mailPath(l, 'coordinator 1', 'scout 2')!;
  check('a tile away from the edge takes the gutter on its left', pointsOf(other).some((p) => p[0] === l.tiles.get('scout 2')!.x - 6), other);
}

{
  const roster = team('coordinator', 'builder', 'scout', 'reviewer', 'builder', 'scout');
  const r = room(1100, 700);
  const a = JSON.stringify([...layoutSwarm(roster, r).tiles.values()]);
  const b = JSON.stringify([...layoutSwarm(roster, r).tiles.values()]);
  check('the same roster in the same room stands in the same place', a === b);
  const placed = layoutSwarm(roster, r);
  const walked = inScreenOrder(roster, placed).map((agent) => agent.label);
  check('the arrows walk the tiles in the order they stand on the screen', walked.join() === [...placed.tiles.keys()].join(), walked);
  check('which is not the order of the roster', walked.join() !== roster.map((agent) => agent.label).join(), walked);
  check('and an agent the layout has not placed yet comes last', inScreenOrder([{ label: 'Not placed' }, ...roster], placed).at(-1)?.label === 'Not placed');
  const source = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'swarm-layout.ts'), 'utf8');
  check('the module reads nothing from the DOM, React or a store', !/from 'react'|document\.|window\.|\/stores\//.test(source));
  const board = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'SwarmBoard.tsx'), 'utf8');
  const ui = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'swarm-ui.ts'), 'utf8');
  check('the board keeps no polar placement of its own', !/arcAngle|\bARC\b|Math\.atan2|Math\.cos|Math\.sin/.test(board));
  check('and swarm-ui keeps no curved routing', !/orthogonalPath|orthogonalMid|layoutPair/.test(ui));
  const styles = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'swarm-styles.css'), 'utf8');
  const base = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles', 'global.css'), 'utf8');
  check('the swarm styles leave letter spacing to the font', !/letter-spacing/.test(styles));
  check('and so does the body of every page', !/letter-spacing/.test(/^body \{[^}]*\}/m.exec(base)?.[0] ?? 'letter-spacing'));
  check('and no heading tracks itself in the base layer', !/^h[1-6] \{[^}]*letter-spacing/m.test(base));
  check('nothing in the swarm styles is a pill', !/border-radius:\s*(?:\d{3,}px|var\(--radius-full)/.test(styles));
  check('and the round status dots stay round', /\.ssb-tile-dot \{[^}]*border-radius: 50%/.test(styles));
}

if (failures) { console.error(`${failures} swarm-layout check(s) failed`); process.exit(1); }
console.log('All swarm-layout checks passed.');
