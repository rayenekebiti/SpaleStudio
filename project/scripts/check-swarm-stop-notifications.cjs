const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require('tsx/cjs');
const { makeWakeBudgetStub } = require('./wake-budget-stub.cjs');
const { ownsSwarmTerminal, swarmHistoryOwner } = require('../src/renderer/lib/swarm/session-continuity.ts');
const phrases = require('../src/renderer/lib/notify/phrasing.ts');
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const load = (source, deps) => { const exports = {}; new Function('require', 'exports', compile(source))(() => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : deps[key] }), exports); return exports; };
let controllerSource = fs.readFileSync('src/renderer/lib/swarm/controller.ts', 'utf8');
controllerSource = controllerSource.slice(0, controllerSource.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {');
const monitorSource = fs.readFileSync('src/renderer/lib/swarm/activity-monitor.ts', 'utf8');
const notificationSource = fs.readFileSync('src/renderer/lib/notify/sources/swarm.ts', 'utf8');
const noop = () => {};
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture() {
  let record = { workspaceId: 'w', projectId: 'p', createdAt: 1, rootPath: 'D:/isolated-fixture', name: 'Fixture', status: 'active', tasks: [], messages: [], agents: [
    { id: 'a', label: 'Coordinator', status: 'running', sessionId: 't1', pid: 101 },
    { id: 'b', label: 'Reviewer', status: 'idle', sessionId: 't2', pid: 102 },
  ].map(a => ({ ...a, workspaceId: 'w', agentType: 'claude', historyKey: 'history-' + a.id, archiveId: 'archive-' + a.id, activityText: 'bypass permissions - unsaved work - resource yield prompt', createdAt: Date.now() })) };
  let sessions = record.agents.map(a => ({ id: a.sessionId, pid: a.pid, workspaceId: 'w', cliId: 'claude', isActive: true, historyKey: a.historyKey, archiveId: a.archiveId }));
  const effects = { notifications: [], toasts: [], stopped: [], saved: [], errors: [] };
  const subscribers = new Set(), exits = new Set();
  const state = { rev: 0, get swarms() { return { w: record }; },
    updateAgent(ws, id, patch) { record = { ...record, agents: record.agents.map(a => a.id === id ? { ...a, ...patch } : a) }; state.rev++; for (const fn of subscribers) fn(state); },
    patchAgents(ws, patches) { const byId = new Map(patches.map(p => [p.agentId, p])); record = {...record, agents:record.agents.map(a => {
      const p = byId.get(a.id); if(!p)return a; const {agentId,...rest}=p; return {...a,...rest};
    })}; state.rev++; for(const fn of subscribers)fn(state); },
    setAgentStatus(ws, id, status) { state.updateAgent(ws, id, { status }); },
    setChoiceRequests: noop, markCompleted() { record = { ...record, status: 'completed' }; },
  };
  const store = { getState: () => state, subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); } };
  const gate = deferred(); let stopSucceeds = true;
  const deps = { wakeBudget: makeWakeBudgetStub(), useSwarmStore: store, ownsSwarmTerminal, swarmHistoryOwner,
    useTerminalStore: { getState: () => ({ sessions, removeStoppedSessions: stopped => { const ids=new Set(stopped.map(s=>s.id)); sessions=sessions.filter(s=>!ids.has(s.id)); }, removeSession: id => { sessions = sessions.filter(s => s.id !== id); } }) },
    createMenuTailKeeper: () => ({}), createWitnessProbe: () => ({}), terminalInstances: new Map(),
    automaticSwarmDeliveryAllowed: () => true, automaticSwarmProgressAllowed: () => true, loadSwarmPermissions: async () => {},
    cancelSwarmTerminalInputs: noop, swarmDebug: noop, useToastStore: { getState: () => ({ addToast: (...args) => effects.toasts.push(args) }) },
    terminalArchiveId: id => sessions.find(s => s.id === id)?.archiveId,
    stopSwarmAgent: async id => { effects.stopped.push(id); await gate.promise; return stopSucceeds; },
    teardownSwarmMailbox: async () => {}, saveSwarm: async s => { effects.saved.push(structuredClone(s)); },
    mayNudgeUnprompted: () => false,
  };
  const { SwarmController } = load(controllerSource, deps), controller = new SwarmController();
  controller.dropWatchers = noop; controller.scopeOf = () => 'fixture-scope'; controller.scheduleMemoryKeep = noop; controller.keepMemoryNow = async () => {};
  const { createActivityMonitor } = load(monitorSource, {
    onTerminalData: () => noop, onTerminalInput: () => noop, onTerminalExit: fn => { exits.add(fn); return () => exits.delete(fn); },
    getAgentCli: () => ({}), hasProcessProbe: () => false,
  });
  const monitor = createActivityMonitor({ onStatusChange: (...args) => controller.onMonitorStatus(...args), onBatchActivity: noop });
  controller.monitor = monitor; for (const a of record.agents) monitor.registerAgent(a);
  const { wireSwarmNotifications } = load(notificationSource, { useSwarmStore: store, onSwarmEvent: () => noop, raise: event => effects.notifications.push(event), ...phrases });
  const off = wireSwarmNotifications();
  return { effects, controller, gate, state, record: () => record, sessions: () => sessions,
    failStop: () => { stopSucceeds = false; }, exit: (id, code) => { for (const fn of [...exits]) fn(id, code); },
    dispose: () => { monitor.destroy(); off(); },
  };
}
let count = 0;
const check = (name, fn) => { fn(); count++; console.log('PASS ' + name); };
(async () => {
  let f = fixture();
  try {
    const pending = f.controller.stopAll('w', { mode: 'hard', haltWorkspace: true, preserveProgress: true, reason: 'close', activityText: 'Closed' });
    assert.deepEqual(f.effects.stopped, ['t1', 't2']);
    f.exit('t1', 1); f.exit('t2', -1073741510);
    check('planned project close keeps running/idle presentation while native close awaits', () => assert.deepEqual(f.record().agents.map(a => a.status), ['running', 'idle']));
    check('pending close emits no error notification or error toast', () => { assert.equal(f.effects.notifications.length, 0); assert.equal(f.effects.toasts.length, 0); });
    f.gate.resolve(); await pending;
    check('confirmed preserve-progress close keeps resumable statuses and records suspension', () => { assert.deepEqual(f.record().agents.map(a => a.status), ['running', 'idle']); assert.ok(f.record().agents.every(a => !a.sessionId && a.sessionSuspended?.status === a.status)); assert.equal(f.effects.saved.length, 1); });
  } finally { f.gate.resolve(); f.dispose(); }
  f = fixture();
  try {
    const pending = f.controller.stopAll('w', { agentIds: new Set(['a']), mode: 'hard', reason: 'agent-stop', activityText: 'Stopped by operator' });
    f.exit('t1', 1);
    check('ordinary hard stop also ignores its in-flight nonzero exit', () => assert.equal(f.record().agents[0].status, 'running'));
    f.gate.resolve(); await pending;
    check('confirmed hard stop becomes done without a false error', () => { assert.equal(f.record().agents[0].status, 'done'); assert.equal(f.effects.notifications.some(n => n.kind === 'error'), false); assert.equal(f.effects.toasts.length, 0); });
  } finally { f.gate.resolve(); f.dispose(); }
  f = fixture();
  try {
    f.exit('t1', 17);
    check('unexpected nonzero native exit still becomes error and notifies', () => { assert.equal(f.record().agents[0].status, 'error'); assert.ok(f.effects.notifications.some(n => n.kind === 'error')); assert.ok(f.effects.toasts.length); });
    check('a real exit without diagnostic detail never quotes an old activity/prompt', () => assert.equal(f.effects.notifications.find(n => n.kind === 'error').body, undefined));
    f.state.updateAgent('w', 'b', { errorMessage: 'Provider process failed with code 17' }); f.exit('t2', 17);
    check('explicit diagnostic detail remains visible on unexpected exit', () => assert.equal(f.effects.notifications.at(-1).body, 'Provider process failed with code 17'));
  } finally { f.dispose(); }
  f = fixture();
  try {
    f.failStop(); const pending = f.controller.stopAll('w', { agentIds: new Set(['a']), mode: 'hard', reason: 'agent-stop' });
    f.gate.resolve(); await assert.rejects(pending, /could not be stopped/);
    check('failed hard stop retains owned session and exposes its real failure', () => { assert.ok(f.sessions().find(s => s.id === 't1')); assert.equal(f.record().agents[0].status, 'running'); assert.match(f.record().agents[0].errorMessage, /did not confirm/); assert.ok(f.effects.toasts.some(t => /could not be stopped/.test(String(t)))); });
    f.exit('t1', 17);
    check('stop-failure cleanup permits subsequent unexpected exit reporting', () => assert.equal(f.record().agents[0].status, 'error'));
  } finally { f.gate.resolve(); f.dispose(); }
  f = fixture();
  try { f.exit('t1', 0); check('normal unplanned successful exit still completes', () => assert.equal(f.record().agents[0].status, 'done')); } finally { f.dispose(); }
  console.log(`Swarm stop notifications: ${count} checks passed; real controller, monitor and notification source with isolated process boundaries.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
