import { placePop, roomOf } from './board-fit';
import type { Room } from './board-fit';


const ROOM_MARGIN = 8;
const POP_GAP = 8;

const layoutScale = (board: HTMLElement, box: DOMRect): number => (box.height > 0 ? board.clientHeight / box.height : 1);

export function freeRoom(board: HTMLElement): Room {
  const box = board.getBoundingClientRect();
  const toLayout = layoutScale(board, box);
  const overlays: Array<{ top: number; bottom: number }> = [];
  for (const selector of ['.ssv-stagebar', '.ssv-dockbar']) {
    const overlay = board.parentElement?.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
    if (overlay && overlay.height > 0) overlays.push({ top: (overlay.top - box.top) * toLayout, bottom: (overlay.bottom - box.top) * toLayout });
  }
  return roomOf({ width: board.clientWidth, height: board.clientHeight }, overlays, ROOM_MARGIN);
}

function boardCovered(board: HTMLElement): boolean {
  const seat = board.getBoundingClientRect();
  const over = (el: Element | null | undefined): boolean => {
    if (!el) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left < seat.right - 1 && box.right > seat.left + 1;
  };
  const stage = board.parentElement;
  return over(stage?.querySelector('[data-swarm-history-loading]')) || over(stage?.parentElement?.querySelector('.ssd'));
}

export function boardOnScreen(board: HTMLElement): boolean {
  return board.clientWidth > 0 && board.clientHeight > 0 && !boardCovered(board);
}

export function boxOnBoard(el: Element, board: HTMLElement): Room {
  const box = board.getBoundingClientRect();
  const toLayout = layoutScale(board, box);
  const r = el.getBoundingClientRect();
  return { left: (r.left - box.left) * toLayout, right: (r.right - box.left) * toLayout, top: (r.top - box.top) * toLayout, bottom: (r.bottom - box.top) * toLayout };
}

export function standPop(pop: HTMLElement, tile: HTMLElement, board: HTMLElement): void {
  const at = boxOnBoard(tile, board);
  const scale = tile.offsetWidth > 0 ? (at.right - at.left) / tile.offsetWidth : 1;
  pop.style.removeProperty('--pop-room');
  const place = placePop(at, { width: pop.offsetWidth * scale, height: pop.offsetHeight * scale }, freeRoom(board), POP_GAP * scale);
  if (place.above) pop.setAttribute('data-place', 'above'); else pop.removeAttribute('data-place');
  pop.style.setProperty('--pop-shift', `${Math.round(place.shiftX / scale)}px`);
  pop.style.setProperty('--pop-lift', `${Math.round(place.shiftY / scale)}px`);
  if (place.maxHeight !== null) pop.style.setProperty('--pop-room', `${Math.floor(place.maxHeight / scale)}px`);
}
