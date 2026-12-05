export function hasSavedOpenRows(snapshot: unknown): snapshot is { openRows: { entries: unknown[]; activeKey: string | null } } {
  if (!snapshot || typeof snapshot !== 'object') return false;
  const rows = (snapshot as { openRows?: unknown }).openRows;
  return !!rows && typeof rows === 'object' && Array.isArray((rows as { entries?: unknown }).entries);
}

type Snapshot = { metadata?: { id?: string; updatedAt?: string }; workspaceCapturedAt?: string; openRows?: unknown };
export function selectProjectWorkspace<T extends Snapshot>(project: T | null, recovery: T | null): T | null {
  if (!recovery) return project;
  if (project?.metadata?.id && project.metadata.id !== recovery.metadata?.id) return project;
  if (hasSavedOpenRows(project) && !hasSavedOpenRows(recovery)) return project;
  const stamp = (s: T | null) => Math.max(Date.parse(s?.workspaceCapturedAt ?? '') || 0, Date.parse(s?.metadata?.updatedAt ?? '') || 0);
  if (project && stamp(project) > stamp(recovery)) return project;
  return recovery;
}

export function restoredWorkspaceId(snapshot: { currentWorkspaceId?: string | null }, rows: { entries: { workspaceId?: string; contents: string[]; key: string }[]; activeKey: string | null }): string | null {
  const spaces = rows.entries.filter(row => row.contents.includes('terminals') && row.workspaceId);
  if (snapshot.currentWorkspaceId && spaces.some(row => row.workspaceId === snapshot.currentWorkspaceId)) return snapshot.currentWorkspaceId;
  return spaces.find(row => row.key === rows.activeKey)?.workspaceId ?? spaces[0]?.workspaceId ?? null;
}
