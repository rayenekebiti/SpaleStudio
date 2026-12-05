import assert from 'node:assert/strict';
import { boundedTail, boundedHead, estimateBytes, stringBytes } from '../src/renderer/lib/byte-budget';
import { cleanCacheEvictions } from '../src/renderer/lib/clean-cache';
import { migrateSettings } from '../src/shared/settings-migration';
import { DEFAULT_RESOURCE_SETTINGS } from '../src/shared/resource-types';
import type { ResourceAdmission, ResourceRequest } from '../src/shared/resource-types';

async function main() {
  assert.equal(stringBytes('\u{1F600}a'), 6, 'UTF-16 payload accounting includes surrogate pairs');
  assert.deepEqual(boundedTail(['old', 'n'.repeat(20), 'new'], 3, 12, stringBytes), ['old', 'new']);
  assert.deepEqual(boundedHead(['new', 'middle', 'old'], 2, 18), ['new', 'middle']);
  const cyclic: { value: string; self?: unknown } = { value: 'x'.repeat(100) }; cyclic.self = cyclic;
  assert.ok(estimateBytes(cyclic) < 1000, 'cyclic data cannot recurse indefinitely');
  const resources = [
    { id: 'dirty', bytes: 100, lastAccessed: 0, pinned: true },
    { id: 'old-clean', bytes: 100, lastAccessed: 1, pinned: false },
    { id: 'visible', bytes: 100, lastAccessed: 3, pinned: true },
    { id: 'recent-clean', bytes: 100, lastAccessed: 2, pinned: false },
  ];
  assert.deepEqual(cleanCacheEvictions(resources, 300), ['old-clean']);
  assert.deepEqual(cleanCacheEvictions(resources, 0), ['old-clean', 'recent-clean'], 'unachievable budget cannot evict dirty or visible work');
  assert.equal(migrateSettings({ performance: { lowCpu: true } }).performance?.lowCpu, true);
  assert.equal(migrateSettings({ performance: { lowCpu: true } }).performance?.mode, 'auto');
  assert.equal(DEFAULT_RESOURCE_SETTINGS.queueAgents, true);
  assert.equal(DEFAULT_RESOURCE_SETTINGS.concurrentAgents, null);

  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const cancelled: string[] = [];
  let admit = false;
  (globalThis as unknown as { window: unknown }).window = { spalestudio: {
    onResourceUpdate(callback: () => void) { listeners.add(callback); return () => listeners.delete(callback); },
    async resourceRequest(request: ResourceRequest): Promise<ResourceAdmission> { calls.push(request.id); return admit ? { status: 'admitted', ticket: request.id, reason: '' } : { status: 'queued', reason: 'Commit reserve' }; },
    async resourceCancel(scope: { id: string }) { cancelled.push(scope.id); },
  } };
  const { awaitResourceAdmission } = await import('../src/renderer/lib/resource-client');
  let wasQueued!: () => void;
  const queued = new Promise<void>(resolve => { wasQueued = resolve; });
  const waiting = awaitResourceAdmission({ id: 'same-request', owner: 'ws', provider: 'codex', priority: 'swarm' }, undefined, wasQueued);
  await queued;
  admit = true; for (const callback of listeners) callback();
  assert.equal(await waiting, 'same-request', 'pressure recovery wakes queued launch');
  assert.deepEqual(calls, ['same-request', 'same-request'], 'retry never creates a new queue identity');
  assert.deepEqual(cancelled, [], 'admitted lease stays owned by native process lifecycle');
  assert.equal(listeners.size, 0, 'completion removes subscription');
  admit = false;
  const abort = new AbortController();
  await assert.rejects(awaitResourceAdmission({ id: 'cancelled', owner: 'ws', provider: 'claude', priority: 'swarm' }, abort.signal, () => abort.abort()), { name: 'AbortError' });
  assert.deepEqual(cancelled, ['cancelled']);
  assert.equal(listeners.size, 0, 'abort removes subscription');
  const { awaitTerminalExecution, parkTerminalExecution, tryTerminalExecution } = await import('../src/renderer/lib/resource-client');
  const exits = new Set<(id: string) => void>();
  const executionCalls: string[] = [];
  let executionReady = false;
  const api = window.spalestudio;
  api.onTerminalExit = callback => { exits.add(callback); return () => exits.delete(callback); };
  api.terminalAcquireExecution = async id => {
    executionCalls.push(id + ':acquire');
    return { ok: executionReady, queued: !executionReady, reason: 'Commit reserve' };
  };
  api.terminalCancelExecution = async id => { executionCalls.push(id + ':cancel'); return { ok: true }; };
  let resumed = false;
  const resident = awaitTerminalExecution('original-cli', undefined, () => { resumed = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(resumed, true);
  executionReady = true; for (const callback of [...listeners]) callback();
  await resident;
  assert.deepEqual(executionCalls, ['original-cli:acquire', 'original-cli:acquire']);
  assert.equal(listeners.size, 0); assert.equal(exits.size, 0);
  executionReady = false;
  const residentAbort = new AbortController();
  await assert.rejects(awaitTerminalExecution('cancel-cli', residentAbort.signal, () => residentAbort.abort()), { name: 'AbortError' });
  assert.equal(executionCalls.at(-1), 'cancel-cli:cancel');
  const exiting = awaitTerminalExecution('exit-cli');
  await new Promise(resolve => setTimeout(resolve, 0));
  for (const callback of [...exits]) callback('exit-cli');
  await assert.rejects(exiting, { name: 'AbortError' });
  let current = true;
  const replaced = awaitTerminalExecution('old-identity', undefined, undefined, () => current);
  await new Promise(resolve => setTimeout(resolve, 0));
  current = false; for (const callback of [...listeners]) callback();
  await assert.rejects(replaced, { name: 'AbortError' });
  assert.equal(executionCalls.at(-1), 'old-identity:cancel');
  assert.equal(listeners.size, 0); assert.equal(exits.size, 0);
  assert.equal((await tryTerminalExecution('held-cli')).queued, true, 'held input returns immediately while keeping its native queue request');
  delete api.terminalAcquireExecution;
  assert.equal((await parkTerminalExecution('old-shell', 1, 2)).ok, false, 'missing support preserves the active resident lease');
  await awaitTerminalExecution('old-shell');
  const { createTerminalExecutionIntent, tryTerminalExecutionIntent, awaitTerminalExecutionIntent } = await import('../src/renderer/lib/resource-client');
  const exactA = createTerminalExecutionIntent('gui', 'Message A');
  const exactB = createTerminalExecutionIntent('gui', 'Message B');
  assert.equal(Object.isFrozen(exactA), true);
  assert.notEqual(exactA.requestId, exactB.requestId, 'competing messages never share an identity');
  const boundCalls: unknown[] = [], exactCancels: string[] = [];
  api.terminalExecutionRequest = async (_id, intent) => {
    boundCalls.push(intent);
    if (intent.requestId !== exactA.requestId) return { ok: false, reason: 'Another message owns this reservation.' };
    return { ok: executionReady, queued: !executionReady, lease: executionReady ? 'message-a-lease' : undefined };
  };
  api.terminalExecutionCancel = async (_id, id) => { exactCancels.push(id); return {ok:true}; };
  executionReady = false;
  let exactQueued!: () => void;
  const exactGate = new Promise<void>(resolve => { exactQueued = resolve; });
  const exactWaiting = awaitTerminalExecutionIntent('resident', exactA, undefined, exactQueued);
  await exactGate;
  await assert.rejects(awaitTerminalExecutionIntent('resident', exactB), /Another message/);
  assert.deepEqual(exactCancels, [exactB.requestId], 'cancelling message B must not cancel queued message A');
  executionReady = true;for(const fn of [...listeners]) fn();
  assert.equal(await exactWaiting, 'message-a-lease');
  assert.equal(boundCalls[0], boundCalls.at(-1), 'wake retries preserve the exact frozen object');
  assert.equal(listeners.size,0);assert.equal(exits.size,0);
  const changedIntent=createTerminalExecutionIntent('paste','Cancelled exact message');
  const exactAbort=new AbortController();
  api.terminalExecutionRequest=async()=>{exactAbort.abort();return {ok:true,lease:'unused-lease'};};
  await assert.rejects(awaitTerminalExecutionIntent('resident',changedIntent,exactAbort.signal),{name:'AbortError'});
  assert.equal(exactCancels.at(-1),changedIntent.requestId,'cancellation after admission releases only this unconsumed message');
  api.terminalExecutionRequest=async()=>({ok:true});
  await assert.rejects(tryTerminalExecutionIntent('resident',changedIntent),/lease could not be confirmed/);
  api.terminalExecutionRequest=async()=>{throw new Error('terminalExecutionRequest is not available in this build.');};
  await assert.rejects(tryTerminalExecutionIntent('resident',changedIntent),/not available/, 'bound messages never silently use the unbound older API');
  (globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: () => null };
  const { swarmDebug, swarmDebugBytes, swarmDebugLines } = await import('../src/renderer/lib/swarm/debug-log');
  swarmDebug('payload', 'x'.repeat(5 * 1024 * 1024));
  swarmDebug('object', Array(100_000).fill(cyclic));
  assert.ok(swarmDebugBytes() < 6000, 'giant direct strings and cyclic objects are clipped before retention');
  assert.ok(swarmDebugLines().every(line => line.length < 1400));
  console.log('PASS resource renderer: bytes, dirty pinning, settings migration, queue recovery, identity and cancellation');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
