import { create } from 'zustand';
import type { NetworkMode } from '../../shared/types';


interface NetworkStore {
  mode: NetworkMode;
  loading: boolean;

  loadMode: () => Promise<void>;
  setMode: (mode: NetworkMode) => Promise<void>;
  isOffline: () => boolean;
  isLanOnly: () => boolean;
}

export const useNetworkStore = create<NetworkStore>((set, get) => ({
  mode: 'online',
  loading: false,

  loadMode: async () => {
    set({ loading: true });
    try {
      const mode = await window.spalestudio.networkGetMode();
      set({ mode, loading: false });
    } catch (e) {
      console.error('[Network] Failed to load mode:', e);
      set({ loading: false });
    }
  },

  setMode: async (mode: NetworkMode) => {
    set({ loading: true });
    try {
      const result = await window.spalestudio.networkSetMode(mode);
      if (result.success) {
        set({ mode });
      } else {
        console.error('[Network] Failed to set mode:', result.error);
      }
    } catch (e) {
      console.error('[Network] Failed to set mode:', e);
    } finally {
      set({ loading: false });
    }
  },

  isOffline: () => get().mode === 'offline',
  isLanOnly: () => get().mode === 'lan',
}));
