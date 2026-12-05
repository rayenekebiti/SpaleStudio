import { emptyWorkspaces, inactiveEmptyWorkspaceIds } from './empty-workspaces-rules';
import { isWorkspaceOpenInFlight, onWorkspaceOpenSettled, useEnhancedWorkspaceStore } from './enhanced-workspace-store';
import { useFileExplorerStore } from './file-explorer-store';
import { isRowTrackingSuspended, useOpenWorkspacesStore } from './open-workspaces-store';
import { useDockStore } from './dock-store';
import { useFloatingStore } from './floating-store';
import { useProjectStore } from './project-store';
import { useSwarmStore } from './swarm-store';
import { useTerminalStore } from './terminal-store';
import { swarmController } from '../lib/swarm/controller';
import { useToastStore } from './toast-store';
import { hasRightPanelWindows, useRightPanelStore } from '../components/right-panel/right-panel-store';
import { hasRightPanelUnsaved } from '../lib/right-panel-owners';

export { emptyWorkspaces } from './empty-workspaces-rules';
export type { EmptySweepInput, EmptySweepVerdict } from './empty-workspaces-rules';

let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let emptiedWorkspaceId: string | null = null;

export async function sweepEmptyWorkspaces(): Promise<string[]> {
  if (running) { again = true; return []; }
  const pid = useProjectStore.getState().currentProject?.metadata.id ?? null;
  const arm = window.spalestudio?.workspaceWindows;
  if (!pid || !arm) return [];
  running = true;
  try {
    const counts = await arm(pid);
    if ((useProjectStore.getState().currentProject?.metadata.id ?? null) !== pid) return [];
    const windows = new Map<string, number>();
    for (const c of counts ?? []) if (c && typeof c.id === 'string' && typeof c.windows === 'number') windows.set(c.id, c.windows);
    const ws = useEnhancedWorkspaceStore.getState();
    const verdict = emptyWorkspaces({
      saved: ws.workspaceList.filter((w) => w.projectId === pid || w.projectId == null),
      windows,
      currentWorkspaceId: ws.currentWorkspaceId,
      liveTerminals: useTerminalStore.getState().sessions.filter((s) => !s.background).length,
      entries: useOpenWorkspacesStore.getState().entries,
      swarmWorkspaceIds: new Set(Object.keys(useSwarmStore.getState().swarms)),
      now: Date.now(),
    });
    const id = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
    const closed = id && verdict.remove.includes(id) && closeWorkspaceWithNoWindows();
    return closed ? [id] : [];
  } catch (e) {
    console.warn('[workspace] empty sweep failed', e);
    return [];
  } finally {
    running = false;
    if (again) { again = false; scheduleEmptyWorkspaceSweep(); }
  }
}

export function closeWorkspaceWithNoWindows(): boolean {
  if (!emptiedWorkspaceId) return false;
  if (isWorkspaceOpenInFlight()) return false;
  if (useTerminalStore.getState().sessions.some((s) => !s.background)) return false;
  if (useFileExplorerStore.getState().openFiles.length > 0) return false;

  const ws = useEnhancedWorkspaceStore.getState();
  const id = ws.currentWorkspaceId;
  if (!id || id !== emptiedWorkspaceId) return false;

  const ow = useOpenWorkspacesStore.getState();
  const rows = ow.entries.filter((e) => e.workspaceId === id);
  if (rows.some((e) => e.contents.some((k) => k !== 'terminals'))) return false;
  if (rows.some(e => hasRightPanelWindows(`row:${e.key}`) || hasRightPanelUnsaved(`row:${e.key}`))) return false;

  emptiedWorkspaceId = null;
  const swarms = Object.entries(useSwarmStore.getState().swarms);
  const swarmSessions = new Set(swarms.flatMap(([, swarm]) => swarm.agents.map((a) => a.sessionId)));
  for (const [key, swarm] of swarms) {
    if (key !== id && !swarm.agents.some((a) => a.workspaceId === id)) continue;
    void swarmController.stopAll(key, { mode: 'hard', reason: 'close', activityText: 'Closed', haltWorkspace: true, preserveProgress: true })
      .then(() => swarmController.detach(key))
      .catch((error) => {
        console.warn('[workspace] background agents did not stop cleanly', error);
        useToastStore.getState().addToast('error', 'The workspace closed, but some agents could not be stopped.');
      });
  }
  const terminals = useTerminalStore.getState();
  for (const session of terminals.sessions) {
    if (session.workspaceId === id && !session.chatOwned && !swarmSessions.has(session.id)) {
      terminals.removeSession(session.id);
    }
  }
  for (const e of rows) ow.close(e.key);
  if (useEnhancedWorkspaceStore.getState().currentWorkspaceId === id) {
    useEnhancedWorkspaceStore.setState({ currentWorkspace: null, currentWorkspaceId: null, isDirty: false });
  }
  console.log(`[workspace] closed ${id} — nothing left open in it`);
  return true;
}

export function closeInactiveEmptyWorkspaces(projectId: string): string[] {
  if (isWorkspaceOpenInFlight() || isRowTrackingSuspended() || useProjectStore.getState().isRestoringWorkspace
    || useProjectStore.getState().currentProject?.metadata.id !== projectId) return [];
  const ws = useEnhancedWorkspaceStore.getState();
  const terminals = useTerminalStore.getState();
  const rows = useOpenWorkspacesStore.getState();
  const workspaceProjects = new Map(ws.workspaceList.map(w => [w.id, w.projectId]));
  for (const [id, data] of Object.entries(ws.workspaceRecovery)) {
    if (!workspaceProjects.has(id)) workspaceProjects.set(id, data.projectId ?? null);
  }
  const liveWorkspaceIds = new Set(terminals.sessions.flatMap(s => (!s.background || s.workspaceParked) && s.workspaceId ? [s.workspaceId] : []));
  const protectPanel = (config: any) => {
    if (!config || typeof config !== 'object') return;
    const owner = config.workspaceId ?? config.session?.workspaceId;
    if (typeof owner === 'string') liveWorkspaceIds.add(owner);
    const sessionId = config.sessionId ?? config.session?.id ?? config.placement?.hostSessionId;
    const session = terminals.sessions.find(s => s.id === sessionId);
    if (session?.workspaceId) liveWorkspaceIds.add(session.workspaceId);
  };
  for (const panel of Object.values(useFloatingStore.getState().floatingPanels)) protectPanel(panel.config);
  try {
    useDockStore.getState().getModel().visitNodes(node => {
      if (node.getType() === 'tab') protectPanel((node as import('flexlayout-react').TabNode).getConfig());
    });
  } catch { return []; }
  for (const [id, swarm] of Object.entries(useSwarmStore.getState().swarms)) {
    liveWorkspaceIds.add(id);
    for (const agent of swarm.agents) if (agent.workspaceId) liveWorkspaceIds.add(agent.workspaceId);
  }
  for (const row of rows.entries) {
    if (row.workspaceId && (hasRightPanelWindows(`row:${row.key}`) || hasRightPanelUnsaved(`row:${row.key}`))) {
      liveWorkspaceIds.add(row.workspaceId);
    }
  }
  const ids = inactiveEmptyWorkspaceIds({ projectId, currentWorkspaceId: ws.currentWorkspaceId,
    entries: rows.entries, workspaceProjects, liveWorkspaceIds });
  for (const id of ids) {
    for (const session of useTerminalStore.getState().sessions) {
      if (session.workspaceId === id && session.background && !session.chatOwned) terminals.removeSession(session.id);
    }
    for (const row of useOpenWorkspacesStore.getState().entries.filter(row => row.workspaceId === id)) rows.close(row.key);
  }
  if (ids.length) {
    const recovery = { ...useEnhancedWorkspaceStore.getState().workspaceRecovery };
    for (const id of ids) delete recovery[id];
    useEnhancedWorkspaceStore.setState({ workspaceRecovery: recovery });
  }
  return ids;
}

export function scheduleEmptyWorkspaceSweep(delayMs = 150): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void sweepEmptyWorkspaces(); }, delayMs);
}

export function scheduleEmptyWorkspaceClose(delayMs = 0): void {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { closeTimer = null; closeWorkspaceWithNoWindows(); }, delayMs);
}

let wired = false;

export function wireEmptyWorkspaceSweep(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  onWorkspaceOpenSettled(closeInactiveEmptyWorkspaces);
  useEnhancedWorkspaceStore.subscribe((s, prev) => {
    if (s.currentWorkspaceId !== prev.currentWorkspaceId) emptiedWorkspaceId = null;
    if (s.workspaceList !== prev.workspaceList || s.currentWorkspaceId !== prev.currentWorkspaceId) scheduleEmptyWorkspaceSweep();
  });
  useTerminalStore.subscribe((s, prev) => {
    const visible = s.sessions.filter((t) => !t.background).length;
    const before = prev.sessions.filter((t) => !t.background).length;
    if (visible === before) return;
    if (before > 0 && visible === 0 && !isWorkspaceOpenInFlight()) {
      emptiedWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
    }
    if (visible > 0) emptiedWorkspaceId = null;
    if (visible === 0) {
      scheduleEmptyWorkspaceSweep();
      scheduleEmptyWorkspaceClose();
    }
  });
  useFileExplorerStore.subscribe((s, prev) => {
    if (s.openFiles.length === prev.openFiles.length) return;
    scheduleEmptyWorkspaceSweep();
    if (s.openFiles.length === 0 && !isWorkspaceOpenInFlight()) {
      emptiedWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
      scheduleEmptyWorkspaceClose();
    }
  });
  useRightPanelStore.subscribe((s, prev) => {
    if (s.states === prev.states) return;
    scheduleEmptyWorkspaceSweep();
    if (emptiedWorkspaceId) scheduleEmptyWorkspaceClose();
    const projectId = useProjectStore.getState().currentProject?.metadata.id;
    if (projectId) closeInactiveEmptyWorkspaces(projectId);
  });
  useOpenWorkspacesStore.subscribe((s, prev) => {
    if (s.entries !== prev.entries) {
      scheduleEmptyWorkspaceSweep();
      if (emptiedWorkspaceId) scheduleEmptyWorkspaceClose();
    }
  });
  scheduleEmptyWorkspaceSweep();
}
