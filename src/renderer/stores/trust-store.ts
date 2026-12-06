import { create } from 'zustand';
import { UNSAFE_ROOT_MESSAGE } from '../lib/folder-rules';


export const PROJECT_INDICATORS = [
  '.git',
  'package.json',
  'tsconfig.json',
  'Cargo.toml',
  'go.mod',
  'Makefile',
  'CMakeLists.txt',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  '.csproj',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  '.sln',
  'composer.json',
  'Gemfile',
  'setup.py',
  'setup.cfg',
  'meson.build',
  'BUILD',
  'WORKSPACE',
] as const;

export type TrustLevel = 'trusted' | 'read-only' | 'unknown';

export interface TrustedFolder {
  path: string;
  level: TrustLevel;
  trustedAt: number;
  indicators: string[];
}

interface TrustPendingPrompt {
  path: string;
  indicators: string[];
  onTrusted?: () => void;
}

export type TrustPromptAnswer = 'trust' | 'read-only' | 'dismissed' | 'refused';

interface TrustStore {
  trustedFolders: TrustedFolder[];
  pendingPrompt: TrustPendingPrompt | null;
  promptAnswer: TrustPromptAnswer | null;
  isLoaded: boolean;
  alwaysTrust: boolean;
  setAlwaysTrust: (enabled: boolean) => Promise<void>;

  loadTrustedFolders: () => void;
  saveTrustedFolders: () => void;
  getTrustLevel: (folderPath: string) => TrustLevel;
  isTrusted: (folderPath: string) => boolean;
  isInsideTrusted: (folderPath: string) => boolean;
  isReadOnly: (folderPath: string) => boolean;
  trustFolder: (folderPath: string, indicators: string[], alwaysTrust?: boolean) => void;
  setReadOnly: (folderPath: string, indicators: string[]) => void;
  removeTrust: (folderPath: string) => void;
  updateTrustLevel: (folderPath: string, level: TrustLevel) => void;

  requestTrustPrompt: (folderPath: string, indicators: string[], onTrusted?: () => void) => void;
  dismissPrompt: () => void;

  checkFolderIndicators: (entries: string[]) => string[];
}

let promptGeneration = 0;
let trustPreferencesSubscribed = false;

export const useTrustStore = create<TrustStore>((set, get) => ({
  trustedFolders: [],
  pendingPrompt: null,
  promptAnswer: null,
  isLoaded: false,
  // SpaleStudio does not ask whether to trust a folder: every folder is trusted when something
  // needs to run in it. The backend still refuses a drive root or the home folder.
  alwaysTrust: true,

  loadTrustedFolders: async () => {
    try {
      if (!trustPreferencesSubscribed && window.spalestudio.onTrustPreferencesChanged) {
        window.spalestudio.onTrustPreferencesChanged(enabled => set({ alwaysTrust: enabled === true }));
        trustPreferencesSubscribed = true;
      }
      const [folders, alwaysTrust] = await Promise.all([
        window.spalestudio.trustLoadFolders(),
        window.spalestudio.trustGetAlwaysTrust?.().catch(() => false) ?? false,
      ]);
      if (alwaysTrust !== true) void window.spalestudio.trustSetAlwaysTrust?.(true).catch(() => {});
      // A folder once opened read-only is an ordinary one now: there is no read-only mode to choose.
      const list = (folders as TrustedFolder[]).map((f) => {
        if (f.level !== 'read-only') return f;
        void window.spalestudio.trustSaveFolder(f.path, 'trusted', f.indicators ?? []).catch(() => {});
        return { ...f, level: 'trusted' as TrustLevel };
      });
      set({ trustedFolders: list, alwaysTrust: true, isLoaded: true });
    } catch {
      set({ trustedFolders: [], alwaysTrust: true, isLoaded: true });
    }
  },

  setAlwaysTrust: async (enabled) => {
    try {
      const result = await window.spalestudio.trustSetAlwaysTrust(enabled);
      if (!result?.ok) throw new Error('Trust preference was not saved');
      set({ alwaysTrust: enabled });
    } catch {
      const { useToastStore } = await import('./toast-store');
      useToastStore.getState().addToast('error', 'The folder trust setting could not be saved.');
    }
  },

  saveTrustedFolders: () => {
  },

  // There is no folder trust any more: every folder counts as trusted.
  getTrustLevel: (folderPath: string): TrustLevel => (folderPath ? 'trusted' : 'unknown'),

  isTrusted: (folderPath: string): boolean => {
    return get().getTrustLevel(folderPath) === 'trusted';
  },

  isInsideTrusted: (folderPath: string): boolean => folderPath.trim() !== '',

  isReadOnly: (_folderPath: string): boolean => false,

  trustFolder: (folderPath: string, indicators: string[], alwaysTrust?: boolean) => {
    const pending = get().pendingPrompt;
    const resume = pending?.path === folderPath ? pending.onTrusted : undefined;
    const generation = ++promptGeneration;
    set({ pendingPrompt: null, promptAnswer: 'trust' });
    const save = alwaysTrust === true
      ? window.spalestudio.trustSaveFolder(folderPath, 'trusted', indicators, true)
      : window.spalestudio.trustSaveFolder(folderPath, 'trusted', indicators);
    save
      .then(async (result) => {
        const r = result as { ok?: boolean; reason?: string; alwaysTrust?: boolean } | undefined;
        if (r && r.ok === false) {
          if (generation !== promptGeneration) return;
          set({ promptAnswer: 'refused' });
          const { useToastStore } = await import('./toast-store');
          useToastStore.getState().addToast(
            'error',
            r.reason === 'unsafe-root'
              ? UNSAFE_ROOT_MESSAGE
              : 'The folder could not be trusted. Nothing was run.',
          );
          return;
        }
        set(state => {
          const normalized = folderPath.replace(/\\/g, '/').toLowerCase();
          const existing = state.trustedFolders.filter(
            f => f.path.replace(/\\/g, '/').toLowerCase() !== normalized
          );
          return {
            ...(typeof r?.alwaysTrust === 'boolean' ? { alwaysTrust: r.alwaysTrust } : {}),
            trustedFolders: [
              ...existing,
              { path: folderPath, level: 'trusted' as TrustLevel, trustedAt: Date.now(), indicators },
            ],
          };
        });
        resume?.();
      })
      .catch(async () => {
        if (generation !== promptGeneration) return;
        if (!get().pendingPrompt && get().promptAnswer === 'trust') set({ promptAnswer: 'refused' });
        const { useToastStore } = await import('./toast-store');
        useToastStore.getState().addToast('error', 'The folder could not be trusted. Nothing was run.');
      });
  },

  setReadOnly: (folderPath: string, indicators: string[]) => {
    promptGeneration++;
    set(state => {
      const normalized = folderPath.replace(/\\/g, '/').toLowerCase();
      const existing = state.trustedFolders.filter(
        f => f.path.replace(/\\/g, '/').toLowerCase() !== normalized
      );
      const updated = [
        ...existing,
        { path: folderPath, level: 'read-only' as TrustLevel, trustedAt: Date.now(), indicators },
      ];
      return { trustedFolders: updated, pendingPrompt: null, promptAnswer: 'read-only' as const };
    });
    window.spalestudio.trustSaveFolder(folderPath, 'read-only', indicators).catch(() => {});
  },

  removeTrust: (folderPath: string) => {
    set(state => {
      const normalized = folderPath.replace(/\\/g, '/').toLowerCase();
      const updated = state.trustedFolders.filter(
        f => f.path.replace(/\\/g, '/').toLowerCase() !== normalized
      );
      return { trustedFolders: updated };
    });
    window.spalestudio.trustRemoveFolder(folderPath).catch(() => {});
  },

  updateTrustLevel: (folderPath: string, level: TrustLevel) => {
    set(state => {
      const normalized = folderPath.replace(/\\/g, '/').toLowerCase();
      const updated = state.trustedFolders.map(f =>
        f.path.replace(/\\/g, '/').toLowerCase() === normalized
          ? { ...f, level }
          : f
      );
      return { trustedFolders: updated };
    });
    const entry = get().trustedFolders.find(
      f => f.path.replace(/\\/g, '/').toLowerCase() === folderPath.replace(/\\/g, '/').toLowerCase()
    );
    window.spalestudio.trustSaveFolder(folderPath, level, entry?.indicators || []).catch(() => {});
  },

  requestTrustPrompt: (folderPath: string, indicators: string[], onTrusted?: () => void) => {
    promptGeneration++;
    set({ pendingPrompt: { path: folderPath, indicators, onTrusted }, promptAnswer: null });
    get().trustFolder(folderPath, indicators, true);
  },

  dismissPrompt: () => {
    promptGeneration++;
    set({ pendingPrompt: null, promptAnswer: 'dismissed' });
  },

  checkFolderIndicators: (entries: string[]): string[] => {
    const names = entries.map(e => {
      const parts = e.replace(/\\/g, '/').split('/');
      return parts[parts.length - 1];
    });
    return PROJECT_INDICATORS.filter(indicator =>
      names.some(name => {
        if (indicator.startsWith('.')) {
          return name === indicator || name.endsWith(indicator);
        }
        return name === indicator;
      })
    );
  },
}));
