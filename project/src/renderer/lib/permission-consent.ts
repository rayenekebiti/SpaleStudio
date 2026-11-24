import { promptForTail, isNegativeOption, pickOneTimeOption, type AgentPrompt, type AgentPromptOption } from '../../shared/agent-prompt';
import { useTerminalStore } from '../stores/terminal-store';
import { useSwarmStore, SWARM_SELECT_AGENT_EVENT } from '../stores/swarm-store';
import { useNotificationStore, type SpaleNotification } from '../stores/notification-store';
import { permissionWitnesses, promptFingerprint } from './permission-witness';
import { permissionScreen, providerForSession, swarmAgentForSession } from './permission-context';
import { goToTarget } from './notify/centre';
import { writeTerminal } from './terminal-input';
export type PermissionNotification = Pick<SpaleNotification, 'id' | 'sessionId' | 'prompt' | 'promptId' | 'promptError' | 'target'>;
export async function answerPermission(n: PermissionNotification, action: 'accept' | 'decline'): Promise<'sent' | 'stale' | 'failed'> {
  return answerCurrentPrompt(n, (current) => action === 'accept' ? pickOneTimeOption(current) : current.options.find(isNegativeOption));
}

export async function answerPromptOption(n: PermissionNotification, index: number): Promise<'sent' | 'stale' | 'failed'> {
  if (!Number.isInteger(index) || index < 0) return 'stale';
  return answerCurrentPrompt(n, (current) => current.options[index]);
}

export async function answerCurrentPrompt(n: PermissionNotification, pick: (current: AgentPrompt) => AgentPromptOption | null | undefined,
  screenOf: (sessionId: string) => string | null = permissionScreen): Promise<'sent' | 'stale' | 'failed'> {
  if (!n.sessionId || !n.prompt || !n.promptId || n.promptError) return 'stale';
  const session = useTerminalStore.getState().sessions.find(s => s.id === n.sessionId);
  if (!session || !session.isActive) return 'stale';
  const stillOffered = useNotificationStore.getState().history.some(item => item.id === n.id && item.promptId === n.promptId && item.prompt);
  if (!stillOffered) return 'stale';
  const provider = providerForSession(n.sessionId);
  const screen = screenOf(n.sessionId);
  const current = screen === null ? null : promptForTail(screen, provider);
  if (!current || promptFingerprint(current) !== promptFingerprint(n.prompt)
    || !permissionWitnesses.matches(n.sessionId, n.promptId, session.pid, provider, current)) return 'stale';
  const choice = pick(current);
  if (!choice || !choice.keys || /^[\r\n]+$/.test(choice.keys)) return 'stale';
  permissionWitnesses.forget(n.sessionId);
  try {
    await writeTerminal(n.sessionId, choice.keys);
  } catch {
    useNotificationStore.setState(state => {
      const retain = (item: SpaleNotification): SpaleNotification => item.id === n.id && item.promptId === n.promptId
        ? { ...item, promptError: 'The response could not be confirmed. Open the terminal to check its current request.' }
        : item;
      return { notifications: state.notifications.map(retain), history: state.history.map(retain) };
    });
    return 'failed';
  }
  useNotificationStore.getState().clearPrompts(n.sessionId, n.promptId);
  return 'sent';
}
export function showPermissionTerminal(n: PermissionNotification): void {
  const owned = n.sessionId ? swarmAgentForSession(n.sessionId) : undefined;
  if (owned) {
    useSwarmStore.getState().openSaved(owned.swarm.workspaceId);
    goToTarget({ surface: 'swarm', workspaceId: owned.swarm.workspaceId });
    setTimeout(() => window.dispatchEvent(new CustomEvent(SWARM_SELECT_AGENT_EVENT, {
      detail: { workspaceId: owned.swarm.workspaceId, agentId: owned.agent.id, terminal: true },
    })), 100);
  } else if (n.target) goToTarget(n.target);
  else if (n.sessionId) useTerminalStore.getState().setActive(n.sessionId);
  useNotificationStore.getState().markRead(n.id);
}
