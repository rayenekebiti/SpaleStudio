import { create } from 'zustand';
import type { AppSettings } from '../../shared/types';
import type {
  ProviderSettings,
  TraySettings,
  ShortcutMap,
  SpaleNotificationPrefs,
  OverlaySettings,
} from '../../shared/spale-settings-types';
import { DEFAULT_SPALE_SETTINGS } from '../../shared/spale-settings-types';
import { SECURE_KEY_NAMES, type SecureKeyName, type SecureKeyStatus } from '../../shared/secure-keys';
import { useSettingsStore } from './settings-store';


export interface ClaudeCodeStatusState {
  status: 'connected' | 'not-detected' | 'error';
  message?: string;
  version?: string;
}

interface SpaleSettingsState {
  loaded: boolean;

  providers: ProviderSettings;
  tray: TraySettings;
  shortcutMap: ShortcutMap;
  notifPrefs: SpaleNotificationPrefs;
  overlay: OverlaySettings;

  claudeCodeStatus: ClaudeCodeStatusState;
  keyStatus: Record<SecureKeyName, SecureKeyStatus>;

  load: () => Promise<void>;
  setProviders: (partial: Partial<ProviderSettings>) => Promise<void>;
  setTray: (partial: Partial<TraySettings>) => Promise<void>;
  setShortcut: (id: keyof ShortcutMap, accelerator: string) => Promise<void>;
  setNotifPrefs: (partial: Partial<SpaleNotificationPrefs>) => Promise<void>;
  setOverlay: (partial: Partial<OverlaySettings>) => Promise<void>;

  refreshClaudeCodeStatus: () => Promise<void>;
  refreshKeyStatus: (name?: SecureKeyName) => Promise<void>;
  setKey: (name: SecureKeyName, value: string) => Promise<SecureKeyStatus>;
  deleteKey: (name: SecureKeyName) => Promise<SecureKeyStatus>;
}

const D = DEFAULT_SPALE_SETTINGS;

function initialKeyStatus(): Record<SecureKeyName, SecureKeyStatus> {
  const out = {} as Record<SecureKeyName, SecureKeyStatus>;
  for (const name of SECURE_KEY_NAMES) out[name] = 'unset';
  return out;
}

type MirroredSubTrees = Pick<
  SpaleSettingsState,
  'providers' | 'tray' | 'shortcutMap' | 'notifPrefs' | 'overlay'
>;

function projectSettings(s: AppSettings): MirroredSubTrees {
  return {
    providers: { ...D.providers, ...(s.providers ?? {}) },
    tray: { ...D.tray, ...(s.tray ?? {}) },
    shortcutMap: { ...D.shortcutMap, ...(s.shortcutMap ?? {}) },
    notifPrefs: { ...D.notifPrefs, ...(s.notifPrefs ?? {}) },
    overlay: { ...D.overlay, ...(s.overlay ?? {}) },
  };
}

async function writeThrough<K extends keyof MirroredSubTrees>(
  key: K,
  patch: Partial<MirroredSubTrees[K]>,
): Promise<void> {
  await useSettingsStore.getState().updateSettings({ [key]: patch } as Partial<AppSettings>);
}

export const useSpaleSettingsStore = create<SpaleSettingsState>((set, get) => ({
  loaded: false,

  providers: { ...D.providers },
  tray: { ...D.tray },
  shortcutMap: { ...D.shortcutMap },
  notifPrefs: { ...D.notifPrefs },
  overlay: { ...D.overlay },

  claudeCodeStatus: { status: 'not-detected' },
  keyStatus: initialKeyStatus(),

  load: async () => {
    await useSettingsStore.getState().loadSettings();
    set({ ...projectSettings(useSettingsStore.getState().settings), loaded: true });

    void get().refreshClaudeCodeStatus();
    void get().refreshKeyStatus();
  },

  setProviders: async (partial) => {
    await writeThrough('providers', partial);
  },

  setTray: async (partial) => {
    await writeThrough('tray', partial);
  },

  setShortcut: async (id, accelerator) => {
    await writeThrough('shortcutMap', { [id]: accelerator });
    try {
      await window.spalestudio.shortcutSet(id, accelerator);
    } catch {
    }
  },

  setNotifPrefs: async (partial) => {
    await writeThrough('notifPrefs', partial);
  },

  setOverlay: async (partial) => {
    await writeThrough('overlay', partial);
  },

  refreshClaudeCodeStatus: async () => {
    try {
      const r = await window.spalestudio.claudeCodeDetect();
      set({ claudeCodeStatus: { status: r.status, message: r.message, version: r.version } });
    } catch (e) {
      set({ claudeCodeStatus: { status: 'error', message: (e as Error)?.message } });
    }
  },

  refreshKeyStatus: async (name) => {
    const names = name ? [name] : SECURE_KEY_NAMES;
    const updates: Record<string, SecureKeyStatus> = {};
    await Promise.all(
      names.map(async (n) => {
        try {
          updates[n] = await window.spalestudio.spaleSettingsGetKeyStatus(n);
        } catch {
          updates[n] = 'unset';
        }
      }),
    );
    set({ keyStatus: { ...get().keyStatus, ...updates } });
  },

  setKey: async (name, value) => {
    let status: SecureKeyStatus = 'invalid';
    try {
      status = await window.spalestudio.spaleSettingsSetKey(name, value);
    } catch {
      status = 'invalid';
    }
    set({ keyStatus: { ...get().keyStatus, [name]: status } });
    return status;
  },

  deleteKey: async (name) => {
    let status: SecureKeyStatus = 'unset';
    try {
      status = await window.spalestudio.spaleSettingsDeleteKey(name);
    } catch {
      status = 'unset';
    }
    set({ keyStatus: { ...get().keyStatus, [name]: status } });
    return status;
  },
}));


useSettingsStore.subscribe((state, prev) => {
  if (state.settings === prev.settings) return;
  const next = projectSettings(state.settings);
  const current = useSpaleSettingsStore.getState();
  const changed: Partial<MirroredSubTrees> = {};
  for (const key of Object.keys(next) as (keyof MirroredSubTrees)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) {
      (changed as Record<string, unknown>)[key] = next[key];
    }
  }
  if (Object.keys(changed).length > 0) useSpaleSettingsStore.setState(changed);
});


let wired = false;
export function ensureSpaleSettingsSubscriptions(): void {
  if (wired || typeof window === 'undefined' || !window.spalestudio) return;
  wired = true;

  try {
    window.spalestudio.onClaudeCodeStatus((status, message) => {
      useSpaleSettingsStore.setState((s) => ({
        claudeCodeStatus: { status, message, version: s.claudeCodeStatus.version },
      }));
    });
  } catch {
  }
}
