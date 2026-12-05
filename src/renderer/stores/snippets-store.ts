import { create } from 'zustand';
import type { Snippet } from '../../shared/types';

interface SnippetsStore {
  snippets: Snippet[];
  isLoading: boolean;
  searchQuery: string;
  editingSnippet: Snippet | null;
  showCreateForm: boolean;

  load: () => Promise<void>;
  addSnippet: (snippet: Omit<Snippet, 'id'>) => Promise<Snippet | null>;
  updateSnippet: (id: number, updates: Partial<Omit<Snippet, 'id'>>) => Promise<void>;
  deleteSnippet: (id: number) => Promise<void>;
  search: (query: string) => Promise<void>;
  setSearchQuery: (query: string) => void;
  setEditing: (snippet: Snippet | null) => void;
  setShowCreateForm: (show: boolean) => void;
}

export const useSnippetsStore = create<SnippetsStore>((set, get) => ({
  snippets: [],
  isLoading: false,
  searchQuery: '',
  editingSnippet: null,
  showCreateForm: false,

  load: async () => {
    set({ isLoading: true });
    try {
      const snippets = await window.spalestudio.getSnippets();
      set({ snippets: snippets || [], isLoading: false });
    } catch (err) {
      console.error('[SpaleStudio] Failed to load snippets:', err);
      set({ snippets: [], isLoading: false });
    }
  },

  addSnippet: async (snippet) => {
    try {
      const created = await window.spalestudio.addSnippet(snippet);
      if (created) {
        set({ snippets: [created, ...get().snippets], showCreateForm: false });
      }
      return created;
    } catch (err) {
      console.error('[SpaleStudio] Failed to add snippet:', err);
      return null;
    }
  },

  updateSnippet: async (id, updates) => {
    try {
      await window.spalestudio.updateSnippet(id, updates);
      set({
        snippets: get().snippets.map((s) =>
          s.id === id ? { ...s, ...updates } : s
        ),
        editingSnippet: null,
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to update snippet:', err);
    }
  },

  deleteSnippet: async (id) => {
    try {
      await window.spalestudio.deleteSnippet(id);
      set({ snippets: get().snippets.filter((s) => s.id !== id) });
    } catch (err) {
      console.error('[SpaleStudio] Failed to delete snippet:', err);
    }
  },

  search: async (query) => {
    set({ isLoading: true, searchQuery: query });
    try {
      if (!query.trim()) {
        const snippets = await window.spalestudio.getSnippets();
        set({ snippets: snippets || [], isLoading: false });
      } else {
        const snippets = await window.spalestudio.searchSnippets(query);
        set({ snippets: snippets || [], isLoading: false });
      }
    } catch (err) {
      console.error('[SpaleStudio] Failed to search snippets:', err);
      set({ isLoading: false });
    }
  },

  setSearchQuery: (query) => set({ searchQuery: query }),
  setEditing: (snippet) => set({ editingSnippet: snippet }),
  setShowCreateForm: (show) => set({ showCreateForm: show }),
}));
