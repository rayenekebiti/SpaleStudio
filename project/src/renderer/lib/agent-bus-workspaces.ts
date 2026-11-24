import { useOpenWorkspacesStore, KIND_LABEL, type OpenEntry } from '../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useTerminalStore } from '../stores/terminal-store';
import { sidebarRows, workspaceTerminals, type SavedWorkspaceRef } from '../stores/sidebar-rows';
import { terminalLabel } from '../components/layout/open-items';
import type { TerminalSession } from '../../shared/types';

export interface BusWorkspace {
  id: string;
  name: string;
  terminals: { id: string; name: string }[];
}

export function busWorkspaces(
  entries: readonly OpenEntry[], saved: readonly SavedWorkspaceRef[],
  sessions: readonly TerminalSession[], currentWorkspaceId: string | null,
): BusWorkspace[] {
  const names = new Map(sidebarRows(entries, saved).flatMap(r => r.entryKey ? [[r.entryKey, r.name] as const] : []));
  return entries
    .filter(e => !e.spaceDraftId && e.contents.includes('terminals'))
    .map(e => ({
      id: e.workspaceId ?? e.key,
      name: names.get(e.key)?.trim() || e.workspaceName?.trim() || KIND_LABEL[e.kind] || 'Workspace',
      terminals: workspaceTerminals(sessions, e.workspaceId, currentWorkspaceId)
        .map(s => ({ id: s.id, name: terminalLabel(s) })),
    }));
}

export function wireAgentBusWorkspaces(): () => void {
  const api = window.spalestudio;
  if (!api.agentBusSetWorkspaces || api.isFloatingWindow?.()) return () => {};
  let sent = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const push = () => {
    timer = undefined;
    const list = busWorkspaces(useOpenWorkspacesStore.getState().entries,
      useEnhancedWorkspaceStore.getState().workspaceList, useTerminalStore.getState().sessions,
      useEnhancedWorkspaceStore.getState().currentWorkspaceId);
    const text = JSON.stringify(list);
    if (text === sent) return;
    sent = text;
    void api.agentBusSetWorkspaces!(list).catch(() => { sent = ''; });
  };
  const schedule = () => { timer ??= setTimeout(push, 250); };
  const offs = [useOpenWorkspacesStore.subscribe(schedule), useEnhancedWorkspaceStore.subscribe(schedule),
    useTerminalStore.subscribe(schedule)];
  schedule();
  return () => { offs.forEach(off => off()); if (timer) clearTimeout(timer); };
}
