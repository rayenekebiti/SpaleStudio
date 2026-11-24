type CloseGuard = { confirm: () => Promise<boolean>; dirty: () => boolean };
const guards = new Map<string, Set<CloseGuard>>();
const cleanups = new Map<string, Set<() => Promise<boolean>>>();
const pending = new Map<string, Promise<boolean>>();
const versions = new Map<string, number>();
const approved = new Map<string, number>();
const cleaned = new Map<string, number>();
const MAX_CONFIRM_RECHECKS = 6;

export function invalidateRightPanelCloseApproval(scope: string): void {
  versions.set(scope, (versions.get(scope) ?? 0) + 1);
  approved.delete(scope);
  cleaned.delete(scope);
}

export function registerRightPanelCloseGuard(scope: string, confirm: () => Promise<boolean>, dirty: () => boolean = () => false): () => void {
  let owned = guards.get(scope);
  if (!owned) { owned = new Set(); guards.set(scope, owned); }
  const guard = { confirm, dirty };
  owned.add(guard);
  invalidateRightPanelCloseApproval(scope);
  return () => { owned!.delete(guard); if (!owned!.size) guards.delete(scope); invalidateRightPanelCloseApproval(scope); };
}

export function registerRightPanelCleanup(scope: string, cleanup: () => Promise<boolean>): () => void {
  let owned = cleanups.get(scope);
  if (!owned) { owned = new Set(); cleanups.set(scope, owned); }
  owned.add(cleanup);
  invalidateRightPanelCloseApproval(scope);
  return () => { owned!.delete(cleanup); if (!owned!.size) cleanups.delete(scope); invalidateRightPanelCloseApproval(scope); };
}

export function hasRightPanelUnsaved(scope: string): boolean {
  return [...(guards.get(scope) ?? [])].some(guard => guard.dirty());
}

function isApproved(scope: string): boolean {
  return approved.get(scope) === (versions.get(scope) ?? 0);
}

export function consumeRightPanelCloseApproval(scope: string): boolean {
  const accepted = isApproved(scope) && (!cleanups.has(scope) || cleaned.get(scope) === approved.get(scope));
  approved.delete(scope);
  cleaned.delete(scope);
  return accepted || (!hasRightPanelUnsaved(scope) && !cleanups.has(scope));
}

export function confirmRightPanelClose(scope: string): Promise<boolean> {
  const existing = pending.get(scope);
  if (existing) return existing;
  const check = (async () => {
    approved.delete(scope);
    cleaned.delete(scope);
    for (let attempt = 0; attempt < MAX_CONFIRM_RECHECKS; attempt++) {
      const version = versions.get(scope) ?? 0;
      let changed = false;
      for (const guard of [...(guards.get(scope) ?? [])]) {
        if (!await guard.confirm()) return false;
        if ((versions.get(scope) ?? 0) !== version) { changed = true; break; }
      }
      if (changed || (versions.get(scope) ?? 0) !== version) continue;
      approved.set(scope, version);
      return true;
    }
    return false;
  })();
  pending.set(scope, check);
  void check.finally(() => { if (pending.get(scope) === check) pending.delete(scope); }).catch(() => {});
  return check;
}

export async function confirmAllRightPanelClose(): Promise<boolean> {
  approved.clear(); cleaned.clear();
  for (let attempt = 0; attempt < MAX_CONFIRM_RECHECKS; attempt++) {
    for (const scope of new Set([...guards.keys(), ...cleanups.keys()])) {
      if (isApproved(scope)) continue;
      if (!await confirmRightPanelClose(scope)) { approved.clear(); cleaned.clear(); return false; }
    }
    if ([...new Set([...guards.keys(), ...cleanups.keys()])].every(isApproved)) return true;
  }
  approved.clear(); cleaned.clear();
  return false;
}

async function runCleanup(scope: string, stillApproved: () => boolean): Promise<boolean> {
  if (!isApproved(scope)) return !guards.has(scope) && !cleanups.has(scope) && stillApproved();
  const version = approved.get(scope)!;
  const current = () => stillApproved() && isApproved(scope) && approved.get(scope) === version;
  for (const cleanup of [...(cleanups.get(scope) ?? [])]) {
    if (!current()) return false;
    if (!await cleanup()) return false;
  }
  if (!current()) return false;
  cleaned.set(scope, version);
  return true;
}

export async function runRightPanelCleanup(scope: string): Promise<boolean> {
  return runCleanup(scope, () => true);
}

export async function runAllRightPanelCleanup(): Promise<boolean> {
  const scopes = new Set([...guards.keys(), ...cleanups.keys()]);
  const witness = new Map([...scopes].map(scope => [scope, approved.get(scope)]));
  const current = () => [...new Set([...guards.keys(), ...cleanups.keys()])].every(scope =>
    witness.has(scope) && isApproved(scope) && approved.get(scope) === witness.get(scope));
  if (!current()) return false;
  for (const scope of scopes) if (!await runCleanup(scope, current)) return false;
  return current();
}
