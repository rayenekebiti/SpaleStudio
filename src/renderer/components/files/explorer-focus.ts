export const EXPLORER_FOCUS_EVENT = 'spalestudio:focus-explorer';

const WARM_MS = 1500;

let requestedAt = 0;

export function requestExplorerFocus(): void {
  requestedAt = Date.now();
  window.dispatchEvent(new CustomEvent(EXPLORER_FOCUS_EVENT));
}

export function consumeExplorerFocusRequest(): boolean {
  const warm = requestedAt > 0 && Date.now() - requestedAt < WARM_MS;
  requestedAt = 0;
  return warm;
}
