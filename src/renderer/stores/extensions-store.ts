import { create } from 'zustand';
import type {
  ExtensionCatalogEntry,
  ExtensionPermission,
  InstalledExtensionRecord,
  ExtensionMutationResult,
} from '../../shared/extension-types';

declare global {
  interface Window {
    spalestudio: import('../../shared/types').IpcApi;
  }
}

interface ExtensionsState {
  installed: Record<string, InstalledExtensionRecord>;
  available: ExtensionCatalogEntry[];
  loaded: boolean;
  busy: boolean;
  error: string | null;

  refresh: () => Promise<void>;
  isInstalled: (id: string) => boolean;
  isEnabled: (id: string) => boolean;
  grantedPermissions: (id: string) => ExtensionPermission[];
  hasPermission: (id: string, permission: ExtensionPermission) => boolean;
  installFromFile: () => Promise<ExtensionMutationResult>;
  installFromPath: (filePath: string) => Promise<ExtensionMutationResult>;
  uninstall: (id: string) => Promise<ExtensionMutationResult>;
  setEnabled: (id: string, enabled: boolean) => Promise<ExtensionMutationResult>;
}

function applyResult(
  set: (partial: Partial<ExtensionsState>) => void,
  result: ExtensionMutationResult,
): ExtensionMutationResult {
  if (result.installed) set({ installed: result.installed });
  if (result.error) set({ error: result.error });
  return result;
}

export const useExtensionsStore = create<ExtensionsState>((set, get) => ({
  installed: {},
  available: [],
  loaded: false,
  busy: false,
  error: null,

  refresh: async () => {
    try {
      const snap = await window.spalestudio.extensionsList();
      set({ installed: snap.installed ?? {}, available: snap.available ?? [], loaded: true, error: null });
    } catch (e) {
      set({ error: (e as Error).message, loaded: true });
    }
  },

  isInstalled: (id) => !!get().installed[id],
  isEnabled: (id) => {
    const rec = get().installed[id];
    return !!rec && rec.enabled !== false;
  },

  grantedPermissions: (id) => {
    const rec = get().installed[id];
    if (!rec || rec.enabled === false) return [];
    if (Array.isArray(rec.permissions)) return rec.permissions;
    return get().available.find((e) => e.id === id)?.permissions ?? [];
  },
  hasPermission: (id, permission) => get().grantedPermissions(id).includes(permission),

  installFromFile: async () => {
    set({ busy: true, error: null });
    try {
      return applyResult(set, await window.spalestudio.extensionsInstallFromFile());
    } catch (e) {
      const err = (e as Error).message;
      set({ error: err });
      return { ok: false, error: err };
    } finally {
      set({ busy: false });
    }
  },

  installFromPath: async (filePath) => {
    set({ busy: true, error: null });
    try {
      return applyResult(set, await window.spalestudio.extensionsInstallFromPath(filePath));
    } catch (e) {
      const err = (e as Error).message;
      set({ error: err });
      return { ok: false, error: err };
    } finally {
      set({ busy: false });
    }
  },

  uninstall: async (id) => {
    set({ busy: true, error: null });
    try {
      return applyResult(set, await window.spalestudio.extensionsUninstall(id));
    } catch (e) {
      const err = (e as Error).message;
      set({ error: err });
      return { ok: false, error: err };
    } finally {
      set({ busy: false });
    }
  },

  setEnabled: async (id, enabled) => {
    set({ busy: true, error: null });
    try {
      return applyResult(set, await window.spalestudio.extensionsSetEnabled(id, enabled));
    } catch (e) {
      const err = (e as Error).message;
      set({ error: err });
      return { ok: false, error: err };
    } finally {
      set({ busy: false });
    }
  },
}));

async function closeUninstalledPanels(installed: Record<string, InstalledExtensionRecord>): Promise<void> {
  try {
    const [{ getAllExtensionManifests }, { useDockStore }] = await Promise.all([
      import('../extensions/registry'),
      import('./dock-store'),
    ]);
    for (const m of getAllExtensionManifests()) {
      const rec = installed[m.id];
      const on = !!rec && rec.enabled !== false;
      if (!on) useDockStore.getState().removeTab(m.panel.tabId);
    }
  } catch {
  }
}

let wired = false;
export function ensureExtensionsSubscription(): void {
  if (wired) return;
  wired = true;
  try {
    window.spalestudio.onExtensionsChanged((installed) => {
      const next = installed ?? {};
      useExtensionsStore.setState({ installed: next });
      void closeUninstalledPanels(next);
    });
  } catch {
  }
  void useExtensionsStore.getState().refresh().then(() => {
    void closeUninstalledPanels(useExtensionsStore.getState().installed);
  });
}
