import type { TerminalSession } from '../../../shared/types';
import type { OpenEntry } from '../../stores/open-workspaces-store';
import type { SwarmRecord } from '../swarm/types';
import { ownsSwarmTerminal } from '../swarm/session-continuity';

export interface AgentBrowserOwner { scope: string; label: string }
export function agentBrowserOwner(session: TerminalSession | undefined, rows: readonly OpenEntry[],
  swarms: readonly SwarmRecord[], currentWorkspaceId: string | null, projectId: string | null,
  remote = false): AgentBrowserOwner | null {
  if (!session || session.chatOwned || session.isActive === false || session.runtimeState === 'ended') return null;
  if (!remote && session.runtimeState === 'shell') return null;
  const claimed = swarms.flatMap(swarm => swarm.agents.filter(agent => agent.sessionId === session.id).map(agent => ({ swarm, agent })));
  if (claimed.length) {
    const matches = claimed.filter(({ swarm, agent }) => (swarm.projectId ?? null) === projectId && ownsSwarmTerminal(swarm.workspaceId, agent, session))
      .flatMap(({ swarm, agent }) => rows.filter(row => row.contents.includes('swarm') && row.swarmWorkspaceId === swarm.workspaceId)
        .map(row => ({ scope: `row:${row.key}`, label: agent.label })));
    return matches.length === 1 ? matches[0] : null;
  }
  if (session.type !== 'agent' && !remote) return null;
  const owners = rows.filter(row => row.contents.includes('terminals') && !row.spaceDraftId &&
    (session.workspaceId ? row.workspaceId === session.workspaceId : !session.background && row.workspaceId === (currentWorkspaceId ?? undefined)));
  return owners.length === 1 ? { scope: `row:${owners[0].key}`, label: session.name || session.cliId || 'Agent' } : null;
}
