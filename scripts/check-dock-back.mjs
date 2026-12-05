import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { create } from 'zustand';
import * as flexlayout from 'flexlayout-react';

const source = fs.readFileSync(new URL('../src/renderer/stores/dock-store.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('dock-store.ts', source, ts.ScriptTarget.Latest, true);
const body = ast.statements.filter(n => !ts.isImportDeclaration(n)).map(n => n.getText(ast)).join('\n');
const terminals = { sessions: [], activeId: null };
const context = {
  exports: {}, create, ...flexlayout, console,
  useRightPanelStore: { getState: () => ({}) },
  requestExplorerFocus() {},
  useTerminalStore: { getState: () => terminals },
  pendingScrollback: new Map(), terminalSerializeAddons: new Map(),
  withoutChatDockTabs: value => value, isChatDockTab: () => false,
  retireEmulatorDockTabs: () => [],
  confirmRightPanelClose: async () => true, consumeRightPanelCloseApproval: () => true,
};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL('../src/renderer/stores/grid-shape.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);
context.gridShape = context.exports.gridShape;
vm.runInNewContext(ts.transpileModule(body, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, context);
const store = context.exports.useDockStore;
const dock = () => store.getState();
const model = () => dock().model;
const item = id => ({ sessionId: id, name: id });
const sessions = ids => { terminals.sessions = ids.map(id => ({ id, name: id })); };
function inspect() {
  const tabs = [], empty = [];
  model().visitNodes(n => {
    if (n.getType() === 'tab') tabs.push(n.getId());
    if (n.getType() === 'tabset' && !n.getChildren().length) empty.push(n.getId());
  });
  return { tabs, empty, layout: model().toJson().layout };
}
function roundtrip(ids, returning = ids[0]) {
  dock().resetModel(); sessions(ids);
  dock().arrangeTerminalGrid(ids.map(item), returning);
  model().doAction(flexlayout.Actions.deleteTab('dock_terminal_' + returning));
  dock().arrangeTerminalGrid(ids.filter(id => id !== returning).map(item), null);
  dock().addDockTab('dock_terminal_' + returning, 'Terminal', 'terminal', { sessionId: returning });
  return inspect();
}
for (const ids of [['one'], ['one', 'two'], ['one', 'two', 'three']]) {
  const result = roundtrip(ids);
  assert.equal(result.tabs.length, ids.length);
  assert.equal(result.empty.length, 0);
  console.log('PASS normal roundtrip', ids.length, JSON.stringify(result.layout));
}
