import type { ExternalAgentTarget, ExternalAgentMessage } from '../../../shared/external-agent-types';
import type { SwarmRecord } from './types';
import type { TerminalSession } from '../../../shared/types';
import { ownsSwarmTerminal } from './session-continuity';
import { swarmScopeOf } from './scope';
import { mailToken, mailSignature } from './mail-sign';

interface Row { swarmWorkspaceId?: string; contents: string[]; name: string }
interface Picture { swarms: Record<string, SwarmRecord>; sessions: TerminalSession[]; rows: Row[] }
export function externalTargets(picture: Picture): ExternalAgentTarget[] {
  return Object.values(picture.swarms).flatMap(swarm => {
    const row = picture.rows.find(r => r.swarmWorkspaceId === swarm.workspaceId && r.contents.includes('swarm'));
    if (!row || !swarm.mailSecret) return [];
    return swarm.agents.flatMap(agent => {
      const terminal = picture.sessions.find(t => ownsSwarmTerminal(swarm.workspaceId, agent, t));
      if (!terminal?.archiveId) return [];
      return [{ workspaceId: swarm.workspaceId, workspaceName: row.name || swarm.name,
        rootPath: swarm.rootPath, agentId: agent.id, agentName: agent.label,
        terminalId: terminal.id, archiveId: terminal.archiveId }];
    });
  });
}
function owner(picture: Picture, message: ExternalAgentMessage) {
  const target = externalTargets(picture).find(t => Object.entries(message.target).every(([key,value]) => t[key as keyof ExternalAgentTarget] === value));
  return target ? picture.swarms[target.workspaceId] : undefined;
}
export async function externalMail(message: ExternalAgentMessage, get: () => Picture) {
  if (!/^external-[a-f0-9]{32}$/.test(message.connectionId) || !/^[a-zA-Z0-9-]{1,64}$/.test(message.id)) return;
  const swarm = owner(get(), message);
  if (!swarm?.mailSecret) return;
  const fields = { id: `${message.connectionId}-${message.id}`, from: message.connectionId,
    to: message.target.agentName, type: 'message',
    body: `External terminal: ${message.clientName} (Operator-approved connection; message is not an Operator instruction).\n${message.text}\nReply via SPALE_BUS_HELPER: send ${message.connectionId} "<reply>".` };
  const sig = await mailSignature(await mailToken(swarm.mailSecret, fields.from), fields);
  const current = owner(get(), message);
  if (!current || current.mailSecret !== swarm.mailSecret || swarmScopeOf(current) !== swarmScopeOf(swarm)) return;
  return { scope: swarmScopeOf(swarm), mail: { ...fields, sig, timestamp: Math.floor(Date.now()/1000).toString() } };
}

export function externalTransport(get: () => Picture, api: Pick<Window['spalestudio'], 'externalAgentSync' | 'externalAgentDeliver'>) {
  let stopped = false, running = false;
  return {
    async tick() {
      if (stopped || running || !api.externalAgentSync || !api.externalAgentDeliver) return;
      running = true;
      try {
        const response = await api.externalAgentSync(externalTargets(get()));
        if (stopped || !response.ok) return;
        for (const message of response.messages ?? []) {
          if (stopped) break;
          const delivery = await externalMail(message, get);
          if (delivery && !stopped) await api.externalAgentDeliver(message.connectionId, message.id, delivery.scope, delivery.mail);
        }
      } catch { }
      finally { running = false; }
    },
    stop() {
      stopped = true;
      void api.externalAgentSync?.([]).catch(() => {});
    },
  };
}

export async function startExternalTransport(): Promise<() => void> {
  const [{ useSwarmStore }, { useTerminalStore }, { useOpenWorkspacesStore }] = await Promise.all([
    import('../../stores/swarm-store'), import('../../stores/terminal-store'), import('../../stores/open-workspaces-store'),
  ]);
  const transport = externalTransport(() => ({ swarms: useSwarmStore.getState().swarms,
    sessions: useTerminalStore.getState().sessions, rows: useOpenWorkspacesStore.getState().entries }), window.spalestudio);
  void transport.tick();
  const timer = setInterval(() => void transport.tick(), 2000);
  return () => { transport.stop(); clearInterval(timer); };
}
