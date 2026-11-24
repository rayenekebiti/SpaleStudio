import type { TerminalSession } from '../../../shared/types';
import type { OpenEntry } from '../../stores/open-workspaces-store';
import type { SwarmRecord } from '../swarm/types';
import { ownsSwarmTerminal } from '../swarm/session-continuity';

export interface FocusScope {
  key: string;
  rootPath: string | null;
  workspaceId: string | null;
  swarmWorkspaceId: string | null;
  terminalIds: readonly string[];
}
export function createFocusScope(input: {
  workspaceKey: string; rootPath: string | null; row?: OpenEntry | null;
  currentWorkspaceId: string | null; sessions: readonly TerminalSession[];
  openedSwarmWorkspaceId?: string | null;
}): FocusScope {
  const { row } = input;
  const rowMatches = !!row && input.workspaceKey === `row:${row.key}`;
  const workspaceId = rowMatches && row.contents.includes('terminals') ? row.workspaceId ?? null : null;
  const swarmWorkspaceId = rowMatches && row.contents.includes('swarm')
    ? row.swarmWorkspaceId ?? input.openedSwarmWorkspaceId ?? null : null;
  const terminalIds = rowMatches && row.contents.includes('terminals') ? input.sessions.filter(session =>
    !session.chatOwned && (!session.background || session.workspaceParked)
    && (session.workspaceId ? session.workspaceId === workspaceId
      : !session.background && workspaceId === input.currentWorkspaceId)).map(session => session.id) : [];
  return { key: input.workspaceKey, rootPath: input.rootPath, workspaceId, swarmWorkspaceId, terminalIds };
}

export function focusSessionGeneration(session: TerminalSession): string {
  return JSON.stringify([session.id, session.createdAt, session.pid, session.runtimeProcessId,
    session.runtimeState, session.type, session.cliId, session.historyKey, session.archiveId]);
}

export function focusScopeSessions(scope: FocusScope, sessions: readonly TerminalSession[],
  swarms: Readonly<Record<string, SwarmRecord>>): TerminalSession[] {
  const grid = new Set(scope.terminalIds);
  const ownSwarm = scope.swarmWorkspaceId ? swarms[scope.swarmWorkspaceId] : undefined;
  const candidates = new Map<string, Array<{ swarm: SwarmRecord; agent: SwarmRecord['agents'][number] }>>();
  for (const swarm of Object.values(swarms)) for (const agent of swarm.agents) {
    if (!agent.sessionId) continue;
    const owners = candidates.get(agent.sessionId) ?? [];
    owners.push({ swarm, agent }); candidates.set(agent.sessionId, owners);
  }
  return sessions.filter(session => {
    if (!session.isActive || session.chatOwned || session.runtimeState === 'shell' || session.runtimeState === 'ended') return false;
    const rosterOwners = (candidates.get(session.id) ?? []).filter(({ swarm, agent }) => ownsSwarmTerminal(swarm.workspaceId, agent, session));
    if (rosterOwners.length) return !!ownSwarm && rosterOwners.some(({ swarm }) => swarm === ownSwarm);
    if (session.background && !session.workspaceParked) return false;
    return session.type === 'agent' && grid.has(session.id)
      && (session.workspaceId ? session.workspaceId === scope.workspaceId : true);
  });
}
