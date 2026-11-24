const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const store = {};
let clock = 1000;
vm.runInNewContext(compile(fs.readFileSync(path.join(root, 'src/renderer/stores/space-launch-store.ts'), 'utf8')), { exports: store, require, Date: { now: () => clock }, Map });
const launch = () => store.useSpaceLaunchStore.getState().launch;
const phases = () => launch()?.rows.map(row => row.phase).join(' ');
const percent = () => { const l = launch(); return l ? Math.round(l.rows.filter(row => ['ready', 'closed', 'detached'].includes(row.phase)).length / l.rows.length * 100) : 100; };
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };

const names = ['Reed', 'Nell', 'Elle'];
const token = store.beginSpaceLaunch({ workspaceId: 'w', projectId: 'p', name: 'Space', ownerRowKey: 'row', rows: names.map((name, key) => ({ key: String(key), name, cliId: 'claude' })) });
const mounted = new Map();
const mount = (id, phase) => { const owner = {}; mounted.set(id, owner); store.claimSpaceTerminal(id, owner); store.publishSpaceTerminal(id, owner, phase); return owner; };
const seen = [];
const record = () => seen.push(percent());
for (let i = 0; i < names.length; i++) {
  store.updateSpaceLaunchRow(token, String(i), { phase: 'history', detail: 'Checking saved history...' });
  store.bindSpaceTerminal(token, String(i), { id: 's' + i, name: names[i], cliId: 'claude', restoringConversation: true });
  assert.equal(launch().rows[i].phase, 'history', 'a bound restore stays on history until its panel mounts');
  for (let j = 0; j < i; j++) { const owner = mount('s' + j, 'starting'); store.publishSpaceTerminal('s' + j, owner, 'history'); record(); }
  const owner = mount('s' + i, 'history');
  store.publishSpaceTerminal('s' + i, owner, 'conversation');
  store.publishSpaceTerminal('s' + i, owner, 'starting');
  store.publishSpaceTerminal('s' + i, owner, 'ready');
  record();
}
store.finishSpaceLaunch(token);
assert.equal(launch(), null, 'every terminal ready ends the launch');
assert.deepEqual(seen, [33, 33, 67, 67, 67, 100], 'progress only ever rises');
pass('Remounted terminals keep their reached step; the bar never falls back to 0%');

const t2 = store.beginSpaceLaunch({ workspaceId: 'w', projectId: 'p', name: 'Space', ownerRowKey: 'row', rows: [{ key: '0', name: 'Shell' }, { key: '1', name: 'Shell 2' }] });
const captions = [];
store.useSpaceLaunchStore.subscribe(state => { const row = state.launch?.rows[0]; if (row && captions.at(-1) !== row.phase) captions.push(row.phase); });
store.updateSpaceLaunchRow(t2, '0', { phase: 'history', detail: 'Checking saved history...' });
store.bindSpaceTerminal(t2, '0', { id: 'x0', name: 'Shell' });
let view = mount('x0', 'history');
store.publishSpaceTerminal('x0', view, 'starting');
view = mount('x0', 'starting');
store.publishSpaceTerminal('x0', view, 'history');
assert.deepEqual(captions, ['history', 'starting']);
pass('A shell reads Restoring history, then Starting, and a remount does not undo it');

store.publishSpaceTerminal('x0', view, 'failed');
assert.equal(launch().rows[0].phase, 'failed');
store.publishSpaceTerminal('x0', view, 'queued');
assert.equal(launch().rows[0].phase, 'queued');
pass('Failed is shown at once and a queued retry clears it');

store.updateSpaceCliPreparation(t2, { agent: 'codex', state: 'updating', phase: 'downloading', progress: 40 }, '1');
assert.equal(launch().rows[1].phase, 'preparing');
store.updateSpaceCliPreparation(t2, { agent: 'codex', state: 'ready', phase: 'ready' }, '1');
assert.equal(launch().rows[1].phase, 'pending');
pass('Rows still waiting for their CLI keep the existing preparation flow');

const t3 = store.beginSpaceLaunch({ workspaceId: 'w', projectId: 'p', name: 'Space', ownerRowKey: 'row', rows: [{ key: '0', name: 'A' }, { key: '1', name: 'B' }] });
store.bindSpaceTerminal(t3, '0', { id: 'c0', name: 'A' });
store.bindSpaceTerminal(t3, '1', { id: 'c1', name: 'B' });
clock = 2000; store.finishSpaceLaunch(t3);
assert.equal(launch().finishedAt, undefined, 'the clock keeps running while a terminal is still starting');
clock = 6000; store.updateSpaceLaunchRow(t3, '0', { phase: 'failed', detail: 'Could not open terminal' });
assert.equal(launch().finishedAt, undefined);
clock = 7000; mount('c1', 'ready');
assert.equal(launch().finishedAt, 7000, 'it stops when the last one settles; the failure keeps the screen up');
pass('The elapsed time runs until the last terminal settles');
console.log(checks + ' Space launch progress checks passed.');
