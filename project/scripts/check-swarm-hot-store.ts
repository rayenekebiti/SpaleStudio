const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const repo = path.resolve(__dirname, '..'), ts = require(path.join(repo, 'node_modules/typescript')), { create } = require(path.join(repo, 'node_modules/zustand'));
const source = fs.readFileSync(path.join(repo, 'src/renderer/stores/swarm-store.ts'), 'utf8');
const timers = new Map(), listeners = new Set(), resourceListeners = new Set(); let serial = 0, releaseAppend, writes = 0;
const append = new Promise(resolve => { releaseAppend = resolve; });
const data = {}; let dispose;
const record = { workspaceId: 'w', projectId: 'p', name: 'Swarm', rootPath: 'root', status: 'active', agents: [{ id: 'a', sessionId: 'resident-cli', nativeSessionId: 'provider-context' }], messages: [], tasks: [], goals: [], planEventIds: [], createdAt: 1 };
const noop = () => {};
function load(version) {
  const hot = { data, accept() {}, dispose(fn) { dispose = fn; } };
  const deps = { create, reportResources: noop, estimateBytes: () => 1,
    useResourceStore: { getState: () => ({ snapshot: null }), subscribe(fn) { resourceListeners.add(fn); return () => resourceListeners.delete(fn); } },
    useProjectStore: { getState: () => ({ currentProject: { metadata: { id: 'p' } } }) }, useEnhancedWorkspaceStore: { getState: () => ({}) },
    snapshotKeyFor: id => 'snapshot:' + id, recentMessages: x => x, saveSwarm: async () => { writes++; },
    ensureSwarmDurable: async () => {}, historyProject: x => x, historyCall: async () => { await append; return { ok: true, inserted: true }; },
  };
  const changed = source.replace('requestOpen: () => set({ openRequested: true }),', 'requestOpen: () => set({ openRequested: true, rev: ' + version + ' }),').replaceAll('import.meta', '__meta');
  const code = ts.transpileModule(changed, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('require', 'exports', '__meta', 'setTimeout', 'clearTimeout', code)(
    () => new Proxy({}, { get: (_, key) => deps[key] ?? noop }), exports, { hot, env: { DEV: false } },
    fn => { timers.set(++serial, fn); return serial; }, id => timers.delete(id));
  return exports.useSwarmStore;
}
global.window = { addEventListener(name, fn) { listeners.add(fn); }, removeEventListener(name, fn) { listeners.delete(fn); } };
global.localStorage = { getItem: () => null, setItem: noop };
(async () => {
  const store = load(1); store.setState({ swarms: { w: record }, hydrated: true, hydratedFor: 'p', view: 'swarm', openedWorkspaceId: 'w' });
  store.getState().setSwarmGoal('w', 'Saved pending goal'); assert.equal(timers.size, 1);
  const pending = store.getState().addMessage({ id: 'mail', workspaceId: 'w', content: 'Durable pending mail', fromAgentLabel: 'Scout', timestamp: 1, type: 'message' });
  for (let version = 2; version <= 5; version++) {
    const before = store.getState(), oldAction = before.requestOpen;
    dispose(data); const fresh = load(version); assert.equal(fresh, store);
    assert.equal(store.getState().swarms, before.swarms); assert.equal(store.getState().openedWorkspaceId, 'w');
    assert.notEqual(store.getState().requestOpen, oldAction); store.getState().requestOpen(); assert.equal(store.getState().rev, version);
    assert.equal(listeners.size, 1); assert.equal(resourceListeners.size, 1); assert.equal(timers.size, 1);
    assert.equal(store.getState().swarms.w.agents[0].nativeSessionId, 'provider-context');
  }
  releaseAppend(); assert.equal(await pending, true); assert.equal(store.getState().swarms.w.messages.length, 1);
  assert.equal(store.getState().swarms.w.goal, 'Saved pending goal');
  dispose(data); assert.equal(listeners.size + resourceListeners.size, 0);
  for (const callback of [...timers.values()]) await callback(); assert.ok(writes >= 1);
  console.log('PASS actual store HMR: four new action implementations, same subscribed store, pending durable mail/persistence, session identity and listener cleanup.');
})().catch(error => { console.error(error); process.exitCode = 1; });
