import { create } from 'zustand';
import { THEMES, type ThemeMode } from '../../shared/types';
import { setBrandFavicon } from '../lib/brand-favicon';

const THEME_HINT_KEY = 'spale.theme';

export function normalizeMode(v: unknown): ThemeMode | null {
  if (v === 'system') return 'graphite';
  return THEMES.some((t) => t.id === v) ? (v as ThemeMode) : null;
}

export function readThemeHint(): ThemeMode | null {
  try {
    return normalizeMode(localStorage.getItem(THEME_HINT_KEY));
  } catch {
    return null;
  }
}

export type ThemeKind = 'dark' | 'light';

export function themeKind(mode: ThemeMode): ThemeKind {
  return THEMES.find((t) => t.id === mode)?.kind ?? 'dark';
}

interface ThemeStore {
  mode: ThemeMode;
  resolved: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  setKind: (kind: ThemeKind) => void;
  hydrate: (mode: ThemeMode) => void;
  adopt: (mode: ThemeMode) => void;
}

function resolveTheme(mode: ThemeMode): ThemeMode {
  return mode;
}

export const useThemeStore = create<ThemeStore>((set, get) => {
  const initialMode: ThemeMode = readThemeHint() ?? 'dark';
  const resolved = resolveTheme(initialMode);

  let userChose = false;

  let lastDark: ThemeMode = 'dark';
  let lastLight: ThemeMode = 'light';
  const remember = (mode: ThemeMode) => {
    const kind = themeKind(mode);
    if (kind === 'dark') lastDark = mode;
    else if (kind === 'light') lastLight = mode;
  };
  remember(initialMode);

  return {
    mode: initialMode,
    resolved,

    setMode: (mode) => {
      userChose = true;
      remember(mode);
      set({ mode, resolved: resolveTheme(mode) });
      document.documentElement.setAttribute('data-theme', resolveTheme(mode));
      try {
        localStorage.setItem(THEME_HINT_KEY, mode);
      } catch {
      }
      window.spalestudio?.saveSettings({ theme: mode });
    },

    adopt: (mode) => {
      userChose = true;
      remember(mode);
      set({ mode, resolved: resolveTheme(mode) });
      document.documentElement.setAttribute('data-theme', resolveTheme(mode));
    },

    setKind: (kind) => {
      const { mode, setMode } = get();
      if (themeKind(mode) === kind) return;
      setMode(kind === 'dark' ? lastDark : lastLight);
    },

    hydrate: (raw) => {
      const legacy = (raw as string) === 'system';
      const mode = normalizeMode(raw) ?? 'dark';
      if (userChose || get().mode === mode) return;
      if (legacy) window.spalestudio?.saveSettings({ theme: mode });
      remember(mode);
      set({ mode, resolved: resolveTheme(mode) });
      document.documentElement.setAttribute('data-theme', resolveTheme(mode));
      try {
        localStorage.setItem(THEME_HINT_KEY, mode);
      } catch {
      }
    },
  };
});

const tellShell = (mode: ThemeMode) => {
  void window.spalestudio?.brandSetTheme?.(mode);
};

const tellOutside = (mode: ThemeMode) => {
  tellShell(mode);
  setBrandFavicon(mode);
};

if (typeof window !== 'undefined') {
  if (readThemeHint() !== null) tellOutside(useThemeStore.getState().resolved);
  useThemeStore.subscribe((state, previous) => {
    if (state.resolved !== previous.resolved) tellOutside(state.resolved);
  });

  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_HINT_KEY || event.storageArea !== window.localStorage) return;
    const mode = normalizeMode(event.newValue);
    if (mode) useThemeStore.getState().adopt(mode);
  };
  window.addEventListener('storage', onStorage);
  import.meta.hot?.dispose(() => window.removeEventListener('storage', onStorage));
}
