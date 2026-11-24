import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { BOARD_SIZE, ZOOM_MAX, ZOOM_MIN, clampZoom } from './SwarmBoard';
import { boxOnBoard, freeRoom } from './board-room';
import { project } from './board-fit';
import type { FitTarget, Room } from './board-fit';
import { fitToTop, panForZoom, zoomAnchor } from './swarm-layout';
import type { BoardLayout } from './swarm-layout';


export const FIT_PADDING = 12;
export const LEAST_STAGE = 64;
const WHEEL_RATE = [0.002, 0.05, 0.4];
const FIT_RULES = { padding: FIT_PADDING, ceiling: 1, min: ZOOM_MIN, max: ZOOM_MAX, center: BOARD_SIZE / 2 };

const sizeOf = (el: HTMLElement) => ({ width: el.clientWidth, height: el.clientHeight });

export function useBoardCamera(boardRef: RefObject<HTMLDivElement>, boardId: string, layout: BoardLayout, hidden: boolean) {
  const [view, setView] = useState<FitTarget>({ scale: 1, x: 0, y: 0 });
  const [settling, setSettling] = useState(false);
  const latest = useRef(view);
  const byHand = useRef(false);
  const placed = useRef(layout);
  placed.current = layout;

  const show = useCallback((next: FitTarget) => {
    latest.current = next;
    setView((prev) => (prev.scale === next.scale && prev.x === next.x && prev.y === next.y ? prev : next));
  }, []);

  const moveByHand = useCallback((next: FitTarget) => {
    byHand.current = true;
    setSettling(false);
    show(next);
  }, [show]);

  const fit = useCallback((glide: boolean) => {
    const el = boardRef.current;
    if (!el || layout.tiles.size === 0 || el.clientWidth < LEAST_STAGE || el.clientHeight < LEAST_STAGE) return;
    byHand.current = false;
    setSettling(glide);
    show(fitToTop(layout.bounds, freeRoom(el), sizeOf(el), FIT_RULES));
  }, [boardRef, layout, show]);

  const shownBoard = useRef(boardId);
  useLayoutEffect(() => {
    if (shownBoard.current !== boardId) { shownBoard.current = boardId; byHand.current = false; }
    if (!hidden && !byHand.current) fit(false);
  }, [boardId, hidden, fit]);

  const zoomBy = useCallback((factor: number) => {
    const el = boardRef.current;
    if (!el) return;
    const from = latest.current;
    const scale = clampZoom(from.scale * factor);
    if (scale === from.scale) return;
    const stage = sizeOf(el);
    const anchor = zoomAnchor(layout.bounds, freeRoom(el), stage, from, BOARD_SIZE / 2);
    moveByHand({ scale, ...panForZoom(anchor, stage, from, from.scale, scale) });
  }, [boardRef, layout, moveByHand]);

  const natural = useCallback(() => {
    if (boardRef.current) moveByHand({ scale: 1, x: 0, y: 0 });
  }, [boardRef, moveByHand]);
  const panTo = useCallback((p: { x: number; y: number }) => moveByHand({ ...latest.current, ...p }), [moveByHand]);
  const settled = useCallback(() => setSettling(false), []);

  const slideToShow = useCallback((el: HTMLElement, seen: Room) => {
    const room = freeRoom(el);
    const along = (start: number, end: number, roomStart: number, roomEnd: number) => (
      start < roomStart || end - start > roomEnd - roomStart ? roomStart - start : end > roomEnd ? roomEnd - end : 0);
    const x = along(seen.left, seen.right, room.left, room.right);
    const y = along(seen.top, seen.bottom, room.top, room.bottom);
    if (x !== 0 || y !== 0) moveByHand({ ...latest.current, x: latest.current.x + x, y: latest.current.y + y });
  }, [moveByHand]);
  const reveal = useCallback((target: Element) => {
    const el = boardRef.current;
    if (el) slideToShow(el, boxOnBoard(target, el));
  }, [boardRef, slideToShow]);

  const revealTile = useCallback((label: string) => {
    const el = boardRef.current;
    const tile = placed.current.tiles.get(label);
    if (!el || !tile || !byHand.current) return;
    const box = { minX: tile.x, maxX: tile.x + tile.w, minY: tile.y, maxY: tile.y + tile.h };
    slideToShow(el, project(box, latest.current, sizeOf(el), BOARD_SIZE / 2));
  }, [boardRef, slideToShow]);

  useEffect(() => {
    const el = boardRef.current;
    if (!el || hidden) return undefined;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-keeps-wheel]')) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      const from = latest.current;
      const scale = clampZoom(from.scale * Math.exp(-e.deltaY * (WHEEL_RATE[e.deltaMode] ?? WHEEL_RATE[0])));
      if (scale === from.scale) return;
      const cursor = { x: (e.clientX - box.left) * (el.clientWidth / box.width), y: (e.clientY - box.top) * (el.clientHeight / box.height) };
      moveByHand({ scale, ...panForZoom(cursor, sizeOf(el), from, from.scale, scale) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [boardRef, hidden, moveByHand]);

  return { view, settling, settled, fit, zoomBy, natural, panTo, reveal, revealTile };
}
