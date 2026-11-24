const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');
const root = path.resolve(__dirname, '..');
const project = createStore(() => ({ currentProject: { metadata: { id: 'project', name: 'Project' } } }));
const terminals = createStore(() => ({ sessions: [] }));
const notices = [];
const toast = createStore(() => ({ addToast: (...args) => notices.push(args) }));
let events = [], nextId = 0, failSave = false, nullSave = false, failFork = false, onSave = null;
const db = new Map();
const clone = value => JSON.parse(JSON.stringify(value));
const native = {
  terminalContinuation: async (key, fallback) => { events.push('resolve'); return { latestArchiveId: 'latest-' + key }; },
  workspaceSaveAs: async (name, data) => {
    events.push('save-as');
    if (failSave) throw Error('disk unavailable');
    if (nullSave) return null;
    const id = 'copy-' + (++nextId); db.set(id, clone({ ...data, id, name }));
    if (onSave) await onSave();
    return id;
  },
  terminalHistoryForkBatch: async bindings => {
    events.push('fork');
    if (failFork) throw Error('session disappeared');
    return bindings.map(binding => ({ ...binding, archiveId: 'current-archive' }));
  },
  workspaceSave: async data => { events.push('save'); db.set(data.id, clone(data)); return data.id; },
  workspaceLoad: async id => clone(db.get(id)),
  workspaceList: async () => [...db.values()],
};
const modules = {
  zustand: { create: init => createStore(init) },
  './destination-store': { useDestinationStore: { getState: () => ({ open: null }) } },
  './project-store': { useProjectStore: project },
  './terminal-store': { useTerminalStore: terminals },
  './toast-store': { useToastStore: toast },
  './open-workspaces-store': { suspendRowTrackingKeepingRows: async work => work(), useOpenWorkspacesStore: { getState: () => ({ entries: [], activeKey: null, ensureWorkspaceRow() {}, activate() {} }) } },
  './floating-store': { dockProjectFloatingPanels: async () => [] },
};
function load(file) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(js, {
    exports, crypto: require('node:crypto').webcrypto, TextEncoder, AbortController,
    console: { ...console, error() {} }, window: { spalestudio: native },
    require(name) { assert(name in modules, 'Unmocked dependency ' + name); return modules[name]; },
  }, { filename: file });
  return exports;
}
modules['./empty-workspaces-rules'] = load('src/renderer/stores/empty-workspaces-rules.ts');
modules['../lib/workspace-terminal-history'] = load('src/renderer/lib/workspace-terminal-history.ts');
modules['./workspace-terminal-history'] = modules['../lib/workspace-terminal-history'];
modules['../../shared/entity-names'] = load('src/shared/entity-names.ts');
modules['../lib/entity-isolation'] = load('src/renderer/lib/entity-isolation.ts');
const workspace = load('src/renderer/stores/enhanced-workspace-store.ts').useEnhancedWorkspaceStore;
const old = { id: 'original', name: 'Original', terminalConfigs: [{ name: 'Shell', cwd: 'C:/fixture', shell: 'cmd', historyKey: 'old-key', archiveId: 'old-archive' }], terminalSessionIds: ['live'] };
function reset() {
  events = []; notices.length = 0; failSave = nullSave = failFork = false; onSave = null;
  db.clear(); db.set(old.id, clone(old));
  workspace.setState({ currentWorkspace: clone(old), currentWorkspaceId: old.id, workspaceList: [clone(old)] });
  terminals.setState({ sessions: [{ id: 'live', name: 'Shell', cwd: 'C:/fixture', shell: 'cmd', type: 'terminal', historyKey: 'old-key', archiveId: 'current-archive', workspaceId: 'original' }] });
}
function gather() {
  const sessions = terminals.getState().sessions;
  return { terminalConfigs: sessions.map(session => ({ name: session.name, cwd: session.cwd, historyKey: session.historyKey, archiveId: session.archiveId })), terminalSessionIds: sessions.map(session => session.id) };
}
let checks = 0;
function check(name, fn) { fn(); checks++; console.log('ok  ' + name); }
async function main() {
  reset(); failSave = true;
  await workspace.getState().saveWorkspaceAs('Copy', gather);
  check('failed database save cannot rebind a live session', () => { assert(!events.includes('fork')); assert.equal(terminals.getState().sessions[0].historyKey, 'old-key'); assert.equal(workspace.getState().currentWorkspaceId, 'original'); });
  reset(); nullSave = true;
  await workspace.getState().saveWorkspaceAs('Copy', gather);
  check('native null save result is also a failure with no rebind', () => { assert(!events.includes('fork')); assert.equal(workspace.getState().currentWorkspaceId, 'original'); });
  reset();
  await workspace.getState().saveWorkspaceAs('Copy', gather);
  const copyId = workspace.getState().currentWorkspaceId;
  const copied = db.get(copyId);
  check('fresh copy is persisted before the atomic live rebind', () => assert.deepEqual(events, ['resolve', 'save-as', 'fork']));
  check('saved copy and original have independent logical keys', () => { assert.notEqual(copied.terminalConfigs[0].historyKey, 'old-key'); assert.equal(db.get('original').terminalConfigs[0].historyKey, 'old-key'); assert.equal(copied.terminalConfigs[0].archiveId, 'latest-old-key'); });
  check('live session history and process ownership follow the new workspace', () => { assert.equal(terminals.getState().sessions[0].historyKey, copied.terminalConfigs[0].historyKey); assert.equal(terminals.getState().sessions[0].workspaceId, copyId); });
  reset(); failFork = true;
  await workspace.getState().saveWorkspaceAs('Recoverable', gather);
  check('failed atomic rebind leaves original live identity untouched', () => { assert.equal(workspace.getState().currentWorkspaceId, 'original'); assert.equal(terminals.getState().sessions[0].historyKey, 'old-key'); assert.equal(terminals.getState().sessions[0].workspaceId, 'original'); });
  check('rebind failure retains an independently reopenable saved copy', () => { const savedCopy = [...db.values()].find(record => record.name === 'Recoverable'); assert(savedCopy); assert.notEqual(savedCopy.terminalConfigs[0].historyKey, 'old-key'); assert.equal(savedCopy.terminalConfigs[0].archiveId, 'latest-old-key'); assert(notices.some(([, message]) => message.includes('Open it from Saved'))); });
  reset(); onSave = async () => { workspace.setState({ currentWorkspaceId: 'other', currentWorkspace: { id: 'other' } }); };
  await workspace.getState().saveWorkspaceAs('Saved while switching', gather);
  check('navigation during persistence prevents late fork and active identity replacement', () => { assert(!events.includes('fork')); assert.equal(workspace.getState().currentWorkspaceId, 'other'); });
  reset();
  let release;
  onSave = () => new Promise(resolve => { release = resolve; });
  const savingCopy = workspace.getState().saveWorkspaceAs('Serialized', gather);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const autosave = workspace.getState().saveWorkspace(gather);
  await Promise.resolve();
  check('autosave waits until Save As completes', () => assert(!events.includes('save')));
  release(); await savingCopy; await autosave;
  check('queued autosave uses the new live history key only in the copy', () => {
    const id = workspace.getState().currentWorkspaceId;
    assert.equal(db.get(id).terminalConfigs[0].historyKey, terminals.getState().sessions[0].historyKey);
    assert.notEqual(db.get(id).terminalConfigs[0].historyKey, 'old-key');
    assert.equal(db.get('original').terminalConfigs[0].historyKey, 'old-key');
    assert.deepEqual(events, ['resolve', 'save-as', 'fork', 'save']);
  });
  reset();
  const legacy = { ...clone(old), terminalConfigs: [{ name: 'Legacy', cwd: 'C:/fixture', archiveId: 'original-archive' }] };
  terminals.setState({ sessions: [] });
  db.set('original', legacy); const savedBefore = JSON.stringify(legacy); let restored;
  workspace.getState().setWorkspaceApplier(async data => { restored = data; return true; });
  await workspace.getState().openWorkspace('original'); const firstKey = restored.terminalConfigs[0].historyKey;
  await workspace.getState().openWorkspace('original');
  check('repeated open of legacy saved data has a stable key without saving a new layout', () => {
    assert.equal(restored.terminalConfigs[0].historyKey, firstKey);
    assert.match(firstKey, /^workspace-/);
    assert.equal(JSON.stringify(db.get('original')), savedBefore);
    assert.deepEqual(events, []);
  });
  console.log(`${checks} workspace history persistence checks passed (real stores, isolated native boundary).`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
