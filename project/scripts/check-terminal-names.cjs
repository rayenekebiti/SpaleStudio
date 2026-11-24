const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');
const root = path.resolve(__dirname, '..');
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const constants = fs.readFileSync(path.join(root, 'src/shared/constants.ts'), 'utf8');
const RANDOM_AGENT_NAMES = [...constants.match(/RANDOM_AGENT_NAMES = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
const names = {};
vm.runInNewContext(compile('src/renderer/lib/terminal-names.ts'), {
  exports: names, require: id => { assert.equal(id, '../../shared/constants'); return { RANDOM_AGENT_NAMES }; },
});
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };
const t = (id, name, workspaceId, extra = {}) => ({ id, name, workspaceId, ...extra });
const apply = (sessions, renames) => sessions.map(s => renames.has(s.id) ? { ...s, name: renames.get(s.id) } : s);
const clashes = sessions => sessions.filter(a => names.terminalNamedLike(sessions, a, a.name)).map(s => s.id);

{
  const sessions = [t('a', 'Enzo', 'patching'), t('b', 'Milo', 'patching'), t('c', 'Enzo', 'homework'), t('chat', 'Enzo', 'patching', { chatOwned: true })];
  assert.equal(names.terminalNamedLike(sessions, t('x', 'enzo', 'patching'), 'ENZO ')?.id, 'a', 'letter case and spaces do not make a new name');
  assert.equal(names.terminalNamedLike(sessions, t('x', 'Enzo', 'other'), 'Enzo'), undefined, 'another workspace may use the name');
  assert.equal(names.terminalNamedLike(sessions, t('x', 'Enzo', undefined), 'Enzo')?.id, 'a', 'a terminal without a workspace shares every workspace');
  assert.equal(names.terminalNamedLike(sessions, t('a', 'Enzo', 'patching'), 'Enzo'), undefined, 'a terminal does not clash with itself');
  assert.deepEqual(clashes(sessions), [], "a Chat's own terminal takes no part");
  pass('A name is taken only inside its workspace');
}
{
  const sessions = [t('a', 'Enzo', 'w'), t('b', 'Theo', 'w'), t('c', 'Terminal', 'w'), t('d', 'Terminal 2', 'w'), t('e', 'Gus', 'other')];
  assert.equal(names.freeTerminalName(sessions, t('x', '', 'w'), 'Mia'), 'Mia', 'a free name stays');
  const pooled = names.freeTerminalName(sessions, t('x', '', 'w'), 'Enzo');
  assert.equal(names.freeTerminalName(sessions, t('x', '', 'w'), 'enzo'), pooled, 'pool names are matched without case');
  assert.ok(RANDOM_AGENT_NAMES.includes(pooled) && !['Enzo', 'Theo', 'Gus'].includes(pooled), `a pool name gives way to a name nobody carries, got ${pooled}`);
  assert.equal(pooled, names.freeTerminalName(sessions, t('x', '', 'w'), 'Enzo'), 'the same clash resolves the same way');
  assert.equal(names.freeTerminalName(sessions, t('x', '', 'w'), 'Terminal'), 'Terminal 3', 'any other name gets the next number');
  assert.equal(names.freeTerminalName(sessions, t('x', '', 'w'), 'Patcher'), 'Patcher');
  assert.equal(names.freeTerminalName([...sessions, t('p', 'Patcher', 'w')], t('x', '', 'w'), 'Patcher'), 'Patcher 2');
  pass('A clashing name moves to a free one');
}
{
  const restored = [t('a', 'Enzo', 'patching'), t('b', 'Enzo', 'patching'), t('c', 'Terminal', 'patching'), t('d', 'Terminal', 'patching'), t('e', 'Enzo', 'homework')];
  const renames = names.uniqueTerminalNames(restored, []);
  assert.deepEqual([...renames.keys()], ['b', 'd'], 'the earlier tile keeps its name');
  assert.equal(renames.get('d'), 'Terminal 2');
  const fixed = apply(restored, renames);
  assert.deepEqual(clashes(fixed), []);
  assert.equal(names.uniqueTerminalNames(fixed, restored).size, 0, 'a repaired list needs nothing more');
  pass('A restored Space with repeated names is repaired');
}
{
  const before = [t('new', 'Terminal', 'w'), t('old', 'Enzo', 'w')];
  const after = [t('new', 'Enzo', 'w'), t('old', 'Enzo', 'w')];
  const renames = names.uniqueTerminalNames(after, before);
  assert.deepEqual([...renames.keys()], ['new'], 'whoever carried the name before keeps it');
  pass('A newly named agent gives way to the tile that had the name');
}
{
  const many = ['a', 'b', 'c', 'd'].map(id => t(id, 'Enzo', 'w'));
  const fixed = apply(many, names.uniqueTerminalNames(many, []));
  assert.equal(new Set(fixed.map(s => s.name.toLowerCase())).size, 4, 'four Enzos end with four names');
  assert.deepEqual(clashes(fixed), []);
  pass('Several clashes at once all resolve');
}

const notices = [];
const toast = createStore(() => ({ addToast: (...args) => notices.push(args) }));
const modules = {
  zustand: { create: init => createStore(init) },
  './toast-store': { useToastStore: toast },
  '../lib/terminal-history': { forgetTerminalArchive() {} },
  '../lib/terminal-io': { terminalArchiveId() {}, endTerminalIO() {} },
  '../lib/agent-session-input': { forgetAgentGuiRequest() {} },
  '../lib/swarm/agent-focus': { forgetTerminalLines() {} },
  '../lib/memory/capture': { captureMemory() {} },
  '../lib/terminal-close': { trackTerminalClose() {} },
  '../lib/terminal-input': { writeTerminal() {} },
  '../lib/terminal-names': names,
};
const store = {};
vm.runInNewContext(compile('src/renderer/stores/terminal-store.ts'), {
  exports: store, console, window: { spalestudio: {} },
  require: id => { assert(id in modules, 'Unmocked dependency ' + id); return modules[id]; },
});
{
  const terminals = store.useTerminalStore;
  terminals.setState({ sessions: [t('a', 'Enzo', 'patching'), t('b', 'Milo', 'patching'), t('c', 'Theo', 'homework')] });
  assert.equal(terminals.getState().renameSession('b', 'enzo'), false, 'a name taken here is refused');
  assert.equal(terminals.getState().sessions.find(s => s.id === 'b').name, 'Milo');
  assert.match(notices.at(-1)?.[1] ?? '', /already called "enzo"/, 'the person is told why');
  assert.equal(terminals.getState().renameSession('c', 'Enzo'), true, 'another workspace may use it');
  assert.equal(terminals.getState().renameSession('a', 'ENZO'), true, 'a tile may change the case of its own name');
  assert.equal(terminals.getState().renameSession('missing', 'Ivy'), false);
  pass('The store refuses a rename onto a name taken in the workspace');
}
console.log(`${checks} checks passed`);
