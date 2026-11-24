import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { swarmHistoryOwner, ownsSwarmTerminal, prepareSwarmHistory } from '../src/renderer/lib/swarm/session-continuity';
import { cancelSwarmTerminalInputs } from '../src/renderer/lib/swarm/terminal-operator-stop';
import { assignmentReaction, IDLE_FINISH_TEXT } from '../src/renderer/lib/swarm/lifecycle';

let checks = 0;
const check = (name: string, fn: () => void) => { fn(); checks++; console.log('PASS ' + name); };
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const noop = () => undefined;
const compile = (source: string) => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const controllerPath = new URL('../src/renderer/lib/swarm/controller.ts', import.meta.url);
let controllerSource = readFileSync(controllerPath, 'utf8');
controllerSource = controllerSource.slice(0, controllerSource.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {');
const storeSource = readFileSync(new URL('../src/renderer/stores/swarm-store.ts', import.meta.url), 'utf8');
const reconcileSource = storeSource.slice(storeSource.indexOf('export function reconcileWithLiveTerminals('), storeSource.indexOf('if (import.meta.env?.DEV'));
assert.ok(reconcileSource.startsWith('export function reconcileWithLiveTerminals('));
const derived: any = {};
new Function('exports', compile(storeSource.slice(storeSource.indexOf('function deriveSwarmStatus('), storeSource.indexOf('function planForRecord(')).replace('function deriveSwarmStatus(', 'export function deriveSwarmStatus(')))(derived);


function fixture() {
  let record: any = {
    workspaceId: 'w', projectId: 'p', createdAt: 10, rootPath: 'D:/isolated-fixture', name: 'In progress', status: 'active',
    agents: [
      { id: 'a', label: 'Builder', status: 'running', sessionId: 't1', pid: 101, currentTaskId: 'build', nativeSessionId: 'provider-a' },
      { id: 'b', label: 'Coordinator', status: 'idle', sessionId: 't2', pid: 102, currentTaskId: 'blocked', nativeSessionId: 'provider-b' },
      { id: 'c', label: 'Reviewer', status: 'done', sessionId: 't3', pid: 103, currentTaskId: 'review', nativeSessionId: 'provider-c' },
    ].map(a => ({ ...a, workspaceId: 'w', agentType: 'codex', swarmScopeId: 'scope-w', scheduling: 'running', historyKey: 'history-' + a.id, archiveId: 'archive-' + a.id })),
    tasks: [
      { id: 'build', title: 'Build', ownerAgentLabel: 'Builder', status: 'building' },
      { id: 'blocked', title: 'Dependency', ownerAgentLabel: 'Coordinator', status: 'blocked' },
      { id: 'review', title: 'Review', ownerAgentLabel: 'Reviewer', status: 'review' },
    ], goals: [{ id: 'goal', status: 'active' }], messages: [{ id: 'message', content: 'Existing progress' }],
  };
  let sessions = record.agents.map((a: any) => ({ id: a.sessionId, historyKey: a.historyKey, archiveId: a.archiveId, resourceProvider: a.agentType }));
  const effects = { agentBatches: [] as any[][], terminalBatches: [] as string[][], stops: [] as unknown[][], removed: [] as string[], unregistered: [] as string[], registered: [] as string[], destroyed: [] as string[], watcherStarts: [] as string[], mailbox: [] as unknown[][], choices: [] as unknown[][], completed: [] as string[], destroyedRecords: [] as string[], memory: [] as string[], respawned: [] as unknown[][], history: [] as string[], saved: [] as any[], launched: [] as any[], budget: [] as unknown[][] };
  let stopGate: Promise<void> = Promise.resolve(), mailboxGate: Promise<void> = Promise.resolve();
  let other: any;
  const st = {
    get swarms() { return { w: record, ...(other ? { other } : {}) }; },
    updateAgent: (_ws: string, id: string, patch: object) => { if (record.historyCold) return; const agents = record.agents.map((a: any) => a.id === id ? { ...a, ...patch } : a); record = { ...record, agents, status: derived.deriveSwarmStatus(agents, record.status) }; },
    patchAgents: (_ws: string, patches: any[]) => {
      effects.agentBatches.push(structuredClone(patches));
      if (record.historyCold) return;
      const byId = new Map(patches.map(p => [p.agentId, p]));
      const agents = record.agents.map((a: any) => {
        const patch = byId.get(a.id); if (!patch) return a;
        const {agentId, ...rest} = patch; return {...a, ...rest};
      });
      record = {...record, agents, status: derived.deriveSwarmStatus(agents, record.status)};
    },
    setAgents: (_ws: string, agents: unknown[]) => { record = { ...record, agents, status: derived.deriveSwarmStatus(agents, record.status) }; },
    setChoiceRequests: (...args: unknown[]) => { effects.choices.push(args); },
    markCompleted: (ws: string) => { effects.completed.push(ws); record = { ...record, status: 'completed', completedAt: 123 }; },
    destroySwarm: async (ws: string) => { effects.destroyedRecords.push(ws); },
    ensureHistoryLoaded: async (ws: string) => { effects.history.push(ws); record = { ...record, historyCold: false }; return true; },
  };
  const store = { getState: () => st };
  const reconciled: any = {};
  new Function('exports', 'useSwarmStore', 'IDLE_FINISH_TEXT', compile(reconcileSource))(reconciled, store, IDLE_FINISH_TEXT);
  const watcher = (kind: string) => ({ destroy: () => effects.destroyed.push(kind), setActive: noop, updateAgents: noop, pollNow: noop });
  const deps: Record<string, unknown> = {
    cancelSwarmTerminalInputs, useSwarmStore: store, swarmHistoryOwner, ownsSwarmTerminal, prepareSwarmHistory, terminalArchiveId: (id: string) => sessions.find((s: any) => s.id === id)?.archiveId,
    saveSwarm: async (record: any) => { effects.saved.push(structuredClone(record)); }, reconcileWithLiveTerminals: reconciled.reconcileWithLiveTerminals, assignmentReaction,
    useTerminalStore: { getState: () => ({ sessions, removeStoppedSessions: (stopped: any[]) => {
      const ids = stopped.map(t => t.id); effects.terminalBatches.push(ids); effects.removed.push(...ids);
      sessions = sessions.filter((row: any) => !ids.includes(row.id));
    }, removeSession: (id: string) => { effects.removed.push(id); sessions = sessions.filter((s: any) => s.id !== id); } }) },
    terminalInstances: new Map(), createMenuTailKeeper: () => ({}), createWitnessProbe: () => ({}),
    bindSwarmDebug: noop, unbindSwarmDebug: noop, installSwarmDebug: noop, swarmDebug: noop, emitSwarmEvent: noop, automaticSwarmDeliveryAllowed: () => true,
    effectiveSwarmMode: () => 'normal', agentPermissionMode: (mode: unknown) => mode, automaticSwarmProgressAllowed: () => true, loadSwarmPermissions: async () => {}, RESOURCE_HANDOFF_PROMPT: '', useToastStore: { getState: () => ({ addToast: noop }) }, SwarmSpawnError: class extends Error {},
    wakeBudget: (() => { const W = { generation: 1, intent: 1 }; return {
      start: async (...a: unknown[]) => { effects.budget.push(['start', ...a]); return true; },
      drop: async (...a: unknown[]) => { effects.budget.push(['drop', ...a]); }, forget: (...a: unknown[]) => { effects.budget.push(['forget', ...a]); },
      lifetimeLive: (_ws: string, w: any) => !!w && w.generation === W.generation && w.intent === W.intent, tokenLive: (t: unknown) => !!t,
      view: async () => ({ wake: 0, respawn: 0, canWake: true, canRespawnMail: true, witness: W }),
      charge: async () => ({ allowed: true, witness: W }), reserveWake: async () => ({ allowed: true, token: 'tok', witness: W }),
      commit: async () => {}, cancel: async () => {}, progress: async () => {}, snapshot: async () => ({ byLabel: {} }), suppressedText: async () => undefined,
    }; })(),
    stopSwarmAgent: async (...args: unknown[]) => { effects.stops.push(args.slice(0, 3)); await stopGate; return true; },
    reportSwarmLaunchFailure: noop, reportSwarmStopSurvivors: noop, finishSwarmLaunch: noop, launchCarried: noop, swarmFailureCode: noop,
    teardownSwarmMailbox: async (...args: unknown[]) => { effects.mailbox.push(args); await mailboxGate; },
    ...Object.fromEntries(['Mail', 'Plan', 'Status', 'Choice'].map(kind => ['create' + kind + 'Watcher', () => { effects.watcherStarts.push(kind); return watcher(kind); }])),
  };
  const exports: any = {};
  new Function('require', 'exports', compile(controllerSource))((module: string) => new Proxy({}, { get: (_target, name) => {
    assert.ok(String(name) in deps, 'Unexpected controller dependency ' + module + '.' + String(name));
    return deps[String(name)];
  } }), exports);
  const controller: any = new exports.SwarmController();
  controller.buildPrompt = () => 'fixture mission';
  controller.start = async () => {};
  controller.monitor = { unregisterAgent: (id: string) => effects.unregistered.push(id), registerAgent: (a: any) => effects.registered.push(a.id) };
  controller.launchAgents = async (...args: any[]) => { effects.launched.push(args); for (const id of args[1]) st.updateAgent('w', id, { sessionId: 'resumed-' + id, sessionSuspended: undefined }); };
  controller.keepMemoryNow = async (ws: string) => { effects.memory.push(ws); };
  controller.respawnForTask = async (...args: unknown[]) => { effects.respawned.push(args); };
  const launchAborts = record.agents.map(() => new AbortController());
  const wakeAborts = record.agents.map(() => new AbortController());
  record.agents.forEach((a: any, i: number) => {
    controller.launchAborts.set(a.id, launchAborts[i]); controller.wakeAborts.set(a.id, wakeAborts[i]);
    controller.launching.add(a.id); controller.yieldCheckpoints.set(a.id, {});
  });
  for (const kind of ['mail', 'plan', 'status', 'choices']) controller[kind].set('w', watcher(kind));
  controller.attached.add('w'); controller.activeView.add('w'); controller.watchOnly.add('w');
  controller.policy.set('w', {}); controller.clocks.set('w', {}); controller.continuedAt.set('w', 1);
  controller.heldPastes.set('w', [{ agentId: 'a', line: 'Pending automatic input' }]); controller.launchEpoch.set('w', 7);
  (globalThis as any).window = { spalestudio: { terminalList: async () => sessions } };
  return { controller, effects, launchAborts, wakeAborts, setDep: (key: string, value: unknown) => { deps[key] = value; }, setOther: (value: any) => { other = value; }, setSessions: (value: any[]) => { sessions = value; }, get record() { return record; }, get sessions() { return sessions; }, setStopGate: (gate: Promise<void>) => { stopGate = gate; }, setMailboxGate: (gate: Promise<void>) => { mailboxGate = gate; } };
}

async function main() {
  const batch = fixture(), snapshot = structuredClone(batch.record);
  const gates = new Map(['t1', 't2', 't3'].map(id => [id, deferred()]));
  batch.setDep('stopSwarmAgent', async (...args: any[]) => { batch.effects.stops.push(args.slice(0, 3)); await gates.get(args[0])!.promise; return true; });
  const batchClose = batch.controller.stopAll('w', {mode:'hard', haltWorkspace:true, preserveProgress:true, reason:'whole-window-close'});
  check('whole-Swarm close starts every owned stop before the first ACK', () => {
    assert.deepEqual(batch.effects.stops.map(args => args[0]), ['t1','t2','t3']);
  });
  gates.get('t1')!.resolve(); await turn();
  check('first uneven ACK cannot remove a pane, clear agent identity, or release stopping fences', () => {
    assert.deepEqual(batch.effects.removed, []); assert.deepEqual(batch.record.agents, snapshot.agents);
    assert.equal(batch.controller.stopping.size, 3); assert.deepEqual(batch.effects.mailbox, []);
  });
  gates.get('t3')!.resolve(); await turn();
  check('second ACK still leaves the entire Swarm presentation until the final owner answers', () => {
    assert.equal(batch.sessions.length, 3); assert.deepEqual(batch.effects.agentBatches, []);
  });
  gates.get('t2')!.resolve(); await batchClose;
  check('all successful ACKs retire terminal snapshots and agent identities in one batch each', () => {
    assert.equal(batch.effects.terminalBatches.length, 1); assert.deepEqual([...batch.effects.terminalBatches[0]].sort(), ['t1','t2','t3']);
    assert.equal(batch.effects.agentBatches.length, 1); assert.ok(batch.record.agents.every((a: any) => !a.sessionId && a.sessionSuspended));
    assert.equal(batch.controller.stopping.size, 0); assert.deepEqual(batch.record.tasks, snapshot.tasks);
  });
  check('whole-Swarm close drops the wake-budget lifetime exactly once, for its own scope', () => {
    assert.deepEqual(batch.effects.budget.filter(e => e[0] === 'drop'), [['drop', 'w', 'scope-w']]);
  });
  const partial = fixture(), pendingLast = deferred();
  partial.setSessions([...partial.sessions, {id:'unrelated', historyKey:'other-owner'}]);
  partial.setDep('stopSwarmAgent', async (id: string) => { partial.effects.stops.push([id]); if(id==='t3') await pendingLast.promise; return id !== 't1'; });
  const partialClose = partial.controller.stopAll('w', {mode:'hard', haltWorkspace:true, reason:'partial-close'});
  const rejected = assert.rejects(partialClose, /could not be stopped/);
  await turn();
  check('partial failure still awaits other attempts before committing any success or error', () => {
    assert.equal(partial.effects.removed.length, 0); assert.equal(partial.effects.agentBatches.length, 0);
    assert.equal(partial.controller.stopping.size, 3);
  });
  pendingLast.resolve(); await rejected;
  check('failed owner and unrelated terminal remain reachable after one partial-success commit', () => {
    assert.deepEqual(partial.sessions.map((t: any) => t.id), ['t1','unrelated']);
    assert.equal(partial.effects.terminalBatches.length, 1); assert.equal(partial.effects.agentBatches.length, 1);
    assert.equal(partial.record.agents[0].sessionId, 't1'); assert.match(partial.record.agents[0].errorMessage, /did not confirm/);
    assert.ok(partial.record.agents.slice(1).every((a: any) => a.status === 'done' && typeof a.finishedAt === 'number'));
    assert.equal(partial.effects.mailbox.length, 0); assert.equal(partial.effects.completed.length, 0);
  });
  const one = fixture();
  await one.controller.stopAll('w', {agentIds:new Set(['a']), mode:'hard', reason:'single-agent-stop'});
  check('single-agent Stop still changes only its exact owner', () => {
    assert.deepEqual(one.effects.stops.map(args => args[0]), ['t1']);
    assert.deepEqual(one.sessions.map((t: any) => t.id), ['t2','t3']);
    assert.equal(one.record.agents[1].sessionId, 't2'); assert.equal(one.record.agents[2].sessionId, 't3');
  });
  const f = fixture(), before = structuredClone(f.record), stops = deferred(), mailbox = deferred();
  f.setStopGate(stops.promise); f.setMailboxGate(mailbox.promise);
  let settled = false;
  const closing = f.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'project-close', activityText: 'Project closed' }).then(() => { settled = true; });
  check('project stop cancels launch and wake work before process shutdown settles', () => {
    assert.ok([...f.launchAborts, ...f.wakeAborts].every(a => a.signal.aborted));
    assert.equal(f.controller.launching.size, 0); assert.equal(f.controller.launchAborts.size, 0);
    assert.equal(f.controller.launchEpoch.get('w'), 8); assert.ok(f.controller.halted.has('w'));
    assert.equal(f.controller.heldPastes.has('w'), false); assert.equal(f.controller.yieldCheckpoints.size, 0);
  });
  check('all process stops are hard and all four watchers are removed immediately', () => {
    assert.deepEqual(f.effects.stops, [['t1', 101, 'hard'], ['t2', 102, 'hard'], ['t3', 103, 'hard']]);
    assert.deepEqual(f.effects.unregistered, [], 'keep runtime ownership until native stop confirms');
    assert.deepEqual(f.effects.destroyed.sort(), ['choices', 'mail', 'plan', 'status']);
    assert.ok(['mail', 'plan', 'status', 'choices'].every(k => !f.controller[k].has('w')));
    assert.equal(settled, false); assert.equal(f.effects.removed.length, 0);
  });
  stops.resolve(); await turn();
  check('project stop awaits mailbox teardown after removing stopped terminal sessions', () => {
    assert.deepEqual(f.effects.unregistered, ['t1', 't2', 't3']);
    assert.deepEqual(f.effects.removed, ['t1', 't2', 't3']);
    assert.deepEqual(f.effects.mailbox, [['D:/isolated-fixture', 'scope-w']]);
    assert.equal(settled, false);
  });
  mailbox.resolve(); await closing;
  check('suspension preserves swarm, agent, task, goal and message progress', () => {
    assert.equal(f.record.status, before.status); assert.equal(f.record.completedAt, undefined);
    assert.deepEqual(f.record.agents.map((a: any) => a.status), before.agents.map((a: any) => a.status));
    for (const key of ['tasks', 'goals', 'messages']) assert.deepEqual(f.record[key], before[key]);
    assert.deepEqual(f.effects.completed, []); assert.deepEqual(f.effects.destroyedRecords, []); assert.deepEqual(f.effects.memory, []);
  });
  check('suspension clears live process identity while retaining provider continuation identity', () => {
    f.record.agents.forEach((a: any, i: number) => {
      assert.equal(a.sessionId, undefined); assert.equal(a.pid, undefined); assert.equal(a.scheduling, undefined);
      assert.equal(a.lastSessionId, before.agents[i].sessionId); assert.equal(a.nativeSessionId, before.agents[i].nativeSessionId);
      assert.equal(a.currentTaskId, before.agents[i].currentTaskId);
    });
  });
  check('suspension releases attachment, view, policy and watcher ownership without restarting watchers', () => {
    for (const key of ['attached', 'activeView', 'policy', 'clocks', 'watchOnly', 'continuedAt']) assert.equal(f.controller[key].has('w'), false);
    assert.equal(f.controller.stopping.size, 0); assert.deepEqual(f.effects.watcherStarts, []);
    assert.ok(f.effects.choices.length > 0 && f.effects.choices.every(args => args[0] === 'w' && (args[1] as unknown[]).length === 0));
  });
  await f.controller.resumeStaleAssignments('w');
  check('closed project cannot respawn even an otherwise eligible task owner', () => { assert.deepEqual(f.effects.respawned, []); });
  await f.controller.attach('w', { resumeSessions: true }); await turn();
  check('explicit reopening restores every suspended live agent without completing work', () => {
    assert.equal(f.controller.halted.has('w'), false); assert.equal(f.controller.isAttached('w'), true);
    assert.deepEqual(f.effects.history, ['w']); assert.deepEqual(f.effects.watcherStarts, ['Plan']);
    assert.equal(f.effects.launched.length, 1); assert.deepEqual(f.effects.launched[0][1], ['a', 'b', 'c']);
    assert.equal(f.effects.launched[0][2].resumeSessions, true);
    assert.deepEqual(f.record.tasks, before.tasks); assert.deepEqual(f.effects.completed, []);
    assert.ok(f.effects.saved.length > 0 && f.effects.saved[0].agents.every((a: any) => a.sessionSuspended && a.historyKey));
  });
  await f.controller.attach('w', { resumeSessions: true }); await turn();
  check('repeated attach does not duplicate restored sessions or watchers', () => {
    assert.deepEqual(f.effects.watcherStarts, ['Plan']); assert.equal(f.effects.launched.length, 1);
  });

  const idle = fixture();
  idle.record.agents.forEach((a: any) => { a.status = 'idle'; });
  await idle.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'close' });
  assert.equal(idle.record.status, 'idle');
  await idle.controller.attach('w');
  check('a passive attach does not resume a suspended idle swarm', () => { assert.equal(idle.effects.launched.length, 0); });
  await idle.controller.attach('w', { resumeSessions: true });
  check('explicit open resumes suspended idle agents even after derived status became idle', () => { assert.deepEqual(idle.effects.launched[0][1], ['a', 'b', 'c']); });

  const collision = fixture();
  const own = collision.controller.swarm('w');
  const foreign = { ...own, workspaceId: 'other', agents: [{ ...own.agents[0], workspaceId: 'other', historyKey: 'foreign-key', archiveId: 'foreign-archive' }] };
  collision.setOther(foreign);
  collision.controller.attached.clear(); collision.controller.launching.clear(); collision.controller.launchAborts.clear();
  (globalThis as any).window.spalestudio.terminalList = async () => [{ id: 't1', resourceProvider: 'codex', historyKey: 'foreign-key', archiveId: 'foreign-archive' }];
  await collision.controller.attach('w', { resumeSessions: true });
  check('a reused terminal ID from another saved swarm cannot suppress this swarm resume', () => {
    assert.equal(collision.effects.launched.length, 1); assert.deepEqual(collision.effects.launched[0][1], ['a', 'b', 'c']);
  });

  const dormant = fixture();
  dormant.record.historyCold = true;
  const dormantBefore = structuredClone(dormant.record);
  dormant.setSessions([{ id: 't1', resourceProvider: 'codex', historyKey: 'foreign-key', archiveId: 'archive-a' }]);
  dormant.controller.launching.clear(); dormant.controller.launchAborts.clear();
  await dormant.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'project-close' });
  check('dormant cold saved swarm is neither hydrated nor saved or torn down', () => {
    assert.deepEqual(dormant.effects.history, []); assert.deepEqual(dormant.effects.saved, []);
    assert.deepEqual(dormant.effects.mailbox, []); assert.deepEqual(dormant.record, dormantBefore);
    assert.equal(dormant.controller.attached.has('w'), false);
  });
  check('cold saved alias cannot close another terminal even when its archive was shared', () => {
    assert.deepEqual(dormant.effects.stops, []); assert.deepEqual(dormant.effects.removed, []);
  });
  const wrongArchive = fixture();
  wrongArchive.setSessions([{ id: 't1', resourceProvider: 'codex', historyKey: 'foreign-key', archiveId: 'new-foreign-archive' }]);
  wrongArchive.controller.rememberArchive('t1');
  check('terminal output cannot stamp its archive onto a different saved agent with the same runtime ID', () => {
    assert.equal(wrongArchive.record.agents[0].archiveId, 'archive-a');
  });
  const liveCold = fixture();
  liveCold.record.historyCold = true;
  const progressBefore = structuredClone(liveCold.record.tasks);
  await liveCold.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'project-close' });
  check('live cold swarm loads only after process stop and saves captured suspension patches', () => {
    assert.equal(liveCold.effects.stops.length, 3); assert.deepEqual(liveCold.effects.history, ['w']);
    assert.equal(liveCold.effects.saved.length, 1);
    assert.ok(liveCold.effects.saved[0].agents.every((a: any) => a.sessionSuspended && !a.sessionId && !a.pid && a.historyKey));
    assert.deepEqual(liveCold.record.tasks, progressBefore);
  });

  for (const [name, patch, agentPatch] of [
    ['CLI exited back to its shell', { runtimeState: 'shell' }, {}],
    ['CLI swapped in the roster', { cliId: 'codex' }, { agentType: 'opencode' }],
    ['history binding invalidated', { historyBindingValid: false }, {}],
  ] as const) {
    const left = fixture();
    left.controller.launching.clear(); left.controller.launchAborts.clear();
    left.setSessions(left.sessions.map((t: any) => t.id === 't1' ? { ...t, ...patch } : t));
    Object.assign(left.record.agents[0], agentPatch);
    await left.controller.stopAll('w', { agentIds: new Set(['a']), mode: 'graceful', reason: 'agent-stop' });
    check(`Stop closes the agent's own terminal after its ${name}`, () => {
      assert.deepEqual(left.effects.stops.map(args => args[0]), ['t1']);
      if ('runtimeState' in patch) assert.equal(left.effects.stops[0][2], 'hard', 'a bare shell has no CLI to ask first');
      assert.deepEqual(left.sessions.map((t: any) => t.id), ['t2', 't3']);
      assert.equal(left.record.agents[0].sessionId, undefined); assert.equal(left.record.agents[0].lastSessionId, 't1');
    });
  }
  const closedShell = fixture();
  closedShell.controller.launching.clear(); closedShell.controller.launchAborts.clear();
  closedShell.setSessions(closedShell.sessions.map((t: any) => t.id === 't2' ? { ...t, runtimeState: 'shell' } : t));
  await closedShell.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'close' });
  check('closing the Swarm workspace window closes a shell-state agent terminal too, without resuming its exited CLI later', () => {
    assert.deepEqual(closedShell.effects.stops.map(args => args[0]).sort(), ['t1', 't2', 't3']);
    assert.equal(closedShell.sessions.length, 0);
    assert.ok(closedShell.record.agents[0].sessionSuspended && closedShell.record.agents[2].sessionSuspended);
    assert.equal(closedShell.record.agents[1].sessionSuspended, undefined, 'an exited CLI is not suspended work');
  });
  const foreignShell = fixture();
  foreignShell.controller.launching.clear(); foreignShell.controller.launchAborts.clear();
  foreignShell.setSessions([{ id: 't1', historyKey: 'foreign-key', archiveId: 'archive-a', resourceProvider: 'codex', runtimeState: 'shell' }]);
  (globalThis as any).window.spalestudio.terminalList = async () => foreignShell.sessions;
  await foreignShell.controller.stopAll('w', { agentIds: new Set(['a']), mode: 'hard', reason: 'agent-stop' });
  check('a reused terminal id with another history identity is never closed by Stop', () => {
    assert.deepEqual(foreignShell.effects.stops, []); assert.deepEqual(foreignShell.sessions.map((t: any) => t.id), ['t1']);
  });
  const survived = fixture(), filed: any[] = [];
  survived.controller.launching.clear(); survived.controller.launchAborts.clear();
  survived.setDep('reportSwarmStopSurvivors', (summary: any) => { filed.push(summary); });
  survived.setDep('stopSwarmAgent', async (id: string, _pid: unknown, _mode: unknown, _safe: unknown, report?: (r: any) => void) => {
    survived.effects.stops.push([id]);
    report?.({ ok: true, recorded: 4, survivors: id === 't3' ? 0 : 1, escaped: id === 't1' ? 1 : 0, remaining: 0, waitedMs: id === 't1' ? 2400 : 900 });
    return true;
  });
  await survived.controller.stopAll('w', { mode: 'graceful', haltWorkspace: true, reason: 'operator-stop' });
  check('processes outliving a Stop are reported once per stop, with numbers only', () => {
    assert.equal(filed.length, 1);
    assert.deepEqual(filed[0], { mode: 'graceful', reason: 'operator-stop', outcomes: [
      { cli: 'codex', recorded: 4, survivors: 1, escaped: 1, remaining: 0, waitedMs: 2400 },
      { cli: 'codex', recorded: 4, survivors: 1, escaped: 0, remaining: 0, waitedMs: 900 },
      { cli: 'codex', recorded: 4, survivors: 0, escaped: 0, remaining: 0, waitedMs: 900 },
    ] });
  });
  const clean = fixture(), cleanFiled: any[] = [];
  clean.setDep('reportSwarmStopSurvivors', (summary: any) => { cleanFiled.push(summary); });
  clean.setDep('stopSwarmAgent', async (id: string, _pid: unknown, _mode: unknown, _safe: unknown, report?: (r: any) => void) => {
    clean.effects.stops.push([id]); report?.({ ok: true, recorded: 3, survivors: 0, escaped: 0, remaining: 0, waitedMs: 30 }); return true;
  });
  await clean.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, reason: 'operator-stop' });
  check('a clean Stop files nothing', () => { assert.equal(clean.effects.stops.length, 3); assert.deepEqual(cleanFiled, []); });
  for (const [name, patch, status] of [['CLI exited to its shell', { runtimeState: 'shell' }, 'running'], ['finished agent', {}, 'done']] as const) {
    const relaunch = fixture(), order: string[] = [];
    relaunch.setSessions(relaunch.sessions.map((t: any) => t.id === 't1' ? { ...t, ...patch } : t));
    relaunch.record.agents[0].status = status;
    relaunch.setDep('stopSwarmAgent', async (...args: any[]) => { order.push('close ' + args[0]); relaunch.effects.stops.push(args.slice(0, 3)); return true; });
    relaunch.setDep('spawnSwarmAgentWithRetry', async (input: any) => {
      order.push('spawn');
      const value = { sessionId: 't9', pid: 909, historyKey: input.historyKey, archiveId: 'run-9', attempts: 1, verification: new Promise(() => {}) };
      input.onSessionCreated(value);
      return value;
    });
    await relaunch.controller.spawnOne('w', 'a', relaunch.launchAborts[0]);
    check(`relaunching a ${name} closes its previous terminal before the replacement starts`, () => {
      assert.deepEqual(order, ['close t1', 'spawn']); assert.deepEqual(relaunch.effects.stops, [['t1', 101, 'hard']]);
      assert.ok(!relaunch.sessions.some((t: any) => t.id === 't1')); assert.equal(relaunch.record.agents[0].sessionId, 't9');
    });
  }
  const refusedClose = fixture();
  refusedClose.setSessions(refusedClose.sessions.map((t: any) => t.id === 't1' ? { ...t, runtimeState: 'shell' } : t));
  refusedClose.setDep('stopSwarmAgent', async () => false);
  refusedClose.setDep('spawnSwarmAgentWithRetry', async () => { throw new Error('must not spawn beside an unclosed terminal'); });
  await refusedClose.controller.spawnOne('w', 'a', refusedClose.launchAborts[0]);
  check('a relaunch whose old terminal will not close keeps the agent on it instead of starting a second one', () => {
    assert.equal(refusedClose.record.agents[0].sessionId, 't1'); assert.match(refusedClose.record.agents[0].errorMessage, /did not confirm/);
    assert.equal(refusedClose.controller.launching.has('a'), false);
  });

  const saveFailure = fixture();
  saveFailure.setSessions([]);
  let saveAttempts = 0, launched = 0;
  saveFailure.setDep('saveSwarm', async () => { if (++saveAttempts === 2) throw new Error('fixture disk full'); });
  saveFailure.setDep('spawnSwarmAgentWithRetry', async (input: any) => {
    launched++;
    const value = { sessionId: 'new-live-session', pid: 404, historyKey: input.historyKey, archiveId: 'new-run', attempts: 1, verification: new Promise(() => {}) };
    input.onSessionCreated(value);
    return value;
  });
  await saveFailure.controller.spawnOne('w', 'a', saveFailure.launchAborts[0]);
  check('final save failure retains live agent ownership instead of orphaning its CLI', () => {
    assert.equal(launched, 1); assert.equal(saveAttempts, 2);
    assert.equal(saveFailure.record.agents[0].sessionId, 'new-live-session');
    assert.equal(saveFailure.record.agents[0].pid, 404);
    assert.match(saveFailure.record.agents[0].errorMessage, /running.*could not be saved/);
  });
  const beforeSpawnFailure = fixture();
  beforeSpawnFailure.setSessions([]);
  beforeSpawnFailure.setDep('saveSwarm', async () => { throw new Error('fixture disk full before launch'); });
  beforeSpawnFailure.setDep('spawnSwarmAgentWithRetry', async () => { throw new Error('must not spawn'); });
  await beforeSpawnFailure.controller.spawnOne('w', 'a', beforeSpawnFailure.launchAborts[0]);
  check('identity save failure prevents a new process from starting', () => {
    assert.equal(beforeSpawnFailure.record.agents[0].sessionId, undefined);
    assert.match(beforeSpawnFailure.record.agents[0].errorMessage, /before launch/);
  });

  const regular = fixture();
  await regular.controller.stopAll('w', { mode: 'graceful', haltWorkspace: true, reason: 'operator-stop' });
  check('ordinary operator stop still marks agents and swarm completed', () => {
    assert.deepEqual(regular.effects.completed, ['w']); assert.equal(regular.record.status, 'completed');
    assert.ok(regular.record.agents.every((a: any) => a.status === 'done'));
    assert.deepEqual(regular.effects.memory, ['w']);
  });
  check('Let writes finish asks only a working agent first; one idle at its prompt is closed at once', () => {
    assert.deepEqual(regular.effects.stops, [['t1', 101, 'graceful'], ['t2', 102, 'hard'], ['t3', 103, 'hard']]);
  });
  check('ordinary stop retains only the open plan watcher and tears down the mailbox', () => {
    assert.deepEqual(regular.effects.watcherStarts, ['Plan']);
    assert.deepEqual(regular.effects.mailbox, [['D:/isolated-fixture', 'scope-w']]);
    assert.ok(regular.controller.halted.has('w')); assert.deepEqual(regular.effects.removed, ['t1', 't2', 't3']);
  });
  regular.controller.attached.delete('w');
  await regular.controller.attach('w'); await turn();
  check('opening an explicitly completed swarm does not restart its old work', () => {
    assert.ok(regular.controller.halted.has('w')); assert.deepEqual(regular.effects.respawned, []); assert.deepEqual(regular.effects.launched, []);
  });
  const nativeOnly = fixture();
  const descriptors = nativeOnly.record.agents.map((a: any) => ({ id: a.sessionId, pid: a.pid, isActive: true, resourceProvider: a.agentType, historyKey: a.historyKey, archiveId: a.archiveId }));
  nativeOnly.setSessions([descriptors[0]]);
  (globalThis as any).window.spalestudio.terminalList = async () => descriptors;
  await nativeOnly.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'mixed-renderer-native' });
  check('Hard stop includes native-only owned agents when another agent is already in renderer', () => {
    assert.deepEqual(nativeOnly.effects.stops.map(args => args[0]).sort(), ['t1', 't2', 't3']);
    assert.ok(nativeOnly.effects.stops.every(args => args[2] === 'hard'));
  });
  const failed = fixture();
  failed.setDep('stopSwarmAgent', async () => false);
  await assert.rejects(
    failed.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, reason: 'native-refused' }),
    /could not be stopped/,
    'workspace-close callers must not continue after an unconfirmed native stop',
  );
  check('unconfirmed native stop preserves session ownership and never claims completion', () => {
    assert.deepEqual(failed.effects.removed, []); assert.deepEqual(failed.effects.unregistered, []);
    assert.deepEqual(failed.effects.completed, []);
    assert.ok(failed.record.agents.every((a: any) => a.sessionId && /did not confirm/.test(a.errorMessage)));
    assert.equal(failed.controller.stopping.size, 0);
  });

  console.log(`Actual swarm project suspension: ${checks} checks passed. Native effects are isolated mocks.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
