export const EXPLORER_WIDTH_KEY = 'spale.explorer.width';
export const EXPLORER_PINNED_KEY = 'spale.explorer.pinned';

export const EXPLORER_MIN_WIDTH = 200;
export const EXPLORER_MAX_WIDTH = 800;
export const EXPLORER_DEFAULT_WIDTH = 260;
export const EXPLORER_FLOOR_WIDTH = 140;
export const EXPLORER_RESERVE_WIDTH = 240;
export const EXPLORER_AUTO_COLLAPSE_BELOW = EXPLORER_MIN_WIDTH + EXPLORER_RESERVE_WIDTH;
export const EXPLORER_RAIL_WIDTH = 28;
export const EXPLORER_SLIDE_MS = 160;

export function clampExplorerWidth(px: number): number {
  if (!Number.isFinite(px)) return EXPLORER_DEFAULT_WIDTH;
  return Math.round(Math.max(EXPLORER_MIN_WIDTH, Math.min(EXPLORER_MAX_WIDTH, px)));
}

export function renderedExplorerWidth(stored: number, hostWidth: number): number {
  const ceiling = Math.max(EXPLORER_FLOOR_WIDTH, Math.min(EXPLORER_MAX_WIDTH, hostWidth - EXPLORER_RESERVE_WIDTH));
  return Math.round(Math.min(clampExplorerWidth(stored), ceiling));
}

export function loadExplorerWidth(): number {
  try {
    const raw = localStorage.getItem(EXPLORER_WIDTH_KEY);
    if (raw === null) return EXPLORER_DEFAULT_WIDTH;
    return clampExplorerWidth(Number(raw));
  } catch {
    return EXPLORER_DEFAULT_WIDTH;
  }
}

export function saveExplorerWidth(px: number): void {
  try { localStorage.setItem(EXPLORER_WIDTH_KEY, String(clampExplorerWidth(px))); } catch { }
}

export function isExplorerPinned(): boolean {
  try { return localStorage.getItem(EXPLORER_PINNED_KEY) !== null; } catch { return false; }
}

export function pinExplorer(open: boolean): void {
  try { localStorage.setItem(EXPLORER_PINNED_KEY, open ? 'true' : 'false'); } catch { }
}


let dockWidth = Number.POSITIVE_INFINITY;
let manualToggled = false;
let openRequestedAt = 0;

export function reportDockWidth(px: number): void {
  dockWidth = px;
}

export function isDockNarrow(): boolean {
  return dockWidth < EXPLORER_AUTO_COLLAPSE_BELOW;
}

export function noteManualExplorerToggle(nowOpen: boolean): void {
  manualToggled = true;
  if (isDockNarrow()) pinExplorer(nowOpen);
  if (nowOpen) openRequestedAt = Date.now();
}

export function hasManualToggleThisSession(): boolean {
  return manualToggled;
}

export function consumeExplorerOpenRequest(): boolean {
  const fresh = openRequestedAt > 0 && Date.now() - openRequestedAt < 1000;
  openRequestedAt = 0;
  return fresh;
}

export interface ExplorerAnimator {
  close: () => Promise<void>;
}

let animator: ExplorerAnimator | null = null;

export function setExplorerAnimator(next: ExplorerAnimator | null): void {
  animator = next;
}

export function getExplorerAnimator(): ExplorerAnimator | null {
  return animator;
}

export function prefersReducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
