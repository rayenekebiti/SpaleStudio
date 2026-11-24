import { create } from 'zustand';


export type RightPanelView = 'browser' | 'editor' | 'git' | 'terminal' | 'skills' | 'review' | 'emulator' | 'computers';

export const RIGHT_PANEL_VIEW_LABELS: Record<RightPanelView, string> = {
  browser: 'Browser', editor: 'Editor', git: 'Git', terminal: 'Terminal', skills: 'Skills', review: 'Review', emulator: 'Emulator', computers: 'Computers',
};
interface DisplayedPanelView { workspaceId: string; view: RightPanelView }

export interface RightPanelBrowserTab {
  id: string;
  url: string;
  title?: string;
}

export interface WorkspacePanelState {
  view: RightPanelView;
  openViews: RightPanelView[];
  browserTabs: RightPanelBrowserTab[];
  activeBrowserTabId: string | null;
  editorTabs: string[];
  editorOpenFile: string | null;
  editorOpenRootPath: string | null;
}

export const RIGHT_PANEL_DEFAULT_WIDTH = 480;
export const RIGHT_PANEL_MIN_WIDTH = 260;
export const RIGHT_PANEL_MAX_WIDTH = 1600;
export const RIGHT_PANEL_COLLAPSE_AT = 200;
const MAX_BROWSER_TABS = 50;

const WIDTH_KEY = 'spale.right-panel.width';
const STATE_KEY_PREFIX = 'spale.right-panel.state.';
export const NO_WORKSPACE_KEY = 'default';

export function clampRightPanelWidth(width: number): number {
  return Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(RIGHT_PANEL_MAX_WIDTH, width));
}

export function responsiveRightPanelMax(innerWidth = window.innerWidth): number {
  const room = innerWidth - 360;
  const share = Math.floor(innerWidth * 0.6);
  return Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(RIGHT_PANEL_MAX_WIDTH, room, share));
}

function readWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (!raw) return RIGHT_PANEL_DEFAULT_WIDTH;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? clampRightPanelWidth(n) : RIGHT_PANEL_DEFAULT_WIDTH;
  } catch {
    return RIGHT_PANEL_DEFAULT_WIDTH;
  }
}

function writeWidth(width: number): void {
  try { localStorage.setItem(WIDTH_KEY, String(Math.round(width))); } catch { }
}

export function defaultWorkspacePanelState(): WorkspacePanelState {
  return {
    view: 'browser',
    openViews: [],
    browserTabs: [],
    activeBrowserTabId: null,
    editorTabs: [],
    editorOpenFile: null,
    editorOpenRootPath: null,
  };
}

const VIEWS: RightPanelView[] = ['browser', 'editor', 'git', 'terminal', 'skills', 'review', 'emulator', 'computers'];

function normalizeState(raw: unknown): WorkspacePanelState {
  const base = defaultWorkspacePanelState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const view = VIEWS.includes(r.view as RightPanelView) ? (r.view as RightPanelView) : base.view;
  const browserTabs = Array.isArray(r.browserTabs)
    ? (r.browserTabs as unknown[])
      .filter((t): t is RightPanelBrowserTab =>
        !!t && typeof t === 'object'
        && typeof (t as RightPanelBrowserTab).id === 'string'
        && typeof (t as RightPanelBrowserTab).url === 'string'
        && /^https?:\/\//i.test((t as RightPanelBrowserTab).url))
      .slice(0, MAX_BROWSER_TABS)
    : [];
  const editorTabs = Array.isArray(r.editorTabs)
    ? (r.editorTabs as unknown[]).filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  const activeBrowserTabId = typeof r.activeBrowserTabId === 'string'
    && browserTabs.some((t) => t.id === r.activeBrowserTabId)
    ? r.activeBrowserTabId : (browserTabs[0]?.id ?? null);
  const editorOpenFile = typeof r.editorOpenFile === 'string' && editorTabs.includes(r.editorOpenFile)
    ? r.editorOpenFile : (editorTabs[0] ?? null);
  const editorOpenRootPath = typeof r.editorOpenRootPath === 'string' && r.editorOpenRootPath
    ? r.editorOpenRootPath : null;
  const openViews = Array.isArray(r.openViews) ? VIEWS.filter(v => r.openViews instanceof Array && r.openViews.includes(v)) : [];
  return { view, openViews, browserTabs, activeBrowserTabId, editorTabs, editorOpenFile, editorOpenRootPath };
}

function readWorkspaceState(key: string): WorkspacePanelState {
  try {
    const raw = localStorage.getItem(STATE_KEY_PREFIX + key);
    return raw ? normalizeState(JSON.parse(raw)) : defaultWorkspacePanelState();
  } catch {
    return defaultWorkspacePanelState();
  }
}

function writeWorkspaceState(key: string, state: WorkspacePanelState): void {
  try { localStorage.setItem(STATE_KEY_PREFIX + key, JSON.stringify(state)); } catch { }
}

interface RightPanelStore {
  collapsed: boolean;
  width: number;
  workspaceId: string;
  states: Record<string, WorkspacePanelState>;
  displayedView: DisplayedPanelView | null;
  publishDisplayedView: (workspaceId: string, view: RightPanelView) => () => void;

  setCollapsed: (collapsed: boolean) => void;
  toggleCollapsed: () => void;
  setWidth: (width: number) => void;
  setWorkspace: (workspaceId: string) => void;

  current: () => WorkspacePanelState;
  setView: (view: RightPanelView, workspaceId?: string) => void;
  closeView: (view: RightPanelView, workspaceId: string) => void;
  openEditorFile: (path: string, rootPath?: string | null, workspaceId?: string) => void;
  closeEditorTab: (path: string, workspaceId?: string) => void;
  closeAllEditorTabs: (workspaceId?: string) => void;
  setActiveEditorTab: (path: string | null, workspaceId?: string) => void;
  reorderEditorTabs: (from: number, to: number) => void;
  replaceEditorTabPath: (oldPath: string, newPath: string, workspaceId?: string) => void;
  setEditorRootPath: (rootPath: string | null, workspaceId?: string) => void;
  updateBrowserState: (patch: Partial<Pick<WorkspacePanelState, 'browserTabs' | 'activeBrowserTabId'>>) => void;
}

export const useRightPanelStore = create<RightPanelStore>((set, get) => {
  const patchCurrent = (fn: (s: WorkspacePanelState) => Partial<WorkspacePanelState>, workspaceId = get().workspaceId) => {
    const { states } = get();
    const prev = states[workspaceId] ?? readWorkspaceState(workspaceId);
    const next = { ...prev, ...fn(prev) };
    writeWorkspaceState(workspaceId, next);
    set({ states: { ...states, [workspaceId]: next } });
  };

  return {
    collapsed: true,
    displayedView: null,
    publishDisplayedView: (workspaceId, view) => {
      const displayedView = { workspaceId, view };
      set({ displayedView });
      return () => { if (get().displayedView === displayedView) set({ displayedView: null }); };
    },
    width: readWidth(),
    workspaceId: NO_WORKSPACE_KEY,
    states: { [NO_WORKSPACE_KEY]: readWorkspaceState(NO_WORKSPACE_KEY) },

    setCollapsed: (collapsed) => set({ collapsed }),
    toggleCollapsed: () => set((s) => ({ collapsed: !s.collapsed })),
    setWidth: (width) => {
      const clamped = clampRightPanelWidth(width);
      writeWidth(clamped);
      set({ width: clamped });
    },
    setWorkspace: (workspaceId) => {
      const { states } = get();
      if (states[workspaceId]) { set({ workspaceId }); return; }
      set({ workspaceId, states: { ...states, [workspaceId]: readWorkspaceState(workspaceId) } });
    },

    current: () => {
      const { workspaceId, states } = get();
      return states[workspaceId] ?? defaultWorkspacePanelState();
    },
    setView: (view, workspaceId) => patchCurrent(s => ({ view, openViews: [...new Set([...(s.openViews ?? []), view])] }), workspaceId),
    closeView: (view, workspaceId) => patchCurrent(s => ({ openViews: (s.openViews ?? []).filter(v => v !== view), ...(s.view === view ? { view: 'browser' as const } : {}) }), workspaceId),
    openEditorFile: (path, rootPath, workspaceId) => patchCurrent((s) => {
      const key = (value: string) => value.replace(/\\/g, '/').toLowerCase();
      const canonical = s.editorTabs.find(tab => key(tab) === key(path)) ?? path;
      return {
      openViews: [...new Set([...(s.openViews ?? []), 'editor' as const])],
      editorTabs: s.editorTabs.includes(canonical) ? s.editorTabs : [...s.editorTabs, canonical],
      editorOpenFile: canonical,
      editorOpenRootPath: rootPath === undefined ? s.editorOpenRootPath : rootPath,
    }; }, workspaceId),
    closeEditorTab: (path, workspaceId) => patchCurrent((s) => {
      const idx = s.editorTabs.indexOf(path);
      const editorTabs = s.editorTabs.filter((p) => p !== path);
      let editorOpenFile = s.editorOpenFile;
      if (editorOpenFile === path) {
        editorOpenFile = editorTabs[Math.min(Math.max(idx, 0), editorTabs.length - 1)] ?? null;
      }
      return { editorTabs, editorOpenFile };
    }, workspaceId),
    closeAllEditorTabs: (workspaceId = get().workspaceId) => {
      const current = get().states[workspaceId] ?? readWorkspaceState(workspaceId);
      if (!current.editorTabs.length && current.editorOpenFile === null) return;
      patchCurrent(() => ({ editorTabs: [], editorOpenFile: null }), workspaceId);
    },
    setActiveEditorTab: (path, workspaceId) => patchCurrent((s) => ({
      editorOpenFile: path && s.editorTabs.includes(path) ? path : s.editorOpenFile,
    }), workspaceId),
    reorderEditorTabs: (from, to) => patchCurrent((s) => {
      const tabs = [...s.editorTabs];
      if (from < 0 || from >= tabs.length || to < 0 || to >= tabs.length) return {};
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      return { editorTabs: tabs };
    }),
    replaceEditorTabPath: (oldPath, newPath, workspaceId) => patchCurrent((s) => ({
      editorTabs: s.editorTabs.map((p) => (p === oldPath ? newPath : p)),
      editorOpenFile: s.editorOpenFile === oldPath ? newPath : s.editorOpenFile,
    }), workspaceId),
    setEditorRootPath: (rootPath, workspaceId) => patchCurrent(() => ({ editorOpenRootPath: rootPath }), workspaceId),
    updateBrowserState: (patch) => patchCurrent((s) => {
      const browserTabs = (patch.browserTabs ?? s.browserTabs).slice(0, MAX_BROWSER_TABS);
      const wanted = patch.activeBrowserTabId === undefined ? s.activeBrowserTabId : patch.activeBrowserTabId;
      const activeBrowserTabId = wanted && browserTabs.some((t) => t.id === wanted)
        ? wanted : (browserTabs[0]?.id ?? null);
      return { browserTabs, activeBrowserTabId };
    }),
  };
});

export function useRightPanelWorkspaceState(workspaceId?: string): WorkspacePanelState {
  return useRightPanelStore((s) => s.states[workspaceId ?? s.workspaceId]) ?? defaultWorkspacePanelState();
}

export function rightPanelWorkspaceKey(workspaceId: string | null | undefined, rootPath: string | null | undefined, rowKey?: string | null): string {
  if (rowKey) return `row:${rowKey}`;
  if (workspaceId) return `ws:${workspaceId}`;
  const root = (rootPath ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  return root ? `root:${root}` : NO_WORKSPACE_KEY;
}

export const OPEN_IN_BROWSER_EVENT = 'spalestudio:open-in-browser';
export const OPEN_FILE_IN_EDITOR_EVENT = 'spalestudio:open-file-in-editor';

export function openFileInRightPanel(path: string, rootPath?: string | null): void {
  window.dispatchEvent(new CustomEvent(OPEN_FILE_IN_EDITOR_EVENT, { detail: { path, rootPath: rootPath ?? null } }));
}

export const OPEN_REVIEW_EVENT = 'spalestudio:open-review';

export function openReviewPane(): void {
  window.dispatchEvent(new CustomEvent(OPEN_REVIEW_EVENT));
}

export function openEmulatorPanel(): void {
  const panel = useRightPanelStore.getState();
  panel.setView('emulator');
  panel.setCollapsed(false);
}

export function hasRightPanelWindows(scope: string): boolean {
  const state = useRightPanelStore.getState().states[scope];
  return !!state && (!!state.openViews?.length || !!state.editorTabs.length || !!state.browserTabs.length);
}
