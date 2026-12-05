import { create } from 'zustand';
import { draftDelay } from '../../shared/draft-timing';
import { useToastStore } from './toast-store';
import { confirmUnsavedChanges } from '../components/common/UnsavedChangesDialog';
import type { FileEntry, FileReadResult } from '../../shared/types';
import { DEFAULT_IGNORED_NAMES } from '../../shared/explorer-ignore';
import { useRightPanelStore } from '../components/right-panel/right-panel-store';
import { invalidateRightPanelCloseApproval } from '../lib/right-panel-owners';
const openingFiles = new Map<string, Promise<void>>();
const fileOpenVersions = new Map<string, number>();
const mutatingPaths = new Set<string>();
const pathWithin = (parent: string, path: string) => fileKey(path) === fileKey(parent)
  || fileKey(path).startsWith(fileKey(parent).replace(/\/+$/, '') + '/');
const isMutating = (path: string) => [...mutatingPaths].some(parent => pathWithin(parent, path));

const fileKey = (path: string) => path.replace(/\\/g, '/').toLowerCase();
export interface OpenFile {
  path: string;
  name: string;
  extension: string;
  content: string;
  originalContent: string;
  encoding: string;
  size: number;
  modifiedAt: number;
  isBinary: boolean;
  isDirty: boolean;
  isReadOnly: boolean;
  loadedAt?: number;
  isSaving?: boolean;
  isPreview?: boolean;
  scrollTop?: number;
  cursorLine?: number;
  cursorCol?: number;
}

export interface FileTreeNode {
  entry: FileEntry;
  isExpanded: boolean;
  children: FileTreeNode[] | null;
  isLoading: boolean;
}

interface FileExplorerState {
  rootPath: string | null;
  tree: FileTreeNode[];
  expandedPaths: Set<string>;
  selectedPath: string | null;
  searchQuery: string;
  searchResults: FileEntry[];
  isSearching: boolean;
  showHidden: boolean;
  showIgnored: boolean;
  favorites: string[];
  recentFiles: string[];
  treeWatchId: string | null;

  openFiles: OpenFile[];
  activeFilePath: string | null;
  closedTabs: string[];

  cursorPosition: { line: number; col: number } | null;

  setRootPath: (path: string, opts?: { isCurrent?: () => boolean; syncEditor?: boolean }) => Promise<void>;
  loadDirectory: (dirPath: string) => Promise<FileEntry[]>;
  readDir: (dirPath: string, root?: string) => Promise<FileEntry[]>;
  reloadDirectory: (dirPath: string) => Promise<void>;
  setTreeWatchWanted: (wanted: boolean) => void;
  toggleExpand: (dirPath: string) => Promise<void>;
  collapseAll: () => void;
  selectFile: (path: string | null) => void;
  openFile: (filePath: string, opts?: { preview?: boolean; background?: boolean; workspaceKey?: string; rootPath?: string | null }) => Promise<void>;
  promotePreview: (filePath: string) => void;
  closeFile: (filePath: string, opts?: { silent?: boolean }) => void;
  requestCloseFile: (filePath: string) => Promise<boolean>;
  closeAllFiles: () => void;
  closeOtherFiles: (keepPath: string) => void;
  moveOpenFile: (path: string, toIndex: number) => void;
  setActiveFile: (path: string) => void;
  updateFileContent: (path: string, content: string) => void;
  saveFile: (path: string) => Promise<boolean>;
  saveFileAs: (path: string) => Promise<boolean>;
  refreshDirectory: (dirPath?: string) => Promise<void>;
  searchFiles: (query: string) => Promise<void>;
  clearSearch: () => void;
  toggleHidden: () => void;
  toggleShowIgnored: () => void;
  addFavorite: (path: string) => void;
  removeFavorite: (path: string) => void;
  addRecentFile: (path: string) => void;
  setCursorPosition: (line: number, col: number) => void;
  reopenClosedTab: () => void;
  markFileClean: (path: string) => void;
  updateFileMeta: (path: string, meta: Partial<OpenFile>) => void;
  beginFileMutation: (path: string) => () => void;
  hasUnsavedFiles: () => boolean;
  getOpenFile: (path: string) => OpenFile | undefined;
  restoreSession: (isCurrent?: () => boolean) => Promise<void>;
  restoreWorkspace: (rootPath: string, expandedPaths: string[], showHidden: boolean) => Promise<void>;
}

function buildTreeNodes(entries: FileEntry[]): FileTreeNode[] {
  return entries.map(entry => ({
    entry,
    isExpanded: false,
    children: entry.isDirectory ? null : undefined as any,
    isLoading: false,
  }));
}

function findTreeNode(tree: FileTreeNode[], targetPath: string): FileTreeNode | null {
  for (const node of tree) {
    if (node.entry.path === targetPath) return node;
    if (node.children) {
      const hit = findTreeNode(node.children, targetPath);
      if (hit) return hit;
    }
  }
  return null;
}

function updateTreeNode(
  tree: FileTreeNode[],
  targetPath: string,
  updater: (node: FileTreeNode) => FileTreeNode
): FileTreeNode[] {
  return tree.map(node => {
    if (node.entry.path === targetPath) {
      return updater(node);
    }
    if (node.children) {
      return { ...node, children: updateTreeNode(node.children, targetPath, updater) };
    }
    return node;
  });
}


const STORAGE_KEY = 'spale_explorer_session';

interface ExplorerSession {
  rootPath: string | null;
  expandedPaths: string[];
  showHidden: boolean;
  showIgnored?: boolean;
}

function saveExplorerSession(state: { rootPath: string | null; expandedPaths: Set<string>; showHidden: boolean; showIgnored?: boolean }) {
  try {
    const data: ExplorerSession = {
      rootPath: state.rootPath,
      expandedPaths: Array.from(state.expandedPaths),
      showHidden: state.showHidden,
      showIgnored: state.showIgnored ?? useFileExplorerStore.getState().showIgnored,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch { }
}

function loadExplorerSession(): ExplorerSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as ExplorerSession;
  } catch {
    return null;
  }
}

function loadPersistedPaths(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((p): p is string => typeof p === 'string');
    }
  } catch { }
  try { localStorage.removeItem(key); } catch { }
  return [];
}


const savedSession = loadExplorerSession();

const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
const draftFirstDirtyAt = new Map<string, number>();

function writeDraft(path: string): void {
  draftTimers.delete(path);
  draftFirstDirtyAt.delete(path);
  const file = useFileExplorerStore.getState().openFiles.find((f) => f.path === path);
  if (!file || !file.isDirty) return;
  void window.spalestudio.editorSaveDraft?.(path, file.content, file.modifiedAt ?? null)
    .catch(() => { });
}

function scheduleDraft(path: string): void {
  const now = Date.now();
  const since = draftFirstDirtyAt.get(path);
  if (since === undefined) draftFirstDirtyAt.set(path, now);

  const existing = draftTimers.get(path);
  if (existing) clearTimeout(existing);

  const elapsed = since === undefined ? 0 : now - since;
  const wait = draftDelay(elapsed);
  draftTimers.set(path, setTimeout(() => writeDraft(path), wait));
}

function cancelDraft(path: string): void {
  const t = draftTimers.get(path);
  if (t) clearTimeout(t);
  draftTimers.delete(path);
  draftFirstDirtyAt.delete(path);
}

let explorerEpoch = 0;
let rootRequest = 0;
let searchRequest = 0;

export async function clearProjectExplorerResources(): Promise<void> {
  explorerEpoch++; rootRequest++; searchRequest++;
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  for (const timer of draftTimers.values()) clearTimeout(timer);
  draftTimers.clear(); draftFirstDirtyAt.clear();
  const files = useFileExplorerStore.getState().openFiles;
  useFileExplorerStore.setState({ rootPath: null, tree: [], expandedPaths: new Set(), selectedPath: null,
    openFiles: [], activeFilePath: null, closedTabs: [], cursorPosition: null,
    searchQuery: '', searchResults: [], isSearching: false });
  const unwatches = Promise.allSettled(files.map(file => Promise.resolve().then(() => window.spalestudio.fsUnwatchFile(file.path))));
  await stopTreeWatch();
  await watchStarting?.catch(() => undefined);
  await stopTreeWatch();
  const failed = (await unwatches).find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

export const useFileExplorerStore = create<FileExplorerState>((set, get) => ({
  rootPath: null,
  tree: [],
  expandedPaths: new Set(),
  selectedPath: null,
  searchQuery: '',
  searchResults: [],
  isSearching: false,
  showHidden: savedSession?.showHidden ?? false,
  showIgnored: savedSession?.showIgnored ?? false,
  favorites: loadPersistedPaths('spale_file_favorites'),
  recentFiles: loadPersistedPaths('spale_recent_files'),
  treeWatchId: null,
  openFiles: [],
  activeFilePath: null,
  closedTabs: [],
  cursorPosition: null,

  readDir: async (dirPath: string, root?: string) => {
    const { showHidden, showIgnored, rootPath } = get();
    return window.spalestudio.fsReadDirectory(dirPath, {
      showHidden,
      showIgnored,
      ignored: [...DEFAULT_IGNORED_NAMES],
      root: root ?? rootPath ?? dirPath,
    });
  },

  setRootPath: async (rootPath: string, opts) => {
    const epoch = explorerEpoch, request = ++rootRequest;
    searchRequest++;
    const owner = useRightPanelStore.getState().workspaceId;
    const current = () => epoch === explorerEpoch && request === rootRequest && (opts?.isCurrent?.() ?? true);
    try {
      const entries = await get().readDir(rootPath, rootPath);
      if (!current()) return;
      const { showHidden } = get();
      set({
        rootPath,
        tree: buildTreeNodes(entries),
        expandedPaths: new Set(),
        selectedPath: null, searchQuery: '', searchResults: [], isSearching: false,
      });
      if (opts?.syncEditor !== false) useRightPanelStore.getState().setEditorRootPath(rootPath, owner);
      saveExplorerSession({ rootPath, expandedPaths: new Set(), showHidden });
      restartTreeWatch();

      if (savedSession && savedSession.rootPath === rootPath && savedSession.expandedPaths.length > 0) {
        const pathsToExpand = [...savedSession.expandedPaths];
        pathsToExpand.sort((a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length);
        for (const dirPath of pathsToExpand) {
          try {
            await get().toggleExpand(dirPath);
            if (!current()) return;
          } catch { }
        }
      }
    } catch (err) {
      console.error('[FileExplorer] setRootPath error:', err);
    }
  },

  loadDirectory: async (dirPath: string) => {
    try {
      return await get().readDir(dirPath);
    } catch {
      return [];
    }
  },

  reloadDirectory: async (dirPath: string) => {
    const epoch = explorerEpoch, root = get().rootPath, generation = rootRequest;
    const current = () => epoch === explorerEpoch && generation === rootRequest && get().rootPath === root;
    const { rootPath } = get();
    if (!rootPath) return;
    const isRoot = dirPath === rootPath;
    if (!isRoot) {
      const node = findTreeNode(get().tree, dirPath);
      if (!node || node.children === null) return;
    }
    let entries: FileEntry[];
    try {
      entries = await get().readDir(dirPath);
      if (!current()) return;
    } catch {
      return;
    }
    const fresh = buildTreeNodes(entries);
    if (isRoot) {
      set(state => ({ tree: mergeChildren(state.tree, fresh) }));
    } else {
      set(state => ({
        tree: updateTreeNode(state.tree, dirPath, node => ({
          ...node,
          isLoading: false,
          children: mergeChildren(node.children ?? [], fresh),
        })),
      }));
    }
    const { expandedPaths, showHidden, tree } = get();
    const alive = new Set([...expandedPaths].filter(p => findTreeNode(tree, p) !== null));
    if (alive.size !== expandedPaths.size) {
      set({ expandedPaths: alive });
      saveExplorerSession({ rootPath, expandedPaths: alive, showHidden });
    }
  },

  setTreeWatchWanted: (wanted: boolean) => {
    treeWatchWanted = wanted;
    restartTreeWatch();
  },

  toggleExpand: async (dirPath: string) => {
    const epoch = explorerEpoch, root = get().rootPath, generation = rootRequest;
    const current = () => epoch === explorerEpoch && generation === rootRequest && get().rootPath === root;
    const { expandedPaths, tree, showHidden, rootPath } = get();
    const newExpanded = new Set(expandedPaths);

    if (newExpanded.has(dirPath)) {
      newExpanded.delete(dirPath);
      set({
        expandedPaths: newExpanded,
        tree: updateTreeNode(tree, dirPath, node => ({
          ...node,
          isExpanded: false,
        })),
      });
      saveExplorerSession({ rootPath, expandedPaths: newExpanded, showHidden });
    } else {
      newExpanded.add(dirPath);
      set({
        tree: updateTreeNode(tree, dirPath, node => ({ ...node, isExpanded: true })),
      });
      let slow: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        slow = null;
        if (!current()) return;
        set(state => ({
          tree: updateTreeNode(state.tree, dirPath, node => (
            node.isExpanded ? { ...node, isLoading: true } : node
          )),
        }));
      }, 200);

      let entries: FileEntry[] = [];
      let refusal: string | null = null;
      try {
        entries = await get().readDir(dirPath);
      } catch (err) {
        refusal = err instanceof Error ? err.message : String(err);
      }
      if (slow) { clearTimeout(slow); slow = null; }
      if (!current()) return;

      if (refusal !== null) {
        newExpanded.delete(dirPath);
        set(state => ({
          expandedPaths: newExpanded,
          tree: updateTreeNode(state.tree, dirPath, node => ({ ...node, isExpanded: false, isLoading: false })),
        }));
        const name = dirPath.split(/[\\/]/).filter(Boolean).pop() || dirPath;
        useToastStore.getState().addToast('error', `Could not read ${name} — ${refusal}`);
        return;
      }

      set(state => ({
        expandedPaths: newExpanded,
        tree: updateTreeNode(state.tree, dirPath, node => ({
          ...node,
          isExpanded: true,
          isLoading: false,
          children: node.children ? mergeChildren(node.children, buildTreeNodes(entries)) : buildTreeNodes(entries),
        })),
      }));
      saveExplorerSession({ rootPath, expandedPaths: newExpanded, showHidden });
    }
  },

  collapseAll: () => {
    const { rootPath, showHidden, tree } = get();
    const collapse = (nodes: FileTreeNode[]): FileTreeNode[] =>
      nodes.map(node =>
        node.entry.isDirectory
          ? { ...node, isExpanded: false, isLoading: false, children: node.children ? collapse(node.children) : node.children }
          : node
      );
    set({ expandedPaths: new Set(), tree: collapse(tree) });
    saveExplorerSession({ rootPath, expandedPaths: new Set(), showHidden });
  },

  selectFile: (path: string | null) => {
    set({ selectedPath: path });
  },

  openFile: async (filePath: string, opts?: { preview?: boolean; background?: boolean; workspaceKey?: string; rootPath?: string | null }) => {
    if (isMutating(filePath)) {
      if (!opts?.background) useToastStore.getState().addToast('info', 'Wait for the file operation to finish, then open this file again.');
      return;
    }
    const epoch = explorerEpoch;
    const version = fileOpenVersions.get(fileKey(filePath)) ?? 0;
    const current = () => epoch === explorerEpoch && version === (fileOpenVersions.get(fileKey(filePath)) ?? 0);
    const { openFiles, addRecentFile } = get();
    const preview = !!opts?.preview;
    const panel = useRightPanelStore.getState();
    const owner = opts?.workspaceKey ?? panel.workspaceId;
    if (!opts?.background) {
      panel.openEditorFile(filePath, opts?.rootPath ?? get().rootPath ?? filePath.replace(/[\\/][^\\/]*$/, ''), owner);
      panel.setView('editor', owner);
      if (panel.workspaceId === owner) panel.setCollapsed(false);
    }
    const select = (path: string) => {
      const live = useRightPanelStore.getState();
      if (!opts?.background && live.workspaceId === owner && fileKey(live.states[owner]?.editorOpenFile ?? '') === fileKey(filePath)) {
        set({ activeFilePath: path });
      }
    };

    const sameFile = (a: string, b: string) =>
      a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

    const existing = openFiles.find(f => sameFile(f.path, filePath));
    if (existing) {
      if (existing.isPreview && !preview) get().promotePreview(existing.path);
      if (!opts?.background && existing.path !== filePath) panel.replaceEditorTabPath(filePath, existing.path, owner);
      select(existing.path);
      return;
    }
    const key = fileKey(filePath);
    const pendingKey = `${epoch}:${version}:${key}`;
    const pending = openingFiles.get(pendingKey);
    if (pending) { await pending; const loaded = get().openFiles.find(f => fileKey(f.path) === key); if (loaded) select(loaded.path); return; }

    if (preview && !opts?.background) {
      const previous = openFiles.find(f => f.isPreview && !f.isDirty && panel.states[owner]?.editorTabs.includes(f.path));
      if (previous && previous.path !== filePath) {
        panel.closeEditorTab(previous.path, owner);
        if (!Object.values(useRightPanelStore.getState().states).some(state => state.editorTabs.includes(previous.path))) get().closeFile(previous.path, { silent: true });
      }
    }

    const loading = (async () => { try {
      const ext = filePath.split('.').pop()?.toLowerCase() || '';
      const name = filePath.split(/[/\\]/).pop() || filePath;
      const stat = await window.spalestudio.fsStat(filePath);
      if (!current()) return;

      const mediaExts = new Set(['mp4','webm','mov','mkv','avi','ogv','mp3','wav','ogg','m4a','flac','aac']);
      const isMedia = mediaExts.has(ext);

      let content = '';
      let originalContent = '';
      let encoding = 'utf-8';
      let size = stat.size;
      let modifiedAt = stat.modifiedAt;
      let isBinary = isMedia;

      if (!isMedia) {
        const result: FileReadResult = await window.spalestudio.fsReadFile(filePath);
        if (!current()) return;
        content = result.content;
        originalContent = result.content;
        encoding = result.encoding;
        size = result.size;
        modifiedAt = result.modifiedAt;
        isBinary = result.isBinary;
      }

      let recovered = false;
      if (!isMedia) {
        try {
          const draft = await window.spalestudio.editorLoadDraft?.(filePath);
          if (!current()) return;
          if (draft && draft.content !== content) {
            if (draft.baseModifiedAt === null || draft.baseModifiedAt === modifiedAt) {
              content = draft.content;
              recovered = true;
            } else {
              void window.spalestudio.editorDropDraft?.(filePath).catch(() => { });
            }
          }
        } catch { }
      }
      if (recovered) {
        useToastStore.getState().addToast(
          'info',
          `Restored unsaved changes in ${name}`,
        );
      }

      const newFile: OpenFile = {
        path: filePath,
        name,
        extension: ext,
        content,
        originalContent,
        encoding,
        size,
        modifiedAt,
        isBinary,
        isDirty: content !== originalContent,
        isReadOnly: stat.isReadOnly || isMedia,
        isPreview: preview || undefined,
        loadedAt: Date.now(),
      };

      set(state => ({
        openFiles: [...state.openFiles, newFile],
      }));
      select(filePath);
      addRecentFile(filePath);

      window.spalestudio.fsWatchFile(filePath);
    } catch (err) {
      console.error('[FileExplorer] openFile error:', err);
    } })();
    openingFiles.set(pendingKey, loading);
    try { await loading; } finally { if (openingFiles.get(pendingKey) === loading) openingFiles.delete(pendingKey); }
  },

  requestCloseFile: async (filePath: string) => {
    const file = get().openFiles.find(f => f.path === filePath);
    if (!file?.isDirty) {
      get().closeFile(filePath);
      return true;
    }

    const choice = await confirmUnsavedChanges({
      title: `Save changes to ${file.name}?`,
      message: 'Closing this file without saving discards your edits. Reopening it reloads the last saved version from disk.',
      saveLabel: 'Save and close',
      discardLabel: 'Discard changes',
    });

    if (choice === 'cancel') return false;
    if (choice === 'save' && !(await get().saveFile(filePath))) return false;

    get().closeFile(filePath);
    return true;
  },

  closeFile: (filePath: string, opts?: { silent?: boolean }) => {
    fileOpenVersions.set(fileKey(filePath), (fileOpenVersions.get(fileKey(filePath)) ?? 0) + 1);
    const panel = useRightPanelStore.getState();
    for (const [owner, state] of Object.entries(panel.states)) {
      if (state.editorTabs.includes(filePath)) panel.closeEditorTab(filePath, owner);
    }
    cancelDraft(filePath);
    void window.spalestudio.editorDropDraft?.(filePath).catch(() => { });
    set(state => {
      const idx = state.openFiles.findIndex(f => f.path === filePath);
      const newOpen = state.openFiles.filter(f => f.path !== filePath);
      const newClosed = opts?.silent ? state.closedTabs : [filePath, ...state.closedTabs.slice(0, 9)];
      let newActive = state.activeFilePath;

      if (state.activeFilePath === filePath) {
        if (newOpen.length > 0) {
          const newIdx = Math.min(idx, newOpen.length - 1);
          newActive = newOpen[newIdx].path;
        } else {
          newActive = null;
        }
      }

      window.spalestudio.fsUnwatchFile(filePath);

      return {
        openFiles: newOpen,
        activeFilePath: newActive,
        closedTabs: newClosed,
      };
    });
  },

  closeAllFiles: () => {
    const { openFiles } = get();
    openFiles.forEach(f => window.spalestudio.fsUnwatchFile(f.path));
    set({ openFiles: [], activeFilePath: null });
  },

  closeOtherFiles: (keepPath: string) => {
    const { openFiles } = get();
    openFiles.forEach(f => {
      if (f.path !== keepPath) window.spalestudio.fsUnwatchFile(f.path);
    });
    set(state => ({
      openFiles: state.openFiles.filter(f => f.path === keepPath),
      activeFilePath: keepPath,
    }));
  },

  moveOpenFile: (path: string, toIndex: number) => {
    const files = get().openFiles;
    const from = files.findIndex(f => f.path === path);
    if (from === -1) return;
    const to = Math.max(0, Math.min(toIndex, files.length - 1));
    if (from === to) return;
    const next = files.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    set({ openFiles: next });
  },

  setActiveFile: (path: string) => {
    set({ activeFilePath: path });
    const panel = useRightPanelStore.getState();
    panel.openEditorFile(path, get().rootPath ?? path.replace(/[\\/][^\\/]*$/, ''));
    panel.setView('editor');
    panel.setCollapsed(false);
  },

  updateFileContent: (path: string, content: string) => {
    for (const [owner, panel] of Object.entries(useRightPanelStore.getState().states)) {
      if (panel.editorTabs.includes(path)) invalidateRightPanelCloseApproval(owner);
    }
    set(state => ({
      openFiles: state.openFiles.map(f =>
        f.path === path
          ? { ...f, content, isDirty: content !== f.originalContent, isPreview: f.isPreview && content === f.originalContent ? true : undefined }
          : f
      ),
    }));
    scheduleDraft(path);
  },

  saveFile: async (filePath: string) => {
    const { openFiles } = get();
    const file = openFiles.find(f => f.path === filePath);
    if (!file) return false;
    if (file.isReadOnly || file.isSaving || isMutating(filePath)) return false;
    get().updateFileMeta(filePath, { isSaving: true });

    const written = file.content;

    try {
      const result = await window.spalestudio.fsWriteFile(filePath, written);
      if (!result?.success) {
        const reason = result?.error;
        useToastStore.getState().addToast(
          'error',
          `Failed to save ${file.name}${reason ? `: ${reason}` : ''}`
        );
        return false;
      }
      cancelDraft(filePath);
      void window.spalestudio.editorDropDraft?.(filePath).catch(() => { });
      set(state => ({
        openFiles: state.openFiles.map(f =>
          f.path === filePath
            ? {
                ...f,
                originalContent: written,
                isDirty: f.content !== written,
                modifiedAt: Date.now(),
              }
            : f
        ),
      }));
      return true;
    } catch (err) {
      console.error('[FileExplorer] saveFile error:', err);
      const reason = err instanceof Error ? err.message : String(err);
      useToastStore.getState().addToast('error', `Failed to save ${file.name}: ${reason}`);
      return false;
    } finally {
      get().updateFileMeta(filePath, { isSaving: false });
    }
  },

  saveFileAs: async (_path: string) => {
    return get().saveFile(_path);
  },

  refreshDirectory: async (dirPath?: string) => {
    const epoch = explorerEpoch, root = get().rootPath, generation = rootRequest;
    const current = () => epoch === explorerEpoch && generation === rootRequest && get().rootPath === root;
    const { rootPath, expandedPaths, showHidden } = get();
    const targetPath = dirPath || rootPath;
    if (!targetPath) return;

    if (targetPath === rootPath) {
      const entries = await get().readDir(targetPath);
      if (!current()) return;
      set({ tree: buildTreeNodes(entries) });

      const ordered = [...expandedPaths].sort(
        (a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length
      );
      const alive = new Set<string>();
      for (const expanded of ordered) {
        if (!findTreeNode(get().tree, expanded)) continue;
        let childEntries: FileEntry[] = [];
        try { childEntries = await get().readDir(expanded); } catch { }
        if (!current()) return;
        alive.add(expanded);
        set(state => ({
          tree: updateTreeNode(state.tree, expanded, node => ({
            ...node,
            isExpanded: true,
            isLoading: false,
            children: buildTreeNodes(childEntries),
          })),
        }));
      }
      if (alive.size !== expandedPaths.size) {
        set({ expandedPaths: alive });
        saveExplorerSession({ rootPath, expandedPaths: alive, showHidden });
      }
    }
  },

  searchFiles: async (query: string) => {
    const epoch = explorerEpoch, root = get().rootPath, request = ++searchRequest, generation = rootRequest;
    const current = () => epoch === explorerEpoch && generation === rootRequest && get().rootPath === root && request === searchRequest;
    const { rootPath } = get();
    if (!rootPath || !query.trim()) {
      set({ searchResults: [], searchQuery: query, isSearching: false });
      return;
    }
    set({ searchQuery: query, isSearching: true });
    try {
      const results = await window.spalestudio.fsSearch(rootPath, query);
      if (!current()) return;
      set({ searchResults: results, isSearching: false });
    } catch {
      if (!current()) return;
      set({ searchResults: [], isSearching: false });
    }
  },

  clearSearch: () => {
    searchRequest++;
    set({ searchQuery: '', searchResults: [], isSearching: false });
  },

  toggleHidden: () => {
    const newShowHidden = !get().showHidden;
    set({ showHidden: newShowHidden });
    const { rootPath, expandedPaths } = get();
    saveExplorerSession({ rootPath, expandedPaths, showHidden: newShowHidden });
    get().refreshDirectory();
  },

  toggleShowIgnored: () => {
    const showIgnored = !get().showIgnored;
    set({ showIgnored });
    const { rootPath, expandedPaths, showHidden } = get();
    saveExplorerSession({ rootPath, expandedPaths, showHidden, showIgnored });
    get().refreshDirectory();
  },

  addFavorite: (path: string) => {
    set(state => {
      const favs = [...new Set([...state.favorites, path])];
      localStorage.setItem('spale_file_favorites', JSON.stringify(favs));
      return { favorites: favs };
    });
  },

  removeFavorite: (path: string) => {
    set(state => {
      const favs = state.favorites.filter(f => f !== path);
      localStorage.setItem('spale_file_favorites', JSON.stringify(favs));
      return { favorites: favs };
    });
  },

  addRecentFile: (path: string) => {
    set(state => {
      const recent = [path, ...state.recentFiles.filter(f => f !== path)].slice(0, 20);
      localStorage.setItem('spale_recent_files', JSON.stringify(recent));
      return { recentFiles: recent };
    });
  },

  setCursorPosition: (line: number, col: number) => {
    set({ cursorPosition: { line, col } });
  },

  promotePreview: (filePath: string) => {
    if (!get().openFiles.some(f => f.path === filePath && f.isPreview)) return;
    set(state => ({
      openFiles: state.openFiles.map(f => (f.path === filePath ? { ...f, isPreview: undefined } : f)),
    }));
  },

  reopenClosedTab: () => {
    const { closedTabs, openFile } = get();
    if (closedTabs.length > 0) {
      const path = closedTabs[0];
      set(state => ({ closedTabs: state.closedTabs.slice(1) }));
      openFile(path);
    }
  },

  markFileClean: (path: string) => {
    set(state => ({
      openFiles: state.openFiles.map(f =>
        f.path === path ? { ...f, isDirty: false, originalContent: f.content } : f
      ),
    }));
  },

  beginFileMutation: (path: string) => {
    const busy = get().openFiles.some(file => pathWithin(path, file.path) && file.isSaving)
      || [...openingFiles.keys()].some(key => {
        const filePath = key.slice(key.indexOf(':', key.indexOf(':') + 1) + 1);
        return pathWithin(path, filePath);
      })
      || [...mutatingPaths].some(other => pathWithin(path, other) || pathWithin(other, path));
    if (busy) throw new Error('Wait for the open file to finish loading, saving or moving, then try again.');
    mutatingPaths.add(path);
    return () => { mutatingPaths.delete(path); };
  },

  updateFileMeta: (path: string, meta: Partial<OpenFile>) => {
    const next = meta.path;
    const moving = !!next && next !== path && get().openFiles.some(file => file.path === path);
    if (moving) {
      fileOpenVersions.set(fileKey(path), (fileOpenVersions.get(fileKey(path)) ?? 0) + 1);
      cancelDraft(path);
      void window.spalestudio.editorDropDraft?.(path).catch(() => {});
      window.spalestudio.fsUnwatchFile(path);
      window.spalestudio.fsWatchFile(next!);
    }
    set(state => ({
      ...(moving ? {
        activeFilePath: state.activeFilePath === path ? next! : state.activeFilePath,
        recentFiles: state.recentFiles.map(value => value === path ? next! : value),
        favorites: state.favorites.map(value => value === path ? next! : value),
      } : {}),
      openFiles: state.openFiles.map(f =>
        f.path === path ? { ...f, ...meta } : f
      ),
    }));
    if (moving) {
      localStorage.setItem('spale_recent_files', JSON.stringify(get().recentFiles));
      localStorage.setItem('spale_file_favorites', JSON.stringify(get().favorites));
      if (get().getOpenFile(next!)?.isDirty) scheduleDraft(next!);
    }
  },

  hasUnsavedFiles: () => {
    return get().openFiles.some(f => f.isDirty);
  },

  getOpenFile: (path: string) => {
    return get().openFiles.find(f => f.path === path);
  },

  restoreSession: async (isCurrent) => {
    const epoch = explorerEpoch, request = ++rootRequest;
    const current = () => epoch === explorerEpoch && request === rootRequest && (isCurrent?.() ?? true);
    const session = loadExplorerSession();
    if (!session || !session.rootPath) return;

    try {
      const entries = await get().readDir(session.rootPath, session.rootPath);
      if (!current()) return;
      set({
        rootPath: session.rootPath,
        tree: buildTreeNodes(entries),
        expandedPaths: new Set(),
        selectedPath: null,
      });
      restartTreeWatch();

      if (session.expandedPaths.length > 0) {
        const pathsToExpand = [...session.expandedPaths];
        pathsToExpand.sort((a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length);
        for (const dirPath of pathsToExpand) {
          try {
            await get().toggleExpand(dirPath);
            if (!current()) return;
          } catch { }
        }
      }
    } catch (err) {
      console.error('[FileExplorer] restoreSession error:', err);
    }
  },

  restoreWorkspace: async (rootPath: string, expandedPaths: string[], showHidden: boolean) => {
    const epoch = explorerEpoch, request = ++rootRequest;
    const current = () => epoch === explorerEpoch && request === rootRequest;
    try {
      set({ showHidden });
      const entries = await get().readDir(rootPath, rootPath);
      if (!current()) return;
      set({
        rootPath,
        tree: buildTreeNodes(entries),
        expandedPaths: new Set(),
        selectedPath: null,
      });
      restartTreeWatch();

      if (expandedPaths.length > 0) {
        const sorted = [...expandedPaths].sort(
          (a, b) => a.split(/[/\\]/).length - b.split(/[/\\]/).length
        );
        for (const dirPath of sorted) {
          try { await get().toggleExpand(dirPath); } catch { }
          if (!current()) return;
        }
      }

      saveExplorerSession({ rootPath, expandedPaths: new Set(expandedPaths), showHidden });
    } catch (err) {
      console.error('[FileExplorer] restoreWorkspace error:', err);
    }
  },
}));


function mergeChildren(existing: FileTreeNode[], fresh: FileTreeNode[]): FileTreeNode[] {
  if (existing.length === 0) return fresh;
  const byPath = new Map(existing.map(n => [n.entry.path, n]));
  return fresh.map(node => {
    const old = byPath.get(node.entry.path);
    if (!old || old.entry.isDirectory !== node.entry.isDirectory) return node;
    return { ...old, entry: node.entry };
  });
}


let treeWatchWanted = false;
let watchedRoot: string | null = null;
let watchStarting: Promise<void> | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let lastDirsKey = '';

function loadedDirs(): string[] {
  const { rootPath, tree } = useFileExplorerStore.getState();
  if (!rootPath) return [];
  const out: string[] = [rootPath];
  const walk = (nodes: FileTreeNode[]) => {
    for (const n of nodes) {
      if (n.entry.isDirectory && n.children) {
        out.push(n.entry.path);
        walk(n.children);
      }
    }
  };
  walk(tree);
  return out;
}

function syncWatchDirs(): void {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    const id = useFileExplorerStore.getState().treeWatchId;
    if (!id) return;
    const dirs = loadedDirs();
    const key = dirs.join('\n');
    if (key === lastDirsKey) return;
    lastDirsKey = key;
    void window.spalestudio.fsWatchTreeDirs?.(id, dirs).catch(() => { });
  }, 200);
}

async function stopTreeWatch(): Promise<void> {
  const id = useFileExplorerStore.getState().treeWatchId;
  watchedRoot = null;
  lastDirsKey = '';
  if (!id) return;
  useFileExplorerStore.setState({ treeWatchId: null });
  try { await window.spalestudio.fsUnwatchTree?.(id); } catch { }
}

async function startTreeWatch(): Promise<void> {
  const { rootPath } = useFileExplorerStore.getState();
  if (!rootPath || typeof window.spalestudio?.fsWatchTree !== 'function') return;
  try {
    const res = await window.spalestudio.fsWatchTree(rootPath);
    if (!res?.watchId) return;
    if (useFileExplorerStore.getState().rootPath !== rootPath || !treeWatchWanted) {
      try { await window.spalestudio.fsUnwatchTree?.(res.watchId); } catch { }
      return;
    }
    watchedRoot = rootPath;
    useFileExplorerStore.setState({ treeWatchId: res.watchId });
    syncWatchDirs();
  } catch (err) {
    console.warn('[FileExplorer] tree watch unavailable:', err);
  }
}

function restartTreeWatch(): void {
  const { rootPath } = useFileExplorerStore.getState();
  if (treeWatchWanted && rootPath && watchedRoot === rootPath && useFileExplorerStore.getState().treeWatchId) {
    syncWatchDirs();
    return;
  }
  const run = async () => {
    await stopTreeWatch();
    if (treeWatchWanted && useFileExplorerStore.getState().rootPath) await startTreeWatch();
  };
  watchStarting = (watchStarting ?? Promise.resolve()).then(run, run);
}

useFileExplorerStore.subscribe((state, prev) => {
  if (state.tree !== prev.tree && state.treeWatchId) syncWatchDirs();
});

if (typeof window !== 'undefined' && typeof window.spalestudio?.onFsTreeChange === 'function') {
  window.spalestudio.onFsTreeChange(({ watchId, dir }) => {
    if (!watchId || watchId !== useFileExplorerStore.getState().treeWatchId) return;
    void useFileExplorerStore.getState().reloadDirectory(dir);
  });
}
