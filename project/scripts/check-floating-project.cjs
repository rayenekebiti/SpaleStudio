const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
let count = 0;
const check = (name, fn) => { fn(); count++; };
function load(file, mocks, window) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8').replaceAll('import.meta.hot','undefined'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, module: { exports }, require: id => {
    if (Object.hasOwn(mocks, id)) return mocks[id]; throw new Error(`Unexpected dependency ${id}`);
  }, window, console, Map, Set, Error }, { filename: file });
  return exports;
}
const files = { openFiles: [], activeFilePath: null, closeFile(p) { this.openFiles = this.openFiles.filter(f => f.path !== p); } };
const fileStore = { getState: () => files, setState: patch => Object.assign(files, patch) };
const assist = { openFor: {}, width: 320, setOpen(p, v) { this.openFor[p] = v; }, setWidth(v) { this.width = v; } };
const watches = [];
const window = { spalestudio: { fsWatchFile: p => watches.push(p) } };
const chatLayout = load('src/renderer/lib/chat-dock-layout.ts', {}, window);
const toolWindows = load('src/renderer/lib/tool-windows.ts', {}, window);
const sidebarRows = load('src/renderer/stores/sidebar-rows.ts', { '../lib/tool-windows': toolWindows }, window);
const terminalOwners = load('src/renderer/lib/browser/floating-terminal-owner.ts', { '../../stores/sidebar-rows': sidebarRows }, window);
const transfer = load('src/renderer/lib/floating-transfer.ts', {
  '../stores/file-explorer-store': { useFileExplorerStore: fileStore },
  '../stores/editor-assist-store': { useEditorAssistStore: { getState: () => assist } },
}, window);
const file = (p, content, extra={}) => ({ path:p, name:p, extension:'txt',content,originalContent:'disk',encoding:'utf8',size:4,modifiedAt:8,isBinary:false,isDirty:content!=='disk',isReadOnly:false,...extra });
check('all dirty buffers arrive with cursor, original bytes and assist state', () => {
  transfer.adoptFloatingEditors({ editorFiles:[file('a','draft',{cursorLine:7}),file('b','draft 2',{isReadOnly:true})],activeFilePath:'b',editorAssist:{openFor:{a:true,b:false},width:411} });
  assert.equal(files.openFiles.length,2);assert.equal(files.openFiles[0].cursorLine,7);assert.equal(files.openFiles[0].originalContent,'disk');
  assert.equal(files.openFiles[1].isReadOnly,true);assert.equal(files.activeFilePath,'b');assert.equal(assist.width,411);assert.equal(assist.openFor.a,true);
});
check('conflicting edits reject the entire transfer before mutation', () => {
  const before = JSON.stringify(files.openFiles);
  assert.throws(() => transfer.adoptFloatingEditors({editorFiles:[file('c','new'),file('a','conflict')]}),/different unsaved/);
  assert.equal(JSON.stringify(files.openFiles),before);
});
check('malformed and duplicate path batches reject without mutation', () => {
  const before = JSON.stringify(files.openFiles);
  assert.throws(() => transfer.adoptFloatingEditors({editorFiles:[file('a','draft'),file('A','draft')]}));
  assert.throws(() => transfer.adoptFloatingEditors({editorFiles:[{path:'x',content:'draft'}]}));
  assert.equal(JSON.stringify(files.openFiles),before);
});
check('oversized buffers remain at their source', () => {
  assert.throws(() => transfer.adoptFloatingEditors({editorFiles:[file('big','x'.repeat(17*1024*1024))]}),/too large/);
});
let floating;
let nativeIds = ['terminal-old', 'editor-one'];
let inFlight = false;
let creates = [];
const startupPresented = new Set();
let nodes = [];
let removed = [];
const sessions = [{id:'new',name:'restored',type:'terminal'}];
const rowState = { entries: [{ key: 'unsaved-row', kind: 'terminals', contents: ['terminals'] }], activeKey: 'unsaved-row' };
const workspaceState = { currentWorkspaceId: null };
const projectState = { currentProject: { metadata: { id: 'project-one' } } };
const rowStore = { getState: () => rowState };
const dock = { getModel: () => ({ visitNodes(fn) { nodes.forEach(fn); } }), removeTab: id => removed.push(id) };
Object.assign(window.spalestudio, {
  onFloatClosed: () => () => {}, floatGetIds: async () => [...nativeIds],
  floatRequestDockBack: async id => {
    assert.equal(inFlight,false,'dock requests must be sequential');inFlight=true;
    await Promise.resolve();
    const config = id === 'terminal-old' ? {session:{id:'old'},sessionId:'old',scrollback:'private output',alwaysOnTop:true,startupPresented:true,startupScope:'11111111-1111-4111-8111-111111111111'}
      : {filePath:'a',editorFiles:[file('a','draft'),file('b','draft 2')],content:'private draft'};
    floating.useFloatingStore.getState()._handleDockBackReceived(id,id.startsWith('terminal')?'terminal':'editor',config);
    nativeIds=nativeIds.filter(x=>x!==id);floating.useFloatingStore.getState()._handleFloatClosed(id);inFlight=false;
  },
  floatCreate: async opts => { creates.push(opts); return true; }, floatSetAlwaysOnTop: async () => {},
});
function create(init) { let state; const get=()=>state; const set=p=>{state={...state,...(typeof p==='function'?p(state):p)}};state=init(set,get);return {getState:get,setState:set}; }
floating=load('src/renderer/stores/floating-store.ts', {
  '../lib/chat-dock-layout':chatLayout,
  '../lib/browser/floating-terminal-owner':terminalOwners,
  '../lib/terminal-io':{terminalStartupPresented:id=>startupPresented.has(id),terminalStartupScope:()=> '11111111-1111-4111-8111-111111111111'},
  zustand:{create}, './toast-store':{useToastStore:{getState:()=>({addToast(){}})}},
  './dock-store':{useDockStore:{getState:()=>dock}},
  './terminal-store':{useTerminalStore:{getState:()=>({sessions})},terminalSerializeAddons:new Map([['new',{serialize:()=> 'new history'}]])},
  './open-workspaces-store':{useOpenWorkspacesStore:rowStore},
  './enhanced-workspace-store':{useEnhancedWorkspaceStore:{getState:()=>workspaceState}},
  './project-store':{useProjectStore:{getState:()=>projectState}},
  './file-explorer-store':{useFileExplorerStore:fileStore}, './editor-assist-store':{useEditorAssistStore:{getState:()=>assist}},
},window);
(async()=>{
  const panels=await floating.dockProjectFloatingPanels();
  assert.equal(panels.length,2);assert.equal(nativeIds.length,0);count++;
  assert.equal(JSON.stringify(panels).includes('private'),false);assert.equal(JSON.stringify(panels).includes('draft 2'),false);count++;
  assert.deepEqual(Array.from(panels[1].config.editorFilePaths),['a','b']);count++;
  assert.equal(Object.hasOwn(panels[0].config,'startupPresented'),false,'project-close snapshots omit ephemeral startup completion');assert.equal(Object.hasOwn(panels[0].config,'startupScope'),false,'project-close snapshots omit runtime scope');count++;
  const node=(id,component,cfg)=>({getId:()=>id,getType:()=> 'tab',getComponent:()=>component,getConfig:()=>cfg});
  nodes=[node('terminal-new','terminal',{sessionId:'new'}),node('editor-a','editor',{filePath:'a'}),node('editor-b','editor',{filePath:'b'})];
  panels[0].config.terminalLinkOwner={rowKey:'old-row',workspaceId:'old-space',projectId:'old-project'};
  await floating.restoreProjectFloatingPanels(panels,{old:'new'});
  assert.equal(creates[0].panelId,'terminal-new');assert.equal(creates[0].config.session.id,'new');assert.equal(creates[0].config.scrollback,'new history');count++;
  assert.equal(creates[0].config.floatingBoundsKey,'terminal-old');count++;
  assert.equal(creates[0].config.startupPresented,false,'restored fresh process retains startup loading');count++;
  assert.deepEqual(JSON.parse(JSON.stringify(creates[0].config.terminalLinkOwner)),{
    rowKey:'unsaved-row',workspaceId:null,projectId:'project-one',
  },'restored floats recapture the current owner instead of trusting a saved stamp');count++;
  assert.equal(creates[1].config.editorFiles.length,2);assert.equal(creates[1].config.editorFiles[0].content,'draft');count++;
  assert.deepEqual(removed,['terminal-new','editor-a','editor-b']);assert.equal(files.openFiles.length,0);count++;
  startupPresented.add('new');
  await floating.useFloatingStore.getState().undockPanel('quiet-agent','agent',{session:{id:'new'},startupPresented:false});
  assert.equal(creates.at(-1).config.startupPresented,true,'undock reads the current process completion rather than incoming config');count++;
  assert.deepEqual(JSON.parse(JSON.stringify(creates.at(-1).config.terminalLinkOwner)),{
    rowKey:'unsaved-row',workspaceId:null,projectId:'project-one',
  },'undock captures the actual unscoped terminal owner using the production resolver');count++;
  const staleOwner={rowKey:'foreign-row',workspaceId:'foreign-space',projectId:'foreign-project'};
  await floating.useFloatingStore.getState().undockPanel('owner-refresh','terminal',{session:{id:'new'},terminalLinkOwner:staleOwner});
  assert.equal(creates.at(-1).config.terminalLinkOwner.rowKey,'unsaved-row','a caller cannot override the captured owner');count++;
  rowState.activeKey='unrelated-row';
  await floating.useFloatingStore.getState().undockPanel('owner-missing','terminal',{session:{id:'new'},terminalLinkOwner:staleOwner});
  assert.equal(creates.at(-1).config.terminalLinkOwner,null,'an unrelated active row invalidates a stale incoming stamp');count++;
  rowState.activeKey='unsaved-row';
  const saved=floating.snapshotProjectFloatingPanels().find(panel=>panel.panelId==='quiet-agent');
  assert.equal(Object.hasOwn(saved.config,'startupPresented'),false,'ordinary snapshots never persist startup completion');assert.equal(Object.hasOwn(saved.config,'startupScope'),false,'ordinary snapshots omit runtime scope');count++;
  startupPresented.delete('new');
  await floating.useFloatingStore.getState().undockPanel('starting-agent','agent',{session:{id:'new'},startupPresented:true});
  assert.equal(creates.at(-1).config.startupPresented,false,'stale saved completion cannot suppress fresh startup');count++;
  await checkStartupTransfers();
  window.spalestudio.floatCreate=async()=>false;removed=[];
  await assert.rejects(floating.restoreProjectFloatingPanels([{panelId:'another',component:'terminal',config:{sessionId:'new'},alwaysOnTop:false}]),/could not be restored/);
  assert.equal(removed.length,0);count++;
  console.log(`floating project checks: ${count} passed`);
})().catch(error=>{console.error(error);process.exitCode=1});

function productionFunction(file, predicate) {
  const source=ts.createSourceFile(file,fs.readFileSync(path.join(root,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let found;
  const visit=node=>{if(!found&&predicate(node,source))found=node;ts.forEachChild(node,visit)};
  visit(source);assert(found,'production callback exists: '+file);
  return ts.transpileModule('('+found.getText(source)+')',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
}
async function checkStartupTransfers(){
  const app='src/renderer/FloatingApp.tsx';
  const hydrate=productionFunction(app,(node,source)=>ts.isArrowFunction(node)&&node.getText(source).startsWith('() => {\n    if (hydrated.current) return;'));
  const dockBack=productionFunction(app,(node,source)=>ts.isArrowFunction(node)&&ts.isVariableDeclaration(node.parent)&&node.parent.name.getText(source)==='handleDockBack');
  const receive=productionFunction('src/renderer/components/dock/DockLayout.tsx',(node)=>ts.isArrowFunction(node)&&ts.isCallExpression(node.parent)&&node.parent.expression.getText().endsWith('.onFloatDockBack'));
  let io=new Map(), state={sessions:[]};
  const calls=[];
  const beginTerminalIO=id=>{calls.push('begin:'+id);if(!io.has(id))io.set(id,false)};
  const markTerminalStartupPresented=id=>{calls.push('mark:'+id);assert(io.has(id),'begin precedes adoption');io.set(id,true)};
  const useTerminalStore={getState:()=>({...state,addSession:session=>{calls.push('add:'+session.id);assert.equal(io.get(session.id),true,'adopt startup before publishing');state.sessions.push(session)}}),setState:fn=>{const update=fn(state);assert.equal(io.get(update.sessions.at(-1).id),true,'replacement adopts startup before publishing');Object.assign(state,update)}};
  const untouched=name=>new Proxy({},{get:(_t,key)=>{throw Error(`agent transfer touched ${name}.${String(key)}`)}});
  const gitTransfer=load('src/renderer/lib/automation-git-transfer.ts',{'../stores/git-store':untouched('git-store'),
    './automation-contract':untouched('automation-contract'),'./panel-lifecycle-owners':untouched('panel-lifecycle-owners')},window);
  const automationTransfer={...load('src/renderer/lib/automation-floating-transfer.ts',{},window),
    ...load('src/renderer/lib/automation-draft-adoption.ts',{'./automation-note-controller':untouched('automation-note-controller'),
      './automation-memory-controller':untouched('automation-memory-controller'),'../stores/notes-store':untouched('notes-store'),
      './automation-floating-editors':untouched('automation-floating-editors'),'./agent-draft-close':untouched('agent-draft-close')},window)};
  assert(gitTransfer.FLOATING_GIT_COMPONENTS.size>0&&!gitTransfer.FLOATING_GIT_COMPONENTS.has('agent'));
  const base={...gitTransfer,adoptTerminalStartupScope(){},component:'agent',config:{session:{id:'quiet'},startupPresented:true},hydrated:{current:false},useTerminalStore,beginTerminalIO,markTerminalStartupPresented,pendingScrollback:new Map(),supersedeQueuedOutput(){},setReady(){calls.push('ready')}};
  vm.runInNewContext(hydrate,base)();
  assert.deepEqual(calls,['begin:quiet','mark:quiet','add:quiet','ready']);count++;
  let outgoing;
  const outbound={...gitTransfer,useTerminalStore,terminalStartupScope:()=> '11111111-1111-4111-8111-111111111111',component:'agent',config:{session:{id:'quiet'},sessionId:'quiet',startupPresented:false},panelId:'panel',alwaysOnTop:false,saveBeforeLeaving:fn=>fn(),freezeAgentWindowInput:()=>()=>{},document:{getElementById:()=>null},terminalSerializeAddons:new Map(),terminalStartupPresented:id=>io.get(id)===true,window:{spalestudio:{floatDockBack:async(_panel,_component,config)=>{outgoing=config}}}};
  vm.runInNewContext(dockBack,outbound)();await Promise.resolve();
  assert.equal(outgoing.startupPresented,true,'dock-back sends current completion, not initial config');count++;
  vm.runInNewContext(dockBack,outbound)({id:'replacement'});await Promise.resolve();
  assert.equal(outgoing.sessionId,'replacement');assert.equal(outgoing.startupPresented,false,'replacement does not inherit old process completion');count++;
  for(const replacement of [false,true]){
    io=new Map();state={sessions:[{id:'old',name:'Quiet'}]};calls.length=0;
    const id=replacement?'new':'quiet';
    const config={session:{id,cliId:'codex'},sessionId:id,startupPresented:true,...(replacement?{replaceSessionId:'old'}:{})};
    let ack;const done=new Promise(resolve=>ack=resolve);
    const context={...base,...automationTransfer,...chatLayout,...toolWindows,useOpenWorkspacesStore:rowStore,useTerminalStore,useDockStore:{getState:()=>({addDockTab(){assert.equal(io.get(id),true,'receiver marks startup before panel mounts');calls.push('dock')}})},getPanelTitle:()=> 'Terminal',useFloatingStore:{getState:()=>({_handleDockBackReceived(){}})},window:{spalestudio:{terminalList:async()=>[{id,isActive:true}],floatDockBackAck:async(_request,error)=>ack(error)}}};
    vm.runInNewContext(receive,context)('panel','agent',config,'request');
    const error=await done;assert.equal(error,undefined,error);assert(calls.includes('dock'));count++;
  }
}
