const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const {createStore}=require('zustand/vanilla');
const same=(a,b)=>assert.deepEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));
const root=path.resolve(__dirname,'..'),make=v=>createStore(()=>v);
const project=make({currentProject:{metadata:{id:'project',name:'Project'}},markDirty(){}});
const toasts=[],closed=[],created=[],db=new Map(),nativeSessions=new Map();
const toast=make({addToast:(...args)=>toasts.push(args)});
const files=make({openFiles:[],activeFilePath:null,rootPath:null,expandedPaths:new Set(),showHidden:false,
  openFile:async p=>files.setState({openFiles:[...files.getState().openFiles,{path:p}]}),
  restoreWorkspace:async rootPath=>files.setState({rootPath})});
const floating=make({floatingPanels:{}});
const swarms=make({swarms:{},hydrate(){}});
let dockJson={layout:{type:'row',children:[]}};
const nodes=new Map();
const destination=make({open:null,show:open=>destination.setState({open}),land:()=>destination.setState({open:'dashboard'}),close:()=>destination.setState({open:null})});
const dock=make({_version:0,
  model:{getNodeById:id=>nodes.get(id),getMaximizedTabset:()=>null,getActiveTabset:()=>null,visitNodes(){},doAction(){}},
  getModel:()=>dock.getState().model,hasActivePanels:()=>nodes.size>0,
  resetModel(){nodes.clear();dockJson={layout:{type:'row',children:[]}};dock.setState({_version:dock.getState()._version+1});},
  fromJson(data){dockJson=data;},
  toJson:()=>dockJson,
  addTerminalTab(id,name){nodes.set('dock_terminal_'+id,{getType:()=> 'tab',getConfig:()=>({sessionId:id})});},
  bump(){},removeTab:id=>nodes.delete(id),activateTab(){},
  toggleSwarm(){nodes.set('dock_spale_swarm',{getId:()=> 'dock_spale_swarm',getType:()=> 'tab',getComponent:()=> 'spale-swarm',getConfig:()=>({})});},
});
const terminal=make({sessions:[],layout:null,activeId:null,minimizedIds:new Set(),
  addSession(s){terminal.setState({sessions:[...terminal.getState().sessions,s],activeId:s.id});},
  removeSession(id){closed.push(id);nativeSessions.delete(id);terminal.setState({sessions:terminal.getState().sessions.filter(s=>s.id!==id)});},
  setActive:activeId=>terminal.setState({activeId}),setLayout:layout=>terminal.setState({layout}),
});
const native={
 workspaceLoad:async id=>structuredClone(db.get(id)),workspaceList:async()=>[...db.values()],
 workspaceWindows:async()=>[...db].map(([id,w])=>({id,windows:w.terminalConfigs.length})),
 terminalList:async()=>[...nativeSessions.values()],
 terminalClose:async id=>{closed.push(id);nativeSessions.delete(id);},
 terminalCreate:async opts=>{const s={id:'new-'+(created.length+1),pid:1000+created.length,name:opts.name,cwd:opts.cwd,type:'terminal',isActive:true};created.push(s.id);nativeSessions.set(s.id,s);return s;},
 workspaceSave:async data=>{db.set(data.id,structuredClone(data));return data.id;},
 workspaceSaveAs:async(name,data)=>{const id='saved-'+name;db.set(id,{...structuredClone(data),id,name});return id;},
 terminalContinuation:async()=>({latestArchiveId:null}),
 terminalHistoryForkBatch:async bindings=>bindings,
};
const storage=new Map(),cache=new Map();
let enhanced,rowsModule;
const timers=new Set();
const context={technicalDetails:()=>({}),reportDiagnostic:()=>{},console,TextEncoder,AbortController,DOMException,crypto:require('node:crypto').webcrypto,queueMicrotask,Event,CustomEvent,
 setTimeout(fn,ms){const t=setTimeout(()=>{timers.delete(t);fn();},ms);timers.add(t);return t;},clearTimeout,
 localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
 window:{spalestudio:native,dispatchEvent(){},setTimeout:(fn)=>{fn();return 0;}},
};
function load(rel){
 if(cache.has(rel))return cache.get(rel);
 const exports={};cache.set(rel,exports);
 const source=fs.readFileSync(path.join(root,rel),'utf8').replaceAll('import.meta.hot','undefined');
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const req=id=>{
    if (id.endsWith('/workspace-panel-model')) return load('src/renderer/lib/workspace-panel-model.ts');
    if (id.endsWith('/tool-windows')) return load('src/renderer/lib/tool-windows.ts');
  if(id==='zustand')return{create:createStore};
  if(id==='flexlayout-react')return{Actions:{}};
  if(id==='../lib/memory/close-guards')return{rebindMemoryCloseGuards(){}};
  if(id==='../lib/space-setup-drafts')return{removeSpaceSetupDraft(){},retainSpaceSetupDrafts(){}};
  if(id==='../lib/tool-windows')return load('src/renderer/lib/tool-windows.ts');
  if(id==='./space-stage-store')return load('src/renderer/stores/space-stage-store.ts');
  if(id==='./project-store')return{useProjectStore:project};
  if(id==='./toast-store')return{useToastStore:toast};
  if(id==='./terminal-store')return{useTerminalStore:terminal};
  if(id==='./file-explorer-store')return{useFileExplorerStore:files};
  if(id==='./dock-store')return{useDockStore:dock};
  if(id==='./destination-store')return{useDestinationStore:destination};
  if(id==='../lib/right-panel-owners')return{confirmAllRightPanelClose:async()=>true,runAllRightPanelCleanup:async()=>true,consumeRightPanelCloseApproval:()=>true,confirmRightPanelClose:async()=>true,runRightPanelCleanup:async()=>true,hasRightPanelUnsaved:()=>false};
  if(id==='../components/right-panel/right-panel-store')return{openEmulatorPanel(){},hasRightPanelWindows:()=>false,useRightPanelStore:{getState:()=>({collapsed:true,workspaceId:null,states:{}}),subscribe:()=>()=>{}}};
  if(id==='./floating-store')return{useFloatingStore:floating,dockProjectFloatingPanels:async()=>[]};
  if(id==='./swarm-store')return{useSwarmStore:swarms};
  if(id==='../lib/swarm/controller')return{swarmController:{stopAll:async()=>{},detach:async()=>{}}};
  if(id==='../lib/swarm-popout-state')return{swarmPoppedOutElsewhere:()=>false,useSwarmPopoutStore:{getState:()=>({popout:null,opening:false}),subscribe:()=>()=>{}}};
  if(id==='./enhanced-workspace-store')return load('src/renderer/stores/enhanced-workspace-store.ts');
  if(id==='./open-workspaces-store')return load('src/renderer/stores/open-workspaces-store.ts');
  if(id==='./sidebar-rows')return load('src/renderer/stores/sidebar-rows.ts');
  if(id==='./empty-workspaces-rules')return load('src/renderer/stores/empty-workspaces-rules.ts');
  if(id==='../lib/workspace-terminal-history')return load('src/renderer/lib/workspace-terminal-history.ts');
  throw Error('Missing boundary '+id+' from '+rel);
 };
 vm.runInNewContext(code,{...context,exports,require:req},{filename:rel});
 return exports;
}
enhanced=load('src/renderer/stores/enhanced-workspace-store.ts').useEnhancedWorkspaceStore;
rowsModule=load('src/renderer/stores/open-workspaces-store.ts');
const rows=rowsModule.useOpenWorkspacesStore;
const rowRules=load('src/renderer/stores/sidebar-rows.ts');
const lifecycle=load('src/renderer/stores/empty-workspaces.ts');
let source=fs.readFileSync(path.join(root,'src/renderer/App.tsx'),'utf8');
if(process.argv.includes('--baseline')) source=source.replace('else if (landIfEmpty && !createdSessions.some','else if (!createdSessions.some');
const ast=ts.createSourceFile('App.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function declaration(name,callback=false){
 let found;const visit=n=>{if((ts.isFunctionDeclaration(n)||ts.isVariableDeclaration(n))&&n.name?.getText(ast)===name)found=n;ts.forEachChild(n,visit);};visit(ast);
 assert(found,name);return callback?found.initializer.arguments[0].getText(ast):found.getText(ast);
}
function registered(method){let found;const visit=n=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text===method&&ts.isArrowFunction(n.arguments[0]))found=n.arguments[0];ts.forEachChild(n,visit);};visit(ast);assert(found,method);return found.getText(ast);}
const dockDips=[];
const app={...context,...rowRules,...rowsModule,...load('src/renderer/lib/tool-windows.ts'),...load('src/renderer/stores/space-launch-store.ts'),
 useProjectStore:project,useEnhancedWorkspaceStore:enhanced,useTerminalStore:terminal,useFileExplorerStore:files,useDockStore:dock,useDestinationStore:destination,useSwarmStore:swarms,useToastStore:toast,
 cleanupProjectRendererResources:async()=>files.setState({openFiles:[],activeFilePath:null,rootPath:null}),restoreMediaWorkspaceState(){},
 confirmUnsavedChanges:async()=> 'cancel',setActiveView(){},setDockSwitching(value){dockDips.push(value);},setProjectReady(){},
 bootSweepPromise:Promise.resolve(),bootSweepDone:true,awaitPendingTerminalCloses:async()=>{},sweepOrphanSessionsAtBoot:async()=>{},
 settings:{terminal:{defaultShell:'cmd'},agentLog:{enabled:false}},
 pendingScrollback:new Map(),pendingAdoptionRepaint:new Set(),
 resolveSavedTerminal:async()=>null,savedAgentContinuation:()=>null,
 applySavedTerminalIdentity:(s,c,h,id)=>Object.assign(s,{workspaceId:id,historyKey:c.historyKey,archiveId:c.archiveId}),
 beginTerminalIO(){},registerTerminalArchive(){},
 prepareAgentCli:async()=>({file:'agent',args:[]}),buildResourceProfile:()=>({}),
 resolvedTerminalLaunch:(_provider,res)=>({file:res.file,args:res.args}),savedAgentFallbackNeedsWarning:()=>false,
 createQueuedTerminal:opts=>native.terminalCreate(opts),agentDisplayName:id=>id,
 addSession:s=>terminal.getState().addSession(s),setLayout:layout=>terminal.setState({layout}),
 restoreProjectFloatingPanels:async()=>{},...load('src/renderer/lib/session-adoption.ts'),
};
const declarations=['workspaceToSnapshot','pruneDeadTerminalTabs','restoreTerminals','applyWorkspaceSnapshot','remapDockLayout','rebuildLayout'].map(n=>declaration(n)).join('\n');
vm.runInNewContext(ts.transpileModule(declarations+'\nthis.clearWorkspace='+declaration('clearWorkspace',true)+';\nthis.apply=applyWorkspaceSnapshot;\nthis.toSnapshot=workspaceToSnapshot;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,app);
app.clearWorkspaceRef={current:app.clearWorkspace};app.applySnapshotRef={current:app.apply};
vm.runInNewContext(ts.transpileModule('this.applier='+registered('setWorkspaceApplier')+';this.creator='+registered('setWorkspaceCreator')+';', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,app);
enhanced.getState().setWorkspaceApplier(app.applier);enhanced.getState().setWorkspaceCreator(app.creator);
enhanced.getState().setWorkspaceOpenChecker(id=>rows.getState().entries.some(r=>r.workspaceId===id));
function snapshot(){
 const live=terminal.getState().sessions.filter(s=>!s.background);
 return{terminalSessionIds:live.map(s=>s.id),terminalConfigs:live.map(s=>({name:s.name,type:s.type,cwd:s.cwd,cliId:s.cliId,historyKey:s.historyKey,archiveId:s.archiveId})),dockLayout:dockJson,openFilePaths:[],explorerRootPath:files.getState().rootPath};
}
enhanced.getState().setLiveStateProvider(snapshot);
const shell=(id,owner)=>({id,pid:id==='Beau'?41:42,name:id,type:'agent',cliId:'claude',workspaceId:owner,cwd:'D:/discord',historyKey:'history-'+id,archiveId:'archive-'+id,conversationId:'conversation-'+id,isActive:true});
const a=[shell('Beau','discord'),shell('Levi','discord')];
a.forEach(s=>nativeSessions.set(s.id,s));terminal.setState({sessions:a,activeId:'Beau'});
const saved=(id,names)=>({id,name:id,projectId:'project',terminalSessionIds:names.map(n=>'saved-'+n),terminalConfigs:names.map(n=>({name:n,type:'terminal',cwd:'D:/'+id,historyKey:'key-'+n})),dockLayout:{layout:{type:'row',children:[]}}});
db.set('discord',{...saved('discord',['Beau','Levi']),...snapshot()});db.set('test',saved('test',['Cleo','Zane']));
enhanced.setState({currentWorkspaceId:'discord',currentWorkspace:db.get('discord'),workspaceList:[...db.values()]});
rows.getState().ensureWorkspaceRow('discord','discord');
rowsModule.wireOpenWorkspaces();lifecycle.wireEmptyWorkspaceSweep();
const beat=()=>new Promise(r=>setTimeout(r,15));
const live=id=>rowRules.workspaceTerminals(terminal.getState().sessions,id,enhanced.getState().currentWorkspaceId);
const foreground=()=>terminal.getState().sessions.filter(s=>!s.background).map(s=>s.name);
let checks=0;
function check(name,fn){fn();checks++;console.log('PASS '+name);}
async function main(){
 const latestDiscord=structuredClone(db.get('discord'));
 db.set('discord',{...saved('discord',['old-Beau','old-Levi','obsolete-third','obsolete-fourth']),terminalConfigs:[...latestDiscord.terminalConfigs,...saved('discord',['obsolete-third','obsolete-fourth']).terminalConfigs]});
 terminal.setState({sessions:a.map(s=>({...s,background:true,workspaceParked:true})),activeId:null});
 rows.setState({entries:[],activeKey:null});
 enhanced.setState({currentWorkspaceId:null,currentWorkspace:null,workspaceRecovery:{discord:latestDiscord}});
 const beforeRecovery=created.length;
 assert.equal(await enhanced.getState().openWorkspace('discord'),true);await beat();
 check('newer project recovery retains exactly two current history owners over stale four-terminal DB save without an open row',()=>{
  assert.equal(created.length,beforeRecovery);same(foreground(),['Beau','Levi']);assert.equal(terminal.getState().sessions.length,2);same(closed,[]);
  same(enhanced.getState().currentWorkspace.terminalSessionIds,latestDiscord.terminalSessionIds);
 });
 db.set('discord',latestDiscord);
 const repeatedSnapshot=app.toSnapshot(db.get('discord'));
 await app.apply(repeatedSnapshot);await app.apply(repeatedSnapshot);await beat();
 check('reapplying a live foreground Space reuses both exact PTYs without another history restore',()=>{
  assert.equal(created.length,0);assert.equal(terminal.getState().sessions.length,2);same(foreground(),['Beau','Levi']);same(closed,[]);
 });
 const originalTerminalList=native.terminalList;
 native.terminalList=async()=>{throw Error('Temporary IPC failure');};
 await app.apply(repeatedSnapshot);await beat();
 check('native-list failure preserves exact foreground owners without new terminals',()=>{
  assert.equal(created.length,0);assert.equal(terminal.getState().sessions.length,2);same(foreground(),['Beau','Levi']);same(closed,[]);
 });
 const staleUnverified=structuredClone(repeatedSnapshot);staleUnverified.terminalSessionIds=['old-beau','old-levi'];
 await app.apply(staleUnverified);await beat();
 check('native-list failure with stale IDs stops the rows instead of duplicating known owners',()=>{
  assert.equal(created.length,0);assert.equal(terminal.getState().sessions.length,2);same(closed,[]);
  assert(toasts.some(t=>t[0]==='warning'&&t[1].includes('live session could not be verified')));
 });
 native.terminalList=originalTerminalList;
 const extra={...a[0],id:'extra-beau',pid:9001};
 nativeSessions.set(extra.id,extra);terminal.setState({sessions:[...a,extra]});
 const staleAmbiguous=structuredClone(repeatedSnapshot);staleAmbiguous.terminalSessionIds=['stale-beau','stale-levi'];
 await app.apply(staleAmbiguous);await beat();
 check('ambiguous already-duplicated Space keeps existing work and never spawns another terminal',()=>{
  assert.equal(created.length,0);assert.equal(terminal.getState().sessions.length,3);same(closed,[]);
  assert(toasts.some(t=>t[0]==='warning'&&t[1].includes('More than one live terminal')));
 });
 await app.apply(repeatedSnapshot);await beat();
 check('correct explicit IDs remain reusable even when another live terminal shares the history',()=>{
  assert.equal(created.length,0);assert.equal(terminal.getState().sessions.length,3);same(closed,[]);
 });
 nativeSessions.delete(extra.id);terminal.setState({sessions:a});
 assert.equal(await enhanced.getState().openWorkspace('test'),true);await beat();
 check('Saved test opens beside the already running discord pair',()=>{
  same(rows.getState().entries.filter(r=>r.kind==='terminals').map(r=>r.workspaceId).sort(),['discord','test']);
  assert.equal(terminal.getState().sessions.length,4);assert.equal(live('discord').length,2);assert.equal(live('test').length,2);
  same(foreground(),['Cleo','Zane']);same(closed,[]);
 });
 check('original Pair sessions retain their process, conversation and history',()=>{
  for(const original of a){const s=terminal.getState().sessions.find(t=>t.id===original.id);for(const k of ['pid','historyKey','archiveId','conversationId','workspaceId'])assert.equal(s[k],original[k]);assert.equal(s.workspaceParked,true);}
 });
 const testIds=live('test').map(s=>s.id);
 await app.apply(app.toSnapshot(db.get('test')));await beat();
 check('stale saved runtime ids rebind unique history identities within the same live Space',()=>{
  assert.equal(created.length,2);same(live('test').map(s=>s.id),testIds);assert.equal(terminal.getState().sessions.length,4);same(closed,[]);
 });
 for(let i=0;i<4;i++){await enhanced.getState().openWorkspace('discord');same(foreground(),['Beau','Levi']);await enhanced.getState().openWorkspace('test');}
 await beat();
 check('repeated switching never creates, closes or combines terminal sessions',()=>{assert.equal(created.length,2);same(closed,[]);same(live('test').map(s=>s.id),testIds);assert.equal(terminal.getState().sessions.length,4);});
 await enhanced.getState().openWorkspace('test');await beat();
 check('opening an already selected saved Space is idempotent',()=>assert.equal(created.length,2));
 const saves=JSON.stringify([...db]);
 await enhanced.getState().saveWorkspace(snapshot);
 check('Save writes only the selected Space terminals',()=>{assert.equal(db.get('test').terminalConfigs.length,2);same(db.get('test').terminalConfigs.map(s=>s.name),['Cleo','Zane']);assert.equal(db.get('discord').terminalConfigs.length,2);});
 terminal.getState().removeSession('Beau');await beat();
 check('closing a terminal in an inactive Space updates that row alone',()=>{assert.equal(live('discord').length,1);assert.equal(live('test').length,2);assert.equal(rows.getState().entries.filter(r=>r.kind==='terminals').length,2);});
 await enhanced.getState().openWorkspace('discord');await beat();
 check('a closed hidden terminal is not resurrected from the old snapshot',()=>{same(foreground(),['Levi']);assert.equal(created.length,2);});
 await enhanced.getState().openWorkspace('test');terminal.getState().removeSession('Levi');await beat();
 check('last terminal removes the inactive sidebar row without affecting test',()=>{assert(!rows.getState().entries.some(r=>r.workspaceId==='discord'));same(foreground(),['Cleo','Zane']);assert(db.has('discord'));});
 await enhanced.getState().createWorkspace(async()=>{
  const s=await native.terminalCreate({name:'New',cwd:'D:/new'});terminal.getState().addSession(s);
  await enhanced.getState().saveWorkspaceAs('new',snapshot);
 });await beat();
 check('New Space excludes existing parked shells from Save As',()=>{assert.equal(db.get('saved-new').terminalConfigs.length,1);assert.equal(live('test').length,2);assert.equal(live('saved-new').length,1);});
 const testRow=rows.getState().entries.find(r=>r.workspaceId==='test');
 rows.getState().close(testRow.key);await beat();
 check('closing a whole inactive Space stops only its own PTYs',()=>{assert(testIds.every(id=>closed.includes(id)));assert.equal(live('saved-new').length,1);same(foreground(),['New']);assert(db.has('test'));});
 const latest=live('saved-new')[0];terminal.getState().removeSession(latest.id);await beat();
 check('zero terminal windows means zero Space sidebar rows',()=>{assert.equal(rows.getState().entries.filter(r=>r.contents.includes('terminals')).length,0);assert.equal(enhanced.getState().currentWorkspaceId,null);assert(db.has('saved-new'));});
 await enhanced.getState().openWorkspace('test');await beat();
 const ids=terminal.getState().sessions.map(s=>s.id),beforeClose=closed.length;
 files.setState({openFiles:[{path:'dirty.ts',isDirty:true}]});
 assert.equal(await enhanced.getState().openWorkspace('discord'),false);await beat();
 check('cancelled switch keeps the active Space and all its PTYs',()=>{assert.equal(enhanced.getState().currentWorkspaceId,'test');same(terminal.getState().sessions.map(s=>s.id),ids);assert.equal(closed.length,beforeClose);});
 files.setState({openFiles:[]});
 const createNative=native.terminalCreate;
 native.terminalCreate=async()=>{throw Error('fixture spawn failure');};
 assert.equal(await enhanced.getState().openWorkspace('discord'),false);await beat();
 check('failed Saved restoration returns to the original live grid without restarting it',()=>{
  assert.equal(enhanced.getState().currentWorkspaceId,'test');same(terminal.getState().sessions.filter(s=>!s.background).map(s=>s.id),ids);
  assert.equal(closed.length,beforeClose);assert(!rows.getState().entries.some(r=>r.workspaceId==='discord'));
 });

 const originalRows={entries:structuredClone(rows.getState().entries),activeKey:rows.getState().activeKey};
 const chooserKey=rows.getState().ensureSpaceSetupRow('saved-picker','Retry setup');
 destination.getState().close();
 const missingDock={...db.get('discord'),dockLayout:null};db.set('discord',missingDock);
 enhanced.setState(s=>({workspaceRecovery:{...s.workspaceRecovery,discord:missingDock}}));
 assert.equal(await enhanced.getState().openWorkspace('discord'),false);await beat();
 check('no restored terminals keeps exact Saved chooser and previous live Space without Dashboard',()=>{
  assert.equal(rows.getState().activeKey,chooserKey);assert.equal(destination.getState().open,null);
  assert(rows.getState().entries.some(r=>r.key===chooserKey&&r.spaceDraftId==='saved-picker'));
  assert.equal(enhanced.getState().currentWorkspaceId,'test');same(foreground(),['Cleo','Zane']);
  same(terminal.getState().sessions.map(s=>s.id),ids);assert.equal(closed.length,beforeClose);
 });
 enhanced.setState({isDirty:true,lastSaved:'preserved-save'});
 enhanced.getState().setWorkspaceApplier(async(ws,context)=>{
  if(ws.id==='discord'){await app.clearWorkspace(undefined,true,context.sourceWorkspaceId);throw Error('fixture apply exception after parking');}
  return app.applier(ws,context);
 });
 assert.equal(await enhanced.getState().openWorkspace('discord'),false);await beat();
 check('throw after parking rolls back exact owner, dirty flags, live grid and chooser selection',()=>{
  assert.equal(enhanced.getState().currentWorkspaceId,'test');assert.equal(enhanced.getState().isDirty,true);assert.equal(enhanced.getState().lastSaved,'preserved-save');
  assert.equal(rows.getState().activeKey,chooserKey);assert.equal(destination.getState().open,null);same(foreground(),['Cleo','Zane']);
  same(terminal.getState().sessions.map(s=>s.id),ids);assert.equal(closed.length,beforeClose);
 });
 for(const result of [false,true]){
  let release,entered;const ready=new Promise(resolve=>entered=resolve);
  enhanced.getState().setWorkspaceApplier(async(ws,context)=>{
   if(ws.id==='discord'){entered();await new Promise(resolve=>release=resolve);if(!result)return false;}
   return app.applier(ws,context);
  });
  native.terminalCreate=createNative;
  const opening=enhanced.getState().openWorkspace('discord');await ready;
  const otherKey=rows.getState().ensureSpaceSetupRow('other-picker','Newer setup');destination.getState().show('chat');
  release();assert.equal(await opening,result);await beat();
  check('delayed '+result+' saved restore preserves newer row and independent Chat selection',()=>{
   assert.equal(rows.getState().activeKey,otherKey);assert.equal(destination.getState().open,'chat');
   assert(rows.getState().entries.some(r=>r.key===chooserKey&&r.spaceDraftId==='saved-picker'));
   if(result)assert(rows.getState().entries.some(r=>r.workspaceId==='discord'));
   assert.equal(closed.length,beforeClose);
  });
  enhanced.getState().setWorkspaceApplier(app.applier);
  if(result){await enhanced.getState().openWorkspace('test');for(const session of [...live('discord')]){nativeSessions.delete(session.id);terminal.setState(s=>({sessions:s.sessions.filter(x=>x.id!==session.id)}));}}
  rows.setState({entries:[...originalRows.entries,{key:chooserKey,spaceDraftId:'saved-picker',kind:'terminals',name:'Retry setup',contents:['terminals'],renamed:false}],activeKey:chooserKey});destination.getState().close();
 }
 rows.setState(originalRows);enhanced.getState().setWorkspaceApplier(app.applier);
 native.terminalCreate=createNative;
 db.set('four-shell-saved',saved('four-shell-saved',['Beau','Levi','Cleo','Zane']));
 await Promise.all([enhanced.getState().openWorkspace('four-shell-saved'),enhanced.getState().openWorkspace('four-shell-saved')]);await beat();
 check('a Saved four-shell Space stays four beside the existing two-shell Space',()=>{
  assert.equal(live('four-shell-saved').length,4);assert.equal(live('test').length,2);
  assert.equal(terminal.getState().sessions.length,6);assert.equal(rows.getState().entries.filter(r=>r.kind==='terminals').length,2);
 });
 const beforeRapid=created.length;
 await Promise.all([enhanced.getState().openWorkspace('test'),enhanced.getState().openWorkspace('four-shell-saved'),enhanced.getState().openWorkspace('test')]);await beat();
 check('rapid queued selection keeps two independent owners and starts no duplicate processes',()=>{assert.equal(created.length,beforeRapid);assert.equal(terminal.getState().sessions.length,6);});

 const beforeColdRows=rows.getState().entries.length;
 const coldKey=rows.getState().ensureSpaceSetupRow('cold-source','Cold chooser');
 db.set('cold-saved',saved('cold-saved',['Ada','Lin']));
 const coldToken=rows.getState().beginSavedSpaceOpen('cold-source','cold-saved','Saved cold');
 check('Real row transaction selects cold saved owner in place before loading',()=>{assert.equal(coldToken.rowKey,coldKey);assert.equal(coldToken.cold,true);assert.equal(rows.getState().activeKey,coldKey);assert.equal(rows.getState().entries.length,beforeColdRows+1);assert.equal(rows.getState().entries.find(r=>r.key===coldKey).workspaceId,'cold-saved');});
 assert.equal(await enhanced.getState().openWorkspace('cold-saved'),true);
 assert.equal(rows.getState().finishSavedSpaceOpen(coldToken,true),true);await beat();
 check('Real App restore keeps converted cold owner without an extra setup or saved row',()=>{assert.equal(rows.getState().activeKey,coldKey);assert.equal(rows.getState().entries.length,beforeColdRows+1);assert.equal(rows.getState().entries.filter(r=>r.workspaceId==='cold-saved').length,1);assert(!rows.getState().entries.some(r=>r.spaceDraftId==='cold-source'));assert.equal(live('cold-saved').length,2);assert.equal(live('test').length,2);assert.equal(live('four-shell-saved').length,4);});
 db.set('slow-saved',saved('slow-saved',['Old One','Old Two']));
 let releaseSlow,enterSlow;const slowReady=new Promise(resolve=>enterSlow=resolve);
 enhanced.getState().setWorkspaceApplier(async(ws,context)=>{
   enterSlow();await new Promise(resolve=>releaseSlow=resolve);return app.applier(ws,context);
 });
 const slow=enhanced.getState().openWorkspace('slow-saved');await slowReady;
 const swarmScope=rows.getState().createSwarmWorkspace(),swarmKey=rows.getState().activeKey;
 assert(nodes.has('dock_spale_swarm'),'Swarm initially mounted');
 dockDips.length=0;releaseSlow();await slow;await beat();
 check('new Swarm remains selected and mounted after an older Space restore finishes',()=>{
   assert(!dockDips.includes(true),'late restore must not hide an already selected Swarm');
   assert.equal(rows.getState().activeKey,swarmKey);
   assert.equal(rows.getState().entries.find(row=>row.key===swarmKey)?.swarmWorkspaceId,swarmScope);
   assert(nodes.has('dock_spale_swarm'),'older restore must not erase selected Swarm');
   assert.equal(rows.getState().entries.find(row=>row.key===swarmKey)?.kind,'swarm');
 });
 enhanced.getState().setWorkspaceApplier(app.applier);
 console.log(checks+' real multi-Space lifecycle checks passed (mocked native IO).');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{for(const t of timers)clearTimeout(t);});
