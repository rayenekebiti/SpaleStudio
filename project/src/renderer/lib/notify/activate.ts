import { useNotificationStore, notificationNeedsAction, type SpaleNotification } from '../../stores/notification-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { openDiagnosticReport } from '../../stores/diagnostic-report-dialog-store';
import { goToTarget } from './centre';
import { notificationRouteId, notificationTarget, routedNotification } from './route';

export function activateNotification(n: SpaleNotification): void {
  const store = useNotificationStore.getState();
  store.markRead(n.id);
  if (openDiagnosticReport(n)) return;
  const target = notificationTarget(n, useTerminalStore.getState().sessions);
  if (target) goToTarget(target);
  if (!notificationNeedsAction(n) && !n.diagnosticId) store.closeToast(n.id);
}

export function activateNotificationRoute(route: unknown): void {
  const notification = routedNotification(route, useNotificationStore.getState().history);
  if (notification) activateNotification(notification);
  const id = notificationRouteId(route);
  const bridge = window.spalestudio as typeof window.spalestudio & {
    notificationAckRoute?: (id: string) => Promise<unknown>;
  };
  if (id) void bridge.notificationAckRoute?.(id).catch(() => undefined);
}
