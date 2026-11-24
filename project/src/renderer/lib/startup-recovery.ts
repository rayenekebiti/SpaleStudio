export const STARTUP_RELOAD_KEY = 'spalestudio:startup-reloads:v1';
const WINDOW_MS = 5 * 60_000;
const MAX_RELOADS = 2;
let workspaceCommitted = false;
export function markStartupWorkspaceCommitted(): void { workspaceCommitted = true; }
export function hasStartupWorkspaceCommitted(): boolean { return workspaceCommitted; }
interface ReloadStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function isStartupModuleNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [^ ]+ failed|Unable to preload CSS/i.test(message);
}

export function reserveStartupReload(storage: ReloadStorage, now: number): boolean {
  try {
    const raw = storage.getItem(STARTUP_RELOAD_KEY);
    let budget = raw ? JSON.parse(raw) : { version: 1, startedAt: now, attempts: 0 };
    if (budget.version !== 1 || !Number.isFinite(budget.startedAt) || budget.startedAt > now
      || !Number.isInteger(budget.attempts) || budget.attempts < 0 || budget.attempts > MAX_RELOADS) return false;
    if (now - budget.startedAt >= WINDOW_MS) budget = { version: 1, startedAt: now, attempts: 0 };
    if (budget.attempts >= MAX_RELOADS) return false;
    storage.setItem(STARTUP_RELOAD_KEY, JSON.stringify({ ...budget, attempts: budget.attempts + 1 }));
    return true;
  } catch { return false; }
}

export function scheduleStartupRecovery(error: unknown, ports: {
  allowed(): boolean;
  storage(): ReloadStorage;
  now(): number;
  reload(): void;
  later(callback: () => void): () => void;
}): () => void {
  if (!isStartupModuleNetworkError(error) || !ports.allowed()) return () => {};
  return ports.later(() => {
    if (!ports.allowed()) return;
    try { if (reserveStartupReload(ports.storage(), ports.now())) ports.reload(); }
    catch { }
  });
}
