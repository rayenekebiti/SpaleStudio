import { create } from 'zustand';

export type SshPanel = 'key' | 'host';

interface SshPanelState {
  panel: SshPanel | null;
  open: (panel: SshPanel) => void;
  close: () => void;
}

export const useSshPanelStore = create<SshPanelState>((set) => ({
  panel: null,
  open: (panel) => set({ panel }),
  close: () => set({ panel: null }),
}));
