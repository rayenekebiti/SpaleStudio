import { flushSync } from 'react-dom';
import { motionIsReduced } from './workspace-close-motion';

// How the Space moves between a grid of tiles and one chat. The change itself is heavy: tiles leave the grid,
// the dock lays itself out again, terminals are built or fitted. Anything animated on top of that work is seen
// stuttering over a half-built screen, so the two states are handed to the browser as pictures instead: it holds
// the old one while the new one is built, then blends them on the compositor (a view transition). On the way
// the tile one was working in grows into the chat, and on the way back the chat shrinks into that tile.

let gatheredAt = -Infinity;
export const noteGathering = (): void => { gatheredAt = performance.now(); };
/** Only for a Space that could not be blended: there the tabs still rise into place on their own. */
export const justGathered = (): boolean => performance.now() - gatheredAt < 700;

export type StageMove = 'gather' | 'spread';
const STAGE_NAME = 'space-stage';
const HERO_NAME = 'space-hero';
const TILE_NAME = 'space-tile-';
const SETTLE_TRIES = 16;
const MAX_TILES = 24;

interface Transition { finished: Promise<unknown>; skipTransition: () => void }
type Start = (update: () => Promise<void> | void) => Transition;

let pending: (() => void) | null = null;
let current: Transition | null = null;
let tidyCurrent: (() => void) | null = null;

const quoted = (id: string): string => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&'));
const stageElement = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-space-stage]');
const deckElement = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-chat-deck]:not(.cdk--empty)');
const pictured = (element: HTMLElement | null): HTMLElement | null => {
  if (!element) return null;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? element : null;
};
/** A session's tile as it stands in the grid: not the copy of it among the chat tabs, nor one kept unseen. */
export function tileElement(sessionId: string): HTMLElement | null {
  for (const panel of document.querySelectorAll<HTMLElement>(`.terminal-panel[data-session-id="${quoted(sessionId)}"]`)) {
    if (!panel.closest('[data-chat-deck]') && pictured(panel)) return panel;
  }
  return null;
}
const named = (element: HTMLElement | null, name: string): void => { element?.style.setProperty('view-transition-name', name); };
const unnamed = (element: HTMLElement | null): void => { element?.style.removeProperty('view-transition-name'); };
const pause = (): Promise<void> => new Promise((resolve) => { window.setTimeout(resolve, 0); });
/** The tiles standing in the grid now, by session. */
function gridTiles(stage: HTMLElement): Map<string, HTMLElement> {
  const tiles = new Map<string, HTMLElement>();
  for (const panel of stage.querySelectorAll<HTMLElement>('.terminal-panel[data-session-id]')) {
    const id = panel.dataset.sessionId;
    if (id && !tiles.has(id) && !panel.closest('[data-chat-deck]') && pictured(panel)) tiles.set(id, panel);
  }
  return tiles;
}

/**
 * The change of a move that has been asked for and not yet made: it waits one frame for the old picture to be
 * taken. Whatever reads or changes the tabs next calls this first, so it never works from the state before it.
 */
export function settleStageMotion(): void {
  const apply = pending;
  pending = null;
  apply?.();
}

/**
 * Makes `change` (tiles into the chat, or back out) as one blended move of the Space. `heroId` is the session
 * whose tile grows into the chat, or that the chat shrinks back into; `leaving` are the sessions whose tiles the
 * change takes out of the grid. A tile that stays is pictured on its own, so it slides to its new place instead
 * of fading out there and in here. Where the browser cannot blend, motion is reduced, or the Space is not on
 * screen, the change is simply made.
 */
export function stageMotion(move: StageMove, heroId: string | null, change: () => void, leaving: readonly string[] = []): void {
  settleStageMotion();
  const start = (document as unknown as { startViewTransition?: Start }).startViewTransition;
  const stage = pictured(stageElement());
  if (!stage || typeof start !== 'function' || motionIsReduced() || document.visibilityState === 'hidden') {
    if (move === 'gather') noteGathering();
    change();
    return;
  }
  // A move still on its way is cut short and its names taken off before this one puts its own on.
  current?.skipTransition();
  tidyCurrent?.();
  current = null;
  tidyCurrent = null;
  const root = document.documentElement;
  const before = move === 'gather' ? (heroId ? tileElement(heroId) : null) : pictured(deckElement());
  let after: HTMLElement | null = null;
  const gone = new Set(leaving);
  const staying = [...gridTiles(stage)].filter(([id]) => id !== heroId && !gone.has(id)).slice(0, MAX_TILES);
  const arrived: HTMLElement[] = [];
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    if (pending === apply) pending = null;
    flushSync(change);
  };
  const target = () => (move === 'gather' ? pictured(deckElement()) : heroId ? tileElement(heroId) : null);
  const tidy = () => {
    root.removeAttribute('data-stage-motion');
    for (const element of [stage, before, after, ...staying.map(([, tile]) => tile), ...arrived]) unnamed(element);
  };

  pending = apply;
  root.setAttribute('data-stage-motion', move);
  named(stage, STAGE_NAME);
  named(before, HERO_NAME);
  staying.forEach(([, tile], index) => named(tile, TILE_NAME + index));
  let transition: Transition;
  try {
    transition = start.call(document, async () => {
      apply();
      // The grid is rearranged by an effect after the sessions change, and the dock draws again after that.
      for (let tries = 0; tries < SETTLE_TRIES && !target(); tries++) await pause();
      await pause();
      unnamed(before);
      // With nothing to grow out of, what arrives is left in the picture of the Space and comes in with it.
      after = before ? target() : null;
      named(after, HERO_NAME);
      // A tile that stayed may have been built again: the name goes to the one that stands in the grid now.
      staying.forEach(([id, was], index) => {
        const now = tileElement(id);
        if (now === was) return;
        unnamed(was);
        if (now && now !== after) { named(now, TILE_NAME + index); arrived.push(now); }
      });
    });
  } catch {
    tidy();
    apply();
    return;
  }
  current = transition;
  tidyCurrent = tidy;
  const done = () => { if (current === transition) { current = null; tidyCurrent = null; tidy(); } };
  transition.finished.then(done, done);
}
