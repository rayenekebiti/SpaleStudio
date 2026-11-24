import { parseWorkspacePanels, workspacePanelKind, type WorkspacePanel } from '../lib/workspace-panel-model';
import { rebindMemoryCloseGuards } from '../lib/memory/close-guards';
import { removeSpaceSetupDraft, retainSpaceSetupDrafts } from '../lib/space-setup-drafts';
import { remapToolWindowConfig, parseToolWindows, parseToolWindowState, toolWindowKind, type ToolWindow, type ToolWindowKind, type ToolWindowState } from '../lib/tool-windows';
import { consumeRightPanelCloseApproval, confirmRightPanelClose, runRightPanelCleanup } from '../lib/right-panel-owners';
import { openEmulatorPanel } from '../components/right-panel/right-panel-store';
import { create } from 'zustand';
import { SPACE_SETUP_REMOVED_EVENT, SPACE_SETUP_ROWS_RESTORED_EVENT, OPEN_SPACE_SETUP_EVENT, PARK_SPACE_SETUP_EVENT } from './space-stage-store';
import { type TabNode, Actions, type TabSetNode } from 'flexlayout-react';
import { useEnhancedWorkspaceStore } from './enhanced-workspace-store';
import { useProjectStore } from './project-store';
import { useTerminalStore } from './terminal-store';
import { useDockStore } from './dock-store';
import { useFloatingStore } from './floating-store';
import { useToastStore } from './toast-store';
import { landingAfterRowGone, rowIsElsewhere, toolDestination, toolListedHere, workspaceTerminals } from './sidebar-rows';
import { useDestinationStore } from './destination-store';
import { swarmPoppedOutElsewhere } from '../lib/swarm-popout-state';


export type OpenKind =
  | 'terminals' | 'windows' | 'swarm' | 'chat' | 'board' | 'memory' | 'skills' | 'emulator'
  | 'dashboard' | 'routines' | 'plugins';

export interface SavedSpaceOpenToken {
  token: number;
  rowKey: string;
  draftId: string;
  workspaceId: string;
  cold: boolean;
}

export interface OpenEntry {
  workspacePanels?: WorkspacePanel[];
  spaceDraftId?: string;
  toolWindows?: ToolWindow[];
  frontView?: string;
  key: string;
  kind: OpenKind;
  name: string;
  workspaceId?: string;
  swarmWorkspaceId?: string;
  contents: OpenKind[];
  renamed: boolean;
  workspaceName?: string;
}

export type ToolKind = Exclude<OpenKind, 'terminals' | 'windows'>;
export const DESTINATION_ROW_KINDS: ReadonlySet<OpenKind> = new Set(['dashboard', 'routines', 'plugins', 'skills']);
export const UNLISTED_ROW_KINDS: ReadonlySet<OpenKind> = new Set(['chat', 'emulator']);
export const TOOL_KINDS: ToolKind[] = [
  'swarm', 'board', 'memory',
];

export const TOOL_TAB: Record<ToolKind, string> = {
  swarm: 'dock_spale_swarm',
  chat: 'dock_spale_chat',
  board: 'dock_spale_board',
  memory: 'dock_spale_memory',
  skills: 'dock_spale_skills',
  emulator: 'dock_android_preview',
  dashboard: 'dock_spale_dashboard',
  routines: 'dock_spale_routines',
  plugins: 'dock_spale_plugins',
};

const LS_KEY = 'spale.open-workspaces';
export const KIND_LABEL: Record<OpenKind, string> = {
  terminals: 'SpaleSpace', windows: 'Workspace', swarm: 'SpaleSwarm', chat: 'SpaleChat', board: 'SpaleBoard',
  memory: 'SpaleMemory', emulator: 'Emulator',
  skills: 'Addons', dashboard: 'Dashboard', routines: 'Spale Buds', plugins: 'Plugins',
};

export function newKey(): string {
  return `ow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function isKind(v: unknown): v is OpenKind {
  return typeof v === 'string' && v in KIND_LABEL;
}

function autoName(e: Pick<OpenEntry, 'kind' | 'contents' | 'workspaceName'>): string {
  const first = e.contents[0] ?? e.kind;
  if (first === 'terminals') return e.workspaceName?.trim() || KIND_LABEL.terminals;
  return KIND_LABEL[first];
}

function settle(e: OpenEntry): OpenEntry {
  const kind: OpenKind = e.contents[0] ?? e.kind;
  const name = e.renamed && e.name.trim() ? e.name : autoName(e);
  const workspaceId = e.contents.includes('terminals') ? e.workspaceId : undefined;
  if (kind === e.kind && name === e.name && workspaceId === e.workspaceId) return e;
  return { ...e, kind, name, workspaceId };
}

export interface OpenRowsSnapshot {
  entries: OpenEntry[];
  activeKey: string | null;
}

export function parseRows(v: unknown): OpenRowsSnapshot {
  try {
    if (!v || typeof v !== 'object') return { entries: [], activeKey: null };
    const doc = v as { entries?: Partial<OpenEntry>[]; activeKey?: string | null };
    return separateToolWorkspaces(parseRowsInner(doc));
  } catch {
    return { entries: [], activeKey: null };
  }
}

function separateToolWorkspaces(snapshot: OpenRowsSnapshot): OpenRowsSnapshot {
  const entries: OpenEntry[]=[];
  const keys=new Set(snapshot.entries.map(row=>row.key));
  let activeKey=snapshot.activeKey;
  for (const row of snapshot.entries) {
    const retained=(row.toolWindows ?? []).filter(window=>window.workspaceWindow);
    const windows=(row.toolWindows ?? []).filter(window=>!window.workspaceWindow);
    if (!windows.length || (windows.length===1 && row.contents.length===1 && row.contents[0]===windows[0].kind)) { entries.push(row);continue; }
    const movedKinds=new Set(windows.map(window=>window.kind));
    const contents=row.contents.filter(kind=>!movedKinds.has(kind as ToolWindowKind) || retained.some(window=>window.kind===kind));
    if (contents.length) entries.push(settle({...row,contents,toolWindows:retained.length ? retained : undefined,frontView:'workspace'}));
    windows.forEach((window,index)=>{
      let key=!contents.length && index===0 ? row.key : 'window:'+window.id;
      if (key!==row.key) { const base=key;let suffix=1;while(keys.has(key))key=base+':'+suffix++;keys.add(key); }
      const keepName=!contents.length && index===0 && row.renamed;
      entries.push({key,kind:window.kind,name:keepName?row.name:KIND_LABEL[window.kind],
        contents:[window.kind],renamed:!!keepName,toolWindows:[window],frontView:window.id});
      if (snapshot.activeKey===row.key && (row.frontView===window.id || (!contents.length && index===0 && !windows.some(w=>w.id===row.frontView)))) activeKey=key;
    });
  }
  return {entries,activeKey};
}
function read(): OpenRowsSnapshot {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { entries: [], activeKey: null };
    return parseRows(JSON.parse(raw));
  } catch {
    return { entries: [], activeKey: null };
  }
}

function parseRowsInner(v: { entries?: Partial<OpenEntry>[]; activeKey?: string | null }): OpenRowsSnapshot {
  {
    const seenTools = new Set<string>();
    const seenWindows = new Set<string>();
    const seenPanels = new Set<string>();
    const entries: OpenEntry[] = [];
    for (const row of v.entries ?? []) {
      if (!row || typeof row.key !== 'string' || !isKind(row.kind)) continue;
      const contents = Array.isArray(row.contents)
        ? row.contents.filter((k): k is OpenKind => isKind(k) && !DESTINATION_ROW_KINDS.has(k) && !UNLISTED_ROW_KINDS.has(k))
        : DESTINATION_ROW_KINDS.has(row.kind) || UNLISTED_ROW_KINDS.has(row.kind) ? [] : [row.kind];
      const workspacePanels = parseWorkspacePanels(row.workspacePanels,seenPanels);
      const swarmWorkspaceId = typeof row.swarmWorkspaceId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.swarmWorkspaceId) ? row.swarmWorkspaceId : undefined;
      const spaceDraftId = typeof row.spaceDraftId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.spaceDraftId) && contents.includes('terminals') && !row.workspaceId && !swarmWorkspaceId ? row.spaceDraftId : undefined;
      const toolWindows = parseToolWindows(row.toolWindows, seenWindows);
      for (const window of toolWindows) if (!contents.includes(window.kind)) contents.push(window.kind);
      const kept = contents.filter((k) => {
        if (k === 'windows') return workspacePanels.length > 0;
        if (k === 'terminals' || toolWindows.some(window => window.kind === k)) return true;
        const identity = k === 'swarm' && swarmWorkspaceId ? `swarm:${swarmWorkspaceId}` : k;
        if (seenTools.has(identity)) return false;
        seenTools.add(identity);
        return true;
      });
      if (kept.length === 0) continue;
      const name = typeof row.name === 'string' ? row.name : '';
      const legacyTyped = row.renamed === undefined && row.kind !== 'terminals'
        && name.trim() !== '' && name !== KIND_LABEL[row.kind];
      entries.push(settle({
        key: row.key,
        ...(toolWindows.length ? {toolWindows} : {}),
        ...(workspacePanels.length ? {workspacePanels} : {}),
        ...((row.frontView === 'workspace' || toolWindows.some(window => window.id === row.frontView) || workspacePanels.some(panel=>panel.id===row.frontView)) ? {frontView:row.frontView} : {}),
        ...(spaceDraftId ? {spaceDraftId} : {}),
        kind: row.kind,
        name,
        workspaceId: typeof row.workspaceId === 'string' ? row.workspaceId : undefined,
        swarmWorkspaceId: kept.includes('swarm') ? swarmWorkspaceId : undefined,
        contents: kept,
        renamed: row.renamed === true || legacyTyped,
        workspaceName: typeof row.workspaceName === 'string' ? row.workspaceName
          : row.kind === 'terminals' && name ? name : undefined,
      }));
    }
    const activeKey = entries.some((e) => e.key === v.activeKey) ? (v.activeKey ?? null) : entries[entries.length - 1]?.key ?? null;
    return { entries, activeKey };
  }
}

function persist(entries: OpenEntry[], activeKey: string | null): boolean {
  try { localStorage.setItem(LS_KEY, JSON.stringify({ entries, activeKey })); return true; } catch { return false; }
}

export function persistOpenRows(): boolean {
  const {entries,activeKey}=useOpenWorkspacesStore.getState();
  return persist(entries,activeKey);
}


let suspended = 0;
let rebaseline: (() => void) | null = null;
let refreshTrackingBaseline: (() => void) | null = null;

const closedWhileSuspended = new Map<string, OpenEntry>();
let settleClosedWhileSuspended: (() => boolean) | null = null;
let flushRows: (() => void) | null = null;
function closedRowFor(entry: Pick<OpenEntry, 'key' | 'workspaceId' | 'swarmWorkspaceId' | 'contents'>): boolean {
  if (closedWhileSuspended.has(entry.key)) return true;
  for (const row of closedWhileSuspended.values()) {
    if (entry.workspaceId && row.workspaceId === entry.workspaceId && entry.contents.includes('terminals')) return true;
    if (entry.swarmWorkspaceId && row.swarmWorkspaceId === entry.swarmWorkspaceId) return true;
  }
  return false;
}
export function closedWhileLoading(workspaceId: string): boolean {
  for (const row of closedWhileSuspended.values()) if (row.workspaceId === workspaceId) return true;
  return false;
}
export function forgetClosedWhileLoading(workspaceId: string): void {
  for (const [key, row] of closedWhileSuspended) if (row.workspaceId === workspaceId) closedWhileSuspended.delete(key);
}

export async function suspendRowTracking<T>(fn: () => Promise<T>): Promise<T> {
  suspended++;
  try {
    return await fn();
  } finally {
    const settledClosed = suspended === 1 && closedWhileSuspended.size > 0 && !!settleClosedWhileSuspended?.();
    if (suspended === 1) closedWhileSuspended.clear();
    suspended--;
    if (suspended === 0) {
      rebaseline?.();
      useOpenWorkspacesStore.getState().syncSwarmPresentation();
      if (settledClosed) flushRows?.();
    }
  }
}

let restoredRowsAfter = false;
export async function suspendRowTrackingRestoringRows<T>(fn: () => Promise<T>): Promise<T> {
  restoredRowsAfter = true;
  const projectId=useProjectStore.getState().currentProject?.metadata.id ?? null;
  const result=await suspendRowTracking(fn);
  if(projectId===(useProjectStore.getState().currentProject?.metadata.id ?? null)) {
    const ids=new Set(useOpenWorkspacesStore.getState().entries.flatMap(row=>row.spaceDraftId?[row.spaceDraftId]:[]));
    retainSpaceSetupDrafts(projectId,ids);
    window.dispatchEvent(new CustomEvent(SPACE_SETUP_ROWS_RESTORED_EVENT,{detail:{projectId}}));
  }
  return result;
}
export function isRowTrackingSuspended(): boolean { return suspended > 0; }

export function workAreaEmpty(): boolean {
  return useOpenWorkspacesStore.getState().entries.length === 0 && !useDockStore.getState().hasActivePanels();
}

let keepRowsAfter = false;
export async function suspendRowTrackingKeepingRows<T>(fn: () => Promise<T>): Promise<T> {
  keepRowsAfter = true;
  return suspendRowTracking(fn);
}

export async function ensureWorkspace(workspaceId: string | null | undefined): Promise<boolean> {
  const ws = useEnhancedWorkspaceStore.getState();
  if (!workspaceId || ws.currentWorkspaceId === workspaceId) return true;
  return ws.openWorkspace(workspaceId);
}

function recentWorkspaceIds(): string[] {
  return [...useEnhancedWorkspaceStore.getState().workspaceList]
    .sort((a, b) => (b.lastOpened ?? '').localeCompare(a.lastOpened ?? ''))
    .map((w) => w.id);
}

export function toolPresent(kind: ToolKind): boolean {
  if ((kind === 'board' || kind === 'memory') && currentToolWindows().some(window => window.kind === kind)) return true;
  const tab = TOOL_TAB[kind];
  try {
    if (useDockStore.getState().model.getNodeById(tab)) return true;
  } catch { }
  return !!useFloatingStore.getState().floatingPanels[tab];
}

function currentToolWindows(): Array<ToolWindow & {ownerRowKey:string}> {
  const out: Array<ToolWindow & {ownerRowKey:string}> = [];
  useDockStore.getState().model.visitNodes(node => {
    const kind=toolWindowKind(node.getId());
    const config=(node as {getConfig?:()=>any}).getConfig?.();
    if (kind && typeof config?.ownerRowKey === 'string') out.push({id:node.getId(),kind,ownerRowKey:config.ownerRowKey});
  });
  for (const panel of Object.values(useFloatingStore.getState().floatingPanels)) {
    const kind = toolWindowKind(panel.panelId);
    const ownerRowKey = panel.config?.ownerRowKey;
    if (kind && typeof ownerRowKey === 'string' && !out.some(window => window.id === panel.panelId)) {
      out.push({ id: panel.panelId, kind, ownerRowKey });
    }
  }
  return out;
}
interface OpenWorkspacesStore {
  entries: OpenEntry[];
  activeKey: string | null;
  createSwarmWorkspace: () => string | null;
  chooseSwarmForSetup: (draftId: string) => { rowKey: string; swarmWorkspaceId: string; restore: () => boolean } | null;
  ensureSpaceSetupRow: (draftId: string, name?: string, activate?: boolean) => string;
  cancelSpaceSetupRow: (draftId: string) => Promise<boolean>;
  completeSpaceSetupRow: (draftId: string) => void;
  beginSavedSpaceOpen: (draftId: string, workspaceId: string, name: string) => SavedSpaceOpenToken | null;
  finishSavedSpaceOpen: (opening: SavedSpaceOpenToken, success: boolean) => boolean;
  createToolWindow: (kind: ToolWindowKind, options?: { newWorkspace?: boolean }) => string | null;
  closeToolWindow: (rowKey: string, tabId: string) => Promise<boolean>;
  noteToolWindowClosed: (rowKey: string, tabId: string) => void;
  noteWorkspacePanelClosed: (tabId: string) => void;
  setToolWindowTitle: (tabId: string, title: string) => void;
  setToolWindowState: (tabId: string, state: ToolWindowState) => void;
  setFrontView: (rowKey: string, view: string) => void;
  toolWindowTarget: (kind: ToolWindowKind) => string;
  routeToolWindow: (kind: ToolWindowKind, targetTabId?: string) => Promise<string | null>;

  ensureSwarmWorkspaceRow: (swarmWorkspaceId: string) => boolean;
  openChatTab: () => void;
  morphActive: (kind: OpenKind, name?: string, workspaceId?: string) => void;
  retireLegacyEmulatorRows: () => void;
  ensureWorkspaceRow: (workspaceId: string, name: string, activate?: boolean) => void;
  noteOpened: (kind: ToolKind) => void;
  goToTool: (kind: ToolKind) => Promise<void>;
  noteClosed: (kind: OpenKind, entryKey?: string) => void;
  reconcileRowsWithDock: () => void;
  syncSwarmPresentation: () => void;
  activate: (key: string) => void;
  parkSelection: () => void;
  close: (key: string, options?: {landOnDashboard?: boolean}) => void;
  rename: (key: string, name: string) => void;
  reorder: (keys: string[]) => void;
  exportRows: () => OpenRowsSnapshot;
  importRows: (v: unknown) => void;
  focusRestoredRow: () => void;
}

export const useOpenWorkspacesStore = create<OpenWorkspacesStore>((set, get) => {
  const initial = read();
  let savedOpenSequence = 0;
  const savedOpenRows = new Map<number, { opening: SavedSpaceOpenToken; previous: OpenEntry; projectId: string | null }>();
  let flushScheduled = false;

  const commit = (entries: OpenEntry[], activeKey: string | null) => {
    persist(entries, activeKey);
    set({ entries, activeKey });
    if (suspended === 0 && !flushScheduled) {
      flushScheduled = true;
      const projectId = useProjectStore.getState().currentProject?.metadata.id;
      queueMicrotask(() => {
        flushScheduled = false;
        if (suspended > 0 || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
        useProjectStore.getState().markDirty();
        window.dispatchEvent(new Event('spalestudio:flush-session'));
      });
    }
  };
  flushRows = () => { const { entries, activeKey } = get(); commit(entries, activeKey); };

  settleClosedWhileSuspended = () => {
    const { entries } = get();
    const floating = useFloatingStore.getState().floatingPanels;
    const dock = useDockStore.getState();
    let settled = false;
    for (const row of closedWhileSuspended.values()) {
      if (entries.some(e => e.key === row.key || (!!row.workspaceId && e.workspaceId === row.workspaceId && e.contents.includes('terminals')))) continue;
      settled = true;
      for (const window of row.toolWindows ?? []) {
        if (!floating[window.id] && dock.model.getNodeById(window.id)) { try { dock.removeTab(window.id); } catch { } }
      }
      if (row.contents.includes('swarm') && !entries.some(e => e.contents.includes('swarm'))
        && !floating[TOOL_TAB.swarm] && dock.model.getNodeById(TOOL_TAB.swarm)) {
        try { dock.removeTab(TOOL_TAB.swarm); } catch { }
      }
      if (row.contents.includes('terminals') && !row.spaceDraftId && row.workspaceId) {
        const term = useTerminalStore.getState();
        const ws = useEnhancedWorkspaceStore.getState();
        const own = new Set(workspaceTerminals(term.sessions, row.workspaceId, ws.currentWorkspaceId).map(s => s.id));
        for (const s of term.sessions) {
          if (!s.chatOwned && (own.has(s.id) || s.workspaceId === row.workspaceId)) term.removeSession(s.id);
        }
        const recovery = { ...ws.workspaceRecovery };
        delete recovery[row.workspaceId];
        useEnhancedWorkspaceStore.setState({ workspaceRecovery: recovery,
          ...(ws.currentWorkspaceId === row.workspaceId ? { currentWorkspaceId: null, currentWorkspace: null, isDirty: false } : {}) });
      }
    }
    return settled;
  };

  const swarmIsFloating = (rowKey?: string) => {
    if (swarmPoppedOutElsewhere(rowKey)) {
      useToastStore.getState().addToast('warning', 'Attach the SpaleSwarm window back before creating or selecting another Swarm workspace.', 6500);
      return true;
    }
    if (!useFloatingStore.getState().floatingPanels[TOOL_TAB.swarm]) return false;
    useToastStore.getState().addToast('warning', 'Dock the existing SpaleSwarm panel back before creating or selecting another Swarm workspace.', 6500);
    return true;
  };

  const setMaximized = (tab: string | null) => {
    const dock = useDockStore.getState();
    try {
      const model = dock.model;
      const max = model.getMaximizedTabset();
      if (!tab) {
        if (max) model.doAction(Actions.maximizeToggle(max.getId()));
        dock.bump();
        return;
      }
      const node = model.getNodeById(tab);
      const parent = node?.getParent?.() as TabSetNode | undefined;
      if (!parent || typeof parent.isMaximized !== 'function') return;
      if (max && max.getId() !== parent.getId()) model.doAction(Actions.maximizeToggle(max.getId()));
      if (!parent.isMaximized()) model.doAction(Actions.maximizeToggle(parent.getId()));
      dock.bump();
    } catch { }
  };

  const front = (kind: ToolKind) => {
    if (kind === 'chat') { useDestinationStore.getState().show('chat'); return; }
    const dock = useDockStore.getState();
    const active=get().entries.find(row=>row.key===get().activeKey);
    const selected=dock.model.getActiveTabset()?.getSelectedNode()?.getId();
    const window=active?.toolWindows?.find(window=>window.kind===kind && window.id===selected) ?? active?.toolWindows?.filter(window=>window.kind===kind).at(-1);
    const tab = window?.id ?? TOOL_TAB[kind];
    if (window && !dock.model.getNodeById(tab) && !useFloatingStore.getState().floatingPanels[tab]) {
      restoreOwnedWindows(active!);
    }
    if (useFloatingStore.getState().floatingPanels[tab]) return;
    if (dock.model.getNodeById(tab)) {
      dock.activateTab(tab);
    } else {
      const open: Record<ToolKind, (() => void) | undefined> = {
        swarm: dock.toggleSwarm,
        chat: () => useDestinationStore.getState().show('chat'),
        board: dock.toggleBoard,
        memory: dock.toggleMemory,
        skills: (dock as unknown as { toggleSkills?: () => void }).toggleSkills,
        emulator: (dock as unknown as { toggleAndroidPreview?: () => void }).toggleAndroidPreview,
        dashboard: dock.toggleDashboard,
        routines: dock.toggleRoutines,
        plugins: dock.togglePlugins,
      };
      open[kind]?.();
    }
    setMaximized(window && active?.kind === 'terminals' ? null : tab);
  };

  const hideForeignToolWindows = (active: OpenEntry) => {
    const dock = useDockStore.getState();
    const owned = new Set([...(active.toolWindows ?? []).map(window => window.id),...(active.workspacePanels ?? []).map(panel=>panel.id)]);
    const known = new Set(get().entries.flatMap(row => [...(row.toolWindows ?? []).map(window => window.id),...(row.workspacePanels ?? []).map(panel=>panel.id)]));
    const remove: string[] = [];
    dock.model.visitNodes(node => {
      const id = node.getId();
      if ((!toolWindowKind(id) && !known.has(id)) || owned.has(id)) return;
      if (id === TOOL_TAB.swarm && active.contents.includes('swarm')) return;
      const config = (node as {getConfig?:()=>{ownerRowKey?:unknown}}).getConfig?.();
      if (known.has(id) || typeof config?.ownerRowKey === 'string') remove.push(id);
    });
    if (!remove.length) return;
    suspended++;
    try {
      const openTabs = new Map(dock.openTabs);
      for (const id of remove) {
        dock.model.doAction(Actions.deleteTab(id));
        openTabs.delete(id);
      }
      useDockStore.setState({openTabs,_version:useDockStore.getState()._version + 1});
    } finally { suspended--; refreshTrackingBaseline?.(); }
  };

  const syncToolOwners = (entries:OpenEntry[]) => {
    const dock=useDockStore.getState();
    const project=useProjectStore.getState().currentProject?.metadata.id ?? 'none';
    let changed=false;
    for(const row of entries)for(const window of row.toolWindows ?? []){
      if(window.kind==='memory')rebindMemoryCloseGuards(`${project}:${window.id}`,row.key);
      const node=dock.model.getNodeById(window.id) as {getConfig?:()=>any}|undefined;
      if(node && node.getConfig?.()?.ownerRowKey!==row.key){
        dock.model.doAction(Actions.updateNodeAttributes(window.id,{config:remapToolWindowConfig(entries,window.id,node.getConfig?.())}));changed=true;
      }
    }
    const floats=useFloatingStore.getState().floatingPanels;
    let next= floats;
    for(const [id,panel] of Object.entries(floats)){
      const config=remapToolWindowConfig(entries,id,panel.config);
      if(config?.ownerRowKey!==panel.config?.ownerRowKey){if(next===floats)next={...floats};next[id]={...panel,config};}
    }
    if(next!==floats)useFloatingStore.setState({floatingPanels:next});
    if(changed)dock.bump();
  };

  const windowDispatchPark = () => window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
  const restoreOwnedWindows = (e: OpenEntry) => {
    suspended++;
    try { syncToolOwners(get().entries); } finally { suspended--; refreshTrackingBaseline?.(); }
    hideForeignToolWindows(e);
    if (rowIsElsewhere(e,useEnhancedWorkspaceStore.getState().currentWorkspaceId)) return;
    suspended++;
    try {
      const dock=useDockStore.getState();
      for (const panel of e.workspacePanels ?? []) {
        const node = dock.model.getNodeById(panel.id) as TabNode | undefined;
        if (!node && !useFloatingStore.getState().floatingPanels[panel.id]) {
          dock.addDockTab(panel.id,panel.name,panel.component,{...panel.config,ownerRowKey:e.key});
        } else if (panel.component === 'spale-swarm' && node?.getConfig()?.ownerRowKey !== e.key) {
          dock.model.doAction(Actions.updateNodeAttributes(panel.id,{config:{...panel.config,ownerRowKey:e.key}}));
          dock.bump();
        }
      }
      for (const window of e.toolWindows ?? []) if (!dock.model.getNodeById(window.id) && !useFloatingStore.getState().floatingPanels[window.id]) {
        dock.addDockTab(window.id,window.title || KIND_LABEL[window.kind],window.kind === 'memory' ? 'spalecontest-memory' : `spale-${window.kind}`,{ownerRowKey:e.key,toolInstanceId:window.id,toolWindowState:window.state});
      }
    } finally { suspended--; refreshTrackingBaseline?.(); }
  };

  const show = (e: OpenEntry) => {
    restoreOwnedWindows(e);
    const target=e.frontView === 'workspace' ? undefined
      : e.toolWindows?.find(window=>window.id===e.frontView) ?? e.toolWindows?.at(-1);
    if (target && !rowIsElsewhere(e,useEnhancedWorkspaceStore.getState().currentWorkspaceId)) {
      window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
      get().setFrontView(e.key,target.id);
      setMaximized(null);
      useDockStore.getState().activateTab(target.id);
      if(e.kind !== 'terminals') setMaximized(target.id);
      return;
    }
    if (e.spaceDraftId) {
      setMaximized(null);
      window.dispatchEvent(new CustomEvent(OPEN_SPACE_SETUP_EVENT,{detail:{draftId:e.spaceDraftId}}));
      return;
    }
    window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
    if (e.kind === 'terminals') {
      get().syncSwarmPresentation();
      setMaximized(null);
      const ws = useEnhancedWorkspaceStore.getState();
      if (e.workspaceId && ws.currentWorkspaceId !== e.workspaceId) {
        const wanted = e.workspaceId;
        const projectId=useProjectStore.getState().currentProject?.metadata.id;
        void ws.openWorkspace(wanted).then((ok) => {
          if(projectId!==useProjectStore.getState().currentProject?.metadata.id) return;
          const current=get().entries.find(row=>row.key===e.key && row.workspaceId===wanted);
          if (ok && current && get().activeKey===current.key) show(current);
        });
      }
      return;
    }
    if (e.kind === 'windows') { setMaximized(null); const panel=e.workspacePanels?.find(p=>p.id===e.frontView) ?? e.workspacePanels?.[0]; if(panel)useDockStore.getState().activateTab(panel.id); return; }
    front(e.kind);
  };

  const join = (entries: OpenEntry[], activeKey: string | null, kind: OpenKind, patch: Partial<OpenEntry>) => {
    const idx = entries.findIndex((e) => e.key === activeKey);
    if (idx < 0) {
      const e = settle({ key: newKey(), kind, name: '', contents: [kind], renamed: false, ...patch });
      return { entries: [...entries, e], activeKey: e.key };
    }
    const row = entries[idx];
    const contents = row.contents.includes(kind) ? row.contents : [...row.contents, kind];
    const next = entries.slice();
    next[idx] = settle({ ...row, ...patch, contents });
    return { entries: next, activeKey: row.key };
  };

  const leave = (entries: OpenEntry[], rowKey: string, kind: OpenKind) => {
    const row = entries.find((e) => e.key === rowKey);
    if (!row || !row.contents.includes(kind)) return null;
    const contents = row.contents.filter((k) => k !== kind);
    if (contents.length > 0) {
      return { entries: entries.map((e) => (e.key === rowKey ? settle({ ...e, contents, workspacePanels:e.workspacePanels?.filter(panel=>workspacePanelKind(panel)!==kind) }) : e)), closed: false };
    }
    return { entries: entries.filter((e) => e.key !== rowKey), closed: true };
  };

  const afterRowGone = (next: OpenEntry[], closed: { wasActive: boolean }, activeKey: string | null) => {
    const land = landingAfterRowGone(next, closed);
    commit(next, land.go === 'row' ? land.key : land.go === 'stay' ? activeKey : null);
    if (useDestinationStore.getState().open === 'chat') return;
    if (land.go === 'row') {
      const e = next.find((x) => x.key === land.key);
      if (e) show(e);
    } else if (land.go === 'dashboard') {
      useDestinationStore.getState().land();
    }
  };

  return {
    entries: initial.entries,
    activeKey: initial.activeKey,

    openChatTab: () => {
      useDestinationStore.getState().show('chat');
    },

    ensureSpaceSetupRow: (draftId, name, activate = true) => {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(draftId)) throw new Error('Invalid Space draft identity.');
      const {entries,activeKey}=get();
      const previous=entries.find(row=>row.spaceDraftId===draftId);
      const row: OpenEntry = previous ? {...previous,name:name?.trim() || 'SpaleSpace',workspaceName:name?.trim() || 'SpaleSpace'} : {
        key:newKey(),kind:'terminals',name:name?.trim() || 'SpaleSpace',contents:['terminals'],renamed:false,spaceDraftId:draftId,workspaceName:name?.trim() || 'SpaleSpace',
      };
      if (activate) row.frontView='workspace';
      commit(previous?entries.map(entry=>entry.key===row.key?row:entry):[...entries,row],activate?row.key:activeKey);
      return row.key;
    },
    cancelSpaceSetupRow: async (draftId) => {
      const row=get().entries.find(entry=>entry.spaceDraftId===draftId);
      if (!row) return true;
      const projectId=useProjectStore.getState().currentProject?.metadata.id ?? null;
      const current=()=>projectId===(useProjectStore.getState().currentProject?.metadata.id ?? null)
        && get().entries.some(entry=>entry.key===row.key && entry.spaceDraftId===draftId);
      if (!await confirmRightPanelClose(`row:${row.key}`) || !current()) return false;
      if (!await runRightPanelCleanup(`row:${row.key}`) || !current()) return false;
      get().close(row.key);
      return !get().entries.some(entry=>entry.key===row.key);
    },
    beginSavedSpaceOpen: (draftId, workspaceId, name) => {
      const {entries,activeKey}=get();
      const previous=entries.find(row=>row.key===activeKey && row.spaceDraftId===draftId);
      if (!previous) return null;
      const existing=entries.find(row=>row.workspaceId===workspaceId && row.contents.includes('terminals'));
      const opening:SavedSpaceOpenToken={token:++savedOpenSequence,rowKey:existing?.key ?? previous.key,draftId,workspaceId,cold:!existing};
      savedOpenRows.set(opening.token,{opening,previous,projectId:useProjectStore.getState().currentProject?.metadata.id ?? null});
      if (existing) commit(entries,existing.key);
      else commit(entries.map(row=>row.key===previous.key?{...row,spaceDraftId:undefined,workspaceId,workspaceName:name,name,renamed:false,frontView:'workspace'}:row),previous.key);
      get().syncSwarmPresentation();
      return opening;
    },
    finishSavedSpaceOpen: (opening, success) => {
      const pending=savedOpenRows.get(opening.token);
      if (!pending || pending.opening!==opening) return false;
      savedOpenRows.delete(opening.token);
      if (pending.projectId!==(useProjectStore.getState().currentProject?.metadata.id ?? null)) return false;
      const {entries,activeKey}=get();
      const row=entries.find(row=>row.key===opening.rowKey && row.workspaceId===opening.workspaceId && !row.spaceDraftId);
      if (!row) return false;
      if (opening.cold && !success) {
        const previous=pending.previous;
        commit(entries.map(entry=>entry.key===row.key?{...entry,spaceDraftId:previous.spaceDraftId,workspaceId:previous.workspaceId,
          workspaceName:previous.workspaceName,name:previous.name,renamed:previous.renamed,frontView:previous.frontView}:entry),activeKey);
      }
      return true;
    },
    completeSpaceSetupRow: (draftId) => {
      const {entries,activeKey}=get();
      const row=entries.find(entry=>entry.spaceDraftId===draftId);
      if (!row) return;
      const next={...row,spaceDraftId:undefined};
      suspended++;
      try {
        commit(entries.map(entry=>entry.key===row.key?next:entry),activeKey);
        const dock=useDockStore.getState();
        for (const window of next.toolWindows ?? []) if (!dock.model.getNodeById(window.id) && !useFloatingStore.getState().floatingPanels[window.id]) {
          dock.addDockTab(window.id,window.title || KIND_LABEL[window.kind],window.kind === 'memory' ? 'spalecontest-memory' : `spale-${window.kind}`,{ownerRowKey:row.key,toolInstanceId:window.id,toolWindowState:window.state});
        }
      } finally { suspended--; refreshTrackingBaseline?.(); }

    },
    createToolWindow: (kind, options) => {
      if (kind !== 'board' && kind !== 'memory') return null;
      const {entries,activeKey}=get();
      const active=entries.find(row=>row.key===activeKey);
      const space=kind==='board' && !options?.newWorkspace && active?.kind==='terminals'
        && !rowIsElsewhere(active,useEnhancedWorkspaceStore.getState().currentWorkspaceId) ? active : undefined;
      const id=`dock_spale_${kind}_${crypto.randomUUID()}`;
      const row:OpenEntry=space ?? {key:newKey(),kind,name:KIND_LABEL[kind],contents:[kind],renamed:false};
      const updated=settle({...row,frontView:id,contents:row.contents.includes(kind)?row.contents:[...row.contents,kind],
        toolWindows:[...(row.toolWindows??[]),{id,kind,...(space?{workspaceWindow:true}:{})}]});
      commit(space?entries.map(entry=>entry.key===space.key?updated:entry):[...entries,updated],row.key);
      window.dispatchEvent(new CustomEvent(PARK_SPACE_SETUP_EVENT));
      try {
        restoreOwnedWindows(updated);
        useDockStore.getState().activateTab(id);
        setMaximized(space?null:id);
      }
      catch (error) { get().noteToolWindowClosed(row.key,id); throw error; }
      return id;
    },
    routeToolWindow: async (kind, targetTabId) => {
      const projectId = useProjectStore.getState().currentProject?.metadata.id;
      if (targetTabId && targetTabId !== TOOL_TAB[kind]) {
        if (toolWindowKind(targetTabId) !== kind) return null;
        const owner = get().entries.find(row => row.toolWindows?.some(window => window.id === targetTabId && window.kind === kind));
        if (!owner || !await ensureWorkspace(owner.workspaceId)) return null;
        const currentOwner = get().entries.find(row => row.key === owner.key);
        const window = currentOwner?.toolWindows?.find(window => window.id === targetTabId && window.kind === kind);
        if (projectId !== useProjectStore.getState().currentProject?.metadata.id || !currentOwner || !window || currentOwner.workspaceId !== owner.workspaceId) return null;
        commit(get().entries, currentOwner.key);
        useDestinationStore.getState().close();
        windowDispatchPark();
        restoreOwnedWindows(currentOwner);
        get().setFrontView(currentOwner.key,window.id);
        const dock = useDockStore.getState();
        if (dock.model.getNodeById(window.id)) { dock.activateTab(window.id); setMaximized(currentOwner.kind === 'terminals' ? null : window.id); }
        return window.id;
      }
      const state=get();
      const owner=state.entries.find(row=>row.key===state.activeKey && row.toolWindows?.some(window=>window.kind===kind))
        ?? state.entries.find(row=>row.toolWindows?.some(window=>window.kind===kind));
      const selected=useDockStore.getState().model.getActiveTabset()?.getSelectedNode()?.getId();
      const intended=owner?.toolWindows?.find(window=>window.kind===kind && window.id===selected)
        ?? owner?.toolWindows?.filter(window=>window.kind===kind).at(-1);
      if (intended) return get().routeToolWindow(kind,intended.id);
      await get().goToTool(kind);
      if (projectId !== useProjectStore.getState().currentProject?.metadata.id) return null;
      const resolved = get().toolWindowTarget(kind);
      if (targetTabId && resolved !== targetTabId) return null;
      return useDockStore.getState().model.getNodeById(resolved) || useFloatingStore.getState().floatingPanels[resolved] ? resolved : null;
    },
    toolWindowTarget: (kind) => {
      const {entries,activeKey}=get();
      const row=entries.find(row=>row.key===activeKey);
      const selected=useDockStore.getState().model.getActiveTabset()?.getSelectedNode()?.getId();
      return row?.toolWindows?.find(window=>window.kind===kind && window.id===selected)?.id ?? row?.toolWindows?.filter(window=>window.kind===kind).at(-1)?.id ?? TOOL_TAB[kind];
    },
    setFrontView: (rowKey,view) => {
      const {entries,activeKey}=get();
      const row=entries.find(row=>row.key===rowKey);
      if(!row || row.frontView===view || (view!=='workspace' && !row.toolWindows?.some(window=>window.id===view) && !row.workspacePanels?.some(panel=>panel.id===view))) return;
      commit(entries.map(entry=>entry.key===rowKey?{...entry,frontView:view}:entry),activeKey);
    },
    setToolWindowState: (id,value) => {
      const {entries,activeKey}=get();
      const kind=toolWindowKind(id);
      if(!kind) return;
      const state=parseToolWindowState(kind,value);
      const owner=entries.find(row=>row.toolWindows?.some(window=>window.id===id && window.kind===kind));
      const saved=owner?.toolWindows?.find(window=>window.id===id);
      if(!state || !owner || JSON.stringify(saved?.state)===JSON.stringify(state)) return;
      const dock=useDockStore.getState();
      const node=dock.model.getNodeById(id) as {getConfig?:()=>any}|undefined;
      if(node) dock.model.doAction(Actions.updateNodeAttributes(id,{config:{...node.getConfig?.(),toolWindowState:state}}));
      commit(entries.map(row=>row.key===owner.key?{...row,toolWindows:row.toolWindows?.map(window=>window.id===id?{...window,state}:window)}:row),activeKey);
    },
    setToolWindowTitle: (id,title) => {
      const {entries,activeKey}=get();
      if (!entries.some(row=>row.toolWindows?.some(window=>window.id===id && window.title!==title))) return;
      commit(entries.map(row=>({...row,toolWindows:row.toolWindows?.map(window=>window.id===id?{...window,title:title.slice(0,256)}:window)})),activeKey);
      useDockStore.getState().updateTabName(id,title);
    },
    noteWorkspacePanelClosed: (id) => {
      const {entries,activeKey}=get();
      const row=entries.find(row=>row.workspacePanels?.some(panel=>panel.id===id));
      const panel=row?.workspacePanels?.find(panel=>panel.id===id);
      if(!row || !panel || panel.component==='spale-swarm')return;
      const workspacePanels=row.workspacePanels!.filter(panel=>panel.id!==id),kind=workspacePanelKind(panel);
      const contents=workspacePanels.some(panel=>workspacePanelKind(panel)===kind) || row.toolWindows?.some(window=>window.kind===kind)
        ? row.contents : row.contents.filter(k=>k!==kind);
      const next=contents.length?entries.map(entry=>entry.key===row.key?settle({...row,contents,workspacePanels}):entry):entries.filter(entry=>entry.key!==row.key);
      if(contents.length)commit(next,activeKey);else afterRowGone(next,{wasActive:activeKey===row.key},activeKey);
    },
    noteToolWindowClosed: (rowKey,id) => {
      const {entries,activeKey}=get();
      const row=entries.find(row=>row.key===rowKey);
      const window=row?.toolWindows?.find(window=>window.id===id);
      if (!row || !window) return;
      const remaining=row.toolWindows!.filter(window=>window.id!==id);
      const anotherLegacyOwner=entries.some(entry=>entry.key!==rowKey && entry.contents.includes(window.kind) && !entry.toolWindows?.some(other=>other.kind===window.kind));
      const legacyPresent=!anotherLegacyOwner && !!useDockStore.getState().model.getNodeById(TOOL_TAB[window.kind]);
      const contents=remaining.some(other=>other.kind===window.kind)||legacyPresent?row.contents:row.contents.filter(kind=>kind!==window.kind);
      const next=contents.length?entries.map(entry=>entry.key===rowKey?settle({...row,contents,toolWindows:remaining,workspacePanels:row.workspacePanels?.filter(panel=>panel.id!==id)}):entry):entries.filter(entry=>entry.key!==rowKey);
      if (contents.length) commit(next,activeKey); else afterRowGone(next,{wasActive:activeKey===rowKey},activeKey);
    },
    closeToolWindow: async (rowKey,id) => {
      const own=get().entries.find(row=>row.key===rowKey)?.toolWindows?.find(window=>window.id===id);
      if (!own || useFloatingStore.getState().floatingPanels[id]) return false;
      const projectId=useProjectStore.getState().currentProject?.metadata.id ?? null;
      const current=()=>projectId===(useProjectStore.getState().currentProject?.metadata.id ?? null)
        && get().entries.find(row=>row.key===rowKey)?.toolWindows?.some(window=>window.id===id&&window.kind===own.kind)
        && !useFloatingStore.getState().floatingPanels[id];
      if(own.kind==='memory' && !consumeRightPanelCloseApproval(`tool:${id}`)) {
        try {
          if(!await confirmRightPanelClose(`tool:${id}`) || !current() || !consumeRightPanelCloseApproval(`tool:${id}`))return false;
        } catch(error) { useToastStore.getState().addToast('error',`Memory stays open: ${String((error as Error)?.message ?? error)}`);return false; }
      }
      if(!current())return false;
      useDockStore.getState().removeTab(id);
      get().noteToolWindowClosed(rowKey,id);
      return true;
    },
    chooseSwarmForSetup: (draftId) => {
      if (swarmIsFloating()) return null;
      const { entries, activeKey } = get();
      const previous = entries.find(row => row.key === activeKey && row.spaceDraftId === draftId);
      if (!previous || previous.workspaceId || previous.swarmWorkspaceId) return null;
      const projectId = useProjectStore.getState().currentProject?.metadata.id ?? null;
      const swarmWorkspaceId = `swarm-${crypto.randomUUID()}`;
      const row: OpenEntry = { ...previous, kind: 'swarm', name: KIND_LABEL.swarm, renamed: false,
        contents: ['swarm', ...previous.contents.filter(kind => kind !== 'terminals' && kind !== 'swarm')],
        spaceDraftId: undefined, workspaceId: undefined, workspaceName: undefined, swarmWorkspaceId, frontView: 'workspace' };
      commit(entries.map(entry => entry.key === previous.key ? row : entry), previous.key);
      front('swarm');
      return { rowKey: row.key, swarmWorkspaceId, restore: () => {
        const state = get();
        if (projectId !== (useProjectStore.getState().currentProject?.metadata.id ?? null)
          || state.activeKey !== row.key
          || !state.entries.some(entry => entry.key === row.key && entry.swarmWorkspaceId === swarmWorkspaceId && !entry.spaceDraftId)) return false;
        commit(state.entries.map(entry => entry.key === row.key ? { ...previous, toolWindows: entry.toolWindows } : entry), row.key);
        get().syncSwarmPresentation();
        return true;
      } };
    },
    createSwarmWorkspace: () => {
      if (swarmIsFloating()) return null;
      const { entries } = get();
      const swarmWorkspaceId = `swarm-${crypto.randomUUID()}`;
      const row: OpenEntry = { key: newKey(), kind: 'swarm', name: KIND_LABEL.swarm, contents: ['swarm'], renamed: false, swarmWorkspaceId };
      commit([...entries, row], row.key);
      front('swarm');
      return swarmWorkspaceId;
    },

    ensureSwarmWorkspaceRow: (swarmWorkspaceId) => {
      if (!swarmWorkspaceId || swarmIsFloating(get().entries.find(e => e.contents.includes('swarm') && e.swarmWorkspaceId === swarmWorkspaceId)?.key)) return false;
      const { entries, activeKey } = get();
      const existing = entries.find(e => e.contents.includes('swarm') && e.swarmWorkspaceId === swarmWorkspaceId);
      if (existing) {
        commit(entries, existing.key);
        front('swarm');
        return true;
      }
      const active = entries.find(e => e.key === activeKey && e.contents.includes('swarm'));
      if (active) {
        commit(entries.map(e => e.key === active.key ? { ...e, swarmWorkspaceId } : e), active.key);
        front('swarm');
        return true;
      }
      const row: OpenEntry = { key: newKey(), kind: 'swarm', name: KIND_LABEL.swarm, contents: ['swarm'], renamed: false, swarmWorkspaceId };
      commit([...entries, row], row.key);
      front('swarm');
      return true;
    },

    retireLegacyEmulatorRows: () => {
      const { entries, activeKey } = get();
      if (!entries.some(row => row.contents.includes('emulator'))) return;
      const next = entries.flatMap(row => {
        if (!row.contents.includes('emulator')) return [row];
        const contents = row.contents.filter(kind => kind !== 'emulator');
        return contents.length ? [settle({ ...row, contents })] : [];
      });
      commit(next, next.some(row => row.key === activeKey) ? activeKey : null);
      if (next.length === 0) useDestinationStore.getState().land();
    },
    morphActive: (kind, name, workspaceId) => {
      if (kind === 'windows') { const active=get().entries.find(row=>row.key===get().activeKey); if(active)show(active); return; }
      if (kind === 'emulator') { openEmulatorPanel(); return; }
      if (kind === 'chat') { get().openChatTab(); return; }
      const { entries, activeKey } = get();
      if (kind==='swarm' && entries.find(row=>row.key===activeKey)?.spaceDraftId) { get().createSwarmWorkspace(); return; }
      if ((kind === 'board' || kind === 'memory') && entries.find(row=>row.key===activeKey)?.toolWindows?.some(window=>window.kind===kind)) { front(kind); return; }
      if (kind !== 'terminals') {
        const twin = entries.find((e) => e.contents.includes(kind) && e.key !== activeKey);
        if (twin) {
          commit(entries, twin.key);
          show(twin);
          return;
        }
        const activeRow = entries.find(e => e.key === activeKey);
        const patch: Partial<OpenEntry> = kind === 'swarm' && !activeRow?.contents.includes('swarm') && !activeRow?.swarmWorkspaceId
          ? { swarmWorkspaceId: `swarm-${crypto.randomUUID()}` } : {};
        const r = join(entries, activeKey, kind, patch);
        commit(r.entries, r.activeKey);
        front(kind);
        return;
      }
      const active = entries.find((e) => e.key === activeKey);
      const joinable = !!active && !active.spaceDraftId && active.contents.includes('terminals');
      const r = joinable
        ? join(entries, activeKey, 'terminals', { workspaceId, workspaceName: name })
        : (() => {
          const e = settle({ key: newKey(), kind: 'terminals', name: '', workspaceId, workspaceName: name, contents: ['terminals'], renamed: false });
          return { entries: [...entries, e], activeKey: e.key };
        })();
      commit(r.entries, r.activeKey);
      get().syncSwarmPresentation();
      setMaximized(null);
    },

    goToTool: async (kind) => {
      if (kind === 'board' || kind === 'memory') {
        const rows=get();
        const owner=rows.entries.find(row=>row.key===rows.activeKey && row.toolWindows?.some(window=>window.kind===kind))
          ?? rows.entries.find(row=>row.toolWindows?.some(window=>window.kind===kind));
        if (owner) {
          const projectId=useProjectStore.getState().currentProject?.metadata.id;
          if (!await ensureWorkspace(owner.workspaceId) || projectId!==useProjectStore.getState().currentProject?.metadata.id || !get().entries.some(row=>row.key===owner.key)) return;
          commit(get().entries,owner.key); useDestinationStore.getState().close(); front(kind); return;
        }
      }
      if (kind === 'emulator') { openEmulatorPanel(); return; }
      if (DESTINATION_ROW_KINDS.has(kind)) {
        useDestinationStore.getState().show(kind as 'dashboard' | 'routines' | 'plugins' | 'skills');
        return;
      }
      useDestinationStore.getState().close();
      const plan = toolDestination({
        entries: get().entries,
        currentWorkspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId,
        kind,
        presentHere: toolPresent(kind),
        recency: recentWorkspaceIds(),
      });

      if (plan.go === 'open') { get().morphActive(kind); return; }

      if (plan.go === 'row') {
        const going = get().entries.find((e) => e.key === plan.entryKey);
        if (!going) { get().morphActive(kind); return; }
        if (!(await ensureWorkspace(going.workspaceId))) return;
        const after = get().entries.find((e) => e.key === plan.entryKey);
        if (after && get().activeKey !== after.key) commit(get().entries, after.key);
      }

      front(kind);
      get().noteOpened(kind);
    },

    ensureWorkspaceRow: (workspaceId, name, activate = true) => {
      const { entries, activeKey } = get();
      const have = entries.find((e) => e.contents.includes('terminals') && e.workspaceId === workspaceId);
      if (have) {
        const changed = have.workspaceName !== name;
        const next = changed
          ? entries.map((e) => (e.key === have.key ? settle({ ...e, workspaceName: name, name: e.renamed ? name : e.name }) : e))
          : entries;
        if (changed || (activate && activeKey !== have.key)) commit(next, activate ? have.key : activeKey);
        get().syncSwarmPresentation();
        return;
      }
      const activeRow = entries.find((e) => e.key === activeKey);
      const unsaved = activate && activeRow && !activeRow.spaceDraftId && activeRow.contents.includes('terminals') && !activeRow.workspaceId ? activeRow : null;
      if (unsaved) {
        const next = entries.map((e) => (e.key === unsaved.key
          ? settle({ ...e, workspaceId, workspaceName: name, name: e.renamed ? e.name : '' })
          : e));
        commit(next, unsaved.key);
        get().syncSwarmPresentation();
        return;
      }
      if (suspended > 0 && closedWhileLoading(workspaceId)) return;
      const e = settle({ key: newKey(), kind: 'terminals', name: '', workspaceId, workspaceName: name, contents: ['terminals'], renamed: false });
      commit([...entries, e], activate ? e.key : activeKey);
      get().syncSwarmPresentation();
    },

    noteOpened: (kind) => {
      if (kind === 'emulator') { openEmulatorPanel(); return; }
      const { entries, activeKey } = get();
      const wsId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
      if (toolListedHere(entries, wsId, kind)) return;
      const r = join(entries, activeKey, kind, {});
      commit(r.entries, r.activeKey);
    },

    noteClosed: (kind, entryKey) => {
      const { entries, activeKey } = get();
      if (kind === 'terminals' && entryKey && entries.find(row=>row.key===entryKey)?.spaceDraftId) return;
      if (kind === 'board' || kind === 'memory') {
        const own=entryKey?entries.find(row=>row.key===entryKey):entries.find(row=>row.key===activeKey);
        if (own?.toolWindows?.some(window=>window.kind===kind)) return;
      }
      const row = entryKey ? entries.find(e => e.key === entryKey && e.contents.includes(kind)) : kind === 'terminals'
        ? entries.find((e) => e.contents.includes('terminals')
          && (e.workspaceId ?? null) === useEnhancedWorkspaceStore.getState().currentWorkspaceId)
        : entries.find((e) => e.key === activeKey && e.contents.includes(kind))
          ?? entries.find((e) => e.contents.includes(kind) && !e.swarmWorkspaceId);
      if (!row) return;
      const r = leave(entries, row.key, kind);
      if (!r) return;
      if (kind === 'terminals' && row.workspaceId) {
        const ws = useEnhancedWorkspaceStore.getState();
        const recovery = { ...ws.workspaceRecovery };
        delete recovery[row.workspaceId];
        useEnhancedWorkspaceStore.setState({ workspaceRecovery: recovery,
          ...(ws.currentWorkspaceId === row.workspaceId
            ? { currentWorkspaceId: null, currentWorkspace: null, isDirty: false } : {}) });
      }
      if (!r.closed) { commit(r.entries, activeKey); return; }
      afterRowGone(r.entries, { wasActive: activeKey === row.key }, activeKey);
    },

    syncSwarmPresentation: () => {
      if (suspended > 0) return;
      const { entries, activeKey } = get();
      const active = entries.find(e => e.key === activeKey);
      if (active) hideForeignToolWindows(active);
      if (active?.contents.includes('swarm')) {
        const dock = useDockStore.getState();
        if (!dock.model.getNodeById(TOOL_TAB.swarm) && !swarmIsFloating(active.key)) {
          suspended++;
          try { front('swarm'); }
          finally { suspended--; refreshTrackingBaseline?.(); }
        }
        return;
      }
      if (!active || !entries.some(e => e.key !== activeKey && e.contents.includes('swarm'))) return;
      const dock = useDockStore.getState();
      if (useFloatingStore.getState().floatingPanels[TOOL_TAB.swarm]
          || !dock.model.getNodeById(TOOL_TAB.swarm)) return;
      suspended++;
      try { dock.removeTab(TOOL_TAB.swarm); }
      finally {
        suspended--;
        refreshTrackingBaseline?.();
      }
    },

    reconcileRowsWithDock: () => {
      const wsId = useEnhancedWorkspaceStore.getState().currentWorkspaceId ?? null;
      for (const kind of TOOL_KINDS) {
        if (toolPresent(kind)) continue;
        for (;;) {
          const { entries, activeKey } = get();
          const row = entries.find((e) => e.contents.includes(kind) && !e.toolWindows?.some(window=>window.kind===kind) && !(kind === 'swarm' && (e.swarmWorkspaceId || e.key !== activeKey)) && !rowIsElsewhere(e, wsId));
          if (!row) break;
          const r = leave(entries, row.key, kind);
          if (!r) break;
          if (!r.closed) { commit(r.entries, activeKey); continue; }
          afterRowGone(r.entries, { wasActive: activeKey === row.key }, activeKey);
        }
      }
    },

    parkSelection: () => { commit(get().entries, null); useDestinationStore.getState().land(); },

    activate: (key) => {
      const { entries } = get();
      const e = entries.find((x) => x.key === key);
      if (!e) return;
      if (e.contents.includes('swarm') && swarmIsFloating(e.key)) return;
      useDestinationStore.getState().close();
      commit(entries, key);
      show(e);
    },

    close: (key, options) => {
      if (get().entries.find(row=>row.key===key)?.toolWindows?.some(window=>!!useFloatingStore.getState().floatingPanels[window.id])) {
        useToastStore.getState().addToast('warning','Dock this workspace’s floating windows back before closing it.'); return;
      }
      if (!consumeRightPanelCloseApproval(`row:${key}`)) {
        if (options?.landOnDashboard) return;
        void confirmRightPanelClose(`row:${key}`).then(async allowed => { if (allowed && await runRightPanelCleanup(`row:${key}`)) get().close(key, options); });
        return;
      }
      const { entries, activeKey } = get();
      const row = entries.find((e) => e.key === key);
      if (!row) return;
      if(row.spaceDraftId && !removeSpaceSetupDraft(useProjectStore.getState().currentProject?.metadata.id ?? null,row.spaceDraftId)) {
        useToastStore.getState().addToast('error','Could not save the closed Space setup. The workspace is still open.');
        return;
      }
      if (suspended > 0) closedWhileSuspended.set(row.key, row);
      const next = entries.filter((e) => e.key !== key);
      commit(next, activeKey === key ? next[next.length - 1]?.key ?? null : activeKey);
      if (row.spaceDraftId) window.dispatchEvent(new CustomEvent(SPACE_SETUP_REMOVED_EVENT,{detail:{draftId:row.spaceDraftId}}));
      const dock = useDockStore.getState();
      for (const window of row.toolWindows ?? []) {
        if (!useFloatingStore.getState().floatingPanels[window.id]) { try { dock.removeTab(window.id); } catch {} }
      }
      for (const panel of row.workspacePanels ?? []) {
        if (panel.component==='spale-swarm' || row.toolWindows?.some(w=>w.id===panel.id))continue;
        if(!useFloatingStore.getState().floatingPanels[panel.id])dock.removeTab(panel.id);
      }
      for (const k of row.contents) {
        if (k === 'terminals' || k === 'windows' || row.toolWindows?.some(window=>window.kind===k)) continue;
        if (k === 'swarm' && next.some(e => e.contents.includes('swarm'))) continue;
        if (useFloatingStore.getState().floatingPanels[TOOL_TAB[k]]) continue;
        try { dock.removeTab(TOOL_TAB[k]); } catch { }
      }
      if (row.contents.includes('terminals') && !row.spaceDraftId) {
        const term = useTerminalStore.getState();
        const ws = useEnhancedWorkspaceStore.getState();
        const own = new Set(workspaceTerminals(term.sessions, row.workspaceId, ws.currentWorkspaceId).map(s => s.id));
        for (const s of term.sessions) {
          if (!s.chatOwned && (own.has(s.id) || (!!row.workspaceId && s.workspaceId === row.workspaceId))) term.removeSession(s.id);
        }
        if (row.workspaceId) {
          const recovery = { ...ws.workspaceRecovery };
          delete recovery[row.workspaceId];
          useEnhancedWorkspaceStore.setState({ workspaceRecovery: recovery,
            ...(ws.currentWorkspaceId === row.workspaceId
              ? { currentWorkspaceId: null, currentWorkspace: null, isDirty: false } : {}) });
        }
      }
      if (options?.landOnDashboard && activeKey === key) {
        commit(get().entries, null);
        useDestinationStore.getState().land();
      } else afterRowGone(get().entries, { wasActive: activeKey === key }, get().activeKey);
    },

    rename: (key, name) => {
      const { entries, activeKey } = get();
      const typed = name.trim();
      commit(entries.map((e) => (e.key === key ? settle({ ...e, name: typed, renamed: typed.length > 0 }) : e)), activeKey);
    },

    reorder: (keys) => {
      const { entries, activeKey } = get();
      const by = new Map(entries.map((e) => [e.key, e]));
      const next: OpenEntry[] = [];
      for (const k of keys) { const e = by.get(k); if (e) { next.push(e); by.delete(k); } }
      for (const e of entries) if (by.has(e.key)) next.push(e);
      commit(next, activeKey);
    },

    exportRows: () => {
      const { entries, activeKey } = get();
      return { entries: entries.map((e) => ({ ...e, contents: [...e.contents], ...(e.toolWindows ? {toolWindows:e.toolWindows.map(window=>({...window}))}: {}) })), activeKey };
    },

    focusRestoredRow: () => {
      const active = get().entries.find(e => e.key === get().activeKey);
      const dest = useDestinationStore.getState();
      if (dest.open === 'chat') return;
      if (!active) { dest.land(); return; }
      dest.close();
      show(active);
    },

    importRows: (v) => {
      const parsed = parseRows(v);
      if (suspended > 0 && closedWhileSuspended.size > 0) {
        const entries = parsed.entries.filter(e => !closedRowFor(e));
        const current = get().activeKey;
        parsed.activeKey = entries.some(e => e.key === parsed.activeKey) ? parsed.activeKey
          : entries.some(e => e.key === current) ? current : null;
        parsed.entries = entries;
      }
      suspended++;
      try { syncToolOwners(parsed.entries); commit(parsed.entries, parsed.activeKey); }
      finally { suspended--; refreshTrackingBaseline?.(); }
    },
  };
});


let wired = false;
const wireDisposers: Array<() => void> = [];
let cancelEmptySweep: (() => void) | null = null;
import.meta.hot?.dispose(() => {
  for (const dispose of wireDisposers.splice(0)) dispose();
  cancelEmptySweep?.();
  cancelEmptySweep = null;
  wired = false;
  rebaseline = null;
  refreshTrackingBaseline = null;
});
export function wireOpenWorkspaces(): void {
  if (wired) return;
  wired = true;

  const currentWorkspace = () => {
    const ws = useEnhancedWorkspaceStore.getState();
    const id = ws.currentWorkspaceId;
    const name = ws.currentWorkspace?.name ?? ws.workspaceList.find((w) => w.id === id)?.name ?? 'Workspace';
    return { id: id ?? undefined, name };
  };

  const adoptTerminals = () => {
    const ow = useOpenWorkspacesStore.getState();
    const { id, name } = currentWorkspace();
    const waiting = workspaceTerminals(useTerminalStore.getState().sessions, id, id ?? null);
    if (!waiting.length) return;
    if (ow.entries.some(e => !e.spaceDraftId && e.contents.includes('terminals') && (e.workspaceId ?? null) === (id ?? null))) return;
    const swarmOnScreen = !!ow.entries.find(e => e.key === ow.activeKey)?.contents.includes('swarm');
    if (id) {
      ow.ensureWorkspaceRow(id, name, !swarmOnScreen);
      if (swarmOnScreen) noteSwarmKept(waiting.length, 2);
    } else if (swarmOnScreen) noteSwarmKept(waiting.length, 1);
    else ow.morphActive('terminals', name, id);
  };
  const swarmKeptReported = new Set<number>();
  const noteSwarmKept = (terminals: number, path: 1 | 2) => {
    if (swarmKeptReported.has(path)) return;
    swarmKeptReported.add(path);
    void import('./diagnostic-report-store').then(({ recordDiagnostic }) => recordDiagnostic('app-error', {
      schema: 1, component: 'application', operation: 'unknown', errorType: 'Error', errorCode: 'swarm-row-kept', stack: [],
      facts: { adoptedTerminals: Math.min(99, terminals), adoptedPath: path } })).catch(() => {});
  };

  wireDisposers.push(useEnhancedWorkspaceStore.subscribe((s, prev) => {
    if (suspended > 0) return;
    if (s.currentWorkspaceId === prev.currentWorkspaceId && s.currentWorkspace?.name === prev.currentWorkspace?.name) return;
    const id = s.currentWorkspaceId;
    if (!id || !workspaceTerminals(useTerminalStore.getState().sessions, id, id).length) return;
    const name = s.currentWorkspace?.name ?? s.workspaceList.find((w) => w.id === id)?.name ?? 'SpaleSpace';
    useOpenWorkspacesStore.getState().ensureWorkspaceRow(id, name);
  }));

  let listProject: string | null | undefined;
  let seenList = false;
  wireDisposers.push(useEnhancedWorkspaceStore.subscribe((s, prev) => {
    if (s.workspaceList === prev.workspaceList) return;
    const project = useProjectStore.getState().currentProject?.metadata.id ?? null;
    const sameProject = seenList && listProject === project;
    listProject = project;
    seenList = true;
    if (!sameProject || suspended > 0) return;
    const gone = new Set(prev.workspaceList.map((w) => w.id));
    for (const w of s.workspaceList) gone.delete(w.id);
    if (gone.size === 0) return;
    const ow = useOpenWorkspacesStore.getState();
    for (const e of ow.entries) {
      if (!e.workspaceId || !gone.has(e.workspaceId)) continue;
      useOpenWorkspacesStore.getState().close(e.key);
      if (!s.currentWorkspaceId && e.key === ow.activeKey && e.contents.includes('terminals')) {
        const term = useTerminalStore.getState();
        for (const t of term.sessions.filter((x) => !x.background)) term.removeSession(t.id);
      }
    }
  }));

  const visibleCount = () => useTerminalStore.getState().sessions.filter((t) => !t.background).length;
  let lastVisible = visibleCount();
  const syncTerminalRows = () => {
    if (suspended > 0) return;
    const sessions = useTerminalStore.getState().sessions;
    const ws = useEnhancedWorkspaceStore.getState();
    const ow = useOpenWorkspacesStore.getState();
    const opening = useProjectStore.getState().isRestoringWorkspace;
    for (const row of ow.entries) {
      if (!opening && !row.spaceDraftId && row.contents.includes('terminals')
        && !workspaceTerminals(sessions, row.workspaceId, ws.currentWorkspaceId).length) {
        ow.noteClosed('terminals', row.key);
      }
    }
    for (const id of new Set(sessions.flatMap(s =>
      !s.chatOwned && (!s.background || s.workspaceParked) && s.workspaceId ? [s.workspaceId] : []))) {
      const state = useEnhancedWorkspaceStore.getState();
      const name = state.workspaceList.find(w => w.id === id)?.name
        || state.workspaceRecovery[id]?.name || (state.currentWorkspaceId === id ? state.currentWorkspace?.name : null)
        || ow.entries.find(row => row.workspaceId === id)?.workspaceName || 'SpaleSpace';
      ow.ensureWorkspaceRow(id, name, false);
    }
    adoptTerminals();
  };
  let terminalSyncQueued = false;
  let terminalSyncEpoch = 0;
  const scheduleTerminalSync = () => {
    if (terminalSyncQueued || suspended > 0) return;
    terminalSyncQueued = true;
    const epoch = terminalSyncEpoch;
    const projectId = useProjectStore.getState().currentProject?.metadata.id;
    queueMicrotask(() => {
      terminalSyncQueued = false;
      if (epoch === terminalSyncEpoch && projectId === useProjectStore.getState().currentProject?.metadata.id) syncTerminalRows();
    });
  };
  wireDisposers.push(useTerminalStore.subscribe((s, prev) => {
    lastVisible = visibleCount();
    if (s.sessions !== prev.sessions) scheduleTerminalSync();
  }));

  const EMPTY_GRID_GRACE_MS = 0;
  let emptyTimer: ReturnType<typeof setTimeout> | null = null;
  cancelEmptySweep = () => {
    if (emptyTimer) clearTimeout(emptyTimer);
    emptyTimer = null;
  };
  const sweepEmptyGrid = () => {
    emptyTimer = null;
    if (suspended > 0) return;
    syncTerminalRows();
  };
  const scheduleEmptySweep = () => {
    if (emptyTimer) clearTimeout(emptyTimer);
    emptyTimer = setTimeout(sweepEmptyGrid, EMPTY_GRID_GRACE_MS);
  };
  wireDisposers.push(useEnhancedWorkspaceStore.subscribe((s, prev) => { if (s.currentWorkspaceId !== prev.currentWorkspaceId) scheduleEmptySweep(); }));
  wireDisposers.push(useOpenWorkspacesStore.subscribe((s, prev) => { if (s.activeKey !== prev.activeKey) scheduleEmptySweep(); }));
  scheduleEmptySweep();

  const present = () => {
    const out = {} as Record<ToolKind, boolean>;
    for (const k of TOOL_KINDS) out[k] = toolPresent(k);
    return out;
  };
  const movedWindows=()=>useOpenWorkspacesStore.getState().entries.flatMap(row=>(row.workspacePanels??[])
    .filter(panel=>panel.component!=='spale-swarm' && !toolWindowKind(panel.id)
      && (!!useDockStore.getState().model.getNodeById(panel.id) || !!useFloatingStore.getState().floatingPanels[panel.id])).map(panel=>panel.id));
  let lastMovedWindows=movedWindows();
  let lastWindows = currentToolWindows();
  let lastPresent = present();
  let lastVersion = useDockStore.getState()._version;
  let lastSelected = useDockStore.getState().model.getActiveTabset()?.getSelectedNode()?.getId();
  refreshTrackingBaseline = () => {
    lastWindows = currentToolWindows();
    lastMovedWindows=movedWindows();
    lastVisible = visibleCount();
    lastPresent = present();
    lastVersion = useDockStore.getState()._version;
    lastSelected = useDockStore.getState().model.getActiveTabset()?.getSelectedNode()?.getId();
  };
  const diffDock = () => {
    const moved=movedWindows(),previousMoved=lastMovedWindows;lastMovedWindows=moved;
    for(const id of previousMoved)if(!moved.includes(id))useOpenWorkspacesStore.getState().noteWorkspacePanelClosed(id);
    const windows=currentToolWindows();
    const previous=lastWindows; lastWindows=windows;
    for (const window of previous) if (!windows.some(next=>next.id===window.id) && !useFloatingStore.getState().floatingPanels[window.id]) {
      useOpenWorkspacesStore.getState().noteToolWindowClosed(window.ownerRowKey,window.id);
    }
    const now = present();
    const ow = useOpenWorkspacesStore.getState();
    for (const k of TOOL_KINDS) {
      if (now[k] === lastPresent[k]) continue;
      if (now[k]) ow.noteOpened(k);
      else if (k === 'swarm' && ow.entries.some(row => row.contents.includes('swarm') && !!row.swarmWorkspaceId)) {
      } else if (!((k === 'board' || k === 'memory') && previous.some(window => window.kind === k))) ow.noteClosed(k);
    }
    lastPresent = now;
  };
  wireDisposers.push(useDockStore.subscribe((s) => {
    if (s._version === lastVersion) return;
    lastVersion = s._version;
    if (suspended > 0) { lastWindows=currentToolWindows(); lastMovedWindows=movedWindows(); lastPresent = present(); return; }
    diffDock();
    const selected=s.model.getActiveTabset()?.getSelectedNode()?.getId();
    if(selected!==lastSelected) {
      lastSelected=selected;
      const state=useOpenWorkspacesStore.getState();
      const owner=state.entries.find(row=>row.key===state.activeKey);
      if(owner?.toolWindows?.some(window=>window.id===selected) || owner?.workspacePanels?.some(panel=>panel.id===selected)) state.setFrontView(owner.key,selected!);
      else if(owner && selected) {
        const node=s.model.getNodeById(selected) as {getComponent?:()=>string;getConfig?:()=>{sessionId?:string}}|undefined;
        const component=node?.getComponent?.();
        const sessionId=node?.getConfig?.()?.sessionId;
        const ownsTerminal=!owner.spaceDraftId && owner.contents.includes('terminals') && sessionId
          && workspaceTerminals(useTerminalStore.getState().sessions,owner.workspaceId,useEnhancedWorkspaceStore.getState().currentWorkspaceId).some(session=>session.id===sessionId);
        if((ownsTerminal && (component==='terminal' || component==='agent')) || (owner.contents.includes('swarm') && component==='spale-swarm')) state.setFrontView(owner.key,'workspace');
      }
    }
  }));
  wireDisposers.push(useFloatingStore.subscribe(() => {
    if (suspended > 0) { lastWindows=currentToolWindows(); lastMovedWindows=movedWindows(); lastPresent = present(); return; }
    diffDock();
  }));

  rebaseline = () => {
    terminalSyncEpoch++;
    cancelEmptySweep?.();
    lastVisible = visibleCount();
    lastWindows = currentToolWindows();
    lastMovedWindows=movedWindows();
    lastPresent = present();
    if (restoredRowsAfter) {
      restoredRowsAfter = false;
      keepRowsAfter = false;
      return;
    }
    const ow = useOpenWorkspacesStore.getState();
    const { id, name } = currentWorkspace();
    if (id && workspaceTerminals(useTerminalStore.getState().sessions, id, id).length) {
      const alreadyOwned = ow.entries.some(row => row.workspaceId === id && row.contents.includes('terminals'));
      ow.ensureWorkspaceRow(id, name, !alreadyOwned && !ow.activeKey);
    }
    syncTerminalRows();
    for (const k of TOOL_KINDS) if (lastPresent[k]) ow.noteOpened(k);
    const keep = keepRowsAfter;
    keepRowsAfter = false;
    if (!keep) ow.reconcileRowsWithDock();
  };

  const { id, name } = currentWorkspace();
  if (id && workspaceTerminals(useTerminalStore.getState().sessions, id, id).length) {
    useOpenWorkspacesStore.getState().ensureWorkspaceRow(id, name);
  }
  if (lastVisible > 0) adoptTerminals();
  for (const k of TOOL_KINDS) if (lastPresent[k]) useOpenWorkspacesStore.getState().noteOpened(k);
}
