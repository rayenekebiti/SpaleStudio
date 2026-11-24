const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict'), ts = require('typescript');
function load(path, require) {
  const source = ts.transpileModule(fs.readFileSync(path, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const out = {};
  vm.runInNewContext('(function(exports, require){' + source + '\n})', { crypto: { randomUUID: () => 'fixture-instance' }, Promise, Error })(out, require);
  return out;
}
const contract = load('src/renderer/lib/automation-contract.ts', () => { throw Error('Unexpected contract import'); });
let state, listener, toggles, calls, onCheck, live;
function set(patch) { const previous = state; state = { ...state, ...patch }; listener?.(state, previous); }
const store = { getState: () => state, subscribe: cb => { listener = cb; } };
const adapter = load('src/renderer/lib/automation-explorer.ts', name => {
  if (name === '../stores/file-explorer-store') return { useFileExplorerStore: store };
  if (name === './automation-contract') return contract;
  throw Error('Unexpected import ' + name);
});
function reset() {
  state = { rootPath: 'D:\\fixture', showHidden: false, showIgnored: false, searchQuery: 'user search draft', openFiles: [{ content: 'unsaved draft', isDirty: true }], toggleHidden() { toggles++; set({ showHidden: !state.showHidden }); }, toggleShowIgnored() { toggles++; set({ showIgnored: !state.showIgnored }); } };
  toggles = 0; calls = []; onCheck = () => true; live = true;
}
function context(operation, input = {}) {
  return { job: { operation, sessionId: 'session', requestId: 'receipt', rootPath: 'D:\\fixture', input: { path: 'D:\\fixture', ...input } }, active: async () => { if (!live) throw Error('revoked'); }, call: async (...args) => { calls.push(args); return args[0] === 'automationCheckPaths' ? onCheck() : { native: true }; } };
}
const snapshot = () => adapter.explorerViewSnapshot('D:\\fixture', 'D:\\fixture');
async function main() {
  const ops = JSON.parse(fs.readFileSync('src/shared/automation-additions-explorer.json', 'utf8'));
  for (const op of ops) { assert.equal(op.inputSchema.additionalProperties, false); assert.equal(op.inputSchema.properties.path['x-project-path'], true); }
  assert.deepEqual(ops.map(op => op.effect), ['read', 'read', 'mutate', 'read']);
  const candidates=ops.find(op=>op.name==='git_repository_candidates');assert.equal(candidates.native,true);assert.equal(candidates.domain,'git');
  assert.equal(ops[2].confirmation, 'session-grant'); assert(ops[2].inputSchema.required.includes('expectedRevision'));
  reset(); await adapter.executeExplorer(context('file_search', { command: 'not forwarded', query: 'match' }));
  assert.deepEqual(calls, [['automationNativeExecute', 'session', 'receipt']]);
  reset(); const before = await adapter.executeExplorer(context('explorer_view'));
  assert.equal(before.showHidden, false); assert.equal(before.searchQuery, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['automationCheckPaths', 'session', 'receipt', ['D:\\fixture']]]);
  const draft = state.openFiles;
  const updated = await adapter.executeExplorer(context('explorer_display', { expectedRevision: before.revision, showHidden: true, showIgnored: true }));
  assert.equal(toggles, 2); assert.equal(updated.refreshRequested, true); assert.notEqual(updated.revision, before.revision);
  assert.equal(state.openFiles, draft); assert.equal(state.searchQuery, 'user search draft');
  const again = await adapter.executeExplorer(context('explorer_display', { expectedRevision: updated.revision, showHidden: true, showIgnored: true }));
  assert.equal(toggles, 2); assert.equal(again.refreshRequested, false);
  await assert.rejects(adapter.executeExplorer(context('explorer_display', { expectedRevision: before.revision, showHidden: false, showIgnored: false })), /preferences changed/);
  reset(); await assert.rejects(adapter.executeExplorer(context('explorer_view', { path: 'D:\\outside' })), /outside/); assert.equal(calls.length, 0);
  set({ rootPath: 'D:\\fixture\\child' }); await assert.rejects(adapter.executeExplorer(context('explorer_view')), /root changed/);
  reset(); let revision = snapshot().revision; onCheck = () => { set({ rootPath: 'D:\\other' }); return true; };
  await assert.rejects(adapter.executeExplorer(context('explorer_display', { expectedRevision: revision, showHidden: true, showIgnored: true })), /root changed/); assert.equal(toggles, 0);
  reset(); revision = snapshot().revision; onCheck = () => { set({ showHidden: true }); set({ showHidden: false }); return true; };
  await assert.rejects(adapter.executeExplorer(context('explorer_display', { expectedRevision: revision, showHidden: true, showIgnored: true })), /preferences changed/); assert.equal(toggles, 0);
  reset(); revision = snapshot().revision; onCheck = () => { live = false; return true; };
  await assert.rejects(adapter.executeExplorer(context('explorer_display', { expectedRevision: revision, showHidden: true, showIgnored: true })), /revoked/); assert.equal(toggles, 0);
  reset(); onCheck = () => ({ ok: false }); await assert.rejects(adapter.executeExplorer(context('explorer_view')), /refused/);
  reset(); live = false; await assert.rejects(adapter.executeExplorer(context('file_search')), /revoked/); assert.equal(calls.length, 0);
  reset(); await assert.rejects(adapter.executeExplorer(context('arbitrary_scan')), /Unsupported/);
  console.log('PASS Explorer adapters: closed read/mutate schemas, opaque search receipts, exact root/revision, post-await scope and revocation checks, idempotent existing preference actions, search/editor drafts preserved.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
