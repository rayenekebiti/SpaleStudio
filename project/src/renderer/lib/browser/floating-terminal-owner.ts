import type { TerminalSession } from '../../../shared/types';
import type { OpenEntry } from '../../stores/open-workspaces-store';
import type { ProjectFloatingPanel } from '../../stores/floating-store';
import type { SwarmRecord } from '../swarm/types';
import { workspaceTerminals } from '../../stores/sidebar-rows';

export interface FloatingTerminalOwnerStamp {
  rowKey: string;
  workspaceId: string | null;
  projectId: string | null;
}

export function captureFloatingTerminalOwner(session: TerminalSession | undefined, rows: readonly OpenEntry[],
  activeKey: string | null, currentWorkspaceId: string | null, projectId: string | null): FloatingTerminalOwnerStamp | null {
  if (!session || session.workspaceId) return null;
  const row = rows.find(row => row.key === activeKey && !row.spaceDraftId && row.contents.includes('terminals'));
  if (!row || !workspaceTerminals([session], row.workspaceId, currentWorkspaceId).length) return null;
  return { rowKey: row.key, workspaceId: row.workspaceId ?? null, projectId };
}

export function floatingTerminalOwner(
  request: { panelId: string; sessionId: string },
  panels: Readonly<Record<string, ProjectFloatingPanel>>,
  sessions: readonly TerminalSession[],
  rows: readonly OpenEntry[],
  swarms: readonly SwarmRecord[],
  projectId: string | null,
): OpenEntry | null {
  const panel = panels[request.panelId];
  if (!panel || panel.panelId !== request.panelId || !['terminal', 'agent'].includes(panel.component)) return null;
  const snapshot = panel.config?.session as TerminalSession | undefined;
  const sessionId = snapshot?.id ?? panel.config?.sessionId;
  if (!sessionId || sessionId !== request.sessionId
    || (panel.config?.sessionId !== undefined && panel.config.sessionId !== sessionId)) return null;
  const live = sessions.find(session => session.id === sessionId);
  if (live && snapshot && ((snapshot.historyKey && live.historyKey !== snapshot.historyKey)
    || (snapshot.archiveId && live.archiveId && live.archiveId !== snapshot.archiveId))) return null;
  const session = live ?? snapshot;
  if (!session || session.chatOwned) return null;

  const claims = swarms.flatMap(swarm => swarm.agents
    .filter(agent => agent.sessionId === session.id).map(agent => ({ swarm, agent })));
  if (claims.length) {
    const matches = claims.filter(({ swarm, agent }) => (swarm.projectId ?? null) === projectId
      && (!session.workspaceId || session.workspaceId === swarm.workspaceId)
      && (agent.historyKey ? agent.historyKey === session.historyKey : !!agent.archiveId && agent.archiveId === session.archiveId))
      .flatMap(({ swarm }) => rows.filter(row => !row.spaceDraftId && row.contents.includes('swarm')
        && row.swarmWorkspaceId === swarm.workspaceId));
    return matches.length === 1 ? matches[0] : null;
  }
  if (!session.workspaceId) {
    const stamp = panel.config?.terminalLinkOwner as FloatingTerminalOwnerStamp | null | undefined;
    if (!stamp || stamp.projectId !== projectId) return null;
    const matches = rows.filter(row => row.key === stamp.rowKey && !row.spaceDraftId
      && row.contents.includes('terminals') && (row.workspaceId ?? null) === stamp.workspaceId);
    return matches.length === 1 ? matches[0] : null;
  }
  const matches = rows.filter(row => !row.spaceDraftId && row.contents.includes('terminals')
    && row.workspaceId === session.workspaceId);
  return matches.length === 1 ? matches[0] : null;
}
