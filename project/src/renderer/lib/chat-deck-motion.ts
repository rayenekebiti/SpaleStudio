import { motionIsReduced } from './workspace-close-motion';


export const FLY_MS = 300;

let gatheredAt = -Infinity;
export const noteGathering = (): void => { gatheredAt = performance.now(); };
export const justGathered = (): boolean => performance.now() - gatheredAt < 700;
const STAGGER_MS = 34;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const WAIT_FRAMES = 24;

export interface Box { left: number; top: number; width: number; height: number }
const boxOf = (element: Element | null | undefined): Box | null => {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
};
const quoted = (id: string): string => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&'));

export function tileBox(sessionId: string): Box | null {
  const panels = document.querySelectorAll(`.terminal-panel[data-session-id="${quoted(sessionId)}"]`);
  for (const panel of panels) if (!panel.closest('[data-chat-deck]')) return boxOf(panel);
  return null;
}
export function tabBox(sessionId: string): Box | null {
  return boxOf(document.querySelector(`[data-deck-tab="${quoted(sessionId)}"]`));
}

export function boxesOf(ids: readonly string[], where: (id: string) => Box | null): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const id of ids) { const box = where(id); if (box) boxes.set(id, box); }
  return boxes;
}

function ghost(from: Box, to: Box, delay: number): void {
  const element = document.createElement('div');
  element.className = 'cdk-ghost';
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { position: 'fixed', pointerEvents: 'none', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.appendChild(element);
  const move = `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`;
  const animation = element.animate([
    { transform: 'none', opacity: 0, offset: 0 },
    { transform: 'none', opacity: 0.9, offset: 0.12 },
    { transform: move, opacity: 0.9, offset: 0.82 },
    { transform: move, opacity: 0, offset: 1 },
  ], { duration: FLY_MS, delay, easing: EASE, fill: 'both' });
  const done = () => element.remove();
  animation.finished.then(done, done);
}

export function flyTiles(from: ReadonlyMap<string, Box>, to: (id: string) => Box | null): void {
  if (!from.size || motionIsReduced() || typeof document.body.animate !== 'function') return;
  const waiting = [...from.keys()];
  let frames = 0;
  let order = 0;
  const look = () => {
    for (const id of [...waiting]) {
      const target = to(id);
      if (!target) continue;
      waiting.splice(waiting.indexOf(id), 1);
      ghost(from.get(id)!, target, order++ * STAGGER_MS);
    }
    if (waiting.length && ++frames < WAIT_FRAMES) window.requestAnimationFrame(look);
  };
  window.requestAnimationFrame(() => window.requestAnimationFrame(look));
}
