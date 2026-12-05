export function workspaceCloseIdentity(entry: {key: string; workspaceId?: string; swarmWorkspaceId?: string; spaceDraftId?: string}): string {
  return JSON.stringify([entry.key, entry.workspaceId ?? null, entry.swarmWorkspaceId ?? null, entry.spaceDraftId ?? null]);
}
export async function closeWorkspaceBatch(keys: readonly string[], port: {
  isCurrent(): boolean;
  isOpen(key: string): boolean;
  close(key: string): Promise<void>;
  persist(): Promise<boolean>;
}): Promise<'closed' | 'cancelled' | 'save-failed'> {
  for (const key of keys) {
    if (!port.isCurrent()) return 'cancelled';
    if (!port.isOpen(key)) continue;
    await port.close(key);
    if (!port.isCurrent() || port.isOpen(key)) return 'cancelled';
  }
  if (!port.isCurrent()) return 'cancelled';
  return await port.persist() ? 'closed' : 'save-failed';
}
