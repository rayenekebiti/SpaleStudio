const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const repo=process.env.SPALESTUDIO_REPO||path.resolve(__dirname,'..');
const ts=require(path.join(repo,'node_modules/typescript'));
const {createStore}=require(path.join(repo,'node_modules/zustand/vanilla'));
const baseline=process.argv.includes('--baseline');
const read=file=>baseline?require('node:child_process').execFileSync('git',['show','4be58fa:'+file],{cwd:repo,encoding:'utf8'}):fs.readFileSync(path.join(repo,file),'utf8');
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const app=read('src/renderer/App.tsx'),ast=ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function expr(name,callback=false){let found;function walk(n){if(ts.isVariableDeclaration(n)&&n.name.getText(ast)===name)found=n;ts.forEachChild(n,walk);}walk(ast);assert(found,name);return callback?found.initializer.arguments[0].getText(ast):found.initializer.getText(ast);}
const copy=v=>JSON.parse(JSON.stringify(v));
const saved=id=>({magic:'SPALE',formatVersion:1,metadata:{id,name:id,updatedAt:'2026-09-26T00:00:00Z'},workspaceCapturedAt:'2026-09-26T00:00:00Z',currentWorkspaceId:'space',terminals:[{name:'Kai',cwd:'fixture',type:'agent',cliId:'codex',historyKey:'h1'},{name:'Kai',cwd:'fixture',type:'agent',cliId:'opencode',historyKey:'h2'}],terminalSessionIds:['old1','old2'],openRows:{entries:[{key:'space',workspaceId:'space',kind:'terminals',contents:['terminals']}],activeKey:'space'}});
function fixture(){
 let persisted=saved('A'),document=copy(persisted),releaseLoad,enteredLoad,restoreFail=false,lateApply;
 const writes=[],calls=[],applied=[],timers=[];const loaded=new Promise(r=>enteredLoad=r);
 const bridge={setWindowTitle(){},projectGetRecent:async()=>[],projectCurrentSet:async()=>{},fsStat:async()=>({exists:true}),projectSaveSession:async value=>{calls.push('save');writes.push(copy(value));persisted=copy(value);return true;},projectSave:async(_p,v)=>{calls.push('document-save');document=copy(v);return true;},projectSaveAs:async()=>{calls.push('save-as-dialog');return null;},projectLoadSession:async()=>{calls.push('load');enteredLoad();await new Promise(r=>releaseLoad=r);return copy(persisted);}};
 const context={console,window:{spalestudio:bridge,dispatchEvent(){}},CustomEvent,Event,setInterval:fn=>{timers.push(fn);return timers.length;},clearInterval(){},setTimeout,clearTimeout};
 const exports={};const req=id=>id==='zustand'?{create:createStore}:id.endsWith('/terminal-store')?{terminalSerializeAddons:new Map()}:id.endsWith('/toast-store')?{useToastStore:{getState:()=>({addToast(){}})}}:id.endsWith('/shared/types')?{SPV_MAGIC:'SPALE',SPV_FORMAT_VERSION:1}:new Proxy({},{get:()=>()=>{}});
 vm.runInNewContext(compile(read('src/renderer/stores/project-store.ts').replaceAll('import.meta.env?.DEV','false')),{...context,exports,require:req});
 const store=exports.useProjectStore;let sessions=[];const terminal={getState:()=>({sessions,layout:null,activeId:null})};
 const ctx={...context,useProjectStore:store,useSettingsStore:{getState:()=>({settings:{startupBehavior:'restore'}})},useTerminalStore:terminal,useEnhancedWorkspaceStore:{getState:()=>({exportWorkspaceRecovery:()=>({})})},projectRestoreEpoch:{current:0},projectRestorePending:{current:null},startupRestorePending:{current:null},projectReadyHandlerRef:{current:()=>{}},hasRestoredSession:{current:false},projectReadyRef:{current:false},
 sweepOrphanSessionsAtBoot:async()=>{},loadSession:()=>store.getState().loadSession(),selectProjectWorkspace:(p,r)=>r||p,
 gatherWorkspaceState:()=>({openRows:{entries:[],activeKey:null}}),isRowTrackingSuspended:()=>false,persistOpenRows:()=>true,saveSession:(...args)=>store.getState().saveSession(...args),sidebarCollapsed:false,activeView:'terminals',
 flushAllAgentDrafts:async()=>{},hasUnsavedAgentDrafts:()=>false,
 setProjectReady(value){ctx.projectReadyRef.current=value;queueMicrotask(()=>ctx.flush());},
 restoreProjectRef:{current:async snap=>{ctx.projectRestoreEpoch.current++;if(lateApply)await lateApply;if(restoreFail)throw Error('fixture restore failure');applied.push(copy(snap));sessions=(snap.terminals||[]).map((s,i)=>({...s,id:'new'+i,isActive:true}));}},
 };
 vm.runInNewContext(compile(`this.flush=${expr('onFlush')};this.doSessionRestore=${expr('doSessionRestore',true)};this.ready=${expr('handleProjectReady',true)};this.saveDrafts=${expr('saveDrafts')};`),ctx);
 store.getState().setLiveSnapshotProvider(()=>({...saved('A'),terminals:sessions,terminalSessionIds:sessions.map(s=>s.id),openRows:sessions.length?saved('A').openRows:{entries:[],activeKey:null}}));
 ctx.projectReadyHandlerRef.current=()=>ctx.ready();
 const adopt=id=>store.getState().adoptOpenedProject({data:saved(id),filePath:'fixture/'+id+'.spv'});
 return{ctx,store,writes,calls,applied,timers,loaded,adopt,release:()=>releaseLoad(),fail:()=>restoreFail=true,deferApply:p=>lateApply=p,get persisted(){return persisted;},get document(){return document;}};
}
const watchdog=setTimeout(()=>{console.error('Startup fixture timed out');process.exitCode=1;},15000);
let checks=0;const check=(name,fn)=>{fn();checks++;console.log('PASS '+name);};const beat=()=>new Promise(r=>setTimeout(r,0));
(async()=>{
 const f=fixture();f.adopt('A');f.ctx.ready();await f.loaded;await beat();
 check('actual gate ready mounts UI but cannot flush empty recovery before delayed load',()=>{assert.equal(f.ctx.projectReadyRef.current,true);assert.deepEqual(f.calls,['load']);assert.equal(f.persisted.terminals.length,2);});
 const pending=f.ctx.startupRestorePending.current;assert(pending,'entire startup promise is retained before applying snapshot');
 let closed=false;const close=f.ctx.saveDrafts().then(()=>closed=true);await beat();
 check('native close preflight waits for the full startup recovery read',()=>assert.equal(closed,false));
 await f.store.getState().saveSession([],null,null,false,'terminals',{});await f.store.getState().saveProject();await f.store.getState().saveProjectAs();f.store.getState().markDirty();f.store.getState().startAutosave(1);for(const timer of f.timers)timer();
 check('manual save, Save As, session timer and dirty events stay blocked while restoring',()=>{assert.equal(f.writes.length,0);assert.equal(f.store.getState().isDirty,false);assert.equal(f.calls.includes('save-as-dialog'),false);assert.equal(f.document.terminals.length,2);});
 f.release();await pending;await close;
 check('both saved terminal identities restore and close captures completed composition',()=>{assert.equal(f.applied[0].terminals.length,2);assert.equal(f.store.getState().isRestoringWorkspace,false);assert.equal(f.writes.at(-1).terminals.length,2);assert.equal(closed,true);});
 f.ctx.flush();await beat();check('normal session persistence resumes after successful restore',()=>assert.equal(f.writes.at(-1).terminals.length,2));
 const gate=fixture();gate.adopt('A');await gate.store.getState().saveCurrentSession();await gate.store.getState().saveProject();check('adoption-to-gate-fade gap preserves already saved recovery without writing',()=>assert.equal(gate.writes.length,0));
 const fading=fixture();fading.adopt('A');let fadeClosed=false;const fadeClose=fading.ctx.saveDrafts().then(()=>fadeClosed=true);await fading.loaded;await beat();assert.equal(fadeClosed,false);fading.release();await fadeClose;check('close during gate fade admits exactly one startup and waits for its saved terminals',()=>{assert.equal(fading.calls.filter(c=>c==='load').length,1);assert.equal(fading.applied.length,1);assert.equal(fading.writes.at(-1).terminals.length,2);fading.ctx.ready();assert.equal(fading.calls.filter(c=>c==='load').length,1);});
 const failed=fixture();failed.fail();failed.adopt('A');const bad=failed.ctx.doSessionRestore();await failed.loaded;failed.release();await assert.rejects(bad,/fixture restore failure/);check('failed primary and fallback restores keep persistence blocked and original recovery intact',()=>{assert.equal(failed.store.getState().isRestoringWorkspace,true);assert.equal(failed.writes.length,0);assert.equal(failed.persisted.terminals.length,2);});
 const stale=fixture();let finishApply;stale.deferApply(new Promise(r=>finishApply=r));stale.adopt('A');const old=stale.ctx.doSessionRestore();await stale.loaded;stale.release();await beat();stale.ctx.projectRestoreEpoch.current++;stale.store.getState().closeProject();stale.adopt('A');finishApply();await old;check('stale completion cannot unlock a newly reopened instance of the same project',()=>assert.equal(stale.store.getState().isRestoringWorkspace,true));
 console.log(checks+' startup restore persistence checks passed (real App/store, mocked native IO).');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>clearTimeout(watchdog));
