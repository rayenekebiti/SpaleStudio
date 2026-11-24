const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {createStore}=require('zustand/vanilla');
const root=path.resolve(__dirname,'..');
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const source=fs.readFileSync(path.join(root,'src/renderer/stores/project-store.ts'),'utf8').replaceAll('import.meta.env?.DEV','false');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
const turn=()=>new Promise(r=>setImmediate(r));
let checks=0;
function check(name,fn){fn();checks++;console.log('PASS '+name);}
const data=id=>({magic:'SPALE',formatVersion:1,appVersion:'1',metadata:{id,name:id,description:'',createdAt:'2026-09-11',updatedAt:'2026-09-11'},terminals:[{name:id+' shell',cwd:'C:/fixture'}],layout:null,activeTerminalIndex:0,sidebarCollapsed:false,activeView:'terminals',drafts:{},snippets:[]});
function fixture(){
  const effects={titles:[],nativeProjects:[],notices:[],events:[],switches:0};
  const native={setWindowTitle:title=>effects.titles.push(title),projectCurrentSet:async id=>effects.nativeProjects.push(id),projectGetRecent:async()=>[],fsStat:async()=>({exists:true}),projectCreateFile:async()=>{effects.events.push('create');return 'C:/new.spv';},projectSaveAs:async()=>{effects.events.push('save-as');return null;},projectSave:async()=>true,projectRenameFile:async()=> 'C:/renamed.spv'};
  const guards={confirmAllRightPanelClose:async()=>true,runAllRightPanelCleanup:async()=>true};
  const deps={'../lib/right-panel-owners':guards,zustand:{create:init=>createStore(init)},'../lib/terminal-io':{terminalArchiveId:()=>null},'../lib/terminal-history':{retainedTerminalArchive:()=>null},'../../shared/types':{SPV_MAGIC:'SPALE',SPV_FORMAT_VERSION:1},'./terminal-store':{terminalSerializeAddons:new Map()},'./toast-store':{useToastStore:{getState:()=>({addToast:(...args)=>effects.notices.push(args)})}},'../components/common/UnsavedChangesDialog':{confirmUnsavedChanges:async()=> 'discard'}};
  const exports={};
  vm.runInNewContext(compile(source),{exports,require:id=>{assert(id in deps,'Unexpected import '+id);return deps[id];},window:{spalestudio:native,dispatchEvent(){}},CustomEvent:class{},console,setInterval:()=>1,clearInterval(){}},{filename:'project-store.ts'});
  const store=exports.useProjectStore;
  const adopt=(id,file='C:/'+id+'.spv')=>{
    const adopted=store.getState().adoptOpenedProject({data:data(id),filePath:file});
    store.setState({isRestoringWorkspace:false});
    return adopted;
  };
  adopt('old');effects.titles.length=effects.nativeProjects.length=0;
  store.getState().setProjectSwitcher(async open=>{effects.switches++;effects.events.push('teardown');store.getState().closeProject();return open?open():true;});
  return{store,native,effects,adopt,guards};
}
async function checkRecoveryCloseOrdering(){
  for(const noProject of [false,true]) for(const cleanupOkay of [false,true]) {
    const f=fixture();let recovery={archive:'retained'};
    const owner=f.store.getState().currentProject;
    f.store.setState({currentFilePath:null,isDirty:true,...(noProject?{currentProject:null}: {})});
    f.guards.runAllRightPanelCleanup=async()=>{f.effects.events.push('cleanup');return cleanupOkay;};
    f.native.showCloseDialog=async temporary=>{assert.equal(noProject,false);assert.equal(temporary,true);return 1;};
    f.native.projectClearSession=async()=>{f.effects.events.push('clear-recovery');recovery=null;};
    f.native.confirmClose=async()=>f.effects.events.push('native-close');
    await f.store.getState().handleBeforeClose(async()=>f.effects.events.push('final-save'));
    check((noProject?'empty project picker':"temporary Don\'t Save")+(cleanupOkay?' clears recovery only after cleanup and final save':' preserves recovery when resource cleanup fails'),()=>{
      assert.deepEqual(f.effects.events,cleanupOkay?['cleanup','final-save','clear-recovery','native-close']:['cleanup']);
      assert.equal(recovery===null,cleanupOkay);
      assert.equal(f.store.getState().currentProject,noProject?null:owner);
    });
  }
}
async function main(){
  if(process.argv.includes('--close-recovery')){await checkRecoveryCloseOrdering();console.log(checks+' focused recovery-close checks passed');return;}

  let f=fixture();let reply=deferred();f.native.projectSaveAs=()=>reply.promise;
  const saving=f.store.getState().saveProjectAs();f.adopt('new');f.effects.titles.length=f.effects.nativeProjects.length=0;reply.resolve('C:/old-copy.spv');
  assert.equal(await saving,false);
  check('late Save As cannot replace a different current project or its path/title',()=>{assert.equal(f.store.getState().currentProject.metadata.id,'new');assert.equal(f.store.getState().currentFilePath,'C:/new.spv');assert.deepEqual(f.effects.titles,[]);assert.deepEqual(f.effects.nativeProjects,[]);});

  f=fixture();reply=deferred();f.native.projectSaveAs=()=>reply.promise;
  const staleSame=f.store.getState().saveProjectAs();f.store.getState().closeProject();f.adopt('old');reply.resolve('C:/stale-copy.spv');assert.equal(await staleSame,false);
  check('leaving and reopening the same project invalidates an earlier Save As reply',()=>assert.equal(f.store.getState().currentFilePath,'C:/old.spv'));

  f=fixture();const first=deferred(),second=deferred();let calls=0;f.native.projectSaveAs=()=>++calls===1?first.promise:second.promise;
  const older=f.store.getState().saveProjectAs(),newer=f.store.getState().saveProjectAs();second.resolve('C:/latest.spv');assert.equal(await newer,true);first.resolve('C:/earlier.spv');assert.equal(await older,false);
  check('only the latest Save As request may update document identity',()=>assert.equal(f.store.getState().currentFilePath,'C:/latest.spv'));

  f=fixture();reply=deferred();f.native.projectRenameFile=()=>reply.promise;
  f.store.getState().setProjectName('Renamed old');f.adopt('new');f.store.setState({isDirty:true});f.effects.titles.length=0;reply.resolve('C:/renamed-old.spv');await turn();
  check('late old-project rename cannot change new path, title or dirty status',()=>{assert.equal(f.store.getState().currentFilePath,'C:/new.spv');assert.equal(f.store.getState().isDirty,true);assert.deepEqual(f.effects.titles,[]);});

  f=fixture();reply=deferred();f.native.projectSave=()=>reply.promise;
  f.store.getState().setWorkspaceName('Old label');f.adopt('new');f.store.setState({isDirty:true});reply.resolve(true);await turn();
  check('late workspace-label save cannot mark the new project clean',()=>assert.equal(f.store.getState().isDirty,true));

  f=fixture();reply=deferred();f.native.projectSave=()=>reply.promise;
  const ordinary=f.store.getState().saveProject();await turn();f.store.getState().closeProject();f.adopt('old');f.store.setState({isDirty:true});reply.resolve(true);assert.equal(await ordinary,false);
  check('old ordinary save cannot mark a reopened project instance clean',()=>assert.equal(f.store.getState().isDirty,true));

  f=fixture();reply=deferred();f.native.projectCreateFile=async()=>{f.effects.events.push('prepare');return reply.promise;};
  const creating=f.store.getState().requestNewProject('new','Description','C:/new-folder');await turn();
  check('new project prepares its durable file while the current project is still open',()=>{assert.equal(f.effects.switches,0);assert.equal(f.store.getState().currentProject.metadata.id,'old');assert.deepEqual(f.effects.nativeProjects,[]);});
  reply.resolve('C:/new.spv');assert.equal(await creating,true);
  check('prepared new project enters the teardown/adopt pipeline exactly once with no implicit workspace',()=>{assert.equal(f.effects.switches,1);assert.deepEqual(f.effects.events,['prepare','teardown']);assert.equal(f.store.getState().currentProject.metadata.name,'new');assert.equal(f.store.getState().currentProject.terminals.length,0);assert.deepEqual(JSON.parse(JSON.stringify(f.store.getState().currentProject.openRows)),{entries:[],activeKey:null});});

  for(const answer of [null,false]){
    f=fixture();f.native.projectCreateFile=async()=>{f.effects.events.push('prepare');return null;};f.native.projectSaveAs=async prepared=>{assert.notEqual(prepared.metadata.id,'old');assert.equal(f.store.getState().currentProject.metadata.id,'old');f.effects.events.push('fallback');return answer;};
    const old=f.store.getState().currentProject;assert.equal(await f.store.getState().requestNewProject('new'),false);
    check(answer===null?'cancelled new-project fallback leaves old project/process owner untouched':'failed new-project fallback leaves old project/process owner untouched',()=>{assert.equal(f.store.getState().currentProject,old);assert.equal(f.effects.switches,0);assert.deepEqual(f.effects.nativeProjects,[]);assert.equal(f.store.getState().isSwitchingProject,false);if(answer===false)assert.equal(f.effects.notices.length,1);});
  }

  f=fixture();f.native.projectCreateFile=async()=>null;f.native.projectSaveAs=async()=> 'C:/Chosen project.spv';
  assert.equal(await f.store.getState().requestNewProject('initial name'),true);
  check('successful fallback adopts the prepared new project with the chosen filename',()=>{assert.equal(f.effects.switches,1);assert.equal(f.store.getState().currentProject.metadata.name,'Chosen project');assert.equal(f.store.getState().currentFilePath,'C:/Chosen project.spv');});

  f=fixture();f.native.projectCreateFile=async()=>{throw Error('Write rejected');};const old=f.store.getState().currentProject;
  assert.equal(await f.store.getState().requestNewProject('new'),false);
  check('new-project IO rejection is reported without old project teardown',()=>{assert.equal(f.store.getState().currentProject,old);assert.equal(f.effects.switches,0);assert.equal(f.effects.notices.length,1);});

  f=fixture();f.store.getState().setProjectSwitcher(async()=>{f.effects.switches++;return false;});const prior=f.store.getState().currentProject;
  assert.equal(await f.store.getState().requestNewProject('new'),false);
  check('cancelled dirty-editor teardown keeps current project despite a prepared new file',()=>{assert.equal(f.store.getState().currentProject,prior);assert.deepEqual(f.effects.nativeProjects,[]);});

  f=fixture();reply=deferred();f.native.projectCreateFile=()=>reply.promise;
  const obsolete=f.store.getState().requestNewProject('new');await turn();f.adopt('another');reply.resolve('C:/new.spv');assert.equal(await obsolete,false);
  check('late new-project preparation cannot replace an independently changed owner',()=>{assert.equal(f.store.getState().currentProject.metadata.id,'another');assert.equal(f.effects.switches,0);});

  for(const failure of ['cancel','cleanup']) {
    f=fixture(); f.store.getState().setProjectSwitcher(null);
    f.native.projectSaveSession=async()=>true;
    const owner=f.store.getState().currentProject;
    f.guards.confirmAllRightPanelClose=async()=>{f.effects.events.push('confirm');return failure!=='cancel';};
    f.guards.runAllRightPanelCleanup=async()=>{f.effects.events.push('cleanup');return false;};
    assert.equal(await f.store.getState().requestCloseProject(),false);
    check('fallback project close retains owner after right-panel '+failure,()=>{
      assert.equal(f.store.getState().currentProject,owner);assert.deepEqual(f.effects.nativeProjects,[]);
      assert.deepEqual(f.effects.events,failure==='cancel'?['confirm']:['confirm','cleanup']);
    });
  }
  for(const failure of ['cancel','cleanup','dialog']) {
    f=fixture(); const owner=f.store.getState().currentProject;
    f.guards.confirmAllRightPanelClose=async()=>failure!=='cancel';
    f.guards.runAllRightPanelCleanup=async()=>{f.effects.events.push('cleanup');return failure!=='cleanup';};
    f.native.confirmClose=async()=>f.effects.events.push('native-close');
    if(failure==='dialog'){f.store.setState({isDirty:true});f.native.showCloseDialog=async()=>2;}
    await f.store.getState().handleBeforeClose(async()=>f.effects.events.push('final-save'));
    check('native window close preserves project when '+failure+' blocks teardown',()=>{
      assert.equal(f.store.getState().currentProject,owner);
      assert.deepEqual(f.effects.events,failure==='cleanup'?['cleanup']:[]);
    });
  }
  f=fixture();f.guards.runAllRightPanelCleanup=async()=>{f.effects.events.push('cleanup');return true;};
  f.native.confirmClose=async()=>f.effects.events.push('native-close');
  await f.store.getState().handleBeforeClose(async()=>f.effects.events.push('final-save'));
  check('successful window close acknowledges owned resource shutdown before native exit',()=>assert.deepEqual(f.effects.events,['cleanup','final-save','native-close']));

  await checkRecoveryCloseOrdering();

  const app=fs.readFileSync(path.join(root,'src/renderer/App.tsx'),'utf8');
  const start=app.indexOf('  async function applyWorkspaceSnapshot('),end=app.indexOf('  /** Restore only this project',start);
  assert(start>=0&&end>start);let restored=[];
  const exports={};vm.runInNewContext(compile(app.slice(start,end))+'\nexports.apply=applyWorkspaceSnapshot;',{
    useOpenWorkspacesStore:{getState:()=>({entries:[]})},toolWindowRestoreFilter:()=>()=>true,
    exports,beginSpaceLaunch:()=>1,dismissSpaceLaunch(){},finishSpaceLaunch(){},useEnhancedWorkspaceStore:{getState:()=>({currentWorkspaceId:null})},useProjectStore:{getState:()=>({currentProject:null})},restoreMediaWorkspaceState(){},restoreTerminals:async terminals=>{restored=terminals;return terminals.map((_,i)=>'t'+i);},useDockStore:{getState:()=>({})},useDestinationStore:{getState:()=>({open:null,land(){},show(){},close(){}})},
  },{filename:'App.applyWorkspaceSnapshot'});
  for(const count of [12,24]){
    const terminals=Array.from({length:count},(_,i)=>({name:'Shell '+i,cwd:'C:/fixture'}));
    await exports.apply({terminals});
    check('actual App restore retains every terminal in a '+count+'-shell Space',()=>assert.deepEqual(restored,terminals));
  }
  console.log(checks+' project save and preparation checks passed');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
