export type TerminalFault = 'init-failed' | 'renderer-error' | 'renderer-unresponsive' | 'context-lost'
  | 'zero-size' | 'replay-failed' | 'pty-start-failed' | 'paint-timeout';
const faults = new Map<TerminalFault, number>();
export function terminalFault(code: TerminalFault): void {
  const now = performance.now();
  if (now - (faults.get(code) ?? -Infinity) < 30_000) return;
  faults.set(code, now);
  void window.spalestudio.terminalDiagnostics?.('fault', { code }).catch(() => {});
}
