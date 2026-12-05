import { tileFullscreen, useDockStore } from '../../stores/dock-store';
import { useChatStore } from '../../stores/chat-store';
import { useDestinationStore } from '../../stores/destination-store';
import { chatBrowserScope } from '../../lib/browser/chat-browser-scope';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useAndroidStore } from '../../stores/android-store';
import { registerRightPanelCleanup } from '../../lib/right-panel-owners';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { workspaceTerminals } from '../../stores/sidebar-rows';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { usePairStore } from '../../stores/pair-store';
import { useSettingsStore } from '../../stores/settings-store';
import { DEFAULT_SHORTCUTS } from '../../../shared/constants';
import { BrowserPanel } from '../browser/BrowserPanel';
import { useRightPanelStyles } from './right-panel-styles';
import { RightPanelTabs } from './RightPanelTabs';
const EditorTab = React.lazy(() => import('./EditorTab').then(m => ({ default: m.EditorTab })));
const GitTab = React.lazy(() => import('./GitTab').then(m => ({ default: m.GitTab })));
const SkillsTab = React.lazy(() => import('./SkillsTab').then(m => ({ default: m.SkillsTab })));
const TerminalTab = React.lazy(() => import('./TerminalTab').then(m => ({ default: m.TerminalTab })));
const ReviewPane = React.lazy(() => import('../review/ReviewPane').then(m => ({ default: m.ReviewPane })));
const ComputersView = React.lazy(() => import('../workspace/RemoteExplorer').then(m => ({ default: m.ComputersView })));
const AndroidPreviewPanel = React.lazy(() => import('../android/AndroidPreviewPanel').then(m => ({ default: m.AndroidPreviewPanel })));
import { dirname, gitTabFolder } from './git-bridge';
import {
  OPEN_FILE_IN_EDITOR_EVENT, OPEN_IN_BROWSER_EVENT, OPEN_REVIEW_EVENT, RIGHT_PANEL_COLLAPSE_AT, RIGHT_PANEL_MIN_WIDTH,
  responsiveRightPanelMax, rightPanelWorkspaceKey, useRightPanelStore, useRightPanelWorkspaceState,
  type RightPanelView,
} from './right-panel-store';


export function useRightPanelShortcutKeys(): string {
  return useSettingsStore((s) => s.settings.shortcuts.find((b) => b.id === 'toggleRightPanel')?.keys)
    ?? DEFAULT_SHORTCUTS.find((b) => b.id === 'toggleRightPanel')?.keys
    ?? 'Ctrl+Shift+B';
}

const TIP_MS = 2500;

const EmulatorOwnerPanel: React.FC<{ scope: string; root: string | null }> = ({ scope, root }) => {
  const activeOwner = useAndroidStore(s => s.activeOwnerScope);
  useLayoutEffect(() => {
    useAndroidStore.getState().setEmulatorOwner(scope);
    return () => { if (useAndroidStore.getState().activeOwnerScope === scope) useAndroidStore.getState().setEmulatorOwner(null); };
  }, [scope]);
  return activeOwner === scope ? <React.Suspense fallback={null}><AndroidPreviewPanel key={scope} workspaceKey={scope} workspaceRootPath={root} /></React.Suspense> : null;
};

export const RightPanel: React.FC = () => {
  useRightPanelStyles();
  useEffect(() => {
    useDockStore.getState().retireLegacyAndroidPreview();
    useOpenWorkspacesStore.getState().retireLegacyEmulatorRows();
  }, []);
  const collapsed = useRightPanelStore((s) => s.collapsed);
  const width = useRightPanelStore((s) => s.width);
  const keys = useRightPanelShortcutKeys();

  const fullscreenTile = useDockStore((s) => tileFullscreen(s.model));
  const closedForFullscreen = useRef(false);
  useEffect(() => {
    const panel = useRightPanelStore.getState();
    if (fullscreenTile) {
      if (!panel.collapsed) { closedForFullscreen.current = true; panel.setCollapsed(true); }
    } else if (closedForFullscreen.current) {
      closedForFullscreen.current = false;
      if (panel.collapsed) panel.setCollapsed(false);
    }
  }, [fullscreenTile]);
  useEffect(() => { if (!collapsed) closedForFullscreen.current = false; }, [collapsed]);

  const inChat = useDestinationStore(s => s.open === 'chat');
  const chatId = useChatStore(s => s.selectedId);
  const chatRoot = useChatStore(s => s.selectedId ? s.threads[s.selectedId]?.cwd : null);
  const rowKey = useOpenWorkspacesStore(s => s.activeKey);
  const rows = useOpenWorkspacesStore(s => s.entries);
  const row = inChat ? undefined : rows.find(entry => entry.key === rowKey);
  const swarmWorkspaceId = row?.swarmWorkspaceId ?? null;
  const wsId = useEnhancedWorkspaceStore((s) => s.currentWorkspaceId);
  const explorerRoot = useFileExplorerStore((s) => s.rootPath);
  const terminalRoot = useTerminalStore((s) => {
    if (row && !row.contents.includes('terminals')) return null;
    const owned = workspaceTerminals(s.sessions, row?.workspaceId, wsId);
    const active = owned.find(t => t.id === s.activeId) ?? owned[0];
    return active?.cwd ?? null;
  });
  const swarmRoot = useSwarmStore((s) => {
    const opened = swarmWorkspaceId ?? (row?.contents.includes('swarm') ? s.openedWorkspaceId : null);
    if (!opened) return null;
    return s.swarms[opened]?.rootPath || null;
  });
  const rootPath = inChat ? chatRoot || null : row?.contents.includes('swarm') ? swarmRoot : row?.contents.includes('terminals') ? terminalRoot || explorerRoot : explorerRoot || null;
  const workspaceKey = useMemo(() => inChat ? chatBrowserScope(chatId) : rightPanelWorkspaceKey(wsId, explorerRoot, rowKey), [inChat, chatId, wsId, explorerRoot, rowKey]);
  const state = useRightPanelWorkspaceState(workspaceKey);
  const allPanelStates = useRightPanelStore(s => s.states);
  const emulatorOwnersKey = rows.map(entry => `row:${entry.key}`).filter(scope => allPanelStates[scope]?.openViews?.includes('emulator')).sort().join('\n');
  useEffect(() => {
    const releases = emulatorOwnersKey ? emulatorOwnersKey.split('\n').map(scope => registerRightPanelCleanup(scope, () => useAndroidStore.getState().closeEmulatorOwner(scope))) : [];
    return () => releases.forEach(release => release());
  }, [emulatorOwnersKey]);
  useEffect(() => { useRightPanelStore.getState().setWorkspace(workspaceKey); }, [workspaceKey]);

  const hasWorkspace = !!rootPath;
  const gitRoot = gitTabFolder(state.editorOpenRootPath, rootPath);
  const pairKey = inChat ? workspaceKey : wsId ?? 'default';
  useEffect(() => { usePairStore.getState().loadWorkspace(pairKey); }, [pairKey]);
  const hasPair = usePairStore((s) => !!s.pairs[pairKey]);
  const hasComputers = useSettingsStore((s) => (s.settings.sshComputers?.length ?? 0) > 0);
  const available = useMemo<Record<RightPanelView, boolean>>(() => ({
    browser: true,
    editor: true,
    git: !!gitRoot,
    terminal: true,
    skills: true,
    review: hasPair,
    emulator: true,
    computers: hasComputers,
  }), [hasWorkspace, gitRoot, state.editorOpenRootPath, hasPair, hasComputers]);

  const view: RightPanelView = available[state.view] ? state.view : 'browser';
  useLayoutEffect(() => {
    if (collapsed) return;
    return useRightPanelStore.getState().publishDisplayedView(workspaceKey, view);
  }, [workspaceKey, view, collapsed]);

  const [innerWidth, setInnerWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setInnerWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const maxWidth = responsiveRightPanelMax(innerWidth);
  const appliedWidth = collapsed ? 0 : Math.min(width, maxWidth);
  useEffect(() => {
    document.body.style.setProperty('--right-panel-w', `${appliedWidth}px`);
    return () => { document.body.style.removeProperty('--right-panel-w'); };
  }, [appliedWidth]);

  const [tip, setTip] = useState<'editor' | 'git' | null>(null);
  useEffect(() => {
    if (!tip) return;
    const t = window.setTimeout(() => setTip(null), TIP_MS);
    return () => window.clearTimeout(t);
  }, [tip]);

  const select = useCallback((v: RightPanelView) => {
    if (!available[v]) { if (v === 'editor' || v === 'git') setTip(v); return; }
    useRightPanelStore.getState().setView(v);
  }, [available]);

  const [mounted, setMounted] = useState<Set<RightPanelView>>(() => new Set(['browser']));
  useEffect(() => {
    if (collapsed || mounted.has(view)) return;
    setMounted((m) => new Set(m).add(view));
  }, [view, collapsed, mounted]);

  const [owners, setOwners] = useState<Record<string, { root: string | null; swarmId: string | null; views: Set<RightPanelView> }>>({});
  useEffect(() => {
    setOwners(previous => {
      const alive = new Set(rows.map(entry => `row:${entry.key}`));
      const next = Object.fromEntries(Object.entries(previous).filter(([key]) => key === workspaceKey || alive.has(key)));
      const own = next[workspaceKey];
      const tool = view === 'editor' || view === 'git' || view === 'skills';
      if (own || (!collapsed && tool)) {
        const views = new Set(own?.views);
        if (!collapsed && tool) views.add(view);
        next[workspaceKey] = { root: rootPath, swarmId: swarmWorkspaceId, views };
      }
      const same = Object.keys(previous).length === Object.keys(next).length && Object.entries(next).every(([key, value]) => {
        const old = previous[key];
        return old && old.root === value.root && old.swarmId === value.swarmId && old.views.size === value.views.size && [...old.views].every(v => value.views.has(v));
      });
      return same ? previous : next;
    });
  }, [rows, workspaceKey, rootPath, swarmWorkspaceId, view, collapsed]);

  useEffect(() => {
    const onBrowser = () => {
      const s = useRightPanelStore.getState();
      s.setCollapsed(false);
      s.setView('browser');
    };
    const onFile = (e: Event) => {
      const d = (e as CustomEvent<{ path?: string; rootPath?: string | null }>).detail ?? {};
      if (!d.path) return;
      const s = useRightPanelStore.getState();
      const root = useFileExplorerStore.getState().rootPath;
      const cur = s.current().editorOpenRootPath;
      const nextRoot = d.rootPath ?? (cur ?? root ? undefined : dirname(d.path));
      s.openEditorFile(d.path, nextRoot ?? undefined);
      s.setCollapsed(false);
      s.setView('editor');
    };
    const onReview = () => {
      const s = useRightPanelStore.getState();
      s.setCollapsed(false);
      s.setView('review');
    };
    window.addEventListener(OPEN_IN_BROWSER_EVENT, onBrowser);
    window.addEventListener(OPEN_FILE_IN_EDITOR_EVENT, onFile);
    window.addEventListener(OPEN_REVIEW_EVENT, onReview);
    return () => {
      window.removeEventListener(OPEN_IN_BROWSER_EVENT, onBrowser);
      window.removeEventListener(OPEN_FILE_IN_EDITOR_EVENT, onFile);
      window.removeEventListener(OPEN_REVIEW_EVENT, onReview);
    };
  }, []);

  const asideRef = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  const onHandleDown = useCallback((e: React.MouseEvent) => {
    if (collapsed || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = appliedWidth;
    const max = responsiveRightPanelMax(window.innerWidth);
    let current = startWidth;
    let raf: number | null = null;
    let finished = false;
    setDragging(true);
    document.body.dataset.rightPanelDragging = 'true';

    const paint = () => {
      raf = null;
      if (asideRef.current) asideRef.current.style.width = `${current}px`;
    };
    const finish = (collapse: boolean) => {
      if (finished) return;
      finished = true;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (raf !== null) cancelAnimationFrame(raf);
      delete document.body.dataset.rightPanelDragging;
      if (asideRef.current) asideRef.current.style.width = '';
      setDragging(false);
      const store = useRightPanelStore.getState();
      if (collapse) store.setCollapsed(true);
      else if (current !== startWidth) store.setWidth(current);
      window.dispatchEvent(new Event('resize'));
    };
    const onMove = (ev: MouseEvent) => {
      const next = startWidth - (ev.clientX - startX);
      if (next < RIGHT_PANEL_COLLAPSE_AT) { finish(true); return; }
      current = Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(max, next));
      if (raf === null) raf = requestAnimationFrame(paint);
    };
    const onUp = () => finish(false);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [collapsed, appliedWidth]);

  const onHandleKey = useCallback((e: React.KeyboardEvent) => {
    const store = useRightPanelStore.getState();
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') { e.preventDefault(); store.setWidth(Math.min(maxWidth, appliedWidth + step)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); store.setWidth(Math.max(RIGHT_PANEL_MIN_WIDTH, appliedWidth - step)); }
    else if (e.key === 'Home') { e.preventDefault(); store.setWidth(maxWidth); }
    else if (e.key === 'End') { e.preventDefault(); store.setWidth(RIGHT_PANEL_MIN_WIDTH); }
  }, [appliedWidth, maxWidth]);

  const onTransitionEnd = useCallback((e: React.TransitionEvent) => {
    if (e.propertyName === 'width') window.dispatchEvent(new Event('resize'));
  }, []);

  const hideTitle = `Hide right panel (${keys})`;
  const inert = collapsed ? { inert: '' } : {};

  return (
    <aside
      ref={asideRef}
      className="right-panel"
      data-collapsed={collapsed}
      data-view={view}
      data-dragging={dragging || undefined}
      style={{ width: appliedWidth }}
      aria-label="Right panel"
      aria-hidden={collapsed}
      onTransitionEnd={onTransitionEnd}
      {...(inert as object)}
    >
      <div
        className="rp-resize-handle"
        data-dragging={dragging}
        onMouseDown={onHandleDown}
        onKeyDown={onHandleKey}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize right panel"
        aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={appliedWidth}
        tabIndex={collapsed ? -1 : 0}
        title="Drag to resize"
      />
      <RightPanelTabs
        view={view}
        available={available}
        onSelect={select}
        onHide={() => useRightPanelStore.getState().setCollapsed(true)}
        hideTitle={hideTitle}
      />
      {tip && (
        <div className="rp-tip" role="status" aria-live="polite">
          <FolderOpen size={12} strokeWidth={1.75} aria-hidden />
          <span>Open a workspace to use {tip === 'editor' ? 'Editor' : 'Git'}</span>
        </div>
      )}
      <div className="rp-body">
        <div className="rp-view" hidden={view !== 'browser'} data-view="browser">
          <BrowserPanel workspaceKey={workspaceKey} active={!collapsed && view === 'browser'} />
        </div>
        {Object.entries(owners).map(([ownerKey, owner]) => (
          <React.Fragment key={ownerKey}>
            {owner.views.has('editor') && (
              <div className="rp-view" hidden={ownerKey !== workspaceKey || view !== 'editor'} data-view="editor" data-owner={ownerKey}>
                <React.Suspense fallback={null}><EditorTab workspaceRootPath={owner.root} workspaceKey={ownerKey} swarmWorkspaceId={owner.swarmId} active={!collapsed && ownerKey === workspaceKey && view === 'editor'} /></React.Suspense>
              </div>
            )}
            {owner.views.has('git') && (
              <div className="rp-view" hidden={ownerKey !== workspaceKey || view !== 'git'} data-view="git" data-owner={ownerKey}>
                <React.Suspense fallback={null}><GitTab workspaceRootPath={gitTabFolder(useRightPanelStore.getState().states[ownerKey]?.editorOpenRootPath ?? null, owner.root)} workspaceKey={ownerKey} active={!collapsed && ownerKey === workspaceKey && view === 'git'} /></React.Suspense>
              </div>
            )}
            {owner.views.has('skills') && (
              <div className="rp-view" hidden={ownerKey !== workspaceKey || view !== 'skills'} data-view="skills" data-owner={ownerKey}>
                <React.Suspense fallback={null}><SkillsTab workspaceKey={ownerKey} /></React.Suspense>
              </div>
            )}
          </React.Fragment>
        ))}
        {state.openViews?.includes('terminal') && (
          <div className="rp-view" hidden={view !== 'terminal'} data-view="terminal">
            <React.Suspense fallback={null}><TerminalTab key={workspaceKey} scope={workspaceKey} root={rootPath} active={!collapsed && view === 'terminal'} /></React.Suspense>
          </div>
        )}
        {state.openViews?.includes('emulator') && (
          <div className="rp-view" hidden={view !== 'emulator'} data-view="emulator">
            <EmulatorOwnerPanel scope={workspaceKey} root={rootPath} />
          </div>
        )}
        {mounted.has('review') && (
          <div className="rp-view" hidden={view !== 'review'} data-view="review">
            <React.Suspense fallback={null}><ReviewPane workspaceId={wsId ?? null} /></React.Suspense>
          </div>
        )}
        {mounted.has('computers') && (
          <div className="rp-view" hidden={view !== 'computers'} data-view="computers">
            <React.Suspense fallback={null}><ComputersView /></React.Suspense>
          </div>
        )}
      </div>
    </aside>
  );
};
