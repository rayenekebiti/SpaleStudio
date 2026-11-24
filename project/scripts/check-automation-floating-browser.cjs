const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-floating-editors-'));
let server,browser,ws,seq=0;const pending=new Map(),checks=[],errors=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
const run=code=>evaluate('(async()=>{'+code+'})()');
async function until(expression){for(let i=0;i<300;i++){if(await evaluate(expression))return;await delay(100);}throw Error('Fixture timeout: '+expression);}
async function check(name,code){assert.equal(await run(code),true,name);checks.push(name);console.log('PASS '+name);}
async function rendererFixture(){
  const f=window.f={events:[],errors:[],native:[],failSave:false,failDock:false,active:true,identity:{panelId:'dock_note_7',component:'note-editor',config:{noteId:7}},db:parent.fixtureDB};
  window.addEventListener('unhandledrejection',event=>{f.errors.push(String(event.reason));event.preventDefault();});
  const clone=value=>JSON.parse(JSON.stringify(value));
  const api={
    getSettings:async()=>({}),getFloatingPanelInfo:()=>clone(f.identity),isFloatingWindow:()=>true,
    notesGetAll:async()=>[clone(f.db.note)],notebooksGetAll:async()=>[],
    notesUpdate:async(id,draft)=>{f.native.push(['UNBOUND_NOTE_SAVE',id]);f.db.note={...f.db.note,...draft,tags:JSON.stringify(draft.tags)};return true;},
    memoryHubsGet:async()=>[{path:'D:/fixture',name:'Fixture',sections:[],count:1,present:true}],memoryNotesGet:async()=>[],
    memoryGraph:async()=>({nodes:[],edges:[]}),memoryDistillStatus:async()=>({ok:true,running:false}),memoryJournalTail:async()=>[],memoryChanges:async()=>[],
    memoryNoteGet:async id=>id===f.db.memory.id?clone(f.db.memory):null,
    memoryNoteSave:async()=>{f.native.push(['UNBOUND_MEMORY_SAVE']);throw Error('Unbound Memory write');},
    resourceReport:async()=>true,resourceSnapshot:async()=>null,
    gitIsRepo:async()=>true,gitGetStatus:async repo=>({path:repo,name:'Fixture repo',currentBranch:'main',files:[],ahead:0,behind:0,hasConflicts:false}),gitGetBranches:async()=>[],gitGetLog:async()=>[{hash:'fixture',shortHash:'fixture',message:'Fixture commit',author:'Fixture',date:'2026-01-01'}],gitStashList:async()=>[],
    gitAdd:async()=>{f.native.push(['GIT_STAGE']);if(f.stageWait)await f.stageWait;return{success:true};},
    automationFloatingCheck:async(_id,paths)=>{f.events.push(['check',paths]);if(!document.getElementById('root').inert)throw Error('Source not frozen');if(!f.active)throw Error('Fixture revoked');return true;},
    automationFloatingSaveNote:async(_id,draft,baseline)=>{f.native.push(['SCOPED_NOTE_SAVE',baseline.id]);if(f.failSave)throw Error('Fixture denied note save');if(baseline.content!==f.db.note.content)throw Error('Stored fixture changed');f.db.note={...f.db.note,...draft,tags:JSON.stringify(draft.tags),updatedAt:'fixture-new'};return{ok:true,note:clone(f.db.note)};},
    automationFloatingSaveMemory:async(_id,draft,baseline)=>{f.native.push(['MEMORY_SAVE',baseline.id]);if(f.failSave)return{ok:false,error:'Fixture denied memory save'};if(baseline.body!==f.db.memory.body||baseline.title!==f.db.memory.title)throw Error('Stored Memory fixture changed');f.db.memory={...f.db.memory,...draft};return{ok:true};},
    automationFloatingDock:async(_id,component,config)=>{f.events.push(['dock-begin']);if(f.failDock)throw Error('Fixture destination rejected');await parent.frames[1].f.adopt(component,config);f.events.push(['destination-ack']);f.unmount();f.events.push(['source-close']);return{docked:true};},
    automationFloatingComplete:async()=>true,
    onAutomationFloatingRequest:callback=>{f.listener=callback;return()=>{};},onAutomationFloatingRelease:callback=>{f.releaseListener=callback;return()=>{};},
  };
  window.spalestudio=new Proxy(api,{get:(target,key)=>target[key]||(String(key).startsWith('on')?()=>()=>{}:async()=>{f.native.push(['UNEXPECTED',String(key)]);return null;})});
  const React=(await import('react')).default,{createRoot}=await import('react-dom/client'),{flushSync}=await import('react-dom');
  const [notes,noteController,memoryController,source,adoption,transfer,freeze,project,files,note,memory]=await Promise.all([
    import('/stores/notes-store.ts'),import('/lib/automation-note-controller.ts'),import('/lib/automation-memory-controller.ts'),
    import('/lib/automation-floating-editors.ts'),import('/lib/automation-draft-adoption.ts'),import('/lib/automation-floating-transfer.ts'),import('/lib/agent-draft-close.ts'),
    import('/stores/project-store.ts'),import('/stores/file-explorer-store.ts'),import('/components/notes/NoteEditorPanel.tsx'),import('/components/panels/MemoryPanel.tsx'),
  ]);
  f.project=project.useProjectStore;f.notes=notes.useNotesStore;f.controllers={note:noteController,memory:memoryController};f.source=source;f.api=api;
  f.git=(await import('/stores/git-store.ts')).useGitStore;f.gitTransfer=await import('/lib/automation-git-transfer.ts');
  const {SourceControlPanel}=await import('/components/git/SourceControlPanel.tsx'),{PanelLifecycleOwner}=await import('/lib/panel-lifecycle-owners.ts');
  f.project.setState({currentProject:{metadata:{id:'fixture',name:'Fixture'}},isSwitchingProject:false});files.useFileExplorerStore.setState({rootPath:'D:/fixture'});
  f.notes.setState({notes:[clone(f.db.note)],notebooks:[],isLoaded:true,activeNoteId:7});
  f.root=createRoot(document.getElementById('root'));
  f.unmount=()=>flushSync(()=>f.root.render(null));
  f.mountGit=async()=>{f.unmount();await f.gitTransfer.bootstrapFloatingGit({version:1,repoPath:'D:/fixture',commitMessage:''});flushSync(()=>f.root.render(React.createElement(PanelLifecycleOwner,{id:'dock_source_control'},React.createElement(SourceControlPanel))));};
  f.mount=(component='note-editor',config)=>{f.unmount();const cfg=config??(component==='note-editor'?{noteId:7}:{toolInstanceId:'dock_spale_memory_fixture',reviewedRestore:true,toolWindowState:{version:1,kind:'memory',tabs:[{kind:'note',id:'D:/fixture/note.md'}],active:{kind:'note',id:'D:/fixture/note.md'}}});f.identity={panelId:component==='note-editor'?'dock_note_7':'dock_spale_memory_fixture',component,config:cfg};flushSync(()=>f.root.render(component==='note-editor'?React.createElement(note.NoteEditorPanel,{noteId:cfg.noteId}):React.createElement(memory.MemoryPanel,{instanceId:cfg.toolInstanceId,restoreState:cfg.toolWindowState,reviewedRestore:true})));};
  f.read=()=>f.identity.component==='note-editor'?noteController.noteEditorRead(7):memoryController.memoryEditorOwner(f.identity.config.toolInstanceId).read();
  f.loaded=()=>{try{const state=f.read();return f.identity.component==='note-editor'?state.id===7:state.path==='D:/fixture/note.md';}catch{return false;}};
  f.runtime={identity:()=>clone(f.identity),owner:source.floatingEditorOwner,freeze:()=>freeze.freezeAgentWindowInput(document.getElementById('root')),notebooks:api.notebooksGetAll,copy:async()=>true,now:()=>Date.now()};
  f.run=async(name,input={})=>{try{const state=f.read(),request={transferId:crypto.randomUUID(),panelId:f.identity.panelId,component:f.identity.component,expiresAt:Date.now()+20000,job:{sessionId:'session',requestId:'request',operation:name,input:{...(name==='panel_dock'?{id:f.identity.panelId,expectedDraftRevision:state.revision}:f.identity.component==='note-editor'?{id:7,expectedRevision:state.revision}:{path:state.path,expectedRevision:state.revision}),...input},projectId:'fixture',rootPath:'D:/fixture'}};return await source.runFloatingEditorRequest(api,f.runtime,request);}catch(error){return{error:String(error)};}};
  f.adopt=async(component,config)=>{
    const off=transfer.guardAutomationDockBack(component==='note-editor'?'dock_note_7':'dock_spale_memory_fixture',async()=>{if(!f.active)throw Error('Destination revoked');});
    let accepted=false,prepared;
    try{prepared=await adoption.prepareAutomationDraftAdoption(component,config);f.mount(component,prepared.config);await prepared.adopt();if(!f.active)throw Error('Destination revoked');accepted=true;f.events.push(['adopted',f.read().revision]);}
    finally{prepared?.release();off(accepted);}
  };
  f.mount();f.ready=true;
}
(async()=>{
  const {createServer}=process.env.SPALE_PROTECT_BROWSER==='1' ? {createServer:(await import('./protect-browser-fixture.mjs')).createProtectedFixtureServer} : await import('vite');
  const {default:react}=await import('@vitejs/plugin-react');
  const note={id:7,userId:1,title:'Fixture Note',content:'Original note',tags:'[]',category:'General',notebookId:null,isPinned:0,isJournal:0,journalDate:null,template:null,projectPath:null,wordCount:2,createdAt:'fixture',updatedAt:'fixture'};
  const memory={id:'D:/fixture/note.md',hub:'D:/fixture',title:'Fixture Memory',file:'note.md',body:'Original memory',words:2,links:[],backlinks:[],updatedAtMs:1};
  const outer='<!doctype html><html><body><script>window.fixtureDB='+JSON.stringify({note,memory})+'</script><iframe src="/__renderer.html" style="width:850px;height:700px"></iframe><iframe src="/__renderer.html" style="width:850px;height:700px"></iframe></body></html>';
  const inner='<!doctype html><html><body><div id="root" style="width:800px;height:650px"></div><script type="module">('+rendererFixture.toString()+')().catch(error=>{window.fixtureError=String(error.stack||error);console.error(error);});</script></body></html>';
  server=await createServer({configFile:false,root:path.join(repo,'src/renderer'),cacheDir:path.join(artifact,'vite-cache'),resolve:{alias:{'@shared':path.join(repo,'src/shared')}},define:{__SPALE_MOCK_AUTH__:'false',__SPALE_SWARM_DEBUG__:'false'},plugins:[react(),{name:'floating-fixture',configureServer(v){v.middlewares.use(async(req,res,next)=>{const html=req.url==='/__fixture.html'?outer:req.url==='/__renderer.html'?inner:null;if(!html)return next();try{res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html));}catch(error){next(error);}});}}],server:{host:'127.0.0.1',port:0,fs:{allow:[repo]}}});await server.listen();
  const chrome=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);assert(chrome);const profile=path.join(artifact,'profile');
  browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-background-networking','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
  let target;for(let i=0;i<150;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break;}catch{}await delay(100);}assert(target);
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});ws.onmessage=e=>{const result=JSON.parse(e.data);if(result.id){const p=pending.get(result.id);if(p){pending.delete(result.id);clearTimeout(p.timer);result.error?p.reject(Error(JSON.stringify(result.error))):p.resolve(result.result);}}else if(result.method==='Runtime.exceptionThrown')errors.push(result.params.exceptionDetails.exception?.description||result.params.exceptionDetails.text);};
  await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:'http://127.0.0.1:'+server.httpServer.address().port+'/__fixture.html'});
  await until('frames.length===2&&(frames[0].fixtureError||frames[1].fixtureError||frames[0].f?.ready&&frames[1].f?.ready)');assert.equal(await evaluate('frames[0].fixtureError||frames[1].fixtureError'),undefined);
  await run('window.s=frames[0].f;window.d=frames[1].f;d.unmount();');
  await check('real detached Note controller reads loaded content','const value=await s.run("note_editor_read");return value.content==="Original note"&&value.source==="detached-editor"&&!frames[0].document.getElementById("root").inert;');
  await check('real Note edits retain draft and exact stale revision rejects','const before=s.read();await s.run("note_editor_edit",{draft:{content:"Automation note draft"}});const rejected=await s.run("note_editor_edit",{expectedRevision:before.revision,draft:{content:"lost"}});return s.read().content==="Automation note draft"&&s.read().dirty&&rejected.error.includes("exact detached draft revision");');
  await delay(1300);
  await check('detached Note autosave is suspended after automation edit','return s.read().dirty&&fixtureDB.note.content==="Original note"&&!s.native.some(row=>row[0]==="UNBOUND_NOTE_SAVE");');
  await check('failed scoped Note save retains the source draft','s.failSave=true;const result=await s.run("note_editor_save");s.failSave=false;return !!result.error&&s.read().dirty&&s.read().content==="Automation note draft";');
  await check('failed Note draft survives actual unmount and remount without cleanup save','s.unmount();s.mount();await new Promise(r=>setTimeout(r,30));return s.read().dirty&&s.read().content==="Automation note draft"&&!s.native.some(row=>row[0]==="UNBOUND_NOTE_SAVE");');
  await check('successful detached Note save uses scoped native persistence','const result=await s.run("note_editor_save");return !result.error&&!s.read().dirty&&fixtureDB.note.content==="Automation note draft"&&s.native.some(row=>row[0]==="SCOPED_NOTE_SAVE")&&!s.native.some(row=>row[0]==="UNBOUND_NOTE_SAVE");');
  await check('rejected Note dock leaves the real source controller mounted','s.failDock=true;const result=await s.run("panel_dock");s.failDock=false;return result.error.includes("destination rejected")&&s.loaded()&&s.read().content==="Automation note draft"&&!frames[0].document.getElementById("root").inert;');
  await check('Note docking waits real destination content and view adoption before source closes','await s.run("note_editor_view",{mode:"split",zen:true});const result=await s.run("panel_dock");return result.docked&&!s.loaded()&&d.read().content==="Automation note draft"&&d.read().mode==="split"&&d.read().zen&&s.events.findIndex(row=>row[0]==="destination-ack")<s.events.findIndex(row=>row[0]==="source-close")&&!d.identity.config.automationDraftTransfer;');
  await run('d.unmount();s.mount("spalecontest-memory");');await until('s.loaded()');
  await check('real detached Memory opens exact persisted selected note','const result=await s.run("memory_editor_read");return result.body==="Original memory"&&result.path==="D:/fixture/note.md"&&!result.error;');
  await check('real Memory edit pauses ordinary autosave and failed save retains body','await s.run("memory_editor_edit",{title:"Fixture Memory",body:"Automation memory draft"});s.failSave=true;const result=await s.run("memory_editor_save");s.failSave=false;return !!result.error&&s.read().dirty&&s.read().body==="Automation memory draft";');
  await delay(1400);
  await check('failed Memory save does not retry as unreviewed autosave','return fixtureDB.memory.body==="Original memory"&&s.native.filter(row=>row[0]==="MEMORY_SAVE").length===1;');
  await check('Memory retained draft survives remount and stays paused','s.unmount();s.mount("spalecontest-memory");await new Promise(r=>setTimeout(r,50));return s.read().dirty&&s.read().body==="Automation memory draft";');
  await delay(1400);
  await check('remounted Memory dirty state causes no implicit write','return s.native.filter(row=>row[0]==="MEMORY_SAVE").length===1&&fixtureDB.memory.body==="Original memory";');
  await check('explicit Memory save acknowledges correct draft','const result=await s.run("memory_editor_save");return !result.error&&!s.read().dirty&&fixtureDB.memory.body==="Automation memory draft";');
  await check('Memory docks only after exact real destination note adoption','const result=await s.run("panel_dock");return result.docked&&!s.loaded()&&d.read().body==="Automation memory draft"&&d.read().path==="D:/fixture/note.md"&&!d.identity.config.automationDraftTransfer;');
  await run('d.unmount();await s.mountGit();await d.git.getState().setRepoPath("D:/fixture");');
  await check('detached SourceControl bootstraps the actual repository UI using reads','return s.git.getState().repoPath==="D:/fixture"&&frames[0].document.body.textContent.includes("Fixture repo")&&s.gitTransfer.captureFloatingGit("D:/fixture","dock_source_control","source-control").repoPath==="D:/fixture";');
  await check('clean detach refuses an existing shared Git draft','s.git.getState().setCommitMessage("Source commit draft");try{s.gitTransfer.captureFloatingGit("D:/fixture","dock_source_control","source-control");return false;}catch(error){return String(error).includes("unsaved commit message")&&s.git.getState().commitMessage==="Source commit draft";}');
  await check('different destination Git draft is never overwritten','d.git.getState().setCommitMessage("Destination draft");const payload=s.gitTransfer.captureFloatingGit("D:/fixture","dock_source_control","source-control",true);try{d.gitTransfer.adoptFloatingGit("source-control",{gitTransfer:payload});return false;}catch(error){return String(error).includes("different commit drafts")&&d.git.getState().commitMessage==="Destination draft"&&s.git.getState().commitMessage==="Source commit draft";}');
  await check('Git draft moves into empty matching destination without persisting body in config','d.git.getState().setCommitMessage("");const payload=s.gitTransfer.captureFloatingGit("D:/fixture","dock_source_control","source-control",true),metadata=d.gitTransfer.adoptFloatingGit("source-control",{rootPath:"D:/fixture",gitTransfer:payload});return d.git.getState().commitMessage==="Source commit draft"&&!metadata.gitTransfer&&metadata.rootPath==="D:/fixture";');
  await check('Git repository switch refuses adoption without touching either draft','d.git.setState({repoPath:"D:/another",commitMessage:""});try{d.gitTransfer.adoptFloatingGit("source-control",{gitTransfer:s.gitTransfer.captureFloatingGit("D:/fixture","dock_source_control","source-control",true)});return false;}catch(error){return String(error).includes("repository changed")&&d.git.getState().commitMessage===""&&s.git.getState().commitMessage==="Source commit draft";}');
  await check('actual pending native Git action blocks leave until its result is acknowledged','s.git.getState().setCommitMessage("");s.stageWait=new Promise(resolve=>{s.stageDone=resolve;});const pending=s.git.getState().stageFiles(["fixture.ts"]);let blocked=false;try{s.gitTransfer.guardFloatingGitLeave("dock_source_control",true);}catch(error){blocked=String(error).includes("Git action");}if(!blocked||s.git.getState().pendingActions!==1)return false;s.stageDone();await pending;s.stageWait=null;s.gitTransfer.guardFloatingGitLeave("dock_source_control",true);return s.git.getState().pendingActions===0;');
  await check('Git transfer rejects arbitrary config payloads','try{await d.gitTransfer.bootstrapFloatingGit({version:1,repoPath:"D:/fixture",commitMessage:"",command:"unrestricted"});return false;}catch(error){return String(error).includes("invalid transfer state");}');
  await check('fixture never launches processes or writes real user content','return !s.native.concat(d.native).some(row=>["UNEXPECTED","UNBOUND_NOTE_SAVE","UNBOUND_MEMORY_SAVE"].includes(row[0]))&&!s.errors.length&&!d.errors.length;');
  assert.equal(errors.length,0,errors.join('\n'));console.log('Artifact: '+artifact);
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors},null,2));ws?.close();browser?.kill();await server?.close();});
