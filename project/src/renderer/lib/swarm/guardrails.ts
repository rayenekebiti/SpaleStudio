import { permissionBool, permissionValue } from './permission-policy';

export const SWARM_BUDGET_KEY = 'spale.swarm.budget-minutes';
export const SWARM_RESPAWN_KEY = 'spale.swarm.respawn-on-mail';
export const SWARM_STUCK_STOP_KEY = 'spale.swarm.stuck-auto-stop';
export const SWARM_AUTO_COMPLETE_KEY = 'spale.swarm.auto-complete';
export const SWARM_LAZY_WORKERS_KEY = 'spale.swarm.lazy-workers';

export type MemoryDistillationMode = 'off' | 'swarm-end' | 'always';
export const MEMORY_DISTILLATION_SETTING = 'swarmMemoryDistillation';
export function memoryDistillationMode(value: unknown): MemoryDistillationMode {
  return value === 'swarm-end' || value === 'always' ? value : 'off';
}
interface MemorySettingsApi {
  getSettings: () => Promise<unknown>;
  saveSettings: (patch: { swarmMemoryDistillation: MemoryDistillationMode }) => Promise<unknown>;
}
export async function loadMemoryDistillationMode(api = window.spalestudio as unknown as MemorySettingsApi): Promise<MemoryDistillationMode> {
  const settings = await api.getSettings() as { swarmMemoryDistillation?: unknown } | null;
  return memoryDistillationMode(settings?.swarmMemoryDistillation);
}
export async function saveMemoryDistillationMode(mode: MemoryDistillationMode, api = window.spalestudio as unknown as MemorySettingsApi): Promise<void> {
  const saved = await api.saveSettings({ swarmMemoryDistillation: memoryDistillationMode(mode) });
  if (saved === false) throw new Error('The memory setting could not be written to disk.');
}

export const DEFAULT_BUDGET_MINUTES = 0;
export const BUDGET_CHOICES = [0, 30, 60, 120, 240];

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v !== 'false';
  } catch {
    return fallback;
  }
}

function writeBool(key: string, value: boolean): void {
  try { localStorage.setItem(key, value ? 'true' : 'false'); } catch { }
}

export function getBudgetMinutes(): number {
  const override = permissionValue("swarm.budget");
  if (override !== undefined) return Number(override);
  try {
    const v = localStorage.getItem(SWARM_BUDGET_KEY);
    if (v === null) return DEFAULT_BUDGET_MINUTES;
    const n = Number(v);
    return !Number.isFinite(n) || n < 0 ? DEFAULT_BUDGET_MINUTES : Math.floor(n);
  } catch {
    return DEFAULT_BUDGET_MINUTES;
  }
}
export function setBudgetMinutes(minutes: number): void {
  try { localStorage.setItem(SWARM_BUDGET_KEY, String(Math.max(0, Math.floor(minutes)))); } catch { }
}

export const isRespawnOnMailEnabled = () => permissionBool('swarm.recovery') ?? readBool(SWARM_RESPAWN_KEY, true);
export const setRespawnOnMailEnabled = (v: boolean) => writeBool(SWARM_RESPAWN_KEY, v);
export const isStuckAutoStopEnabled = () => permissionBool('swarm.stuckStop') ?? readBool(SWARM_STUCK_STOP_KEY, false);
export const setStuckAutoStopEnabled = (v: boolean) => writeBool(SWARM_STUCK_STOP_KEY, v);
export const isAutoCompleteEnabled = () => permissionBool('swarm.autoComplete') ?? readBool(SWARM_AUTO_COMPLETE_KEY, true);
export const setAutoCompleteEnabled = (v: boolean) => writeBool(SWARM_AUTO_COMPLETE_KEY, v);
export const isLazyWorkersEnabled = () => permissionBool('swarm.lazyWorkers') ?? readBool(SWARM_LAZY_WORKERS_KEY, false);
export const setLazyWorkersEnabled = (v: boolean) => writeBool(SWARM_LAZY_WORKERS_KEY, v);


export type BudgetPhase = 'none' | 'warn' | 'wrap-up' | 'graceful-stop' | 'hard-stop';
const PHASES: BudgetPhase[] = ['none', 'warn', 'wrap-up', 'graceful-stop', 'hard-stop'];

export const BUDGET_WARN_AT = 0.75;
export const BUDGET_WRAP_UP_AT = 0.9;
export const BUDGET_HARD_STOP_AFTER_MS = 2 * 60 * 1000;
export const GUARDRAIL_TICK_MS = 10 * 1000;

export interface BudgetClock {
  launchedAt: number;
  budgetMs: number;
  lastFiredPhase: BudgetPhase;
  gracefulStoppedAt: number | null;
  gracefulStoppedSessionIds: string[];
  allTasksDoneSince: number | null;
  settleCoordinatorMailedAt: number | null;
}

export function newBudgetClock(launchedAt: number, budgetMs: number): BudgetClock {
  return {
    launchedAt, budgetMs, lastFiredPhase: 'none', gracefulStoppedAt: null,
    gracefulStoppedSessionIds: [], allTasksDoneSince: null, settleCoordinatorMailedAt: null,
  };
}

export function nextBudgetPhase(clock: BudgetClock, now: number): BudgetPhase | null {
  if (!clock.budgetMs || clock.budgetMs <= 0 || clock.lastFiredPhase === 'hard-stop') return null;
  if (clock.lastFiredPhase === 'graceful-stop') {
    return clock.gracefulStoppedAt !== null && now - clock.gracefulStoppedAt >= BUDGET_HARD_STOP_AFTER_MS ? 'hard-stop' : null;
  }
  const elapsed = now - clock.launchedAt;
  let due: BudgetPhase | null = null;
  if (elapsed >= clock.budgetMs) due = 'graceful-stop';
  else if (elapsed >= clock.budgetMs * BUDGET_WRAP_UP_AT) due = 'wrap-up';
  else if (elapsed >= clock.budgetMs * BUDGET_WARN_AT) due = 'warn';
  if (!due || PHASES.indexOf(due) <= PHASES.indexOf(clock.lastFiredPhase)) return null;
  return due;
}

export function markPhaseFired(clock: BudgetClock, phase: BudgetPhase, now: number): void {
  clock.lastFiredPhase = phase;
  if (phase === 'graceful-stop') clock.gracefulStoppedAt = now;
}

export function minutesLeft(clock: BudgetClock, now: number): number {
  if (!clock.budgetMs || clock.budgetMs <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.ceil((clock.launchedAt + clock.budgetMs - now) / 60_000));
}


const SETTLE_MIN_MS = 45 * 1000;
const SETTLE_MAX_MS = 3 * 60 * 1000;
const SETTLE_ALL_DONE_MS = 15 * 1000;
const SETTLE_AFTER_MAIL_MS = 20 * 1000;

export type SettleAction = 'mail-coordinator' | 'auto-complete';

export function settleAction(
  clock: BudgetClock,
  input: { allTasksDone: boolean; allGoalsDone: boolean; allAgentsQuiet: boolean; allAgentsDone: boolean; taskCount: number; now: number },
): SettleAction | null {
  const { allTasksDone, allGoalsDone, allAgentsQuiet, allAgentsDone, taskCount, now } = input;
  if (!allTasksDone || !allGoalsDone || !allAgentsQuiet) {
    clock.allTasksDoneSince = null;
    clock.settleCoordinatorMailedAt = null;
    return null;
  }
  if (clock.allTasksDoneSince === null) {
    clock.allTasksDoneSince = now;
    return null;
  }
  const quietFor = now - clock.allTasksDoneSince;
  if (allAgentsDone) return quietFor >= SETTLE_ALL_DONE_MS ? 'auto-complete' : null;
  const wait = Math.max(SETTLE_MIN_MS, Math.min(SETTLE_MAX_MS, taskCount > 0 ? taskCount * 20_000 : SETTLE_MIN_MS));
  if (clock.settleCoordinatorMailedAt === null) return quietFor >= wait ? 'mail-coordinator' : null;
  return now - clock.settleCoordinatorMailedAt >= SETTLE_AFTER_MAIL_MS ? 'auto-complete' : null;
}

export function markCoordinatorMailed(clock: BudgetClock, now: number): void {
  clock.settleCoordinatorMailedAt = now;
}
