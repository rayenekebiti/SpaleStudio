import type { TerminalSession } from '../../../shared/types';
import type { SpaleNotification } from '../../stores/notification-store';

export interface FocusApprovalAgent {
  sessionId: string;
  label: string;
  accent?: string;
}

export interface FocusApproval {
  key: string;
  agent: FocusApprovalAgent;
  notification: SpaleNotification;
}

export function focusApprovals(
  agents: readonly FocusApprovalAgent[],
  sessions: readonly TerminalSession[],
  history: readonly SpaleNotification[],
): FocusApproval[] {
  const members = new Map(agents.map(agent => [agent.sessionId, agent]));
  const live = new Set(sessions.filter(session => members.has(session.id) && session.isActive
    && session.runtimeState !== 'shell' && session.runtimeState !== 'ended').map(session => session.id));
  const latest = new Map<string, SpaleNotification>();
  for (const item of history) {
    if (!item.sessionId || !live.has(item.sessionId) || !item.prompt || !item.promptId) continue;
    const previous = latest.get(item.sessionId);
    if (!previous || item.timestamp >= previous.timestamp) latest.set(item.sessionId, item);
  }
  return Array.from(latest.values())
    .filter(item => item.prompt?.kind === 'permission')
    .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    .map(notification => ({
      key: JSON.stringify([notification.sessionId, notification.id, notification.promptId]),
      agent: members.get(notification.sessionId!)!,
      notification,
    }));
}
