export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }
export interface Room { left: number; top: number; right: number; bottom: number }
export interface FitTarget { scale: number; x: number; y: number }
export interface FitOptions {
  padding: number;
  ceiling: number;
  min: number;
  max: number;
  center: number;
}

export const ROOM_MIN = 72;

export function roomOf(board: { width: number; height: number }, overlays: Iterable<{ top: number; bottom: number }>, margin: number): Room {
  const bands: Array<{ top: number; bottom: number }> = [];
  for (const o of [...overlays].filter((o) => o.bottom > o.top).sort((a, b) => a.top - b.top)) {
    const last = bands[bands.length - 1];
    if (last && o.top <= last.bottom) last.bottom = Math.max(last.bottom, o.bottom);
    else bands.push({ top: o.top, bottom: o.bottom });
  }
  let top = 0;
  let bottom = bands.length > 0 ? bands[0].top - margin : board.height;
  bands.forEach((band, i) => {
    const from = band.bottom + margin;
    const to = i + 1 < bands.length ? bands[i + 1].top - margin : board.height;
    if (to - from > bottom - top) { top = from; bottom = to; }
  });
  if (bottom - top < ROOM_MIN) bottom = top + ROOM_MIN;
  return { left: margin, top, right: Math.max(margin + 1, board.width - margin), bottom };
}

export function fitInto(bounds: Bounds, room: Room, stage: { width: number; height: number }, opts: FitOptions): FitTarget {
  const w = Math.max(1, bounds.maxX - bounds.minX + opts.padding * 2);
  const h = Math.max(1, bounds.maxY - bounds.minY + opts.padding * 2);
  const roomW = Math.max(1, room.right - room.left);
  const roomH = Math.max(1, room.bottom - room.top);
  const raw = Math.min(roomW / w, roomH / h, opts.ceiling);
  const scale = Math.min(opts.max, Math.max(opts.min, Math.floor(raw * 100 + 1e-6) / 100));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    scale,
    x: (room.left + room.right) / 2 - stage.width / 2 - (cx - opts.center) * scale,
    y: (room.top + room.bottom) / 2 - stage.height / 2 - (cy - opts.center) * scale,
  };
}

export function project(bounds: Bounds, target: FitTarget, stage: { width: number; height: number }, center: number): Room {
  const sx = stage.width / 2 + target.x;
  const sy = stage.height / 2 + target.y;
  return {
    left: sx + (bounds.minX - center) * target.scale,
    right: sx + (bounds.maxX - center) * target.scale,
    top: sy + (bounds.minY - center) * target.scale,
    bottom: sy + (bounds.maxY - center) * target.scale,
  };
}

export function fitsRoom(rects: Iterable<Room>, room: Room, slack = 0): boolean {
  for (const r of rects) {
    if (r.left < room.left - slack || r.right > room.right + slack || r.top < room.top - slack || r.bottom > room.bottom + slack) return false;
  }
  return true;
}

export interface PopPlace {
  above: boolean;
  shiftX: number;
  shiftY: number;
  maxHeight: number | null;
}

const clampInto = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, most));

export function placePop(tile: Room, pop: { width: number; height: number }, room: Room, gap: number): PopPlace {
  const roomHeight = Math.max(1, room.bottom - room.top);
  const height = Math.min(pop.height, roomHeight);
  const under = room.bottom - tile.bottom - gap;
  const over = tile.top - room.top - gap;
  const above = height > under && (height <= over || over > under);
  const top = above ? tile.top - gap - height : tile.bottom + gap;
  const left = (tile.left + tile.right - pop.width) / 2;
  const fitsAcross = pop.width <= room.right - room.left;
  const standsAt = fitsAcross ? clampInto(left, room.left, room.right - pop.width) : (room.left + room.right - pop.width) / 2;
  return {
    above,
    shiftX: standsAt - left,
    shiftY: clampInto(top, room.top, room.bottom - height) - top,
    maxHeight: pop.height > roomHeight ? roomHeight : null,
  };
}
