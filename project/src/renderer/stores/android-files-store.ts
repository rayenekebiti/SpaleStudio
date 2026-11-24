import { create } from 'zustand';
import type { AdbFileEntry, AdbStorageInfo, AdbFileError } from '../../shared/types';

export const FAVORITE_PATHS: { id: string; path: string; labelKey: string }[] = [
  { id: 'sdcard', path: '/sdcard', labelKey: 'android.files.fav.internal' },
  { id: 'download', path: '/sdcard/Download', labelKey: 'android.files.fav.download' },
  { id: 'dcim', path: '/sdcard/DCIM', labelKey: 'android.files.fav.dcim' },
  { id: 'pictures', path: '/sdcard/Pictures', labelKey: 'android.files.fav.pictures' },
  { id: 'movies', path: '/sdcard/Movies', labelKey: 'android.files.fav.movies' },
  { id: 'documents', path: '/sdcard/Documents', labelKey: 'android.files.fav.documents' },
  { id: 'music', path: '/sdcard/Music', labelKey: 'android.files.fav.music' },
  { id: 'android-data', path: '/sdcard/Android/data', labelKey: 'android.files.fav.androiddata' },
];

export interface TransferTask {
  id: string;
  kind: 'upload' | 'download' | 'delete';
  name: string;
  status: 'running' | 'done' | 'failed';
  error?: string;
}

interface State {
  selectedDeviceId: string | null;
  cwd: string;
  history: string[];
  forwardStack: string[];
  entries: AdbFileEntry[];
  loading: boolean;
  error: AdbFileError | null;
  errorMessage: string | null;
  selectedPaths: Set<string>;
  searchQuery: string;
  storageInfo: AdbStorageInfo | null;
  tasks: TransferTask[];

  selectDevice: (deviceId: string | null) => Promise<void>;
  navigateTo: (path: string) => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  goUp: () => Promise<void>;
  refresh: () => Promise<void>;
  loadStorageInfo: () => Promise<void>;
  setSelected: (paths: string[]) => void;
  toggleSelected: (path: string, additive: boolean) => void;
  clearSelection: () => void;
  setSearchQuery: (q: string) => void;
  rename: (oldPath: string, newName: string) => Promise<boolean>;
  remove: (paths: string[]) => Promise<void>;
  mkdir: (name: string) => Promise<boolean>;
  pullToLocal: (remotePath: string, localPath: string) => Promise<boolean>;
  pushFromLocal: (localPath: string) => Promise<boolean>;
  copyPathToClipboard: (path: string) => void;
  dismissTask: (id: string) => void;
}

function parentOf(p: string): string {
  if (p === '/' || p === '') return '/';
  const trimmed = p.endsWith('/') ? p.slice(0, -1) : p;
  const i = trimmed.lastIndexOf('/');
  if (i <= 0) return '/';
  return trimmed.slice(0, i);
}

function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  return dir.endsWith('/') ? dir + name : dir + '/' + name;
}

function newTaskId(): string {
  return `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export const useAndroidFilesStore = create<State>((set, get) => ({
  selectedDeviceId: null,
  cwd: '/sdcard',
  history: [],
  forwardStack: [],
  entries: [],
  loading: false,
  error: null,
  errorMessage: null,
  selectedPaths: new Set(),
  searchQuery: '',
  storageInfo: null,
  tasks: [],

  selectDevice: async (deviceId) => {
    set({
      selectedDeviceId: deviceId,
      cwd: '/sdcard',
      history: [],
      forwardStack: [],
      entries: [],
      error: null,
      errorMessage: null,
      selectedPaths: new Set(),
      searchQuery: '',
      storageInfo: null,
    });
    if (deviceId) {
      await get().refresh();
      void get().loadStorageInfo();
    }
  },

  navigateTo: async (path) => {
    const { cwd, history } = get();
    if (path === cwd) return;
    set({
      history: [...history, cwd],
      forwardStack: [],
      cwd: path,
      selectedPaths: new Set(),
      searchQuery: '',
    });
    await get().refresh();
  },

  goBack: async () => {
    const { history, forwardStack, cwd } = get();
    if (!history.length) return;
    const prev = history[history.length - 1];
    set({
      history: history.slice(0, -1),
      forwardStack: [cwd, ...forwardStack],
      cwd: prev,
      selectedPaths: new Set(),
      searchQuery: '',
    });
    await get().refresh();
  },

  goForward: async () => {
    const { history, forwardStack, cwd } = get();
    if (!forwardStack.length) return;
    const next = forwardStack[0];
    set({
      history: [...history, cwd],
      forwardStack: forwardStack.slice(1),
      cwd: next,
      selectedPaths: new Set(),
      searchQuery: '',
    });
    await get().refresh();
  },

  goUp: async () => {
    const { cwd } = get();
    const parent = parentOf(cwd);
    if (parent === cwd) return;
    await get().navigateTo(parent);
  },

  refresh: async () => {
    const { selectedDeviceId, cwd } = get();
    if (!selectedDeviceId) return;
    set({ loading: true, error: null, errorMessage: null });
    try {
      const result = await window.spalestudio.androidFilesList(selectedDeviceId, cwd);
      if (result.ok) {
        set({ entries: result.entries, loading: false });
      } else {
        set({
          entries: [],
          loading: false,
          error: result.error || 'unknown',
          errorMessage: result.errorMessage || null,
        });
      }
    } catch (e: any) {
      set({ entries: [], loading: false, error: 'unknown', errorMessage: e?.message || 'unknown' });
    }
  },

  loadStorageInfo: async () => {
    const { selectedDeviceId } = get();
    if (!selectedDeviceId) return;
    try {
      const info = await window.spalestudio.androidFilesStorage(selectedDeviceId, '/sdcard');
      set({ storageInfo: info });
    } catch { }
  },

  setSelected: (paths) => set({ selectedPaths: new Set(paths) }),

  toggleSelected: (path, additive) => {
    const next = additive ? new Set(get().selectedPaths) : new Set<string>();
    if (next.has(path)) next.delete(path);
    else next.add(path);
    set({ selectedPaths: next });
  },

  clearSelection: () => set({ selectedPaths: new Set() }),

  setSearchQuery: (q) => set({ searchQuery: q }),

  rename: async (oldPath, newName) => {
    const { selectedDeviceId } = get();
    if (!selectedDeviceId || !newName.trim()) return false;
    const dir = parentOf(oldPath);
    const toPath = joinPath(dir, newName.trim());
    const result = await window.spalestudio.androidFilesMv(selectedDeviceId, oldPath, toPath);
    if (result.ok) {
      await get().refresh();
      return true;
    }
    return false;
  },

  remove: async (paths) => {
    const { selectedDeviceId, tasks } = get();
    if (!selectedDeviceId || !paths.length) return;
    const newTasks: TransferTask[] = paths.map((p) => ({
      id: newTaskId(),
      kind: 'delete',
      name: p.split('/').pop() || p,
      status: 'running',
    }));
    set({ tasks: [...tasks, ...newTasks] });
    for (const p of paths) {
      const t = newTasks.shift();
      if (!t) break;
      const entry = get().entries.find((e) => e.path === p);
      const result = await window.spalestudio.androidFilesRm(
        selectedDeviceId,
        p,
        Boolean(entry?.isDirectory),
      );
      set({
        tasks: get().tasks.map((tt) =>
          tt.id === t.id ? { ...tt, status: result.ok ? 'done' : 'failed', error: result.errorMessage } : tt,
        ),
      });
    }
    set({ selectedPaths: new Set() });
    await get().refresh();
  },

  mkdir: async (name) => {
    const { selectedDeviceId, cwd } = get();
    if (!selectedDeviceId || !name.trim()) return false;
    const result = await window.spalestudio.androidFilesMkdir(selectedDeviceId, joinPath(cwd, name.trim()));
    if (result.ok) {
      await get().refresh();
      return true;
    }
    return false;
  },

  pullToLocal: async (remotePath, localPath) => {
    const { selectedDeviceId, tasks } = get();
    if (!selectedDeviceId) return false;
    const t: TransferTask = {
      id: newTaskId(),
      kind: 'download',
      name: remotePath.split('/').pop() || remotePath,
      status: 'running',
    };
    set({ tasks: [...tasks, t] });
    const result = await window.spalestudio.androidFilesPull(selectedDeviceId, remotePath, localPath);
    set({
      tasks: get().tasks.map((tt) =>
        tt.id === t.id ? { ...tt, status: result.ok ? 'done' : 'failed', error: result.errorMessage } : tt,
      ),
    });
    return result.ok;
  },

  pushFromLocal: async (localPath) => {
    const { selectedDeviceId, cwd, tasks } = get();
    if (!selectedDeviceId) return false;
    const name = localPath.split(/[\\/]/).pop() || 'file';
    const remotePath = joinPath(cwd, name);
    const t: TransferTask = {
      id: newTaskId(),
      kind: 'upload',
      name,
      status: 'running',
    };
    set({ tasks: [...tasks, t] });
    const result = await window.spalestudio.androidFilesPush(selectedDeviceId, localPath, remotePath);
    set({
      tasks: get().tasks.map((tt) =>
        tt.id === t.id ? { ...tt, status: result.ok ? 'done' : 'failed', error: result.errorMessage } : tt,
      ),
    });
    if (result.ok) await get().refresh();
    return result.ok;
  },

  copyPathToClipboard: (path) => {
    try { void navigator.clipboard.writeText(path); } catch { }
  },

  dismissTask: (id) => set({ tasks: get().tasks.filter((t) => t.id !== id) }),
}));
