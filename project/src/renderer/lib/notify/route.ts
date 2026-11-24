import type { NotificationRoute, TerminalSession } from '../../../shared/types';
import type { SpaleNotification } from '../../stores/notification-store';
import type { OpenEntry } from '../../stores/open-workspaces-store';
import type { SwarmAgent } from '../swarm/types';
import type { NotifyTarget } from './types';
import { workspaceTerminals } from '../../stores/sidebar-rows';

type RoutedNotification = Pick<SpaleNotification, 'id' | 'target' | 'sessionId' | 'agentId'>;

export function notificationRoute(n: RoutedNotification): NotificationRoute | undefined {
  if (n.target || n.sessionId || n.agentId != null) return { kind: 'notification', id: n.id };
}

export function notificationRouteId(route: unknown): string | undefined {
  if (!route || typeof route !== 'object') return;
  const value = route as Partial<NotificationRoute>;
  if (value.kind !== 'notification' || typeof value.id !== 'string'
    || !/^notif_[A-Za-z0-9_]{1,122}$/.test(value.id)) return;
  return value.id;
}

export function routedNotification<T extends RoutedNotification>(route: unknown, history: readonly T[]): T | undefined {
  const id = notificationRouteId(route);
  return id ? history.find(n => n.id === id) : undefined;
}

export function notificationTarget(n: Pick<SpaleNotification, 'target' | 'sessionId' | 'agentId'>, sessions: readonly TerminalSession[]): NotifyTarget | undefined {
  if (n.target) return n.target;
  const session = sessions.find(s => n.sessionId ? s.id === n.sessionId : n.agentId != null && s.type === 'agent' && s.agentId === n.agentId);
  return session ? { surface: 'space', sessionId: session.id, workspaceId: session.workspaceId } : undefined;
}

export interface TargetState {
  sessions: readonly TerminalSession[];
  rows: readonly OpenEntry[];
  currentWorkspaceId: string | null;
  openedSwarmWorkspaceId: string | null;
  swarms: Record<string, { agents: readonly Pick<SwarmAgent, 'id' | 'sessionId' | 'lastSessionId'>[] }>;
}

export type OpenTarget =
  | { surface: 'space'; row: OpenEntry; sessionId: string }
  | { surface: 'swarm'; row: OpenEntry; workspaceId: string; agentId?: string }
  | { surface: 'board'; row: OpenEntry; tabId?: string };

export function resolveOpenTarget(target: NotifyTarget, state: TargetState): OpenTarget | undefined {
  if (target.surface === 'space') {
    const session = state.sessions.find(s => s.id === target.sessionId && !s.chatOwned);
    if (!session || (target.workspaceId && session.workspaceId && target.workspaceId !== session.workspaceId)) return;
    const row = state.rows.find(r => !r.spaceDraftId && r.contents.includes('terminals')
      && (!target.workspaceId || (r.workspaceId ?? 'default') === target.workspaceId)
      && workspaceTerminals([session], r.workspaceId, state.currentWorkspaceId).length === 1);
    return row ? { surface: 'space', row, sessionId: session.id } : undefined;
  }
  if (target.surface === 'swarm') {
    const workspaceId = target.workspaceId ?? state.openedSwarmWorkspaceId;
    if (!workspaceId) return;
    const record = state.swarms[workspaceId];
    if (!record) return;
    const agent = target.entityId ? record.agents.find(a => a.id === target.entityId)
      : target.sessionId ? record.agents.find(a => (a.sessionId ?? a.lastSessionId) === target.sessionId) : undefined;
    if ((target.entityId || target.sessionId) && !agent) return;
    if (target.sessionId && (agent?.sessionId ?? agent?.lastSessionId) !== target.sessionId) return;
    const row = state.rows.find(r => r.contents.includes('swarm')
      && (r.swarmWorkspaceId ?? r.workspaceId ?? state.currentWorkspaceId ?? 'default') === workspaceId);
    return row ? { surface: 'swarm', row, workspaceId, agentId: agent?.id } : undefined;
  }
  if (target.surface === 'board') {
    const row = state.rows.find(r => r.contents.includes('board')
      && (r.workspaceId ?? 'default') === (target.workspaceId ?? state.currentWorkspaceId ?? 'default'));
    return row ? { surface: 'board', row, tabId: row.toolWindows?.find(w => w.kind === 'board')?.id } : undefined;
  }
}
