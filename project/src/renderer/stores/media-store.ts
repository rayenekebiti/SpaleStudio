import { create } from 'zustand';
import type { MediaFile, Playlist, RepeatMode } from '../../shared/types';

const PLAYLISTS_KEY = 'spalestudio-playlists';

function generatePlaylistId(): string {
  return `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export interface MediaStore {
  currentItem: MediaFile | null;
  isPlaying: boolean;
  position: number;
  duration: number;
  volume: number;
  muted: boolean;
  repeat: RepeatMode;
  shuffle: boolean;

  queue: MediaFile[];
  queueIndex: number;

  playlists: Playlist[];
  activePlaylistId: string | null;

  play: (item?: MediaFile) => void;
  pause: () => void;
  togglePlay: () => void;
  stop: () => void;
  seek: (position: number) => void;
  setDuration: (duration: number) => void;
  setPosition: (position: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  setRepeat: (mode: RepeatMode) => void;
  toggleShuffle: () => void;

  playNext: () => void;
  playPrevious: () => void;
  addToQueue: (items: MediaFile[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  playFromQueue: (index: number) => void;
  setQueue: (items: MediaFile[], startIndex?: number) => void;

  createPlaylist: (name: string) => string;
  deletePlaylist: (id: string) => void;
  renamePlaylist: (id: string, name: string) => void;
  addToPlaylist: (playlistId: string, items: MediaFile[]) => void;
  removeFromPlaylist: (playlistId: string, index: number) => void;
  reorderPlaylist: (playlistId: string, fromIndex: number, toIndex: number) => void;
  togglePinPlaylist: (id: string) => void;
  setActivePlaylist: (id: string | null) => void;
  playPlaylist: (playlistId: string, startIndex?: number) => void;

  savePlaylists: () => void;
  loadPlaylists: () => void;
  getWorkspaceState: () => {
    currentItem: MediaFile | null;
    queue: MediaFile[];
    currentItemPath: string | null;
    queuePaths: string[];
    activePlaylistId: string | null;
    volume: number;
    muted: boolean;
    repeat: RepeatMode;
    shuffle: boolean;
    position: number;
  };
}

export const useMediaStore = create<MediaStore>((set, get) => {
  const store: MediaStore = {
    currentItem: null,
    isPlaying: false,
    position: 0,
    duration: 0,
    volume: 0.75,
    muted: false,
    repeat: 'off',
    shuffle: false,

    queue: [],
    queueIndex: -1,

    playlists: [],
    activePlaylistId: null,


    play: (item) => {
      if (item) {
        const { queue, queueIndex } = get();
        const existingIndex = queue.findIndex((q) => q.path === item.path);
        if (existingIndex >= 0) {
          set({ currentItem: item, isPlaying: true, position: 0, queueIndex: existingIndex });
        } else {
          set({ currentItem: item, isPlaying: true, position: 0, queue: [...queue, item], queueIndex: queue.length });
        }
      } else {
        if (get().currentItem) {
          set({ isPlaying: true });
        }
      }
    },

    pause: () => set({ isPlaying: false }),

    togglePlay: () => {
      const { isPlaying, currentItem } = get();
      if (currentItem) {
        set({ isPlaying: !isPlaying });
      }
    },

    stop: () => set({ isPlaying: false, position: 0 }),

    seek: (position) => set({ position }),
    setDuration: (duration) => set({ duration }),
    setPosition: (position) => set({ position }),
    setVolume: (volume) => set({ volume: Math.max(0, Math.min(1, volume)) }),
    toggleMute: () => set((s) => ({ muted: !s.muted })),
    setRepeat: (mode) => set({ repeat: mode }),
    toggleShuffle: () => set((s) => ({ shuffle: !s.shuffle })),


    playNext: () => {
      const { queue, queueIndex, repeat, shuffle } = get();
      if (queue.length === 0) return;

      if (repeat === 'one') {
        set({ position: 0, isPlaying: true });
        return;
      }

      let nextIndex: number;

      if (shuffle) {
        if (queue.length === 1) {
          nextIndex = 0;
        } else {
          do {
            nextIndex = Math.floor(Math.random() * queue.length);
          } while (nextIndex === queueIndex);
        }
      } else {
        nextIndex = queueIndex + 1;
      }

      if (nextIndex >= queue.length) {
        if (repeat === 'all') {
          nextIndex = 0;
        } else {
          set({ isPlaying: false, position: 0 });
          return;
        }
      }

      set({ queueIndex: nextIndex, currentItem: queue[nextIndex], isPlaying: true, position: 0 });
    },

    playPrevious: () => {
      const { queue, queueIndex, position } = get();
      if (queue.length === 0) return;

      if (position > 3) {
        set({ position: 0 });
        return;
      }

      const prevIndex = queueIndex <= 0 ? queue.length - 1 : queueIndex - 1;
      set({ queueIndex: prevIndex, currentItem: queue[prevIndex], isPlaying: true, position: 0 });
    },

    addToQueue: (items) => set((s) => ({ queue: [...s.queue, ...items] })),

    removeFromQueue: (index) => {
      const { queue, queueIndex } = get();
      if (index < 0 || index >= queue.length) return;

      const newQueue = queue.filter((_, i) => i !== index);
      let newIndex = queueIndex;
      if (index < queueIndex) {
        newIndex--;
      } else if (index === queueIndex) {
        if (newQueue.length === 0) {
          set({ queue: [], queueIndex: -1, currentItem: null, isPlaying: false, position: 0 });
          return;
        }
        newIndex = Math.min(queueIndex, newQueue.length - 1);
        set({ queue: newQueue, queueIndex: newIndex, currentItem: newQueue[newIndex], position: 0 });
        return;
      }
      set({ queue: newQueue, queueIndex: newIndex });
    },

    clearQueue: () => set({ queue: [], queueIndex: -1, currentItem: null, isPlaying: false, position: 0, duration: 0 }),

    playFromQueue: (index) => {
      const { queue } = get();
      if (index < 0 || index >= queue.length) return;
      set({ queueIndex: index, currentItem: queue[index], isPlaying: true, position: 0 });
    },

    setQueue: (items, startIndex = 0) => {
      if (items.length === 0) {
        get().clearQueue();
        return;
      }
      const idx = Math.max(0, Math.min(startIndex, items.length - 1));
      set({ queue: items, queueIndex: idx, currentItem: items[idx], isPlaying: true, position: 0 });
    },


    createPlaylist: (name) => {
      const id = generatePlaylistId();
      const now = Date.now();
      const playlist: Playlist = { id, name, items: [], createdAt: now, updatedAt: now, pinned: false };
      set((s) => ({ playlists: [...s.playlists, playlist] }));
      get().savePlaylists();
      return id;
    },

    deletePlaylist: (id) => {
      set((s) => ({
        playlists: s.playlists.filter((p) => p.id !== id),
        activePlaylistId: s.activePlaylistId === id ? null : s.activePlaylistId,
      }));
      get().savePlaylists();
    },

    renamePlaylist: (id, name) => {
      set((s) => ({
        playlists: s.playlists.map((p) => (p.id === id ? { ...p, name, updatedAt: Date.now() } : p)),
      }));
      get().savePlaylists();
    },

    addToPlaylist: (playlistId, items) => {
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === playlistId ? { ...p, items: [...p.items, ...items], updatedAt: Date.now() } : p,
        ),
      }));
      get().savePlaylists();
    },

    removeFromPlaylist: (playlistId, index) => {
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === playlistId
            ? { ...p, items: p.items.filter((_, i) => i !== index), updatedAt: Date.now() }
            : p,
        ),
      }));
      get().savePlaylists();
    },

    reorderPlaylist: (playlistId, fromIndex, toIndex) => {
      set((s) => ({
        playlists: s.playlists.map((p) => {
          if (p.id !== playlistId) return p;
          const items = [...p.items];
          const [moved] = items.splice(fromIndex, 1);
          items.splice(toIndex, 0, moved);
          return { ...p, items, updatedAt: Date.now() };
        }),
      }));
      get().savePlaylists();
    },

    togglePinPlaylist: (id) => {
      set((s) => ({
        playlists: s.playlists.map((p) => (p.id === id ? { ...p, pinned: !p.pinned, updatedAt: Date.now() } : p)),
      }));
      get().savePlaylists();
    },

    setActivePlaylist: (id) => set({ activePlaylistId: id }),

    playPlaylist: (playlistId, startIndex = 0) => {
      const playlist = get().playlists.find((p) => p.id === playlistId);
      if (!playlist || playlist.items.length === 0) return;
      const idx = Math.max(0, Math.min(startIndex, playlist.items.length - 1));
      set({
        queue: [...playlist.items],
        queueIndex: idx,
        currentItem: playlist.items[idx],
        isPlaying: true,
        position: 0,
        activePlaylistId: playlistId,
      });
    },


    savePlaylists: () => {
      try {
        localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(get().playlists));
      } catch {}
    },

    loadPlaylists: () => {
      try {
        const raw = localStorage.getItem(PLAYLISTS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Playlist[];
          set({ playlists: parsed });
        }
      } catch {}
    },

    getWorkspaceState: () => {
      const s = get();
      return {
        currentItem: s.currentItem,
        queue: s.queue,
        currentItemPath: s.currentItem?.path ?? null,
        queuePaths: s.queue.map((q) => q.path),
        activePlaylistId: s.activePlaylistId,
        volume: s.volume,
        muted: s.muted,
        repeat: s.repeat,
        shuffle: s.shuffle,
        position: s.position,
      };
    },
  };

  if (typeof window === 'undefined' || !window.spalestudio?.isFloatingWindow?.()) setTimeout(() => get().loadPlaylists(), 0);

  return store;
});

export function restoreMediaWorkspaceState(value: unknown): void {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const media = (item: unknown): item is MediaFile => !!item && typeof item === 'object'
    && typeof (item as MediaFile).path === 'string' && typeof (item as MediaFile).name === 'string'
    && ['audio', 'video', 'html', 'image', 'pdf', 'code'].includes((item as MediaFile).mediaType);
  const queue = Array.isArray(raw.queue) ? raw.queue.slice(0, 1000).filter(media) : [];
  const currentItem = media(raw.currentItem) ? raw.currentItem : null;
  useMediaStore.setState({ currentItem, queue, queueIndex: currentItem ? queue.findIndex(item => item.path === currentItem.path) : -1,
    isPlaying: false, duration: 0, position: typeof raw.position === 'number' && Number.isFinite(raw.position) ? Math.max(0, raw.position) : 0,
    activePlaylistId: typeof raw.activePlaylistId === 'string' ? raw.activePlaylistId : null });
}
