import { useEffect } from 'react';
import { create } from 'zustand';


export interface BrowserTab {
  id: string;
  url: string;
  title?: string;
  favicon?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  historyDepth: number;
  forwardDepth: number;
  pendingUrl?: string;
  requestedNavigation?: number;
  error?: string;
}

export interface BrowserRecent {
  url: string;
  title?: string;
  favicon?: string;
  visitedAt: number;
}

export type BrowserMountStatus = 'idle' | 'mounting' | 'mounted' | 'failed';

const TABS_KEY = (workspaceId: string) => `spale.browser.tabs.${workspaceId}`;
const SAVED_TABS_KEY = (workspaceId: string) => `spale.browser.saved-workspace-tabs.${workspaceId}`;
const savedWorkspaceForScope = new Map<string, string>();
const RECENT_KEY = 'spale.browser.recent';
const MAX_TABS = 50;
const MAX_RECENT = 8;

let counter = 0;
let navigationRequest = 0;
function newId(): string {
  counter += 1;
  return `bt_${Date.now().toString(36)}_${counter.toString(36)}`;
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

export function faviconFor(url: string): string | undefined {
  const host = hostOf(url);
  if (!host) return undefined;
  return `https://icons.duckduckgo.com/ip3/${host}.ico`;
}

export function resolveAddress(raw: string): string {
  const t = raw.trim();
  if (!t) return 'about:blank';
  if (/^about:blank$/i.test(t)) return 'about:blank';
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return searchUrl(t);
  const hostLike =
    /^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]|[a-z0-9-]+(\.[a-z0-9-]+)+)(:\d{1,5})?(\/\S*)?$/i.test(t) ||
    /^localhost(:\d{1,5})?(\/.*)?$/i.test(t);
  if (hostLike && !/\s/.test(t)) return `${isLocalHost(t) ? 'http' : 'https'}://${t}`;
  if (/^[a-z0-9-]+(:\d{1,5})(\/.*)?$/i.test(t)) return `http://${t}`;
  return searchUrl(t);
}

function isLocalHost(hostAndPath: string): boolean {
  const host = hostAndPath.replace(/^\[/, '').split(/[/:\]]/)[0].toLowerCase();
  return host === 'localhost'
    || host === '0.0.0.0'
    || host.endsWith('.local')
    || host.endsWith('.localhost')
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

function searchUrl(q: string): string {
  return `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;
}

function blankTab(url: string): BrowserTab {
  return {
    id: newId(),
    url,
    favicon: faviconFor(url),
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    historyDepth: url === 'about:blank' ? 0 : 1,
    forwardDepth: 0,
    pendingUrl: isWebUrl(url) ? url : undefined,
  };
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}

interface PersistedTabs {
  tabs: Array<{ id: string; url: string; title?: string; favicon?: string }>;
  activeTabId: string | null;
}

export interface ReviewedBrowserState {token:string;workspaceId:string;tabs:PersistedTabs;held:boolean}
const reviewedBrowsers=new Map<string,ReviewedBrowserState>();
export function clearReviewedBrowsers(){
  const current=useBrowserStore.getState();const owned=!!reviewedBrowser(current.workspaceId);reviewedBrowsers.clear();
  if(owned)useBrowserStore.setState({tabs:[],activeTabId:null,recents:[],status:'idle',mountError:null});
}
export function captureReviewedBrowser(workspaceId:string,scope?:string):PersistedTabs {
  const raw=(scope?localStorage.getItem(TABS_KEY(scope)):null)??localStorage.getItem(SAVED_TABS_KEY(workspaceId))??localStorage.getItem(TABS_KEY(workspaceId));
  if(!raw)return {tabs:[],activeTabId:null};
  if(raw.length>512*1024)throw Error('Saved Browser metadata exceeds 512 KiB.');
  const value=JSON.parse(raw);if(!Array.isArray(value.tabs)||value.tabs.length>50)throw Error('Invalid saved Browser tabs.');
  return {tabs:value.tabs.map((t:any)=>({id:t.id,url:t.url,...(typeof t.title==='string'?{title:t.title}:{})})),activeTabId:value.activeTabId??null};
}
export function installReviewedBrowser(token:string,workspaceId:string,tabs:PersistedTabs,scopes:string[]=[]){
  const view={token,workspaceId,tabs:structuredClone(tabs),held:true};reviewedBrowsers.set(workspaceId,view);reviewedBrowsers.set(`row:unowned:ws:${workspaceId}`,view);
  for(const scope of scopes)reviewedBrowsers.set(scope,view);
}
export function reviewedBrowser(scope:string,savedWorkspaceId?:string){return reviewedBrowsers.get(scope)??reviewedBrowsers.get(savedWorkspaceId??savedWorkspaceForScope.get(scope)??scope);}
export function openReviewedBrowser(token:string,workspaceId:string,tabId:string){
  const held=reviewedBrowsers.get(workspaceId);if(!held||held.token!==token||!held.held)throw Error('The exact restored Browser is no longer held.');
  if(!held.tabs.tabs.some(t=>t.id===tabId))throw Error('The reviewed tab no longer exists.');
  const current=useBrowserStore.getState();if(reviewedBrowser(current.workspaceId)!==held)throw Error('Focus the restored Space before opening its Browser.');
  held.held=false;const tabs=held.tabs.tabs.map(t=>({...blankTab(t.url),...t,favicon:undefined,pendingUrl:t.id===tabId?t.url:undefined}));
  useBrowserStore.setState({tabs,activeTabId:tabId,status:'idle',mountError:null});
  workspaceTabs.set(current.workspaceId,{tabs,activeTabId:tabId,status:'idle',mountError:null});
}

function persistTabs(workspaceId: string, tabs: BrowserTab[], activeTabId: string | null): void {
  const kept = tabs
    .filter((t) => isWebUrl(t.url))
    .slice(0, MAX_TABS)
    .map((t) => ({ id: t.id, url: t.url, title: t.title, favicon: t.favicon }));
  const active = kept.some((t) => t.id === activeTabId) ? activeTabId : kept[0]?.id ?? null;
  const snapshot = { tabs: kept, activeTabId: active } satisfies PersistedTabs;
  writeJson(TABS_KEY(workspaceId), snapshot);
  const savedId = savedWorkspaceForScope.get(workspaceId);
  if (savedId) writeJson(SAVED_TABS_KEY(savedId), snapshot);
}

function loadTabs(workspaceId: string): { tabs: BrowserTab[]; activeTabId: string | null } {
  const saved = readJson<PersistedTabs | null>(TABS_KEY(workspaceId), null);
  if (!saved || !Array.isArray(saved.tabs)) return { tabs: [], activeTabId: null };
  const tabs = saved.tabs
    .filter((t) => t && typeof t.url === 'string' && isWebUrl(t.url))
    .slice(0, MAX_TABS)
    .map((t) => ({
      ...blankTab(t.url),
      id: typeof t.id === 'string' && t.id ? t.id : newId(),
      title: t.title,
      favicon: t.favicon || faviconFor(t.url),
    }));
  const activeTabId = tabs.some((t) => t.id === saved.activeTabId) ? saved.activeTabId : tabs[0]?.id ?? null;
  return { tabs, activeTabId };
}

function loadRecents(): BrowserRecent[] {
  const list = readJson<BrowserRecent[]>(RECENT_KEY, []);
  return Array.isArray(list)
    ? list.filter((r) => r && typeof r.url === 'string' && isWebUrl(r.url)).slice(0, MAX_RECENT)
    : [];
}

type BrowserSnapshot = Pick<BrowserStore, 'tabs' | 'activeTabId' | 'status' | 'mountError'>;
const workspaceTabs = new Map<string, BrowserSnapshot>();
const hydratedWorkspaces = new Set<string>();

interface BrowserStore {
  workspaceId: string;
  tabs: BrowserTab[];
  activeTabId: string | null;
  recents: BrowserRecent[];
  fullscreen: boolean;
  panelMounted: boolean;
  status: BrowserMountStatus;
  mountError: string | null;

  hydrate: (workspaceId: string, savedWorkspaceId?: string) => void;
  releaseWorkspace: (workspaceId: string) => void;
  openUrlForWorkspace: (workspaceId: string, url: string, savedWorkspaceId?: string) => BrowserTab | null;
  drivenBlank: Record<string, true>;
  markDriven: (workspaceId: string) => void;
  clearDriven: (workspaceId: string) => void;
  newTab: (url?: string, activate?: boolean) => BrowserTab;
  closeTab: (id: string) => void;
  activateTab: (id: string) => void;
  navigateActive: (url: string) => void;
  applyState: (state: { url?: string; title?: string; isLoading?: boolean; error?: string }) => void;
  noteBack: () => void;
  noteForward: () => void;
  setTabError: (id: string, error: string | undefined) => void;
  setFullscreen: (on: boolean) => void;
  setPanelMounted: (on: boolean) => void;
  setStatus: (status: BrowserMountStatus, error?: string | null) => void;
  touchRecent: (url: string, title?: string, favicon?: string) => void;
  activeTab: () => BrowserTab | null;
}

export const useBrowserStore = create<BrowserStore>((set, get) => ({
  workspaceId: 'default',
  tabs: [],
  activeTabId: null,
  recents: loadRecents(),
  fullscreen: false,
  panelMounted: false,
  status: 'idle',
  mountError: null,

  hydrate: (workspaceId, savedWorkspaceId) => {
    const id = workspaceId || 'default';
    const s = get();
    const bindingChanged = !!savedWorkspaceId && savedWorkspaceForScope.get(id) !== savedWorkspaceId;
    if (savedWorkspaceId) savedWorkspaceForScope.set(id, savedWorkspaceId);
    else savedWorkspaceForScope.delete(id);
    const reviewed=reviewedBrowser(id,savedWorkspaceId);
    if(reviewed?.held){
      const tabs=reviewed.tabs.tabs.map(t=>({...blankTab('about:blank'),id:t.id,url:t.url,title:t.title,favicon:undefined,pendingUrl:undefined}));
      hydratedWorkspaces.add(id);set({workspaceId:id,tabs,activeTabId:reviewed.tabs.activeTabId,recents:[],fullscreen:false,panelMounted:false,status:'idle',mountError:null});return;
    }
    if (s.workspaceId === id && hydratedWorkspaces.has(id) && !bindingChanged) {
      if (savedWorkspaceId) persistTabs(id, s.tabs, s.activeTabId);
      return;
    }
    if (s.workspaceId !== id && (hydratedWorkspaces.has(s.workspaceId) || s.tabs.length || s.activeTabId)) {
      persistTabs(s.workspaceId, s.tabs, s.activeTabId);
      workspaceTabs.set(s.workspaceId, { tabs: s.tabs, activeTabId: s.activeTabId, status: s.status, mountError: s.mountError });
    }
    let seeded = false;
    if (savedWorkspaceId && savedWorkspaceId !== id) {
      const marker = `spale.browser.migrated.${savedWorkspaceId}`;
      try {
        if (!localStorage.getItem(TABS_KEY(id)) || (bindingChanged && s.workspaceId === id && s.tabs.length === 0)) {
          const durable = localStorage.getItem(SAVED_TABS_KEY(savedWorkspaceId));
          const legacy = !localStorage.getItem(marker) ? localStorage.getItem(TABS_KEY(savedWorkspaceId)) : null;
          if (durable !== null || legacy !== null) {
            localStorage.setItem(TABS_KEY(id), durable ?? legacy!);
            seeded = true;
            if (legacy !== null) localStorage.setItem(marker, id);
          }
        }
      } catch { }
    }
    const current = s.workspaceId === id && hydratedWorkspaces.has(id)
      ? { tabs: s.tabs, activeTabId: s.activeTabId, status: s.status, mountError: s.mountError } : undefined;
    const loaded = (!seeded ? current ?? workspaceTabs.get(id) : undefined) ?? { ...loadTabs(id), status: 'idle' as const, mountError: null };
    hydratedWorkspaces.add(id);
    if (savedWorkspaceId) persistTabs(id, loaded.tabs, loaded.activeTabId);
    set({ workspaceId: id, ...loaded, fullscreen: false, panelMounted: false, recents: loadRecents() });
  },
  releaseWorkspace: (workspaceId) => {
    const current = get();
    if (current.workspaceId === workspaceId) persistTabs(workspaceId, current.tabs, current.activeTabId);
    else {
      const cached = workspaceTabs.get(workspaceId);
      if (cached) persistTabs(workspaceId, cached.tabs, cached.activeTabId);
    }
    savedWorkspaceForScope.delete(workspaceId);
    workspaceTabs.delete(workspaceId);
    hydratedWorkspaces.delete(workspaceId);
    if (get().workspaceId === workspaceId) set({ tabs: [], activeTabId: null, status: 'idle', mountError: null, fullscreen: false, panelMounted: false });
  },

  drivenBlank: {},
  markDriven: (workspaceId) => set((s) => ({ drivenBlank: { ...s.drivenBlank, [workspaceId]: true } })),
  clearDriven: (workspaceId) => set((s) => { const { [workspaceId]: _gone, ...rest } = s.drivenBlank; return { drivenBlank: rest }; }),
  openUrlForWorkspace: (workspaceId, url, savedWorkspaceId) => {
    if (!workspaceId || !(isWebUrl(url) || url === 'about:blank')) return null;
    const current = get();
    if (savedWorkspaceId) savedWorkspaceForScope.set(workspaceId, savedWorkspaceId);
    else savedWorkspaceForScope.delete(workspaceId);
    let snapshot = current.workspaceId === workspaceId ? current : workspaceTabs.get(workspaceId);
    if (!snapshot) {
      if (savedWorkspaceId) try {
        if (!localStorage.getItem(TABS_KEY(workspaceId))) {
          const durable = localStorage.getItem(SAVED_TABS_KEY(savedWorkspaceId));
          if (durable) localStorage.setItem(TABS_KEY(workspaceId), durable);
        }
      } catch { }
      snapshot = { ...loadTabs(workspaceId), status: 'idle', mountError: null };
    }
    const tab = { ...(snapshot.tabs.find(tab => tab.url === url) ?? blankTab(url)), pendingUrl: url, requestedNavigation: ++navigationRequest };
    const tabs = snapshot.tabs.some(item => item.id === tab.id)
      ? snapshot.tabs.map(item => item.id === tab.id ? tab : item)
      : [...snapshot.tabs, tab].slice(-MAX_TABS);
    const next = { tabs, activeTabId: tab.id, status: snapshot.status, mountError: snapshot.mountError };
    hydratedWorkspaces.add(workspaceId);
    persistTabs(workspaceId, tabs, tab.id);
    workspaceTabs.set(workspaceId, next);
    if (current.workspaceId === workspaceId) set(next);
    return tab;
  },

  newTab: (url = 'about:blank', activate = true) => {
    const tab = blankTab(url);
    set((s) => {
      const tabs = [...s.tabs, tab].slice(-MAX_TABS);
      const activeTabId = activate ? tab.id : s.activeTabId ?? tab.id;
      persistTabs(s.workspaceId, tabs, activeTabId);
      return { tabs, activeTabId };
    });
    return tab;
  },

  closeTab: (id) => {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return {};
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeTabId = s.activeTabId;
      if (activeTabId === id) {
        const next = tabs[Math.min(idx, tabs.length - 1)];
        activeTabId = next ? next.id : null;
      }
      persistTabs(s.workspaceId, tabs, activeTabId);
      return { tabs, activeTabId };
    });
  },

  activateTab: (id) => {
    set((s) => {
      if (!s.tabs.some((t) => t.id === id) || s.activeTabId === id) return {};
      persistTabs(s.workspaceId, s.tabs, id);
      return { activeTabId: id };
    });
  },

  navigateActive: (url) => {
    set((s) => {
      const active = s.tabs.find((t) => t.id === s.activeTabId);
      if (!active) return {};
      const tabs = s.tabs.map((t) =>
        t.id === active.id
          ? {
              ...t,
              url,
              pendingUrl: url,
              title: undefined,
              favicon: faviconFor(url),
              error: undefined,
              isLoading: isWebUrl(url),
              historyDepth: t.historyDepth + 1,
              forwardDepth: 0,
              canGoBack: t.historyDepth + 1 > 1,
              canGoForward: false,
            }
          : t,
      );
      persistTabs(s.workspaceId, tabs, s.activeTabId);
      return { tabs };
    });
  },

  applyState: (state) => {
    set((s) => {
      const active = s.tabs.find((t) => t.id === s.activeTabId);
      if (!active) return {};
      let next: BrowserTab = { ...active };
      if (typeof state.url === 'string' && state.url) {
        const url = state.url;
        if (url !== next.url) {
          const expected = next.pendingUrl;
          const counted = expected && (url === expected || url.replace(/\/$/, '') === expected.replace(/\/$/, ''));
          if (!counted && isWebUrl(url)) {
            next.historyDepth = next.historyDepth + 1;
            next.forwardDepth = 0;
          }
          next.url = url;
          next.favicon = faviconFor(url) ?? next.favicon;
          if (!counted) next.title = undefined;
        }
        next.pendingUrl = undefined;
        next.requestedNavigation = undefined;
      }
      if (typeof state.title === 'string') next.title = state.title || undefined;
      if (typeof state.isLoading === 'boolean') {
        next.isLoading = state.isLoading;
        if (!state.isLoading) next.error = undefined;
      }
      if (typeof state.error === 'string') next.error = state.error || undefined;
      next.canGoBack = next.historyDepth > 1;
      next.canGoForward = next.forwardDepth > 0;
      const tabs = s.tabs.map((t) => (t.id === active.id ? next : t));
      persistTabs(s.workspaceId, tabs, s.activeTabId);
      if (isWebUrl(next.url) && state.isLoading === false) {
        queueMicrotask(() => get().touchRecent(next.url, next.title, next.favicon));
      }
      return { tabs };
    });
  },

  noteBack: () => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === s.activeTabId && t.historyDepth > 1
          ? {
              ...t,
              historyDepth: t.historyDepth - 1,
              forwardDepth: t.forwardDepth + 1,
              canGoBack: t.historyDepth - 1 > 1,
              canGoForward: true,
              pendingUrl: undefined,
            }
          : t,
      ),
    }));
  },

  noteForward: () => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === s.activeTabId && t.forwardDepth > 0
          ? {
              ...t,
              historyDepth: t.historyDepth + 1,
              forwardDepth: t.forwardDepth - 1,
              canGoBack: true,
              canGoForward: t.forwardDepth - 1 > 0,
              pendingUrl: undefined,
            }
          : t,
      ),
    }));
  },

  setTabError: (id, error) => {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, error, isLoading: false } : t)) }));
  },

  setFullscreen: (on) => set({ fullscreen: on }),
  setPanelMounted: (on) => set({ panelMounted: on }),
  setStatus: (status, error = null) => set({ status, mountError: error }),

  touchRecent: (url, title, favicon) => {
    if (!isWebUrl(url)) return;
    set((s) => {
      const rest = s.recents.filter((r) => r.url !== url);
      const recents = [{ url, title, favicon, visitedAt: Date.now() }, ...rest].slice(0, MAX_RECENT);
      writeJson(RECENT_KEY, recents);
      return { recents };
    });
  },

  activeTab: () => {
    const s = get();
    return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  },
}));


interface SuppressStore {
  count: number;
  acquire: () => void;
  release: () => void;
}

export const useNativeOverlaySuppress = create<SuppressStore>((set) => ({
  count: 0,
  acquire: () => set((s) => ({ count: s.count + 1 })),
  release: () => set((s) => ({ count: Math.max(0, s.count - 1) })),
}));

export function useSuppressNativeOverlay(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const { acquire, release } = useNativeOverlaySuppress.getState();
    acquire();
    return () => release();
  }, [active]);
}
