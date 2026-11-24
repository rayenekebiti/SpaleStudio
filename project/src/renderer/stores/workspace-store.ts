import { create } from 'zustand';

export type WorkspaceLayout = 'editor-top' | 'editor-left' | 'editor-only' | 'terminal-only';

interface WorkspaceState {
  splitRatio: number;
  splitDirection: 'vertical' | 'horizontal';
  terminalCollapsed: boolean;
  editorCollapsed: boolean;
  focusedPanel: 'editor' | 'terminal' | null;

  setSplitRatio: (ratio: number) => void;
  setSplitDirection: (dir: 'vertical' | 'horizontal') => void;
  toggleTerminal: () => void;
  toggleEditor: () => void;
  setFocusedPanel: (panel: 'editor' | 'terminal' | null) => void;
  collapseTerminal: () => void;
  expandTerminal: () => void;
  collapseEditor: () => void;
  expandEditor: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  splitRatio: 0.55,
  splitDirection: 'vertical',
  terminalCollapsed: false,
  editorCollapsed: false,
  focusedPanel: null,

  setSplitRatio: (ratio) => {
    set({ splitRatio: Math.max(0.1, Math.min(0.9, ratio)) });
  },

  setSplitDirection: (dir) => set({ splitDirection: dir }),

  toggleTerminal: () => {
    set(s => ({ terminalCollapsed: !s.terminalCollapsed }));
  },

  toggleEditor: () => {
    set(s => ({ editorCollapsed: !s.editorCollapsed }));
  },

  setFocusedPanel: (panel) => set({ focusedPanel: panel }),

  collapseTerminal: () => set({ terminalCollapsed: true }),
  expandTerminal: () => set({ terminalCollapsed: false }),
  collapseEditor: () => set({ editorCollapsed: true }),
  expandEditor: () => set({ editorCollapsed: false }),
}));
