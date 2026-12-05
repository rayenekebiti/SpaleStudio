const SLOW_BRIDGE_MS = 250;
const LOG_TASK_MS = 200;

export type Screen = 'welcome' | 'workspace';

let installed = false;
const inFlight = new Map<string, number>();

export function currentScreen(): Screen {
  if (document.querySelector('.pg-root, .pg-head')) return 'welcome';
  return 'workspace';
}

type Bridge = Record<string, unknown> & { jslog?: (level: string, message: string) => unknown };

const bridgeBag = (): Bridge | undefined => window.spalestudio as unknown as Bridge | undefined;

function shellLog(message: string): void {
  try {
    const bridge = bridgeBag();
    const log = bridge?.jslog;
    if (typeof log === 'function') void Promise.resolve(log('freeze', message)).catch(() => {});
    else console.warn('[freeze] ' + message);
  } catch { }
}

function noteStall(ms: number, source: string): void {
  if (ms < LOG_TASK_MS) return;
  const waiting = [...inFlight.keys()].slice(-4).join(', ');
  shellLog(`${Math.round(ms)} ms ${source} on ${currentScreen()}${waiting ? ` while waiting on ${waiting}` : ''}`);
}

function timeBridge(): void {
  const bridge = bridgeBag();
  if (!bridge) return;
  for (const name of Object.keys(bridge)) {
    const fn = bridge[name];
    if (typeof fn !== 'function' || name === 'jslog' || name.startsWith('on')) continue;
    const original = fn as (...args: unknown[]) => unknown;
    bridge[name] = function timed(this: unknown, ...args: unknown[]) {
      const started = performance.now();
      const key = `${name}#${started.toFixed(0)}`;
      inFlight.set(key.slice(0, 80), started);
      const done = () => {
        inFlight.delete(key.slice(0, 80));
        const took = performance.now() - started;
        if (took >= SLOW_BRIDGE_MS) shellLog(`${Math.round(took)} ms bridge ${name} on ${currentScreen()}`);
      };
      let out: unknown;
      try { out = original.apply(this, args); } catch (error) { done(); throw error; }
      if (out && typeof (out as Promise<unknown>).then === 'function') {
        return (out as Promise<unknown>).then(v => { done(); return v; }, e => { done(); throw e; });
      }
      done();
      return out;
    };
  }
  window.setInterval(() => {
    const cutoff = performance.now() - 60_000;
    for (const [key, at] of inFlight) if (at < cutoff) inFlight.delete(key);
  }, 60_000);
}

function watchLongTasks(): void {
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        noteStall(entry.duration, 'task');
      }
    });
    observer.observe({ type: 'longtask', buffered: true });
  } catch { }
}

export function installFreezeWatch(): void {
  if (installed) return;
  installed = true;
  timeBridge();
  watchLongTasks();
}
