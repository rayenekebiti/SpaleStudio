import { create } from 'zustand';
import { textMatches } from '../lib/i18n-runtime';

export interface PaletteItem {
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  category: string;
  action: () => void;
}

interface CommandPaletteStore {
  isOpen: boolean;
  query: string;
  selectedIndex: number;
  items: PaletteItem[];

  open: () => void;
  close: () => void;
  toggle: () => void;
  setQuery: (query: string) => void;
  setSelectedIndex: (index: number) => void;
  registerItems: (items: PaletteItem[]) => void;
  getFilteredItems: () => PaletteItem[];
}

export const useCommandPaletteStore = create<CommandPaletteStore>((set, get) => ({
  isOpen: false,
  query: '',
  selectedIndex: 0,
  items: [],

  open: () => set({ isOpen: true, query: '', selectedIndex: 0 }),
  close: () => set({ isOpen: false, query: '', selectedIndex: 0 }),
  toggle: () => {
    const { isOpen } = get();
    if (isOpen) {
      get().close();
    } else {
      get().open();
    }
  },

  setQuery: (query) => set({ query, selectedIndex: 0 }),
  setSelectedIndex: (index) => set({ selectedIndex: index }),

  registerItems: (items) => set({ items }),

  getFilteredItems: () => {
    const { items, query } = get();
    if (!query) return items;

    return items.filter((item) => textMatches(item.label, query) || textMatches(item.category, query));
  },
}));
