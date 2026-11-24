export const MAX_AGENT_DRAFT_BYTES = 16 * 1024;
export const draftByteLength = (text: string): number => new TextEncoder().encode(text).byteLength;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export type DraftSaver = (id: string, draft: string, draftRevision: number) => Promise<{ ok?: boolean; error?: string; draftRevision?: number }>;
type BridgeSaver = (op: string, input: Record<string, unknown>) => Promise<{ ok?: boolean; error?: string; draftRevision?: number }>;

export const CHAT_DRAFT_PREFIX = 'chat:';
export const chatDraftKey = (threadId: string): string => CHAT_DRAFT_PREFIX + threadId;
const saveToSessionHistory: DraftSaver = async (id, draft, draftRevision) => {
  const api = (window.spalestudio as unknown as { agentSessionHistory?: BridgeSaver }).agentSessionHistory;
  if (!api) throw new Error('Session storage is unavailable.');
  return api('update', { id, draft, draftRevision });
};
const saveToChatThread: DraftSaver = async (id, draft, draftRevision) => {
  const api = (window.spalestudio as unknown as { chatThreads?: BridgeSaver }).chatThreads;
  if (!api) throw new Error('Chat storage is unavailable.');
  return api('draft', { id, draft, draftRevision });
};
function saverFor(key: string): { save: DraftSaver; id: string } {
  return key.startsWith(CHAT_DRAFT_PREFIX)
    ? { save: saveToChatThread, id: key.slice(CHAT_DRAFT_PREFIX.length) }
    : { save: saveToSessionHistory, id: key };
}

export const pendingDrafts = new Map<string, { value: string; error?: string }>();
const draftSaves = new Map<string, Promise<void>>();
const draftRevisions = new Map<string, number>();
function validRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Saved draft revision is unavailable. Reload the saved draft before editing.');
}
export function observeAgentDraftRevision(id: string, revision: number): void {
  validRevision(revision);
  if (pendingDrafts.has(id) || draftSaves.has(id)) {
    if (!draftRevisions.has(id)) throw new Error('Local draft has no saved revision. Reload the saved draft to resolve it.');
    return;
  }
  const known = draftRevisions.get(id);
  if (known !== undefined && revision < known) throw new Error('A stale draft was read. Reload the saved draft to resolve it.');
  draftRevisions.set(id, revision);
}
export async function waitForAgentDraftSave(id: string): Promise<void> {
  await draftSaves.get(id)?.catch(() => {});
}
export function replaceAgentDraftRevision(id: string, revision: number): void {
  validRevision(revision);
  if (draftSaves.has(id)) throw new Error('A draft save is still running. Try reloading again.');
  pendingDrafts.delete(id);
  draftRevisions.set(id, revision);
}
export function saveDraft(id: string): Promise<void> {
  const active = draftSaves.get(id);
  if (active) return active;
  const task = (async () => {
    while (pendingDrafts.has(id)) {
      const snapshot = pendingDrafts.get(id)!;
      try { if (draftByteLength(snapshot.value) > MAX_AGENT_DRAFT_BYTES) throw new Error('Draft exceeds 16 KiB. Shorten it before saving or sending.');
        const revision = draftRevisions.get(id);
        if (revision === undefined) throw new Error('Saved draft revision is unavailable. Reload the saved draft first.');
        const { save, id: target } = saverFor(id);
        const result = await save(target, snapshot.value, revision);
        if (result.ok === false || result.error) throw new Error(result.error || 'Draft could not be saved.');
        if (result.draftRevision !== revision + 1) throw new Error('Draft save acknowledgement has no valid revision. Reload the saved draft to resolve it.');
        draftRevisions.set(id, result.draftRevision); }
      catch (error) { snapshot.error = errorText(error); throw error; }
      if (pendingDrafts.get(id) === snapshot) pendingDrafts.delete(id);
    }
  })();
  draftSaves.set(id, task);
  void task.then(() => { if (draftSaves.get(id) === task) draftSaves.delete(id); }, () => { if (draftSaves.get(id) === task) draftSaves.delete(id); });
  return task;
}

const pendingSends = new Set<Promise<unknown>>();
export function trackPendingAgentSend<T>(task: Promise<T>): Promise<T> {
  pendingSends.add(task);
  void task.then(() => { pendingSends.delete(task); }, () => { pendingSends.delete(task); });
  return task;
}
export function hasUnsavedAgentDrafts(): boolean { return pendingDrafts.size > 0 || pendingSends.size > 0; }
export async function flushAllAgentDrafts(): Promise<void> {
  while (pendingSends.size) await Promise.allSettled([...pendingSends]);
  const results = await Promise.allSettled([...pendingDrafts.keys()].map(saveDraft));
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

let closeLocked = false;
const closeLockSubscribers = new Set<() => void>();
export function isAgentDraftCloseLocked(): boolean { return closeLocked; }
export function setAgentDraftCloseLocked(locked: boolean): void {
  if (closeLocked === locked) return;
  closeLocked = locked;
  for (const notify of closeLockSubscribers) notify();
}
export function subscribeAgentDraftCloseLock(notify: () => void): () => void {
  closeLockSubscribers.add(notify);
  return () => { closeLockSubscribers.delete(notify); };
}
