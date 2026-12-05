const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const file = 'src/renderer/components/layout/Sidebar.tsx';
const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'closeRow') callback = node.initializer.arguments[0];
  ts.forEachChild(node, visit);
}
visit(source);
assert(callback, 'production Sidebar closeRow callback found');
const code = ts.transpileModule('closeRow = ' + ts.createPrinter().printNode(ts.EmitHint.Expression, callback, source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function fixture(approved = true, waitForApproval = false, cleanupOkay = true) {
  let approve;
  const approval = new Promise(resolve => { approve = resolve; });
  let resolve, reject;
  const stopped = new Promise((yes, no) => { resolve = yes; reject = no; });
  const entry = { key: 'row', contents: ['swarm'], swarmWorkspaceId: 'swarm' };
  const rows = [entry], events = [], record = { workspaceId: 'swarm', agents: [] };
  const context = {
    runRightPanelCleanup: async scope => { assert.equal(scope, 'row:row'); events.push('cleanup'); return cleanupOkay; },
    confirmRightPanelClose: async scope => { assert.equal(scope, 'row:row'); return waitForApproval ? approval : approved; },
    SPACE_WIZARD_ROW_KEY: 'space-wizard', closeRow: undefined, entryByKey: new Map([['row', entry]]), currentWorkspaceId: null,
    useSwarmStore: { getState: () => ({ swarms: { swarm: record }, openedWorkspaceId: 'swarm' }) },
    useTerminalStore: { getState: () => ({ sessions: [] }) },
    useOpenWorkspacesStore: { getState: () => ({ entries: rows }) },
    swarmRowContext: () => 'swarm', liveAgents: () => [], swarmClosePrompt: () => undefined,
    swarmController: {
      stopAll: (_id, opts) => { assert.equal(opts.mode, 'hard'); assert.equal(opts.preserveProgress, true); events.push('stop'); return stopped; },
      detach: () => events.push('detach'),
    },
    animateWorkspaceClose: async (_key, close) => { events.push('animate'); await close(); },
    removeRow: async () => { events.push('remove'); rows.length = 0; },
    console: { warn: () => events.push('reported') },
  };
  vm.runInNewContext(code, context, { filename: file });
  return { close: () => context.closeRow({ key: 'row', entryKey: 'row' }), rows, events, resolve, reject, approve };
}
(async () => {
  const success = fixture(), pending = success.close();
  await new Promise(setImmediate);
  assert.deepEqual(success.events, ['cleanup', 'stop']);
  assert.equal(success.rows.length, 1, 'pending native stop keeps workspace reachable');
  success.resolve(); await pending;
  assert.deepEqual(success.events, ['cleanup', 'stop', 'detach', 'animate', 'remove']);
  assert.equal(success.rows.length, 0);
  const failure = fixture(), failed = failure.close();
  await new Promise(setImmediate);
  failure.reject(Error('native stop failed')); await failed;
  assert.deepEqual(failure.events, ['cleanup', 'stop', 'reported']);
  assert.equal(failure.rows.length, 1, 'failed stop keeps workspace and retry controls');
  const cancelled = fixture(false); await cancelled.close();
  assert.deepEqual(cancelled.events, [], 'editor Cancel does not stop agents or remove the browser owner');
  assert.equal(cancelled.rows.length, 1);
  const held = fixture(true, true), heldClose = held.close(); await new Promise(setImmediate);
  assert.deepEqual(held.events, [], 'pending editor approval cannot start teardown');
  held.approve(false); await heldClose;
  assert.equal(held.rows.length, 1);
  assert.deepEqual(held.events, []);
  const cleanupFailed = fixture(true, false, false); await cleanupFailed.close();
  assert.deepEqual(cleanupFailed.events, ['cleanup']);
  assert.equal(cleanupFailed.rows.length, 1, 'failed owned resource shutdown preserves row and agents');
  console.log('PASS Swarm workspace Close: actual Sidebar callback awaits stop, retains failed workspace, and animates successful removal; no native processes invoked.');
})().catch(error => { console.error(error); process.exitCode = 1; });
