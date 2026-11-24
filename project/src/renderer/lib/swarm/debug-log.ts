import { stringBytes, rendererByteBudgets, onRendererByteBudgetChange } from '../byte-budget';
import { writeFile } from './fs';
import { joinPath } from './scope';

declare const __SPALE_SWARM_DEBUG__: boolean;
export const SWARM_DEBUG_BUILD = typeof __SPALE_SWARM_DEBUG__ !== 'undefined' && __SPALE_SWARM_DEBUG__;
export const SWARM_DEBUG_KEY = 'spale.swarm.debug';
const MAX_LINES = 3000;
const FLUSH_EVERY_MS = 3000;
const MAX_WRITE_RETRIES = 3;
const WRITE_TIMEOUT_MS = 10_000;

interface Bound { workspaceId: string; rootPath: string; scopeId: string; closeAfter?: number }
interface Entry { line: string; workspaceId?: string }
type AssignmentReader = (workspaceId: string) => readonly { label: string; currentTaskId?: string | null }[];
const entries: Entry[] = [];
const bound = new Map<string, Bound>();
const writesInFlight = new Map<string, { timedOut: boolean }>();
const cancelWriteWaits = new Set<() => void>();
let revision = 0;
let epoch = 0;
let heldBytes = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
let flushing = false;
let failures = 0;
let installed = false;
let disposed = false;
let volatileEnabled: boolean | undefined;
let readAssignments: AssignmentReader = () => [];
const cleanups: Array<() => void> = [];

function trimDebug(): void {
  while (entries.length && (entries.length > MAX_LINES || heldBytes > rendererByteBudgets().debugCacheBytes)) {
    heldBytes -= stringBytes(entries.shift()!.line);
  }
}
const offBudget = onRendererByteBudgetChange(trimDebug);
export const swarmDebugBytes = (): number => heldBytes;

export function isSwarmDebugEnabled(): boolean {
  if (disposed) return false;
  if (volatileEnabled !== undefined) return volatileEnabled;
  try {
    const value = localStorage.getItem(SWARM_DEBUG_KEY);
    return value === '1' || (value !== '0' && SWARM_DEBUG_BUILD);
  } catch { return SWARM_DEBUG_BUILD; }
}

function discardPending(): void {
  epoch++;
  for (const cancel of [...cancelWriteWaits]) cancel();
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  entries.length = 0;
  heldBytes = 0;
  dirty = false;
  failures = 0;
}

export function setSwarmDebugEnabled(on: boolean): void {
  try {
    localStorage.setItem(SWARM_DEBUG_KEY, on ? '1' : '0');
    volatileEnabled = undefined;
  } catch { volatileEnabled = on; }
  if (!on) { discardPending(); return; }
  failures = 0;
  swarmDebug('debug', { enabled: true });
}

const kinds = new Set('attach debug event status mail send guard bridge error reject warn launch launch-skip resume-silent trust-retry spawn-cancelled cli-swap wake wake-attempt wake-skip monitor-rebind handoff-stop-rejected nudge-stale board resume-fresh resume-fresh-line choices cline-hub memory admission parking scheduling notify hook stop save cli-dead'.split(' '));
const enums: Record<string, readonly string[]> = {
  type: ['stuck', 'wake', 'respawn', 'start', 'finish', 'suppressed', 'preparing', 'message', 'status', 'escalation', 'worker_done', 'swarm_complete', 'resource_yield'],
  status: ['idle', 'running', 'working', 'spawning', 'standby', 'stopped', 'completed', 'done', 'active', 'failed', 'error', 'exited', 'waiting', 'unknown', 'gone', 'paused', 'planning'],
  state: ['start', 'done', 'failed', 'written', 'skipped', 'queued', 'delivered', 'respawned', 'held'],
  scheduling: ['queued', 'admitted', 'parked'],
  why: ['mail', 'task', 'catch-up', 'review'],
  what: ['wake', 'respawn'],
  step: ['folder', 'trust', 'memory', 'spawn'],
  hook: ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt', 'SubagentStart', 'SubagentStop', 'Notification', 'PermissionRequest', 'agent-turn-complete', 'idle_prompt'],
  source: ['swarm', 'SpaleStudio', 'workspace', 'project', 'bridge', 'renderer', 'unhandledrejection', 'debug-write'],
  cli: ['claude', 'codex', 'opencode', 'cline', 'kimi', 'gemini', 'copilot'],
};
const wakeReasons = new Map([
  ['the agent has no live terminal', 'no-terminal'],
  ['its provider requires attention', 'provider-attention'],
  ['another wake is already in progress', 'wake-in-progress'],
  ['the swarm is stopped', 'swarm-stopped'],
  ['the swarm is open for observation only', 'observation-only'],
  ['the agent is parking or stopping', 'parking-or-stopping'],
  ['its terminal ownership or runtime changed', 'ownership-changed'],
  ['its terminal changed during the wake', 'runtime-changed'],
  ['its CLI process has exited', 'cli-exited'],
  ['its CLI did not repaint for the probe', 'silent-probe'],
  ['a permission menu is open in its terminal', 'permission-menu'],
  ['the CLI input already contains a draft', 'draft-present'],
  ['the automatic wake limit was reached without task progress', 'wake-limit'],
  ['the instruction could not be written to its terminal', 'write-unconfirmed'],
  ['standby has no assigned task or review', 'standby-no-work'],
  ['automatic delivery is off in Swarm permissions', 'delivery-off'],
  ['automatic delivery was switched off in Swarm permissions', 'delivery-off'],
]);
const identityKeys = ['agent', 'label', 'agentId', 'taskId', 'id', 'sessionId', 'from', 'to', 'target'];
const numberKeys = ['unanswered', 'sinceMs', 'pending', 'inflight', 'inFlight', 'attempt', 'strikes', 'pages', 'lineno', 'count', 'bytes'];
const booleanKeys = ['enabled', 'wasRunning', 'fresh', 'resume', 'lazy', 'catchUp', 'halted', 'unverified', 'success'];
function identity(value: unknown): string | undefined {
  return typeof value === 'string' ? value.replace(/[\r\n\u0000-\u001f\u007f]/g, '').slice(0, 100) : undefined;
}
function mechanics(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const input = data as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of identityKeys) if (typeof input[key] === 'string') output[key] = identity(input[key]);
  for (const [key, values] of Object.entries(enums)) {
    if (typeof input[key] === 'string' && values.includes(input[key] as string)) output[key] = input[key];
  }
  if (typeof input.previousStatus === 'string' && enums.status.includes(input.previousStatus)) output.previousStatus = input.previousStatus;
  for (const key of numberKeys) if (typeof input[key] === 'number' && Number.isFinite(input[key])) output[key] = input[key];
  for (const key of booleanKeys) if (typeof input[key] === 'boolean') output[key] = input[key];
  if (typeof input.reason === 'string') output.reason = wakeReasons.get(input.reason) ?? 'unclassified';
  if (input.error !== undefined || input.failed !== undefined) output.failed = true;
  if (Array.isArray(input.agents)) output.agents = input.agents.slice(0, 16).map(identity).filter(Boolean);
  if (Array.isArray(input.delivery)) output.delivery = input.delivery.slice(0, 16).map(item => {
    if (!item || typeof item !== 'object') return {};
    return { label: identity(item.label), state: enums.state.includes(item.state) ? item.state : undefined };
  });
  return output;
}

function contextFor(workspaceId?: string) {
  const ids = workspaceId ? [workspaceId] : [...bound.keys()];
  return ids.slice(0, 8).map(id => {
    try {
      return { workspaceId: identity(id), assignments: readAssignments(id).slice(0, 16).map(agent => ({ label: identity(agent.label), taskId: identity(agent.currentTaskId) })) };
    } catch { return { workspaceId: identity(id), contextUnavailable: true }; }
  });
}

export function swarmDebug(kind: string, data?: unknown, workspaceId?: string): void {
  if (!isSwarmDebugEnabled()) return;
  const context = contextFor(workspaceId);
  let safeData: Record<string, unknown>;
  try { safeData = mechanics(data); } catch { safeData = { metadataUnavailable: true }; }
  const line = new Date().toISOString() + ' ' + (kinds.has(kind) ? kind : 'unknown') + ' ' + JSON.stringify({ data: safeData, context });
  entries.push({ line, workspaceId });
  revision++;
  heldBytes += stringBytes(line);
  trimDebug();
  dirty = true;
  failures = 0;
  scheduleFlush();
}

export function bindSwarmDebug(workspaceId: string, rootPath: string, scopeId: string): void {
  const prior = bound.get(workspaceId);
  if (prior?.rootPath === rootPath && prior.scopeId === scopeId && prior.closeAfter === undefined) return;
  bound.set(workspaceId, { workspaceId, rootPath, scopeId });
  swarmDebug('debug', { enabled: isSwarmDebugEnabled() }, workspaceId);
}

export function unbindSwarmDebug(workspaceId: string): void {
  const binding = bound.get(workspaceId);
  if (!binding) return;
  if (!isSwarmDebugEnabled()) { bound.delete(workspaceId); return; }
  binding.closeAfter = revision;
  dirty = true;
  failures = 0;
  if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  void flush();
}

function logPath(binding: Bound): string {
  return joinPath(binding.rootPath, '.spalecontest', 'swarms', binding.scopeId, 'debug.log');
}

async function writeSnapshot(binding: Bound, body: string): Promise<void> {
  const path = logPath(binding);
  if (writesInFlight.has(path)) throw new Error('debug-write-pending');
  const pending = { timedOut: false };
  writesInFlight.set(path, pending);
  const operation = Promise.resolve().then(() => writeFile(path, body)).then(
    () => 'written' as const, () => 'failed' as const,
  ).then(result => {
    if (writesInFlight.get(path) === pending) writesInFlight.delete(path);
    if (pending.timedOut && isSwarmDebugEnabled() && [...bound.values()].some(b => logPath(b) === path)) {
      dirty = true;
      failures = 0;
      scheduleFlush();
    }
    return result;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  const deadline = new Promise<'timeout' | 'cancelled'>(resolve => {
    cancel = () => { pending.timedOut = true; if (timer !== undefined) clearTimeout(timer); resolve('cancelled'); };
    timer = setTimeout(() => { pending.timedOut = true; resolve('timeout'); }, WRITE_TIMEOUT_MS);
    cancelWriteWaits.add(cancel);
  });
  try {
    if (await Promise.race([operation, deadline]) !== 'written') throw new Error('debug-write-unconfirmed');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    cancelWriteWaits.delete(cancel);
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null || flushing || !dirty || bound.size === 0 || !isSwarmDebugEnabled()) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flush(); }, FLUSH_EVERY_MS);
}

async function flush(): Promise<void> {
  if (!isSwarmDebugEnabled() || !dirty || bound.size === 0 || flushing) return;
  flushing = true;
  dirty = false;
  const snapshot = entries.slice();
  const snapshotRevision = revision;
  const startedEpoch = epoch;
  let failed = false;
  try {
    for (const b of [...bound.values()]) {
      if (!isSwarmDebugEnabled() || startedEpoch !== epoch) break;
      if (bound.get(b.workspaceId) !== b) continue;
      const body = snapshot.filter(entry => !entry.workspaceId || entry.workspaceId === b.workspaceId).map(entry => entry.line).join('\n') + '\n';
      try {
        await writeSnapshot(b, body);
        if (bound.get(b.workspaceId) === b && b.closeAfter !== undefined && snapshotRevision >= b.closeAfter && startedEpoch === epoch) bound.delete(b.workspaceId);
      }
      catch {
        failed = true;
        if (isSwarmDebugEnabled() && startedEpoch === epoch) {
          const line = new Date().toISOString() + ' save ' + JSON.stringify({ data: { failed: true, source: 'debug-write' }, context: contextFor(b.workspaceId) });
          entries.push({ line, workspaceId: b.workspaceId }); heldBytes += stringBytes(line); trimDebug();
        }
      }
    }
  } finally {
    flushing = false;
    if (failed && isSwarmDebugEnabled() && startedEpoch === epoch) { dirty = true; failures++; }
    else failures = 0;
    if (failures < MAX_WRITE_RETRIES) scheduleFlush();
  }
}

export function swarmDebugLines(): readonly string[] { return entries.map(entry => entry.line); }

export function installSwarmDebug(assignments?: AssignmentReader): void {
  if (assignments) readAssignments = assignments;
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const listen = <K extends keyof WindowEventMap>(type: K, listener: (event: WindowEventMap[K]) => void) => {
    window.addEventListener(type, listener);
    cleanups.push(() => window.removeEventListener(type, listener));
  };
  listen('error', () => swarmDebug('error', { source: 'renderer', failed: true }));
  listen('unhandledrejection', () => swarmDebug('reject', { source: 'unhandledrejection', failed: true }));
  listen('storage', event => {
    if (event.key !== SWARM_DEBUG_KEY && event.key !== null) return;
    volatileEnabled = undefined;
    if (!isSwarmDebugEnabled()) discardPending();
    else swarmDebug('debug', { enabled: true });
  });
  for (const level of ['warn', 'error'] as const) {
    const original = console[level].bind(console);
    const wrapped = (...args: unknown[]) => {
      const head = typeof args[0] === 'string' ? args[0] : '';
      const source = /^\[(swarm|SpaleStudio|workspace|project|bridge)(?:\]|[-: ])/.exec(head)?.[1];
      if (source) swarmDebug(level, { source, failed: true });
      original(...args);
    };
    console[level] = wrapped;
    cleanups.push(() => { if (console[level] === wrapped) console[level] = original; });
  }
  const debugWindow = window as unknown as { __spaleSwarmDebug?: () => readonly string[] };
  debugWindow.__spaleSwarmDebug = swarmDebugLines;
  cleanups.push(() => { if (debugWindow.__spaleSwarmDebug === swarmDebugLines) delete debugWindow.__spaleSwarmDebug; });
  swarmDebug('debug', { enabled: isSwarmDebugEnabled() });
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  disposed = true;
  discardPending();
  bound.clear();
  for (const cleanup of cleanups) cleanup();
  cleanups.length = 0;
  offBudget();
});
