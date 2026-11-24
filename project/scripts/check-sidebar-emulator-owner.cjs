const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
function extract(file, name, callback = false) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) {
    if (callback && ts.isVariableDeclaration(node) && node.name.getText(source) === name) found = node.initializer.arguments[0];
    if (!callback && ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(source); assert(found, `actual production ${name} found`);
  const printed = ts.createPrinter().printNode(callback ? ts.EmitHint.Expression : ts.EmitHint.Unspecified, found, source);
  return ts.transpileModule(callback ? `${name} = ${printed}` : printed.replace(/^export /, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const entryA = {key:'A',kind:'swarm',contents:['swarm']}, entryB = {key:'B',kind:'swarm',contents:['swarm']};
const panel = {collapsed:false,displayedView:{workspaceId:'row:A',view:'emulator'},workspaceId:'row:B',states:{'row:A':{view:'emulator',openViews:['emulator']},'row:B':{view:'browser',openViews:[]}}};
const calls = []; let front, stopped;
const browser = { workspaceId: 'row:A', tabs: [], activeTabId: null, hydrate: scope => { browser.workspaceId = scope; }, activateTab: id => { calls.push(['browser-tab',id]); browser.activeTabId = id; } };
const RIGHT_PANEL_VIEW_LABELS={browser:'Browser',editor:'Editor',git:'Git',skills:'Skills',review:'Review',emulator:'Emulator'};
panel.setWorkspace = scope => { calls.push(['workspace',scope]); panel.workspaceId=scope; };
panel.setView = view => calls.push(['view',view]); panel.setCollapsed = value => {calls.push(['collapsed',value]);panel.collapsed=value;};
panel.closeView = (view,scope) => calls.push(['close',view,scope]);
const context = {
  RIGHT_PANEL_VIEW_LABELS, emulatorSidebarLabel:()=>RIGHT_PANEL_VIEW_LABELS.emulator, openItemsFor:undefined, closeItem:undefined, currentWorkspaceId:null, entryByKey:new Map([['A',entryA],['B',entryB]]),
  useRightPanelStore:{getState:()=>panel}, rowSwarmWorkspaceId:()=>null,
  rowHoldsCurrentGrid:entry=>entry.contents.includes('terminals'), workspaceTerminals:()=>[], hostLabel:url=>url,
  useBrowserStore:{getState:()=>browser},
  frontRow:async entry=>{calls.push(['front',entry.key]);return await new Promise(resolve=>{front=resolve})},
  useAndroidStore:{getState:()=>({closeEmulatorOwner:async scope=>{calls.push(['stop',scope]);return await new Promise(resolve=>{stopped=resolve})}})},
  confirmRightPanelClose:()=>{throw Error('closing one emulator must not confirm/close the entire row')},
};
vm.createContext(context);
vm.runInContext(extract('src/renderer/components/layout/open-items.ts','openItemsFor'),context);
vm.runInContext(extract('src/renderer/components/layout/Sidebar.tsx','closeItem',true),context);
vm.runInContext(extract('src/renderer/components/layout/open-items.ts','focusBrowserTab'),context);
const input=entry=>({entry,currentWorkspaceId:null,focusTarget:{what:'none'},threads:null,dockedTools:[]});
(async()=>{
  assert.equal(context.openItemsFor(input(entryA)).length,0,'inactive visited Emulator is not an open panel child');
  panel.workspaceId='row:A';
  const child=context.openItemsFor(input(entryA))[0];
  assert.equal(child.label,'Emulator'); assert.equal(child.mark.rightPanel,'emulator');
  assert.equal(child.closes.scope,'row:A'); assert.equal(child.active,true);
  assert.equal(context.openItemsFor(input(entryB)).length,0,'another row cannot inherit the emulator child');
  child.focus(); await new Promise(setImmediate);
  assert.deepEqual(calls,[['front','A']],'focus waits for owning workspace activation');
  front(true); await new Promise(setImmediate);
  assert.deepEqual(calls,[['front','A'],['workspace','row:A'],['view','emulator'],['collapsed',false]]);
  calls.length=0; panel.workspaceId='row:B';
  const failed=context.closeItem({entryKey:'A'},child); await new Promise(setImmediate);
  assert.deepEqual(calls,[['stop','row:A']],'inactive child closes its exact emulator owner');
  stopped(false); await failed;
  assert.deepEqual(calls,[['stop','row:A']],'failed native shutdown retains the child');
  calls.length=0;
  const success=context.closeItem({entryKey:'A'},child); await new Promise(setImmediate);
  assert.deepEqual(calls,[['stop','row:A']],'pending shutdown retains the child');
  stopped(true); await success;
  assert.deepEqual(calls,[['stop','row:A'],['close','emulator','row:A']]);
  assert.equal(panel.workspaceId,'row:B','closing an inactive child cannot switch another workspace');
  calls.length=0;panel.workspaceId='row:A';
  for(const view of Object.keys(RIGHT_PANEL_VIEW_LABELS)) {
    panel.displayedView={workspaceId:'row:A',view};
    const items=context.openItemsFor(input(entryA));
    assert.equal(items.length,1,'one current child, regardless of visited tools');
    assert.equal(items[0].id,view === 'browser' ? 'r:browser' : 'r:right-panel');assert.equal(items[0].label,RIGHT_PANEL_VIEW_LABELS[view]);assert.equal(items[0].mark.rightPanel ?? items[0].mark.open,view);
  }
  panel.collapsed=true;
  assert.equal(context.openItemsFor(input(entryA)).length,0,'collapse hides the current tool despite retained openViews');
  assert.deepEqual(calls,[],'listing/collapse does not stop resources');
  panel.collapsed=false;panel.displayedView={workspaceId:'row:A',view:'editor'};
  const editor=context.openItemsFor(input(entryA))[0];
  await context.closeItem({entryKey:'A'},editor);
  assert.deepEqual(calls,[['collapsed',true]],'non-Emulator tool close only hides and keeps draft ownership');
  calls.length=0;panel.workspaceId='row:B';panel.collapsed=false;
  await context.closeItem({entryKey:'A'},editor);
  assert.deepEqual(calls,[],'stale close cannot hide a different owner');
  panel.collapsed=true;
  for(const kind of ['terminals','swarm']) {
    panel.collapsed=true;const entry={key:kind,kind,contents:[kind]};
    const own={...input(entry),browserTabs:[{id:'owned-tab',url:'https://fixture.example/',title:'Owned page'}],browserWorkspaceId:'row:'+kind,activeBrowserTabId:'owned-tab'};
    const children=context.openItemsFor(own);
    assert.equal(children.length,1,`${kind} workspace shows its own Browser child`);
    assert.equal(children[0].mark.open,'browser'); assert.equal(children[0].browser.tabs.length,1); assert.equal(children[0].label,'Owned page');
    browser.tabs=own.browserTabs;browser.activeTabId='owned-tab';
    assert.equal(context.openItemsFor({...own,browserWorkspaceId:'row:other'}).length,0,`${kind} cannot inherit another workspace browser`);
    calls.length=0; panel.workspaceId='row:other';
    children[0].focus(); await new Promise(setImmediate);
    assert.deepEqual(calls,[['front',kind]]);
    front(true); await new Promise(setImmediate);
    assert.deepEqual(calls,[['front',kind],['workspace','row:'+kind],['view','browser'],['collapsed',false]],'Browser focus writes only the activated row panel state');
  }
  panel.collapsed=false;panel.workspaceId='row:A';panel.displayedView={workspaceId:'row:A',view:'browser'};
  const owned={...input(entryA),browserWorkspaceId:'row:A',browserTabs:[{id:'first',url:'https://one.example/',title:'First page'},{id:'second',url:'https://two.example/',title:'Second page'}],activeBrowserTabId:'second'};
  let items=context.openItemsFor(owned);
  assert.equal(items.length,1,'two pages plus Browser host still produce only one sidebar row');
  assert.equal(items[0].browser.tabs.length,2,'count includes actual tabs, never the Browser panel host');
  assert.equal(items[0].label,'Second page','row title follows last focused tab rather than the first page');
  assert.equal(items[0].browser.activeTabId,'second');
  const browserClose = items[0];
  panel.displayedView={workspaceId:'row:A',view:'editor'};calls.length=0;
  await context.closeItem({entryKey:'A'},browserClose);
  assert.deepEqual(calls,[],'stale Browser close cannot hide a different tool');
  panel.displayedView={workspaceId:'row:A',view:'browser'};
  browser.tabs=owned.browserTabs;browser.activeTabId='second';calls.length=0;
  items[0].focus();await new Promise(setImmediate);front(true);await new Promise(setImmediate);
  assert.equal(browser.activeTabId,'second','body reveals Browser without switching the tab');
  assert(!calls.some(call=>call[0]==='browser-tab'),'body does not issue a replacement selection');
  panel.displayedView={workspaceId:'row:A',view:'editor'};
  items=context.openItemsFor(owned);
  assert.equal(items.filter(item=>item.browser).length,1,'Browser remains a single child while another tool is focused');
  assert.equal(items.find(item=>item.browser).label,'Second page','leaving Browser keeps its last title');
  assert.equal(items.find(item=>item.browser).closes,undefined,'inactive Browser does not offer to close another tool');
  calls.length=0;
  items.find(item=>item.browser).browser.pick('first');await new Promise(setImmediate);front(true);await new Promise(setImmediate);
  assert.equal(browser.activeTabId,'first','picker switches exactly to the requested page');
  assert(calls.some(call=>call[0]==='view'&&call[1]==='browser'),'picker reveals Browser immediately');
  assert.equal(context.openItemsFor({...owned,activeBrowserTabId:'first'})[0].label,'First page','row title updates after tab selection');
  calls.length=0;browser.tabs=owned.browserTabs.filter(tab=>tab.id!=='second');
  items[0].browser.pick('second');await new Promise(setImmediate);front(true);await new Promise(setImmediate);
  assert.equal(browser.activeTabId,'first','a closed menu tab never replaces the current tab');
  assert.deepEqual(calls,[['front','A']],'stale picker does not reveal another page');
  calls.length=0;
  items[0].browser.pick('first');await new Promise(setImmediate);front(false);await new Promise(setImmediate);
  assert.deepEqual(calls,[['front','A']],'refused owner switch never selects or reveals a tab');
  assert.equal(context.openItemsFor({...owned,browserTabs:[{id:'blank',url:'about:blank'}],activeBrowserTabId:'blank'})[0].label,'Browser','untitled page uses Browser fallback');
  panel.collapsed=true;
  assert.equal(context.openItemsFor({...owned,browserTabs:[],activeBrowserTabId:null}).length,0,'closed empty Browser does not leave a phantom row');
  console.log('PASS selected right-panel tool label/icon/single-child/collapse/owner checks, exact Emulator close/failure retention, and independent Browser children across Space/Swarm; no native calls.');
})().catch(error=>{console.error(error);process.exitCode=1});
