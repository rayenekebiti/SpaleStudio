import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createFocusScope } from '../src/renderer/lib/presence/focus-scope';
const text = fs.readFileSync('src/renderer/components/swarm/SwarmHeader.tsx', 'utf8');
const source = ts.createSourceFile('SwarmHeader.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler: ts.Expression | undefined;
const declarations: string[] = [];
const names = new Set(['activeRow', 'openedSwarmWorkspaceId', 'focusScopeKey', 'globalFocus', 'globalFocusPaused']);
function visit(node: ts.Node) {
  if (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => ts.isIdentifier(d.name) && names.has(d.name.text))) declarations.push(node.getText(source));
  if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === 'button' && node.attributes.getText(source).includes('globalFocus')) {
    const attribute = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(source) === 'onClick');
    if (attribute && ts.isJsxAttribute(attribute) && attribute.initializer && ts.isJsxExpression(attribute.initializer)) handler = attribute.initializer.expression;
  }
  ts.forEachChild(node, visit);
}
visit(source);assert.ok(handler);assert.equal(declarations.length, 5);
const events: string[] = [];
const rowA = { key: 'a', contents: ['swarm'], swarmWorkspaceId: 'sa' };
const rowB = { key: 'b', contents: ['swarm'], swarmWorkspaceId: 'sb' };
const rows = { activeKey: 'b', entries: [rowA, rowB] };
const swarm = { workspaceId: 'sb', rootPath: 'D:/same', agents: [] };
const presence: any = { scopeKey: 'row:a', followMode: 'writer', followPaused: false,
 setScope: (scope: any) => { events.push('scope:' + scope.key); presence.scopeKey = scope.key; },
 setFollowMode: (mode: string) => { events.push('mode:' + mode); presence.followMode = mode; },
 follow: (id: unknown) => { events.push('follow:' + id); presence.followMode = 'pinned'; } };
const store = (state: any) => Object.assign((select: (s: any) => unknown) => select(state), { getState: () => state });
const context = vm.createContext({ swarm, createFocusScope, useOpenWorkspacesStore: store(rows), useSwarmStore: store({ openedWorkspaceId: 'sb' }),
 useEnhancedWorkspaceStore: store({ currentWorkspaceId: null }), useTerminalStore: store({ sessions: [] }), usePresenceStore: store(presence),
 useRightPanelStore: store({ setWorkspace: (key: string) => events.push('panel:' + key), setEditorRootPath: (root: string, key: string) => events.push('root:' + key + ':' + root),
 setView: (view: string) => events.push('view:' + view), setCollapsed: () => events.push('expand') }) });
function compile(code: string) { return ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText; }
const selection = () => vm.runInContext(compile(`(()=>{${declarations.join('\n')}return {globalFocus,globalFocusPaused,focusScopeKey}})()`), context);
const click = vm.runInContext(compile('(' + handler!.getText(source) + ')'), context);
const checks: string[] = [];
function check(name: string, run: () => void) { run(); checks.push(name); }
check('foreign row global mode does not glow in this Swarm', () => { assert.equal(selection().globalFocus, false); assert.equal(selection().focusScopeKey, 'row:b'); });
check('click binds exact scope before enabling global Focus and editor ownership', () => {
 click();assert.deepEqual(events, ['scope:row:b', 'panel:row:b', 'root:row:b:D:/same', 'view:editor', 'expand', 'mode:writer']);assert.equal(selection().globalFocus, true);
});
check('second explicit click stops only the owning scope', () => { events.length = 0; click(); assert.deepEqual(events, ['scope:row:b', 'follow:null']); });
check('retained stale header cannot control another active Swarm', () => { events.length = 0; rows.activeKey = 'a'; click(); assert.deepEqual(events, []); assert.equal(selection().focusScopeKey, null); assert.equal(selection().globalFocus, false); });
console.log(JSON.stringify({ passed: checks.length, checks }));
