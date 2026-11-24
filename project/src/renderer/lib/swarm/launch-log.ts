type Jslog = (level: string, message: string) => unknown;

export function launchLog(label: string, elapsedMs: number, message: string): void {
  const log = (globalThis as { spalestudio?: { jslog?: Jslog } }).spalestudio?.jslog;
  if (typeof log !== 'function') return;
  const line = `${label}: +${Math.max(0, Math.round(elapsedMs))} ms ${message}`.replace(/[\r\n]+/g, ' ').slice(0, 600);
  try { void Promise.resolve(log('launch', line)).catch(() => {}); } catch { }
}
