import { migrateSettings, migrateSettingsWithCleanup, mergeSettings } from '../src/shared/settings-migration';
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS } from '../src/shared/constants';

let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) {
    console.log(`PASS  ${name}`);
    return;
  }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

function load(raw: unknown) {
  return { ...DEFAULT_SETTINGS, ...migrateSettings(raw) };
}


{
  const r = load({ notifications: { enabled: true, doNotDisturb: true, soundEnabled: true, soundVolume: 0.5, position: 'top-right' } });
  check('DND on stays muted', r.notifications.enabled === false, r.notifications);
  check('DND key does not survive', !('doNotDisturb' in r.notifications), r.notifications);
}

{
  const r = load({ notifications: { enabled: true, doNotDisturb: false, soundEnabled: true, soundVolume: 0.5, position: 'top-right' } });
  check('DND off leaves notifications on', r.notifications.enabled === true, r.notifications);
}

{
  const r = load({ notifications: { enabled: false, soundEnabled: true, soundVolume: 0.5, position: 'top-right' } });
  check('already muted stays muted', r.notifications.enabled === false, r.notifications);
}

{
  const r = load({ notifications: { enabled: true, onlyLongTasks: true, soundEnabled: true, soundVolume: 0.5, position: 'top-right' } });
  check('onlyLongTasks is dropped', !('onlyLongTasks' in r.notifications), r.notifications);
  check('onlyLongTasks does not mute', r.notifications.enabled === true, r.notifications);
}

{
  const r = load({ notifications: { enabled: true } });
  check('missing sub-tree fields fall back to defaults', r.notifications.position === 'top-right', r.notifications);
  check('sound volume falls back too', r.notifications.soundVolume === 0.5, r.notifications);
}

{
  const r = load({ terminal: { fontSize: 20 } });
  check('terminal keeps the persisted value', r.terminal.fontSize === 20, r.terminal);
  check('terminal fills the rest from defaults', r.terminal.scrollback === DEFAULT_SETTINGS.terminal.scrollback, r.terminal);
}


{
  const r = load({ restoreSession: false, startupBehavior: 'restore-session' });
  check('restoreSession:false becomes empty', r.startupBehavior === 'empty', r.startupBehavior);
  check('restoreSession key is gone', !('restoreSession' in (r as Record<string, unknown>)), Object.keys(r));
}

{
  const r = load({ restoreSession: true, startupBehavior: 'restore-session' });
  check('restoreSession:true restores', r.startupBehavior === 'restore-session', r.startupBehavior);
}

{
  const r = load({ startupBehavior: 'project-manager' });
  check('project-manager normalises to restore', r.startupBehavior === 'restore-session', r.startupBehavior);
}

{
  const r = load({ startupBehavior: 'last-project' });
  check('last-project normalises to restore', r.startupBehavior === 'restore-session', r.startupBehavior);
}

{
  const r = load({ startupBehavior: 'empty' });
  check('empty is preserved', r.startupBehavior === 'empty', r.startupBehavior);
}

{
  const r = load({ restoreSession: false, startupBehavior: 'project-manager' });
  check('restoreSession:false beats a stale behavior', r.startupBehavior === 'empty', r.startupBehavior);
}


{
  const r = load({
    shortcuts: [
      { id: 'closeTerminal', label: 'Close Terminal', keys: 'Ctrl+W', category: 'Terminal' },
      { id: 'focusInput', label: 'Focus Input', keys: 'Ctrl+L', category: 'Navigation' },
      { id: 'newTerminal', label: 'New Terminal', keys: 'Ctrl+T', category: 'Terminal' },
    ],
  });
  check('phantom bindings do not survive', !r.shortcuts.some((s) => s.id === 'closeTerminal' || s.id === 'focusInput'), r.shortcuts.map((s) => s.id));
  check('list matches DEFAULT_SHORTCUTS length', r.shortcuts.length === DEFAULT_SHORTCUTS.length, r.shortcuts.length);
  check('a persisted rebind is honoured', r.shortcuts.find((s) => s.id === 'newTerminal')?.keys === 'Ctrl+T', r.shortcuts.find((s) => s.id === 'newTerminal'));
  check('a default absent from the file still appears', r.shortcuts.some((s) => s.id === 'saveProjectAs'), r.shortcuts.map((s) => s.id));
  check('labels come from defaults, not the file', r.shortcuts.every((s) => DEFAULT_SHORTCUTS.some((d) => d.id === s.id && d.label === s.label)), r.shortcuts);
}

{
  const r = load({ shortcuts: 'not an array' });
  check('a corrupt shortcuts value falls back to defaults', r.shortcuts.length === DEFAULT_SHORTCUTS.length, r.shortcuts);
}

{
  const r = load({ shortcuts: [null, { id: 'newTerminal' }, { keys: 'Ctrl+X' }] });
  check('malformed entries are ignored', r.shortcuts.find((s) => s.id === 'newTerminal')?.keys === 'Ctrl+N', r.shortcuts.find((s) => s.id === 'newTerminal'));
}


for (const [name, raw] of [['null', null], ['undefined', undefined], ['empty object', {}]] as const) {
  const r = load(raw);
  check(`${name} yields defaults`, r.theme === DEFAULT_SETTINGS.theme && r.startupBehavior === 'restore-session', r.startupBehavior);
}

{
  const raw = { restoreSession: false, notifications: { enabled: true, doNotDisturb: true } };
  const once = migrateSettings(raw);
  const twice = migrateSettings(once);
  check('migration is idempotent', JSON.stringify(once) === JSON.stringify(twice), { once, twice });
}

{
  const r = load({ safeMode: true, keepSignedIn: true, appLanguage: 'sr', theme: 'dark', autosaveIntervalMs: 45000 });
  check('unknown keys do not disturb known ones', r.theme === 'dark' && r.autosaveIntervalMs === 45000, r);
}


{
  const onDisk = { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, defaultCwd: 'D:\\work' } };
  const r = mergeSettings(onDisk, { terminal: { fontSize: 18 } as never });
  check('a sibling write keeps the cwd', r.terminal?.defaultCwd === 'D:\\work', r.terminal);
  check('and still applies its own change', r.terminal?.fontSize === 18, r.terminal);
  check('and leaves untouched fields alone', r.terminal?.cursorBlink === DEFAULT_SETTINGS.terminal.cursorBlink, r.terminal);
}

{
  const onDisk = { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, defaultCwd: 'D:\\work' } };
  const r = mergeSettings(onDisk, { terminal: { ...DEFAULT_SETTINGS.terminal, fontSize: 18 } });
  check('a whole-sub-tree write still overwrites siblings', r.terminal?.defaultCwd === '', r.terminal?.defaultCwd);
}

{
  const onDisk = { ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, fontSize: 20 } };
  const r = mergeSettings(onDisk, { theme: 'light' });
  check('an unrelated top-level write touches nothing else', r.terminal.fontSize === 20 && r.theme === 'light', { theme: r.theme, fontSize: r.terminal.fontSize });
}

{
  const onDisk = { ...DEFAULT_SETTINGS, shortcuts: [{ id: 'a' }, { id: 'b' }] as never };
  const r = mergeSettings(onDisk, { shortcuts: [{ id: 'a' }] as never });
  check('arrays replace rather than merge', r.shortcuts?.length === 1, r.shortcuts);
  check('replacing an array keeps sibling keys', r.theme === DEFAULT_SETTINGS.theme, r.theme);
}

{
  const r = mergeSettings(DEFAULT_SETTINGS, { shortcuts: [] });
  check('an empty array is a real value, not a no-op', r.shortcuts.length === 0, r.shortcuts.length);
}

{
  const onDisk = { ...DEFAULT_SETTINGS };
  delete (onDisk as Record<string, unknown>).notifPrefs;
  const r = mergeSettings(onDisk as typeof DEFAULT_SETTINGS, { notifPrefs: { perTypeEnabled: { build: false } } });
  check('a missing sub-tree is written whole', r.notifPrefs?.perTypeEnabled?.build === false, r.notifPrefs);
}

{
  const r = mergeSettings(DEFAULT_SETTINGS, { agentLog: undefined });
  check('an explicit undefined is not merged into an object', r.agentLog === undefined, r.agentLog);
}


function simulateDisk(file: Record<string, unknown>, patch: Record<string, unknown>) {
  const merged = mergeSettings(file as never, patch as never);
  return JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
}

function launch(file: Record<string, unknown>) {
  const { settings, cleanup } = migrateSettingsWithCleanup(file);
  const nextFile = cleanup ? simulateDisk(file, cleanup) : file;
  return { inMemory: { ...DEFAULT_SETTINGS, ...settings }, file: nextFile };
}

{
  let file: Record<string, unknown> = {
    notifications: { enabled: true, doNotDisturb: true, soundEnabled: true, soundVolume: 0.5, position: 'top-right' },
  };

  const first = launch(file);
  check('DND: first launch mutes', first.inMemory.notifications.enabled === false, first.inMemory.notifications);
  file = first.file;
  const notif = file.notifications as Record<string, unknown>;
  check('DND: the key is erased from the file', !('doNotDisturb' in notif), notif);
  check('DND: the mute is written to the file', notif.enabled === false, notif);

  file = simulateDisk(file, { notifications: { ...notif, enabled: true } });
  const second = launch(file);
  check('DND: turning it back on survives the next launch', second.inMemory.notifications.enabled === true, second.inMemory.notifications);
}

{
  let file: Record<string, unknown> = { restoreSession: false, startupBehavior: 'restore-session' };

  const first = launch(file);
  check('restoreSession: first launch starts empty', first.inMemory.startupBehavior === 'empty', first.inMemory.startupBehavior);
  file = first.file;
  check('restoreSession: the key is erased from the file', !('restoreSession' in file), Object.keys(file));
  check('restoreSession: the derived choice is written', file.startupBehavior === 'empty', file.startupBehavior);

  file = simulateDisk(file, { startupBehavior: 'restore-session' });
  const second = launch(file);
  check('restoreSession: the new choice survives the next launch', second.inMemory.startupBehavior === 'restore-session', second.inMemory.startupBehavior);
}

{
  const clean = { theme: 'dark', startupBehavior: 'restore-session', notifications: { enabled: true } };
  const { cleanup } = migrateSettingsWithCleanup(clean);
  check('a clean file produces no cleanup patch', cleanup === null, cleanup);
}

{
  const { cleanup } = migrateSettingsWithCleanup({ safeMode: true, keepSignedIn: true, ai: { enabled: true } });
  const file = simulateDisk({ safeMode: true, keepSignedIn: true, ai: { enabled: true } }, cleanup!);
  check('dead keys are erased', !('safeMode' in file) && !('keepSignedIn' in file) && !('ai' in file), Object.keys(file));
}

{
  const first = launch({ restoreSession: false, notifications: { enabled: true, doNotDisturb: true } });
  const second = launch(first.file);
  check('the cleanup converges', JSON.stringify(first.file) === JSON.stringify(second.file), { first: first.file, second: second.file });
  check('and stops producing patches', migrateSettingsWithCleanup(second.file).cleanup === null, migrateSettingsWithCleanup(second.file).cleanup);
}


{
  const r = load({ theme: 'dark' });
  check('a file from before the chats folder existed has none chosen', r.chat?.folder === '', r.chat);
}

{
  const r = load({ chat: { folder: 'D:/Chats' } });
  check('a chosen chats folder survives the load', r.chat?.folder === 'D:/Chats', r.chat);
}

{
  const r = load({ chat: {} });
  check('an empty chat sub-tree fills from defaults', r.chat?.folder === '', r.chat);
}

{
  const { cleanup } = migrateSettingsWithCleanup({ chat: { folder: 'D:/Chats' } });
  check('the chats folder needs no cleanup patch', cleanup === null, cleanup);
  const once = migrateSettings({ chat: { folder: 'D:/Chats' } });
  check('chats folder migration is idempotent', JSON.stringify(once) === JSON.stringify(migrateSettings(once)), once);
}


{
  const r = load({ theme: 'dark' });
  check('a file from before the switch has the local history off (opt-in)', r.privacy?.localDiagnostics === false, r.privacy);
}

{
  const r = load({ privacy: { localDiagnostics: true } });
  check('an explicit opt-in survives the load', r.privacy?.localDiagnostics === true, r.privacy);
}

{
  const r = load({ privacy: {} });
  check('an empty privacy sub-tree fills from defaults (off)', r.privacy?.localDiagnostics === false, r.privacy);
}

{
  const { cleanup } = migrateSettingsWithCleanup({ privacy: { localDiagnostics: true } });
  check('privacy needs no cleanup patch', cleanup === null, cleanup);
  const once = migrateSettings({ privacy: { localDiagnostics: true } });
  check('privacy migration is idempotent', JSON.stringify(once) === JSON.stringify(migrateSettings(once)), once);
}

{
  const onDisk = { ...DEFAULT_SETTINGS, theme: 'light' as const };
  const r = mergeSettings(onDisk, { privacy: { localDiagnostics: true } });
  check('the toggle patch lands and leaves neighbours alone', r.privacy?.localDiagnostics === true && r.theme === 'light', { privacy: r.privacy, theme: r.theme });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
