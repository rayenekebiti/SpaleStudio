import type { Terminal } from '@xterm/xterm';

export function prepareTerminalDisposal(term: Terminal): void {
  const viewport = (term as unknown as { _core?: { viewport?: {
    syncScrollArea?: (...args: unknown[]) => void;
    _innerRefresh?: () => void;
  } } })._core?.viewport;
  if (!viewport) return;
  if (typeof viewport.syncScrollArea === 'function') viewport.syncScrollArea = () => {};
  if (typeof viewport._innerRefresh === 'function') viewport._innerRefresh = () => {};
}
