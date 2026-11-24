import type { AppSettings, ShortcutBinding, StartupBehavior } from './types';
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS } from './constants';

export function mergeSettings(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
  const out: Record<string, unknown> = { ...current };
  const base = current as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const existing = base[key];
    const bothPlainObjects =
      value !== null && typeof value === 'object' && !Array.isArray(value) &&
      existing !== null && typeof existing === 'object' && !Array.isArray(existing);
    out[key] = bothPlainObjects
      ? { ...(existing as object), ...(value as object) }
      : value;
  }
  return out as unknown as AppSettings;
}

export interface SettingsMigration {
  settings: Partial<AppSettings>;
  cleanup: Record<string, unknown> | null;
}

export function migrateSettings(raw: unknown): Partial<AppSettings> {
  return migrateSettingsWithCleanup(raw).settings;
}

export function migrateSettingsWithCleanup(raw: unknown): SettingsMigration {
  const s = (raw ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...s };
  const cleanup: Record<string, unknown> = {};

  for (const key of ['terminal', 'notifications', 'editor', 'agentLog', 'performance', 'privacy', 'chat'] as const) {
    const persisted = s[key];
    if (persisted && typeof persisted === 'object' && !Array.isArray(persisted)) {
      out[key] = { ...(DEFAULT_SETTINGS[key] as object), ...(persisted as object) };
    }
  }

  const notif = out.notifications as Record<string, unknown> | undefined;
  if (notif) {
    const { doNotDisturb, onlyLongTasks, ...rest } = notif;
    out.notifications = doNotDisturb === true ? { ...rest, enabled: false } : rest;
    if ('doNotDisturb' in notif || 'onlyLongTasks' in notif) {
      cleanup.notifications = {
        ...(doNotDisturb === true ? { enabled: false } : {}),
        doNotDisturb: undefined,
        onlyLongTasks: undefined,
      };
    }
  }

  const behavior: StartupBehavior =
    s.restoreSession === false || s.startupBehavior === 'empty' ? 'empty' : 'restore-session';
  out.startupBehavior = behavior;
  delete out.restoreSession;
  if ('restoreSession' in s) {
    cleanup.restoreSession = undefined;
    cleanup.startupBehavior = behavior;
  }

  const persistedKeys = new Map(
    (Array.isArray(s.shortcuts) ? (s.shortcuts as ShortcutBinding[]) : [])
      .filter((b) => b && typeof b.id === 'string' && typeof b.keys === 'string')
      .map((b) => [b.id, b.keys] as const)
  );
  out.shortcuts = DEFAULT_SHORTCUTS.map((d) => {
    const keys = persistedKeys.get(d.id);
    return keys ? { ...d, keys } : d;
  });

  for (const dead of [
    'safeMode', 'keepSignedIn', 'rememberLastAccount', 'appLanguage',
    'workspaceAutoSave', 'workspaceAutoSaveIntervalMs', 'emulator', 'ai',
  ]) {
    if (dead in s) cleanup[dead] = undefined;
  }

  return {
    settings: out as Partial<AppSettings>,
    cleanup: Object.keys(cleanup).length > 0 ? cleanup : null,
  };
}
