const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');
const repo = path.resolve(__dirname, '..');
const timers = new Map(); let nextTimer = 0;
const calls = { save: 0, saveAs: 0, deleted: [], stopped: [], detached: [], terminals: [] };
const db = new Map();
const store = value => createStore(() => value);
const project = store({ currentProject: { metadata: { id: 'project', name: 'Project' } } });
const toast = store({ addToast() {} });
const files = store({ openFiles: [] });
const swarms = store({ swarms: {} });
const floating = store({ floatingPanels: {} });
const rightPanel = store({ states: {} });
const ownedTools = new Set();
const unsavedTools = new Set();
let dockPanels = [];
const dock = store({ getModel: () => ({ visitNodes(fn) { for (const config of dockPanels) fn({ getType: () => 'tab', getConfig: () => config }); } }) });
let trackingSuspended = 0;
const terminals = store({ sessions: [], removeSession(id) {
  calls.terminals.push(id);
  terminals.setState({ sessions: terminals.getState().sessions.filter(s => s.id !== id) });
} });
const destination = store({ open: null, close() { destination.setState({ open: null }); } });
const rows = store({ entries: [], activeKey: null,
  ensureWorkspaceRow(id, name, activate = true) {
    const current = rows.getState(), existing = current.entries.find(e => e.workspaceId === id && e.contents.includes('terminals'));
    const entry = existing || { key: id, kind: 'terminals', name, workspaceId: id, contents: ['terminals'] };
    rows.setState({ entries: existing ? current.entries : [...current.entries, entry], ...(activate ? { activeKey: entry.key } : {}) });
  },
  activate(key) { if (rows.getState().entries.some(e => e.key === key)) rows.setState({ activeKey: key }); },
  close(key) { rows.setState({ entries: rows.getState().entries.filter(e => e.key !== key) }); },
});
const native = {
  workspaceSave: async data => { calls.save++; const id = data.id || 'space'; db.set(id, structuredClone({ ...data, id })); return id; },
  workspaceSaveAs: async (name, data) => { calls.saveAs++; db.set(name, { ...data, id: name }); return name; },
  workspaceLoad: async id => structuredClone(db.get(id)),
  workspaceList: async () => [...db.values()],
  workspaceWindows: async () => [...db].map(([id, data]) => ({ id, windows: data.terminalConfigs?.length || 0 })),
  workspaceDelete: async id => { calls.deleted.push(id); db.delete(id); return true; },
};
const modules = {
  zustand: { create: init => createStore(init) },
  './project-store': { useProjectStore: project },
  './destination-store': { useDestinationStore: destination },
  '../components/right-panel/right-panel-store': { useRightPanelStore: rightPanel, hasRightPanelWindows: scope => ownedTools.has(scope) },
  '../lib/right-panel-owners': { hasRightPanelUnsaved: scope => unsavedTools.has(scope) },
  './toast-store': { useToastStore: toast },
  './file-explorer-store': { useFileExplorerStore: files },
  './swarm-store': { useSwarmStore: swarms },
  './terminal-store': { useTerminalStore: terminals },
  './open-workspaces-store': { useOpenWorkspacesStore: rows, isRowTrackingSuspended: () => trackingSuspended > 0, suspendRowTrackingKeepingRows: async work => { trackingSuspended++; try { return await work(); } finally { trackingSuspended--; } } },
  './floating-store': { useFloatingStore: floating, dockProjectFloatingPanels: async () => [] },
  './dock-store': { useDockStore: dock },
  '../lib/swarm/controller': { swarmController: {
    stopAll: async (id, options) => { assert.equal(options.mode, 'hard'); assert.equal(options.haltWorkspace, true); calls.stopped.push(id); },
    detach: async id => { calls.detached.push(id); },
  } },
};
function load(file) {
  const code = ts.transpileModule(fs.readFileSync(path.join(repo, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, console, crypto: require('node:crypto').webcrypto, TextEncoder, AbortController, window: { spalestudio: native },
    require(name) { if (!(name in modules)) throw Error('Unexpected dependency: ' + name); return modules[name]; },
    setTimeout(fn) { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
  }, { filename: file });
  return exports;
}
modules['../lib/workspace-terminal-history'] = load('src/renderer/lib/workspace-terminal-history.ts');
modules['./empty-workspaces-rules'] = load('src/renderer/stores/empty-workspaces-rules.ts');
modules['./enhanced-workspace-store'] = load('src/renderer/stores/enhanced-workspace-store.ts');
const workspace = modules['./enhanced-workspace-store'].useEnhancedWorkspaceStore;
const lifecycle = load('src/renderer/stores/empty-workspaces.ts');
const shell = (id, extra = {}) => ({ id, type: 'terminal', name: id, cwd: 'C:/fixture', shell: 'cmd', ...extra });
function open(id = 'space', sessions = [shell('last')]) {
  workspace.setState({ currentWorkspaceId: id, currentWorkspace: db.get(id) || { id, name: id }, workspaceList: [...db.values()] });
  rows.setState({ entries: [{ key: id, workspaceId: id, contents: ['terminals'] }] });
  files.setState({ openFiles: [] });
  terminals.setState({ sessions });
}
let checks = 0;
function check(name, fn) { fn(); checks++; console.log('ok  ' + name); }
async function main() {
  open();
  await workspace.getState().saveWorkspace(() => ({ terminalConfigs: [{ shell: 'cmd', name: 'kept' }], terminalSessionIds: ['last'] }));
  const snapshot = JSON.stringify(db.get('space'));
  lifecycle.wireEmptyWorkspaceSweep();
  terminals.getState().removeSession('last');
  check('last terminal closes workspace even on first observed update', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), true));
  check('row and current identity are removed', () => { assert.equal(rows.getState().entries.length, 0); assert.equal(workspace.getState().currentWorkspaceId, null); });
  await workspace.getState().saveWorkspace(() => ({ terminalConfigs: [], terminalSessionIds: [] }));
  await workspace.getState().saveWorkspaceAs('empty', () => ({ terminalConfigs: [], terminalSessionIds: [] }));
  await workspace.getState().saveWorkspace(() => ({}));
  await workspace.getState().saveWorkspaceAs('missing-terminals', () => ({}));
  check('empty autosave and Save As do not write', () => { assert.equal(calls.save, 1); assert.equal(calls.saveAs, 0); assert.equal(JSON.stringify(db.get('space')), snapshot); });
  db.set('legacy-empty', { id: 'legacy-empty', name: 'Legacy', terminalConfigs: [], projectId: 'project' });
  workspace.setState({ workspaceList: [...db.values()] });
  await lifecycle.sweepEmptyWorkspaces();
  check('automatic sweep never deletes even legacy empty saved records', () => { assert.equal(calls.deleted.length, 0); assert(db.has('legacy-empty')); });
  let restored;
  workspace.getState().setWorkspaceApplier(async data => { restored = data; terminals.setState({ sessions: [shell('restored')] }); return true; });
  assert.equal(await workspace.getState().openWorkspace('space'), true);
  check('reopen applies the last nonempty saved snapshot with stable terminal history identity', () => {
    assert.match(restored.terminalConfigs[0].historyKey, /^workspace-/);
    const layout = { ...restored, terminalConfigs: restored.terminalConfigs.map(({ historyKey, ...config }) => config) };
    assert.equal(JSON.stringify(layout), snapshot);
  });
  open();
  terminals.setState({ sessions: [] });
  workspace.setState({ currentWorkspaceId: 'other' });
  check('a queued close cannot close a different workspace', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  open();
  let release;
  workspace.getState().setWorkspaceApplier(async () => { terminals.setState({ sessions: [] }); await new Promise(r => { release = r; }); return true; });
  db.set('transition-target', { ...db.get('space'), id: 'transition-target' });
  const switching = workspace.getState().openWorkspace('transition-target');
  for (let i = 0; i < 100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 1));
  check('workspace transition through zero does not arm auto-close', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  release(); await switching;
  check('finishing a switch does not leave a stale close request', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  open('space', [shell('last'), shell('build', { background: true, workspaceId: 'space' }), shell('other-build', { background: true, workspaceId: 'other' }), shell('chat', { background: true, workspaceId: 'space', chatOwned: true }), shell('foreign-agent', { background: true, workspaceId: 'space' })]);
  swarms.setState({ swarms: { foreign: { agents: [{ sessionId: 'foreign-agent', workspaceId: 'foreign' }] }, 'space-workers': { agents: [{ sessionId: 'own-agent', workspaceId: 'space' }] } } });
  terminals.getState().removeSession('last');
  assert.equal(lifecycle.closeWorkspaceWithNoWindows(), true);
  await Promise.resolve();
  check('owned background shell stops; other workspace and Chat stay', () => { assert(calls.terminals.includes('build')); assert(!calls.terminals.includes('other-build')); assert(!calls.terminals.includes('chat')); assert(!calls.terminals.includes('foreign-agent')); });
  check('agent workspace ownership is honored even under another swarm key', () => { assert(calls.stopped.includes('space-workers')); assert(!calls.stopped.includes('foreign')); });
  open();
  files.setState({ openFiles: [{ path: 'file.ts' }] });
  terminals.setState({ sessions: [] });
  check('an open editor keeps the workspace', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  files.setState({ openFiles: [] });
  check('closing its last editor finishes auto-close', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), true));
  open();
  rows.setState({ entries: [{ key: 'space', workspaceId: 'space', contents: ['terminals', 'board'] }] });
  terminals.setState({ sessions: [] });
  check('an open tool keeps the workspace', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  rows.setState({ entries: [{ key: 'space', workspaceId: 'space', contents: ['terminals'] }] });
  check('closing the final tool finishes auto-close', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), true));
  open();
  ownedTools.add('row:space');
  terminals.setState({ sessions: [] });
  check('an Emulator or Browser owned window retains its otherwise empty workspace', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  ownedTools.delete('row:space');
  unsavedTools.add('row:space');
  check('an unsaved inactive panel prevents any automatic teardown', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), false));
  unsavedTools.delete('row:space');
  check('closing the last owned tool allows the empty workspace to close', () => assert.equal(lifecycle.closeWorkspaceWithNoWindows(), true));
  check('saved snapshot survives all close paths', () => { assert.equal(JSON.stringify(db.get('space')), snapshot); assert.equal(calls.deleted.length, 0); });
  swarms.setState({ swarms: {} });
  const saved = (id, projectId = 'project') => ({ id, name: id, projectId, terminalConfigs: [{ name: id, shell: 'cmd' }], terminalSessionIds: [id + '-old'] });
  for (const id of ['outgoing', 'stale', 'incoming', 'tool', 'swarm', 'floating', 'dock-owned', 'foreground', 'foreign']) db.set(id, saved(id, id === 'foreign' ? 'other-project' : 'project'));
  const savedBeforeTransition = JSON.stringify([...db]);
  const row = (id, contents = ['terminals']) => ({ key: id, workspaceId: id, contents });
  open('outgoing', [shell('old', { workspaceId: 'outgoing' }), shell('old-build', { background: true, workspaceId: 'outgoing' }), shell('old-chat', { background: true, chatOwned: true, workspaceId: 'outgoing' }), shell('foreign-build', { background: true, workspaceId: 'foreign' })]);
  rows.setState({ entries: [row('outgoing'), row('stale'), row('incoming'), row('tool', ['terminals', 'board']), row('swarm'), row('floating'), row('dock-owned'), row('foreground'), row('foreign'), row('unknown')] });
  swarms.setState({ swarms: { swarm: { agents: [] } } });
  floating.setState({ floatingPanels: { actual: { panelId: 'actual', component: 'editor', config: { workspaceId: 'floating' } } } });
  dockPanels = [{ workspaceId: 'dock-owned' }];
  let finishSwap;
  workspace.getState().setWorkspaceApplier(async () => {
    terminals.setState({ sessions: terminals.getState().sessions.filter(s => s.background) });
    await new Promise(resolve => { finishSwap = resolve; });
    terminals.setState({ sessions: [...terminals.getState().sessions, shell('new', { workspaceId: 'incoming' }), shell('actual-old-window', { workspaceId: 'foreground' })] });
    return true;
  });
  const swap = workspace.getState().openWorkspace('incoming');
  for (let i = 0; i < 100 && !finishSwap; i++) await new Promise(resolve => setTimeout(resolve, 1));
  check('inactive cleanup refuses the zero-window middle of an open', () => { assert.equal(lifecycle.closeInactiveEmptyWorkspaces('project').length, 0); assert(rows.getState().entries.some(r => r.key === 'outgoing')); });
  finishSwap(); assert.equal(await swap, true);
  check('successful open closes outgoing and already-stale terminal-only rows', () => { assert(!rows.getState().entries.some(r => ['outgoing', 'stale'].includes(r.key))); });
  check('incoming and real tool/swarm/floating/dock/foreground windows survive', () => { for (const id of ['incoming', 'tool', 'swarm', 'floating', 'dock-owned', 'foreground']) assert(rows.getState().entries.some(r => r.key === id), id); });
  check('foreign-project and unknown-owner rows are untouched', () => { for (const id of ['foreign', 'unknown']) assert(rows.getState().entries.some(r => r.key === id), id); });
  check('outgoing background process stops while Chat and foreign processes remain', () => { assert(calls.terminals.includes('old-build')); assert(!calls.terminals.includes('old-chat')); assert(!calls.terminals.includes('foreign-build')); });
  check('inactive cleanup preserves every Saved record and archive-facing config', () => { assert.equal(JSON.stringify([...db]), savedBeforeTransition); assert.equal(calls.deleted.length, 0); });
  floating.setState({ floatingPanels: {} }); dockPanels = []; swarms.setState({ swarms: {} });
  open('outgoing', [shell('still-live', { workspaceId: 'outgoing' })]);
  rows.setState({ entries: [row('outgoing'), row('stale')] });
  workspace.getState().setWorkspaceApplier(async () => false);
  assert.equal(await workspace.getState().openWorkspace('incoming'), false);
  check('cancelled open keeps all old rows and foreground processes', () => { assert.equal(rows.getState().entries.length, 2); assert(terminals.getState().sessions.some(s => s.id === 'still-live')); });
  check('wrong-project and suspended row tracking refuse cleanup', () => {
    assert.equal(lifecycle.closeInactiveEmptyWorkspaces('foreign').length, 0);
    trackingSuspended++; assert.equal(lifecycle.closeInactiveEmptyWorkspaces('project').length, 0); trackingSuspended--;
  });
  workspace.getState().setWorkspaceCreator(async () => { terminals.setState({ sessions: [] }); return true; });
  let finishCreation;
  const creation = workspace.getState().createWorkspace(async () => {
    await new Promise(resolve => { finishCreation = resolve; });
    workspace.setState({ currentWorkspaceId: 'incoming', currentWorkspace: db.get('incoming') });
    rows.setState({ entries: [...rows.getState().entries, row('incoming')] });
    terminals.setState({ sessions: [shell('created', { workspaceId: 'incoming' })] });
  });
  for (let i = 0; i < 100 && !finishCreation; i++) await new Promise(resolve => setTimeout(resolve, 1));
  check('new Space keeps old rows until creation has completed', () => assert(rows.getState().entries.some(r => r.key === 'outgoing')));
  finishCreation(); assert.equal(await creation, true);
  check('successful new Space removes empty predecessors and keeps its new row', () => assert.deepEqual(rows.getState().entries.map(r => r.key), ['incoming']));
  db.set('queued', saved('queued'));
  open('outgoing', [shell('queue-old', { workspaceId: 'outgoing' })]);
  rows.setState({ entries: [row('outgoing'), row('stale'), row('incoming')] });
  let settleEvents = 0;
  const unsubscribe = modules['./enhanced-workspace-store'].onWorkspaceOpenSettled(() => { settleEvents++; });
  let firstRelease, secondRelease;
  workspace.getState().setWorkspaceApplier(async data => {
    if (data.id === 'incoming') {
      await new Promise(resolve => { firstRelease = resolve; });
      terminals.setState({ sessions: [shell('queue-incoming', { workspaceId: 'incoming' })] });
      return true;
    }
    await new Promise(resolve => { secondRelease = resolve; });
    return false;
  });
  const firstQueued = workspace.getState().openWorkspace('incoming');
  const secondQueued = workspace.getState().openWorkspace('queued');
  for (let i = 0; i < 100 && !firstRelease; i++) await new Promise(resolve => setTimeout(resolve, 1));
  firstRelease(); assert.equal(await firstQueued, true);
  for (let i = 0; i < 100 && !secondRelease; i++) await new Promise(resolve => setTimeout(resolve, 1));
  check('queued transitions do not clean between restore operations', () => { assert.equal(settleEvents, 0); assert(rows.getState().entries.some(r => r.key === 'outgoing')); });
  secondRelease(); assert.equal(await secondQueued, false);
  check('drained queue cleans the successful transition once even if its successor cancels', () => { assert.equal(settleEvents, 1); assert.deepEqual(rows.getState().entries.map(r => r.key), ['incoming']); assert.equal(workspace.getState().currentWorkspaceId, 'incoming'); });
  open('outgoing', [shell('epoch-old', { workspaceId: 'outgoing' })]);
  rows.setState({ entries: [row('outgoing'), row('stale')] });
  let releaseOldProject;
  const oldCreation = workspace.getState().createWorkspace(async () => { await new Promise(resolve => { releaseOldProject = resolve; }); });
  for (let i = 0; i < 100 && !releaseOldProject; i++) await new Promise(resolve => setTimeout(resolve, 1));
  const barrier = modules['./enhanced-workspace-store'].beginWorkspaceProjectTransition();
  project.setState({ currentProject: { metadata: { id: 'other-project', name: 'Other' } } });
  releaseOldProject(); assert.equal(await oldCreation, false); await barrier;
  modules['./enhanced-workspace-store'].endWorkspaceProjectTransition();
  check('old project completion cannot prune the next project or emit cleanup', () => { assert.equal(settleEvents, 1); assert.equal(rows.getState().entries.length, 2); });
  unsubscribe();
  console.log(`${checks} lifecycle checks passed (real workspace logic, isolated stores and mocked native IPC).`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => timers.clear());
