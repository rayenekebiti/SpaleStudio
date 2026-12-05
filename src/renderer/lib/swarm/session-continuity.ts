import type { TerminalContinuation, TerminalSession } from '../../../shared/types';
import type { SwarmAgent, SwarmRecord } from './types';
import { entityOwnerKey } from '../../../shared/entity-names';
import { foreignHistoryKeys, isolationLog, type HistoryClaim } from '../entity-isolation';
import { useToastStore } from '../../stores/toast-store';

export const swarmHistoryOwner = (swarm: Pick<SwarmRecord, 'projectId' | 'workspaceId' | 'createdAt'>, agent: Pick<SwarmAgent, 'id'>): string =>
  JSON.stringify([swarm.projectId ?? '', swarm.workspaceId, swarm.createdAt, agent.id]);

export function ownsSwarmTerminal(workspaceId: string, agent: SwarmAgent, terminal: TerminalSession, scope: 'runtime' | 'launch' = 'runtime'): boolean {
  if (scope === 'launch') return agent.sessionId === terminal.id
    && (!terminal.workspaceId || terminal.workspaceId === workspaceId)
    && (agent.historyKey ? terminal.historyKey === agent.historyKey : !!agent.archiveId && terminal.archiveId === agent.archiveId);
  if (terminal.historyBindingValid === false || terminal.runtimeState === 'shell' || terminal.runtimeState === 'ended') return false;
  if (terminal.cliId && terminal.cliId !== agent.agentType) return false;
  return agent.sessionId === terminal.id
    && (!terminal.workspaceId || terminal.workspaceId === workspaceId)
    && (terminal.cliId ?? terminal.resourceProvider) === agent.agentType
    && (agent.historyKey ? terminal.historyKey === agent.historyKey : !!agent.archiveId && terminal.archiveId === agent.archiveId);
}

export async function prepareSwarmHistory(swarm: SwarmRecord, agent: SwarmAgent, resume: boolean,
  resolve = (key: string, archive?: string) => window.spalestudio.terminalContinuation(key, archive),
  uuid = () => crypto.randomUUID(),
  claim?: HistoryClaim,
  notify: (message: string) => void = message => useToastStore.getState().addToast('error', message),
): Promise<{ historyKey: string; historyOwner: string; archiveId?: string }> {
  const historyOwner = swarmHistoryOwner(swarm, agent);
  if (resume && agent.historyKey) {
    const owner = entityOwnerKey('swarm', swarm.workspaceId);
    if ((await foreignHistoryKeys(owner, [agent.historyKey], claim)).size > 0) {
      isolationLog(`refused line ${agent.historyKey} of agent ${agent.id} to ${owner}: it belongs to something else`);
      notify(`${agent.label}'s saved history belongs to something else, so it starts empty.`);
      return { historyKey: uuid(), historyOwner };
    }
  }
  if (resume && agent.historyKey && agent.historyOwner === historyOwner) return { historyKey: agent.historyKey, historyOwner, archiveId: agent.archiveId };
  let archiveId = resume ? agent.archiveId : undefined;
  if (resume && agent.historyKey) archiveId = (await resolve(agent.historyKey, archiveId)).latestArchiveId ?? archiveId;
  return { historyKey: uuid(), historyOwner, archiveId };
}

export class SwarmHistoryReconnectRequired extends Error {
  readonly code = 'SWARM_HISTORY_RECONNECT_REQUIRED';
  constructor(public archiveId: string, message: string) { super(message); }
}

export async function resolveSwarmHistory(input: {
  historyKey: string; archiveId?: string; provider: string; canResume: boolean; knownNativeSessionId?: string;
}, resolve = (key: string, archive?: string) => window.spalestudio.terminalContinuation(key, archive),
): Promise<{ history: TerminalContinuation; nativeId?: string }> {
  const history = await resolve(input.historyKey, input.archiveId);
  if (!history.latestArchiveId) {
    if (input.knownNativeSessionId) throw new Error('This saved agent has no verified terminal history. Its old conversation was kept; start a new session explicitly if needed.');
    return { history };
  }
  if (history.provider !== input.provider) throw new Error('The saved history belongs to a different agent provider.');
  if (history.resumeStatus === 'unpersisted') return { history };
  if ((history.resumeStatus === 'verified' || history.resumeStatus === 'unsupported') && history.nativeSessionId && input.canResume) return { history, nativeId: history.nativeSessionId };
  if (history.resumeStatus === 'missing' || history.resumeStatus === 'ambiguous') {
    const message = `The saved ${input.provider} conversation could not be resumed: SpaleStudio could not verify which conversation belongs to this terminal. Its history remains saved.`;
    if (history.historyBindingValid !== false && !history.nativeSessionId && input.canResume) {
      throw new SwarmHistoryReconnectRequired(history.latestArchiveId, message);
    }
    throw new Error(message);
  }
  throw new Error(`The saved ${input.provider} conversation could not be resumed (${history.resumeStatus ?? 'unverified'}). Its history remains saved.`);
}
