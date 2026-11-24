import { invalidateRightPanelCloseApproval, registerRightPanelCloseGuard, registerRightPanelCleanup } from '../../lib/right-panel-owners';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pendingScrollback, terminalSerializeAddons, useTerminalStore } from '../../stores/terminal-store';
import { stripTerminalCodes } from '../../lib/swarm/activity-text';
import { onSessionData } from '../../lib/swarm/terminal-feed';
import { recentAgentTarget, recentTerminalLines, subscribeAgentLocations, resolveFocusAgent, recordFocusResolution, focusCoordinates, watchAgentLocation, type AgentFocusTarget, type FocusAgent } from '../../lib/swarm/agent-focus';
import { SWARM_DEBUG_BUILD } from '../../lib/swarm/debug-log';
import { useSwarmStore } from '../../stores/swarm-store';
import {
  ChevronRight, FolderOpen, Folder, PanelLeftClose, PanelLeftOpen, X, LoaderCircle,
  Crosshair, Pause, Play,
} from 'lucide-react';
import { FileViewer } from '../files/FileViewer';
import { FileExplorerPanel } from '../files/FileExplorerPanel';
import { EXPLORER_FOCUS_EVENT } from '../files/explorer-focus';
import { useFileExplorerStore, type OpenFile } from '../../stores/file-explorer-store';
import { FocusApprovals } from './FocusApprovals';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { createFocusScope, focusScopeSessions, focusSessionGeneration } from '../../lib/presence/focus-scope';
import { focusLocationMarkers } from '../../lib/presence/focus-markers';
import { ownsSwarmTerminal } from '../../lib/swarm/session-continuity';
import { dragHasPaths, readDroppedPaths } from '../../lib/dropped-paths';
import { useToastStore } from '../../stores/toast-store';
import type { FileEntry } from '../../../shared/types';
import { useRightPanelStore, useRightPanelWorkspaceState } from './right-panel-store';
import { useConfirm } from './ConfirmDialog';
import { basename, dirname, relativeTo } from './git-bridge';
import { pickFolder } from '../common/FolderPicker';
import { acquirePresence, allMarks, markTier, usePresenceStore, type PresenceMark, presenceLabel, presenceAccent } from '../../stores/presence-store';
import { editorMarkers, markerKey, type EditorMarker } from '../../lib/presence/editor';
import { minimalReplace } from '../../lib/presence/cursor';
import { editorOffset, firstSaveOffset, toolLocationOffset, targetOnFile, terminalOwnsFocus } from '../../lib/presence/follow-target';
import { tierAt } from '../../lib/presence/decay';
import { buildPresenceIndex } from '../../lib/presence/rows';
import { isInside, samePath } from '../../lib/presence/ingest';
import { usePresenceStyles } from '../../lib/presence/presence-styles';
import { ContextMenu } from '../common/ContextMenu';


const TREE_BREAKPOINT = 680;

const STRIP_CAP = 4;

type BufferStatus = 'loading' | 'ready' | 'binary' | 'too-large' | 'error';

interface Buffer {
  file?: OpenFile;
  content: string;
  original: string;
  loadedAt?: number;
  accessedAt?: number;
  status: BufferStatus;
  error?: string;
  editing: boolean;
  saving: boolean;
}

interface EditorTabProps {
  workspaceRootPath: string | null;
  workspaceKey: string;
  swarmWorkspaceId?: string | null;
  active: boolean;
}

export const EditorTab: React.FC<EditorTabProps> = ({ workspaceRootPath, workspaceKey, swarmWorkspaceId, active }) => {
  const state = useRightPanelWorkspaceState(workspaceKey);
  const store = useRightPanelStore;
  const addToast = useToastStore((s) => s.addToast);
  const [dialog, ask] = useConfirm();

  const rootPath = state.editorOpenRootPath ?? workspaceRootPath;
  const tabs = state.editorTabs;
  const openFile = state.editorOpenFile;

  const sharedFiles = useFileExplorerStore(s => s.openFiles);
  const loadStates = useRef(new Map<string, { status: BufferStatus; error?: string }>());
  const bufferViews = useRef(new WeakMap<OpenFile, Buffer>());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const fileMutationsRef = useRef(new Set<string>());
  const [bufferRevision, bump] = useState(0);
  const rerender = useCallback(() => bump(n => n + 1), []);
  const bufferKey = useCallback((path: string) => path.replace(/\\/g, '/').toLowerCase(), []);
  const getBuffer = useCallback((path: string): Buffer | undefined => {
    const file = useFileExplorerStore.getState().openFiles.find(file => samePath(file.path, path));
    if (!file) {
      const state = loadStates.current.get(bufferKey(path));
      return state ? { ...state, content: '', original: '', editing: false, saving: false } : undefined;
    }
    let view = bufferViews.current.get(file);
    if (!view) {
      view = { file, content: file.content, original: file.originalContent,
        loadedAt: file.loadedAt, status: file.isBinary ? 'binary' : 'ready',
        editing: file.isDirty, saving: !!file.isSaving };
      bufferViews.current.set(file, view);
    }
    return view;
  }, [bufferKey]);
  const setBuffer = useCallback((path: string, patch: Partial<Buffer>) => {
    if (!alive.current) return;
    invalidateRightPanelCloseApproval(workspaceKey);
    if (patch.status) loadStates.current.set(bufferKey(path), { status: patch.status, error: patch.error });
    const files = useFileExplorerStore.getState();
    const file = files.openFiles.find(file => samePath(file.path, path));
    if (file && (patch.content !== undefined || patch.original !== undefined || patch.loadedAt !== undefined)) {
      const content = patch.content ?? file.content, originalContent = patch.original ?? file.originalContent;
      files.updateFileMeta(file.path, { content, originalContent, isDirty: content !== originalContent,
        loadedAt: patch.loadedAt ?? file.loadedAt });
    }
    rerender();
  }, [bufferKey, rerender, workspaceKey]);
  const loadFile = useCallback(async (path: string) => {
    if (getBuffer(path)?.file) return;
    setBuffer(path, { status: 'loading' });
    await useFileExplorerStore.getState().openFile(path, { background: true });
    if (!alive.current) return;
    if (!getBuffer(path)?.file) setBuffer(path, { status: 'error', error: 'Could not read this file.' });
    else rerender();
  }, [getBuffer, setBuffer, rerender]);
  useEffect(() => {
    if (!active || !openFile) return;
    if (!getBuffer(openFile)) void loadFile(openFile);
    else {
      const file = getBuffer(openFile)?.file;
      if (file && useFileExplorerStore.getState().activeFilePath !== file.path) {
        useFileExplorerStore.setState({ activeFilePath: file.path });
      }
    }
  }, [active, openFile, getBuffer, loadFile, sharedFiles]);
  const releaseBuffer = useCallback((path: string) => {
    loadStates.current.delete(bufferKey(path));
    if (Object.values(store.getState().states).some(panel => panel.editorTabs.some(tab => samePath(tab, path)))) return;
    const file = getBuffer(path)?.file;
    useFileExplorerStore.getState().closeFile(file?.path ?? path, { silent: true });
  }, [bufferKey, getBuffer, store]);
  const isDirty = useCallback((path: string) => !!getBuffer(path)?.file?.isDirty, [getBuffer]);
  const saveFile = useCallback(async (path: string): Promise<boolean> => {
    if ([...fileMutationsRef.current].some(p => samePath(p, path) || isInside(p, path))) return false;
    const file = getBuffer(path)?.file;
    return file ? useFileExplorerStore.getState().saveFile(file.path) : false;
  }, [getBuffer]);
  const saveAll = useCallback(async () => {
    await Promise.all(tabs.filter(isDirty).map(saveFile));
  }, [tabs, isDirty, saveFile]);
  useEffect(() => registerRightPanelCloseGuard(workspaceKey, async () => {
    if (fileMutationsRef.current.size || tabs.some(path => getBuffer(path)?.saving)) return false;
    const dirty = tabs.filter(isDirty);
    if (!dirty.length) return true;
    const answer = await ask({ title: 'Save changes before closing workspace?', body: 'This workspace has unsaved files in its Editor.' });
    if (answer === 'cancel') return false;
    if (answer === 'discard') return true;
    return (await Promise.all(dirty.map(saveFile))).every(Boolean);
  }, () => tabs.some(isDirty) || fileMutationsRef.current.size > 0 || tabs.some(path => getBuffer(path)?.saving)),
  [workspaceKey, tabs, isDirty, ask, saveFile, getBuffer]);
  useEffect(() => registerRightPanelCleanup(workspaceKey, async () => {
    const closing = store.getState().states[workspaceKey]?.editorTabs ?? [];
    store.getState().closeAllEditorTabs(workspaceKey);
    closing.forEach(releaseBuffer);
    return true;
  }), [workspaceKey, releaseBuffer, store]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 's') return;
      if (!tabs.some(isDirty)) return;
      e.preventDefault();
      e.stopPropagation();
      void saveAll();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [active, tabs, isDirty, saveAll]);

  const closeTab = useCallback(async (path: string) => {
    if (isDirty(path)) {
      const a = await ask({ title: 'Save changes?', body: 'This file has unsaved changes.' });
      if (a === 'cancel') return;
      if (a === 'save' && !(await saveFile(path))) return;
    }
    store.getState().closeEditorTab(path, workspaceKey);
    releaseBuffer(path);
  }, [isDirty, ask, saveFile, releaseBuffer, store]);

  const openFolder = useCallback(async () => {
    const dir = await pickFolder({ title: 'Open a folder', confirmLabel: 'Open', key: 'openFolder' });
    if (!alive.current || !dir) return;
    if (tabs.length > 0) {
      if (tabs.some(isDirty)) {
        const a = await ask({ title: 'Save open files?', body: 'Opening a new folder will close the current editor tabs.' });
        if (a === 'cancel') return;
        if (a === 'save') {
          const ok = await Promise.all(tabs.filter(isDirty).map(saveFile));
          if (ok.some((x) => !x)) return;
        }
      }
      store.getState().closeAllEditorTabs(workspaceKey);
      tabs.forEach(releaseBuffer);
    }
    store.getState().setEditorRootPath(dir, workspaceKey);
  }, [tabs, isDirty, ask, saveFile, releaseBuffer, store]);

  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [treeOverride, setTreeOverride] = useState<boolean | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      if (w > 0) setNarrow(w < TREE_BREAKPOINT);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rootPath]);
  const treeVisible = treeOverride ?? (!narrow || !openFile);
  useEffect(() => {
    if (!active) return;
    const show = () => setTreeOverride(true);
    window.addEventListener(EXPLORER_FOCUS_EVENT, show);
    return () => window.removeEventListener(EXPLORER_FOCUS_EVENT, show);
  }, [active]);

  const [dropOver, setDropOver] = useState(false);
  const onDragOver = useCallback((e: React.DragEvent) => {
    if (!dragHasPaths(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropOver) setDropOver(true);
  }, [dropOver]);
  const onDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDropOver(false);
  }, []);
  const onDrop = useCallback(async (e: React.DragEvent) => {
    if (!dragHasPaths(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDropOver(false);
    const paths = readDroppedPaths(e.dataTransfer);
    let opened = 0;
    for (const p of paths) {
      try {
        const st = await window.spalestudio.fsStat(p);
        if (st?.isDirectory) continue;
      } catch { }
      if (!alive.current) return;
      store.getState().openEditorFile(p, rootPath ?? dirname(p), workspaceKey);
      opened += 1;
    }
    if (opened === 0 && paths.length > 0) addToast('info', 'Folders are not opened as files — drop a file instead.');
  }, [store, rootPath, addToast]);

  const buffer = useMemo(() => openFile ? getBuffer(openFile) : undefined, [openFile, getBuffer, sharedFiles, bufferRevision]);
  const viewerFiles = useMemo(() => sharedFiles.filter(file => tabs.some(path => samePath(path, file.path))), [sharedFiles, tabs]);

  usePresenceStyles();
  const swarms = useSwarmStore(s => s.swarms);
  const openedSwarmWorkspaceId = useSwarmStore(s => s.openedWorkspaceId);
  const sessions = useTerminalStore(s => s.sessions);
  const row = useOpenWorkspacesStore(s => s.entries.find(entry => `row:${entry.key}` === workspaceKey));
  const currentWorkspaceId = useEnhancedWorkspaceStore(s => s.currentWorkspaceId);
  const scopeCandidate = createFocusScope({ workspaceKey, rootPath, row, currentWorkspaceId, sessions, openedSwarmWorkspaceId });
  const scopeIdentity = JSON.stringify(scopeCandidate);
  const focusScope = useMemo(() => scopeCandidate, [scopeIdentity]);
  useEffect(() => active ? acquirePresence(rootPath, focusScope) : undefined, [rootPath, focusScope, active]);
  const presenceRev = usePresenceStore(s => s.rev);
  const selectedAgent = usePresenceStore(s => s.scopeKey === workspaceKey ? s.following : null);
  const followWas = usePresenceStore(s => s.scopeKey === workspaceKey ? s.followWas : null);
  const followMode = usePresenceStore(s => s.scopeKey === workspaceKey ? s.followMode : 'pinned');
  const followPaused = usePresenceStore(s => s.scopeKey === workspaceKey && s.followPaused);
  const lastSwitchAt = usePresenceStore(s => s.scopeKey === workspaceKey ? s.lastSwitchAt : 0);
  const presenceNow = useMemo(() => Date.now(), [presenceRev]);
  const ownedSessions = useMemo(() => focusScopeSessions(focusScope, sessions, swarms), [focusScope, sessions, swarms]);
  const rosterCache = useRef<FocusAgent[]>([]);
  const ownedFocusAgents = useMemo<FocusAgent[]>(() => {
    const ownSwarm = focusScope.swarmWorkspaceId ? swarms[focusScope.swarmWorkspaceId] : undefined;
    const agents = ownedSessions.map(session => {
      const agent = ownSwarm?.agents.find(candidate => ownsSwarmTerminal(ownSwarm.workspaceId, candidate, session));
      return { sessionId: session.id, root: agent ? ownSwarm!.rootPath : session.cwd,
        label: agent?.label || presenceLabel(session.id) || session.name,
        accent: presenceAccent(session.id), active: usePresenceStore.getState().isAgentActive(session.id)
          && (!agent || agent.status === 'running' || agent.status === 'spawning') };
    });
    const previous = rosterCache.current;
    if (previous.length === agents.length && agents.every((agent, i) => {
      const old = previous[i];
      return agent.sessionId === old.sessionId && agent.root === old.root && agent.label === old.label
        && agent.accent === old.accent && agent.active === old.active;
    })) return previous;
    rosterCache.current = agents;
    return agents;
  }, [ownedSessions, swarms, focusScope.swarmWorkspaceId, presenceRev]);
  const focusAgents = useMemo(() => !active || !rootPath ? [] : ownedFocusAgents.filter(agent =>
    samePath(rootPath, agent.root) || isInside(rootPath, agent.root) || isInside(agent.root, rootPath)), [active, rootPath, ownedFocusAgents]);
  const ownedIds = useMemo(() => new Set(focusAgents.map(agent => agent.sessionId)), [focusAgents]);
  const pinnedAgent = followMode === 'pinned' ? selectedAgent ?? followWas : null;
  const marks = useMemo(() => !active ? [] : allMarks(usePresenceStore.getState(), followMode === 'writer' ? selectedAgent : null).filter(mark =>
    mark.agentId ? ownedIds.has(mark.agentId) && (!pinnedAgent || mark.agentId === pinnedAgent)
      : !pinnedAgent && !!rootPath && (samePath(rootPath, mark.path) || isInside(rootPath, mark.path))),
  [presenceRev, active, ownedIds, pinnedAgent, rootPath, followMode, selectedAgent]);
  const writerMark = followMode === 'writer' && selectedAgent ? marks.find(mark => mark.agentId === selectedAgent && (mark.kind === 'edit' || mark.kind === 'write')) : undefined;
  const locationGeneration = ownedSessions.map(focusSessionGeneration).join('|');
  const focusAgentIndex = useMemo(() => new Map(focusAgents.map(agent => [agent.sessionId, agent])), [focusAgents, locationGeneration]);
  const [observed, setObserved] = useState<{ index: typeof focusAgentIndex; locations: Map<string, AgentFocusTarget> }>(() => ({ index: focusAgentIndex, locations: new Map() }));
  const locations = useMemo(() => observed.index === focusAgentIndex ? observed.locations : new Map<string, AgentFocusTarget>(), [observed, focusAgentIndex]);
  useEffect(() => {
    let stopped = false;
    const versions = new Map<string, number>();
    const validated = new Map<string, string>();
    const publish = (id: string, target: AgentFocusTarget | null) => {
      setObserved(previous => {
        const next = new Map(previous.index === focusAgentIndex ? previous.locations : []);
        if (target) next.set(id, target); else next.delete(id);
        return { index: focusAgentIndex, locations: next };
      });
    };
    const update = (id: string) => {
      const agent = focusAgentIndex.get(id);
      if (!agent || stopped) return;
      const target = recentAgentTarget(id, agent.root);
      const version = (versions.get(id) ?? 0) + 1;
      versions.set(id, version);
      if (!target) { validated.delete(id); publish(id, null); return; }
      if (validated.get(id) === target.path) { publish(id, target); return; }
      publish(id, null);
      void window.spalestudio.fsStat(target.path).catch(() => null).then(stat => {
        if (stopped || versions.get(id) !== version) return;
        if (stat?.exists && !stat.isDirectory) { validated.set(id, target.path); publish(id, target); }
      });
    };
    const unsubscribe = subscribeAgentLocations(update);
    for (const id of focusAgentIndex.keys()) update(id);
    return () => { stopped = true; unsubscribe(); };
  }, [focusAgentIndex, locationGeneration]);
  const following = useMemo(() => resolveFocusAgent(focusAgents, locations, selectedAgent, followMode, followPaused, lastSwitchAt),
    [focusAgents, locations, selectedAgent, followMode, followPaused, lastSwitchAt]);
  const followedRoot = (following ? focusAgentIndex.get(following)?.root : null) ?? rootPath;
  const followedMark = useMemo(
    () => (following ? marks.find((m) => m.agentId === following) : undefined),
    [marks, following],
  );
  const [locationResult, setLocationResult] = useState<{ agentId: string; root: string; target: AgentFocusTarget } | null>(null);
  const observedTarget = locationResult?.agentId === following && locationResult.root === followedRoot ? locationResult.target : null;
  const terminalTarget = writerMark && !observedTarget?.writing ? null : observedTarget;
  const useTerminalTarget = terminalOwnsFocus(followedMark, terminalTarget);
  const followedPath = useTerminalTarget ? terminalTarget?.path : followedMark?.path;

  useEffect(() => {
    setLocationResult(null);
    if (!active || !following || !followedRoot) return undefined;
    let stop = false;
    let version = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let seed: string[] = [];
    try {
      const text = terminalSerializeAddons.get(following)?.serialize() ?? pendingScrollback.get(following) ?? '';
      seed = stripTerminalCodes(text).split('\n').slice(-200);
    } catch { }
    const unwatch = watchAgentLocation(following, followedRoot, onSessionData, stripTerminalCodes, (target) => {
      const request = ++version;
      if (retry) clearTimeout(retry);
      setLocationResult(null);
      const validate = async (attempt: number) => {
        const st = await window.spalestudio.fsStat(target.path).catch(() => null);
        if (stop || request !== version) return;
        if (st?.exists && !st.isDirectory) {
          setLocationResult({ agentId: following, root: followedRoot, target });
        } else if (attempt < 10) {
          retry = setTimeout(() => { void validate(attempt + 1); }, 500);
        }
      };
      void validate(0);
    }, seed);
    return () => { stop = true; if (retry) clearTimeout(retry); unwatch(); };
  }, [active, following, followedRoot, workspaceKey]);
  const swarmLive = focusAgents.length > 0;
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!active || !following) return;
    const timer = setInterval(() => setFocusTick(n => n + 1), 3000);
    return () => clearInterval(timer);
  }, [following, active]);
  const guessMarks = useMemo<PresenceMark[]>(() => {
    const actual = usePresenceStore.getState().byAgent;
    return [...locations].flatMap(([agentId, target]) => {
      const agent = focusAgentIndex.get(agentId);
      if (!agent?.active || actual[agentId] || (pinnedAgent && agentId !== pinnedAgent)) return [];
      return [{ agentId, path: target.path, at: target.at, kind: target.writing ? 'edit' as const : 'read' as const,
        fidelity: 'save' as const, source: 'watch' as const, confidence: 'likely' as const,
        label: agent.label, accent: agent.accent }];
    });
  }, [locations, focusAgentIndex, presenceRev, pinnedAgent]);
  const followedLine = useMemo(() => {
    if (!following) return null;
    const lines = recentTerminalLines(following).filter((l) => l.length > 2 && !/^[\s│─╭╰╮╯⎿]*$/.test(l));
    const last = lines[lines.length - 1];
    return last ? (last.length > 140 ? `${last.slice(0, 140)}…` : last) : null;
  }, [following, focusTick]);
  const fileMarks = useMemo(
    () => (openFile ? [...marks, ...guessMarks].filter((m) => samePath(m.path, openFile)) : []),
    [marks, guessMarks, openFile],
  );
  const treePresence = useMemo(() => {
    const st = usePresenceStore.getState();
    const coarse = pinnedAgent || !active ? [] : Object.entries(st.coarse).filter(([dir]) => !!rootPath && (samePath(rootPath, dir) || isInside(rootPath, dir))).map(([dir, at]) => ({ dir, at }));
    return buildPresenceIndex([...marks, ...guessMarks], coarse, following);
  }, [presenceRev, marks, guessMarks, following, pinnedAgent, active, rootPath]);
  const roomAgents = focusAgents;

  const priorTextRef = useRef<{ path: string; text: string } | null>(null);
  const syncedRef = useRef<{ path: string; at: number } | null>(null);
  const diskChangeRef = useRef<{ path: string; pos: number } | null>(null);
  const rememberDiskChange = useCallback((path: string, before: string, after: string) => {
    const edit = minimalReplace(before, after);
    if (edit) diskChangeRef.current = { path, pos: editorOffset(after, edit.from + edit.insert.length) };
  }, []);
  const refreshVersionRef = useRef(0);
  useEffect(() => {
    if (!active || !openFile) return;
    const newest = fileMarks[0];
    if (!newest) return;
    const done = syncedRef.current;
    if (done && done.path === openFile && done.at === newest.at) return;
    const b = getBuffer(openFile);
    if (!b || b.status !== 'ready' || b.editing || b.content !== b.original) return;
    let stop = false;
    const version = ++refreshVersionRef.current;
    const path = openFile;
    const before = b.original;
    void (async () => {
      const res = await window.spalestudio.fsReadFile(path).catch(() => null);
      if (stop || version !== refreshVersionRef.current || !res || res.isBinary) return;
      const now = getBuffer(path);
      if (!now || now !== b || now.editing || now.content !== now.original) return;
      syncedRef.current = { path, at: newest.at };
      if (res.content === before) { setBuffer(path, { loadedAt: Date.now() }); return; }
      priorTextRef.current = { path, text: before };
      rememberDiskChange(path, before, res.content);
      setBuffer(path, { content: res.content, original: res.content, loadedAt: Date.now() });
    })();
    return () => { stop = true; };
  }, [active, fileMarks, openFile, getBuffer, setBuffer, bufferKey, rememberDiskChange]);

  const mtimeRef = useRef<{ path: string; at: number } | null>(null);
  useEffect(() => {
    if (!active || !openFile) return undefined;
    let stop = false;
    let polling = false;
    const tick = async () => {
      if (stop || polling) return;
      polling = true;
      try {
        const path = openFile;
        const st = await window.spalestudio.fsStat(path).catch(() => null);
        if (stop || !st || !st.exists) return;
        const seen = mtimeRef.current;
        if (!seen || seen.path !== path) { mtimeRef.current = { path, at: st.modifiedAt }; return; }
        if (st.modifiedAt === seen.at) return;
        const b = getBuffer(path);
        if (!b || b.status !== 'ready' || b.editing || b.content !== b.original) return;
        const version = ++refreshVersionRef.current;
        const res = await window.spalestudio.fsReadFile(path).catch(() => null);
        if (stop || version !== refreshVersionRef.current || !res || res.isBinary) return;
        const now = getBuffer(path);
        if (!now || now !== b || now.editing || now.content !== now.original) return;
        mtimeRef.current = { path, at: st.modifiedAt };
        if (res.content === b.original) return;
        priorTextRef.current = { path, text: b.original };
        rememberDiskChange(path, b.original, res.content);
        setBuffer(path, { content: res.content, original: res.content, loadedAt: Date.now() });
      } finally { polling = false; }
    };
    void tick();
    const t = setInterval(() => { void tick(); }, following || (followMode === 'writer' && !followPaused) ? 500 : 2_000);
    return () => { stop = true; clearInterval(t); };
  }, [active, openFile, getBuffer, setBuffer, following, followMode, followPaused, rememberDiskChange]);

  const placedPresenceRef = useRef<{ path: string; text: string; marks: EditorMarker[] } | null>(null);
  const savedPresenceMarkers = useMemo<EditorMarker[]>(() => {
    if (!openFile || !buffer || buffer.status !== 'ready') return [];
    const newest = fileMarks[0];
    const stale = !!newest && buffer.loadedAt !== undefined && buffer.loadedAt < newest.at;
    const prior = stale
      ? undefined
      : priorTextRef.current?.path === openFile
        ? priorTextRef.current.text
        : (newest && newest.source === 'watch' && newest.kind === 'write' ? '' : undefined);
    const previous = placedPresenceRef.current?.path === openFile ? placedPresenceRef.current : null;
    const change = previous ? minimalReplace(previous.text, buffer.content) : null;
    const mapPosition = (pos: number): number | null => {
      if (!change || pos <= change.from) return pos;
      if (pos < change.to) return null;
      return pos + change.insert.length - (change.to - change.from);
    };
    const placed = fileMarks.flatMap((mark) => {
      const isNewest = mark === newest;
      const [m] = editorMarkers([mark], buffer.content, isNewest ? prior : undefined, following, presenceNow);
      if (!m) return [];
      if (buffer.loadedAt !== undefined && m.at > buffer.loadedAt) return [{ ...m, pos: null, span: null }];
      const old = previous?.marks.find((p) => p.key === m.key && p.at === m.at);
      if (old && old.pos !== null) {
        const pos = mapPosition(old.pos);
        const from = old.span ? mapPosition(old.span.from) : null;
        const to = old.span ? mapPosition(old.span.to) : null;
        return [{ ...m, pos, span: from !== null && to !== null && to > from ? { from, to } : null }];
      }
      if (!isNewest && mark.edit?.tool === 'Write') return [{ ...m, pos: null, span: null }];
      return [m];
    }).sort((a, b) => a.key.localeCompare(b.key));
    placedPresenceRef.current = { path: openFile, text: buffer.content, marks: placed };
    if (!buffer.content.includes('\r')) return placed;
    return placed.map((m) => ({ ...m,
      pos: m.pos === null ? null : editorOffset(buffer.content, m.pos),
      span: m.span ? { from: editorOffset(buffer.content, m.span.from), to: editorOffset(buffer.content, m.span.to) } : null,
    }));
  }, [fileMarks, openFile, buffer, following, presenceNow]);

  const knownPresenceMarkers = useMemo<EditorMarker[]>(() => {
    const currentLocations = new Map(locations);
    if (following && writerMark && !terminalTarget) currentLocations.delete(following);
    if (following && terminalTarget) currentLocations.set(following, terminalTarget);
    return focusLocationMarkers({ saved: savedPresenceMarkers, marks, agents: focusAgents, locations: currentLocations,
      file: openFile, text: buffer?.status === 'ready' ? buffer.content : null,
      following: followPaused ? null : following, pinned: pinnedAgent, now: presenceNow });
  }, [savedPresenceMarkers, marks, focusAgents, locations, following, terminalTarget, openFile, buffer, followPaused, pinnedAgent, presenceNow, writerMark]);

  const firstSaveMark = followedMark?.source === 'watch' && followedMark.kind === 'edit'
    && followedMark === fileMarks[0] && openFile && samePath(followedMark.path, openFile)
    && buffer?.status === 'ready' && !buffer.editing && buffer.content === buffer.original
    && (buffer.loadedAt ?? 0) >= followedMark.at && priorTextRef.current?.path !== openFile
    && knownPresenceMarkers.find(m => m.key === following)?.pos === null ? followedMark : undefined;
  const firstSaveTarget = firstSaveMark && targetOnFile(terminalTarget, openFile)
    && terminalTarget!.at > 0 && firstSaveMark.at - terminalTarget!.at <= 2_000 ? terminalTarget : null;
  const firstSaveToolPos = firstSaveMark && buffer ? firstSaveOffset(buffer.content, firstSaveTarget) : null;
  const firstSavePos = firstSaveToolPos;
  const presenceMarkers = useMemo<EditorMarker[]>(() => firstSavePos === null ? knownPresenceMarkers
    : knownPresenceMarkers.map(mark => mark.key === following && mark.pos === null
      ? { ...mark, pos: firstSavePos, at: firstSaveMark!.at } : mark),
  [knownPresenceMarkers, following, firstSavePos, firstSaveMark?.at]);

  const followedOutside = !!followedPath && !!rootPath
    && !(isInside(rootPath, followedPath) || samePath(rootPath, followedPath));

  const followTabRef = useRef<string | null>(null);
  const openedFollowEventRef = useRef<string | null>(null);
  const focusIdentity = JSON.stringify([workspaceKey, following]);
  const [openedFocusIdentity, setOpenedFocusIdentity] = useState<string | null>(null);
  const waitingForFocus = !followPaused && (followMode === 'writer' ? !openFile
    : !!following && openedFocusIdentity !== focusIdentity);

  const releaseTab = useCallback((path: string) => {
    const b = getBuffer(path);
    if (b && (b.editing || (b.status === 'ready' && b.content !== b.original))) return;
    store.getState().closeEditorTab(path, workspaceKey);
    releaseBuffer(path);
  }, [getBuffer, releaseBuffer, store]);

  const openFollowed = useCallback((path: string) => {
    const panel = store.getState();
    const owned = followTabRef.current;
    const targetRoot = rootPath && (isInside(rootPath, path) || samePath(rootPath, path)) ? rootPath
      : followedRoot && isInside(followedRoot, path) ? followedRoot : dirname(path);
    if (owned && samePath(owned, path)) { panel.openEditorFile(path, targetRoot, workspaceKey); return; }
    const wasOpen = (panel.states[workspaceKey]?.editorTabs ?? []).some((p) => samePath(p, path));
    panel.openEditorFile(path, targetRoot, workspaceKey);
    followTabRef.current = wasOpen ? null : path;
    if (owned) releaseTab(owned);
  }, [store, rootPath, followedRoot, releaseTab]);

  const followEvent = JSON.stringify([workspaceKey, following, followMode, followedPath,
    useTerminalTarget ? terminalTarget?.at : followedMark?.at,
    useTerminalTarget ? [terminalTarget?.line, terminalTarget?.column, terminalTarget?.excerpt] : null]);
  useEffect(() => {
    if (!active || !following || followPaused) { openedFollowEventRef.current = null; return; }
    if (!followedPath || openedFollowEventRef.current === followEvent) return;
    if (!useTerminalTarget && (followedMark?.kind === 'folder' || followedMark?.kind === 'gone' || followedMark?.fidelity === 'folder')) return;
    openedFollowEventRef.current = followEvent;
    setOpenedFocusIdentity(focusIdentity);
    if (openFile && samePath(openFile, followedPath)) return;
    openFollowed(followedPath);
  }, [active, followEvent, following, followPaused, followedPath, useTerminalTarget, followedMark, openFile, openFollowed, focusIdentity]);

  const wasFollowingRef = useRef<string | null>(null);
  useEffect(() => {
    if (wasFollowingRef.current && !following) {
      followTabRef.current = null;
    }
    wasFollowingRef.current = following;
  }, [following]);

  const revealPos = useMemo(() => {
    if (followPaused) return null;
    if (following) {
      const m = presenceMarkers.find((x) => x.key === following);
      return m && m.pos !== null ? m.pos : null;
    }
    const change = diskChangeRef.current;
    return followMode === 'writer' && change && openFile && samePath(change.path, openFile)
      && buffer?.status === 'ready' && !buffer.editing ? change.pos : null;
  }, [presenceMarkers, following, followPaused, followMode, openFile, buffer]);

  const focusPaused = followPaused;
  const focusVisible = !!following || !!selectedAgent || !!followWas || followPaused || followMode === 'writer';
  const focusAgent = following ?? (followPaused || followMode === 'pinned' ? followWas ?? selectedAgent : null);
  const focusName = focusAgent ? focusAgentIndex.get(focusAgent)?.label || presenceLabel(focusAgent) || 'This agent'
    : focusPaused ? 'Auto-follow paused' : 'Waiting for an active agent';
  const focusCanResume = !following && (followPaused || (followMode === 'pinned' && !!followWas));
  const focusTone = focusAgent ? presenceAccent(focusAgent) : 'var(--accent)';
  const focusWriting = !!followedMark && !followedOutside
    && (followedMark.kind === 'write' || followedMark.kind === 'edit')
    && markTier(followedMark, presenceNow) === 'active';
  const focusPath = followedPath ?? (!following && followMode === 'writer' && revealPos !== null ? openFile : null);
  const measuredLocation = useMemo(() => focusPath && openFile && samePath(focusPath, openFile)
    && buffer?.status === 'ready' && !buffer.editing ? focusCoordinates(buffer.content.replace(/\r\n?/g, '\n'), revealPos) : null,
  [focusPath, openFile, buffer, revealPos]);
  const measuredKey = JSON.stringify([followEvent, focusPath]);
  const retainedLocation = useRef<{ key: string; coordinates: NonNullable<typeof measuredLocation> } | null>(null);
  useEffect(() => {
    if (measuredLocation) retainedLocation.current = { key: measuredKey, coordinates: measuredLocation };
    else if (retainedLocation.current?.key !== measuredKey) retainedLocation.current = null;
  }, [measuredKey, measuredLocation]);
  const otherFileLocation = following && focusPath && openFile && !samePath(focusPath, openFile)
    && retainedLocation.current?.key === measuredKey ? retainedLocation.current.coordinates : null;
  const focusPosition = measuredLocation ?? otherFileLocation ?? (useTerminalTarget && terminalTarget?.line ? terminalTarget : null);
  const focusDetail = focusPaused ? 'Paused · scroll and edit freely'
    : !following && focusAgent ? 'This agent is no longer connected'
      : followedOutside ? 'Working outside this folder'
      : focusPath && rootPath
        ? `${useTerminalTarget ? 'Following' : focusWriting ? 'Writing' : 'Following changes'} · ${relativeTo(focusPath, rootPath)}${focusPosition?.line ? `:${focusPosition.line}${focusPosition.column ? `:${focusPosition.column}` : ''}` : ''}`
        : 'The first file this agent reads or writes opens here';

  useEffect(() => {
    if (active && SWARM_DEBUG_BUILD) recordFocusResolution({ mode: followMode === 'writer' ? 'global' : 'pinned',
      outcome: focusPaused ? 'paused' : !following ? 'waiting' : followMode === 'pinned' ? 'pinned' : following === selectedAgent ? 'writer' : 'reader',
      location: !followedPath ? 'none' : useTerminalTarget ? 'tool' : 'save' });
  }, [active, followMode, focusPaused, following, selectedAgent, followedPath, useTerminalTarget]);

  const [focusMenu, setFocusMenu] = useState<{ x: number; y: number } | null>(null);
  const focusMenuButton = useRef<HTMLButtonElement>(null);
  const closeFocusMenu = useCallback(() => { setFocusMenu(null); focusMenuButton.current?.focus(); }, []);
  useEffect(() => { setFocusMenu(null); }, [active, workspaceKey]);
  useEffect(() => {
    if (!focusMenu) return;
    const frame = requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.zenith-ctx-menu:has([data-focus-agent]) button')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusMenu]);
  const followAgent = useCallback((agentId: string) => {
    if (!active || !ownedIds.has(agentId)) return;
    const presence = usePresenceStore.getState();
    if (presence.following === agentId && presence.followMode === 'pinned') { presence.breakFollow(); return; }
    presence.follow(agentId);
  }, [active, ownedIds]);

  const retainFollowTab = useCallback(() => { followTabRef.current = null; }, []);
  const pauseFollow = useCallback(() => {
    const presence = usePresenceStore.getState();
    if (!presence.following && presence.followMode !== 'writer') return;
    followTabRef.current = null;
    presence.breakFollow();
  }, []);

  const revealExplorer = useCallback(() => setTreeOverride(true), []);
  const openedFromExplorer = useCallback(() => {
    retainFollowTab();
    if (narrow) setTreeOverride(false);
  }, [retainFollowTab, narrow]);

  const affectedPaths = (entry: Pick<FileEntry, 'path' | 'isDirectory'>) => [...new Set([
    ...Object.values(store.getState().states).flatMap(panel => panel.editorTabs),
    ...useFileExplorerStore.getState().openFiles.map(file => file.path),
  ])].filter(path => samePath(entry.path, path) || (entry.isDirectory && isInside(entry.path, path)));
  const checkFileOperation = (entry: Pick<FileEntry, 'path' | 'isDirectory'>) => {
    if (affectedPaths(entry).some(path => {
      const buffer = getBuffer(path);
      return buffer?.saving || buffer?.status === 'loading';
    })) throw new Error('Wait for the open file to finish loading or saving, then try again.');
  };
  const relocateBuffers = (entry: Pick<FileEntry, 'path' | 'isDirectory'>, next: string) => {
    for (const path of affectedPaths(entry)) {
      const renamed = samePath(path, entry.path) ? next : `${next}${path.slice(entry.path.length)}`;
      const file = getBuffer(path)?.file;
      if (file) useFileExplorerStore.getState().updateFileMeta(file.path, {
        path: renamed, name: basename(renamed), extension: basename(renamed).split('.').pop() ?? '',
      });
      for (const owner of Object.keys(store.getState().states)) store.getState().replaceEditorTabPath(path, renamed, owner);
    }
    rerender();
  };
  const renameTreeEntry = async (entry: FileEntry, name: string) => {
    checkFileOperation(entry);
    const release = useFileExplorerStore.getState().beginFileMutation(entry.path);
    fileMutationsRef.current.add(entry.path);
    try {
      const result = await window.spalestudio.fsRename(entry.path, name);
      if (!result?.success) throw new Error(result?.error || 'Could not rename this item.');
      const next = result.newPath ?? (result as { path?: string }).path;
      if (!next) throw new Error('The file was renamed, but its new path was not returned. Refresh the folder.');
      relocateBuffers(entry, next);
      return next;
    } finally { release(); fileMutationsRef.current.delete(entry.path); }
  };
  const moveTreeEntry = async (path: string, targetDir: string) => {
    const entry = { path, isDirectory: true };
    checkFileOperation(entry);
    const release = useFileExplorerStore.getState().beginFileMutation(path);
    fileMutationsRef.current.add(path);
    try {
      const result = await window.spalestudio.fsMoveInto(path, targetDir);
      if (!result?.success || !result.path) throw new Error(result?.error || 'Could not move this item.');
      if (!result.unchanged) relocateBuffers(entry, result.path);
      return result;
    } finally { release(); fileMutationsRef.current.delete(path); }
  };
  const deleteTreeEntries = async (entries: FileEntry[]) => {
    const dirty = entries.some(entry => affectedPaths(entry).some(isDirty));
    const accepted = await window.spalestudio.showConfirmDialog(
      'Move to trash',
      `Move ${entries.length === 1 ? `"${entries[0].name}"` : `${entries.length} items`} to the system trash?${dirty ? ' Unsaved changes in their open editor tabs will be discarded.' : ''}`,
      'Delete',
    );
    if (!alive.current || !accepted) return false;
    entries.forEach(checkFileOperation);
    const releases: Array<() => void> = [];
    try {
      for (const entry of entries) {
        releases.push(useFileExplorerStore.getState().beginFileMutation(entry.path));
        fileMutationsRef.current.add(entry.path);
      }
      for (const entry of entries) {
        const result = await window.spalestudio.fsDelete(entry.path);
        if (!result?.success) throw new Error(result?.error || 'Could not move this item to trash.');
        for (const path of affectedPaths(entry)) {
          const file = getBuffer(path)?.file;
          if (file) useFileExplorerStore.getState().closeFile(file.path, { silent: true });
          for (const owner of Object.keys(store.getState().states)) store.getState().closeEditorTab(path, owner);
        }
      }
      rerender();
      return true;
    } finally { releases.forEach(release => release()); entries.forEach(entry => fileMutationsRef.current.delete(entry.path)); }
  };

  return (
    <div className="rpe-root" ref={rootRef} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} style={{ position: 'relative' }}>
      <div className="rpe-head">
        <button
          type="button"
          className="rp-icon-btn"
          onClick={() => setTreeOverride(treeVisible ? false : true)}
          title={treeVisible ? 'Hide file tree' : 'Show file tree'}
          aria-pressed={treeVisible}
        >
          {treeVisible ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
        </button>
        <div className="rpe-root-name" title={rootPath ?? undefined}>
          <Folder size={13} aria-hidden />
          <span>{rootPath ? basename(rootPath) : 'Open a folder'}</span>
        </div>
        {(roomAgents.length > 0 || swarmLive || focusVisible) && (
          <button
            type="button"
            className="rpe-focus-toggle"
            data-on={followMode === 'writer' && !followPaused}
            aria-pressed={followMode === 'writer' && !followPaused}
            onClick={() => {
              const presence = usePresenceStore.getState();
              if (followPaused && followMode === 'writer') presence.resumeFollow();
              else if (followMode === 'writer') presence.follow(null);
              else presence.setFollowMode('writer');
            }}
            title={followPaused ? 'Resume following workspace agent activity' : followMode === 'writer' ? 'Stop global focus' : 'Follow the latest workspace agent activity until Focus is turned off'}
          >
            <Crosshair size={12} aria-hidden /> Focus
          </button>
        )}
        {roomAgents.length > 0 && (
          <div className="rpe-strip">
            {roomAgents.slice(0, STRIP_CAP).map((m) => {
              const target = locations.get(m.sessionId);
              const tier = target ? tierAt(target.at, presenceNow) : 'gone';
              return (
                <button
                  type="button"
                  key={m.sessionId}
                  className="rpe-who"
                  data-following={following === m.sessionId ? 'true' : undefined}
                  data-tier={tier !== 'active' ? tier : undefined}
                  style={{ ['--spres-tone' as string]: m.accent }}
                  onClick={() => followAgent(m.sessionId)}
                  title={`${m.label} — ${target ? relativeTo(target.path, rootPath ?? '') : 'Waiting for a file location'}
${following === m.sessionId && followMode === 'pinned' ? 'Pinned. Click to pause.' : 'Click to pin this agent'}`}
                >
                  <span className="spres-dot" />
                  <span className="rpe-who-name">{m.label || 'An agent'}</span>
                </button>
              );
            })}
            {roomAgents.length > STRIP_CAP && (
              <>
                <button ref={focusMenuButton} type="button" className="rpe-more rpe-who"
                  aria-label="Focus agent" aria-haspopup="menu" aria-expanded={!!focusMenu}
                  onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setFocusMenu(current => current ? null : { x: rect.left, y: rect.bottom + 4 }); }}>
                  {`+${roomAgents.length - STRIP_CAP} agents`}
                </button>
                {focusMenu && <ContextMenu x={focusMenu.x} y={focusMenu.y} onClose={closeFocusMenu}
                  items={roomAgents.slice(STRIP_CAP).map(agent => {
                    const target = locations.get(agent.sessionId);
                    const tier = target ? tierAt(target.at, presenceNow) : 'gone';
                    return { label: agent.label, icon: <span data-focus-agent={agent.sessionId} data-tier={tier}
                      className="spres-dot" style={{ background: agent.accent, opacity: tier === 'gone' ? .3 : tier === 'fading' ? .45 : tier === 'recent' ? .7 : 1 }} />,
                      onClick: () => followAgent(agent.sessionId) };
                  })} />}
              </>
            )}
          </div>
        )}
        <button type="button" className="rp-icon-btn" onClick={openFolder} title="Open folder in right panel" aria-label="Open folder in right panel">
          <FolderOpen size={14} />
        </button>
      </div>
      {focusVisible && (
        <div
          className="rpe-focus-status"
          data-state={focusPaused ? 'paused' : focusWriting ? 'writing' : 'waiting'}
          style={{ ['--rpe-focus-tone' as string]: focusTone }}
        >
          <span className="rpe-focus-indicator" aria-hidden>
            {focusPaused ? <Pause size={13} /> : <Crosshair size={13} />}
          </span>
          <div className="rpe-focus-copy">
            <div className="rpe-focus-title">
              <span>{followMode === 'writer' ? 'Global focus' : 'Pinned focus'}</span>
              <strong title={focusName}>{focusName}</strong>
            </div>
            <div className="rpe-focus-detail" title={focusDetail}>{focusDetail}</div>
          </div>
          {(following || followWas || followPaused || followMode === 'writer') && (
            <button
              type="button"
              className="rpe-focus-action"
              onClick={focusCanResume ? () => usePresenceStore.getState().resumeFollow() : pauseFollow}
              title={focusCanResume ? 'Resume following file changes' : 'Pause following to browse and edit freely'}
            >
              {focusCanResume ? <Play size={11} aria-hidden /> : <Pause size={11} aria-hidden />}
              {focusCanResume ? 'Resume' : 'Pause'}
            </button>
          )}
        </div>
      )}
      <div className="rpe-body" data-narrow={narrow} data-browsing={treeVisible} data-empty={!openFile}>
        <div className="rpe-tree" data-collapsed={!treeVisible}>
          {active && <FileExplorerPanel
            key={`${workspaceKey}|${rootPath ?? ''}`}
            editor={{
              workspaceKey, rootPath, presence: treePresence, presenceNow, dimOthers: !!following,
              onOpenFolder: openFolder, openPaths: tabs, onClose: closeTab,
              onOpen: openedFromExplorer,
              onFocus: revealExplorer,
              onRename: renameTreeEntry,
              onDelete: deleteTreeEntries,
              onMove: moveTreeEntry,
            }}
          />}
          {narrow && openFile && treeVisible && <button type="button" className="rpe-back-to-file" onClick={() => setTreeOverride(false)}>
            <ChevronRight size={13} /> <span>Back to {basename(openFile)}</span>
          </button>}
        </div>
        <div className="rpe-main">
          {tabs.length > 0 && (
            <div className="rpe-tabs" role="tablist" aria-label="Open files">
              {tabs.map((p) => {
                const dirty = isDirty(p);
                return (
                  <button
                    type="button"
                    key={p}
                    role="tab"
                    className="rpe-tab"
                    data-active={p === openFile}
                    aria-selected={p === openFile}
                    onClick={() => { retainFollowTab(); store.getState().setActiveEditorTab(p, workspaceKey); }}
                    onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void closeTab(p); } }}
                    title={p}
                  >
                    {dirty && <span className="rpe-tab-dot" aria-label="Unsaved" />}
                    <span>{basename(p)}</span>
                    <span
                      className="rpe-tab-x"
                      role="button"
                      aria-label={`Close ${basename(p)}`}
                      onClick={(e) => { e.stopPropagation(); void closeTab(p); }}
                    >
                      <X size={11} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {openFile && buffer && !waitingForFocus ? (
            <div className="rpe-editor" onPointerDownCapture={retainFollowTab} onKeyDownCapture={retainFollowTab}>
              {buffer.status === 'loading' && <div className="rp-center"><LoaderCircle size={14} className="rp-spin" /> Loading file…</div>}
              {buffer.status === 'error' && <div className="rpe-note">{buffer.error}</div>}
              {buffer.file && <FileViewer filePath={buffer.file.path} sidebar={{
                files: viewerFiles, active, onClose: closeTab,
                onEdit: () => { retainFollowTab(); usePresenceStore.getState().breakFollow(); },
                presence: presenceMarkers, revealPos,
                wrap: !followPaused && (followMode === 'writer' || !!following),
              }} />}
            </div>
          ) : focusVisible ? (
            <div className="rp-center rpe-follow-empty">
              <span>{focusPaused ? 'Focus is paused. Resume to follow an agent.' : following ? `Following ${focusName} — the first file it reads or writes opens here.`
                : focusAgent ? 'This agent is no longer connected. Select another agent to follow.' : 'Global focus is waiting for an active agent. Its first file opens automatically.'}</span>
              {followedLine && <code>{followedLine}</code>}
            </div>
          ) : (
            <div className="rp-center">Open a file from the explorer to edit or run it here.</div>
          )}
        </div>
      </div>
      <FocusApprovals active={active} workspaceKey={workspaceKey} agents={ownedFocusAgents} following={following} />
      {dropOver && <div className="rpe-drop">Drop to open</div>}
      {dialog}
    </div>
  );
};
