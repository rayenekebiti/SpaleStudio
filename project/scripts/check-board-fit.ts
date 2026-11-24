import { fitInto, fitsRoom, placePop, project, roomOf, ROOM_MIN } from '../src/renderer/components/swarm/board-fit';
import type { Bounds } from '../src/renderer/components/swarm/board-fit';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS ${name}`); return; }
  failures++;
  console.error(`FAIL ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
}
const near = (a: number, b: number, eps = 0.51) => Math.abs(a - b) <= eps;
const OPTS = { padding: 32, ceiling: 1.15, min: 0.2, max: 1.8, center: 400 };

const boxRound = (cards: Array<{ x: number; y: number; hw: number; hh: number }>): Bounds => ({
  minX: Math.min(...cards.map((c) => c.x - c.hw)), maxX: Math.max(...cards.map((c) => c.x + c.hw)),
  minY: Math.min(...cards.map((c) => c.y - c.hh)), maxY: Math.max(...cards.map((c) => c.y + c.hh)),
});
const five = boxRound([
  { x: 400, y: 400, hw: 150, hh: 78 },
  { x: 146, y: 146, hw: 118, hh: 76 }, { x: 654, y: 146, hw: 118, hh: 76 },
  { x: 712, y: 580, hw: 118, hh: 76 }, { x: 88, y: 580, hw: 118, hh: 76 },
]);

const stage = { width: 1600, height: 800 };
const dock = { top: 690, bottom: 784 };
const viewbar = { top: 750, bottom: 784 };
const r1 = roomOf(stage, [dock, viewbar], 16);
check('the command column cuts a band off the foot, with the margin', r1.bottom === 690 - 16 && r1.top === 0 && r1.left === 16 && r1.right === 1584, r1);
const r2 = roomOf(stage, [dock, { top: 560, bottom: 594 }], 16);
check('a zoom bar that climbed above the column is what the room stops at', r2.bottom === 560 - 16, r2);
const r3 = roomOf(stage, [dock, { top: 300, bottom: 300 }], 16);
check('an overlay with no height reserves nothing', r3.bottom === r1.bottom && r3.top === 0, r3);
const r4 = roomOf(stage, [{ top: 0, bottom: 40 }, dock], 16);
check('an overlay nearer the top cuts from the top', r4.top === 56 && r4.bottom === 674, r4);
const nested = roomOf(stage, [{ top: 100, bottom: 500 }, { top: 200, bottom: 300 }], 16);
check('a band inside another leaves no room inside the outer one', nested.top === 516 && nested.bottom === 800, nested);
const overlapped = roomOf(stage, [{ top: 200, bottom: 300 }, { top: 260, bottom: 400 }], 16);
check('two bands that overlap cover one stretch of the board', overlapped.top === 416 && overlapped.bottom === 800, overlapped);
const r5 = roomOf({ width: 400, height: 200 }, [{ top: 40, bottom: 200 }], 16);
check('a stage the chrome has swallowed still leaves the least room', r5.bottom - r5.top === ROOM_MIN, r5);
const shortStage = { width: 480, height: 266 };
const r6 = roomOf(shortStage, [{ top: 150, bottom: 180 }, { top: 190, bottom: 266 }], 8);
check('two bands low on a short stage leave the room above them, not a room under the composer', r6.top === 0 && r6.bottom === 142, r6);
const r7 = roomOf({ width: 1200, height: 700 }, [{ top: 0, bottom: 36 }, { top: 600, bottom: 684 }], 8);
check('a bar along the top and a column at the foot leave the band between them', r7.top === 44 && r7.bottom === 592, r7);

const t1 = fitInto(five, r1, stage, OPTS);
check('the scale is the tighter axis, floored to a hundredth', t1.scale === 1.03, t1);
const p1 = project(five, t1, stage, 400);
check('the composition is centred in the room, not the stage', near((p1.top + p1.bottom) / 2, (r1.top + r1.bottom) / 2) && near((p1.left + p1.right) / 2, (r1.left + r1.right) / 2), { p1, r1 });
check('and every card is inside the room with its padding', fitsRoom([p1], r1) && p1.bottom <= r1.bottom - 32 * t1.scale + 0.5, { p1, r1 });

const small = { width: 1200, height: 420 };
const rs = roomOf(small, [{ top: 310, bottom: 404 }], 16);
const ts = fitInto(five, rs, small, OPTS);
check('a small window gets a small board, not a cut one: no floor but ZOOM_MIN', ts.scale < 0.7 && ts.scale >= 0.2 && ts.scale === Math.floor(((310 - 16) / (586 + 64)) * 100) / 100, ts);
check('and it is still inside the room', fitsRoom([project(five, ts, small, 400)], rs), project(five, ts, small, 400));

const tiny = fitInto(five, roomOf({ width: 200, height: 120 }, [], 16), { width: 200, height: 120 }, OPTS);
check('ZOOM_MIN is the only floor', tiny.scale === 0.2, tiny);

const three = boxRound([{ x: 400, y: 175, hw: 150, hh: 78 }, { x: 165, y: 619, hw: 118, hh: 76 }, { x: 635, y: 619, hw: 118, hh: 76 }]);
const big = { width: 2400, height: 1300 };
const tb = fitInto(three, roomOf(big, [{ top: 1190, bottom: 1284 }], 16), big, { ...OPTS, ceiling: 1.7 });
check('a small roster on a big stage stops at its ceiling', tb.scale === 1.7, tb);

const room = { left: 16, top: 0, right: 1584, bottom: 674 };
check('cards inside the room fit', fitsRoom([{ left: 100, top: 20, right: 300, bottom: 120 }, { left: 900, top: 500, right: 1100, bottom: 674 }], room));
check('a card under the column does not', !fitsRoom([{ left: 100, top: 20, right: 300, bottom: 120 }, { left: 900, top: 600, right: 1100, bottom: 690 }], room));
check('a card over the top edge does not', !fitsRoom([{ left: 100, top: -3, right: 300, bottom: 120 }], room));
check('slack forgives a pixel or two', fitsRoom([{ left: 100, top: -1, right: 300, bottom: 120 }], room, 2));

const popRoom = { left: 8, top: 44, right: 1492, bottom: 340 };
const popSize = { width: 260, height: 160 };
const inRoom = (tile: { left: number; right: number; top: number; bottom: number }, size: { width: number; height: number }, room: typeof popRoom) => {
  const p = placePop(tile, size, room, 8);
  const height = p.maxHeight ?? size.height;
  const top = (p.above ? tile.top - 8 - height : tile.bottom + 8) + p.shiftY;
  const left = (tile.left + tile.right - size.width) / 2 + p.shiftX;
  return { p, box: { left, right: left + size.width, top, bottom: top + height } };
};
const lowTile = { left: 300, right: 580, top: 244, bottom: 330 };
const highTile = { left: 300, right: 580, top: 50, bottom: 110 };
check('with room under the tile the pop goes there, as it is', (() => { const { p } = inRoom(highTile, popSize, popRoom); return !p.above && p.shiftY === 0 && p.shiftX === 0 && p.maxHeight === null; })());
check('with room only over the tile it goes there, however little the rule had assumed', (() => { const { p, box } = inRoom(lowTile, { width: 260, height: 190 }, popRoom); return p.above && p.shiftY === 0 && fitsRoom([box], popRoom); })());
check('it is the real height that decides, so a short pop stays under a low tile', !placePop({ ...lowTile, top: 100, bottom: 160 }, popSize, popRoom, 8).above);
const middle = { left: 300, right: 580, top: 150, bottom: 230 };
check('with no side that holds it, it takes the roomier one and slides into the room', (() => { const { p, box } = inRoom(middle, { width: 260, height: 240 }, popRoom); return p.shiftY !== 0 && fitsRoom([box], popRoom, 0.01); })());
check('a pop taller than the room is held to the room', (() => { const { p, box } = inRoom(middle, { width: 260, height: 500 }, popRoom); return p.maxHeight === 296 && fitsRoom([box], popRoom, 0.01); })());
check('sideways it moves in from either edge', (() => {
  const left = inRoom({ ...highTile, left: 0, right: 40 }, popSize, popRoom);
  const right = inRoom({ ...highTile, left: 1470, right: 1500 }, popSize, popRoom);
  return left.p.shiftX > 0 && right.p.shiftX < 0 && fitsRoom([left.box, right.box], popRoom, 0.01);
})());
check('a pop wider than the room stands centred in it', (() => { const { p } = inRoom(highTile, { width: 2000, height: 100 }, popRoom); return (440 - 1000 + p.shiftX) === (8 + 1492 - 2000) / 2; })());

if (failures) { console.error(`${failures} board-fit check(s) failed`); process.exit(1); }
console.log('All board-fit checks passed.');
