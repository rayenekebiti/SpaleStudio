import { useNotificationStore } from '../stores/notification-store';
import { useTerminalStore } from '../stores/terminal-store';
import { permissionPatternFor } from '../../shared/agent-clis';

export function sessionHasOpenPrompt(sessionId: string): boolean {
  return useNotificationStore.getState().notifications.some((n) => n.sessionId === sessionId && !!n.prompt);
}

export function menuInTail(cliId: string | undefined | null, recentTail: string): boolean {
  return recentTail !== '' && permissionPatternFor(cliId).test(recentTail);
}

export function awaitingPermissionMenu(sessionId: string, recentTail?: string, cliId?: string | null): boolean {
  if (sessionHasOpenPrompt(sessionId)) return true;
  if (!recentTail) return false;
  const id = cliId ?? useTerminalStore.getState().sessions.find((s) => s.id === sessionId)?.cliId;
  return menuInTail(id, recentTail);
}
