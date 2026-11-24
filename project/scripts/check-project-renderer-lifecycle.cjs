const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const {createStore} = require('zustand/vanilla');
const root = path.resolve(__dirname, '..');
let checks = 0;
function check(name, fn) { fn(); checks++; console.log('PASS ' + name); }
function deferred() { let resolve; const promise = new Promise(r => {resolve=r;});return {promise, resolve}; }
const turn = () => new Promise(resolve => setImmediate(resolve));
const clone = x => JSON.parse(JSON.stringify(x));
const notices=[];
const project=createStore(()=>({currentProject:{metadata:{id:'p1',name:'P1'}}}));
const terminals=createStore(()=>({sessions:[]}));
const modules={zustand:{create:init=>createStore(init)},'./project-store':{useProjectStore:project},'./terminal-store':{useTerminalStore:terminals},'./toast-store':{useToastStore:createStore(()=>({addToast:(...args)=>notices.push(args)}))},'../components/common/UnsavedChangesDialog':{confirmUnsavedChanges:async()=>'cancel'}};
let rowSuspensions=0, dockPanels=async()=>[];
const openRows=createStore(()=>({entries:[],activeKey:null,ensureWorkspaceRow(){},activate(){}}));
modules['./open-workspaces-store']={useOpenWorkspacesStore:openRows,suspendRowTrackingKeepingRows:async work=>{rowSuspensions++;try{return await work();}finally{rowSuspensions--;}}};
modules['./destination-store']={useDestinationStore:createStore(set=>({open:null,close:()=>set({open:null})}))};
modules['./floating-store']={dockProjectFloatingPanels:()=>{assert(rowSuspensions>0,'Float transfer must be inside row suspension');return dockPanels();}};
const native={};
const storage=new Map();
function load(file) {
  const exports={};
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(js,{exports,require:name=>{assert(name in modules,'Unmocked '+name);return modules[name];},window:{spalestudio:native},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},console,AbortController,DOMException,TextEncoder,setTimeout,clearTimeout,crypto:require('node:crypto').webcrypto},{filename:file});
  return exports;
}
modules['./empty-workspaces-rules']=load('src/renderer/stores/empty-workspaces-rules.ts');
modules['../lib/workspace-terminal-history']=load('src/renderer/lib/workspace-terminal-history.ts');
modules['../../shared/draft-timing']=load('src/shared/draft-timing.ts');
modules['../../shared/explorer-ignore']=load('src/shared/explorer-ignore.ts');
modules['../components/right-panel/right-panel-store']=load('src/renderer/components/right-panel/right-panel-store.ts');
modules['../lib/right-panel-owners']=load('src/renderer/lib/right-panel-owners.ts');
const enhanced=load('src/renderer/stores/enhanced-workspace-store.ts');
const workspace=enhanced.useEnhancedWorkspaceStore;
const explorerModule=load('src/renderer/stores/file-explorer-store.ts');
const explorer=explorerModule.useFileExplorerStore;
const gitModule=load('src/renderer/stores/git-store.ts');
const git=gitModule.useGitStore;
const grid=(id,label,projectId='p1')=>({id,name:id,projectId,terminalConfigs:[{name:label,cwd:'C:/fixture',shell:'cmd'}],terminalSessionIds:[label],dockLayout:{},explorerRootPath:'C:/fixture'});
const db=new Map([['a',grid('a','Saved A')],['b',grid('b','Saved B')]]);
let loads=[], saves=[], live=grid('a','Unsaved A'), opened=new Set(['a','b']);
native.workspaceLoad=async id=>{loads.push(id);return clone(db.get(id));};
native.workspaceList=async()=>[...db.values()];
native.workspaceSave=async data=>{saves.push(clone(data));return data.id;};
native.terminalContinuation=async()=>({archiveIds:[]});
workspace.getState().setWorkspaceOpenChecker(id=>opened.has(id));
workspace.getState().setLiveStateProvider(()=>live);
let lastApplyContext;
workspace.getState().setWorkspaceApplier(async (data,context)=>{lastApplyContext=context;live=data;return true;});
workspace.setState({currentWorkspace:db.get('a'),currentWorkspaceId:'a'});
async function main(){
  await workspace.getState().openWorkspace('b');
  check('saved Space teardown receives outgoing ID even after incoming identity is adopted',()=>{assert.equal(lastApplyContext.sourceWorkspaceId,'a');assert.equal(workspace.getState().currentWorkspaceId,'b');});
  await workspace.getState().openWorkspace('a');
  check('inactive open Space restores its latest live grid without rewriting Saved',()=>{assert.equal(live.terminalConfigs[0].name,'Unsaved A');assert.equal(db.get('a').terminalConfigs[0].name,'Saved A');assert.equal(saves.length,0);assert.deepEqual(loads,['b']);});
  check('project export includes every open grid including the current live grid',()=>{const states=workspace.getState().exportWorkspaceRecovery();assert.deepEqual(Object.keys(states).sort(),['a','b']);assert.equal(states.a.terminalConfigs[0].name,'Unsaved A');});
  opened.delete('a');await workspace.getState().openWorkspace('b');await workspace.getState().openWorkspace('a');
  check('explicitly closed Space ignores old recovery and reopens the named Saved version',()=>{assert.equal(live.terminalConfigs[0].name,'Saved A');assert.equal(loads.at(-1),'a');});
  workspace.getState().importWorkspaceRecovery({a:grid('a','Recovered A'),wrong:grid('wrong','Other project','p2'),empty:{id:'empty',terminalConfigs:[],terminalSessionIds:[]}});
  check('recovery import accepts owned nonempty grids and rejects foreign or empty state',()=>assert.deepEqual(Object.keys(workspace.getState().workspaceRecovery),['a']));

  opened=new Set(['a','b']);live=grid('a','Main A');
  workspace.setState({currentWorkspace:db.get('a'),currentWorkspaceId:'a',workspaceRecovery:{}});
  const floating=[{panelId:'terminal-float-a',component:'terminal',config:{sessionId:'float-a'},alwaysOnTop:true}];
  const floatReturn=deferred();let gatheredBeforeTransfer=0;loads=[];
  workspace.getState().setLiveStateProvider(()=>{gatheredBeforeTransfer++;return live;});
  dockPanels=async()=>{await floatReturn.promise;live={...live,terminalConfigs:[...live.terminalConfigs,{name:'Detached A',cwd:'C:/fixture'}],terminalSessionIds:[...live.terminalSessionIds,'float-a'],openFilePaths:['C:/fixture/dirty.ts'],floatingPanels:[]};return floating;};
  const floatOpen=workspace.getState().openWorkspace('b');await turn();
  check('saved Space open suspends rows and waits for float transfer before snapshot or load',()=>{assert.equal(rowSuspensions,1);assert.equal(gatheredBeforeTransfer,0);assert.deepEqual(loads,[]);assert.equal(workspace.getState().currentWorkspaceId,'a');});
  floatReturn.resolve();assert.equal(await floatOpen,true);
  check('outgoing recovery captures returned terminal/editor state and original detached placement',()=>{const old=workspace.getState().workspaceRecovery.a;assert.deepEqual(old.terminalSessionIds,['Main A','float-a']);assert.deepEqual(old.openFilePaths,['C:/fixture/dirty.ts']);assert.deepEqual(old.floatingPanels,floating);assert.equal(rowSuspensions,0);assert.equal(saves.length,0);});
  dockPanels=async()=>[];await workspace.getState().openWorkspace('a');
  check('reopening outgoing Space delivers its detached placement to the snapshot applier',()=>{assert.deepEqual(live.floatingPanels,floating);assert.equal(live.terminalConfigs.length,2);});

  let blockedCreates=0;const loadCount=loads.length;
  workspace.getState().setWorkspaceCreator(async()=>{blockedCreates++;return true;});
  dockPanels=async()=>{throw Error('Transfer refused');};
  assert.equal(await workspace.getState().openWorkspace('b'),false);
  await assert.rejects(workspace.getState().createWorkspace(async()=>{blockedCreates++;}),/Transfer refused/);
  check('failed float return prevents both saved open and new Space teardown or creation',()=>{assert.equal(workspace.getState().currentWorkspaceId,'a');assert.equal(loads.length,loadCount);assert.equal(blockedCreates,0);assert.equal(rowSuspensions,0);assert.equal(enhanced.isWorkspaceOpenInFlight(),false);});

  const staleFloat=deferred();dockPanels=()=>staleFloat.promise;
  const recoveryBefore=workspace.getState().workspaceRecovery;
  const staleFloatOpen=workspace.getState().openWorkspace('b');await turn();
  const floatBarrier=enhanced.beginWorkspaceProjectTransition();staleFloat.resolve(floating);
  assert.equal(await staleFloatOpen,false);await floatBarrier;enhanced.endWorkspaceProjectTransition();
  check('a float reply after project invalidation cannot capture or adopt old workspace state',()=>{assert.equal(workspace.getState().workspaceRecovery,recoveryBefore);assert.equal(workspace.getState().currentWorkspaceId,'a');assert.equal(loads.length,loadCount);assert.equal(rowSuspensions,0);});
  dockPanels=async()=>[];workspace.getState().setLiveStateProvider(()=>live);

  const loading=deferred();loads=[];
  native.workspaceLoad=id=>{loads.push(id);return loading.promise;};
  opened=new Set();workspace.setState({workspaceRecovery:{}});
  const oldOpen=workspace.getState().openWorkspace('a');await turn();
  const queuedOpen=workspace.getState().openWorkspace('b');
  const barrier=enhanced.beginWorkspaceProjectTransition();
  check('project transition immediately blocks new workspace opens',()=>assert.equal(enhanced.isWorkspaceOpenInFlight(),true));
  project.setState({currentProject:{metadata:{id:'p2',name:'P2'}}});
  loading.resolve(grid('a','Late old A'));
  assert.equal(await oldOpen,false);assert.equal(await queuedOpen,false);await barrier;
  check('queued and delayed old-project opens cannot adopt or apply after a switch',()=>{assert.deepEqual(loads,['a']);assert.notEqual(live.terminalConfigs[0].name,'Late old A');});
  workspace.getState().clearWorkspaceRecovery();
  workspace.getState().importWorkspaceRecovery({fresh:grid('fresh','New project','p2')});
  await workspace.getState().restoreWorkspaceIdentity('fresh');
  enhanced.endWorkspaceProjectTransition();
  check('new project recovery may initialize inside the transition and survives end',()=>{assert.equal(workspace.getState().currentWorkspaceId,'fresh');assert.equal(workspace.getState().workspaceRecovery.fresh.terminalConfigs[0].name,'New project');});

  native.workspaceLoad=async id=>grid(id,'New '+id,'p2');
  let applyContext;
  workspace.getState().setWorkspaceApplier(async (_data,context)=>{applyContext=context;return new Promise(resolve=>context.signal.addEventListener('abort',()=>resolve(false),{once:true}));});
  const applying=workspace.getState().openWorkspace('pending');while(!applyContext)await turn();
  await enhanced.beginWorkspaceProjectTransition();
  check('project boundary aborts an in-progress workspace applier and drains its promise',()=>{assert(applyContext.signal.aborted);assert.equal(applyContext.isCurrent(),false);});
  assert.equal(await applying,false);enhanced.endWorkspaceProjectTransition();

  const saving=deferred();let gathered=0;saves=[];
  native.workspaceSave=async data=>{saves.push(data);return saving.promise;};
  workspace.setState({currentWorkspace:grid('save','Save','p2'),currentWorkspaceId:'save'});
  const firstSave=workspace.getState().saveWorkspace(()=>grid('save','First','p2'));await turn();
  const queuedSave=workspace.getState().saveWorkspace(()=>{gathered++;return grid('save','Queued','p2');});
  const saveBarrier=enhanced.beginWorkspaceProjectTransition();
  workspace.setState({currentWorkspace:null,currentWorkspaceId:null});saving.resolve('save');
  await Promise.all([firstSave,queuedSave,saveBarrier]);
  check('old queued autosave never gathers new-project state and late save cannot adopt identity',()=>{assert.equal(gathered,0);assert.equal(saves.length,1);assert.equal(workspace.getState().currentWorkspaceId,null);});
  enhanced.endWorkspaceProjectTransition();

  const listReply=deferred();native.workspaceList=()=>listReply.promise;
  const listRead=workspace.getState().loadWorkspaceList();
  project.setState({currentProject:{metadata:{id:'p3',name:'P3'}}});listReply.resolve([grid('foreign','Wrong','p2')]);await listRead;
  check('old workspace list is rejected on project change without requiring a newer list request',()=>assert(!workspace.getState().workspaceList.some(x=>x.id==='foreign')));

  opened=new Set(['discord']);live=grid('discord','Milo','p3');live.terminalConfigs.push({name:'Cy',cwd:'C:/fixture'});live.terminalSessionIds.push('Cy');
  workspace.setState({currentWorkspace:live,currentWorkspaceId:'discord'});
  terminals.setState({sessions:[{id:'Milo'},{id:'Cy'}]});
  const creationBoundary=deferred(),creationFloats=deferred();const order=[];
  const oldFloats=[{panelId:'terminal-Milo',component:'terminal',config:{sessionId:'Milo'},alwaysOnTop:false}];
  dockPanels=async()=>{order.push('float-transfer');await creationFloats.promise;live={...live,openFilePaths:['C:/fixture/returned.ts'],floatingPanels:[]};return oldFloats;};
  workspace.getState().setWorkspaceCreator(async context=>{assert.equal(context.sourceWorkspaceId,'discord');order.push('boundary');await creationBoundary.promise;if(!context.isCurrent())return false;terminals.setState({sessions:[]});await workspace.getState().restoreWorkspaceIdentity(null);order.push('cleared');return true;});
  const creating=workspace.getState().createWorkspace(async context=>{assert(context.isCurrent());assert.equal(terminals.getState().sessions.length,0);order.push('spawn');terminals.setState({sessions:[1,2,3,4].map(i=>({id:'new-'+i}))});});
  await turn();check('new Space waits for float return before capturing or clearing the old grid',()=>{assert.deepEqual(order,['float-transfer']);assert.equal(rowSuspensions,1);assert.equal(terminals.getState().sessions.length,2);});
  creationFloats.resolve();await turn();check('new Space waits for prior-grid teardown before spawning',()=>assert.deepEqual(order,['float-transfer','boundary']));
  creationBoundary.resolve();assert.equal(await creating,true);
  check('new four-agent Space contains only four new sessions and old two remain in recovery',()=>{assert.deepEqual(order,['float-transfer','boundary','cleared','spawn']);assert.equal(terminals.getState().sessions.length,4);assert.equal(workspace.getState().workspaceRecovery.discord.terminalConfigs.length,2);assert.deepEqual(workspace.getState().workspaceRecovery.discord.floatingPanels,oldFloats);assert.deepEqual(workspace.getState().workspaceRecovery.discord.openFilePaths,['C:/fixture/returned.ts']);assert.equal(rowSuspensions,0);assert.equal(saves.length,1);});
  dockPanels=async()=>[];

  const watched=[],unwatched=[],treeUnwatched=[];
  native.fsWatchFile=p=>watched.push(p);native.fsUnwatchFile=p=>unwatched.push(p);native.fsUnwatchTree=async id=>treeUnwatched.push(id);
  const rootRead=deferred(),fileRead=deferred(),searchRead=deferred();
  native.fsReadDirectory=()=>rootRead.promise;native.fsStat=()=>fileRead.promise;native.fsSearch=()=>searchRead.promise;
  explorer.setState({rootPath:'C:/old',tree:[{entry:{path:'C:/old/large'},children:[]}],treeWatchId:'old-watch',openFiles:[{path:'C:/old/a.ts',content:'large'}, {path:'C:/old/b.ts',content:'large'}],searchResults:[{path:'old-result'}],closedTabs:['old-closed']});
  const pendingRoot=explorer.getState().setRootPath('C:/late-old');const pendingFile=explorer.getState().openFile('C:/late.ts');const pendingSearch=explorer.getState().searchFiles('old');
  await explorerModule.clearProjectExplorerResources();
  rootRead.resolve([{path:'C:/late-old/entry'}]);fileRead.resolve({size:10,modifiedAt:1});searchRead.resolve([{path:'C:/late-old/result'}]);
  await Promise.all([pendingRoot,pendingFile,pendingSearch]);
  check('cleanup unwatches all old files and the tree and releases their actual memory fields',()=>{assert.deepEqual(unwatched.sort(),['C:/old/a.ts','C:/old/b.ts']);assert.deepEqual(treeUnwatched,['old-watch']);assert.equal(explorer.getState().tree.length,0);assert.equal(explorer.getState().closedTabs.length,0);assert.equal(explorer.getState().searchResults.length,0);});
  check('late explorer root, file and search replies cannot resurrect buffers or watchers',()=>{assert.equal(explorer.getState().rootPath,null);assert.equal(explorer.getState().openFiles.length,0);assert.equal(watched.length,0);});
  const oldSearch=deferred(),newSearch=deferred();explorer.setState({rootPath:'C:/new'});native.fsSearch=(_root,q)=>q==='first'?oldSearch.promise:newSearch.promise;
  const a=explorer.getState().searchFiles('first'),b=explorer.getState().searchFiles('second');newSearch.resolve([{path:'second'}]);await b;oldSearch.resolve([{path:'first'}]);await a;
  check('a slower earlier file search cannot replace the latest search results',()=>assert.equal(explorer.getState().searchResults[0].path,'second'));

  const repoProbe=deferred();native.gitIsRepo=()=>repoProbe.promise;
  const pendingRepo=git.getState().setRepoPath('C:/old');await gitModule.clearProjectGitResources();repoProbe.resolve(true);await pendingRepo;
  check('late git repo detection cannot restart refreshes after project cleanup',()=>{assert.equal(git.getState().repoPath,null);assert.equal(git.getState().workspacePath,null);});
  git.setState({repoPath:'C:/old',workspacePath:'C:/old',commitLog:[{subject:'old'}],stashEntries:[{}],selectedDiff:{large:'old'},isLoading:true});
  const status=deferred(),log=deferred(),branches=deferred(),stash=deferred(),diff=deferred();
  native.gitGetStatus=()=>status.promise;native.gitGetLog=()=>log.promise;native.gitGetBranches=()=>branches.promise;native.gitStashList=()=>stash.promise;native.gitGetDiff=()=>diff.promise;
  const gitReads=[git.getState().refreshStatus(),git.getState().refreshLog(),git.getState().refreshBranches(),git.getState().refreshStash(),git.getState().selectFile('C:/old/a')];
  await gitModule.clearProjectGitResources();status.resolve({old:true});log.resolve([{subject:'old'}]);branches.resolve([{}]);stash.resolve([{}]);diff.resolve({old:true});await Promise.all(gitReads);
  check('late git status, log, branch, stash and diff replies leave the cleared caches empty',()=>{const s=git.getState();assert.equal(s.repoStatus,null);assert.equal(s.commitLog.length,0);assert.equal(s.branches.length,0);assert.equal(s.stashEntries.length,0);assert.equal(s.selectedDiff,null);assert.equal(s.isLoading,false);});

  modules['../stores/enhanced-workspace-store']=enhanced;
  modules['../stores/toast-store']=modules['./toast-store'];
  modules['../stores/file-explorer-store']={useFileExplorerStore:explorer};
  modules['../stores/settings-store']={useSettingsStore:createStore(()=>({settings:{terminal:{},agentLog:{enabled:false}}}))};
  modules['../stores/terminal-store']={useTerminalStore:terminals};
  modules['../stores/cli-install-store']={useCliInstallStore:createStore(()=>({isInstalling:()=>false}))};
  modules['./provider-resource-adapters.json']={default:JSON.parse(fs.readFileSync(path.join(root,'src/shared/provider-resource-adapters.json'),'utf8'))};
  modules['../../shared/agent-clis']=load('src/shared/agent-clis.ts');
  modules['../../shared/constants']={pickTerminalName:()=> 'Fixture shell'};
  modules['./terminal-io']={beginTerminalIO:()=>{}};
  modules['./resource-client']={awaitResourceAdmission:async()=> 'ticket',cancelResourceRequests:async()=>{}};
  modules['./resource-command']={prepareGovernedCommand:async()=>{throw Error('Unexpected stale generated command preparation');},registerTerminalAdmission:()=>{}};
  let resolveCli=async()=>({file:'codex',args:[]});
  modules['./resource-provider']={resolveAgentCli:(...args)=>resolveCli(...args),prepareAgentCli:(...args)=>resolveCli(...args),buildResourceProfile:()=>({}),resolvedShellCommand:()=>'',
    resolvedTerminalLaunch:(_provider,resolution,args=[])=>({file:resolution.file,args:[...resolution.args,...args]})};
  modules['./resource-launch-witness']=load('src/renderer/lib/resource-launch-witness.ts');
  modules['./memory/capture']={captureMemory:()=>{},ensureMemoryMcp:async()=>{}};
  const creation=load('src/renderer/lib/create-terminal-session.ts');
  let nativeCreates=0;const ended=[];
  native.terminalCreate=async()=>{nativeCreates++;return{id:'new-shell'};};
  native.terminalClose=async id=>{ended.push(id);};
  native.terminalDetectShells=async()=>[{path:'cmd.exe',isDefault:true}];
  terminals.setState({sessions:[],addSession:(session)=>terminals.setState(s=>({sessions:[...s.sessions,session]})),removeSession:id=>terminals.setState(s=>({sessions:s.sessions.filter(x=>x.id!==id)}))});
  const plain=creation.createTerminalSession({cwd:'C:/old'});
  const plainRejected=assert.rejects(plain,error=>error.name==='AbortError');
  await enhanced.beginWorkspaceProjectTransition();await plainRejected;enhanced.endWorkspaceProjectTransition();
  check('manual shell request cannot cross project switch during its cwd await',()=>{assert.equal(nativeCreates,0);assert.equal(terminals.getState().sessions.length,0);});

  for(const method of ['createAgentSession','createCommandSession']) {
    const resolution=deferred();let resolving=false;
    resolveCli=()=>{resolving=true;return resolution.promise;};
    const launch=creation[method]({cwd:'C:/old',cli:'codex',command:'codex'});
    const rejected=assert.rejects(launch,error=>error.name==='AbortError');
    while(!resolving)await turn();
    await enhanced.beginWorkspaceProjectTransition();resolution.resolve({file:'codex',args:[]});await rejected;
    enhanced.endWorkspaceProjectTransition();
    check(method+' rejects a delayed executable lookup instead of launching in the new project',()=>{assert.equal(nativeCreates,0);assert.equal(terminals.getState().sessions.length,0);});
  }
  const nativeReply=deferred();native.terminalCreate=()=>{nativeCreates++;return nativeReply.promise;};
  const nativeLaunch=creation.createTerminalSession({cwd:'C:/old'});
  const nativeRejected=assert.rejects(nativeLaunch,error=>error.name==='AbortError');
  while(nativeCreates===0)await turn();await enhanced.beginWorkspaceProjectTransition();
  nativeReply.resolve({id:'late-native-shell'});await nativeRejected;enhanced.endWorkspaceProjectTransition();
  check('native create completing after a project switch is closed and never published',()=>{assert.deepEqual(ended,['late-native-shell']);assert.equal(terminals.getState().sessions.length,0);});

  const splitCalls=[];
  terminals.setState({sessions:[{id:'split-target',cwd:'C:/old',workspaceId:'split-space'}],splitPanel:(id,direction,session)=>{splitCalls.push({id,direction,session});terminals.setState(state=>({sessions:[...state.sessions,session]}));}});
  workspace.setState({currentWorkspaceId:'split-space'});
  const createsBeforeSplit=nativeCreates;
  const splitBeforeNative=creation.createSplitSession('split-target','horizontal');
  const splitCancelled=assert.rejects(splitBeforeNative,error=>error.name==='AbortError');
  await enhanced.beginWorkspaceProjectTransition();await splitCancelled;enhanced.endWorkspaceProjectTransition();
  check('split requested before project close cannot create a terminal after its cwd await',()=>{assert.equal(nativeCreates,createsBeforeSplit);assert.equal(splitCalls.length,0);});

  const splitNativeReply=deferred();native.terminalCreate=()=>{nativeCreates++;return splitNativeReply.promise;};
  const splitLate=creation.createSplitSession('split-target','vertical');
  const splitLateCancelled=assert.rejects(splitLate,error=>error.name==='AbortError');
  while(nativeCreates===createsBeforeSplit)await turn();
  workspace.setState({currentWorkspaceId:'new-space'});terminals.setState({sessions:[]});
  splitNativeReply.resolve({id:'late-native-split'});await splitLateCancelled;
  check('split native reply after a same-project Space change is closed without publication',()=>{assert.equal(ended.at(-1),'late-native-split');assert.equal(splitCalls.length,0);assert.equal(terminals.getState().sessions.length,0);});

  terminals.setState({sessions:[{id:'split-target',cwd:'C:/new',workspaceId:'new-space'}]});
  native.terminalCreate=async()=>({id:'valid-split'});
  await creation.createSplitSession('split-target','horizontal');
  check('ordinary split still attaches to its requested target with original workspace ownership',()=>{assert.equal(splitCalls.length,1);assert.equal(splitCalls[0].id,'split-target');assert.equal(splitCalls[0].session.workspaceId,'new-space');});

  let creationOptions,ancestryWhenPublished;
  native.terminalCreate=async options=>{creationOptions=options;return{id:'resumed-swarm'};};
  const addSession=terminals.getState().addSession;
  terminals.setState({addSession:(session,background)=>{ancestryWhenPublished=session.historyArchiveIds;addSession(session,background);}});
  await creation.createTerminalSession({cwd:'C:/existing',cliId:'codex',requireExistingCwd:true,historyKey:'history-key',historyArchiveId:'ancestor',historyArchiveIds:['ancestor']},true);
  check('Swarm continuation constraints reach native create and ancestry precedes publication',()=>{assert.equal(creationOptions.cliId,'codex');assert.equal(creationOptions.requireExistingCwd,true);assert.equal(creationOptions.historyKey,'history-key');assert.equal(creationOptions.historyArchiveId,'ancestor');assert.deepEqual([...ancestryWhenPublished],['ancestor']);});

  resolveCli=async()=>({file:'codex',args:[]});
  await creation.createAgentSession({cwd:'C:/existing',cli:'codex',name:'Restored agent',requireExistingCwd:true,historyKey:'agent-history-key',historyArchiveId:'agent-ancestor',historyArchiveIds:['older-agent','agent-ancestor']},true);
  check('direct agent restoration forwards its stable key, archive and original-folder requirement before publication',()=>{assert.equal(creationOptions.historyKey,'agent-history-key');assert.equal(creationOptions.historyArchiveId,'agent-ancestor');assert.equal(creationOptions.requireExistingCwd,true);assert.deepEqual([...ancestryWhenPublished],['older-agent','agent-ancestor']);});

  workspace.setState({currentWorkspaceId:'old-manual',currentWorkspace:grid('old-manual','Old','p3')});
  terminals.setState({sessions:[]});
  const manualReply=deferred();let manualInNative=false;
  native.terminalCreate=()=>{manualInNative=true;return manualReply.promise;};
  const manualOld=creation.createTerminalSession({cwd:'C:/old'});
  const manualOldRejected=assert.rejects(manualOld,error=>error.name==='AbortError');
  while(!manualInNative)await turn();
  workspace.getState().setWorkspaceCreator(async()=>{terminals.setState({sessions:[]});await workspace.getState().restoreWorkspaceIdentity(null);return true;});
  await workspace.getState().createWorkspace(async()=>{terminals.setState({sessions:[1,2,3,4].map(i=>({id:'new-space-'+i}))});workspace.setState({currentWorkspaceId:'new-manual'});});
  manualReply.resolve({id:'late-old-manual'});await manualOldRejected;
  check('manual shell native reply after real new-Space creation is closed and cannot become its fifth shell',()=>{assert.equal(ended.at(-1),'late-old-manual');assert.deepEqual(terminals.getState().sessions.map(x=>x.id),['new-space-1','new-space-2','new-space-3','new-space-4']);});

  workspace.setState({currentWorkspaceId:'agent-old'});
  const manualCli=deferred();let manualResolving=false,manualNativeCalls=0;
  resolveCli=()=>{manualResolving=true;return manualCli.promise;};native.terminalCreate=async()=>{manualNativeCalls++;return{id:'must-not-exist'};};
  const manualAgent=creation.createAgentSession({cwd:'C:/old',cli:'codex'});
  const manualAgentRejected=assert.rejects(manualAgent,error=>error.name==='AbortError');
  while(!manualResolving)await turn();
  workspace.setState({currentWorkspaceId:'agent-next'});workspace.setState({currentWorkspaceId:'agent-old'});
  manualCli.resolve({file:'codex',args:[]});await manualAgentRejected;
  check('manual agent lookup remains cancelled after leaving and returning to the same Space',()=>{assert.equal(manualNativeCalls,0);assert.equal(terminals.getState().sessions.length,4);});

  workspace.setState({currentWorkspaceId:'background-owner'});
  const backgroundReply=deferred();let backgroundInNative=false;
  native.terminalCreate=()=>{backgroundInNative=true;return backgroundReply.promise;};
  const independent=creation.createTerminalSession({cwd:'C:/background',resourceOwner:'swarm:independent'},true);
  while(!backgroundInNative)await turn();workspace.setState({currentWorkspaceId:'unrelated-space'});
  backgroundReply.resolve({id:'independent-background'});const backgroundSession=await independent;
  check('independent background shell keeps its original owner while an unrelated Space changes',()=>assert.equal(backgroundSession.workspaceId,'background-owner'));

  workspace.setState({currentWorkspaceId:'installer-old'});
  const installerReply=deferred();let installerInNative=false,installerNativeOptions;
  native.terminalCreate=options=>{installerInNative=true;installerNativeOptions=options;return installerReply.promise;};
  const installer=creation.createTerminalSession({cwd:'C:/install',name:'Install Antigravity',keepName:true,workspaceScope:'project'},true);
  while(!installerInNative)await turn();workspace.setState({currentWorkspaceId:'installer-next'});
  installerReply.resolve({id:'installer-job',name:installerNativeOptions.name});const installerSession=await installer;
  check('background installer keeps its label and is published without a Space owner',()=>{assert.equal(installerSession.workspaceId,undefined);assert.equal(installerSession.name,'Install Antigravity');assert.equal(installerNativeOptions.background,true);assert.equal(terminals.getState().sessions.find(s=>s.id==='installer-job').workspaceId,undefined);});
  const appSource=fs.readFileSync(path.join(root,'src/renderer/App.tsx'),'utf8');
  const appAst=ts.createSourceFile('App.tsx',appSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let clearNode;const findClear=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(appAst)==='clearWorkspace')clearNode=node.initializer.arguments[0];ts.forEachChild(node,findClear);};findClear(appAst);
  assert(clearNode,'production clearWorkspace callback found');
  const isolatedTerminals=createStore(()=>({sessions:[{...installerSession,background:true},{id:'space-shell',workspaceId:'installer-old',background:false},{id:'space-job',workspaceId:'installer-old',background:true}],minimizedIds:new Set(),fullscreenId:null,draggingId:null}));
  const closedByApp=[];
  modules['../lib/tool-windows']=load('src/renderer/lib/tool-windows.ts');
  const clearContext={useTerminalStore:isolatedTerminals,useFileExplorerStore:{getState:()=>({openFiles:[]})},useDockStore:{getState:()=>({resetModel(){}})},
    workspaceTerminals:load('src/renderer/stores/sidebar-rows.ts').workspaceTerminals,
    window:{spalestudio:{terminalClose:async id=>closedByApp.push(id)}},cleanupProjectRendererResources:async()=>{},restoreMediaWorkspaceState(){} };
  vm.runInNewContext(ts.transpileModule(`this.clearWorkspace = ${clearNode.getText(appAst)}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,clearContext);
  await clearContext.clearWorkspace(undefined,true,'installer-old');
  check('actual App Space cleanup parks its grid and preserves project installer plus independent jobs',()=>{
    assert.deepEqual(closedByApp,[]);const all=isolatedTerminals.getState().sessions;
    assert.equal(all.find(s=>s.id===installerSession.id).workspaceId,undefined);
    assert.equal(all.find(s=>s.id===installerSession.id).workspaceParked,undefined);
    assert.equal(all.find(s=>s.id==='space-shell').workspaceParked,true);
    assert.equal(all.find(s=>s.id==='space-job').workspaceParked,undefined);
  });
  await clearContext.clearWorkspace(undefined,false,'installer-old');
  check('actual App project cleanup closes installer, parked grid and background jobs',()=>{
    assert.deepEqual(closedByApp,[installerSession.id,'space-shell','space-job']);assert.equal(isolatedTerminals.getState().sessions.length,0);
  });

  workspace.setState({currentWorkspaceId:'restore-owner'});
  const restoreReply=deferred(),restoreSignal=new AbortController();let restoreInNative=false;
  native.terminalCreate=()=>{restoreInNative=true;return restoreReply.promise;};
  const restored=creation.createTerminalSession({cwd:'C:/restore',signal:restoreSignal.signal});
  while(!restoreInNative)await turn();workspace.setState({currentWorkspaceId:'restore-adopted'});
  restoreReply.resolve({id:'explicit-restore'});const restoredSession=await restored;
  check('explicit restoration lifetime remains controlled by its supplied signal',()=>assert.equal(restoredSession.id,'explicit-restore'));

  const cancelledAdmissions=[];let admissionSignal,admissionResolve,admissionNative=0;
  modules['./resource-client'].cancelResourceRequests=async request=>{cancelledAdmissions.push(request.id);};
  modules['./resource-client'].awaitResourceAdmission=(_request,signal)=>new Promise((resolve,reject)=>{admissionSignal=signal;admissionResolve=resolve;signal.addEventListener('abort',()=>reject(new DOMException('Admission cancelled','AbortError')),{once:true});});
  resolveCli=async()=>({file:'codex',args:[]});native.terminalCreate=async()=>{admissionNative++;return{id:'admitted-agent'};};
  workspace.setState({currentWorkspaceId:'queued-old'});admissionSignal=undefined;
  const queuedManual=creation.createAgentSession({cwd:'C:/queued',cli:'codex'});
  const queuedManualRejected=assert.rejects(queuedManual,error=>error.name==='AbortError');
  while(!admissionSignal)await turn();workspace.setState({currentWorkspaceId:'queued-new'});await queuedManualRejected;
  check('Space switch actively aborts foreground resource admission and returns its pending reservation',()=>{assert.equal(admissionSignal.aborted,true);assert.equal(admissionNative,0);assert.equal(cancelledAdmissions.length,1);});

  workspace.setState({currentWorkspaceId:'independent-owner'});admissionSignal=undefined;
  const queuedBackground=creation.createAgentSession({cwd:'C:/independent',cli:'codex',resourceOwner:'swarm:independent'},true);
  while(!admissionSignal)await turn();workspace.setState({currentWorkspaceId:'another-grid'});
  assert.equal(admissionSignal.aborted,false);admissionResolve('background-ticket');const independentAgent=await queuedBackground;
  check('independently owned background agent admission survives unrelated grid changes',()=>{assert.equal(admissionNative,1);assert.equal(independentAgent.workspaceId,'independent-owner');assert.equal(cancelledAdmissions.length,1);});

  console.log(checks+' project renderer lifecycle checks passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});