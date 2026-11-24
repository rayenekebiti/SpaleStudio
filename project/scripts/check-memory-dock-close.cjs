const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/components/dock/DockLayout.tsx'), 'utf8');
const ast = ts.createSourceFile('DockLayout.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const expressions = {};
function visit(node) {
  if (ts.isVariableDeclaration(node) && ['closeMemoryTab', 'undockMemoryTab'].includes(node.name.getText(ast))) {
    expressions[node.name.getText(ast)] = ts.transpileModule(`const handler=${node.initializer.getText(ast)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  }
  ts.forEachChild(node, visit);
}
visit(ast);
function deferred() { let release; const promise = new Promise(resolve => release = resolve); return { promise, release }; }
function fixture() {
  const id = 'dock_spale_memory_fixture';
  const node = { getId: () => id, getConfig: () => ({ toolInstanceId: id, ownerRowKey: 'owner' }) };
  const model = { getNodeById: value => value === id && f.present ? f.node : undefined };
  const root = { dataset: { memoryInstance: id }, inert: false };
  const other = { dataset: { memoryInstance: 'other' }, inert: false };
  const f = { id, node, model, root, other, present: true, accepted: true, consume: true, created: true, floating: false, removes: 0, creates: 0, errors: [], wait: null, nativeWait: null };
  const state = { model, removeTab: value => { assert.equal(value, id); f.removes++; f.present = false; } };
  const env = { useCallback: fn => fn, model, memoryTransfers: { current: new Set() }, document: { querySelectorAll: () => [root, other] },
    confirmRightPanelClose: async scope => { assert.equal(scope, `tool:${id}`); if (f.wait) await f.wait; return f.accepted; },
    consumeRightPanelCloseApproval: () => f.consume, useDockStore: { getState: () => state },
    useFloatingStore: { getState: () => ({ undockPanel: async (target, component, config) => { f.creates++; assert.equal(target, id); assert.equal(component, 'spalecontest-memory'); assert.equal(config.toolInstanceId, id); if (f.nativeWait) await f.nativeWait; f.floating = f.created; }, isFloating: () => f.floating }) },
    useToastStore: { getState: () => ({ addToast: (_kind, text) => f.errors.push(text) }) } };
  for (const name of Object.keys(expressions)) f[name] = new Function(...Object.keys(env), expressions[name] + ';return handler;')(...Object.values(env));
  f.state = state;
  return f;
}
let count = 0;
async function check(name, run) { await run(); count++; console.log('PASS ' + name); }
(async () => {
  await check('tab close waits for save ACK', async () => { const f = fixture(), d = deferred(); f.wait = d.promise; const p = f.closeMemoryTab(f.id); assert.equal(f.removes, 0); d.release(); await p; assert.equal(f.removes, 1); });
  await check('failed save retains the exact Memory tab', async () => { const f = fixture(); f.accepted = false; await f.closeMemoryTab(f.id); assert.equal(f.removes, 0); });
  await check('late ACK cannot close a replacement model', async () => { const f = fixture(), d = deferred(); f.wait = d.promise; const p = f.closeMemoryTab(f.id); f.state.model = {}; d.release(); await p; assert.equal(f.removes, 0); });
  await check('invalidated approval preserves newer edits', async () => { const f = fixture(); f.consume = false; await f.closeMemoryTab(f.id); assert.equal(f.removes, 0); });
  await check('undock freezes only its buffer and waits for native transfer', async () => { const f = fixture(), d = deferred(); f.nativeWait = d.promise; const p = f.undockMemoryTab(f.node); await Promise.resolve(); await Promise.resolve(); assert(f.root.inert); assert(!f.other.inert); assert.equal(f.removes, 0); await f.undockMemoryTab(f.node); assert.equal(f.creates, 1); d.release(); await p; assert.equal(f.removes, 1); assert(!f.root.inert); });
  await check('failed undock save creates no native window', async () => { const f = fixture(); f.accepted = false; await f.undockMemoryTab(f.node); assert.equal(f.creates, 0); assert.equal(f.removes, 0); assert(!f.root.inert); });
  await check('unsuccessful native creation retains the docked buffer', async () => { const f = fixture(); f.created = false; await f.undockMemoryTab(f.node); assert.equal(f.removes, 0); assert(!f.root.inert); });
  assert(source.includes("if (component === 'spalecontest-memory') { void undockMemoryTab(node); return; }"));
  assert(source.includes("if (component === 'spalecontest-memory') { void undockMemoryTab(tabNode); return; }"));
  assert(source.includes("if (component === 'spalecontest-memory') { void closeMemoryTab(tabId); return; }"));
  console.log(`${count} actual DockLayout handler checks passed; no native windows or providers launched.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
