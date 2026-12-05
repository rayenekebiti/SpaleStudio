import { SWARM_WIZARD_DRAFT_KEY, clearDraft, loadDraft, saveDraft } from './wizard-drafts';

const writers = new Set<() => void>();
export function registerSwarmDraftWriter(write: () => void): () => void {
  writers.add(write);
  return () => { writers.delete(write); };
}
const pinned = new Map<string, { key: string; version: number; projectId: string | null; value: unknown }>();
const pinKey = (key: string, projectId: string | null) => JSON.stringify([projectId, key]);
const recoveryKey = (key: string, projectId: string | null) => `${key}:recovered:${encodeURIComponent(projectId ?? 'none')}`;
function belongsToAnotherProject(key: string, projectId: string | null): boolean {
  try {
    const raw = localStorage.getItem(key);
    return !!raw && (JSON.parse(raw).projectId ?? null) !== projectId;
  } catch { return false; }
}
export function swarmDraftKey(workspaceId?: string): string {
  return workspaceId ? `${SWARM_WIZARD_DRAFT_KEY}:${workspaceId}` : SWARM_WIZARD_DRAFT_KEY;
}
export function loadSwarmDraft<T>(key: string, version: number, projectId: string | null): T | null {
  const failed = pinned.get(pinKey(key, projectId));
  if (failed?.version === version && failed.projectId === projectId) return failed.value as T;
  return loadDraft<T>(recoveryKey(key, projectId), version, projectId, Date.now(), Infinity)
    ?? loadDraft<T>(key, version, projectId, Date.now(), key === SWARM_WIZARD_DRAFT_KEY ? undefined : Infinity);
}
export function saveSwarmDraft<T>(key: string, version: number, projectId: string | null, value: T): boolean {
  const target = belongsToAnotherProject(key, projectId) ? recoveryKey(key, projectId) : key;
  if (saveDraft(target, version, projectId, value)) {
    if (target === key) clearDraft(recoveryKey(key, projectId));
    pinned.delete(pinKey(key, projectId));
    return true;
  }
  pinned.set(pinKey(key, projectId), { key, version, projectId, value });
  return false;
}
export function clearSwarmDraft(key: string, projectId: string | null): void {
  if (!belongsToAnotherProject(key, projectId)) clearDraft(key);
  clearDraft(recoveryKey(key, projectId));
  pinned.delete(pinKey(key, projectId));
}
export function swarmDraftIsPinned(key: string, projectId: string | null): boolean { return pinned.has(pinKey(key, projectId)); }

export function hasPendingSwarmDrafts(): boolean { return pinned.size > 0; }
export function flushPendingSwarmDrafts(): void {
  for (const write of writers) write();
  for (const [key, draft] of pinned) {
    const target = belongsToAnotherProject(draft.key, draft.projectId) ? recoveryKey(draft.key, draft.projectId) : draft.key;
    if (saveDraft(target, draft.version, draft.projectId, draft.value)) pinned.delete(key);
  }
  if (pinned.size) throw new Error('Swarm drafts could not be saved. Keep this window open and free disk storage before closing.');
}
