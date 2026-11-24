import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  FolderOpen, FolderClosed, File, FileCode2, FileJson, FileText, FileImage,
  FileArchive, FileTerminal, FileCog, ChevronRight, ChevronLeft,
  Search, RefreshCw, Star, StarOff, FolderPlus, FilePlus, Trash2, Copy, Pencil,
  ExternalLink, FolderSearch, X, Clock, Heart, ChevronsDownUp, ShieldCheck,
  Eye, GitBranch, Terminal, Clipboard, Link2, MoreHorizontal,
  Check, ListFilter, FolderTree,
} from 'lucide-react';
import { useFileExplorerStore, type FileTreeNode } from '../../stores/file-explorer-store';
import { useDockStore } from '../../stores/dock-store';
import { useGitStore } from '../../stores/git-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useTrustStore } from '../../stores/trust-store';
import { useToastStore } from '../../stores/toast-store';
import { createTerminalSession } from '../../lib/create-terminal-session';
import { SPALE_PATHS_MIME, readDroppedPaths, dragHasPaths } from '../../lib/dropped-paths';
import { formatFileSize } from './ViewerRegistry';
import {
  flattenTree, filterTree, windowRows, rowOffset, moreRowLabel,
  SORT_LABELS, DIR_CAP, WINDOW_THRESHOLD,
  type SortMode, type FlatRow, type CreateTarget,
} from './tree-rows';
import { EXPLORER_FOCUS_EVENT, consumeExplorerFocusRequest } from './explorer-focus';
import type { FileEntry, GitChangedFile } from '../../../shared/types';
import { pickFolder } from '../common/FolderPicker';
import { acquirePresence, allMarks, presenceIndex, usePresenceStore } from '../../stores/presence-store';
import type { PresenceTier } from '../../lib/presence/decay';
import { rowPresence, rowTier, type PresenceIndex } from '../../lib/presence/rows';
import { usePresenceStyles } from '../../lib/presence/presence-styles';
import { PresenceCell } from '../../lib/presence/PresenceCell';

const REVEAL_LABEL = /Windows/i.test(navigator.userAgent)
  ? 'Show in Explorer'
  : /Mac/i.test(navigator.userAgent) ? 'Reveal in Finder' : 'Show in file manager';

const ROW_H = 24;


type FolderGitStatus = 'modified' | 'conflicted';

interface GitIndex {
  files: Map<string, GitChangedFile>;
  dirs: Map<string, FolderGitStatus>;
  root: string | null;
}

const EMPTY_GIT_INDEX: GitIndex = { files: new Map(), dirs: new Map(), root: null };

function buildGitIndex(changedFiles: GitChangedFile[], repoRoot: string | null): GitIndex {
  if (!repoRoot || !changedFiles.length) return EMPTY_GIT_INDEX;

  const files = new Map<string, GitChangedFile>();
  const dirs = new Map<string, FolderGitStatus>();

  for (const f of changedFiles) {
    files.set(f.path, f);
    const status: FolderGitStatus = f.area === 'conflicted' ? 'conflicted' : 'modified';
    let slash = f.path.indexOf('/');
    while (slash !== -1) {
      const dir = f.path.slice(0, slash);
      if (status === 'conflicted' || !dirs.has(dir)) dirs.set(dir, status);
      slash = f.path.indexOf('/', slash + 1);
    }
  }

  return { files, dirs, root: repoRoot.replace(/\\/g, '/') };
}

function toRepoRelative(index: GitIndex, absPath: string): string | null {
  if (!index.root) return null;
  const normalized = absPath.replace(/\\/g, '/');
  return normalized.startsWith(index.root)
    ? normalized.slice(index.root.length + 1)
    : normalized;
}

type GitTone = 'ok' | 'warn' | 'bad';

const GIT_TONE: Record<string, GitTone> = {
  added: 'ok', untracked: 'ok', copied: 'ok',
  modified: 'warn', renamed: 'warn',
  deleted: 'bad', conflicted: 'bad',
};

const GIT_MARK: Record<string, string> = {
  modified: 'M', added: 'A', deleted: 'D', renamed: 'R',
  untracked: 'U', conflicted: '!', copied: 'C',
};



const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;
const parentDir = (p: string) => p.replace(/[/\\][^/\\]*$/, '');
const extOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};

function toProjectRelative(abs: string, root: string | null): string {
  if (!root) return abs.replace(/\\/g, '/');
  const a = abs.replace(/\\/g, '/');
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  return a.startsWith(r + '/') ? a.slice(r.length + 1) : a;
}

function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && name.length - dot <= 12) return [name.slice(0, dot), name.slice(dot)];
  return [name, ''];
}


function isWithin(outer: string, inner: string): boolean {
  const o = outer.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const i = inner.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return i === o || i.startsWith(o + '/');
}


interface EmbeddedEditor {
  workspaceKey: string;
  rootPath: string | null;
  presence: PresenceIndex;
  presenceNow: number;
  dimOthers: boolean;
  onOpenFolder: () => Promise<void>;
  onOpen: () => void;
  openPaths: string[];
  onClose: (path: string) => Promise<void>;
  onFocus: () => void;
  onRename: (entry: FileEntry, name: string) => Promise<string>;
  onDelete: (entries: FileEntry[]) => Promise<boolean>;
  onMove: (path: string, targetDir: string) => Promise<{ success: boolean; path?: string; unchanged?: boolean; error?: string }>;
}

export const FileExplorerPanel: React.FC<{ editor?: EmbeddedEditor }> = ({ editor }) => {
  const storedRoot = useFileExplorerStore(s => s.rootPath);
  const rootPath = editor ? editor.rootPath : storedRoot;
  const tree = useFileExplorerStore(s => s.tree);
  const selectedPath = useFileExplorerStore(s => s.selectedPath);
  const searchQuery = useFileExplorerStore(s => s.searchQuery);
  const searchResults = useFileExplorerStore(s => s.searchResults);
  const isSearching = useFileExplorerStore(s => s.isSearching);
  const showHidden = useFileExplorerStore(s => s.showHidden);
  const showIgnored = useFileExplorerStore(s => s.showIgnored);
  const favorites = useFileExplorerStore(s => s.favorites);
  const recentFiles = useFileExplorerStore(s => s.recentFiles);
  const activeFilePath = useFileExplorerStore(s => s.activeFilePath);

  const setRootPath = useFileExplorerStore(s => s.setRootPath);
  const toggleExpand = useFileExplorerStore(s => s.toggleExpand);
  const collapseAll = useFileExplorerStore(s => s.collapseAll);
  const selectFile = useFileExplorerStore(s => s.selectFile);
  const openStoredFile = useFileExplorerStore(s => s.openFile);
  const ownerKey = editor?.workspaceKey;
  const onOpen = editor?.onOpen;
  const openFile = useCallback((path: string, opts?: { preview?: boolean }) => {
    onOpen?.();
    return openStoredFile(path, { ...opts, workspaceKey: ownerKey, rootPath });
  }, [openStoredFile, ownerKey, rootPath, onOpen]);
  const searchFiles = useFileExplorerStore(s => s.searchFiles);
  const clearSearch = useFileExplorerStore(s => s.clearSearch);
  const toggleHidden = useFileExplorerStore(s => s.toggleHidden);
  const toggleShowIgnored = useFileExplorerStore(s => s.toggleShowIgnored);
  const addFavorite = useFileExplorerStore(s => s.addFavorite);
  const removeFavorite = useFileExplorerStore(s => s.removeFavorite);
  const refreshDirectory = useFileExplorerStore(s => s.refreshDirectory);
  const reloadDirectory = useFileExplorerStore(s => s.reloadDirectory);
  const restoreSession = useFileExplorerStore(s => s.restoreSession);
  const setTreeWatchWanted = useFileExplorerStore(s => s.setTreeWatchWanted);

  const repoStatus = useGitStore(s => s.repoStatus);
  const repoPath = useGitStore(s => s.repoPath);
  const getTrustLevel = useTrustStore(s => s.getTrustLevel);

  const [activeTab, setActiveTab] = useState<'files' | 'search' | 'recent' | 'favorites'>('files');
  const [searchInput, setSearchInput] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [creating, setCreating] = useState<CreateTarget | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [showAllDirs, setShowAllDirs] = useState<ReadonlySet<string>>(() => new Set());
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const newItemRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<string | null>(null);
  const dragDepthRef = useRef(new Map<string, number>());

  const changedFiles = repoStatus?.files;
  const gitSignature = changedFiles
    ? changedFiles.map(f => `${f.path}|${f.status}|${f.area}`).join('\n')
    : '';
  const gitIndex = useMemo(
    () => buildGitIndex(changedFiles ?? [], repoPath),
    [gitSignature, repoPath],
  );

  const trustLevel = rootPath ? getTrustLevel(rootPath) : 'unknown';
  const toast = useToastStore.getState().addToast;

  usePresenceStyles();
  const embedded = !!editor;
  useEffect(() => embedded ? undefined : acquirePresence(), [embedded]);
  const presenceRev = usePresenceStore((s) => s.rev);
  const presenceFollowing = usePresenceStore((s) => s.following);
  const globalPresence = useMemo(() => presenceIndex(usePresenceStore.getState()), [presenceRev]);
  const presence = editor?.presence ?? globalPresence;
  const presenceDim = editor?.dimOthers ?? !!presenceFollowing;
  const globalPresenceNow = useMemo(() => Date.now(), [presenceRev]);
  const presenceNow = editor?.presenceNow ?? globalPresenceNow;
  const handleCloseFile = useCallback((p: string) => {
    if (editor) void editor.onClose(p);
    else void useFileExplorerStore.getState().requestCloseFile(p);
  }, [editor?.onClose]);


  const filterKey = filterQuery.trim().toLowerCase();
  const visibleTree = useMemo(
    () => (filterKey ? filterTree(tree, filterKey) : tree),
    [tree, filterKey],
  );
  const rows = useMemo(() => {
    const out: FlatRow[] = [];
    if (creating && rootPath && creating.dir === rootPath) {
      out.push({ kind: 'create', key: '__create__', depth: 0 });
    }
    flattenTree(visibleTree, rootPath ?? '', 0, {
      sortMode,
      creating,
      showAll: showAllDirs,
      cap: filterKey ? null : DIR_CAP,
    }, out);
    return out;
  }, [visibleTree, sortMode, creating, rootPath, showAllDirs, filterKey]);

  const windowed = rows.length > WINDOW_THRESHOLD;
  const win = useMemo(
    () => (windowed ? windowRows(rows, viewport.top, viewport.height || 600, ROW_H) : null),
    [windowed, rows, viewport.top, viewport.height],
  );
  const drawnRows = win ? rows.slice(win.start, win.end) : rows;

  const navRows = useMemo(
    () => rows.filter((r): r is Extract<FlatRow, { kind: 'node' }> => r.kind === 'node'),
    [rows],
  );
  const navRowsRef = useRef(navRows);
  navRowsRef.current = navRows;


  const hasRestored = useRef(false);
  const alive = useRef(true);
  const [rootError, setRootError] = useState(false);
  const editorRoot = editor?.rootPath;
  useEffect(() => {
    let current = true;
    alive.current = true;
    if (editorRoot && useFileExplorerStore.getState().rootPath !== editorRoot) {
      setRootError(false);
      void setRootPath(editorRoot, { isCurrent: () => current, syncEditor: false }).then(() => {
        if (current && useFileExplorerStore.getState().rootPath !== editorRoot) setRootError(true);
      });
    } else if (!rootPath && !storedRoot && !hasRestored.current) {
      hasRestored.current = true;
      void restoreSession(() => current);
    }
    return () => { current = false; alive.current = false; };
  }, [editorRoot, ownerKey, setRootPath, restoreSession]);

  useEffect(() => {
    setTreeWatchWanted(true);
    return () => setTreeWatchWanted(false);
  }, [setTreeWatchWanted]);

  const focusPending = useRef(false);
  useEffect(() => {
    const focusTree = () => {
      focusPending.current = true;
      editor?.onFocus();
      setActiveTab('files');
      window.requestAnimationFrame(() => {
        if (!alive.current) return;
        const tree = treeRef.current;
        if (!tree) { filterInputRef.current?.focus(); return; }
        focusPending.current = false;
        tree.focus({ preventScroll: false });
        const st = useFileExplorerStore.getState();
        const first = navRowsRef.current[0];
        if (!st.selectedPath && first) {
          st.selectFile(first.node.entry.path);
          anchorRef.current = first.node.entry.path;
          setSelection(new Set([first.node.entry.path]));
        }
      });
    };
    if (consumeExplorerFocusRequest() || focusPending.current) focusTree();
    window.addEventListener(EXPLORER_FOCUS_EVENT, focusTree);
    return () => window.removeEventListener(EXPLORER_FOCUS_EVENT, focusTree);
  }, [storedRoot]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      setViewport(prev => {
        const top = el.scrollTop;
        const height = el.clientHeight;
        return prev.top === top && prev.height === height ? prev : { top, height };
      });
    };
    const onScroll = () => { if (!raf) raf = window.requestAnimationFrame(measure); };
    measure();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [activeTab, rootPath, storedRoot]);

  useEffect(() => {
    if (activeTab === 'search') searchInputRef.current?.focus();
  }, [activeTab]);

  useEffect(() => {
    if (creating) newItemRef.current?.focus();
  }, [creating]);

  useEffect(() => {
    if (renaming && renameRef.current) {
      renameRef.current.focus();
      const isFile = navRows.find(r => r.node.entry.path === renaming)?.node.entry.isFile ?? true;
      const [stem] = isFile ? splitName(renameValue) : [renameValue];
      renameRef.current.setSelectionRange(0, stem.length);
    }
  }, [renaming]);

  useEffect(() => {
    if (!selectedPath) return;
    const el = treeRef.current?.querySelector('.exp-item--cursor');
    if (el) { el.scrollIntoView({ block: 'nearest' }); return; }
    const scroller = contentRef.current;
    if (!scroller || !windowed) return;
    const index = rows.findIndex(r => r.kind === 'node' && r.node.entry.path === selectedPath);
    if (index < 0) return;
    const y = rowOffset(rows, index, ROW_H);
    if (y < scroller.scrollTop) scroller.scrollTop = y;
    else if (y + ROW_H > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = y + ROW_H - scroller.clientHeight;
  }, [selectedPath]);

  useEffect(() => {
    if (!contextMenu && !moreMenuOpen) return;
    const close = () => { setContextMenu(null); setMoreMenuOpen(false); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', close);
    document.addEventListener('contextmenu', close);
    document.addEventListener('keydown', onEsc);
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('contextmenu', close);
      document.removeEventListener('keydown', onEsc);
      document.removeEventListener('scroll', close, true);
    };
  }, [contextMenu, moreMenuOpen]);


  const actionTargets = useCallback((entryPath: string): string[] => {
    if (selection.size > 1 && selection.has(entryPath)) return [...selection];
    return [entryPath];
  }, [selection]);

  const setCursor = useCallback((path: string) => {
    selectFile(path);
    anchorRef.current = path;
    setSelection(new Set([path]));
  }, [selectFile]);

  const moveCursor = useCallback((index: number, extend: boolean) => {
    if (!navRows.length) return;
    const clamped = Math.max(0, Math.min(navRows.length - 1, index));
    const path = navRows[clamped].node.entry.path;
    selectFile(path);
    if (extend) {
      const anchor = anchorRef.current ?? path;
      const from = navRows.findIndex(r => r.node.entry.path === anchor);
      if (from === -1) { setSelection(new Set([path])); return; }
      const [lo, hi] = from <= clamped ? [from, clamped] : [clamped, from];
      setSelection(new Set(navRows.slice(lo, hi + 1).map(r => r.node.entry.path)));
    } else {
      anchorRef.current = path;
      setSelection(new Set([path]));
    }
  }, [navRows, selectFile]);


  const handleSelectRoot = useCallback(async () => {
    if (editor) { await editor.onOpenFolder(); return; }
    const dir = await pickFolder({ title: 'Open a folder', confirmLabel: 'Open', key: 'openFolder' });
    if (dir && alive.current) await setRootPath(dir);
  }, [setRootPath, editor?.onOpenFolder]);

  const handleSearch = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (rootPath && storedRoot === rootPath && searchInput.trim()) searchFiles(searchInput.trim());
  }, [rootPath, storedRoot, searchInput, searchFiles]);

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selection.has(entry.path)) {
      setSelection(new Set([entry.path]));
      selectFile(entry.path);
      anchorRef.current = entry.path;
    }
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  }, [selection, selectFile]);

  const startCreate = useCallback(async (kind: 'file' | 'folder', dir: string) => {
    if (!rootPath) return;
    if (dir !== rootPath && !useFileExplorerStore.getState().expandedPaths.has(dir)) {
      await toggleExpand(dir);
    }
    setNewItemName('');
    setCreating({ dir, kind });
  }, [rootPath, toggleExpand]);

  const createTargetDir = useCallback((): string => {
    if (!rootPath) return '';
    if (!selectedPath) return rootPath;
    const row = navRows.find(r => r.node.entry.path === selectedPath);
    if (!row) return rootPath;
    return row.node.entry.isDirectory ? selectedPath : parentDir(selectedPath);
  }, [rootPath, selectedPath, navRows]);

  const cancelCreate = useCallback(() => {
    setCreating(null);
    setNewItemName('');
  }, []);

  const handleCreateItem = useCallback(async () => {
    if (!creating) return;
    const name = newItemName.trim();
    if (!name) { cancelCreate(); return; }
    const res = creating.kind === 'file'
      ? await window.spalestudio.fsCreateFile(creating.dir, name)
      : await window.spalestudio.fsCreateFolder(creating.dir, name);
    if (!res.success) {
      toast('error', res.error || `Could not create ${name}`);
      return;
    }
    cancelCreate();
    if (alive.current) await refreshDirectory();
    if (creating.kind === 'file' && res.path) {
      if (alive.current) setCursor(res.path);
      void openFile(res.path);
    }
  }, [creating, newItemName, cancelCreate, refreshDirectory, toast, openFile, setCursor]);

  const renameLiveRef = useRef<string | null>(null);

  const startRename = useCallback((path: string) => {
    renameLiveRef.current = path;
    setRenaming(path);
    setRenameValue(baseName(path));
  }, []);

  const handleRename = useCallback(async () => {
    if (!renaming || renameLiveRef.current !== renaming) return;
    renameLiveRef.current = null;
    const next = renameValue.trim();
    if (!next || next === baseName(renaming)) { setRenaming(null); return; }

    if (editor) {
      const entry = navRows.find(row => row.node.entry.path === renaming)?.node.entry;
      if (!entry) return;
      try {
        const newPath = await editor.onRename(entry, next);
        if (alive.current) { await refreshDirectory(); setCursor(newPath); }
      } catch (error) { toast('error', error instanceof Error ? error.message : String(error)); }
      finally { if (alive.current) { setRenaming(null); setRenameValue(''); } }
      return;
    }

    const res = await window.spalestudio.fsRename(renaming, next);
    if (!res.success) {
      toast('error', res.error || 'Rename failed');
      return;
    }
    const newPath = res.newPath ?? `${parentDir(renaming)}/${next}`;
    setRenaming(null);
    setRenameValue('');

    const store = useFileExplorerStore.getState();
    const open = store.getOpenFile(renaming);
    if (open) {
      if (open.isDirty) {
        toast('warning', `"${open.name}" has unsaved edits — the open tab still points at the old name.`);
      } else {
        store.closeFile(renaming);
        void store.openFile(newPath);
      }
    }
    await refreshDirectory();
    setCursor(newPath);
  }, [renaming, renameValue, refreshDirectory, toast, setCursor, editor?.onRename, navRows]);

  const handleRenameCancel = useCallback(() => {
    renameLiveRef.current = null;
    setRenaming(null);
    setRenameValue('');
  }, []);

  const handleDelete = useCallback(async (paths: string[]) => {
    if (!paths.length) return;
    if (editor) {
      const entries = paths.filter(path => !paths.some(other => other !== path && isWithin(other, path)))
        .map(path => navRows.find(row => row.node.entry.path === path)?.node.entry).filter((entry): entry is FileEntry => !!entry);
      if (!entries.length) return;
      try {
        if (await editor.onDelete(entries) && alive.current) { setSelection(new Set()); selectFile(null); }
      } catch (error) { toast('error', error instanceof Error ? error.message : String(error)); }
      finally { if (alive.current) await refreshDirectory(); }
      return;
    }
    const label = paths.length === 1
      ? `"${baseName(paths[0])}"`
      : `${paths.length} items`;
    const ok = await window.spalestudio.showConfirmDialog(
      'Move to trash',
      `Move ${label} to the system trash?`,
      'Delete',
    );
    if (!ok) return;

    const store = useFileExplorerStore.getState();
    const failed: string[] = [];
    for (const p of paths) {
      const res = await window.spalestudio.fsDelete(p);
      if (!res.success) failed.push(`${baseName(p)}: ${res.error ?? 'failed'}`);
      else if (store.getOpenFile(p)) store.closeFile(p);
    }
    if (failed.length) toast('error', failed.join(' · '));
    setSelection(new Set());
    selectFile(null);
    await refreshDirectory();
  }, [refreshDirectory, toast, selectFile, editor?.onDelete, navRows]);

  const handleDuplicate = useCallback(async (path: string) => {
    const res = await window.spalestudio.fsDuplicate(path);
    if (!res.success) {
      toast('error', res.error || 'Duplicate failed');
      return;
    }
    if (!alive.current) return;
    await refreshDirectory();
    if (res.newPath) setCursor(res.newPath);
  }, [refreshDirectory, toast, setCursor]);

  const copyPaths = useCallback((paths: string[], relative: boolean) => {
    const text = paths
      .map(p => (relative ? toProjectRelative(p, rootPath) : p))
      .join('\n');
    window.spalestudio.clipboardWriteText(text);
    toast('info', paths.length === 1
      ? `Copied ${relative ? 'relative path' : 'path'}`
      : `Copied ${paths.length} ${relative ? 'relative paths' : 'paths'}`);
  }, [rootPath, toast]);

  const openInTerminal = useCallback((entry: FileEntry) => {
    const dir = entry.isDirectory ? entry.path : parentDir(entry.path);
    void createTerminalSession({ cwd: dir })
      .then(session => toast('success', `Terminal "${session.name}" created`))
      .catch(err => toast('error', (err as Error)?.message || 'Failed to create terminal'));
  }, [toast]);

  const toggleFavorite = useCallback((path: string) => {
    if (useFileExplorerStore.getState().favorites.includes(path)) removeFavorite(path);
    else addFavorite(path);
  }, [addFavorite, removeFavorite]);

  const openOrAsk = useCallback((path: string, _name: string, preview = false) => {
    void openFile(path, { preview });
  }, [openFile]);

  const openFilePaths = useFileExplorerStore((st) => st.openFiles);
  const openPaths = useMemo(
    () => new Set(editor?.openPaths ?? openFilePaths.map((f) => f.path)),
    [openFilePaths, editor?.openPaths],
  );


  const handleRowClick = useCallback((e: React.MouseEvent, node: FileTreeNode) => {
    e.stopPropagation();
    const path = node.entry.path;
    treeRef.current?.focus({ preventScroll: true });

    if (e.shiftKey && anchorRef.current) {
      const from = navRows.findIndex(r => r.node.entry.path === anchorRef.current);
      const to = navRows.findIndex(r => r.node.entry.path === path);
      if (from !== -1 && to !== -1) {
        const [lo, hi] = from <= to ? [from, to] : [to, from];
        setSelection(new Set(navRows.slice(lo, hi + 1).map(r => r.node.entry.path)));
        selectFile(path);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelection(prev => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path); else next.add(path);
        return next;
      });
      selectFile(path);
      anchorRef.current = path;
      return;
    }
    setCursor(path);
    if (node.entry.isFile) void openOrAsk(path, node.entry.name, true);
    else void toggleExpand(path);
  }, [navRows, selectFile, setCursor, toggleExpand, openOrAsk]);

  const handleRowDoubleClick = useCallback((node: FileTreeNode) => {
    if (node.entry.isFile) void openOrAsk(node.entry.path, node.entry.name, false);
  }, [openOrAsk]);

  const handleRowDragStart = useCallback((e: React.DragEvent, node: FileTreeNode) => {
    const path = node.entry.path;
    const paths = selection.size > 1 && selection.has(path) ? [...selection] : [path];
    const text = paths.join('\n');
    e.dataTransfer.setData(SPALE_PATHS_MIME, text);
    e.dataTransfer.setData('text/plain', text);
    e.dataTransfer.effectAllowed = 'copyMove';
  }, [selection]);


  const dropKind = useCallback((dt: DataTransfer | null, ctrl: boolean): 'move' | 'copy' | null => {
    if (!dragHasPaths(dt)) return null;
    const own = Array.from(dt?.types ?? []).includes(SPALE_PATHS_MIME);
    return own && !ctrl ? 'move' : 'copy';
  }, []);

  const handleDragOverTarget = useCallback((e: React.DragEvent, targetDir: string) => {
    const kind = dropKind(e.dataTransfer, e.ctrlKey || e.metaKey);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = kind;
    setDropTarget(prev => (prev === targetDir ? prev : targetDir));
  }, [dropKind]);

  const handleDragEnterTarget = useCallback((e: React.DragEvent, targetDir: string) => {
    if (!dropKind(e.dataTransfer, e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    const depth = dragDepthRef.current;
    depth.set(targetDir, (depth.get(targetDir) ?? 0) + 1);
    setDropTarget(targetDir);
  }, [dropKind]);

  const handleDragLeaveTarget = useCallback((e: React.DragEvent, targetDir: string) => {
    e.stopPropagation();
    const depth = dragDepthRef.current;
    const n = (depth.get(targetDir) ?? 1) - 1;
    if (n > 0) { depth.set(targetDir, n); return; }
    depth.delete(targetDir);
    setDropTarget(prev => (prev === targetDir ? null : prev));
  }, []);

  const performDrop = useCallback(async (paths: string[], targetDir: string, kind: 'move' | 'copy') => {
    if (!rootPath || !paths.length) return;
    const work = paths.filter(p => {
      if (parentDir(p).replace(/\\/g, '/').toLowerCase() === targetDir.replace(/\\/g, '/').toLowerCase() && kind === 'move') return false;
      if (isWithin(p, targetDir)) return false;
      return true;
    });
    if (!work.length) return;

    if (kind === 'move' && !isWithin(rootPath, targetDir)) {
      toast('warning', 'That folder is outside the project, so nothing was moved.');
      return;
    }
    if (kind === 'move' && work.some(p => !isWithin(rootPath, p))) {
      const ok = await window.spalestudio.showConfirmDialog(
        'Move into the project',
        `${work.length === 1 ? baseName(work[0]) : `${work.length} items`} live outside this project. Move them in?`,
        'Move',
      );
      if (!ok) return;
    }

    const store = useFileExplorerStore.getState();
    const failed: string[] = [];
    const touched = new Set<string>([targetDir]);
    let landed: string | null = null;
    for (const p of work) {
      const res: { success: boolean; path?: string; unchanged?: boolean; error?: string } = kind === 'move'
        ? await (editor ? editor.onMove(p, targetDir).catch(error => ({ success: false, error: error instanceof Error ? error.message : String(error) })) : window.spalestudio.fsMoveInto(p, targetDir))
        : await window.spalestudio.fsCopyInto(p, targetDir);
      if (!res.success) { failed.push(`${baseName(p)}: ${res.error ?? 'failed'}`); continue; }
      touched.add(parentDir(p));
      if (res.path) landed = res.path;
      if (!editor && kind === 'move' && res.path && !res.unchanged) {
        const open = store.getOpenFile(p);
        if (open) {
          if (open.isDirty) toast('warning', `"${open.name}" has unsaved edits — its tab still points at the old location.`);
          else { store.closeFile(p, { silent: true }); void store.openFile(res.path, { preview: open.isPreview }); }
        }
      }
    }
    if (failed.length) toast('error', failed.join(' · '));
    else toast('success', `${kind === 'move' ? 'Moved' : 'Copied'} ${work.length === 1 ? baseName(work[0]) : `${work.length} items`} to ${baseName(targetDir)}`);

    if (!alive.current) return;
    for (const dir of touched) {
      if (isWithin(rootPath, dir)) await reloadDirectory(dir);
    }
    if (targetDir !== rootPath && !useFileExplorerStore.getState().expandedPaths.has(targetDir)) {
      await toggleExpand(targetDir);
    }
    if (landed) setCursor(landed);
  }, [rootPath, toast, reloadDirectory, toggleExpand, setCursor, editor?.onMove]);

  const importFiles = useCallback(async (files: File[], targetDir: string) => {
    if (!rootPath || !files.length) return;
    const api = window.spalestudio;
    if (typeof api.fsImportBegin !== 'function') {
      toast('warning', 'This build cannot bring files in from outside the project.');
      return;
    }
    const CHUNK = 1024 * 1024;
    const MAX = 512 * 1024 * 1024;
    const failed: string[] = [];
    let landed: string | null = null;
    let imported = 0;
    for (const file of files) {
      if (file.size === 0 && file.type === '' && !/\.[^.]+$/.test(file.name)) {
        failed.push(`${file.name}: folders cannot be dropped in from outside — drop the files inside it`);
        continue;
      }
      if (file.size > MAX) { failed.push(`${file.name}: larger than 512 MB`); continue; }
      const begin = await api.fsImportBegin(targetDir, file.name);
      if (!begin.success || !begin.token) { failed.push(`${file.name}: ${begin.error ?? 'could not start'}`); continue; }
      let ok = true;
      try {
        for (let offset = 0; offset < file.size; offset += CHUNK) {
          const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + CHUNK)).arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
          }
          const res = await api.fsImportChunk(begin.token, btoa(bin));
          if (!res.success) { failed.push(`${file.name}: ${res.error ?? 'write failed'}`); ok = false; break; }
        }
      } catch (err) {
        failed.push(`${file.name}: ${(err as Error)?.message ?? 'read failed'}`);
        ok = false;
      }
      const end = await api.fsImportEnd(begin.token, !ok);
      if (ok && !end.success) { failed.push(`${file.name}: ${end.error ?? 'could not finish'}`); continue; }
      if (ok) { imported++; if (end.path) landed = end.path; }
    }
    if (failed.length) toast('error', failed.join(' · '));
    if (imported) toast('success', `Copied ${imported === 1 ? baseName(landed ?? files[0].name) : `${imported} files`} to ${baseName(targetDir)}`);
    await reloadDirectory(targetDir);
    if (targetDir !== rootPath && !useFileExplorerStore.getState().expandedPaths.has(targetDir)) {
      await toggleExpand(targetDir);
    }
    if (landed) setCursor(landed);
  }, [rootPath, toast, reloadDirectory, toggleExpand, setCursor]);

  const handleDropOnTarget = useCallback((e: React.DragEvent, targetDir: string) => {
    const kind = dropKind(e.dataTransfer, e.ctrlKey || e.metaKey);
    dragDepthRef.current.clear();
    setDropTarget(null);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = readDroppedPaths(e.dataTransfer);
    if (paths.length) { void performDrop(paths, targetDir, kind); return; }
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) void importFiles(files, targetDir);
  }, [dropKind, performDrop, importFiles]);


  const onTreeKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (renaming || creating) return;
    if (e.target instanceof HTMLInputElement) return;

    const i = selectedPath ? navRows.findIndex(r => r.node.entry.path === selectedPath) : -1;
    const current = i >= 0 ? navRows[i] : null;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    switch (key) {
      case 'ArrowDown':
        e.preventDefault();
        moveCursor(i < 0 ? 0 : i + 1, e.shiftKey);
        return;
      case 'ArrowUp':
        e.preventDefault();
        moveCursor(i < 0 ? navRows.length - 1 : i - 1, e.shiftKey);
        return;
      case 'Home':
        e.preventDefault();
        moveCursor(0, e.shiftKey);
        return;
      case 'End':
        e.preventDefault();
        moveCursor(navRows.length - 1, e.shiftKey);
        return;
      case 'ArrowRight':
        if (!current) return;
        e.preventDefault();
        if (current.node.entry.isDirectory && !current.node.isExpanded) void toggleExpand(current.node.entry.path);
        else if (current.node.entry.isDirectory) moveCursor(i + 1, false);
        return;
      case 'ArrowLeft': {
        if (!current) return;
        e.preventDefault();
        if (current.node.entry.isDirectory && current.node.isExpanded) {
          void toggleExpand(current.node.entry.path);
          return;
        }
        for (let j = i - 1; j >= 0; j--) {
          if (navRows[j].depth < current.depth) { moveCursor(j, false); return; }
        }
        return;
      }
      case 'Enter':
        if (!current) return;
        e.preventDefault();
        if (current.node.entry.isDirectory) void toggleExpand(current.node.entry.path);
        else void openFile(current.node.entry.path);
        return;
      case 'F2':
        if (!current) return;
        e.preventDefault();
        startRename(current.node.entry.path);
        return;
      case 'Delete':
        if (!current) return;
        e.preventDefault();
        void handleDelete(actionTargets(current.node.entry.path));
        return;
      case 'Escape':
        if (contextMenu || moreMenuOpen) return;
        if (filterQuery) { setFilterQuery(''); return; }
        if (selection.size > 1) { setSelection(selectedPath ? new Set([selectedPath]) : new Set()); return; }
        return;
      case 'a':
        if (!mod) break;
        e.preventDefault();
        setSelection(new Set(navRows.map(r => r.node.entry.path)));
        return;
      case 'c':
        if (!mod || !current) break;
        e.preventDefault();
        copyPaths(actionTargets(current.node.entry.path), e.shiftKey);
        return;
      default:
        break;
    }

    if (e.key.length === 1 && !mod && !e.altKey) {
      setFilterQuery(prev => prev + e.key);
      filterInputRef.current?.focus();
      e.preventDefault();
    }
  }, [
    renaming, creating, selectedPath, navRows, moveCursor, toggleExpand, openFile,
    startRename, handleDelete, actionTargets, filterQuery, selection, copyPaths,
    contextMenu, moreMenuOpen,
  ]);


  const rootName = rootPath ? baseName(rootPath) : null;
  const tabCounts = {
    files: 0,
    search: rootPath ? searchResults.length : 0,
    recent: recentFiles.length,
    favorites: favorites.length,
  };

  if (editorRoot && storedRoot !== editorRoot) return (
    <div className="exp-root exp-root--embedded"><div className="empty" role="status">
      <p className="empty-title">{rootError ? 'Could not open this folder' : 'Loading files...'}</p>
      {rootError && <button className="btn btn-secondary" onClick={() => {
        setRootError(false);
        void setRootPath(editorRoot, { isCurrent: () => alive.current, syncEditor: false }).then(() => {
          if (alive.current) setRootError(useFileExplorerStore.getState().rootPath !== editorRoot);
        });
      }}>Try again</button>}
    </div></div>
  );

  return (
    <div className={`exp-root${editor ? ' exp-root--embedded' : ''}`}>
      <div className="exp-header">
        {editor ? <span className="exp-title">Files</span> : rootPath ? (
          <button
            className="exp-root-btn"
            onClick={handleSelectRoot}
            title={`${rootPath} — click to open a different folder`}
          >
            <FolderOpen size={13} />
            <span className="exp-root-name">{rootName}</span>
          </button>
        ) : (
          <span className="exp-title">Explorer</span>
        )}

        {rootPath && trustLevel !== 'unknown' && (
          <span
            className={`exp-trust exp-trust--${trustLevel === 'trusted' ? 'ok' : 'ro'}`}
            title={trustLevel === 'trusted' ? 'Trusted folder — edits allowed' : 'Read-only folder'}
          >
            {trustLevel === 'trusted' ? <ShieldCheck size={11} /> : <Eye size={11} />}
          </span>
        )}

        <div className="exp-actions">
          {activeTab === 'files' && rootPath && (
            <>
              <button className="exp-btn" onClick={() => void startCreate('file', createTargetDir())} title="New file">
                <FilePlus size={14} />
              </button>
              <button className="exp-btn" onClick={() => void startCreate('folder', createTargetDir())} title="New folder">
                <FolderPlus size={14} />
              </button>
              <button className="exp-btn" onClick={() => void refreshDirectory()} title="Refresh">
                <RefreshCw size={14} />
              </button>
              <div className="exp-more">
                <button
                  className={`exp-btn ${moreMenuOpen ? 'exp-btn--on' : ''}`}
                  onClick={e => { e.stopPropagation(); setMoreMenuOpen(v => !v); }}
                  title="More options"
                  aria-expanded={moreMenuOpen}
                >
                  <MoreHorizontal size={14} />
                </button>
                {moreMenuOpen && (
                  <div className="menu exp-menu" role="menu" onClick={e => e.stopPropagation()}>
                    <div className="menu-label">Sort by</div>
                    {(Object.keys(SORT_LABELS) as SortMode[]).map(mode => (
                      <button
                        key={mode}
                        className={`menu-item ${sortMode === mode ? 'is-active' : ''}`}
                        onClick={() => { setSortMode(mode); setMoreMenuOpen(false); }}
                      >
                        <span className="exp-menu-tick">{sortMode === mode && <Check size={12} />}</span>
                        {SORT_LABELS[mode]}
                      </button>
                    ))}
                    <div className="menu-separator" />
                    <button className="menu-item" onClick={() => { toggleHidden(); setMoreMenuOpen(false); }}>
                      <span className="exp-menu-tick">{showHidden && <Check size={12} />}</span>
                      Show hidden files
                    </button>
                    <button className="menu-item" onClick={() => { toggleShowIgnored(); setMoreMenuOpen(false); }}>
                      <span className="exp-menu-tick">{showIgnored && <Check size={12} />}</span>
                      Show ignored (dimmed)
                    </button>
                    <button className="menu-item" onClick={() => { collapseAll(); setMoreMenuOpen(false); }}>
                      <span className="exp-menu-tick"><ChevronsDownUp size={12} /></span>
                      Collapse all folders
                    </button>
                    <div className="menu-separator" />
                    <button className="menu-item" onClick={() => { setMoreMenuOpen(false); void handleSelectRoot(); }}>
                      <span className="exp-menu-tick"><FolderTree size={12} /></span>
                      Open folder…
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
          {activeTab === 'recent' && recentFiles.length > 0 && (
            <button
              className="exp-btn"
              onClick={() => {
                localStorage.setItem('spale_recent_files', '[]');
                useFileExplorerStore.setState({ recentFiles: [] });
              }}
              title="Clear recent files"
            >
              <Trash2 size={14} />
            </button>
          )}
          {!editor && <button
            className="exp-btn exp-btn--close"
            onClick={() => useDockStore.getState().toggleExplorer()}
            title="Close sidebar"
            aria-label="Close sidebar"
          >
            <ChevronLeft size={14} />
          </button>}
        </div>
      </div>

      <div className="exp-tabs" role="tablist" aria-label="Browse project">
        {(['files', 'search', 'recent', 'favorites'] as const).map(tab => (
          <button
            key={tab}
            role="tab"
            title={tab === 'files' ? 'Browse folders and files' : tab === 'search' ? 'Search files in this project' : tab === 'recent' ? 'Recently opened files' : 'Your favorite files'}
            aria-selected={activeTab === tab}
            className={`exp-tab rail-b ${activeTab === tab ? 'is-active' : ''}`}
            onClick={() => setActiveTab(tab)}
          >
            <span className="exp-tab-label">{tab.charAt(0).toUpperCase() + tab.slice(1)}</span>
            {tabCounts[tab] > 0 && activeTab !== tab && (
              <span className="exp-tab-count">{tabCounts[tab]}</span>
            )}
          </button>
        ))}
      </div>

      {rootPath && activeTab === 'files' && (
        <div className="exp-filterbar">
          <ListFilter size={12} className="exp-filter-icon" />
          <input
            ref={filterInputRef}
            className="exp-filter-input"
            value={filterQuery}
            onChange={e => setFilterQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') { setFilterQuery(''); treeRef.current?.focus(); }
              if (e.key === 'ArrowDown' || e.key === 'Enter') {
                e.preventDefault();
                treeRef.current?.focus();
                if (navRows.length) setCursor(navRows[0].node.entry.path);
              }
            }}
            placeholder="Filter this tree…"
            aria-label="Filter the loaded file tree"
          />
          {filterQuery && (
            <button className="exp-btn exp-btn--sm" onClick={() => setFilterQuery('')} title="Clear filter">
              <X size={11} />
            </button>
          )}
          {repoStatus?.currentBranch && !filterQuery && (
            <span className="exp-branch" title={`Current branch: ${repoStatus.currentBranch}`}>
              <GitBranch size={10} />
              <span className="exp-branch-name">{repoStatus.currentBranch}</span>
            </span>
          )}
        </div>
      )}

      <div className="exp-content" ref={contentRef}>

        {activeTab === 'files' && (
          !rootPath ? (
            <div className="empty">
              <div className="empty-icon"><FolderSearch size={22} strokeWidth={1.4} /></div>
              <p className="empty-title">Open a folder to get started</p>
              <p className="empty-desc">Point SpaleStudio at a project and every file in it shows up here.</p>
              <button className="btn btn-primary" onClick={handleSelectRoot}>
                <FolderOpen size={14} />
                Open Folder
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty">
              <div className="empty-icon"><ListFilter size={22} strokeWidth={1.4} /></div>
              <p className="empty-title">
                {filterKey ? `Nothing here matches "${filterQuery}"` : 'This folder is empty'}
              </p>
              <p className="empty-desc">
                {filterKey
                  ? 'The filter only looks at folders you have already opened. Search scans the whole project.'
                  : 'Create the first file with the New file button above.'}
              </p>
              {filterKey && (
                <button className="btn btn-secondary" onClick={() => { setActiveTab('search'); setSearchInput(filterQuery); }}>
                  <Search size={13} />
                  Search the project
                </button>
              )}
            </div>
          ) : (
            <div
              className={`exp-tree${dropTarget === rootPath ? ' exp-tree--drop' : ''}`}
              role="tree"
              aria-label="Project files"
              tabIndex={0}
              ref={treeRef}
              onKeyDown={onTreeKeyDown}
              onDragOver={e => { if (rootPath) handleDragOverTarget(e, rootPath); }}
              onDragEnter={e => { if (rootPath) handleDragEnterTarget(e, rootPath); }}
              onDragLeave={e => { if (rootPath) handleDragLeaveTarget(e, rootPath); }}
              onDrop={e => { if (rootPath) handleDropOnTarget(e, rootPath); }}
            >
              {win && win.padTop > 0 && <div className="exp-spacer" style={{ height: win.padTop }} aria-hidden="true" />}
              {drawnRows.map(row => {
                if (row.kind === 'more') {
                  return (
                    <button
                      key={row.key}
                      type="button"
                      className="exp-item exp-item--more"
                      style={{ paddingLeft: `${8 + row.depth * 14 + 20}px` }}
                      onClick={e => {
                        e.stopPropagation();
                        setShowAllDirs(prev => new Set(prev).add(row.dir));
                      }}
                      title={`${row.hidden} of ${row.total} entries are not shown yet`}
                    >
                      {moreRowLabel(row.total, row.hidden)}
                    </button>
                  );
                }
                if (row.kind === 'create') {
                  return (
                    <div key={row.key} className="exp-item exp-item--create" style={{ paddingLeft: `${8 + row.depth * 14}px` }}>
                      <span className="exp-twisty" />
                      <span className="exp-icon exp-icon--folder">
                        {creating?.kind === 'folder' ? <FolderClosed size={14} /> : <File size={14} />}
                      </span>
                      <input
                        ref={newItemRef}
                        className="exp-inline-input"
                        value={newItemName}
                        onChange={e => setNewItemName(e.target.value)}
                        onKeyDown={e => {
                          e.stopPropagation();
                          if (e.key === 'Enter') void handleCreateItem();
                          if (e.key === 'Escape') cancelCreate();
                        }}
                        onBlur={cancelCreate}
                        placeholder={creating?.kind === 'folder' ? 'Folder name' : 'File name'}
                        aria-label={creating?.kind === 'folder' ? 'New folder name' : 'New file name'}
                      />
                    </div>
                  );
                }
                if (row.kind === 'loading') {
                  return (
                    <div key={row.key} className="exp-skels" style={{ paddingLeft: `${8 + row.depth * 14}px` }}>
                      {[0, 1, 2].map(i => (
                        <div key={i} className="exp-skel">
                          <span className="skeleton exp-skel-icon" />
                          <span className="skeleton exp-skel-bar" style={{ width: `${62 - i * 14}%` }} />
                        </div>
                      ))}
                    </div>
                  );
                }

                const { node, depth } = row;
                const relative = toRepoRelative(gitIndex, node.entry.path);
                const gitStatus = (node.entry.isFile && relative !== null)
                  ? gitIndex.files.get(relative)?.status ?? null : null;
                const folderGit = (node.entry.isDirectory && relative !== null)
                  ? gitIndex.dirs.get(relative) ?? null : null;
                const isRenaming = renaming === node.entry.path;
                const here = rowPresence(presence, node.entry.path, node.entry.isDirectory);

                return (
                  <FileTreeRow
                    key={row.key}
                    node={node}
                    depth={depth}
                    isCursor={selectedPath === node.entry.path}
                    isSelected={selection.has(node.entry.path)}
                    isOpen={openPaths.has(node.entry.path)}
                    isDropTarget={dropTarget === node.entry.path}
                    onCloseFile={handleCloseFile}
                    gitStatus={gitStatus}
                    folderGit={folderGit}
                    presenceCount={here.count}
                    presenceTone={here.tone}
                    presenceBelow={here.below}
                    presenceTier={rowTier(here, presenceNow)}
                    presenceDim={presenceDim && !here.focus}
                    isRenaming={isRenaming}
                    renameValue={isRenaming ? renameValue : ''}
                    renameRef={renameRef}
                    onClick={handleRowClick}
                    onDoubleClick={handleRowDoubleClick}
                    onContextMenu={handleContextMenu}
                    onDragStart={handleRowDragStart}
                    onDragOverDir={handleDragOverTarget}
                    onDragEnterDir={handleDragEnterTarget}
                    onDragLeaveDir={handleDragLeaveTarget}
                    onDropOnDir={handleDropOnTarget}
                    onRenameChange={setRenameValue}
                    onRenameSubmit={handleRename}
                    onRenameCancel={handleRenameCancel}
                  />
                );
              })}
              {win && win.padBottom > 0 && <div className="exp-spacer" style={{ height: win.padBottom }} aria-hidden="true" />}
              {selection.size > 1 && (
                <div className="exp-selbar">
                  <span>{selection.size} selected</span>
                  <button className="exp-selbar-btn" onClick={() => copyPaths([...selection], true)}>Copy paths</button>
                  <button
                    className="exp-selbar-btn exp-selbar-btn--danger"
                    onClick={() => void handleDelete([...selection])}
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
          )
        )}

        {activeTab === 'search' && !rootPath && <div className="empty">
          <div className="empty-icon"><Search size={22} strokeWidth={1.4} /></div>
          <p className="empty-title">Choose a folder to search</p>
          <p className="empty-desc">Recent files and favorites are available anytime.</p>
          <button className="btn btn-primary" onClick={handleSelectRoot}><FolderOpen size={14} /> Open Folder</button>
        </div>}
        {activeTab === 'search' && rootPath && (
          <div className="exp-search">
            <form onSubmit={handleSearch} className="exp-search-form">
              <Search size={13} className="exp-filter-icon" />
              <input
                ref={searchInputRef}
                className="exp-filter-input"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                placeholder="Find a file in the project…"
                aria-label="Search the project by file name"
              />
              {searchInput && (
                <button type="button" className="exp-btn exp-btn--sm" onClick={() => { setSearchInput(''); clearSearch(); }} title="Clear search">
                  <X size={11} />
                </button>
              )}
            </form>

            {isSearching && (
              <div className="exp-searching">
                <span className="skeleton exp-skel-bar" />
                <span className="skeleton exp-skel-bar" />
                <span className="skeleton exp-skel-bar" />
              </div>
            )}

            {searchQuery && !isSearching && (
              <div className="exp-meta">
                {searchResults.length} match{searchResults.length !== 1 ? 'es' : ''} for “{searchQuery}”
              </div>
            )}

            {searchResults.length > 0 && (
              <div className="exp-list">
                {searchResults.map(entry => (
                  <button
                    key={entry.path}
                    className="exp-listrow rail"
                    onClick={() => { if (entry.isFile) void openFile(entry.path); }}
                    title={entry.path}
                  >
                    {entry.isDirectory
                      ? <span className="exp-icon exp-icon--folder"><FolderClosed size={14} /></span>
                      : <FileGlyph extension={entry.extension} />}
                    <span className="exp-listrow-text">
                      <span className="exp-listrow-name">{entry.name}</span>
                      <span className="exp-listrow-sub">{toProjectRelative(parentDir(entry.path), rootPath) || '.'}</span>
                    </span>
                    {entry.isFile && <span className="exp-listrow-meta">{formatFileSize(entry.size)}</span>}
                  </button>
                ))}
              </div>
            )}

            {searchQuery && !isSearching && searchResults.length === 0 && (
              <div className="empty">
                <div className="empty-icon"><Search size={22} strokeWidth={1.4} /></div>
                <p className="empty-title">No file named like “{searchQuery}”</p>
                <p className="empty-desc">Search matches file names anywhere in the project, skipping node_modules and .git.</p>
              </div>
            )}

            {!searchQuery && !isSearching && (
              <div className="empty">
                <div className="empty-icon"><Search size={22} strokeWidth={1.4} /></div>
                <p className="empty-title">Search the whole project</p>
                <p className="empty-desc">Type a file name and press Enter. To narrow only what is already on screen, use the filter on the Files tab.</p>
              </div>
            )}
          </div>
        )}

        {activeTab === 'recent' && (
          recentFiles.length === 0 ? (
            <div className="empty">
              <div className="empty-icon"><Clock size={22} strokeWidth={1.4} /></div>
              <p className="empty-title">Open a file to build history</p>
              <p className="empty-desc">The last 20 files you opened land here for a one-click return.</p>
            </div>
          ) : (
            <div className="exp-list">
              {recentFiles.map(path => (
                <div key={path} className="exp-listrow rail" role="group">
                  <button className="exp-listrow-main" onClick={() => void openFile(path)} title={path}>
                    <FileGlyph extension={extOf(baseName(path))} />
                    <span className="exp-listrow-text">
                      <span className="exp-listrow-name">{baseName(path)}</span>
                      <span className="exp-listrow-sub">{toProjectRelative(parentDir(path), rootPath) || '.'}</span>
                    </span>
                  </button>
                  <button
                    className={`exp-btn exp-btn--sm exp-listrow-action ${favorites.includes(path) ? 'exp-btn--on' : ''}`}
                    onClick={() => toggleFavorite(path)}
                    title={favorites.includes(path) ? 'Remove from favourites' : 'Add to favourites'}
                  >
                    {favorites.includes(path) ? <StarOff size={12} /> : <Star size={12} />}
                  </button>
                </div>
              ))}
            </div>
          )
        )}

        {activeTab === 'favorites' && (
          favorites.length === 0 ? (
            <div className="empty">
              <div className="empty-icon"><Heart size={22} strokeWidth={1.4} /></div>
              <p className="empty-title">Pin the files you keep reopening</p>
              <p className="empty-desc">Right-click any file in the tree and choose “Add to favourites”.</p>
            </div>
          ) : (
            <div className="exp-list">
              {favorites.map(path => (
                <div key={path} className="exp-listrow rail" role="group">
                  <button className="exp-listrow-main" onClick={() => void openFile(path)} title={path}>
                    <FileGlyph extension={extOf(baseName(path))} />
                    <span className="exp-listrow-text">
                      <span className="exp-listrow-name">{baseName(path)}</span>
                      <span className="exp-listrow-sub">{toProjectRelative(parentDir(path), rootPath) || '.'}</span>
                    </span>
                  </button>
                  <button
                    className="exp-btn exp-btn--sm exp-listrow-action exp-btn--danger"
                    onClick={() => removeFavorite(path)}
                    title="Remove from favourites"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )
        )}
      </div>

      {contextMenu && (
        <FileContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entry={contextMenu.entry}
          targets={actionTargets(contextMenu.entry.path)}
          isFavorite={favorites.includes(contextMenu.entry.path)}
          onClose={() => setContextMenu(null)}
          onOpen={() => void openFile(contextMenu.entry.path)}
          revealLabel={REVEAL_LABEL}
          onReveal={() => window.spalestudio.fsReveal(contextMenu.entry.path)}
          onOpenExternal={() => window.spalestudio.fsOpenExternal(contextMenu.entry.path)}
          onRename={() => startRename(contextMenu.entry.path)}
          onDelete={targets => void handleDelete(targets)}
          onDuplicate={() => void handleDuplicate(contextMenu.entry.path)}
          onCopyPath={targets => copyPaths(targets, false)}
          onCopyRelativePath={targets => copyPaths(targets, true)}
          onToggleFavorite={() => toggleFavorite(contextMenu.entry.path)}
          onNewFile={dir => void startCreate('file', dir)}
          onNewFolder={dir => void startCreate('folder', dir)}
          onOpenInTerminal={() => openInTerminal(contextMenu.entry)}
        />
      )}
    </div>
  );
};


const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs',
  '.java', '.kt', '.c', '.cpp', '.h', '.hpp', '.cs', '.swift', '.php', '.dart',
  '.lua', '.r', '.vue', '.svelte', '.html', '.css', '.scss', '.less', '.sql',
]);
const DATA_EXT = new Set(['.json', '.yaml', '.yml', '.toml', '.xml', '.csv']);
const TEXT_EXT = new Set(['.md', '.mdx', '.txt', '.log', '.rst', '.pdf', '.doc', '.docx']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svg', '.avif']);
const ARCHIVE_EXT = new Set(['.zip', '.rar', '.tar', '.gz', '.7z', '.bz2', '.xz', '.iso', '.tgz', '.apk']);
const SHELL_EXT = new Set(['.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd']);
const CONFIG_EXT = new Set(['.env', '.ini', '.lock', '.gitignore', '.dockerignore', '.editorconfig']);

const FileGlyph: React.FC<{ extension: string }> = ({ extension }) => {
  const ext = (extension || '').toLowerCase();
  const Glyph =
    CODE_EXT.has(ext) ? FileCode2 :
    DATA_EXT.has(ext) ? FileJson :
    TEXT_EXT.has(ext) ? FileText :
    IMAGE_EXT.has(ext) ? FileImage :
    ARCHIVE_EXT.has(ext) ? FileArchive :
    SHELL_EXT.has(ext) ? FileTerminal :
    CONFIG_EXT.has(ext) ? FileCog :
    File;
  return (
    <span className="exp-icon">
      <Glyph size={14} strokeWidth={1.7} />
    </span>
  );
};


interface FileTreeRowProps {
  node: FileTreeNode;
  depth: number;
  isCursor: boolean;
  isSelected: boolean;
  isOpen: boolean;
  isDropTarget: boolean;
  onCloseFile: (path: string) => void;
  gitStatus: string | null;
  folderGit: FolderGitStatus | null;
  presenceCount: number;
  presenceTone: string | null;
  presenceBelow: boolean;
  presenceTier: PresenceTier;
  presenceDim: boolean;
  isRenaming: boolean;
  renameValue: string;
  renameRef: React.RefObject<HTMLInputElement>;
  onClick: (e: React.MouseEvent, node: FileTreeNode) => void;
  onDoubleClick: (node: FileTreeNode) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  onDragStart: (e: React.DragEvent, node: FileTreeNode) => void;
  onDragOverDir: (e: React.DragEvent, dir: string) => void;
  onDragEnterDir: (e: React.DragEvent, dir: string) => void;
  onDragLeaveDir: (e: React.DragEvent, dir: string) => void;
  onDropOnDir: (e: React.DragEvent, dir: string) => void;
  onRenameChange: (v: string) => void;
  onRenameSubmit: () => void;
  onRenameCancel: () => void;
}

const FileTreeRow = React.memo<FileTreeRowProps>(({
  node, depth, isCursor, isSelected, isOpen, isDropTarget, onCloseFile, gitStatus, folderGit,
  presenceCount, presenceTone, presenceBelow, presenceTier, presenceDim,
  isRenaming, renameValue, renameRef,
  onClick, onDoubleClick, onContextMenu, onDragStart,
  onDragOverDir, onDragEnterDir, onDragLeaveDir, onDropOnDir,
  onRenameChange, onRenameSubmit, onRenameCancel,
}) => {
  const { entry } = node;
  const [stem, tail] = splitName(entry.name);
  const tone: GitTone | null = gitStatus
    ? GIT_TONE[gitStatus] ?? 'warn'
    : folderGit === 'conflicted' ? 'bad'
    : folderGit === 'modified' ? 'warn'
    : null;

  const cls = [
    'exp-item', 'rail',
    isCursor && 'exp-item--cursor',
    isSelected && 'exp-item--selected',
    isOpen && 'exp-item--open',
    isDropTarget && 'exp-item--drop',
    entry.isIgnored && 'exp-item--ignored',
    gitStatus && `exp-item--${gitStatus}`,
  ].filter(Boolean).join(' ');

  const dir = entry.isDirectory ? entry.path : null;

  return (
    <div
      className={cls}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      data-state={isCursor ? 'focused' : undefined}
      data-path={entry.path}
      data-dir={entry.isDirectory ? '' : undefined}
      role="treeitem"
      aria-selected={isSelected}
      aria-expanded={entry.isDirectory ? node.isExpanded : undefined}
      aria-level={depth + 1}
      onClick={e => onClick(e, node)}
      onDoubleClick={() => onDoubleClick(node)}
      onContextMenu={e => onContextMenu(e, entry)}
      draggable={!isRenaming}
      onDragStart={e => onDragStart(e, node)}
      onDragOver={dir ? e => onDragOverDir(e, dir) : undefined}
      onDragEnter={dir ? e => onDragEnterDir(e, dir) : undefined}
      onDragLeave={dir ? e => onDragLeaveDir(e, dir) : undefined}
      onDrop={dir ? e => onDropOnDir(e, dir) : undefined}
    >
      {depth > 0 && (
        <span className="exp-guides" aria-hidden="true">
          {Array.from({ length: depth }, (_, i) => (
            <span key={i} className="exp-guide" style={{ left: `${15 + i * 14}px` }} />
          ))}
        </span>
      )}

      <span className={`exp-twisty ${node.isExpanded ? 'exp-twisty--open' : ''}`}>
        {entry.isDirectory && <ChevronRight size={12} />}
      </span>

      {entry.isDirectory ? (
        <span className="exp-icon exp-icon--folder">
          {node.isExpanded ? <FolderOpen size={14} strokeWidth={1.7} /> : <FolderClosed size={14} strokeWidth={1.7} />}
        </span>
      ) : (
        <FileGlyph extension={entry.extension} />
      )}

      {isRenaming ? (
        <input
          ref={renameRef}
          className="exp-inline-input"
          value={renameValue}
          onChange={e => onRenameChange(e.target.value)}
          onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter') onRenameSubmit();
            if (e.key === 'Escape') onRenameCancel();
          }}
          onBlur={onRenameSubmit}
          onClick={e => e.stopPropagation()}
          aria-label={`Rename ${entry.name}`}
        />
      ) : (
        <span className="exp-name" title={entry.name}>
          <span className="exp-name-stem">{stem}</span>
          {tail && <span className="exp-name-ext">{tail}</span>}
        </span>
      )}

      <span className={`exp-git ${tone ? `exp-git--${tone}` : ''}`} aria-hidden={!tone}>
        {gitStatus ? (GIT_MARK[gitStatus] ?? '•') : folderGit ? '•' : ''}
      </span>

      <PresenceCell
        count={presenceCount}
        tone={presenceTone}
        below={presenceBelow}
        tier={presenceTier}
        dim={presenceDim}
      />

      {isOpen && !entry.isDirectory && (
        <button
          className="exp-close"
          onClick={(e) => { e.stopPropagation(); onCloseFile(entry.path); }}
          title={`Close ${entry.name}`}
          aria-label={`Close ${entry.name}`}
        >
          <X size={11} />
        </button>
      )}
    </div>
  );
});
FileTreeRow.displayName = 'FileTreeRow';


interface FileContextMenuProps {
  x: number; y: number;
  entry: FileEntry;
  targets: string[];
  isFavorite: boolean;
  onClose: () => void;
  onOpen: () => void;
  revealLabel: string;
  onReveal: () => void;
  onOpenExternal: () => void;
  onRename: () => void;
  onDelete: (targets: string[]) => void;
  onDuplicate: () => void;
  onCopyPath: (targets: string[]) => void;
  onCopyRelativePath: (targets: string[]) => void;
  onToggleFavorite: () => void;
  onNewFile: (dir: string) => void;
  onNewFolder: (dir: string) => void;
  onOpenInTerminal: () => void;
}

const FileContextMenu: React.FC<FileContextMenuProps> = ({
  x, y, entry, targets, isFavorite, onClose,
  onOpen, revealLabel, onReveal, onOpenExternal, onRename, onDelete, onDuplicate,
  onCopyPath, onCopyRelativePath, onToggleFavorite, onNewFile, onNewFolder, onOpenInTerminal,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });

  useEffect(() => {
    const rect = menuRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = x + rect.width > window.innerWidth ? x - rect.width : x;
    const ny = y + rect.height > window.innerHeight ? y - rect.height : y;
    setPos({ x: Math.max(4, nx), y: Math.max(4, ny) });
  }, [x, y]);

  const multi = targets.length > 1;
  const newDir = entry.isDirectory ? entry.path : parentDir(entry.path);
  const run = (fn: () => void) => () => { fn(); onClose(); };

  return (
    <div
      ref={menuRef}
      className="menu exp-ctx"
      style={{ left: pos.x, top: pos.y }}
      onClick={e => e.stopPropagation()}
      role="menu"
    >
      {multi ? (
        <div className="menu-label">{targets.length} items selected</div>
      ) : (
        <>
          {entry.isFile && (
            <button className="menu-item" onClick={run(onOpen)}>
              <File size={13} /> Open
            </button>
          )}
          <button className="menu-item" onClick={run(onReveal)}>
            <FolderOpen size={13} /> {revealLabel}
          </button>
          {entry.isFile && (
            <button className="menu-item" onClick={run(onOpenExternal)}>
              <ExternalLink size={13} /> Open with default app
            </button>
          )}
          <button className="menu-item" onClick={run(onOpenInTerminal)}>
            <Terminal size={13} /> Open in terminal
          </button>

          <div className="menu-separator" />

          <button className="menu-item" onClick={run(() => onNewFile(newDir))}>
            <FilePlus size={13} /> New file{entry.isDirectory ? ' here' : ''}
          </button>
          <button className="menu-item" onClick={run(() => onNewFolder(newDir))}>
            <FolderPlus size={13} /> New folder{entry.isDirectory ? ' here' : ''}
          </button>

          <div className="menu-separator" />

          <button className="menu-item" onClick={run(onRename)}>
            <Pencil size={13} /> Rename
            <span className="exp-ctx-key">F2</span>
          </button>
          {entry.isFile && (
            <button className="menu-item" onClick={run(onDuplicate)}>
              <Copy size={13} /> Duplicate
            </button>
          )}
        </>
      )}

      {!multi && <div className="menu-separator" />}

      <button className="menu-item" onClick={run(() => onCopyRelativePath(targets))}>
        <Link2 size={13} /> Copy relative path
        <span className="exp-ctx-key">Ctrl ⇧ C</span>
      </button>
      <button className="menu-item" onClick={run(() => onCopyPath(targets))}>
        <Clipboard size={13} /> Copy full path
        <span className="exp-ctx-key">Ctrl C</span>
      </button>

      {!multi && (
        <>
          <div className="menu-separator" />
          <button className="menu-item" onClick={run(onToggleFavorite)}>
            {isFavorite ? <StarOff size={13} /> : <Star size={13} />}
            {isFavorite ? 'Remove from favourites' : 'Add to favourites'}
          </button>
        </>
      )}

      <div className="menu-separator" />

      <button className="menu-item is-danger" onClick={run(() => onDelete(targets))}>
        <Trash2 size={13} /> {multi ? `Delete ${targets.length} items` : 'Delete'}
        <span className="exp-ctx-key">Del</span>
      </button>
    </div>
  );
};
