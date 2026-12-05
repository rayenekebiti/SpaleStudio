const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const repo = path.resolve(__dirname, '..'), ts = require(path.join(repo, 'node_modules/typescript'));
const source = fs.readFileSync(path.join(repo, 'src/renderer/lib/swarm/controller.ts'), 'utf8').replace(/\r\n/g,'\n');
const timers = new Map(), hooks = new Set(), feeds = new Set(), exits = new Set(), sources = new Set();
let serial = 0, monitors = 0, pastes = 0, releaseProbe;
const probe = new Promise(resolve => { releaseProbe = resolve; });
const agent = { id: 'a', workspaceId: 'w', label: 'Scout', agentType: 'codex', historyKey: 'history-a', sessionId: 'native-terminal', pid: 42, status: 'idle' };
const record = { workspaceId: 'w', status: 'active', agents: [agent], tasks: [], messages: [], goals: [] };
const state = { swarms: { w: record }, hydrate() {}, updateAgent(ws, id, patch) { Object.assign(agent, patch); }, setAgentStatus(ws, id, status) { agent.status = status; } };
const continuity = {};
new Function('exports', ts.transpileModule(fs.readFileSync(path.join(repo, 'src/renderer/lib/swarm/session-continuity.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(continuity);
const noop = () => {};
const ui = {};
new Function('require', 'exports', ts.transpileModule(fs.readFileSync(path.join(repo, 'src/renderer/components/swarm/swarm-ui.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(() => new Proxy({}, { get: () => noop }), ui);
const observe = set => callback => { set.add(callback); return () => set.delete(callback); };
const data = {}, watcherState = { receipts: new Set(['saved-mail']) };
const repairs = [];
let oldDisposer;
function load(version) {
  const hot = { data, accept() {}, dispose(fn) { oldDisposer = fn; } };
  const deps = {
    ownsSwarmTerminal: continuity.ownsSwarmTerminal, useTerminalStore: { getState: () => ({ sessions: [{ id: agent.sessionId, workspaceId: agent.workspaceId, cliId: agent.agentType, historyKey: agent.historyKey }] }) },
    useSwarmStore: { getState: () => state, subscribe: () => noop }, usePairStore: { getState: () => ({ pairs: {} }) },
    waitForSwarmHistory: async () => {}, createMenuTailKeeper: () => ({ feed: noop, retire: noop, tail: noop }),
    createWitnessProbe: () => ({ probe: () => probe }), terminalInstances: new Map(),
    automaticSwarmDeliveryAllowed: () => true, automaticSwarmProgressAllowed: () => true, loadSwarmPermissions: async () => {},
    onTerminalData: observe(feeds), onTerminalExit: observe(exits), registerAgentSessionSource: observe(sources),
    createActivityMonitor: () => { monitors++; return { registerAgent: noop, setWorkspaceActive: noop, isTracked: () => true, reportStatusBySession: () => true, destroy() { monitors--; } }; },
    captureSwarmWatcherState: () => watcherState, repairSwarmWatchers: async previous => { assert.equal(previous, watcherState); repairs.push(version); },
    createTerminalExecutionIntent:(kind,text,operatorPrefix)=>({requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},
    tryTerminalExecutionIntent: async () => ({ ok: true }), pasteInstruction: async () => { pastes++; return 'written'; },
  };
  const changed = source.replace('    return n;\n  }\n\n  //', '    return n + ' + version + ';\n  }\n\n  //').replaceAll('import.meta', '__meta');
  const code = ts.transpileModule(changed, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('require', 'exports', '__meta', 'setInterval', 'clearInterval', code)(
    () => new Proxy({}, { get: (_, key) => deps[key] ?? noop }), exports, { hot, env: { DEV: true } },
    fn => { timers.set(++serial, fn); return serial; }, id => timers.delete(id));
  return exports.swarmController;
}
global.window = { spalestudio: { onClaudeHookEvent: observe(hooks) } };
(async () => {
  const first = load(1); await first.start(); first.attached.add('w'); first.activeView.add('w');
  const abort = new AbortController(); first.launchAborts.set('pending', abort); first.launching.add('pending'); first.heldPastes.set('w', [{ agentId: 'a', line: 'saved work' }]);
  first.nativeIds.set('native-terminal', 'provider-conversation');
  const pending = first.typeAtAgent(agent, 'one pending instruction');
  for (let version = 2; version <= 5; version++) {
    const previousInstance = data.controllerCell?.current;
    oldDisposer(data); assert.equal(monitors, 0); assert.equal(timers.size, 0);
    const next = load(version); await data.controllerCell.repairing;
    assert.equal(next, first, 'subscribed callers retain their reference');
    if (previousInstance) assert.notEqual(data.controllerCell.current, previousInstance, 'the actual controller is rebuilt');
    assert.equal(first.resumableCount('w', []), version, 'an old caller executes the new class method');
    assert.equal(monitors, 1); assert.equal(timers.size, 2); assert.equal(hooks.size, 1); assert.equal(feeds.size, 1); assert.equal(exits.size, 1); assert.equal(sources.size, 2);
    assert.equal(first.launchAborts.get('pending'), abort); assert.equal(abort.signal.aborted, false);
    assert.equal(first.heldPastes.get('w')[0].line, 'saved work');
    assert.equal(first.nativeIds.get('native-terminal'), 'provider-conversation');
  }
  releaseProbe('active'); assert.equal(await pending, 'written'); assert.equal(pastes, 1);
  assert.equal(agent.sessionId, 'native-terminal'); assert.equal(watcherState.receipts.size, 1);
  const monitor = first.monitor;
  first.monitor = { reportStatusBySession: (_sid, status) => { first.onMonitorStatus('w', 'a', status); return true; }, clearProviderStateBySession: noop, isTracked: () => true };
  for (const role of ['coordinator', 'builder', 'reviewer']) {
    for (const scheduling of ['queued', 'parked']) {
      Object.assign(agent, { role, status: 'idle', scheduling, resourceReason: 'Waiting for resources', activityText: 'Queued: Waiting for resources' });
      first.onMonitorStatus('w', 'a', 'running');
      assert.equal(agent.scheduling, 'admitted', role + ' running transition clears ' + scheduling);
      assert.equal(agent.resourceReason, undefined); assert.equal(agent.activityText, undefined);
      assert.equal(ui.shownAgentStatus(agent), 'running', role + ' label follows the running turn');
      assert.equal(ui.shownAgentStatus({ ...agent, scheduling }), 'running', role + ' label also wins before scheduler reconciliation');
    }
  }
  Object.assign(agent, { status: 'idle', scheduling: 'queued', resourceReason: 'old wait' });
  first.onStatusFile('w', 'Scout', 'running', '', '', Date.now());
  assert.equal(agent.scheduling, 'admitted', 'status file reaches reconciliation');
  Object.assign(agent, { status: 'idle', scheduling: 'parked', resourceReason: 'old wait' });
  first.onHookEvent('native-terminal.stamp', { hook_event_name: 'UserPromptSubmit', session_id: 'provider-conversation' });
  assert.equal(agent.scheduling, 'admitted', 'prompt hook reaches reconciliation');
  Object.assign(agent, { status: 'running', scheduling: 'queued', resourceReason: 'old wait', activityText: 'Editing controller.ts' });
  first.monitor.reportStatusBySession = noop;
  first.onHookEvent('native-terminal.stamp', { hook_event_name: 'SessionStart', session_id: 'provider-conversation' });
  assert.equal(agent.scheduling, 'admitted'); assert.equal(agent.activityText, 'Editing controller.ts');
  Object.assign(agent, { scheduling: 'queued', providerState: 'rate-limited', resourceReason: 'provider wait' });
  first.reconcileRunningScheduling('w', 'a');
  assert.equal(agent.scheduling, 'queued', 'provider block remains authoritative');
  assert.equal(ui.shownAgentStatus(agent), 'rate-limited');
  agent.providerState = null;
  first.stopping.add('a'); first.reconcileRunningScheduling('w', 'a');
  assert.equal(agent.scheduling, 'queued', 'an in-flight stop retains ownership');
  first.stopping.delete('a');
  const rootId = agent.nativeSessionId;
  for (const event of [
    {hook_event_name:'SessionStart',session_id:'foreign-conversation'},
    {hook_event_name:'Stop',session_id:'child-conversation',parent_session_id:rootId},
    {hook_event_name:'UserPromptSubmit',session_id:rootId,cli:'claude'},
  ]) {
    first.onHookEvent('native-terminal.stamp',event);
    assert.equal(agent.nativeSessionId,rootId,'foreign/child hook must not rewrite the saved root');
    assert.equal(first.nativeIds.get('native-terminal'),rootId);
  }
  first.onSessionFile('w','Scout','codex','foreign-conversation');
  assert.equal(agent.nativeSessionId,rootId,'status file cannot replace verified root');
  first.monitor = monitor;

  oldDisposer(data); assert.equal(monitors, 0); assert.equal(timers.size, 0); assert.equal(hooks.size + feeds.size + exits.size + sources.size, 0);
  console.log('PASS running reports clear stale scheduling for coordinators and workers through monitor, status file and hook paths; provider and stop gates remain.');
  console.log('PASS actual controller HMR: four rebuilt implementations, stable pending launches/input/identity, watcher repair, and exact subscription/timer cleanup.');
})().catch(error => { console.error(error); process.exitCode = 1; });
