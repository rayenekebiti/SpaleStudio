import { useProjectStore } from '../../stores/project-store';
import { PARK_SPACE_SETUP_EVENT } from '../../stores/space-stage-store';
import { toolWindowKind } from '../../lib/tool-windows';
import { Actions, type TabSetNode } from 'flexlayout-react';
import type { TerminalSession } from '../../../shared/types';
import { agentDisplayName } from '../../../shared/agent-clis';
import { useTerminalStore } from '../../stores/terminal-store';
import { useDockStore } from '../../stores/dock-store';
import { useFloatingStore } from '../../stores/floating-store';
import { ensureWorkspace, useOpenWorkspacesStore, KIND_LABEL, TOOL_TAB, type OpenEntry, type ToolKind } from '../../stores/open-workspaces-store';
import { rowHoldsCurrentGrid, rowIsElsewhere, workspaceTerminals, type FocusTarget } from '../../stores/sidebar-rows';
import { SWARM_SELECT_AGENT_EVENT } from '../../stores/swarm-store';
import type { SwarmAgent, SwarmRole } from '../../lib/swarm/types';
import { RIGHT_PANEL_VIEW_LABELS, useRightPanelStore, type RightPanelView } from '../right-panel/right-panel-store';
import { useBrowserStore, type BrowserTab } from '../browser/browser-store';
import { useAndroidStore } from '../../stores/android-store';
import { emulatorSidebarLabel } from '../../lib/android/emulator-sidebar-label';
import type { MarkKind } from './home-marks';
import { openMarkKind, type OpenItemKind } from './open-marks';


export type OpenItemMark = { open: OpenItemKind; ssh?: boolean } | { tool: MarkKind } | { role: SwarmRole } | { rightPanel: RightPanelView };

export type OpenItemState = 'running' | 'idle' | 'stopped';

export type ClosableView =
  | { what: 'tool'; kind: ToolKind; tabId?: string }
  | { what: 'terminal'; sessionId: string; pid?: number }
  | { what: 'browser'; tabId: string }
  | { what: 'emulator'; scope: string }
  | { what: 'right-panel'; scope: string; view?: RightPanelView }
  | { what: 'space-setup'; draftId?: string };

export interface OpenItem {
  id: string;
  mark: OpenItemMark;
  label: string;
  detail?: string;
  active: boolean;
  focused: boolean;
  state?: OpenItemState;
  focus: () => void;
  closes?: ClosableView;
  browser?: { tabs: readonly BrowserTab[]; activeTabId: string | null; pick: (id: string) => void };
  nested?: boolean;
}

export interface OpenThread {
  id: string;
  label: string;
  role: SwarmRole;
  state: OpenItemState;
}

export function agentState(a: Pick<SwarmAgent, 'status' | 'sessionId'>): OpenItemState {
  if (!a.sessionId || a.status === 'done' || a.status === 'error') return 'stopped';
  return a.status === 'running' || a.status === 'spawning' ? 'running' : 'idle';
}

export const OPEN_STATE_LABEL: Record<OpenItemState, string> = {
  running: 'Running',
  idle: 'Idle',
  stopped: 'Stopped',
};

export interface OpenItemsInput {
  entry: OpenEntry;
  currentWorkspaceId: string | null;
  sessions: readonly TerminalSession[];
  activeTerminalId: string | null;
  browserTabs: readonly BrowserTab[];
  activeBrowserTabId: string | null;
  browserWorkspaceId: string;
  threads: readonly OpenThread[] | null;
  swarmWorkspaceId?: string | null;
  focusTarget: FocusTarget;
  remotes?: Readonly<Record<string, { cli?: string; where: string }>>;
  stages?: Partial<Record<ToolKind, string>>;
  spaceStage?: { step: string } | null;
  dockedTools: readonly ToolKind[];
}

function basename(p: string | null | undefined): string {
  if (!p) return '';
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
}

export function hostLabel(url: string): string {
  try {
    const u = new URL(url);
    if (!u.hostname) return url;
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return url;
  }
}

export { rowHoldsCurrentGrid };

export function rowSwarmWorkspaceId(entry: OpenEntry, currentWorkspaceId: string | null): string | null {
  if (!entry.contents.includes('swarm')) return null;
  return entry.swarmWorkspaceId ?? entry.workspaceId ?? currentWorkspaceId ?? 'default';
}

export function terminalLabel(s: TerminalSession): string {
  const name = s.name?.trim();
  if (name) return name;
  if (s.type === 'agent') return agentDisplayName(s.cliId);
  return basename(s.cwd) || basename(s.shell) || 'Terminal';
}

async function frontRow(entry: OpenEntry): Promise<boolean> {
  const projectId=useProjectStore.getState().currentProject?.metadata.id;
  if (!(await ensureWorkspace(entry.workspaceId))) return false;
  if(projectId!==useProjectStore.getState().currentProject?.metadata.id || !useOpenWorkspacesStore.getState().entries.some(row=>row.key===entry.key && row.workspaceId===entry.workspaceId))return false;
  const ow = useOpenWorkspacesStore.getState();
  if (ow.activeKey !== entry.key) ow.activate(entry.key);
  return true;
}

function showTab(tabId: string, alone: boolean): void {
  const dock = useDockStore.getState();
  try {
    const model = dock.model;
    const node = model.getNodeById(tabId);
    if (!node) return;
    const parent = node.getParent?.() as TabSetNode | undefined;
    const max = model.getMaximizedTabset();
    if (max && parent && max.getId() !== parent.getId()) model.doAction(Actions.maximizeToggle(max.getId()));
    model.doAction(Actions.selectTab(tabId));
    if (alone && parent && typeof parent.isMaximized === 'function' && !parent.isMaximized()) {
      model.doAction(Actions.maximizeToggle(parent.getId()));
    }
    dock.bump();
  } catch { }
}

const TOOL_OF_TAB: Record<string, ToolKind> = Object.fromEntries(
  Object.entries(TOOL_TAB).map(([kind, tab]) => [tab, kind as ToolKind]),
);

export function toolOfTab(tabId: string): ToolKind | null {
  return TOOL_OF_TAB[tabId] ?? toolWindowKind(tabId);
}

export function sessionOfTab(tabId: string): string | null {
  for (const prefix of ['dock_terminal_', 'dock_agent_']) {
    if (tabId.startsWith(prefix)) return tabId.slice(prefix.length) || null;
  }
  return null;
}

export function showTerminal(id: string): void {
  const term = useTerminalStore.getState();
  if (term.minimizedIds.has(id)) term.restoreSession(id); else term.setActive(id);
  showTab(`dock_terminal_${id}`, false);
  showTab(`dock_agent_${id}`, false);
}

export function showSwarmAgent(workspaceId: string, agentId: string): void {
  const dock = useDockStore.getState();
  if (dock.model.getNodeById(TOOL_TAB.swarm)) showTab(TOOL_TAB.swarm, false);
  else dock.toggleSwarm();
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(SWARM_SELECT_AGENT_EVENT, { detail: { workspaceId, agentId } }));
  }, 0);
}

export async function focusTerminal(entry: OpenEntry, id: string): Promise<void> {
  if (!(await frontRow(entry))) return;
  useOpenWorkspacesStore.getState().setFrontView(entry.key,'workspace');
  window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
  showTerminal(id);
}

export async function focusBrowserTab(entry: OpenEntry, id?: string): Promise<void> {
  if (!(await frontRow(entry))) return;
  const scope = `row:${entry.key}`;
  useBrowserStore.getState().hydrate(scope, entry.workspaceId);
  const browser = useBrowserStore.getState();
  if (id) {
    if (!browser.tabs.some(tab => tab.id === id)) return;
    browser.activateTab(id);
  }
  const rp = useRightPanelStore.getState();
  rp.setWorkspace(`row:${entry.key}`);
  rp.setView('browser');
  rp.setCollapsed(false);
}

export async function focusTool(entry: OpenEntry, kind: ToolKind, tabId?: string): Promise<void> {
  if(tabId && (kind==='board' || kind==='memory')) {
    if(!useOpenWorkspacesStore.getState().entries.find(row=>row.key===entry.key)?.toolWindows?.some(window=>window.id===tabId && window.kind===kind)) return;
    await useOpenWorkspacesStore.getState().routeToolWindow(kind,tabId);
    return;
  }
  if (!(await frontRow(entry))) return;
  useOpenWorkspacesStore.getState().setFrontView(entry.key,'workspace');
  window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
  const tab = tabId ?? TOOL_TAB[kind];
  if (tabId && !useOpenWorkspacesStore.getState().entries.find(row=>row.key===entry.key)?.toolWindows?.some(window=>window.id===tabId)) return;
  if (useFloatingStore.getState().floatingPanels[tab]) return;
  showTab(tab, entry.kind !== 'terminals');
}

export async function focusThread(entry: OpenEntry, workspaceId: string, agentId: string): Promise<void> {
  await focusTool(entry, 'swarm');
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(SWARM_SELECT_AGENT_EVENT, { detail: { workspaceId, agentId } }));
  }, 0);
}

export function openItemsFor(input: OpenItemsInput): OpenItem[] {
  const { entry, currentWorkspaceId, focusTarget } = input;
  const out: OpenItem[] = [];

  const ownStage = entry.kind !== 'terminals' && !entry.toolWindows?.some(window=>window.kind===entry.kind) ? input.stages?.[entry.kind as ToolKind] : undefined;
  if (ownStage) {
    const k = entry.kind as ToolKind;
    out.push({
      id: 'stage',
      mark: { tool: k },
      label: ownStage,
      active: false,
      focused: focusTarget.what === 'tool' && focusTarget.kind === k,
      focus: () => { void focusTool(entry, k); },
    });
  }

  if (input.spaceStage) {
    out.push({
      id: 'space-stage',
      mark: { tool: 'space' },
      label: input.spaceStage.step,
      active: true,
      focused: true,
      focus: () => {},
      closes: { what: 'space-setup' },
    });
  }

  if (!entry.spaceDraftId && entry.contents.includes('terminals')) {
    for (const s of workspaceTerminals(input.sessions, entry.workspaceId, currentWorkspaceId)) {
      const remote = input.remotes?.[s.id];
      out.push({
        id: `t:${s.id}`,
        mark: remote
          ? { open: remote.cli ? openMarkKind(remote.cli) : s.type === 'agent' ? openMarkKind(s.cliId) : 'terminal', ssh: true }
          : { open: s.type === 'agent' ? openMarkKind(s.cliId) : 'terminal' },
        label: terminalLabel(s),
        detail: remote ? `Over ssh on ${remote.where}` : s.cwd || undefined,
        active: s.id === input.activeTerminalId,
        focused: focusTarget.what === 'terminal' && focusTarget.sessionId === s.id,
        focus: () => { void focusTerminal(entry, s.id); },
        closes: { what: 'terminal', sessionId: s.id, pid: s.pid },
      });
    }
  }

  const browserIsOurs = input.browserWorkspaceId === `row:${entry.key}`
    || (rowHoldsCurrentGrid(entry, currentWorkspaceId) && input.browserWorkspaceId === (currentWorkspaceId || 'default'));
  const tabs = browserIsOurs ? input.browserTabs ?? [] : [];
  const scope = `row:${entry.key}`;
  const rightPanel = useRightPanelStore.getState();
  const shown = rightPanel.displayedView;
  const panelIsOurs = !rightPanel.collapsed && rightPanel.workspaceId === scope && shown?.workspaceId === scope;
  if (tabs.length || (panelIsOurs && shown?.view === 'browser')) {
    const selected = tabs.find(tab => tab.id === input.activeBrowserTabId);
    out.push({
      id: 'r:browser',
      mark: { open: 'browser' },
      label: selected?.title?.trim() || 'Browser',
      detail: selected?.url,
      active: !!panelIsOurs && shown?.view === 'browser',
      focused: false,
      focus: () => { void focusBrowserTab(entry); },
      browser: { tabs, activeTabId: selected?.id ?? null, pick: id => { void focusBrowserTab(entry, id); } },
      ...(panelIsOurs && shown?.view === 'browser' ? { closes: { what: 'right-panel' as const, scope, view: 'browser' as const } } : {}),
    });
  }

  if (panelIsOurs && shown && shown.view !== 'browser') {
    const view = shown.view;
    out.push({
      id: 'r:right-panel', mark: { rightPanel: view },
      label: view === 'emulator' ? emulatorSidebarLabel(useAndroidStore.getState(), scope) : RIGHT_PANEL_VIEW_LABELS[view],
      active: true, focused: false,
      focus: () => { void (async () => {
        if (!(await frontRow(entry))) return;
        const panel = useRightPanelStore.getState();
        panel.setWorkspace(scope); panel.setView(view); panel.setCollapsed(false);
      })(); },
      closes: view === 'emulator' ? { what: 'emulator', scope } : { what: 'right-panel', scope },
    });
  }

  const swarmWs = input.swarmWorkspaceId ?? rowSwarmWorkspaceId(entry, currentWorkspaceId);
  const threadsAt = out.length;
  const threadItems: OpenItem[] = [];
  if (swarmWs && input.threads) {
    for (const th of input.threads) {
      threadItems.push({
        id: `s:${th.id}`,
        mark: { role: th.role },
        label: th.label,
        active: false,
        focused: false,
        state: th.state,
        focus: () => { void focusThread(entry, swarmWs, th.id); },
      });
    }
  }

  for (const window of entry.toolWindows ?? []) {
    const dock=useDockStore.getState();
    const selected=dock.model.getActiveTabset()?.getSelectedNode()?.getId() === window.id;
    out.push({id:`p:${window.id}`,mark:{tool:window.kind},label:window.title || KIND_LABEL[window.kind],active:selected,
      focused:selected && focusTarget.what==='tool' && focusTarget.kind===window.kind,
      focus:()=>{void focusTool(entry,window.kind,window.id);},closes:{what:'tool',kind:window.kind,tabId:window.id}});
  }

  for (const panel of entry.workspacePanels ?? []) {
    if(entry.toolWindows?.some(w=>w.id===panel.id) || panel.component==='spale-swarm')continue;
    const selected=useDockStore.getState().model.getActiveTabset()?.getSelectedNode()?.getId()===panel.id;
    out.push({id:`window:${panel.id}`,mark:{tool:'space'},label:panel.name,active:selected,focused:selected,
      focus:()=>{void (async()=>{if(!await ensureWorkspace(entry.workspaceId))return;const rows=useOpenWorkspacesStore.getState();if(!rows.entries.some(r=>r.key===entry.key))return;rows.activate(entry.key);useDockStore.getState().activateTab(panel.id);})();}});
  }

  for (const k of entry.contents) {
    if (k === 'terminals' || k === 'windows' || k === entry.kind || entry.toolWindows?.some(window=>window.kind===k)) continue;
    if (!rowIsElsewhere(entry, currentWorkspaceId) && !input.dockedTools.includes(k)) continue;
    out.push({
      id: `p:${k}`,
      mark: { tool: k },
      label: input.stages?.[k] ?? KIND_LABEL[k],
      active: false,
      focused: focusTarget.what === 'tool' && focusTarget.kind === k,
      focus: () => { void focusTool(entry, k); },
      closes: { what: 'tool', kind: k },
    });
  }

  const swarmLine = entry.kind === 'swarm' ? -1 : out.findIndex(item => item.id === 'p:swarm');
  if (swarmLine >= 0) out.splice(swarmLine + 1, 0, ...threadItems.map(item => ({ ...item, nested: true })));
  else out.splice(threadsAt, 0, ...threadItems);

  return out;
}
