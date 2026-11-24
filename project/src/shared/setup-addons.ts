import { HOOK_ADDONS, type HookAddonSnapshot, type HookAddonMutation } from './addons';
import type { SetupOutcome } from './setup-plan';

export function setupHookCandidates(snapshot: HookAddonSnapshot | null, chosenTools: ReadonlySet<string>): string[] {
  if (!snapshot?.available) return [];
  return snapshot.providers.filter(row => (row.cliAvailable || chosenTools.has(`cli:${row.id}`))
    && (row.configuration === 'missing' || row.configuration === 'outdated'
      || (row.configuration === 'current' && (!snapshot.listener.listening || !snapshot.nodeAvailable)))).map(row => row.id);
}

export function hookSkipConsequence(id: string): string {
  if (['claude', 'codex', 'opencode'].includes(id)) return 'Without this hook, Focus cannot follow precise file activity from this agent.';
  return 'Without this hook, automatic turn-completion signals from this agent are unavailable.';
}

export async function runSetupHooks(ids: readonly string[], deps: {
  load: () => Promise<HookAddonSnapshot>;
  install: (id: string) => Promise<HookAddonMutation>;
  cancelled: () => boolean;
  progress: (name: string) => void;
}): Promise<SetupOutcome[]> {
  const outcomes: SetupOutcome[] = [];
  let snapshot = await deps.load();
  for (const id of [...new Set(ids)]) {
    const definition = HOOK_ADDONS.find(row => row.id === id);
    if (!definition) continue;
    const outcome = { id: `hook:${id}`, name: `${definition.name} hook`, ok: false };
    if (deps.cancelled()) { outcomes.push({ ...outcome, error: 'Skipped after Stop was requested.' }); continue; }
    if (!snapshot.available) { outcomes.push({ ...outcome, error: snapshot.error || 'Hook setup is unavailable in this running build.' }); continue; }
    const row = snapshot.providers.find(row => row.id === id);
    if (!row?.cliAvailable) { outcomes.push({ ...outcome, error: 'Install this agent first, then enable its hook in Addons.' }); continue; }
    if (row.configuration === 'conflict' || row.configuration === 'error') {
      outcomes.push({ ...outcome, error: row.error || 'This configuration needs review in Addons.' }); continue;
    }
    if (row.configuration === 'current' && snapshot.nodeAvailable && snapshot.listener.listening) { outcomes.push({ ...outcome, ok: true }); continue; }
    deps.progress(outcome.name);
    try {
      const result = await deps.install(id);
      snapshot = result.snapshot;
      const after = snapshot.providers.find(row => row.id === id);
      const ok = result.ok && snapshot.available && snapshot.nodeAvailable && after?.cliAvailable === true
        && after.configuration === 'current' && snapshot.listener.listening;
      outcomes.push({ ...outcome, ok, error: ok ? undefined : result.error || 'The hook could not be verified. Check Addons.' });
    } catch {
      outcomes.push({ ...outcome, error: 'Installation failed. Retry this hook in Addons.' });
      snapshot = await deps.load();
    }
  }
  return outcomes;
}
