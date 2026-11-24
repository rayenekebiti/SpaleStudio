import { LAUNCH_FAILURE_CODES } from './swarm/launch-failure-code';

export const LAUNCH_PHASES = ['resolve', 'hooks', 'shell', 'caps', 'witness', 'admission', 'create', 'start', 'start-check', 'queued-launch', 'verify'] as const;
export type LaunchPhase = typeof LAUNCH_PHASES[number];
export const CLI_KINDS = ['claude', 'codex', 'gemini', 'opencode', 'other'] as const;
export const SHELL_KINDS = ['powershell', 'cmd', 'posix', 'wsl', 'other'] as const;
export const CLI_SOURCES = ['not-found', 'in-app', 'path', 'npm', 'user-bin', 'programs', 'pnpm', 'bun', 'volta', 'scoop', 'winget', 'cargo', 'go', 'yarn', 'fnm', 'nvm', 'choco', 'npm-prefix', 'program-files', 'path-registry', 'npm-package', 'mise', 'other'] as const;
export const ROLE_KINDS = ['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom', 'other'] as const;
export const FAILURE_KINDS = ['none', ...new Set([...LAUNCH_FAILURE_CODES.map(([, code]) => code), 'unknown'])] as const;

export const enumIndex = (list: readonly string[], value: string | undefined): number => {
  const i = value === undefined ? -1 : list.indexOf(value);
  return i >= 0 ? i : list.length - 1;
};

const PHASE_FIELDS = ['resolveMs', 'hooksMs', 'shellMs', 'capsMs', 'witnessMs', 'admissionMs', 'createMs', 'startMs', 'startCheckMs', 'queuedLaunchMs', 'verifyMs'] as const;
export const LAUNCH_FIELDS = ['failed', 'failedPhase', 'failure', 'totalMs', 'allMs', 'attempts', 'requeues', 'queueRounds',
  'cliKind', 'shellKind', 'managedUpdates', 'resume', 'agentCount', 'role', 'liveTerminals',
  'jsHeapMb', 'treePrivateMb', 'shellPrivateMb', 'rendererPrivateMb', 'ramAvailMb', 'systemCpuPercent', ...PHASE_FIELDS, 'cliSource'] as const;
export const STARTUP_FIELDS = ['bootMs', 'loadedMs', 'workspaceMs', 'projectMs', 'previousCrashed', 'updated',
  'jsHeapMb', 'treePrivateMb', 'shellPrivateMb', 'rendererPrivateMb', 'ramAvailMb', 'systemCpuPercent'] as const;

const FACT_NAMES: Partial<Record<typeof LAUNCH_FIELDS[number], string>> = {
  failedPhase: 'launchFailedPhase', totalMs: 'launchTotalMs', allMs: 'launchAllMs', attempts: 'launchAttempts',
  requeues: 'launchRequeues', queueRounds: 'launchQueueRounds', cliKind: 'launchCliKind', shellKind: 'launchShellKind',
  managedUpdates: 'launchManagedUpdates', resume: 'launchResume', agentCount: 'launchAgentCount', role: 'launchRole',
  liveTerminals: 'launchLiveTerminals', jsHeapMb: 'launchJsHeapMb', treePrivateMb: 'treePrivateMb',
  shellPrivateMb: 'shellPrivateMb', rendererPrivateMb: 'rendererPrivateMb', ramAvailMb: 'ramAvailMb',
  systemCpuPercent: 'systemCpuPercent', resolveMs: 'launchResolveMs', hooksMs: 'launchHooksMs', shellMs: 'launchShellMs',
  capsMs: 'launchCapsMs', witnessMs: 'launchWitnessMs', admissionMs: 'launchAdmissionMs', createMs: 'launchCreateMs',
  startMs: 'launchStartMs', startCheckMs: 'launchStartCheckMs', queuedLaunchMs: 'launchQueuedLaunchMs', verifyMs: 'launchVerifyMs',
  cliSource: 'launchCliSource',
};
export const LAUNCH_FACT_NAMES = Object.values(FACT_NAMES).filter((n): n is string => !!n && n.startsWith('launch'));

const clock = (): number => globalThis.performance?.now?.() ?? Date.now();
export const whole = (v: number | undefined, max = 10_000_000_000): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0;

export interface LaunchEnvironment {
  cliKind: number; shellKind: number; managedUpdates: number; resume: number; queueRounds: number; cliSource: number;
}
export interface LaunchTimer {
  readonly env: LaunchEnvironment;
  to(phase: LaunchPhase): void;
  round(): void;
  fail(): void;
  end(): void;
  readonly totalMs: number;
  readonly failedPhase: number;
  readonly phaseMs: readonly number[];
}

export function startLaunchTimer(now: () => number = clock): LaunchTimer {
  const ms: number[] = new Array<number>(LAUNCH_PHASES.length).fill(0);
  const started = now();
  let mark = started, current = 0, ended = -1, failed = -1;
  const env: LaunchEnvironment = { cliKind: CLI_KINDS.length - 1, shellKind: SHELL_KINDS.length - 1, managedUpdates: 0, resume: 0, queueRounds: 0, cliSource: 0 };
  const close = (): number => { const t = now(); ms[current] += t - mark; mark = t; return t; };
  return {
    env,
    to(phase) { if (ended >= 0) return; close(); current = LAUNCH_PHASES.indexOf(phase); },
    round() { env.queueRounds++; },
    fail() { if (ended >= 0) return; failed = current; ended = close() - started; },
    end() { if (ended >= 0) return; ended = close() - started; },
    get totalMs() { return ended >= 0 ? ended : now() - started; },
    get failedPhase() { return failed; },
    phaseMs: ms,
  };
}

export interface LaunchCarry { timer?: LaunchTimer; attempts?: number; allMs?: number; requeues?: number }
const carried = new WeakMap<object, LaunchCarry>();
export function carryLaunch<T>(error: T, patch: LaunchCarry): T {
  if (error && typeof error === 'object') carried.set(error as object, { ...carried.get(error as object), ...patch });
  return error;
}
export const launchCarried = (error: unknown): LaunchCarry | undefined =>
  error && typeof error === 'object' ? carried.get(error as object) : undefined;

export interface LaunchContext {
  attempts: number; allMs: number; requeues: number; agentCount: number; role: number; liveTerminals: number;
  jsHeapMb: number; treePrivateMb: number; shellPrivateMb: number; rendererPrivateMb: number; ramAvailMb: number; systemCpuPercent: number;
}
export function launchShellKind(shellType: string): number {
  return enumIndex(SHELL_KINDS, shellType === 'pwsh' ? 'powershell' : shellType);
}

export function launchRecord(timer: LaunchTimer, ctx: LaunchContext, failure?: string): number[] {
  const failed = failure !== undefined;
  const v: number[] = new Array<number>(LAUNCH_FIELDS.length);
  v[0] = failed ? 1 : 0;
  v[1] = failed && timer.failedPhase >= 0 ? timer.failedPhase + 1 : 0;
  v[2] = failed ? Math.max(1, enumIndex(FAILURE_KINDS, failure)) : 0;
  v[3] = whole(timer.totalMs); v[4] = whole(Math.max(ctx.allMs, timer.totalMs)); v[5] = whole(ctx.attempts, 1000);
  v[6] = whole(ctx.requeues, 100_000); v[7] = whole(timer.env.queueRounds, 100_000);
  v[8] = timer.env.cliKind; v[9] = timer.env.shellKind; v[10] = timer.env.managedUpdates ? 1 : 0; v[11] = timer.env.resume ? 1 : 0;
  v[12] = whole(ctx.agentCount, 10_000); v[13] = ctx.role; v[14] = whole(ctx.liveTerminals, 10_000);
  v[15] = whole(ctx.jsHeapMb, 1_000_000); v[16] = whole(ctx.treePrivateMb, 10_000_000); v[17] = whole(ctx.shellPrivateMb, 10_000_000);
  v[18] = whole(ctx.rendererPrivateMb, 10_000_000); v[19] = whole(ctx.ramAvailMb, 10_000_000); v[20] = whole(ctx.systemCpuPercent, 100);
  for (let i = 0; i < LAUNCH_PHASES.length; i++) v[21 + i] = whole(timer.phaseMs[i]);
  v[21 + LAUNCH_PHASES.length] = timer.env.cliSource;
  return v;
}

export function launchFacts(record: readonly number[]): Record<string, number> {
  const facts: Record<string, number> = {};
  LAUNCH_FIELDS.forEach((field, i) => { const name = FACT_NAMES[field]; if (name && record[i] > 0) facts[name] = record[i]; });
  return facts;
}

export interface ResourceNumbers { jsHeapMb: number; treePrivateMb: number; shellPrivateMb: number; rendererPrivateMb: number; ramAvailMb: number; systemCpuPercent: number }
const MIB = 1024 * 1024;
export function resourceNumbers(snapshot: { processTreePrivateBytes?: number; shellPrivateBytes?: number; rendererPrivateBytes?: number;
  system?: { physicalAvailableBytes?: number; cpuPercent?: number | null } } | null | undefined): ResourceNumbers {
  const heap = (globalThis.performance as { memory?: { usedJSHeapSize?: number } } | undefined)?.memory?.usedJSHeapSize;
  return {
    jsHeapMb: whole((heap ?? 0) / MIB), treePrivateMb: whole((snapshot?.processTreePrivateBytes ?? 0) / MIB),
    shellPrivateMb: whole((snapshot?.shellPrivateBytes ?? 0) / MIB), rendererPrivateMb: whole((snapshot?.rendererPrivateBytes ?? 0) / MIB),
    ramAvailMb: whole((snapshot?.system?.physicalAvailableBytes ?? 0) / MIB), systemCpuPercent: whole(snapshot?.system?.cpuPercent ?? 0, 100),
  };
}

export const SESSION_FIELDS = ['launches', 'failures', 'maxLaunchMs', 'sumLaunchMs', 'maxAttempts', 'peakTreePrivateMb', 'peakJsHeapMb', 'crashed'] as const;
export function createSessionSummary() {
  const v = new Array<number>(SESSION_FIELDS.length).fill(0);
  return {
    values: v as readonly number[],
    add(record: readonly number[]) {
      v[0]++; if (record[0]) v[1]++;
      v[2] = Math.max(v[2], record[3]); v[3] = whole(v[3] + record[3]); v[4] = Math.max(v[4], record[5]);
      v[5] = Math.max(v[5], record[16]); v[6] = Math.max(v[6], record[15]);
    },
  };
}
