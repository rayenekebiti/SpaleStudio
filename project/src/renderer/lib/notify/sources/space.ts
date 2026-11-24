import { useAgentStatusStore } from '../../../stores/agent-status-store';
import { useTerminalStore } from '../../../stores/terminal-store';
import { useEnhancedWorkspaceStore } from '../../../stores/enhanced-workspace-store';
import { raise } from '../centre';
import { oneLine } from '../phrasing';


const seenError = new Set<string>();

function nameOf(sessionId: string): string {
  const session = useTerminalStore.getState().sessions.find((s) => s.id === sessionId);
  return session?.name || 'Agent';
}

export function wireSpaceNotifications(): () => void {
  for (const [id, entry] of Object.entries(useAgentStatusStore.getState().agents)) {
    if (entry.status === 'error') seenError.add(id);
  }

  return useAgentStatusStore.subscribe((s) => {
    for (const [id, entry] of Object.entries(s.agents)) {
      if (entry.status !== 'error') {
        seenError.delete(id);
        continue;
      }
      if (seenError.has(id)) continue;
      seenError.add(id);
      raise({
        source: 'space',
        kind: 'error',
        subject: id,
        actor: nameOf(id),
        predicate: 'could not finish',
        body: entry.error ? oneLine(entry.error, 160) : undefined,
        target: {
          surface: 'space',
          sessionId: id,
          workspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId ?? undefined,
        },
        collapseNoun: 'agents',
      });
    }
  });
}
