const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
function extract(file, name) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  (function visit(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit); })(source);
  assert(found, `actual production ${name} found`);
  const printed = ts.createPrinter().printNode(ts.EmitHint.Unspecified, found, source);
  return ts.transpileModule(printed.replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const shell = { id: 'enzo', type: 'agent', cliId: 'claude', name: 'Enzo', cwd: 'F:/p' };
const context = {
  openItemsFor: undefined,
  KIND_LABEL: { swarm: 'SpaleSwarm', board: 'SpaleBoard', memory: 'SpaleMemory' },
  RIGHT_PANEL_VIEW_LABELS: {},
  useRightPanelStore: { getState: () => ({ collapsed: true, displayedView: null, workspaceId: null }) },
  useDockStore: { getState: () => ({ model: { getActiveTabset: () => null } }) },
  rowSwarmWorkspaceId: entry => entry.swarmWorkspaceId ?? null,
  rowHoldsCurrentGrid: entry => entry.contents.includes('terminals'),
  rowIsElsewhere: () => false,
  workspaceTerminals: () => [shell],
  terminalLabel: s => s.name,
  openMarkKind: cli => cli,
  focusTerminal: async () => {}, focusTool: async () => {}, focusThread: async () => {},
};
vm.createContext(context);
vm.runInContext(extract('src/renderer/components/layout/open-items.ts', 'openItemsFor'), context);
const threads = [
  { id: 'coordinator', label: 'Coordinator 1', role: 'coordinator', state: 'idle' },
  { id: 'builder', label: 'Builder 1', role: 'builder', state: 'running' },
];
const input = entry => ({ entry, currentWorkspaceId: 'ws', sessions: [shell], focusTarget: { what: 'none' }, threads, swarmWorkspaceId: 'sw', dockedTools: ['swarm'] });
let count = 0;
const check = (name, fn) => { fn(); count++; console.log('PASS ' + name); };

check('in a workspace, the swarm agents hang under the SpaleSwarm line, not among its shells', () => {
  const items = context.openItemsFor(input({ key: 'W', kind: 'terminals', contents: ['terminals', 'swarm'], workspaceId: 'ws', swarmWorkspaceId: 'sw' }));
  assert.deepEqual([...items.map(i => i.id)], ['t:enzo', 'p:swarm', 's:coordinator', 's:builder']);
  assert.deepEqual([...items.map(i => !!i.nested)], [false, false, true, true]);
});
check('a row that IS the swarm lists its agents straight under itself', () => {
  const items = context.openItemsFor(input({ key: 'S', kind: 'swarm', contents: ['swarm'], swarmWorkspaceId: 'sw' }));
  assert.deepEqual([...items.map(i => i.id)], ['s:coordinator', 's:builder']);
  assert.ok(items.every(i => !i.nested));
});
check('with no SpaleSwarm line on screen the agents are still listed', () => {
  const items = context.openItemsFor({ ...input({ key: 'W', kind: 'terminals', contents: ['terminals', 'swarm'], workspaceId: 'ws', swarmWorkspaceId: 'sw' }), dockedTools: [] });
  assert.deepEqual([...items.map(i => i.id)], ['t:enzo', 's:coordinator', 's:builder']);
});
console.log(count + ' sidebar swarm-nesting checks passed.');
