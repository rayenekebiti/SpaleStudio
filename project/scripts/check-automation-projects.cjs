const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {webcrypto}=require('node:crypto'),{createStore}=require('zustand/vanilla');
const root=path.resolve(__dirname,'..'),cache=new Map();let checks=0;
function load(file,overrides={}){
  const filename=path.resolve(root,file);if(cache.has(filename)&&!Object.keys(overrides).length)return cache.get(filename);
  const module={exports:{}},source=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const req=id=>{if(id in overrides)return overrides[id];const full=path.resolve(path.dirname(filename),id);return full.endsWith('.json')?JSON.parse(fs.readFileSync(full,'utf8')):load(full+'.ts');};
  vm.runInNewContext(source,{module,exports:module.exports,require:req,crypto:webcrypto,TextEncoder,structuredClone,console,DOMException,AbortController},{filename});
  if(!Object.keys(overrides).length)cache.set(filename,module.exports);return module.exports;
}
const contract=load('src/renderer/lib/automation-project-plan.ts');
const agent={kind:'agent',name:'Builder',cli:'codex',model:'gpt-6-astra',effort:'high',serviceTier:'priority'};
const plan={version:1,name:'Review',path:'D:/fixture',preset:'solo',slots:[agent]};
const cap={cli:'codex',installed:true,model:{flag:'--model',separator:' ',choices:['gpt-6-astra'],suggestions:[]},effort:{flag:'-c',configKey:'model_reasoning_effort',separator:' ',choices:['high'],suggestions:[]},serviceTiers:{'gpt-6-astra':[{id:'priority',name:'Fast'}]}};
function check(name,run){run();checks++;console.log('PASS '+name);}
check('portable import rejects commands, environment, history and raw layout',()=>{
  for(const extra of [{command:'calc.exe'},{env:{SECRET:'value'}},{dockLayout:{}},{historyKey:'someone-else'}])assert.throws(()=>contract.parseSpacePlan({...plan,...extra}));
  assert.throws(()=>contract.parseSpacePlan({...plan,slots:[{kind:'shell',name:'Shell',command:'calc'}]}));
});
check('named presets retain exact shape, distinct labels and provider identity',()=>{
  assert.throws(()=>contract.parseSpacePlan({...plan,preset:'pair'}));
  assert.throws(()=>contract.parseSpacePlan({...plan,preset:'pair',slots:[agent,{...agent,cli:'claude',name:'Reader'}]}));
  assert.throws(()=>contract.parseSpacePlan({...plan,preset:'custom',slots:[agent,{...agent}]}));
  assert.equal(contract.parseSpacePlan({...plan,preset:'pair',slots:[agent,{...agent,name:'Reader'}]}).slots.length,2);
});
check('provider argv retains manual permissions, exact effort and independent Fast tier',()=>{
  const launch=contract.spaceAgentLaunch(agent,cap);assert(launch.args.includes('workspace-write'));assert(launch.args.includes('on-request'));assert(launch.args.includes('gpt-6-astra'));assert(launch.args.includes('model_reasoning_effort=high'));assert(launch.args.includes('service_tier=priority'));assert(!launch.args.join(' ').includes('bypass'));
});
check('provider launch refuses unknown models, unsupported permission profiles and malformed option names',()=>{
  assert.throws(()=>contract.spaceAgentLaunch({...agent,model:'invented'},cap));
  assert.throws(()=>contract.spaceAgentLaunch({...agent,cli:'grok-build'}, {...cap,cli:'grok-build'}));
  assert.throws(()=>contract.spaceAgentLaunch(agent,{...cap,model:{...cap.model,flag:'--model;evil'}}));
});

function fixture(){
  const effects={calls:[],created:[],paired:[],arranged:[],saved:[],activated:[],failAt:0,spaces:[]};
  let savedSpace={id:'existing-space',projectId:'project',name:'Saved',terminalConfigs:[{name:'Terminal',cwd:'D:/fixture',type:'terminal'}],openFilePaths:[]};
  const project=createStore(()=>({currentProject:{metadata:{id:'project',name:'Old'},terminals:[]},currentFilePath:'D:/fixture/Old.spv',isDirty:false,recentProjects:[{filePath:'D:/fixture/Old.spv',name:'Old',pinned:false},{filePath:'D:/fixture/Other.spv',name:'Other',pinned:false}],loadRecent:async()=>{}}));
  const files=createStore(()=>({rootPath:'D:/fixture',hasUnsavedFiles:()=>false,setRootPath:path=>files.setState({rootPath:path})}));
  const terminals=createStore(()=>({sessions:[{id:'existing',name:'Existing work',cwd:'D:/fixture',type:'agent',background:false}],activeId:'existing',addSession:(s,bg)=>terminals.setState(s0=>({sessions:[...s0.sessions,{...s,background:bg}]}))}));
  const workspace=createStore(()=>({currentWorkspaceId:'existing-space',markDirty:()=>{},gatherLiveState:()=>({}),createWorkspace:async fn=>{terminals.setState(s=>({sessions:s.sessions.map(t=>({...t,background:true,workspaceParked:true}))}));workspace.setState({currentWorkspaceId:null});await fn({signal:new AbortController().signal,isCurrent:()=>true});return true;},saveWorkspaceAs:async(name)=>{effects.saved.push(name);workspace.setState({currentWorkspaceId:'created-space'});}}));
  const trust=createStore(()=>({isInsideTrusted:()=>true,isReadOnly:()=>false}));
  const rows=createStore(()=>({entries:[{key:'row',workspaceId:'existing-space',kind:'terminals',workspacePanels:[],toolWindows:[]}],setFrontView:()=>{},activate:id=>effects.activated.push(id)}));
  const deps={
    '../stores/project-store':{useProjectStore:project},'../stores/enhanced-workspace-store':{useEnhancedWorkspaceStore:workspace,spacesInScope:(list,projectId)=>list.filter(w=>(w.projectId??null)===projectId)},'../stores/open-workspaces-store':{useOpenWorkspacesStore:rows},'../stores/file-explorer-store':{useFileExplorerStore:files},'../stores/git-store':{useGitStore:{getState:()=>({setRepoPath:()=>{}})}},'../stores/terminal-store':{useTerminalStore:terminals},'../stores/dock-store':{useDockStore:{getState:()=>({arrangeTerminalGrid:rows=>effects.arranged.push(rows),model:{getNodeById:id=>({id})}})}},'../stores/trust-store':{useTrustStore:trust},'../stores/cli-caps-store':{useCliCapsStore:{getState:()=>({ensureLoaded:async()=>cap})}},'../stores/settings-store':{useSettingsStore:{getState:()=>({settings:{agentLog:{enabled:false}}})}},
    './create-terminal-session':{createQueuedTerminal:async(payload)=>{if(effects.failAt&&effects.created.length+1===effects.failAt)throw Error('Provider refused');effects.created.push(payload);return{id:'new-'+effects.created.length,name:payload.name,cwd:payload.cwd};}},
    './resource-provider':{resolveAgentCli:async()=>({file:'C:/fixture/codex.exe',args:[],resolvedFrom:'C:/fixture/codex.exe'}),resolvedTerminalLaunch:(_cli,res,args)=>({file:res.file,args}),buildResourceProfile:()=>({})},
    './terminal-io':{beginTerminalIO:()=>{}},'./pair/controller':{pairController:{armPair:async p=>{effects.paired.push(p);return{ok:true};}}},
  };
  const adapter=load('src/renderer/lib/automation-projects.ts',deps);
  const extendedSource=fs.readFileSync(path.join(root,'src/renderer/lib/automation-extended.ts'),'utf8');const extendedDeps={};
  for(const match of extendedSource.matchAll(/from ['"]([^'"]+)['"]/g))extendedDeps[match[1]]=deps[match[1]]??{};
  extendedDeps['./automation-project-plan']=contract;for(const real of ['./entity-isolation','./workspace-terminal-history','../../shared/entity-names'])extendedDeps[real]=load(path.resolve(root,'src/renderer/lib',real)+'.ts');extendedDeps['./automation-contract']=load('src/renderer/lib/automation-contract.ts');
  const extended=load('src/renderer/lib/automation-extended.ts',extendedDeps);
  const call=async(method,...args)=>{
    effects.calls.push([method,...args]);
    if(method==='projectGetRecent')return project.getState().recentProjects;
    if(method==='workspaceRead')return savedSpace;
    if(method==='workspaceList')return effects.spaces;
    if(method==='automationCheckPaths'){for(const p of args[2])if(!p.startsWith('D:/fixture')||p.includes('..'))throw Error('Native rejected path');return true;}
    if(method==='projectSetRecentPinned'){project.setState(s=>({recentProjects:s.recentProjects.map(p=>p.filePath===args[0]?{...p,pinned:args[1]}:p)}));return null;}
    if(method==='projectRemoveRecent'){project.setState(s=>({recentProjects:s.recentProjects.filter(p=>p.filePath!==args[0])}));return null;}
    if(method==='fsStat')return{isDirectory:true};
    if(method==='automationProjectSnapshot')return{sha256:'a'.repeat(64),projectId:'project',name:'Old'};
    if(method==='automationProjectRename'){assert.equal(args[2],'a'.repeat(64));return{path:'D:/fixture/Renamed.spv',name:args[1],fileRenamed:true,data:{...project.getState().currentProject,metadata:{id:'project',name:args[1]},externalField:'kept'}};}
    if(method==='automationProjectSaveAs'){assert.equal(args[2],'a'.repeat(64));return{path:args[1],name:'Copy',sourceKept:true,data:{...project.getState().currentProject,metadata:{id:'project',name:'Copy'},externalField:'kept'}};}
    if(method==='setWindowTitle')return null;throw Error('Unexpected native operation '+method);
  };
  const run=(operation,input={})=>adapter.executeProjects({job:{operation,input,rootPath:'D:/fixture',projectId:'project'},signal:new AbortController().signal,active:async()=>{},call});
  const runExtended=(operation,input={})=>extended.executeExtended({job:{operation,input,rootPath:'D:/fixture',projectId:'project'},signal:new AbortController().signal,active:async()=>{},call});
  return{run,runExtended,effects,project,workspace,terminals,files,trust,setSaved:s=>{savedSpace=s;}};
}
(async()=>{
  const golden={id:'s',projectId:'p',terminalConfigs:[{name:'A',type:'agent',cliId:'codex',cwd:'D:/fixture',historyKey:'private-history',env:{SECRET:'must-not-appear'}}],dockLayout:{weight:100.0,ratio:1e-7},'2':0,'10':-0,'\ud83d\ude00':'wide','\ue000':'bmp'};
  const goldenRevision=await contract.savedSpaceRevision(golden);check('Space full-record revision matches native floats, numeric keys and Unicode fixture',()=>assert.equal(goldenRevision,'e53fa7a0348c371349ef78e0d610d32b1a8e373846a44f1658201f220423009e'));
  let f=fixture();await f.run('project_recent_pin',{path:'D:/fixture/Other.spv',pinned:true});check('recent pin handles normal null reply and verifies only its target',()=>{assert(f.project.getState().recentProjects[1].pinned);assert(!f.project.getState().recentProjects[0].pinned);});
  await assert.rejects(f.run('project_recent_remove',{path:'D:/fixture/Old.spv'}));check('recent removal cannot close the current project or delete any file',()=>assert(!f.effects.calls.some(c=>c[0]==='projectRemoveRecent')));
  await f.run('project_recent_remove',{path:'D:/fixture/Other.spv'});check('recent removal preserves current row',()=>assert.equal(f.project.getState().recentProjects.length,1));
  const details=await f.run('project_details');await assert.rejects(f.run('project_rename',{path:'D:/fixture/Old.spv',name:'Renamed',expectedRevision:'old'}));
  await f.run('project_rename',{path:'D:/fixture/Old.spv',name:'Renamed',expectedRevision:details.revision,expectedSha256:details.fileSha256});check('project rename awaits native SHA-bound write and preserves saved fields',()=>{assert.equal(f.project.getState().currentFilePath,'D:/fixture/Renamed.spv');assert.equal(f.project.getState().currentProject.metadata.name,'Renamed');assert.equal(f.project.getState().currentProject.externalField,'kept');});
  f=fixture();const copyDetails=await f.run('project_details');const copied=await f.run('project_save_as',{path:'D:/fixture/Old.spv',targetPath:'D:/fixture/Copy.spv',expectedRevision:copyDetails.revision,expectedSha256:copyDetails.fileSha256});check('Save As adopts only the published copy and retains its project identity',()=>{assert.equal(copied.sourceKept,true);assert.equal(f.project.getState().currentFilePath,'D:/fixture/Copy.spv');assert.equal(f.project.getState().currentProject.metadata.id,'project');});
  f=fixture();await f.run('space_folder',{path:'D:/fixture/sub',expectedWorkspaceId:'existing-space'});check('folder assignment leaves live terminal cwd intact',()=>assert.equal(f.terminals.getState().sessions[0].cwd,'D:/fixture'));
  await assert.rejects(f.run('space_folder',{path:'D:/fixture/sub',expectedWorkspaceId:'old'}));
  f=fixture();let preview=await f.run('space_plan',{plan});await assert.rejects(f.run('space_launch',{plan,expectedRevision:'stale'}));check('stale plan never starts a provider',()=>assert.equal(f.effects.created.length,0));
  const result=await f.run('space_launch',{plan,expectedRevision:preview.revision});check('approved Space launch parks existing work, creates exact normal-profile provider and saves',()=>{assert.equal(result.workspaceId,'created-space');assert.equal(f.terminals.getState().sessions.length,2);assert(f.terminals.getState().sessions.find(s=>s.id==='existing').workspaceParked);assert.equal(f.effects.created[0].autoConfirmTrust,false);assert.equal(f.effects.created[0].logInput,false);assert(f.effects.created[0].launch.args.includes('service_tier=priority'));assert.deepEqual(f.effects.saved,['Review']);});
  f=fixture();const pair={...plan,preset:'pair',slots:[agent,{...agent,name:'Reviewer'}]};preview=await f.run('space_plan',{plan:pair});await f.run('space_launch',{plan:pair,expectedRevision:preview.revision});check('Pair links exactly the two new sessions after durable save',()=>{assert.equal(f.effects.paired.length,1);assert.equal(f.effects.paired[0].workspaceId,'created-space');assert.equal(f.effects.paired[0].mainSessionId,'new-1');assert.equal(f.effects.paired[0].reviewerSessionId,'new-2');});
  f=fixture();preview=await f.run('space_plan',{plan:pair});f.effects.failAt=2;await assert.rejects(f.run('space_launch',{plan:pair,expectedRevision:preview.revision}));check('partial launch preserves old work and exposes first accepted session',()=>{assert.equal(f.terminals.getState().sessions.length,2);assert.equal(f.terminals.getState().sessions.find(s=>s.id==='new-1').background,false);assert.equal(f.effects.paired.length,0);});
  f=fixture();f.effects.spaces=[{id:'other',name:'review',projectId:'project'}];await assert.rejects(f.run('space_plan',{plan}),/A Space named "Review" already exists./);check('a plan named like a saved Space of the project is refused before launch',()=>assert.equal(f.effects.created.length,0));
  f=fixture();f.effects.spaces=[{id:'other',name:'Review',projectId:'elsewhere'}];await f.run('space_plan',{plan});check('the same name in another project is not a clash',()=>assert.equal(f.effects.created.length,0));
  f=fixture();f.trust.setState({isReadOnly:()=>true});await assert.rejects(f.run('space_plan',{plan}));check('read-only trust refuses even a valid launch plan',()=>assert.equal(f.effects.created.length,0));
  f=fixture();let saved=await f.runExtended('space_read',{id:'existing-space'});await f.runExtended('space_open',{id:'existing-space',expectedRevision:saved.revision});check('saved Space focus validates canonical paths and never invokes restore',()=>{assert.equal(f.effects.created.length,0);assert.equal(f.effects.activated.length,1);assert(f.effects.calls.some(c=>c[0]==='automationCheckPaths'));});
  f=fixture();f.workspace.setState({currentWorkspaceId:'other'});saved=await f.runExtended('space_read',{id:'existing-space'});await assert.rejects(f.runExtended('space_open',{id:'existing-space',expectedRevision:saved.revision}));check('cold saved Space cannot revive history or stored elevated permissions',()=>assert.equal(f.effects.activated.length,0));
  f=fixture();f.setSaved({id:'existing-space',projectId:'project',terminalConfigs:[{name:'outside',cwd:'D:/elsewhere'}],openFilePaths:[]});saved=await f.runExtended('space_read',{id:'existing-space'});await assert.rejects(f.runExtended('space_open',{id:'existing-space',expectedRevision:saved.revision}));check('saved terminalConfigs cwd is checked by native scope gate',()=>assert.equal(f.effects.activated.length,0));
  f=fixture();assert.equal((await f.runExtended('project_open',{path:'D:/fixture/Old.spv'})).alreadyOpen,true);await assert.rejects(f.runExtended('project_open',{path:'D:/fixture/Another.spv'}));check('project open cannot revive file or crash-recovery process authority',()=>assert.equal(f.effects.created.length,0));
  console.log(checks+' project/Space automation checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
