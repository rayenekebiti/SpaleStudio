export const LAUNCH_PHASES = ['resolve', 'hooks', 'shell', 'caps', 'witness', 'admission', 'create', 'start', 'start-check', 'queued-launch', 'verify'] as const;
export type LaunchPhase = typeof LAUNCH_PHASES[number];
export const CLI_KINDS = ['claude', 'codex', 'gemini', 'opencode', 'other'] as const;

export const enumIndex = (list: readonly string[], value: string | undefined): number => {
  const i = value === undefined ? -1 : list.indexOf(value);
  return i >= 0 ? i : list.length - 1;
};

const clock = (): number => globalThis.performance?.now?.() ?? Date.now();
export const whole = (v: number | undefined, max = 10_000_000_000): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0;

export interface LaunchTimer {
  to(phase: LaunchPhase): void;
  fail(): void;
  end(): void;
  readonly totalMs: number;
  readonly failedPhase: number;
}

export function startLaunchTimer(now: () => number = clock): LaunchTimer {
  const started = now();
  let current = 0, ended = -1, failed = -1;
  return {
    to(phase) { if (ended >= 0) return; current = LAUNCH_PHASES.indexOf(phase); },
    fail() { if (ended >= 0) return; failed = current; ended = now() - started; },
    end() { if (ended >= 0) return; ended = now() - started; },
    get totalMs() { return ended >= 0 ? ended : now() - started; },
    get failedPhase() { return failed; },
  };
}

export interface LaunchCarry { timer?: LaunchTimer; attempts?: number }
const carried = new WeakMap<object, LaunchCarry>();
export function carryLaunch<T>(error: T, patch: LaunchCarry): T {
  if (error && typeof error === 'object') carried.set(error as object, { ...carried.get(error as object), ...patch });
  return error;
}
export const launchCarried = (error: unknown): LaunchCarry | undefined =>
  error && typeof error === 'object' ? carried.get(error as object) : undefined;
