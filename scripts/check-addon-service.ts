import assert from 'node:assert/strict';
import { HOOK_ADDONS, HOOK_BUNDLE_REVISION, type HookAddonSnapshot } from '../src/shared/addons';
import { normalizeHookSnapshot, loadHookAddons, installHookAddon, uninstallHookAddon, subscribeHookAddons, getHookAddonSnapshot, getHookAddonBusy } from '../src/renderer/lib/addons/service';
let checks = 0;
function check(name: string, condition: unknown) { assert.ok(condition, name); checks++; console.log(`ok ${name}`); }
const fresh = (): HookAddonSnapshot => ({ schema: 1, bundleRevision: HOOK_BUNDLE_REVISION, available: true, nodeAvailable: true,
  listener: { listening: false }, providers: HOOK_ADDONS.map(p => ({ ...p, capabilities: [...p.capabilities], cliAvailable: true, configuration: 'missing', state: 'missing' })) });
async function main() {
  if (process.argv.includes('--unavailable')) {
    let failure: unknown = 'addonsHooksStatus is not available in this build.', writes = 0;
    (globalThis as any).window = { spalestudio: {
      addonsHooksStatus: async () => { if (failure) throw failure; return fresh(); },
      addonsHooksInstall: async () => { writes++; }, addonsHooksUninstall: async () => { writes++; },
    } };
    let status = await loadHookAddons();
    check('exact old-build rejection explains the native update and restart', !status.available && status.error?.includes('Update or rebuild the native app, then restart Studio.'));
    check('unreadable status does not claim hooks are uninstalled', status.error?.includes('configuration has not been changed') && status.providers.every(row => row.configuration === 'error'));
    failure = new Error('addonsHooksStatus is not available in this build.');
    check('the same native rejection wrapped as an Error stays actionable', (await loadHookAddons()).error === status.error);
    for (const cause of [new Error('offline'), 'addonsHooksInstall is not available in this build.']) {
      failure = cause; status = await loadHookAddons();
      check('other failures retain the generic read-error behavior: ' + String(cause), status.error === 'Could not read add-on status from the running Studio build.');
    }
    failure = null; status = await loadHookAddons();
    check('successful native status still supplies real configuration states without writes', status.available && status.providers.every(row => row.configuration === 'missing') && writes === 0);
    console.log(`${checks} focused unavailable-build service checks passed`); return;
  }
  check('older native payload never becomes installed', !normalizeHookSnapshot({ installed: true }).available);
  check('different native bundle is explicitly unavailable', !normalizeHookSnapshot({ ...fresh(), bundleRevision: 'older' }).available);
  const absent = fresh(); absent.providers = [];
  check('missing native provider rows remain unverified', normalizeHookSnapshot(absent).providers.every(p => p.configuration === 'error'));
  const disabled = fresh(); disabled.providers[0] = { ...disabled.providers[0], configuration: 'conflict', state: 'conflict' };
  check('disabled/custom configuration stays a conflict', normalizeHookSnapshot(disabled).providers[0].state === 'conflict');
  const composable = fresh(); composable.providers[1] = { ...composable.providers[1], configuration: 'conflict', state: 'conflict', canCompose: true };
  check('native verified Codex composition capability survives normalization', normalizeHookSnapshot(composable).providers[1].canCompose === true);
  const invalidCompose = structuredClone(composable); (invalidCompose.providers[1] as any).canCompose = 'true';
  check('malformed composition capability cannot enable a mutation', normalizeHookSnapshot(invalidCompose).providers[1].state === 'error');
  const foreignCompose = fresh(); foreignCompose.providers[0] = { ...foreignCompose.providers[0], configuration: 'conflict', state: 'conflict', canCompose: true };
  check('composition is restricted to the supported provider', normalizeHookSnapshot(foreignCompose).providers[0].state === 'error');
  const noNode = fresh(); noNode.nodeAvailable = false; noNode.providers[0].configuration = 'current'; noNode.providers[0].state = 'current';
  check('Node availability is separate from actual configured bytes', !normalizeHookSnapshot(noNode).nodeAvailable && normalizeHookSnapshot(noNode).providers[0].configuration === 'current');
  let native = fresh(), reads = 0, writes = 0, running = 0, maxRunning = 0, notifications = 0;
  const deferred: Array<() => void> = [];
  const bridge = {
    addonsHooksStatus: async () => { reads++; return structuredClone(native); },
    addonsHooksInstall: async (id: string) => {
      writes++; running++; maxRunning = Math.max(maxRunning, running);
      await new Promise<void>(resolve => deferred.push(resolve));
      const row = native.providers.find(p => p.id === id)!;
      row.configuration = 'current'; row.state = 'current'; native.listener.listening = true;
      running--; return { ok: true, snapshot: structuredClone(native) };
    },
    addonsHooksUninstall: async (id: string) => {
      writes++; const row = native.providers.find(p => p.id === id)!;
      row.configuration = 'missing'; row.state = 'missing'; return { ok: true, snapshot: structuredClone(native) };
    },
  };
  (globalThis as any).window = { spalestudio: bridge };
  const off = subscribeHookAddons(() => notifications++);
  await Promise.all([loadHookAddons(), loadHookAddons()]);
  check('parallel loads are coalesced and have no writes', reads === 1 && writes === 0);
  const before = getHookAddonSnapshot();
  const a = installHookAddon('claude'), b = installHookAddon('codex');
  check('all surfaces immediately see pending IDs', getHookAddonBusy().join(',') === 'claude,codex');
  check('pending mutation does not optimistically change installed status', getHookAddonSnapshot() === before && before?.providers[0].state === 'missing');
  check('duplicate same-provider mutation is rejected', !(await installHookAddon('claude')).ok);
  await new Promise(resolve => setTimeout(resolve, 0)); deferred.shift()!(); await a;
  await new Promise(resolve => setTimeout(resolve, 0)); deferred.shift()!(); await b;
  check('different provider writes are serialized', maxRunning === 1 && writes === 2);
  check('fresh state is verified after each mutation', reads === 3 && getHookAddonSnapshot()?.providers.slice(0,2).every(p => p.configuration === 'current'));
  check('busy clears only after verified response', getHookAddonBusy().length === 0);
  await uninstallHookAddon('claude');
  check('remove refreshes actual native configuration', getHookAddonSnapshot()?.providers[0].configuration === 'missing');
  const oldUninstall = bridge.addonsHooksUninstall;
  bridge.addonsHooksUninstall = async () => {
    const row = native.providers.find(p => p.id === 'codex')!;
    row.configuration = 'conflict'; row.state = 'conflict'; row.canCompose = true;
    return { ok: true, snapshot: structuredClone(native) };
  };
  check('verified removal may restore the original custom Codex notification', (await uninstallHookAddon('codex')).ok);
  bridge.addonsHooksUninstall = async () => ({ ok: false, snapshot: structuredClone(native) });
  check('custom configuration cannot turn a failed removal into success', !(await uninstallHookAddon('codex')).ok);
  bridge.addonsHooksUninstall = oldUninstall;
  const oldInstall = bridge.addonsHooksInstall;
  bridge.addonsHooksInstall = async () => ({ ok: true, snapshot: fresh() });
  const failed = await installHookAddon('claude');
  check('success result without changed native configuration is not success', !failed.ok && !!failed.error);
  bridge.addonsHooksInstall = async () => { throw new Error('transport failed'); };
  const transport = await installHookAddon('opencode');
  check('transport failure refreshes state and clears busy', !transport.ok && getHookAddonBusy().length === 0);
  bridge.addonsHooksInstall = oldInstall;
  native = fresh(); native.providers[0] = { ...native.providers[0], configuration: 'current', state: 'provider-missing', cliAvailable: false };
  check('leftover config does not claim CLI exists', normalizeHookSnapshot(native).providers[0].state === 'provider-missing');
  bridge.addonsHooksStatus = async () => { throw new Error('older native unknown command'); };
  check('running old native bridge rejection is explicit', !(await loadHookAddons()).available);
  const lastNotifications = notifications; off(); await loadHookAddons();
  check('unsubscribed surfaces receive no late update', notifications === lastNotifications);
  check('unknown provider cannot invoke native mutation', !(await installHookAddon('unknown')).ok);
  console.log(`\n${checks} addon service checks passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
