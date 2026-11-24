import { terminalInstances, useTerminalStore } from '../stores/terminal-store';
import { useSwarmStore } from '../stores/swarm-store';
import { ownsSwarmTerminal } from './swarm/session-continuity';
import { offscreenTerminal } from './offscreen-screens';
export function swarmAgentForSession(sessionId: string) {
  const session = useTerminalStore.getState().sessions.find(s => s.id === sessionId);
  if (!session) return undefined;
  for (const swarm of Object.values(useSwarmStore.getState().swarms)) {
    if (!session.workspaceId || session.workspaceId !== swarm.workspaceId) continue;
    const agent = swarm.agents.find(a => ownsSwarmTerminal(swarm.workspaceId, a, session));
    if (agent) return { agent, swarm };
  }
  return undefined;
}
export function providerForSession(sessionId: string): string | undefined {
  return swarmAgentForSession(sessionId)?.agent.agentType
    ?? useTerminalStore.getState().sessions.find(s => s.id === sessionId)?.cliId;
}
export function permissionScreen(sessionId: string): string | null {
  const term = terminalInstances.get(sessionId) ?? offscreenTerminal(sessionId);
  if (!term) return null;
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = buffer.baseY; row < buffer.baseY + term.rows; row++) {
    const line = buffer.getLine(row); if (line) lines.push(line.translateToString(true));
  }
  return lines.join('\n');
}
