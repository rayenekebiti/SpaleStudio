export interface ChatDeletionTarget { id: string }
export interface ChatDeletionResult { deleted: number; total: number; cancelled?: boolean; error?: string }
const SCOPE_CHANGED = 'The account or project changed. Remaining chats were not deleted.';

export async function captureChatDeletionTargets(
  list: (before?: string) => Promise<unknown>,
  isCurrent: () => boolean,
): Promise<ChatDeletionTarget[]> {
  const targets: ChatDeletionTarget[] = [];
  const ids = new Set<string>(), cursors = new Set<string>();
  let before: string | undefined;
  for (let pageNumber = 0; pageNumber < 500; pageNumber++) {
    if (!isCurrent()) throw new Error(SCOPE_CHANGED);
    const page = await list(before) as { threads?: unknown; more?: unknown; nextBefore?: unknown } | null;
    if (!isCurrent()) throw new Error(SCOPE_CHANGED);
    if (!page || !Array.isArray(page.threads) || typeof page.more !== 'boolean') throw new Error('Could not read the complete chat list. Nothing was deleted.');
    for (const value of page.threads) {
      if (!value || typeof value.id !== 'string' || !value.id || ids.has(value.id)) throw new Error('The chat list changed while it was loading. Refresh and try again. Nothing was deleted.');
      ids.add(value.id); targets.push({ id: value.id });
    }
    if (!page.more) return targets;
    if (!page.threads.length || typeof page.nextBefore !== 'string' || !page.nextBefore || cursors.has(page.nextBefore)) throw new Error('The chat list is incomplete. Nothing was deleted.');
    before = page.nextBefore; cursors.add(before);
  }
  throw new Error('The chat list is too large for one deletion. Delete a smaller selection first. Nothing was deleted.');
}

export async function deleteCapturedChats(targets: readonly ChatDeletionTarget[], ports: {
  isCurrent: () => boolean;
  confirm: (count: number) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  errorFor?: (id: string) => string | undefined;
}): Promise<ChatDeletionResult> {
  const total = targets.length;
  let deleted = 0;
  const result = (error?: string): ChatDeletionResult => ({ deleted, total, ...(error ? { error } : {}) });
  if (!ports.isCurrent()) return result(SCOPE_CHANGED);
  if (!total) return result();
  try {
    if (!await ports.confirm(total)) return { ...result(), cancelled: true };
    for (const target of targets) {
      if (!ports.isCurrent()) return result(SCOPE_CHANGED);
      if (!await ports.remove(target.id)) return result(ports.errorFor?.(target.id) || 'Could not delete this chat. Remaining chats were kept.');
      deleted++;
    }
    return result();
  } catch (error) {
    return result(error instanceof Error ? error.message : String(error));
  }
}
