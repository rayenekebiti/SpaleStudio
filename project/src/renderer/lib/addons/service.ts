import { HOOK_ADDONS, HOOK_BUNDLE_REVISION, type HookAddonSnapshot, type HookAddonMutation, type HookConfigurationState } from '../../../shared/addons';
import { cliReportCode } from '../cli-report-code';

let snapshot: HookAddonSnapshot | null = null;
let busy: readonly string[] = [];
const listeners = new Set<() => void>();
let pendingRead: Promise<HookAddonSnapshot> | null = null;
let mutations: Promise<unknown> = Promise.resolve();
const emit = () => { for (const listener of [...listeners]) listener(); };
export const subscribeHookAddons = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getHookAddonSnapshot = (): HookAddonSnapshot | null => snapshot;
export const getHookAddonBusy = (): readonly string[] => busy;
function unavailable(error: string): HookAddonSnapshot {
  return { schema: 1, bundleRevision: HOOK_BUNDLE_REVISION, available: false, nodeAvailable: false, error,
    listener: { listening: false, error }, providers: HOOK_ADDONS.map(row => ({ ...row,
      capabilities: [...row.capabilities], cliAvailable: false, configuration: 'error', state: 'error', error })) };
}
const configurations = new Set<HookConfigurationState>(['current', 'missing', 'outdated', 'conflict', 'error']);
export function normalizeHookSnapshot(value: unknown): HookAddonSnapshot {
  const v = value as HookAddonSnapshot | undefined;
  if (!v || v.schema !== 1 || v.bundleRevision !== HOOK_BUNDLE_REVISION || v.available !== true || typeof v.nodeAvailable !== 'boolean' ||
      !v.listener || typeof v.listener.listening !== 'boolean' || !Array.isArray(v.providers)) {
    return unavailable('This running Studio build does not support this add-on bundle yet.');
  }
  const rows = HOOK_ADDONS.map(expected => {
    const matches = v.providers.filter(row => row?.id === expected.id);
    const row = matches.length === 1 ? matches[0] : null;
    if (!row || typeof row.cliAvailable !== 'boolean' || !configurations.has(row.configuration)
        || (row.canCompose !== undefined && (typeof row.canCompose !== 'boolean' || (row.canCompose && (row.id !== 'codex' || row.configuration !== 'conflict')))) ||
        row.state !== (row.cliAvailable ? row.configuration : 'provider-missing')) {
      return { ...expected, capabilities: [...expected.capabilities], cliAvailable: false,
        configuration: 'error' as const, state: 'error' as const, error: 'The native status could not be verified.' };
    }
    return { ...row, name: expected.name, capabilities: [...expected.capabilities] };
  });
  return { ...v, providers: rows };
}
export function loadHookAddons(): Promise<HookAddonSnapshot> {
  if (pendingRead) return pendingRead;
  pendingRead = (async () => {
    try {
      const method = window.spalestudio?.addonsHooksStatus;
      snapshot = method ? normalizeHookSnapshot(await method()) : unavailable('This running Studio build does not support add-on setup yet.');
    } catch (cause) {
      const message = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : '';
      snapshot = unavailable(message === 'addonsHooksStatus is not available in this build.'
        ? 'This running Studio build does not include hook status support. Update or rebuild the native app, then restart Studio. Your existing hook configuration has not been changed.'
        : 'Could not read add-on status from the running Studio build.');
    }
    emit();
    return snapshot;
  })().finally(() => { pendingRead = null; });
  return pendingRead;
}
export type HookAddonPhase = 'installing' | 'verifying' | 'complete';
function mutate(id: string, install: boolean, onPhase?: (phase: HookAddonPhase) => void): Promise<HookAddonMutation> {
  if (!HOOK_ADDONS.some(row => row.id === id)) return Promise.resolve({ ok: false, error: 'Unknown hook add-on.', snapshot: snapshot ?? unavailable('Add-on status has not been loaded.') });
  if (busy.includes(id)) return Promise.resolve({ ok: false, error: 'This add-on is already being changed.', snapshot: snapshot ?? unavailable('Add-on status has not been loaded.') });
  busy = [...busy, id]; emit();
  const run = mutations.catch(() => undefined).then(async (): Promise<HookAddonMutation> => {
    let ok = false, error: string | undefined;
    const phase = (value: HookAddonPhase) => { try { onPhase?.(value); } catch { } };
    phase('installing');
    try {
      const method = install ? window.spalestudio?.addonsHooksInstall : window.spalestudio?.addonsHooksUninstall;
      if (!method) throw new Error('This running Studio build does not support add-on setup yet.');
      const result = await method(id);
      ok = result?.ok === true;
      error = typeof result?.error === 'string' ? result.error : undefined;
      if (!ok && !error) error = 'The hook change could not be completed.';
    } catch { error = 'The hook change could not be completed by this running Studio build.'; }
    if (ok) phase('verifying');
    if (pendingRead) await pendingRead;
    const fresh = await loadHookAddons();
    const row = fresh.providers.find(row => row.id === id);
    const verified = fresh.available && row && (install ? row.configuration === 'current' && row.cliAvailable && fresh.nodeAvailable && fresh.listener.listening : row.configuration === 'missing' || (ok && row.id === 'codex' && row.configuration === 'conflict' && row.canCompose === true));
    if (!verified && ok) { ok = false; error = 'The change finished, but its resulting state could not be verified. Refresh to check it.'; }
    if (ok && verified) phase('complete');
    return { ok, error, snapshot: fresh };
  }).finally(() => { busy = busy.filter(value => value !== id); emit(); });
  mutations = run;
  return run;
}
export const installHookAddon = (id: string, onPhase?: (phase: HookAddonPhase) => void): Promise<HookAddonMutation> => mutate(id, true, onPhase);

let autoUpdateStarted = false;
export const hookStateCode = (state: string | undefined): number =>
  ({ current: 1, outdated: 2, missing: 3, conflict: 4, error: 5, 'provider-missing': 6 } as Record<string, number>)[state ?? ''] ?? 0;
export async function autoUpdateOutdatedHooks(): Promise<void> {
  if (autoUpdateStarted) return;
  autoUpdateStarted = true;
  const current = await loadHookAddons();
  if (!current.available) return;
  for (const row of current.providers.filter(row => row.configuration === 'outdated')) {
    let result: 1 | 2 | 3 = 3;
    let after = row.configuration as string;
    if (current.nodeAvailable && row.cliAvailable && !busy.includes(row.id)) {
      const outcome = await installHookAddon(row.id);
      result = outcome.ok ? 1 : 2;
      after = outcome.snapshot.providers.find(item => item.id === row.id)?.configuration ?? 'error';
    }
    const part = Number((row as { outdatedPart?: unknown }).outdatedPart) || 0;
    void import('../../stores/diagnostic-report-store').then(({ recordDiagnostic }) => recordDiagnostic('app-error', {
      schema: 1, component: 'application', operation: 'load-hooks', errorType: 'Error', errorCode: 'hooks-auto-update', stack: [],
      facts: { hooksCli: cliReportCode(row.id), hooksResult: result, hooksPart: part, hooksAfter: hookStateCode(after),
        hooksNode: current.nodeAvailable ? 1 : 0, hooksWhere: 1 } })).catch(() => {});
  }
}
export const uninstallHookAddon = (id: string): Promise<HookAddonMutation> => mutate(id, false);
