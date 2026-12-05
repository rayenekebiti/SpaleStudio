export const DRAFT_IDLE_MS = 500;
export const DRAFT_MAX_MS = 2000;

export function draftDelay(
  elapsed: number,
  idleMs: number = DRAFT_IDLE_MS,
  maxMs: number = DRAFT_MAX_MS,
): number {
  if (!Number.isFinite(elapsed) || elapsed < 0) return idleMs;
  return Math.max(0, Math.min(idleMs, maxMs - elapsed));
}
