import { create } from 'zustand';
import type { HistoryEntry, HistorySource } from '../../shared/types';

export type HistoryFilter = 'all' | 'pinned' | 'terminal' | 'agent';
export type HistoryGroup = { label: string; entries: HistoryEntry[] };

interface HistoryStore {
  entries: HistoryEntry[];
  isLoading: boolean;
  searchQuery: string;
  filter: HistoryFilter;
  showClearConfirm: boolean;
  snippetSaveEntry: HistoryEntry | null;

  load: () => Promise<void>;
  addEntry: (entry: Omit<HistoryEntry, 'id'>) => Promise<void>;
  deleteEntry: (id: number) => Promise<void>;
  togglePin: (id: number) => Promise<void>;
  clearHistory: () => Promise<void>;
  search: (query: string) => Promise<void>;
  setSearchQuery: (query: string) => void;
  setFilter: (filter: HistoryFilter) => void;
  setShowClearConfirm: (show: boolean) => void;
  setSnippetSaveEntry: (entry: HistoryEntry | null) => void;
  getFiltered: () => HistoryEntry[];
  getGrouped: () => HistoryGroup[];
}

function getDateGroup(timestamp: number): string {
  const now = new Date();
  const date = new Date(timestamp);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 86400000);

  if (date >= today) return 'Today';
  if (date >= yesterday) return 'Yesterday';
  return 'Older';
}

export const useHistoryStore = create<HistoryStore>((set, get) => ({
  entries: [],
  isLoading: false,
  searchQuery: '',
  filter: 'all',
  showClearConfirm: false,
  snippetSaveEntry: null,

  load: async () => {
    set({ isLoading: true });
    try {
      const entries = await window.spalestudio.getHistory(200);
      set({ entries: entries || [], isLoading: false });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load history:', err);
      set({ entries: [], isLoading: false });
    }
  },

  addEntry: async (entry) => {
    try {
      await window.spalestudio.addHistory(entry);
      get().load();
    } catch (err) {
      console.error('[SpaleStudio] Failed to add history entry:', err);
    }
  },

  deleteEntry: async (id) => {
    try {
      await window.spalestudio.deleteHistory(id);
      set({ entries: get().entries.filter((e) => e.id !== id) });
    } catch (err) {
      console.error('[SpaleStudio] Failed to delete history entry:', err);
    }
  },

  togglePin: async (id) => {
    try {
      await window.spalestudio.togglePin(id);
      set({
        entries: get().entries.map((e) =>
          e.id === id ? { ...e, pinned: !e.pinned } : e
        ),
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to toggle pin:', err);
    }
  },

  clearHistory: async () => {
    try {
      await window.spalestudio.clearHistory();
      set({ entries: [], showClearConfirm: false });
    } catch (err) {
      console.error('[SpaleStudio] Failed to clear history:', err);
    }
  },

  search: async (query) => {
    set({ isLoading: true, searchQuery: query });
    try {
      if (!query.trim()) {
        const entries = await window.spalestudio.getHistory(200);
        set({ entries: entries || [], isLoading: false });
      } else {
        const entries = await window.spalestudio.searchHistory(query);
        set({ entries: entries || [], isLoading: false });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to search history:', err);
      set({ isLoading: false });
    }
  },

  setSearchQuery: (query) => set({ searchQuery: query }),
  setFilter: (filter) => set({ filter }),
  setShowClearConfirm: (show) => set({ showClearConfirm: show }),
  setSnippetSaveEntry: (entry) => set({ snippetSaveEntry: entry }),

  getFiltered: () => {
    const { entries, filter } = get();
    switch (filter) {
      case 'pinned': return entries.filter((e) => e.pinned);
      case 'terminal': return entries.filter((e) => e.source === 'terminal');
      case 'agent': return entries.filter((e) => e.source === 'agent');
      default: return entries;
    }
  },

  getGrouped: () => {
    const filtered = get().getFiltered();
    const groups: Record<string, HistoryEntry[]> = {};
    const order = ['Today', 'Yesterday', 'Older'];

    for (const entry of filtered) {
      const label = getDateGroup(entry.timestamp);
      if (!groups[label]) groups[label] = [];
      groups[label].push(entry);
    }

    return order
      .filter((label) => groups[label]?.length)
      .map((label) => ({ label, entries: groups[label] }));
  },
}));
