import { currentBrowserWorkspace, openWorkspaceBrowser } from '../../lib/browser/workspace-browser';
import { chatBrowserScope } from '../../lib/browser/chat-browser-scope';
import { useChatStore } from '../../stores/chat-store';
import { useDestinationStore } from '../../stores/destination-store';
import { browserWorkspaceScope, claimBrowserView, forgetBrowserView, reportBrowserView, retireBrowserView, visibleBrowserSlot } from './browser-lifecycle';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Camera, Copy, FolderOpen, Globe, Layers,
  Maximize2, Minimize2, Plus, RotateCw, Send, Square, X,
} from 'lucide-react';
import './browser.css';
import { BrowserDriver } from './BrowserDriver';
import {
  type BrowserTab, faviconFor, hostOf, isWebUrl, resolveAddress,
  useBrowserStore, useNativeOverlaySuppress, reviewedBrowser,
} from './browser-store';
import { useDockStore } from '../../stores/dock-store';
import { useRightPanelStore } from '../right-panel/right-panel-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { useSettingsStore } from '../../stores/settings-store';
import { matchesShortcut, parseShortcut } from '../../hooks/useShortcuts';
import { registerAutomationBrowser } from '../../lib/automation-browser-controller';
import {retainHeldTerminalInput} from '../../lib/automation-terminal-insert-owner';
import { writeTerminal } from '../../lib/terminal-input';


type Rect = { x: number; y: number; width: number; height: number };
type NativeBrowserState = Parameters<Parameters<Window['spalestudio']['onBrowserState']>[0]>[0];
type NativeBrowserOpen = Parameters<Parameters<Window['spalestudio']['onBrowserOpenUrl']>[0]>[0];

const BACKOFF = [120, 300, 650, 1100, 1600];
const KICKS = [80, 200, 400];
const RECOVER_DELAY = 1100;

const OVERLAY_SELECTOR = [
  '.modal-overlay', '.dest-overlay', '.command-palette-overlay',
  '[class*="-overlay"]', '[class*="backdrop"]',
  '[role="dialog"]', '[role="menu"]', '[role="listbox"]',
  '.zenith-ctx-menu', '.sb-popover',
].join(', ');

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function measure(el: HTMLElement | null): Rect | null {
  if (!visibleBrowserSlot(el)) return null;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  const x = Math.max(0, r.left);
  const y = Math.max(0, r.top);
  const right = Math.min(window.innerWidth, r.right);
  const bottom = Math.min(window.innerHeight, r.bottom);
  if (right - x < 2 || bottom - y < 2) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(right - x), height: Math.round(bottom - y) };
}

function intersects(a: Rect, b: DOMRect): boolean {
  return b.left < a.x + a.width && b.right > a.x && b.top < a.y + a.height && b.bottom > a.y;
}

function overlapped(rect: Rect, own: HTMLElement | null): boolean {
  const nodes = document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
  for (const n of Array.from(nodes)) {
    if (own && own.contains(n) && !n.classList.contains('sb-popover')) continue;
    if (n.id === 'spale-tooltip') continue;
    const rs = n.getClientRects();
    if (!rs.length) continue;
    for (const r of Array.from(rs)) {
      if (r.width > 0 && r.height > 0 && intersects(rect, r)) return true;
    }
  }
  return false;
}

function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
    || !!el.closest('.xterm');
}

function baseName(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i >= 0 ? path.slice(i + 1) : path;
}

function joinPath(root: string, ...parts: string[]): string {
  const sep = root.includes('\\') ? '\\' : '/';
  return [root.replace(/[\\/]+$/, ''), ...parts].join(sep);
}

function captureDir(): string {
  const root = useFileExplorerStore.getState().rootPath;
  if (root) return joinPath(root, '.spalecontest', 'captures');
  const term = useTerminalStore.getState();
  const active = term.sessions.find((s) => s.id === term.activeId) ?? term.sessions[0];
  if (active?.cwd) return joinPath(active.cwd, '.spalecontest', 'captures');
  return '';
}

function savedWorkspaceIdForScope(scope: string): string | undefined {
  const row = useOpenWorkspacesStore.getState().entries.find(entry => `row:${entry.key}` === scope);
  return row?.workspaceId || undefined;
}

function currentWorkspaceId(): string {
  return currentBrowserWorkspace();
}


let installed = false;
const globalDisposers: Array<() => void> = [];
function installGlobalHooks(): void {
  if (installed || typeof window === 'undefined' || /[?&]floating=true/.test(window.location.search)) return;
  installed = true;
  const hydrate = () => {
    const scope = currentWorkspaceId();
    useBrowserStore.getState().hydrate(scope, savedWorkspaceIdForScope(scope));
  };
  hydrate();
  globalDisposers.push(useDestinationStore.subscribe((s, prev) => {
    if (s.open !== prev.open) hydrate();
  }));
  globalDisposers.push(useChatStore.subscribe((s, prev) => {
    for (const id of Object.keys(prev.threads)) if (!s.threads[id]) {
      const scope = chatBrowserScope(id);
      retireBrowserView(scope);
      useBrowserStore.getState().releaseWorkspace(scope);
    }
    if (s.selectedId !== prev.selectedId && useDestinationStore.getState().open === 'chat') hydrate();
  }));
  globalDisposers.push(useOpenWorkspacesStore.subscribe((s, prev) => {
    const remaining = new Set(s.entries.map(row => row.key));
    for (const row of prev.entries) if (!remaining.has(row.key)) {
      const scope = `row:${row.key}`;
      retireBrowserView(scope);
      useBrowserStore.getState().releaseWorkspace(scope);
    }
    if (s.activeKey !== prev.activeKey || s.entries.find(row => row.key === s.activeKey)?.workspaceId
      !== prev.entries.find(row => row.key === prev.activeKey)?.workspaceId) hydrate();
  }));
  globalDisposers.push(useEnhancedWorkspaceStore.subscribe((s, prev) => {
    if (s.currentWorkspaceId !== prev.currentWorkspaceId) hydrate();
  }));
  const onOpen = (e: Event) => {
    const url = String((e as CustomEvent<{ url?: string }>).detail?.url ?? '').trim();
    if (!url) return;
    openWorkspaceBrowser(resolveAddress(url));
  };
  window.addEventListener('spalestudio:open-in-browser', onOpen);
  globalDisposers.push(() => window.removeEventListener('spalestudio:open-in-browser', onOpen));
}
installGlobalHooks();
if (import.meta.hot) import.meta.hot.dispose(() => {
  for (const dispose of globalDisposers.splice(0)) dispose();
  installed = false;
});

export function openInBrowser(url: string): void {
  window.dispatchEvent(new CustomEvent('spalestudio:open-in-browser', { detail: { url } }));
}


export interface BrowserPanelProps { workspaceKey?: string; active?: boolean; restoreViewsToken?:string; reviewedRestore?:boolean }

export const BrowserPanel: React.FC<BrowserPanelProps> = ({ workspaceKey, active = true, restoreViewsToken, reviewedRestore }) => {
  useBrowserStore(s=>s.tabs);
  const scope=workspaceKey?browserWorkspaceScope(workspaceKey):currentWorkspaceId();
  const held=reviewedBrowser(scope,savedWorkspaceIdForScope(scope));
  if(held?.held||(reviewedRestore&&(!held||held.token!==restoreViewsToken)))return <div className="sb-root"><div className="sb-empty"><div className="sb-empty-card"><Globe size={28}/><h2>Restored Browser</h2><p>Saved tabs are held without navigation. Use the reviewed browser_restored_open action to open a tab.</p>{held?.tabs.tabs.map(t=><p key={t.id}>{hostOf(t.url)??'Saved tab'}</p>)}</div></div></div>;
  const floating = typeof window !== 'undefined' && /[?&]floating=true/.test(window.location.search);
  if (floating) {
    return (
      <div className="sb-root">
        <div className="sb-empty">
          <div className="sb-empty-card">
            <Globe size={28} className="sb-empty-icon" />
            <h2>Browser</h2>
            <p>The browser lives in the main window. Dock this panel back to use it.</p>
          </div>
        </div>
      </div>
    );
  }
  if (!workspaceKey) return <div className="sb-root"><div className="sb-empty"><div className="sb-empty-card">
    <Globe size={28} className="sb-empty-icon" /><h2>Browser</h2>
    <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
      const rp = useRightPanelStore.getState(); rp.setView('browser'); rp.setCollapsed(false);
    }}>Open browser</button>
  </div></div></div>;
  return <BrowserPanelBody key={scope} workspaceKey={scope} active={active} />;
};

const EMPTY_TABS: BrowserTab[] = [];
const BrowserPanelBody: React.FC<{ workspaceKey: string; active: boolean }> = ({ workspaceKey, active }) => {
  const scopeReady = useBrowserStore((s) => s.workspaceId === workspaceKey);
  const tabs = useBrowserStore((s) => s.workspaceId === workspaceKey ? s.tabs : EMPTY_TABS);
  const activeTabId = useBrowserStore((s) => s.activeTabId);
  const recents = useBrowserStore((s) => s.recents);
  const fullscreen = useBrowserStore((s) => s.fullscreen) && active;
  const status = useBrowserStore((s) => s.status);
  const mountError = useBrowserStore((s) => s.mountError);
  const driven = useBrowserStore((s) => !!s.drivenBlank[workspaceKey]);
  const suppress = useNativeOverlaySuppress((s) => s.count);
  const dockVersion = useDockStore((s) => s._version);
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  const addToast = useToastStore((s) => s.addToast);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId) ?? null, [tabs, activeTabId]);

  const rootRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [capture, setCapture] = useState<{ path: string; name: string } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [tick, setTick] = useState(0);

  const webviewUrlRef = useRef<string | null>(null);
  const desiredUrlRef = useRef<string | null>(null);
  const lastRectRef = useRef<Rect | null>(null);
  const lastVisibleRef = useRef(false);
  const lastFullscreenRef = useRef(false);
  const mountedRef = useRef(false);
  const instanceRef = useRef<number | null>(null);
  const pendingStatesRef = useRef<NativeBrowserState[]>([]);
  const pendingOpensRef = useRef<NativeBrowserOpen[]>([]);
  const mountEpochRef = useRef(0);
  const inflightRef = useRef(false);
  const attemptRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const activeTabIdRef = useRef<string | null>(null);
  const ownerRef = useRef<ReturnType<typeof claimBrowserView> | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const isCurrent = useCallback(() => !!ownerRef.current?.current()
    && useBrowserStore.getState().workspaceId === workspaceKey, [workspaceKey]);

  const canCopyImage = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;

  useEffect(() => {
    if (!activeTab) {
      desiredUrlRef.current = null;
      return;
    }
    if (activeTabIdRef.current !== activeTab.id) {
      activeTabIdRef.current = activeTab.id;
      desiredUrlRef.current = activeTab.url;
    } else if (activeTab.pendingUrl) {
      desiredUrlRef.current = activeTab.pendingUrl;
    }
    setTick((n) => n + 1);
  }, [activeTab]);

  useEffect(() => {
    if (!editing) setDraft(activeTab && activeTab.url !== 'about:blank' ? activeTab.url : '');
  }, [activeTab?.url, activeTab?.id, editing]);

  useEffect(() => {
    const owner = claimBrowserView(workspaceKey);
    ownerRef.current = owner;
    const store = useBrowserStore.getState();
    store.hydrate(workspaceKey, savedWorkspaceIdForScope(workspaceKey));
    store.setPanelMounted(true);
    return () => {
      if (owner.current()) {
        void window.spalestudio.browserSetVisible?.(false, workspaceKey);
        if (mountedRef.current) reportBrowserView(workspaceKey, false);
        if (useBrowserStore.getState().workspaceId === workspaceKey) {
          store.setPanelMounted(false); store.setFullscreen(false);
        }
      }
      owner.release();
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      retryTimerRef.current = null;
      rafRef.current = null;
      mountedRef.current = false;
      lastVisibleRef.current = false;
    };
  }, [workspaceKey]);

  const applyNativeState = useCallback((st: NativeBrowserState) => {
    const requested = useBrowserStore.getState().activeTab();
    if (requested?.requestedNavigation && st.url !== requested.pendingUrl) return;
    if (typeof st.url === 'string' && st.url) {
      webviewUrlRef.current = st.url;
      desiredUrlRef.current = st.url;
    }
    useBrowserStore.getState().applyState(st);
  }, []);
  useEffect(() => {
    const offState = window.spalestudio.onBrowserState?.((st) => {
      if (st.workspaceId !== workspaceKey || !isCurrent()) return;
      if (instanceRef.current === null) {
        if (inflightRef.current && Number.isSafeInteger(st.instanceId) && (st.instanceId ?? 0) > 0) {
          pendingStatesRef.current = [...pendingStatesRef.current.slice(-15), st];
        }
        return;
      }
      if (st.instanceId === instanceRef.current) applyNativeState(st);
    });
    const offOpen = window.spalestudio.onBrowserOpenUrl?.((p) => {
      if (p?.workspaceId !== workspaceKey || !isCurrent() || !p.url || !isWebUrl(p.url)) return;
      if (instanceRef.current === null) {
        if (inflightRef.current && Number.isSafeInteger(p.instanceId) && (p.instanceId ?? 0) > 0) {
          pendingOpensRef.current = [...pendingOpensRef.current.slice(-3), p];
        }
        return;
      }
      if (p.instanceId === instanceRef.current) useBrowserStore.getState().newTab(p.url, true);
    });
    return () => { offState?.(); offOpen?.(); };
  }, [workspaceKey, isCurrent, applyNativeState]);

  const schedule = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setTick((n) => n + 1);
    });
  }, []);

  const kick = useCallback(() => {
    schedule();
    for (const ms of KICKS) window.setTimeout(schedule, ms);
  }, [schedule]);

  useEffect(() => {
    const slot = slotRef.current;
    const ro = slot ? new ResizeObserver(schedule) : null;
    if (slot && ro) ro.observe(slot);
    if (rootRef.current && ro) ro.observe(rootRef.current);
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [schedule, activeTab?.id, fullscreen]);

  useEffect(() => { kick(); }, [dockVersion, kick, fullscreen, suppress, popoverOpen, active]);

  useEffect(() => {
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden'] });
    const timer = window.setInterval(schedule, 1000);
    return () => {
      mo.disconnect();
      window.clearInterval(timer);
    };
  }, [schedule]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest) return;
      if (t.closest('.flexlayout__splitter, .flexlayout__tab_button, .flexlayout__border_button, .flexlayout__tabset_tabbar_outer, .rp-resize-handle')) {
        setDragging(true);
      }
    };
    const up = () => {
      setDragging((was) => {
        if (was) kick();
        return false;
      });
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', up);
    };
  }, [kick]);

  const failMount = useCallback((why: string) => {
    if (!isCurrent()) return;
    const attempt = attemptRef.current;
    if (attempt < BACKOFF.length) {
      attemptRef.current = attempt + 1;
      useBrowserStore.getState().setStatus('mounting', why);
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        lastRectRef.current = null;
        schedule();
      }, BACKOFF[attempt]);
    } else {
      useBrowserStore.getState().setStatus('failed', why);
    }
  }, [schedule, isCurrent]);

  useEffect(() => {
    if (!scopeReady || !isCurrent()) return;
    const rect = measure(slotRef.current);
    const tab = activeTab;
    const over = rect ? overlapped(rect, rootRef.current) : false;
    if (driven && tab && isWebUrl(tab.url)) useBrowserStore.getState().clearDriven(workspaceKey);
    const wantVisible =
      active && !!tab && (isWebUrl(desiredUrlRef.current ?? tab.url) || driven) && !!rect && !suppress && !over
      && !dragging && !popoverOpen && !recovering && status !== 'failed';
    if (mountedRef.current) reportBrowserView(workspaceKey, wantVisible);
    if (!tab && (mountedRef.current || inflightRef.current)) {
      void window.spalestudio.browserDestroy?.(workspaceKey);
      mountEpochRef.current++;
      inflightRef.current = false; instanceRef.current = null;
      pendingStatesRef.current = []; pendingOpensRef.current = [];
      mountedRef.current = false; lastVisibleRef.current = false;
      webviewUrlRef.current = null; lastRectRef.current = null;
      forgetBrowserView(workspaceKey);
      return;
    }

    if (!wantVisible) {
      if (lastVisibleRef.current || inflightRef.current) {
        lastVisibleRef.current = false;
        void window.spalestudio.browserSetVisible?.(false, workspaceKey);
      }
      return;
    }
    if (inflightRef.current) return;

    const desired = desiredUrlRef.current ?? tab.url;
    const needsUrl = desired !== webviewUrlRef.current || !!tab.requestedNavigation;
    const needsRect = !sameRect(rect, lastRectRef.current) || lastFullscreenRef.current !== fullscreen;
    if (mountedRef.current && !needsUrl && !needsRect) {
      if (!lastVisibleRef.current) {
        lastVisibleRef.current = true;
        void window.spalestudio.browserSetVisible?.(true, workspaceKey);
      }
      return;
    }

    inflightRef.current = true;
    const wasMounted = mountedRef.current;
    if (!wasMounted) useBrowserStore.getState().setStatus('mounting');
    const fn = window.spalestudio.browserMount;
    if (typeof fn !== 'function') {
      inflightRef.current = false;
      useBrowserStore.getState().setStatus('failed', 'This build has no browser bridge.');
      return;
    }
    const tabId = tab.id;
    const requestedNavigation = tab.requestedNavigation;
    const mountEpoch = ++mountEpochRef.current;
    fn(rect, desired, fullscreen, workspaceKey, !wasMounted && !requestedNavigation).then((res) => {
      if (!isCurrent() || mountEpoch !== mountEpochRef.current) return;
      inflightRef.current = false;
      const latestTab = useBrowserStore.getState().activeTab();
      const tabChanged = latestTab?.id !== tabId || latestTab.requestedNavigation !== requestedNavigation;
      if (!res || !res.ok) {
        if (tabChanged) { schedule(); return; }
        const why = res?.error || 'The browser did not answer.';
        if (/invalid URL/i.test(why)) {
          useBrowserStore.getState().setTabError(tabId, why);
          webviewUrlRef.current = desired;
          desiredUrlRef.current = desired;
          if (!wasMounted) useBrowserStore.getState().setStatus('idle');
          return;
        }
        mountedRef.current = false;
        lastVisibleRef.current = false;
        failMount(why);
        return;
      }
      if (res.workspaceId !== workspaceKey || !Number.isSafeInteger(res.instanceId) || (res.instanceId ?? 0) <= 0) {
        failMount('The browser returned an invalid workspace owner.'); return;
      }
      instanceRef.current = res.instanceId!;
      mountedRef.current = true;
      lastVisibleRef.current = true;
      lastRectRef.current = rect;
      lastFullscreenRef.current = fullscreen;
      webviewUrlRef.current = res.url ?? desired;
      attemptRef.current = 0;
      const queuedStates = pendingStatesRef.current.splice(0);
      const queuedOpens = pendingOpensRef.current.splice(0);
      if (!tabChanged) {
        desiredUrlRef.current = res.url ?? desired;
        applyNativeState({ url: res.url, title: res.title, isLoading: res.isLoading });
        for (const st of queuedStates) if (st.instanceId === res.instanceId) applyNativeState(st);
        for (const open of queuedOpens) if (open.instanceId === res.instanceId) useBrowserStore.getState().newTab(open.url, true);
      }
      useBrowserStore.getState().setStatus('mounted');
      reportBrowserView(workspaceKey, activeRef.current);
      if (!activeRef.current) {
        lastVisibleRef.current = false;
        void window.spalestudio.browserSetVisible?.(false, workspaceKey);
      }
      if (res.path === 'cold') kick();
      schedule();
    }).catch((err: unknown) => {
      if (!isCurrent() || mountEpoch !== mountEpochRef.current) return;
      inflightRef.current = false;
      mountedRef.current = false;
      lastVisibleRef.current = false;
      failMount(err instanceof Error ? err.message : String(err));
    });
  }, [driven, tick, activeTab, suppress, dragging, popoverOpen, recovering, status, fullscreen, failMount, kick, schedule, active, scopeReady, workspaceKey, isCurrent, applyNativeState]);

  const go = useCallback((raw: string) => {
    const url = resolveAddress(raw);
    const store = useBrowserStore.getState();
    if (store.activeTabId) store.navigateActive(url);
    else store.newTab(url, true);
    setEditing(false);
    inputRef.current?.blur();
  }, []);

  const back = useCallback(() => {
    if (!activeTab?.canGoBack) return;
    useBrowserStore.getState().noteBack();
    void window.spalestudio.browserGoBack?.(workspaceKey);
  }, [activeTab]);

  const forward = useCallback(() => {
    if (!activeTab?.canGoForward) return;
    useBrowserStore.getState().noteForward();
    void window.spalestudio.browserGoForward?.(workspaceKey);
  }, [activeTab]);

  const recover = useCallback(() => {
    setRecovering(true);
    setCapture(null);
    void window.spalestudio.browserDestroy?.(workspaceKey);
    mountEpochRef.current++;
    inflightRef.current = false; instanceRef.current = null;
    pendingStatesRef.current = []; pendingOpensRef.current = [];
    mountedRef.current = false;
    lastVisibleRef.current = false;
    lastRectRef.current = null;
    webviewUrlRef.current = null;
    attemptRef.current = 0;
    useBrowserStore.getState().setStatus('idle');
    window.setTimeout(() => {
      setRecovering(false);
      kick();
    }, RECOVER_DELAY);
  }, [kick]);

  useEffect(() => registerAutomationBrowser(workspaceKey, {
    current: () => isCurrent() && activeRef.current && !recovering,
    recover,
  }), [workspaceKey, isCurrent, recover, recovering]);

  const reload = useCallback((e?: React.MouseEvent) => {
    if (e?.shiftKey) {
      recover();
      return;
    }
    if (!activeTab) return;
    if (activeTab.isLoading) {
      void window.spalestudio.browserStop?.(workspaceKey);
      useBrowserStore.getState().applyState({ isLoading: false });
      return;
    }
    if (activeTab.error && !mountedRef.current) {
      recover();
      return;
    }
    useBrowserStore.getState().applyState({ isLoading: true });
    void window.spalestudio.browserReload?.(workspaceKey);
  }, [activeTab, recover]);

  const retryTab = useCallback(() => {
    if (!activeTab) return;
    useBrowserStore.getState().setTabError(activeTab.id, undefined);
    webviewUrlRef.current = null;
    useBrowserStore.getState().navigateActive(activeTab.url);
    if (status === 'failed') {
      attemptRef.current = 0;
      useBrowserStore.getState().setStatus('idle');
      lastRectRef.current = null;
      kick();
    }
  }, [activeTab, status, kick]);

  const screenshot = useCallback(async () => {
    if (!activeTab || capturing) return;
    const fn = window.spalestudio.browserCaptureToFile;
    if (typeof fn !== 'function') {
      addToast('warning', 'Screenshots are not available in this build.');
      return;
    }
    setCapturing(true);
    try {
      const res = await fn(captureDir(), workspaceKey);
      if (!isCurrent()) return;
      if (!res || !res.ok || !res.path) {
        addToast('error', res?.error ? `Screenshot failed: ${res.error}` : 'Screenshot failed.');
        return;
      }
      window.spalestudio.clipboardWriteText?.(res.path);
      setCapture({ path: res.path, name: baseName(res.path) });
    } finally {
      setCapturing(false);
    }
  }, [activeTab, capturing, addToast]);

  const sendToAgent = useCallback(() => {
    if (!capture) return;
    const term = useTerminalStore.getState();
    const id = term.activeId ?? term.sessions[0]?.id;
    if (!id) {
      addToast('warning', 'No agent terminal is open.');
      return;
    }
    if(retainHeldTerminalInput(id,capture.path)){addToast('info','Path kept in the terminal draft while a reviewed paste finishes.');return;}
    writeTerminal(id, capture.path);
    addToast('success', 'Path sent to the agent.');
  }, [capture, addToast]);

  const copyImage = useCallback(async () => {
    if (!capture) return;
    try {
      const res = await window.spalestudio.browserCapture?.(workspaceKey);
      if (!isCurrent()) return;
      if (!res?.ok || !res.bytes) throw new Error(res?.error || 'no picture');
      const blob = new Blob([Uint8Array.from(res.bytes)], { type: 'image/png' });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      addToast('success', 'Image copied.');
    } catch (err) {
      addToast('error', `Could not copy the image: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [capture, addToast]);

  const reveal = useCallback(() => {
    if (!capture) return;
    try {
      window.spalestudio.fsReveal(capture.path);
    } catch {
      addToast('error', 'Could not reveal the file.');
    }
  }, [capture, addToast]);

  const toggleFullscreen = useCallback(() => {
    const store = useBrowserStore.getState();
    store.setFullscreen(!store.fullscreen);
    setPopoverOpen(false);
    lastRectRef.current = null;
  }, []);

  const focusAddress = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  useEffect(() => {
    const byId = new Map(shortcuts.map((s) => [s.id, parseShortcut(s.keys)]));
    const focusUrl = byId.get('browserFocusUrl') ?? parseShortcut('Ctrl+L');
    const shot = byId.get('browserScreenshot') ?? parseShortcut('Ctrl+Shift+S');
    const reloadKey = byId.get('browserReload') ?? parseShortcut('Ctrl+R');
    const onKey = (e: KeyboardEvent) => {
      const visible = active && isCurrent() && !!measure(rootRef.current) && !suppress;
      if (e.key === 'Escape') {
        if (popoverOpen) { setPopoverOpen(false); return; }
        if (useBrowserStore.getState().fullscreen) {
          e.preventDefault();
          e.stopImmediatePropagation();
          useBrowserStore.getState().setFullscreen(false);
          lastRectRef.current = null;
        }
        return;
      }
      if (!visible) return;
      if (matchesShortcut(e, focusUrl) && !isTyping() && !document.activeElement?.closest('.xterm, .terminal-panel')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        focusAddress();
        return;
      }
      if (!measure(slotRef.current)) return;
      if (matchesShortcut(e, shot) && !isTyping()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        void screenshot();
        return;
      }
      if (matchesShortcut(e, reloadKey) && !isTyping()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        reload();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shortcuts, suppress, popoverOpen, focusAddress, screenshot, reload, active, isCurrent]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active || !isCurrent() || !e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!measure(slotRef.current) || isTyping()) return;
      if (e.key === '[') { e.preventDefault(); back(); }
      if (e.key === ']') { e.preventDefault(); forward(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [back, forward, active, isCurrent]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('.sb-popover, .sb-tabs-pill')) return;
      setPopoverOpen(false);
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [popoverOpen]);

  const setSlot = useCallback((el: HTMLDivElement | null) => {
    slotRef.current = el;
    if (el) kick();
  }, [kick]);

  const chrome = (
    <>
      <Toolbar
        tab={activeTab}
        tabCount={tabs.length}
        draft={draft}
        inputRef={inputRef}
        fullscreen={fullscreen}
        capturing={capturing}
        popoverOpen={popoverOpen}
        onDraft={setDraft}
        onEditing={setEditing}
        onGo={go}
        onBack={back}
        onForward={forward}
        onReload={reload}
        onScreenshot={() => void screenshot()}
        onFullscreen={toggleFullscreen}
        onTabs={() => setPopoverOpen((o) => !o)}
      />
      {activeTab?.isLoading && <div className="sb-progress" aria-hidden="true"><span /></div>}
      {capture && (
        <div className="sb-strip sb-strip-capture" role="status">
          <Camera size={14} />
          <span className="sb-strip-text"><strong>{capture.name}</strong> saved — path copied</span>
          <button type="button" className="sb-strip-btn" onClick={sendToAgent} title="Write the path into the active agent terminal">
            <Send size={12} /> Send to agent
          </button>
          {canCopyImage && (
            <button type="button" className="sb-strip-btn" onClick={() => void copyImage()} title="Copy the picture itself">
              <Copy size={12} /> Copy image
            </button>
          )}
          <button type="button" className="sb-strip-btn" onClick={reveal} title="Show the file in its folder">
            <FolderOpen size={12} /> Reveal
          </button>
          <button type="button" className="sb-strip-close" onClick={() => setCapture(null)} aria-label="Dismiss">
            <X size={13} />
          </button>
        </div>
      )}
      {activeTab?.error && status !== 'failed' && (
        <div className="sb-strip sb-strip-error" role="alert">
          <AlertTriangle size={14} />
          <span className="sb-strip-text">{activeTab.error}</span>
          <button type="button" className="sb-strip-btn" onClick={retryTab}>Retry</button>
        </div>
      )}
      {popoverOpen && (
        <TabsPopover
          tabs={tabs}
          activeTabId={activeTabId}
          onPick={(id) => { useBrowserStore.getState().activateTab(id); setPopoverOpen(false); }}
          onClose={(id) => useBrowserStore.getState().closeTab(id)}
          onNew={() => { useBrowserStore.getState().newTab('about:blank', true); setPopoverOpen(false); window.setTimeout(focusAddress, 0); }}
        />
      )}
    </>
  );

  const body = activeTab ? (
    <div className="sb-body">
      <div className="sb-slot" ref={setSlot} data-browser-slot="">
        <div className="sb-ghost" aria-hidden="true">
          <Favicon tab={activeTab} size={18} />
          <div className="sb-ghost-title">{activeTab.title || hostOf(activeTab.url) || 'New tab'}</div>
          <div className="sb-ghost-url">{activeTab.url === 'about:blank' ? '' : activeTab.url}</div>
          {status === 'mounting' && <div className="sb-ghost-note">{recovering ? 'Recovering…' : 'Starting the browser…'}</div>}
        </div>
      </div>
      {status === 'failed' && (
        <div className="sb-recover">
          <div className="sb-recover-card" role="alert">
            <AlertTriangle size={20} />
            <h3>Browser failed to mount</h3>
            <p>{mountError || 'The native webview did not come up.'}</p>
            <div className="sb-recover-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={retryTab}>Try again</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={recover}>Rebuild the browser</button>
            </div>
          </div>
        </div>
      )}
    </div>
  ) : (
    <EmptyState
      recents={recents}
      onNew={() => { useBrowserStore.getState().newTab('about:blank', true); window.setTimeout(focusAddress, 0); }}
      onOpen={(url) => useBrowserStore.getState().newTab(url, true)}
    />
  );

  if (fullscreen) {
    return (
      <>
        <div className="sb-root sb-root-parked">
          <div className="sb-parked">
            <Maximize2 size={16} />
            <span>The browser is in full screen.</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={toggleFullscreen}>Exit full screen</button>
          </div>
        </div>
        {createPortal(
          <div className="sb-root sb-fullscreen" ref={rootRef} data-browser-fullscreen="">
            {chrome}
            {body}
          </div>,
          document.body,
        )}
      </>
    );
  }

  return (
    <div className="sb-root" ref={rootRef}>
      {chrome}
      {body}
      <BrowserDriver workspaceKey={workspaceKey} />
    </div>
  );
};


const Favicon: React.FC<{ tab: Pick<BrowserTab, 'url' | 'favicon'> | { url: string; favicon?: string }; size?: number }> = ({ tab, size = 14 }) => {
  const [broken, setBroken] = useState(false);
  const src = tab.favicon ?? faviconFor(tab.url);
  useEffect(() => { setBroken(false); }, [src]);
  if (!src || broken) return <Globe size={size} className="sb-favicon sb-favicon-globe" />;
  return <img className="sb-favicon" src={src} width={size} height={size} alt="" onError={() => setBroken(true)} />;
};

interface ToolbarProps {
  tab: BrowserTab | null;
  tabCount: number;
  draft: string;
  inputRef: React.RefObject<HTMLInputElement>;
  fullscreen: boolean;
  capturing: boolean;
  popoverOpen: boolean;
  onDraft: (v: string) => void;
  onEditing: (v: boolean) => void;
  onGo: (raw: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: (e: React.MouseEvent) => void;
  onScreenshot: () => void;
  onFullscreen: () => void;
  onTabs: () => void;
}

const Toolbar: React.FC<ToolbarProps> = ({
  tab, tabCount, draft, inputRef, fullscreen, capturing, popoverOpen,
  onDraft, onEditing, onGo, onBack, onForward, onReload, onScreenshot, onFullscreen, onTabs,
}) => {
  const loading = !!tab?.isLoading;
  const tabsLabel = `${tabCount} ${tabCount === 1 ? 'tab' : 'tabs'}`;
  return (
    <div className="sb-toolbar" role="toolbar" aria-label="Browser">
      <button type="button" className="sb-tool" title="Back (Ctrl+[)" aria-label="Back" disabled={!tab?.canGoBack} onClick={onBack}>
        <ArrowLeft size={15} />
      </button>
      <button type="button" className="sb-tool" title="Forward (Ctrl+])" aria-label="Forward" disabled={!tab?.canGoForward} onClick={onForward}>
        <ArrowRight size={15} />
      </button>
      <form
        className={`sb-pill${loading ? ' is-loading' : ''}`}
        onSubmit={(e) => { e.preventDefault(); onGo(draft); }}
      >
        <span className="sb-pill-icon">{tab ? <Favicon tab={tab} /> : <Globe size={14} className="sb-favicon sb-favicon-globe" />}</span>
        <input
          ref={inputRef}
          className="sb-address"
          type="text"
          value={draft}
          spellCheck={false}
          autoComplete="off"
          aria-label="Address and search bar"
          placeholder={tab ? 'search or enter url' : 'enter a url to open a new tab'}
          onChange={(e) => onDraft(e.target.value)}
          onFocus={(e) => { onEditing(true); e.currentTarget.select(); }}
          onBlur={() => onEditing(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onEditing(false);
              e.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          className={`sb-pill-btn${loading ? ' is-loading' : ''}`}
          title={loading ? 'Reloading…' : 'Reload (Ctrl+R) — Shift+Click to recover blank panel'}
          aria-label={loading ? 'Stop loading' : 'Reload'}
          onClick={onReload}
        >
          {loading ? <Square size={11} /> : <RotateCw size={13} />}
        </button>
      </form>
      <button
        type="button"
        className="sb-tool"
        title="Screenshot page — saves to workspace, copies path (Ctrl+Shift+S)"
        aria-label="Screenshot page"
        disabled={!tab || capturing}
        onClick={onScreenshot}
      >
        <Camera size={15} />
      </button>
      <button
        type="button"
        className={`sb-tool${fullscreen ? ' is-active' : ''}`}
        title={fullscreen ? 'Exit full screen (Esc)' : 'Expand to full screen'}
        aria-label={fullscreen ? 'Exit full screen' : 'Expand to full screen'}
        onClick={onFullscreen}
      >
        {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>
      <button
        type="button"
        className={`sb-tabs-pill${popoverOpen ? ' is-open' : ''}`}
        title="Tabs"
        aria-haspopup="menu"
        aria-expanded={popoverOpen}
        onClick={onTabs}
      >
        <Layers size={13} />
        <span>{tabsLabel}</span>
      </button>
    </div>
  );
};

const TabsPopover: React.FC<{
  tabs: BrowserTab[];
  activeTabId: string | null;
  onPick: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
}> = ({ tabs, activeTabId, onPick, onClose, onNew }) => (
  <div className="sb-popover" role="menu" aria-label="Tabs">
    <div className="sb-popover-list">
      {tabs.length === 0 && <div className="sb-popover-empty">No tabs yet</div>}
      {tabs.map((t) => (
        <div
          key={t.id}
          role="menuitem"
          tabIndex={0}
          className={`sb-popover-item${t.id === activeTabId ? ' is-active' : ''}`}
          onClick={() => onPick(t.id)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(t.id); } }}
        >
          <Favicon tab={t} />
          <span className="sb-popover-title">{t.title || hostOf(t.url) || (t.url === 'about:blank' ? 'New tab' : t.url)}</span>
          <span className="sb-popover-url">{t.url === 'about:blank' ? '' : hostOf(t.url) ?? t.url}</span>
          <button
            type="button"
            className="sb-popover-close"
            aria-label={`Close ${t.title || t.url}`}
            title="Close tab"
            onClick={(e) => { e.stopPropagation(); onClose(t.id); }}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
    <button type="button" className="sb-popover-new" onClick={onNew}>
      <Plus size={13} /> New tab
    </button>
  </div>
);

const EmptyState: React.FC<{
  recents: Array<{ url: string; title?: string; favicon?: string; visitedAt: number }>;
  onNew: () => void;
  onOpen: (url: string) => void;
}> = ({ recents, onNew, onOpen }) => (
  <div className="sb-empty">
    <div className="sb-empty-card">
      <div className="sb-empty-mark" aria-hidden="true">
        <Globe size={26} />
      </div>
      <h2>Browser</h2>
      <p>Preview <code>localhost</code>, pin docs, or open any URL — all without leaving SpaleStudio.</p>
      <button type="button" className="btn btn-primary" onClick={onNew}>
        <Plus size={14} /> New tab
      </button>
      {recents.length > 0 && (
        <div className="sb-recent">
          <div className="sb-recent-head">Recently opened</div>
          <ul className="sb-recent-list">
            {recents.map((r) => (
              <li key={r.url}>
                <button type="button" className="sb-recent-item" onClick={() => onOpen(r.url)} title={r.url}>
                  <Favicon tab={r} />
                  <span className="sb-recent-title">{r.title || hostOf(r.url) || r.url}</span>
                  <span className="sb-recent-url">{hostOf(r.url) ?? r.url}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="sb-empty-hint">
        <kbd>Ctrl+L</kbd> focus url · <kbd>Ctrl+Shift+B</kbd> toggle
      </div>
    </div>
  </div>
);

export default BrowserPanel;
