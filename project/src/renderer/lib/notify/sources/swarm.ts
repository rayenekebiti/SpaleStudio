import { useSwarmStore } from '../../../stores/swarm-store';
import type { SwarmAgent } from '../../swarm/types';
import { onSwarmEvent } from '../../swarm/swarm-events';
import { raise } from '../centre';
import { swarmStallPhrase, swarmStatusPhrase, toneForRole } from '../phrasing';
import { oneLine } from '../phrasing';


interface Seen {
  status: SwarmAgent['status'];
}

const seen = new Map<string, Seen>();

function stalled(agent: SwarmAgent): void {
  const task = useSwarmStore.getState().swarms[agent.workspaceId]?.tasks.find((t) => t.id === agent.currentTaskId);
  const phrase = swarmStallPhrase(task?.title ?? agent.currentTaskId);
  raise({
    source: 'swarm',
    kind: phrase.kind,
    subject: `${agent.id}:stall`,
    actor: agent.label,
    predicate: phrase.predicate,
    body: phrase.body,
    tone: toneForRole(agent.role),
    target: {
      surface: 'swarm',
      entityId: agent.id,
      sessionId: agent.sessionId,
      workspaceId: agent.workspaceId,
    },
  });
}

function look(agent: SwarmAgent, first: boolean): void {
  const prev = seen.get(agent.id);
  const now: Seen = { status: agent.status };
  seen.set(agent.id, now);

  if (first || !prev) return;

  if (now.status !== prev.status && now.status !== 'done') {
    const phrase = swarmStatusPhrase(
      now.status,
      agent.status === 'error'
        ? agent.errorMessage ? oneLine(agent.errorMessage, 160) : undefined
        : agent.activityText ? oneLine(agent.activityText, 160) : undefined,
    );
    if (phrase) {
      raise({
        source: 'swarm',
        kind: phrase.kind,
        subject: agent.id,
        actor: agent.label,
        predicate: phrase.predicate,
        body: phrase.body,
        tone: toneForRole(agent.role),
        target: {
          surface: 'swarm',
          entityId: agent.id,
          sessionId: agent.sessionId,
          workspaceId: agent.workspaceId,
        },
        collapseNoun: 'agents',
      });
    }
  }

}

export function wireSwarmNotifications(): () => void {
  let first = true;

  const scan = (): void => {
    const { swarms } = useSwarmStore.getState();
    const live = new Set<string>();
    for (const record of Object.values(swarms)) {
      for (const agent of record.agents) {
        live.add(agent.id);
        look(agent, first);
      }
    }
    for (const id of seen.keys()) if (!live.has(id)) seen.delete(id);
    first = false;
  };

  scan();

  let lastRev = useSwarmStore.getState().rev;
  const offStore = useSwarmStore.subscribe((s) => {
    if (s.rev === lastRev) return;
    lastRev = s.rev;
    scan();
  });
  const offEvents = onSwarmEvent((e) => {
    if (e.type !== 'stuck' || e.strikes !== 1) return;
    const agent = useSwarmStore.getState().swarms[e.workspaceId]?.agents.find((a) => a.id === e.agentId);
    if (agent) stalled(agent);
  });
  return () => { offStore(); offEvents(); };
}
