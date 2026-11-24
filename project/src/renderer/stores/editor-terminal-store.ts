import { create } from 'zustand';
import { useTerminalStore } from './terminal-store';

export const DOCK_MIN_HEIGHT = 110;
export const DOCK_DEFAULT_HEIGHT = 260;

export interface EditorTerminalPane {
  ids: string[];
  activeId: string | null;
  open: boolean;
}

const EMPTY_PANE: EditorTerminalPane = Object.freeze({ ids: [], activeId: null, open: false });

interface EditorTerminalStore {
  panes: Record<string, EditorTerminalPane>;
  height: number;

  paneFor: (path: string | undefined | null) => EditorTerminalPane;
  ownerOf: (id: string) => string | null;

  attach: (path: string, id: string, opts?: { activate?: boolean }) => void;
  replace: (old: string, next: string) => void;
  close: (id: string) => void;
  forget: (id: string) => void;
  setActive: (path: string, id: string) => void;
  setOpen: (path: string, open: boolean) => void;
  setHeight: (px: number) => void;

  isHidden: (id: string) => boolean;
}

export const useEditorTerminalStore = create<EditorTerminalStore>((set, get) => ({
  panes: {},
  height: DOCK_DEFAULT_HEIGHT,

  paneFor: (path) => (path ? get().panes[path] : undefined) ?? EMPTY_PANE,

  ownerOf: (id) => {
    for (const [path, pane] of Object.entries(get().panes)) {
      if (pane.ids.includes(id)) return path;
    }
    return null;
  },

  attach: (path, id, opts) => {
    if (!path) return;
    set((s) => {
      const pane = s.panes[path] ?? EMPTY_PANE;
      return {
        panes: {
          ...s.panes,
          [path]: {
            ids: pane.ids.includes(id) ? pane.ids : [...pane.ids, id],
            activeId: opts?.activate === false ? (pane.activeId ?? id) : id,
            open: true,
          },
        },
      };
    });
  },

  replace: (old, next) => {
    const path = get().ownerOf(old);
    if (!path) return;
    set((s) => {
      const pane = s.panes[path] ?? EMPTY_PANE;
      const at = pane.ids.indexOf(old);
      const ids = at === -1 ? [...pane.ids, next] : pane.ids.map((x) => (x === old ? next : x));
      return { panes: { ...s.panes, [path]: { ids, activeId: next, open: true } } };
    });
  },

  close: (id) => {
    useTerminalStore.getState().removeSession(id);
    get().forget(id);
  },

  forget: (id) => {
    const path = get().ownerOf(id);
    if (!path) return;
    set((s) => {
      const pane = s.panes[path] ?? EMPTY_PANE;
      const ids = pane.ids.filter((x) => x !== id);
      let activeId = pane.activeId;
      if (pane.activeId === id) {
        const wasAt = pane.ids.indexOf(id);
        activeId = ids[Math.min(wasAt, ids.length - 1)] ?? null;
      }
      const panes = { ...s.panes };
      if (ids.length === 0) delete panes[path];
      else panes[path] = { ids, activeId, open: pane.open };
      return { panes };
    });
  },

  setActive: (path, id) => {
    set((s) => {
      const pane = s.panes[path];
      if (!pane) return s;
      return { panes: { ...s.panes, [path]: { ...pane, activeId: id, open: true } } };
    });
  },

  setOpen: (path, open) => {
    set((s) => {
      const pane = s.panes[path];
      if (!pane || pane.open === open) return s;
      return { panes: { ...s.panes, [path]: { ...pane, open } } };
    });
  },

  setHeight: (px) => set({ height: Math.max(DOCK_MIN_HEIGHT, Math.round(px)) }),

  isHidden: (id) => {
    const pane = get().panes[get().ownerOf(id) ?? ''];
    if (!pane?.open) return true;
    if (pane.activeId !== id) return true;
    return typeof document !== 'undefined' && !document.hasFocus();
  },
}));
