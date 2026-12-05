import type { OpenEntry } from '../stores/open-workspaces-store';

export function swarmRowContext(entry: OpenEntry, currentWorkspaceId: string | null, openedWorkspaceId?: string | null, entries: readonly OpenEntry[] = []): string | null {
  if (!entry.contents.includes('swarm')) return null;
  if (entry.swarmWorkspaceId) return entry.swarmWorkspaceId;
  if (openedWorkspaceId && !entries.some(e => e.key !== entry.key && e.swarmWorkspaceId === openedWorkspaceId)) return openedWorkspaceId;
  return entry.workspaceId ?? currentWorkspaceId ?? 'default';
}
