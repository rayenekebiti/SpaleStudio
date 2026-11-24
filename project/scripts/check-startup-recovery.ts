import assert from 'node:assert/strict';
import { isStartupModuleNetworkError, reserveStartupReload, scheduleStartupRecovery, STARTUP_RELOAD_KEY } from '../src/renderer/lib/startup-recovery';
const network = new TypeError('Failed to fetch dynamically imported module: http://localhost:5180/App.tsx');
let encoded: string | null = null;
const storage = { getItem: () => encoded, setItem: (_key: string, value: string) => { encoded = value; } };
assert.equal(isStartupModuleNetworkError(network), true);
for (const error of [new Error('render failed'), new TypeError('Cannot read properties of undefined'), new Error('Network request failed while saving')]) assert.equal(isStartupModuleNetworkError(error), false);
assert.equal(reserveStartupReload(storage, 1000), true);
assert.equal(reserveStartupReload(storage, 1100), true);
assert.equal(reserveStartupReload(storage, 1200), false);
assert.equal(reserveStartupReload(storage, 301000), true, 'Five-minute window permits a later bounded recovery');
assert.equal(reserveStartupReload({ getItem: () => { throw Error('denied'); }, setItem: () => {} }, 1), false);
assert.equal(reserveStartupReload({ getItem: () => null, setItem: () => { throw Error('quota'); } }, 1), false);
for (const invalid of ['broken', 'null', '{}', '{"version":1,"startedAt":-1,"attempts":20}', '{"version":1,"startedAt":5000,"attempts":0}']) {
  encoded = invalid; assert.equal(reserveStartupReload(storage, 1000), false);
}
encoded = null;
let allowed = true, reloads = 0, scheduled = 0;
let pending: (() => void) | undefined;
const ports = { allowed: () => allowed, storage: () => storage, now: () => 1000,
  reload: () => { reloads++; }, later: (callback: () => void) => { scheduled++; pending = callback; return () => { pending = undefined; }; } };
const cancel = scheduleStartupRecovery(network, ports);
assert.equal(scheduled, 1); assert.equal(encoded, null, 'Scheduling/StrictMode does not consume reload budget');
cancel(); assert.equal(pending, undefined); assert.equal(reloads, 0);
scheduleStartupRecovery(network, ports); allowed = false; pending?.();
assert.equal(reloads, 0, 'Workspace commit or dirty state during delay blocks reload');
assert.equal(encoded, null, 'Denied recovery consumes no budget');
const before = scheduled;
scheduleStartupRecovery(network, ports);
scheduleStartupRecovery(new Error('render crash'), { ...ports, allowed: () => true });
assert.equal(scheduled, before, 'Postcommit and general render failures never schedule reload');
allowed = true;
for (let attempt = 0; attempt < 4; attempt++) { scheduleStartupRecovery(network, ports); pending?.(); }
assert.equal(reloads, 2, 'Repeated failures stop after two reloads');
assert.equal(JSON.parse(encoded!).attempts, 2);
const budgetBeforeCommit = encoded;
allowed = false; scheduleStartupRecovery(network, ports);
assert.equal(encoded, budgetBeforeCommit, 'Successful workspace commit never clears the loop budget');
assert.equal(STARTUP_RELOAD_KEY, 'spalestudio:startup-reloads:v1');
console.log('PASS startup recovery: import classification, finite persisted budget, blocked storage, timer cleanup, successful commit and postcommit/dirty protection');
