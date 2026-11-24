import { create } from 'zustand';
import type { AppSettings } from '../../shared/types';
import { DEFAULT_SETTINGS } from '../../shared/constants';
import { migrateSettings, mergeSettings } from '../../shared/settings-migration';
import { useThemeStore } from './theme-store';
import { hydrateLanguage } from '../lib/language';

interface SettingsStore {
  settings: AppSettings;
  loaded: boolean;
  isOpen: boolean;
  activeSection: string;

  loadSettings: () => Promise<void>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  setSection: (section: string) => void;

  addRecentPath: (path: string) => void;
  toggleSavedPath: (path: string) => void;
  removePath: (path: string) => void;
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  isOpen: false,
  activeSection: 'general',

  loadSettings: async () => {
    try {
      const settings = await window.spalestudio.getSettings();
      const merged = { ...DEFAULT_SETTINGS, ...migrateSettings(settings) };
      set({ settings: merged, loaded: true });
      useThemeStore.getState().hydrate(merged.theme);
      hydrateLanguage(merged.language);
    } catch {
      set({ loaded: true });
    }
  },

  updateSettings: async (partial) => {
    set({ settings: mergeSettings(get().settings, partial) });
    await window.spalestudio.saveSettings(partial);
  },

  openSettings: (section) => {
    set({ isOpen: true, activeSection: section || 'general' });
  },

  closeSettings: () => set({ isOpen: false }),

  setSection: (section) => set({ activeSection: section }),

  addRecentPath: (path) => {
    const { settings } = get();
    const recent = [path, ...settings.recentPaths.filter((p) => p !== path)].slice(0, 10);
    get().updateSettings({ recentPaths: recent });
  },

  toggleSavedPath: (path) => {
    const { settings } = get();
    const saved = settings.savedPaths.includes(path)
      ? settings.savedPaths.filter((p) => p !== path)
      : [...settings.savedPaths, path];
    get().updateSettings({ savedPaths: saved });
  },

  removePath: (path) => {
    const { settings } = get();
    get().updateSettings({
      recentPaths: settings.recentPaths.filter((p) => p !== path),
      savedPaths: settings.savedPaths.filter((p) => p !== path),
    });
  },
}));
