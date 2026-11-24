import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { create } from 'zustand';
import * as flexlayout from 'flexlayout-react';

const source = fs.readFileSync(new URL('../src/renderer/stores/dock-store.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('dock-store.ts', source, ts.ScriptTarget.Latest, true);
const body = ast.statements.filter(n => !ts.isImportDeclaration(n)).map(n => n.getText(ast)).join('\n');
const panel = {
  collapsed: true, view: 'browser', editorTabs: ['D:/project/dirty.ts'],
  current() { return this; },
  setView(view) { this.view = view; },
  setCollapsed(value) { this.collapsed = value; },
};
let focusRequests = 0;
const context = {
  exports: {}, create, ...flexlayout, console,
  useRightPanelStore: { getState: () => panel },
  requestExplorerFocus: () => { focusRequests++; },
  useTerminalStore: { getState: () => ({ sessions: [], activeId: null }) },
  pendingScrollback: new Map(), terminalSerializeAddons: new Map(),
  withoutChatDockTabs: value => value,
  isChatDockTab: () => false,
  retireEmulatorDockTabs: () => [],
  confirmRightPanelClose: async () => true,
  consumeRightPanelCloseApproval: () => true,
  gridShape: count => ({ cols: count, rows: 1 }),
};
vm.runInNewContext(ts.transpileModule(body, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, context);
const { useDockStore: store, createDefaultLayout, retireExplorerDockTabs } = context.exports;
const terminal = { type: 'tab', id: 'dock_terminal_one', name: 'One', component: 'terminal', config: { sessionId: 'one' } };
const editor = { type: 'tab', id: 'dock_editor_file', name: 'dirty.ts', component: 'editor', config: { filePath: 'D:/project/dirty.ts', custom: 'preserved' } };
const explorer = { type: 'tab', id: 'dock_explorer', name: 'Explorer', component: 'explorer' };
const fixture = children => ({ global: { rootOrientationVertical: true }, borders: [], layout: { type: 'row', id: 'root', children } });
const tabIds = model => { const ids = []; model.visitNodes(n => { if (n.getType() === 'tab') ids.push(n.getId()); }); return ids; };
const run = (name, check) => { check(); console.log('PASS ' + name); };

run('default dock leaves the full work area available', () => {
  const model = flexlayout.Model.fromJson(createDefaultLayout());
  assert.deepEqual(tabIds(model), []);
  assert.ok(model.getNodeById('tabset-main'));
  assert.equal(model.getNodeById('tabset-explorer'), undefined);
});
run('legacy rail retires without losing terminals or editor configuration', () => {
  const original = fixture([
    { type: 'tabset', id: 'tabset-explorer', weight: 20, children: [explorer] },
    { type: 'tabset', id: 'work', weight: 80, selected: 1, children: [terminal, editor] },
  ]);
  const before = JSON.stringify(original);
  store.getState().fromJson(original);
  const model = store.getState().model;
  assert.deepEqual(tabIds(model), [terminal.id, editor.id]);
  assert.equal(model.getNodeById('tabset-explorer'), undefined);
  assert.equal(model.getNodeById(editor.id).isSelected(), true);
  assert.equal(model.getNodeById(editor.id).getConfig().custom, 'preserved');
  assert.equal(model.getNodeById('work').getWeight(), 80);
  assert.equal(JSON.stringify(original), before);
  assert.equal(store.getState().openTabs.has(explorer.id), false);
});
run('a mixed legacy tabset keeps the selected file and both sibling tabs', () => {
  const model = flexlayout.Model.fromJson(fixture([
    { type: 'tabset', id: 'mixed', selected: 2, weight: 63, children: [terminal, explorer, editor] },
  ]));
  retireExplorerDockTabs(model);
  assert.deepEqual(tabIds(model), [terminal.id, editor.id]);
  assert.equal(model.getNodeById(editor.id).isSelected(), true);
  assert.equal(model.getNodeById('mixed').getWeight(), 63);
  assert.equal(retireExplorerDockTabs(model).length, 0);
});
run('Explorer-only snapshots remain a usable empty dock', () => {
  store.getState().fromJson(fixture([
    { type: 'tabset', id: 'tabset-explorer', enableDeleteWhenEmpty: false, children: [explorer] },
  ]));
  assert.deepEqual(tabIds(store.getState().model), []);
  store.getState().addTerminalTab('fresh', 'Fresh');
  assert.deepEqual(tabIds(store.getState().model), ['dock_terminal_fresh']);
});
run('legacy border Explorer is removed while its other panel remains', () => {
  const original = fixture([{ type: 'tabset', id: 'work', children: [terminal] }]);
  original.borders = [{ type: 'border', location: 'left', selected: 1, children: [explorer, editor] }];
  store.getState().fromJson(original);
  assert.equal(store.getState().model.getNodeById(explorer.id), undefined);
  assert.ok(store.getState().model.getNodeById(editor.id));
  assert.ok(store.getState().model.getNodeById(terminal.id));
});
run('toggle and legacy add routes reveal the right Editor without adding a dock tab', () => {
  store.getState().resetModel();
  store.getState().toggleExplorer();
  assert.equal(panel.view, 'editor');
  assert.equal(panel.collapsed, false);
  assert.equal(focusRequests, 1);
  assert.equal(store.getState().isExplorerOpen(), true);
  store.getState().toggleExplorer();
  assert.equal(panel.collapsed, true);
  assert.deepEqual(panel.editorTabs, ['D:/project/dirty.ts']);
  panel.view = 'git'; panel.collapsed = false;
  store.getState().setExplorerOpen(false);
  assert.equal(panel.collapsed, false);
  store.getState().addExplorerTab();
  store.getState().addDockTab('old-floating-explorer', 'Explorer', 'explorer');
  store.getState().addDockTab('dock_explorer', 'Legacy', 'unknown');
  assert.equal(panel.view, 'editor');
  assert.equal(focusRequests, 4);
  assert.deepEqual(tabIds(store.getState().model), []);
});
console.log('Explorer dock migration: 6 checks passed');
