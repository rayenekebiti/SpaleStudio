const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const storage = new Map(); let failStorage = false;
const hotDisposers=[];
const calls = { opened: 0, switched: 0, removed: [], floating: 0 };
function store(init) {
  let state; const listeners = new Set();
  const api = { getState: () => state, setState: v => { const old = state; state = { ...state, ...(typeof v === 'function' ? v(state) : v) }; for (const f of listeners) f(state, old); }, subscribe: f => { listeners.add(f); return () => listeners.delete(f); } };
  state = typeof init === 'function' ? init(api.setState, api.getState) : init; return api;
}
const tabs = new Set();
const dock = store({ model: { getNodeById: id => tabs.has(id) ? {} : undefined, getMaximizedTabset: () => null, getActiveTabset: () => null, visitNodes: fn => { for (const id of tabs) fn({getType:()=> 'tab',getId:()=>id,getConfig:()=>({})}); } }, _version:0, bump() {dock.setState({_version:dock.getState()._version+1});}, activateTab() {}, addDockTab(id, name, component) { tabs.add(id); }, toggleSwarm() { calls.opened++; tabs.add('dock_spale_swarm'); dock.getState().bump(); }, removeTab(id) { calls.removed.push(id); tabs.delete(id); dock.getState().bump(); } });
const destination = store({ open: null, show: k => destination.setState({ open: k }), land: () => destination.setState({ open: 'dashboard' }), close: () => destination.setState({ open: null }) });
const enhanced = store({ currentWorkspaceId: 'space-old', currentWorkspace:{id:'space-old',name:'Old'}, workspaceList:[], workspaces: [], openWorkspace() { calls.switched++; return Promise.resolve(); } });
const project = store({ currentProject: { metadata: { id: 'project-a' } }, markDirty() {} });
const terminal = store({ sessions: [{ id: 'running-old-agent', background: false }], removeSession() { throw Error('Existing terminal must not be removed'); } });
const floating = store({ floatingPanels: {} });
const context = { __rowHot:{data:{},dispose:fn=>hotDisposers.push(fn)}, console, Date, Math, Map, Set, Promise, queueMicrotask, Event, CustomEvent, setTimeout, clearTimeout, crypto: require('node:crypto').webcrypto,
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => { if (failStorage) throw Error('quota'); storage.set(k,v); }, removeItem: k => { if (failStorage) throw Error('quota'); storage.delete(k); } },
  window: { dispatchEvent() {}, spalestudio: { floatCreate: async () => { calls.floating++; return true; } } },
};
const cache = new Map();
function load(rel) {
  if (cache.has(rel)) return cache.get(rel);
  const source = fs.readFileSync(path.join(root, rel), 'utf8').replaceAll('import.meta.hot','__rowHot');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}; cache.set(rel, exports);
  const requireMock = id => {
    if (id === 'zustand') return { create: init => store(init) };
    if (id === './toast-store') return { useToastStore: { getState: () => ({ addToast() {} }) } };
    if (id === 'flexlayout-react') return { Actions: {} };
    if (id === '../lib/memory/close-guards') return { rebindMemoryCloseGuards() {} };
    if (id === '../lib/terminal-io') return { terminalStartupPresented() { throw Error('Non-terminal float must not read terminal startup state'); }, terminalStartupScope() { throw Error('Non-terminal float must not read terminal startup scope'); } };
    if (id === '../lib/browser/floating-terminal-owner') return { captureFloatingTerminalOwner() { throw Error('Non-terminal float must not capture a terminal link owner'); } };
    if (id === '../lib/right-panel-owners') return { confirmAllRightPanelClose: async () => true, runAllRightPanelCleanup: async () => true, consumeRightPanelCloseApproval: () => true, confirmRightPanelClose: async () => true, runRightPanelCleanup: async () => true };
    if (id === '../components/right-panel/right-panel-store') return { openEmulatorPanel() {} };
    if (id === './destination-store') return { useDestinationStore: destination };
    const stores = { './dock-store': ['useDockStore', dock], './enhanced-workspace-store': ['useEnhancedWorkspaceStore', enhanced], './project-store': ['useProjectStore', project], './terminal-store': ['useTerminalStore', terminal], './floating-store': ['useFloatingStore', floating] };
    if (stores[id]) return { [stores[id][0]]: stores[id][1] };
    if (id === '../lib/chat-dock-layout') return load('src/renderer/lib/chat-dock-layout.ts');
    if (id === '../lib/tool-windows') return load('src/renderer/lib/tool-windows.ts');
    if (id === './sidebar-rows') return load('src/renderer/stores/sidebar-rows.ts');
    if (id === './space-stage-store') return load('src/renderer/stores/space-stage-store.ts');
    if (id === '../lib/space-setup-drafts') return load('src/renderer/lib/space-setup-drafts.ts');
    if (id === './wizard-drafts') return load('src/renderer/lib/wizard-drafts.ts');
    if (id === '../lib/workspace-panel-model') return load('src/renderer/lib/workspace-panel-model.ts');
    if (id === './tool-windows') return load('src/renderer/lib/tool-windows.ts');
    if (id === '../lib/swarm-popout-state') return load('src/renderer/lib/swarm-popout-state.ts');
    throw Error(`Unexpected production boundary ${id}`);
  };
  vm.runInNewContext(`(function(require,exports){${code}\n})`, context, { filename: rel })(requireMock, exports); return exports;
}
let failures = 0;
function check(name, fn) { try { fn(); console.log(`PASS ${name}`); } catch (e) { failures++; console.error(`FAIL ${name}: ${e.stack}`); } }
const { useOpenWorkspacesStore: rows, parseRows } = load('src/renderer/stores/open-workspaces-store.ts');
const row = () => rows.getState().entries.find(e => e.key === rows.getState().activeKey);
let a,b,keyA,keyB;
check('two explicit creations preserve old Space and use one shared panel, no CLI or grid switch', () => {
  rows.setState({ entries: [{ key:'old', kind:'terminals', name:'Old', contents:['terminals'], workspaceId:'space-old', workspaceName:'Old', renamed:false }], activeKey:'old' });
  a=rows.getState().createSwarmWorkspace(); keyA=row().key;
  b=rows.getState().createSwarmWorkspace(); keyB=row().key;
  assert.notEqual(a,b); assert.equal(rows.getState().entries.length,3);
  assert.equal(row().swarmWorkspaceId,b); assert.equal(row().workspaceId,undefined);
  assert.equal(rows.getState().entries[0].workspaceId,'space-old'); assert.equal(calls.opened,1); assert.equal(calls.switched,0);
  assert.equal(terminal.getState().sessions[0].id,'running-old-agent');
});
check('scoped rows survive exact export/import without singleton deduplication', () => {
  const before=JSON.stringify(rows.getState().exportRows()); rows.getState().importRows(JSON.parse(before));
  assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().exportRows())),JSON.parse(before));
  const parsed=parseRows({entries:[...rows.getState().entries,{...row(),key:'duplicate'}],activeKey:keyA});
  assert.equal(parsed.entries.length,3); assert.equal(parsed.activeKey,keyA);
});
check('switching back selects original context without opening a saved grid', () => {
  rows.getState().activate(keyA); assert.equal(row().swarmWorkspaceId,a); assert.equal(calls.switched,0);
});
check('focused shared tool belongs to active scoped row rather than first row', () => {
  const model=load('src/renderer/stores/sidebar-rows.ts'); const entries=rows.getState().entries;
  const visible=entries.map(e=>({key:e.key,entryKey:e.key}));
  assert.equal(model.focusedRowKey(visible,entries,{what:'tool',kind:'swarm'},'space-old',keyB),keyB);
});
check('temporarily absent shared dock does not discard durable scoped rows', () => {
  tabs.clear(); rows.getState().reconcileRowsWithDock();
  assert.ok(rows.getState().entries.some(e=>e.swarmWorkspaceId===a)); assert.ok(rows.getState().entries.some(e=>e.swarmWorkspaceId===b));
});
check('closing inactive row leaves the selected swarm and shared dock intact', () => {
  rows.getState().activate(keyB); calls.removed=[]; rows.getState().close(keyA);
  assert.equal(row().swarmWorkspaceId,b); assert.equal(calls.removed.length,0);
});
check('explicit subitem close targets its row even when another swarm is active', () => {
  const c=rows.getState().createSwarmWorkspace(); const keyC=row().key;
  rows.getState().noteClosed('swarm',keyB);
  assert.equal(row().swarmWorkspaceId,c); assert.equal(row().key,keyC); assert.ok(!rows.getState().entries.some(e=>e.key===keyB));
});
const drafts=load('src/renderer/lib/swarm-wizard-drafts.ts');
const legacy=load('src/renderer/lib/wizard-drafts.ts');
const key1=drafts.swarmDraftKey(a),key2=drafts.swarmDraftKey(b);
const first={step:'agents',goal:'Original mission',slots:[{role:'builder',agentType:'codex'}]};
check('two scoped drafts retain independent mission/step and leave legacy draft unchanged', () => {
  legacy.saveDraft(legacy.SWARM_WIZARD_DRAFT_KEY,1,'project-a',{goal:'legacy'});
  drafts.saveSwarmDraft(key1,1,'project-a',first); assert.equal(drafts.loadSwarmDraft(key2,1,'project-a'),null);
  drafts.saveSwarmDraft(key2,1,'project-a',{step:'mission',goal:'Second'});
  assert.deepEqual(JSON.parse(JSON.stringify(drafts.loadSwarmDraft(key1,1,'project-a'))),first);
  assert.equal(legacy.loadDraft(legacy.SWARM_WIZARD_DRAFT_KEY,1,'project-a').goal,'legacy');
  assert.equal(drafts.hasPendingSwarmDrafts(),false);
});
check('explicit scoped drafts survive weeks while legacy age policy remains unchanged', () => {
  for(const key of [key1,legacy.SWARM_WIZARD_DRAFT_KEY]) { const d=JSON.parse(storage.get(key)); d.savedAt=Date.now()-30*86400000; storage.set(key,JSON.stringify(d)); }
  assert.deepEqual(JSON.parse(JSON.stringify(drafts.loadSwarmDraft(key1,1,'project-a'))),first);
  assert.equal(drafts.loadSwarmDraft(legacy.SWARM_WIZARD_DRAFT_KEY,1,'project-a'),null);
  assert.equal(drafts.loadSwarmDraft(key1,1,'project-b'),null);
});
check('failed persistence pins newest draft across remount and fails close until retry succeeds', () => {
  failStorage=true; const newest={...first,goal:'Unsaved latest'};
  assert.equal(drafts.saveSwarmDraft(key1,1,'project-a',newest),false);
  assert.deepEqual(drafts.loadSwarmDraft(key1,1,'project-a'),newest); assert.equal(drafts.hasPendingSwarmDrafts(),true);
  assert.throws(()=>drafts.flushPendingSwarmDrafts(),/could not be saved/);
  failStorage=false; drafts.flushPendingSwarmDrafts(); assert.equal(drafts.hasPendingSwarmDrafts(),false);
  assert.equal(JSON.parse(storage.get(key1)).value.goal,'Unsaved latest');
});
check('close flush captures mounted latest text before debounce and keeps original project ownership', () => {
  const off=drafts.registerSwarmDraftWriter(()=>drafts.saveSwarmDraft(key1,1,'project-a',{goal:'Typed immediately before Close'}));
  project.setState({currentProject:{metadata:{id:'project-b'}}}); drafts.flushPendingSwarmDrafts(); off();
  assert.equal(drafts.loadSwarmDraft(key1,1,'project-a').goal,'Typed immediately before Close');
  assert.equal(drafts.loadSwarmDraft(key1,1,'project-b'),null);
  drafts.clearSwarmDraft(key2,'project-a'); assert.ok(storage.has(key1)); assert.ok(storage.has(legacy.SWARM_WIZARD_DRAFT_KEY));
});
check('legacy failed-write recovery preserves both project drafts and project-specific clear', () => {
  const key=legacy.SWARM_WIZARD_DRAFT_KEY; failStorage=true;
  drafts.saveSwarmDraft(key,1,'project-a',{goal:'Pinned A'}); failStorage=false;
  drafts.saveSwarmDraft(key,1,'project-b',{goal:'Saved B'});
  assert.equal(drafts.loadSwarmDraft(key,1,'project-a').goal,'Pinned A'); assert.equal(drafts.hasPendingSwarmDrafts(),true);
  drafts.flushPendingSwarmDrafts(); assert.equal(drafts.hasPendingSwarmDrafts(),false);
  assert.equal(drafts.loadSwarmDraft(key,1,'project-a').goal,'Pinned A');
  assert.equal(drafts.loadSwarmDraft(key,1,'project-b').goal,'Saved B');
  drafts.saveSwarmDraft(key,1,'project-a',{goal:'Reopened and edited A'});
  assert.equal(drafts.loadSwarmDraft(key,1,'project-a').goal,'Reopened and edited A');
  assert.equal(drafts.loadSwarmDraft(key,1,'project-b').goal,'Saved B');
  drafts.clearSwarmDraft(key,'project-a');
  assert.equal(drafts.loadSwarmDraft(key,1,'project-b').goal,'Saved B');
});
check('legacy close cannot stop another scoped row while that record is displayed', () => {
  const helper=load('src/renderer/lib/swarm-row-context.ts');
  const legacyRow={key:'legacy',contents:['swarm'],workspaceId:'legacy-grid'};
  const scoped={key:'scoped',contents:['swarm'],swarmWorkspaceId:'scope-b'};
  assert.equal(helper.swarmRowContext(legacyRow,'legacy-grid','scope-b',[legacyRow,scoped]),'legacy-grid');
  assert.equal(helper.swarmRowContext(scoped,'legacy-grid','other',[legacyRow,scoped]),'scope-b');
  assert.equal(helper.swarmRowContext(legacyRow,'legacy-grid','old-saved',[legacyRow,scoped]),'old-saved');
});
check('old floated Swarm blocks new creation/selection before any row mutation', () => {
  rows.getState().activate('old');
  floating.setState({floatingPanels:{dock_spale_swarm:{component:'spale-swarm'}}});
  const before=JSON.stringify(rows.getState().exportRows());
  assert.equal(rows.getState().createSwarmWorkspace(),null);
  const scope=rows.getState().entries.find(e=>e.swarmWorkspaceId); rows.getState().activate(scope.key);
  assert.equal(JSON.stringify(rows.getState().exportRows()),before);
  floating.setState({floatingPanels:{}});
});
check('Chat opens its independent destination without a dock tab or row, leaving Swarm/Space untouched', () => {
  const before=rows.getState().entries.map(e=>({...e,contents:[...e.contents]}));
  const activeBefore=rows.getState().activeKey;
  rows.getState().openChatTab();
  assert.ok(!rows.getState().entries.some(e=>e.contents.includes('chat')),'no row lists the chat');
  assert.equal(rows.getState().entries.length,before.length); assert.equal(rows.getState().activeKey,activeBefore);
  assert.equal(destination.getState().open,'chat'); assert.equal(tabs.has('dock_spale_chat'),false,'Chat never enters a workspace dock');
  for(const prior of before) assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().entries.find(e=>e.key===prior.key))),JSON.parse(JSON.stringify(prior)));
  assert.equal(calls.switched,0); assert.equal(terminal.getState().sessions[0].id,'running-old-agent');
});
check('Chat opened with no active row (the resting state) still makes no row, and the rows round-trip', () => {
  rows.setState({activeKey:null}); const count=rows.getState().entries.length;
  rows.getState().openChatTab();
  assert.equal(rows.getState().entries.length,count); assert.equal(rows.getState().activeKey,null);
  assert.ok(!rows.getState().entries.some(e=>e.contents.includes('chat')));
  const snapshot=JSON.parse(JSON.stringify(rows.getState().exportRows())); rows.getState().importRows(snapshot);
  const back=JSON.parse(JSON.stringify(rows.getState().exportRows()));
  assert.deepEqual(back.entries,snapshot.entries); assert.equal(back.activeKey,snapshot.entries.at(-1).key);
  assert.ok(rows.getState().entries.some(e=>e.swarmWorkspaceId),'the swarm row is untouched');
});
check('a snapshot written when Chat had a row loses that row on the way in', () => {
  const saved=rows.getState().exportRows(); rows.setState({entries:[],activeKey:null});
  rows.getState().importRows({entries:[
    {key:'ow-old-chat',kind:'chat',name:'SpaleChat',contents:['chat'],renamed:false},
    {key:'ow-old-swarm',kind:'swarm',name:'SpaleSwarm',contents:['swarm'],renamed:false},
  ],activeKey:'ow-old-chat'});
  assert.equal(rows.getState().entries.map(e=>e.kind).join(','),'swarm');
  assert.ok(!rows.getState().entries.some(e=>e.contents.includes('chat')));
  rows.getState().importRows({entries:[],activeKey:null}); assert.equal(rows.getState().entries.length,0);
  rows.getState().importRows(saved);
});
const rowsModule=load('src/renderer/stores/open-workspaces-store.ts');
const spaceRow={key:'space',kind:'terminals',name:'Old',workspaceName:'Old',workspaceId:'space-old',contents:['terminals'],renamed:false};
const legacyRow={key:'legacy-row',kind:'swarm',name:'SpaleSwarm',contents:['swarm'],renamed:false};
rows.setState({entries:[spaceRow,legacyRow],activeKey:'space'});
tabs.clear();tabs.add('dock_terminal_running-old-agent');tabs.add('dock_spale_swarm');
rowsModule.wireOpenWorkspaces();
check('initial same-ID Space hides restored legacy panel and retains exact row and session ownership',()=>{
  assert.equal(tabs.has('dock_spale_swarm'),false);assert.ok(tabs.has('dock_terminal_running-old-agent'));
  assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().entries)),[spaceRow,legacyRow]);
  assert.equal(rows.getState().activeKey,'space');assert.equal(calls.switched,0);
});
for(const scoped of [false,true])check(`same-ID Space to ${scoped?'scoped':'legacy'} Swarm to Space preserves rows, drafts and Kai`,()=>{
  const swarm={...legacyRow,...(scoped?{swarmWorkspaceId:'scoped-fixture'}:{})};
  rows.setState({entries:[spaceRow,swarm],activeKey:'space'});
  const before=JSON.stringify(rows.getState().entries),sessions=JSON.stringify(terminal.getState().sessions);
  const draftKey=drafts.swarmDraftKey(scoped?'scoped-fixture':undefined);drafts.saveSwarmDraft(draftKey,1,'project-a',{step:'agents',goal:'unchanged-step-3'});const draftBefore=storage.get(draftKey);
  rows.getState().activate(swarm.key);assert.ok(tabs.has('dock_spale_swarm'));assert.equal(rows.getState().activeKey,swarm.key);
  rows.getState().activate('space');assert.equal(tabs.has('dock_spale_swarm'),false);
  assert.equal(JSON.stringify(rows.getState().entries),before);assert.equal(rows.getState().activeKey,'space');
  rows.getState().reconcileRowsWithDock();dock.getState().bump();
  assert.equal(JSON.stringify(rows.getState().entries),before);
  assert.equal(JSON.stringify(terminal.getState().sessions),sessions);assert.equal(storage.get(draftKey),draftBefore);assert.equal(calls.switched,0);
  rows.getState().activate(swarm.key);assert.ok(tabs.has('dock_spale_swarm'));assert.equal(JSON.stringify(rows.getState().entries),before);
  rows.getState().activate('space');
});
check('late restored panel is hidden idempotently without row closure on the next dock notification',()=>{
  rows.setState({entries:[spaceRow,legacyRow],activeKey:'space'});tabs.add('dock_spale_swarm');dock.getState().bump();
  const before=JSON.stringify(rows.getState().entries);rows.getState().syncSwarmPresentation();
  rows.getState().syncSwarmPresentation();dock.getState().bump();rows.getState().reconcileRowsWithDock();
  assert.equal(tabs.has('dock_spale_swarm'),false);assert.equal(JSON.stringify(rows.getState().entries),before);assert.equal(rows.getState().activeKey,'space');
});
check('no active row and a row explicitly owning Swarm retain the shared panel',()=>{
  rows.setState({entries:[spaceRow,legacyRow],activeKey:legacyRow.key});rows.getState().syncSwarmPresentation();rows.getState().activate(legacyRow.key);
  rows.setState({activeKey:null});rows.getState().syncSwarmPresentation();assert.ok(tabs.has('dock_spale_swarm'));
  rows.getState().activate(legacyRow.key);rows.getState().syncSwarmPresentation();assert.ok(tabs.has('dock_spale_swarm'));
});
check('the last row closing lands on the Dashboard, and a snapshot with an old Home row restores to no rows',()=>{
  rows.setState({entries:[legacyRow],activeKey:legacyRow.key});destination.setState({open:null});
  rows.getState().close(legacyRow.key);
  assert.equal(rows.getState().entries.length,0);assert.equal(rows.getState().activeKey,null);assert.equal(destination.getState().open,'dashboard');
  rows.getState().importRows({entries:[{key:'old-home',kind:'home',name:'Home',contents:[],renamed:false},legacyRow],activeKey:'old-home'});
  assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().entries.map(e=>e.key))),[legacyRow.key]);assert.equal(rows.getState().activeKey,legacyRow.key);
});
check('explicit close of a visible legacy tab still closes its row; visibility removal does not',()=>{
  rows.setState({entries:[spaceRow,legacyRow],activeKey:legacyRow.key});rows.getState().activate(legacyRow.key);
  dock.getState().removeTab('dock_spale_swarm');
  assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().entries)),[spaceRow]);assert.equal(rows.getState().activeKey,'space');
  rows.setState({entries:[spaceRow,legacyRow],activeKey:'space'});rows.getState().close(legacyRow.key);
  assert.deepEqual(JSON.parse(JSON.stringify(rows.getState().entries)),[spaceRow]);
});
check('floating Swarm is left alone by presentation sync',()=>{
  rows.setState({entries:[spaceRow,legacyRow],activeKey:'space'});tabs.add('dock_spale_swarm');
  floating.setState({floatingPanels:{dock_spale_swarm:{}}});rows.getState().syncSwarmPresentation();
  assert.ok(tabs.has('dock_spale_swarm'));floating.setState({floatingPanels:{}});rows.getState().syncSwarmPresentation();
  assert.equal(tabs.has('dock_spale_swarm'),false);assert.equal(calls.floating,0);
});
(async () => {
  rows.setState({entries:[spaceRow,legacyRow],activeKey:'space'});tabs.delete('dock_spale_swarm');
  const beforeSettled=JSON.stringify(rows.getState().entries);
  await rowsModule.suspendRowTrackingRestoringRows(async()=>{
    tabs.add('dock_spale_swarm');dock.getState().bump();rows.getState().syncSwarmPresentation();
    assert.ok(tabs.has('dock_spale_swarm'),'intermediate restore is not filtered before ownership settles');
  });
  check('outer restore completion filters late Swarm without adopting, dropping or changing final rows',()=>{
    assert.equal(tabs.has('dock_spale_swarm'),false);assert.equal(JSON.stringify(rows.getState().entries),beforeSettled);
    assert.equal(rows.getState().activeKey,'space');assert.equal(terminal.getState().sessions[0].id,'running-old-agent');assert.equal(calls.switched,0);
  });
  const actualFloat=load('src/renderer/stores/floating-store.ts').useFloatingStore;
  await actualFloat.getState().undockPanel('dock_spale_swarm','spale-swarm',{});
  check('actual float store refuses Swarm without spawning a window or changing ownership', () => {
    assert.equal(calls.floating,0); assert.equal(Object.keys(actualFloat.getState().floatingPanels).length,0);
    const source=fs.readFileSync(path.join(root,'src/renderer/components/dock/DockLayout.tsx'),'utf8');
    assert.match(source,/import \{[^}]*\bdetachSwarm\b[^}]*\} from '\.\.\/\.\.\/lib\/swarm-popout';/);
    assert.match(source,/onDetach=\{\(\) => \{(?:\s*\/\/[^\n]*)*\s*if \(component === 'spale-swarm'\) \{[^\n]*\bdetachSwarm\(\);[^\n]*return; \}/);
    assert.match(source,/label: 'Undock to Window',\s*icon: [^\n]*\s*onClick: \(\) => \{\s*setTabCtxMenu\(null\);\s*if \(component === 'spale-swarm'\) \{ void detachSwarm\(\); return; \}/);
  });
  await actualFloat.getState().undockPanel('editor-one','editor',{filePath:'fixture.txt'});
  check('other panel types retain the existing float route', () => {
    assert.equal(calls.floating,1); assert.ok(actualFloat.getState().floatingPanels['editor-one']);
  });
  check('HMR disposal prevents the old module from closing a replacement module hidden legacy row',()=>{
    const snapshot={entries:[spaceRow,legacyRow],activeKey:'space'};
    rows.getState().importRows(snapshot);tabs.add('dock_spale_swarm');dock.getState().bump();
    const beforeOld=JSON.stringify(rows.getState().entries),beforeSessions=JSON.stringify(terminal.getState().sessions);
    assert.equal(hotDisposers.length,1);hotDisposers.splice(0).forEach(dispose=>dispose());
    cache.delete('src/renderer/stores/open-workspaces-store.ts');
    const nextModule=load('src/renderer/stores/open-workspaces-store.ts');const next=nextModule.useOpenWorkspacesStore;
    next.getState().importRows(snapshot);nextModule.wireOpenWorkspaces();next.getState().syncSwarmPresentation();dock.getState().bump();
    assert.equal(tabs.has('dock_spale_swarm'),false);
    assert.equal(JSON.stringify(rows.getState().entries),beforeOld,'disposed listeners must not mutate old rows');
    assert.deepEqual(JSON.parse(JSON.stringify(next.getState().exportRows())),snapshot);
    const savedValues=[...storage.values()].filter(value=>value.includes('legacy-row'));
    assert.ok(savedValues.length>0,'replacement retains legacy ownership in durable fixture storage');
    assert.equal(JSON.stringify(terminal.getState().sessions),beforeSessions);assert.equal(calls.switched,0);
    next.getState().activate('legacy-row');dock.getState().removeTab('dock_spale_swarm');
    assert.deepEqual(JSON.parse(JSON.stringify(next.getState().entries)),[spaceRow]);
    assert.equal(JSON.stringify(rows.getState().entries),beforeOld);
    hotDisposers.splice(0).forEach(dispose=>dispose());
  });
  process.exitCode=failures?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
