import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { deliverImmutableBatches, orderImmutableKeys } from '../src/renderer/lib/swarm/immutable-batches';
import { parsePlanEvent } from '../src/renderer/lib/swarm/plan-fold';
import { CHOICE_ID_RE, parseChoiceRequest } from '../src/renderer/lib/swarm/choice-requests';

async function main() {
  const source = readFileSync('src/renderer/lib/swarm/watchers.ts', 'utf8');
  let timerId = 0;
  const timers = new Map<number, { callback: () => void; ms: number }>();
  const intervals = new Map<number, () => void>();
  const files = new Map<string, { text: string; modifiedAt: number }>();
  const receipts = new Set<string>();
  const tasks = new Set<string>(), messages = new Set<string>();
  const statuses: string[] = [], listings: string[] = [];
  let releaseCommit: (() => void) | undefined;
  let holdCommit = false;
  let commits = 0;
  const now = Date.now();
  const putPlan = (id: string) => files.set(`plan/${id}.json`, { modifiedAt: now, text: JSON.stringify({ id, timestamp: now, type: 'task_created', task: { id, title: id } }) });
  putPlan('t1');
  files.set('mail/m1.json', { modifiedAt: now, text: JSON.stringify({ id: 'm1', from: 'Builder 4', body: 'A durable message', timestamp: now / 1000 }) });
  files.set('status/Builder.json', { modifiedAt: now, text: JSON.stringify({ agent: 'Builder 4', status: 'running', title: 'Original', timestamp: now }) });
  const deps = {
    OPERATOR_LABEL: '@operator', CHOICE_ID_RE, parseChoiceRequest,
    joinPath: (...parts: string[]) => parts.join('/'),
    swarmPaths: () => ({ planEvents: 'plan', transcript: 'mail', inbox: 'inbox', status: 'status', swarm: 'swarm' }),
    listDir: async (dir: string) => { listings.push(dir); return [...files].filter(([key]) => key.slice(0, key.lastIndexOf('/')) === dir).map(([key, value]) => ({ name: key.slice(key.lastIndexOf('/') + 1), isDirectory: false, modifiedAt: value.modifiedAt, size: value.text.length })); },
    readFiles: async (keys: string[]) => keys.map((key) => files.get(key)?.text ?? null),
    historyProject: (id: string) => id ?? '',
    historyCall: async (op: string, input: { scope: string; keys: string[] }) => {
      if (op === 'unseen') return { keys: input.keys.filter((key) => !receipts.has(input.scope + key)) };
      if (op === 'ack') for (const key of input.keys) receipts.add(input.scope + key);
      return { ok: true };
    }, parsePlanEvent, deliverImmutableBatches, orderImmutableKeys,
  };
  const load = (patched = false, development = true) => {
    const text = patched ? source.replace("title: bounded(raw.title, 200) ?? '',", "title: 'patched:' + (bounded(raw.title, 200) ?? ''),") : source;
    const compiled = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports: any = {};
    new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', '__SPALE_SWARM_DEBUG__', 'console', compiled)(
      () => deps, exports,
      (callback: () => void, ms: number) => { timers.set(++timerId, { callback, ms }); return timerId; },
      (id: number) => timers.delete(id),
      (callback: () => void) => { intervals.set(++timerId, callback); return timerId; },
      (id: number) => intervals.delete(id), development, { warn: (...args: unknown[]) => { throw Error(args.map(String).join(' ')); } },
    );
    return exports;
  };
  const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
  const poll = async () => {
    const scheduled = [...timers];
    for (const [id, { callback }] of scheduled) { timers.delete(id); callback(); }
    await settle();
  };
  const first = load();
  const mail = first.createMailWatcher({ rootPath: 'root', scopeId: 'scope', workspaceId: 'ws', agentLabels: ['Builder 4'], onMessage: (m: { id: string }) => { messages.add(m.id); } });
  const plan = first.createPlanWatcher({ rootPath: 'root', scopeId: 'scope', workspaceId: 'ws', onEvents: (events: Array<{ id: string }>) => { for (const event of events) tasks.add(event.id); }, onCommit: async () => { if (holdCommit) await new Promise<void>((resolve) => { releaseCommit = resolve; }); commits++; } });
  const status = first.createStatusWatcher({ rootPath: 'root', scopeId: 'scope', onStatus: (s: { title: string }) => statuses.push(s.title) });
  const choice = first.createChoiceWatcher({ rootPath: 'root', scopeId: 'scope', onRequests: async () => {} });
  await poll();
  assert.deepEqual([...messages], ['m1']); assert.deepEqual([...tasks], ['t1']); assert.deepEqual(statuses, ['Original']);
  assert.equal(timers.size, 4); assert.equal(intervals.size, 3);
  mail.updateAgents(['Builder 4', 'Reviewer 1']);
  choice.setActive(false);

  putPlan('t2'); holdCommit = true; plan.pollNow();
  await poll(); assert.ok(releaseCommit, 'a real plan commit is in flight');
  plan.pollNow(); await poll();
  const state = first.captureSwarmWatcherState();
  const second = load(true);
  const repairing = second.repairSwarmWatchers(state);
  await settle();
  assert.equal(timers.size, 0, 'replacement waits for the old in-flight commit');
  assert.equal(intervals.size, 0, 'old seen-cache sweepers are removed');
  assert.equal(second.repairSwarmWatchers(state), repairing, 'duplicate repair shares the same pending replacement');
  holdCommit = false; releaseCommit!(); await repairing;
  assert.equal(timers.size, 4); assert.equal(intervals.size, 3);
  await poll();
  assert.deepEqual([...tasks], ['t1', 't2'], 'consumer state survives replay of the interrupted unacknowledged event');
  assert.deepEqual([...messages], ['m1'], 'durable mail receipts survive the reload');
  assert.deepEqual(statuses, ['Original'], 'mtime seen state prevents duplicate status callbacks');
  assert.ok(listings.includes('inbox/Reviewer 1'), 'updated agent labels survive repair');
  assert.ok([...timers.values()].some((timer) => timer.ms === 5000), 'inactive watcher retains its background interval');
  assert.ok(commits >= 2);

  files.set('status/Builder.json', { modifiedAt: now + 1, text: JSON.stringify({ agent: 'Builder 4', status: 'running', title: 'New status', timestamp: now + 1 }) });
  status.pollNow(); await poll();
  assert.deepEqual(statuses, ['Original', 'patched:New status'], 'the old handle dispatches through the repaired module implementation');
  for (let cycle = 0; cycle < 3; cycle++) {
    const next = load(true);
    const latest = second.captureSwarmWatcherState();
    await next.repairSwarmWatchers(latest);
    await next.repairSwarmWatchers(latest);
    assert.equal(timers.size, 4, 'exactly one timer remains per logical watcher');
    assert.equal(intervals.size, 3, 'seen sweepers do not accumulate');
    await poll();
  }
  const next = load(true);
  const repairAndClose = next.repairSwarmWatchers(first.captureSwarmWatcherState());
  mail.destroy(); choice.destroy();
  await repairAndClose;
  assert.equal(timers.size, 2, 'a handle destroyed during repair is not resurrected');
  plan.destroy(); status.destroy();
  assert.equal(timers.size, 0); assert.equal(intervals.size, 0);
  assert.equal(next.captureSwarmWatcherState().records.size, 0);
  assert.equal(load(false, false).captureSwarmWatcherState(), null, 'release creates no repair registry');
  console.log('PASS watcher hot repair: stable handles, applied new code, in-flight commit barrier, receipts/seen/status/labels/active state, repeated reload idempotence, destroy races and zero retained timers/subscriptions. Controller/store/PTY HMR is validated separately.');
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
