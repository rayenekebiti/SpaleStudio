import { create } from 'zustand';

export const ASSIST_MIN_WIDTH = 260;
export const ASSIST_DEFAULT_WIDTH = 380;
export const ASSIST_MAX_PANE_FRACTION = 0.6;

interface EditorAssistStore {
  openFor: Record<string, true>;
  width: number;
  setOpen: (path: string, open: boolean) => void;
  toggle: (path: string) => void;
  setWidth: (px: number) => void;
}

export function assistWidthFor(width: number, paneWidth: number): number {
  if (paneWidth <= 0) return width;
  const max = Math.max(ASSIST_MIN_WIDTH, Math.round(paneWidth * ASSIST_MAX_PANE_FRACTION));
  return Math.min(width, max);
}

export const useEditorAssistStore = create<EditorAssistStore>((set, get) => ({
  openFor: {},
  width: ASSIST_DEFAULT_WIDTH,

  setOpen: (path, open) => {
    if (!path) return;
    const current = !!get().openFor[path];
    if (current === open) return;
    set((s) => {
      const next = { ...s.openFor };
      if (open) next[path] = true; else delete next[path];
      return { openFor: next };
    });
  },

  toggle: (path) => get().setOpen(path, !get().openFor[path]),

  setWidth: (px) => set({ width: Math.max(ASSIST_MIN_WIDTH, Math.round(px)) }),
}));
