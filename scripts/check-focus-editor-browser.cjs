const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-focus-editor-'));
const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
const results={checks:[],failedChecks:[],errors:[],artifact};let server,browser,client;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const stubs={
 '/stores/terminal-store.ts':"import{create}from'zustand';export const useTerminalStore=create(()=>({sessions:[]}));export const pendingScrollback=new Map(),terminalSerializeAddons=new Map(),terminalInstances=new Map();",
 '/stores/swarm-store.ts':"import{create}from'zustand';export const useSwarmStore=create(()=>({swarms:{},openedWorkspaceId:null}));",
 '/stores/open-workspaces-store.ts':"import{create}from'zustand';export const useOpenWorkspacesStore=create(()=>({entries:[]}));",
 '/stores/enhanced-workspace-store.ts':"import{create}from'zustand';export const useEnhancedWorkspaceStore=create(()=>({currentWorkspaceId:'ws-a'}));",
 '/stores/resource-store.ts':"import{create}from'zustand';export const useResourceStore=create(()=>({snapshot:null}));export const reportResources=()=>{};",
 '/stores/settings-store.ts':"import{create}from'zustand';import{DEFAULT_SETTINGS}from'/../shared/constants.ts';export const useSettingsStore=create(()=>({settings:DEFAULT_SETTINGS}));",
 '/stores/theme-store.ts':"import{create}from'zustand';export const useThemeStore=create(()=>({resolved:'dark'}));",
 '/stores/toast-store.ts':"import{create}from'zustand';export const useToastStore=create(()=>({addToast:()=>{}}));",
 '/stores/dock-store.ts':"import{create}from'zustand';export const useDockStore=create(()=>({_version:0,editorGroup:()=>null,getModel:()=>({getNodeById:()=>null}),addEditorTab:()=>{throw Error('Unexpected dock editor')},addExplorerTab:()=>{},activateTab:()=>{}}));",
 '/stores/git-store.ts':"import{create}from'zustand';export const useGitStore=create(()=>({repoStatus:null,repoPath:null}));",
 '/stores/trust-store.ts':"import{create}from'zustand';export const useTrustStore=create(()=>({getTrustLevel:()=> 'trusted'}));",
 '/components/files/EditorTerminalDock.tsx':"export const EditorTerminalDock=()=>null;",
 '/components/browser/browser-store.ts':"export const useSuppressNativeOverlay=()=>{};",
 '/lib/create-terminal-session.ts':"export const createTerminalSession=async()=>{throw Error('Unexpected terminal creation')};export const isTrustRefusal=()=>false;",
 '/stores/runner-store.ts':"import{create}from'zustand';export const useRunnerStore=create((set,get)=>({tasks:[],activeTaskId:null,launchConfigs:[],activeConfigId:null,setActiveConfig:id=>set({activeConfigId:id}),addConfig:config=>set({launchConfigs:[...get().launchConfigs,config]}),runActiveFile:async path=>{window.__fixture.runs.push(path)},runConfig:async id=>{window.__fixture.runs.push(id)},buildActiveFile:async()=>{},stopTask:()=>{},restartTask:()=>{}}));",
 '/components/files/code-assist.ts':"export const codeAssistExtensions=()=>[];",
 '/components/common/FolderPicker.tsx':"export const pickFolder=async()=>null;",
 '/lib/swarm/terminal-feed.ts':"export const onSessionData=()=>()=>{};",
 '/stores/notification-store.ts':"import{create}from'zustand';export const useNotificationStore=create(()=>({history:[]}));",
 '/lib/permission-consent.ts':"export const answerPermission=async(n,action)=>{window.__fixture.answers.push({id:n.id,action});return'sent'};export const showPermissionTerminal=n=>{window.__fixture.reviewed.push({id:n.id,sessionId:n.sessionId})};",
 '/stores/presence-store.ts':`import{create}from'zustand';import{buildPresenceIndex}from'/lib/presence/rows.ts';
 export const usePresenceStore=create((set,get)=>({rev:0,scopeKey:null,byAgent:{},coarse:{},following:null,followWas:null,followMode:'pinned',followPaused:false,
 isAgentActive:id=>!window.__fixture.idle.has(id),follow:id=>set({following:id,followWas:id,followMode:'pinned',followPaused:false}),breakFollow:()=>set({following:null,followPaused:true}),resumeFollow:()=>set({following:get().followWas,followPaused:false}),setFollowMode:mode=>set({followMode:mode,following:'a',followPaused:false})}));
 export const acquirePresence=(root,scope)=>{if(scope)usePresenceStore.setState({scopeKey:scope.key});return()=>{}};
 export const presenceIndex=s=>buildPresenceIndex(Object.values(s.byAgent));
 export const latestWrites=new Map();
 export const allMarks=(s,writer)=>{const marks=Object.values(s.byAgent);const last=latestWrites.get(writer);return last?[...marks.filter(m=>m.agentId!==writer),last].sort((a,b)=>b.at-a.at):marks;},markTier=()=> 'active',presenceLabel=id=>({a:'Builder A',b:'Scout B',foreign:'Foreign',waiting:'Waiting agent'}[id]||id),presenceAccent=id=>id==='a'?'#edb36a':'#83c8e8';`
};
const html=`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#root{display:flex;width:100%;background:var(--bg-primary);color:var(--text-primary)}.right-panel-editor{width:100%}</style></head><body><div id="root"></div><script type="module">
import React from'react';import{createRoot}from'react-dom/client';import'/styles/tokens.css';import'/styles/themes.css';import'/styles/global.css';import'/styles/components.css';import'/styles/files.css';import'/styles/primitives.css';
const f=window.__fixture={idle:new Set(['waiting']),answers:[],reviewed:[],reads:[],writes:[],runs:[],diskContents:new Map(),gitDiffs:new Map(),gitRequests:[],directoryReads:[],searches:[],renames:[],deletes:[],confirmations:[],confirmReply:true,holdCreate:false,pendingCreate:null,listeners:new Set(),active:true,secondary:false,selectedWorkspace:'row:a',rootOverrides:{}};
f.frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
f.entry=path=>({name:path.split('/').at(-1),path,isFile:true,isDirectory:false,size:100,modifiedAt:1,extension:'.txt'});f.directoryEntries=new Map([['D:/same',[f.entry('D:/same/from-explorer.txt'),f.entry('D:/same/other.txt')]],['D:/other',[f.entry('D:/other/owned-by-b.txt')]]]);
f.file='D:/same/code.txt';f.content=${JSON.stringify('first line\nsecond line\nlast')};
window.spalestudio={fsStat:async p=>({exists:true,isDirectory:!p.endsWith('.txt'),size:100,modifiedAt:1}),fsReadFile:async p=>{f.reads.push(p);return{content:f.diskContents.get(p)??f.content,isBinary:false,encoding:'utf-8',size:f.content.length,modifiedAt:1}},fsReadDirectory:async(dir,options)=>{f.directoryReads.push({dir,options});if(f.holdReadRoot===dir)return new Promise(resolve=>{f.pendingDirectory={dir,resolve}});return f.directoryEntries.get(dir)??[]},fsSearch:async(root,query)=>{f.searches.push({root,query});return(f.directoryEntries.get(root)??[]).filter(entry=>entry.name.includes(query))},fsWatchFile:async()=>{},fsUnwatchFile:async()=>{},runnerRunnableExtensions:async()=>['.txt'],fsWatchTree:async()=>({watchId:'fixture'}),fsWatchTreeDirs:async()=>({success:true}),fsUnwatchTree:async()=>({success:true}),onFsTreeChange:cb=>{f.listeners.add(cb);return()=>f.listeners.delete(cb)},fsWriteFile:async(...v)=>{f.writes.push(v);return{success:true}},gitGetFileDiff:async()=>null,gitGetDiff:async(dir,name)=>{f.gitRequests.push(dir+'/'+name);return f.gitDiffs.get(dir+'/'+name)??null},terminalWrite:async()=>{throw Error('Unexpected provider input')},clipboardWriteText:()=>{}};
f.dirOf=path=>path.slice(0,path.lastIndexOf('/'));
window.spalestudio.fsRename=async(oldPath,name)=>{const dir=f.dirOf(oldPath),next=dir+'/'+name;f.renames.push({oldPath,next});f.directoryEntries.set(dir,(f.directoryEntries.get(dir)??[]).map(entry=>entry.path===oldPath?f.entry(next):entry));return{success:true,path:next}};
window.spalestudio.showConfirmDialog=async(title,body,confirm)=>{f.confirmations.push({title,body,confirm});return f.confirmReply};
window.spalestudio.fsDelete=async target=>{f.deletes.push(target);const dir=f.dirOf(target);f.directoryEntries.set(dir,(f.directoryEntries.get(dir)??[]).filter(entry=>entry.path!==target));return{success:true}};
f.finishCreate=()=>{const pending=f.pendingCreate;if(!pending)throw Error('No pending create');const path=pending.dir+'/'+pending.name;f.directoryEntries.set(pending.dir,[...(f.directoryEntries.get(pending.dir)??[]),f.entry(path)]);pending.resolve({success:true,path});f.pendingCreate=null};
window.spalestudio.fsCreateFile=(dir,name)=>new Promise(resolve=>{f.pendingCreate={dir,name,resolve};if(!f.holdCreate)f.finishCreate()});
const{useTerminalStore}=await import('/stores/terminal-store.ts');f.terminals=useTerminalStore;
f.session=(id,workspaceId)=>({id,workspaceId,type:'agent',name:id,cliId:'codex',cwd:'D:/same',createdAt:1,isActive:true,pid:id==='foreign'?4:1});
f.terminals.setState({sessions:[f.session('a','ws-a'),f.session('b','ws-a'),f.session('waiting','ws-a'),f.session('foreign','ws-b')]});
const{useOpenWorkspacesStore}=await import('/stores/open-workspaces-store.ts');f.rows=useOpenWorkspacesStore;f.rows.setState({entries:[{key:'a',kind:'terminals',contents:['terminals'],workspaceId:'ws-a'},{key:'b',kind:'terminals',contents:['terminals'],workspaceId:'ws-b'}]});
const{useRightPanelStore}=await import('/components/right-panel/right-panel-store.ts');f.panel=useRightPanelStore;f.panel.getState().setWorkspace('row:a');f.panel.getState().openEditorFile(f.file,'D:/same','row:a');
f.files=(await import('/stores/file-explorer-store.ts')).useFileExplorerStore;
f.runner=(await import('/stores/runner-store.ts')).useRunnerStore;
const{usePresenceStore,latestWrites}=await import('/stores/presence-store.ts');f.presence=usePresenceStore;f.latestWrites=latestWrites;const{useThemeStore}=await import('/stores/theme-store.ts');f.theme=useThemeStore;
const focus=await import('/lib/swarm/agent-focus.ts');f.focus=focus;
focus.recordTerminalLines('a','Read(D:/same/code.txt:1:3)');focus.recordTerminalLines('b','Read(D:/same/code.txt:2:4)');focus.recordTerminalLines('foreign','Read(D:/same/code.txt:3:2)');
const{useNotificationStore}=await import('/stores/notification-store.ts');f.notifications=useNotificationStore;f.prompt=id=>({id,sessionId:id,promptId:'prompt-'+id,timestamp:1,prompt:{kind:'permission',question:'Run the requested command?',detail:id==='foreign'?'foreign secret command':'git status --short',options:[{index:1,keys:'1',label:'Yes'},{index:2,keys:'2',label:'No'}]}});f.notifications.setState({history:[f.prompt('waiting'),f.prompt('foreign')]});
const{EditorTab}=await import('/components/right-panel/EditorTab.tsx');const{useRightPanelStyles}=await import('/components/right-panel/right-panel-styles.ts');
function Fixture(){useRightPanelStyles();return React.createElement(React.Fragment,null,...['row:a',...(f.secondary?['row:b']:[])].map(owner=>React.createElement('div',{key:owner,className:'fixture-owner','data-owner':owner,style:{display:owner===f.selectedWorkspace?'flex':'none',width:'100%',height:'100%'}},React.createElement(EditorTab,{workspaceRootPath:Object.hasOwn(f.rootOverrides,owner)?f.rootOverrides[owner]:owner==='row:a'?'D:/same':'D:/other',workspaceKey:owner,active:f.active&&owner===f.selectedWorkspace}))))}
f.selectWorkspace=owner=>{f.selectedWorkspace=owner;f.panel.getState().setWorkspace(owner);f.render()};f.input=(element,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}))};
f.root=createRoot(document.getElementById('root'));f.render=()=>f.root.render(React.createElement(Fixture));f.render();f.ready=true;
</script></body></html>`;
async function connect(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')results.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});return{call,close:()=>ws.close(),evaluate:async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}}}
async function until(exp,name){for(let i=0;i<120;i++){if(await client.evaluate(exp))return;await delay(80)}const state=await client.evaluate('({detail:document.querySelector(".rpe-focus-detail")?.textContent,file:document.querySelector(".fv-container")?.dataset.filePath,cursors:[...document.querySelectorAll(".spres-caret")].map(n=>n.title)})');throw Error('Timeout '+name+' '+JSON.stringify(state)+' '+results.errors.join('\n'))}
async function check(name,exp){await client.evaluate('__fixture.frames()');const actual=await client.evaluate(exp);if(actual!==true){results.failedChecks.push({name,actual});console.error('FAIL '+name);return;}results.checks.push(name);console.log('PASS '+name)}
async function main(){const{createServer}=await import('vite');server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'focus-fixture',enforce:'pre',transform(code,id){const p=id.split('?')[0].replaceAll('\\','/');if(process.env.FOCUS_EDITOR_SOURCE&&p.endsWith('/components/right-panel/EditorTab.tsx'))return fs.readFileSync(process.env.FOCUS_EDITOR_SOURCE,'utf8');if(p.endsWith('/components/right-panel/FocusApprovals.tsx'))return code.replace('// Releasing the view', 'window.__fixture.approvals = props;\n  // Releasing the view');for(const[key,value]of Object.entries(stubs))if(p.endsWith(key))return value;},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!='/__focus.html')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html))})}}]});await server.listen();const port=server.httpServer.address().port;
const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=980,780','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(portFile);i++)await delay(100);const cdp=fs.readFileSync(portFile,'utf8').split('\n')[0];const targets=await(await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();client=await connect(targets.find(t=>t.type==='page'));await client.call('Runtime.enable');await client.call('Page.enable');await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__focus.html'});
await until('window.__fixture?.ready&&!!document.querySelector(".cm-editor")','real editor mount');
await check('same-folder foreign workspace agent never enters the Focus roster','![...document.querySelectorAll(".rpe-who")].some(n=>n.textContent.includes("Foreign"))&&__fixture.approvals.agents.length===3');
await check('waiting owned agent is retained for approval routing','__fixture.approvals.agents.some(a=>a.sessionId==="waiting"&&!a.active)');
await client.evaluate('__fixture.presence.getState().setFollowMode("writer")');
await until('document.querySelectorAll(".spres-caret").length===2','simultaneous positioned agents');
await check('global Focus draws two distinct agent cursors in actual CodeMirror','(()=>{const c=[...document.querySelectorAll(".spres-caret")];return c.length===2&&new Set(c.map(n=>n.style.transform)).size===2&&c.some(n=>n.title.startsWith("Builder A"))&&c.some(n=>n.title.startsWith("Scout B"))})()');
await check('inline card offers no approve-once action without an exact operation','!document.querySelector(".focus-approval-accept")&&!document.querySelector(".focus-approvals").textContent.includes("Approve once")');
await check('inline card contains no command payload or foreign workspace details','(()=>{const text=document.querySelector(".focus-approvals").textContent;return text.includes("Review the operation in the agent terminal")&&!text.includes("git status --short")&&!text.includes("foreign secret")&&!text.includes("Foreign")})()');
await client.evaluate('document.querySelector(".focus-approval-terminal").click()');
await check('Show terminal binds review to the exact owned request session','__fixture.reviewed.length===1&&__fixture.reviewed[0].sessionId==="waiting"&&__fixture.reviewed[0].id==="waiting"');
await check('foreign same-file cursor is excluded','![...document.querySelectorAll(".spres-caret")].some(n=>n.title.includes("Foreign"))');
await delay(400);
await check('first-line agent name is inside the visible editor','(()=>{const top=document.querySelector(".cm-scroller").getBoundingClientRect().top;return[...document.querySelectorAll(".spres-flag")].every(n=>n.getBoundingClientRect().top>=top)})()');
await client.evaluate('__fixture.focus.recordTerminalLines("b","Read(D:/same/code.txt:1:4)",Date.now()+1)');await delay(120);
await check('nearby same-line agent labels do not overlap','(()=>{const a=[...document.querySelectorAll(".spres-flag")].map(n=>n.getBoundingClientRect());return a.length===2&&(a[0].right<=a[1].left||a[1].right<=a[0].left||a[0].bottom<=a[1].top||a[1].bottom<=a[0].top)})()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'global.png'),Buffer.from(r.data,'base64')));
await client.evaluate('document.documentElement.dataset.theme="light";__fixture.theme.setState({resolved:"light"})');await delay(400);
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'light.png'),Buffer.from(r.data,'base64')));
await check('light first-line flag remains visible after theme rebuild','(()=>{const top=document.querySelector(".cm-scroller").getBoundingClientRect().top;return[...document.querySelectorAll(".spres-flag")].every(n=>n.getBoundingClientRect().top>=top)})()');
await check('global agent markers remain readable together','[...document.querySelectorAll(".spres-caret")].every(n=>n.dataset.muted==="false")');
await check('light theme retains both markers and the inline approval','document.querySelectorAll(".spres-caret").length===2&&!!document.querySelector(".focus-approvals")');
await client.evaluate('[...document.querySelectorAll(".rpe-who")].find(n=>n.textContent.includes("Scout B")).click()');
await until('document.querySelectorAll(".spres-caret").length===1&&document.querySelector(".spres-caret").title.startsWith("Scout B")','pin only Scout');
await check('pinning shows only its own cursor but approvals retain all owned agents','document.querySelectorAll(".spres-caret").length===1&&__fixture.approvals.agents.length===3');
await client.evaluate('__fixture.idle.add("b");__fixture.presence.setState(s=>({rev:s.rev+1,byAgent:{}}))');
await until('document.querySelectorAll(".spres-caret").length===0','stopped cursor removed');
await check('stopped agent retained location does not resurrect its cursor','document.querySelectorAll(".spres-caret").length===0&&__fixture.approvals.agents.length===3');
await client.evaluate('__fixture.active=false;__fixture.render()');
await until('!document.querySelector(".focus-approvals")','inactive approval slot');
await check('inactive retained editor does not keep follow markers','document.querySelectorAll(".spres-caret").length===0');
await client.evaluate('__fixture.active=true;__fixture.render();__fixture.presence.getState().follow("waiting")');
await until('!!document.querySelector(".rpe-follow-empty")','waiting agent');
await check('approval slot remains available before the first file arrives','!!document.querySelector(".focus-approvals")&&__fixture.approvals.following==="waiting"');
await check('pinned focus never changes the command approval target','document.querySelector(".focus-approval-agent").textContent==="Waiting agent"&&__fixture.answers.length===0');
await client.evaluate('(()=>{const deny=[...document.querySelectorAll(".focus-approval-actions button")].find(n=>n.textContent==="Deny");deny.click();deny.click()})()');
await check('explicit denial invokes the bound request exactly once','__fixture.answers.length===1&&__fixture.answers[0].id==="waiting"&&__fixture.answers[0].action==="decline"');
await check('inspection and pinning never write files or provider input','__fixture.writes.length===0');
await client.evaluate(`(()=>{const f=__fixture,at=Date.now();f.idle.delete('b');for(const id of ['a','b'])f.focus.forgetTerminalLines(id);f.latestWrites.set('a',{agentId:'a',path:f.file,kind:'edit',at,fidelity:'exact',source:'hook',confidence:'certain',label:'Builder A',accent:'#edb36a',edit:{tool:'Edit',inserted:'second line'}});f.presence.setState(s=>({rev:s.rev+1,byAgent:{a:{agentId:'a',path:'D:/same/reference.txt',kind:'read',at:at+1,fidelity:'save',source:'hook',confidence:'certain',label:'Builder A',accent:'#edb36a'}},following:'a',followWas:'a',followMode:'writer',followPaused:false}));f.focus.recordTerminalLines('a','Read(D:/same/reference.txt:3:2)',at+2)})()`);
await until('document.querySelector(".rpe-focus-detail")?.textContent.includes("code.txt:2:12")','retained writer file and measured edit coordinates');
await check('Global focus retains the last edited file and measured line after a newer reference read','document.querySelector(".fv-container")?.dataset.filePath===__fixture.file&&document.querySelector(".rpe-focus-detail").textContent.includes("Writing · code.txt:2:12")&&!__fixture.reads.includes("D:/same/reference.txt")');
await check('retained writer draws the exact hook cursor in CodeMirror','[...document.querySelectorAll(".spres-caret")].some(n=>n.title.startsWith("Builder A")&&n.title.includes("exact"))');
await client.evaluate('__fixture.panel.getState().openEditorFile("D:/same/manual.txt","D:/same","row:a")');
await until('document.querySelector(".fv-container")?.dataset.filePath==="D:/same/manual.txt"','manual navigation while Global focus stays enabled');
await check('manual navigation retains the known writer coordinates without disabling Global focus','!__fixture.presence.getState().followPaused&&document.querySelector(".rpe-focus-detail").textContent.includes("Writing · code.txt:2:12")');
await client.evaluate('__fixture.panel.getState().openEditorFile(__fixture.file,"D:/same","row:a")');
await until('document.querySelector(".fv-container")?.dataset.filePath===__fixture.file','return to writer buffer');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'retained-writer.png'),Buffer.from(r.data,'base64')));
await client.evaluate('__fixture.presence.getState().follow("a")');
await until('document.querySelector(".rpe-focus-detail")?.textContent.includes("reference.txt:3:2")','pinned agent follows its newer reference read');
await check('pinning the writer restores its latest reference file and line','document.querySelector(".fv-container")?.dataset.filePath==="D:/same/reference.txt"&&__fixture.reads.includes("D:/same/reference.txt")');
await check('focus navigation leaves disk and provider input untouched','__fixture.writes.length===0');
for (const sameHunk of [false,true]) {
  const name=sameHunk?'shell-one-hunk.txt':'shell-two-hunks.txt';
  await client.evaluate(`(()=>{const f=__fixture,path='D:/same/${name}',at=Date.now()-5;
    const lines=Array.from({length:60},(_,i)=>'line '+(i+1));lines[4]='latest shell change';lines[${sameHunk?7:49}]='older uncommitted change';
    f.diskContents.set(path,lines.join(String.fromCharCode(10)));
    const first=[{type:'remove',content:'line 5',oldLineNumber:5},{type:'add',content:lines[4],newLineNumber:5}];
    const last=[{type:'remove',content:'old text',oldLineNumber:${sameHunk?8:50}},{type:'add',content:lines[${sameHunk?7:49}],newLineNumber:${sameHunk?8:50}}];
    f.gitDiffs.set(path,{hunks:${sameHunk?"[{lines:[...first,{type:'context',content:lines[5],newLineNumber:6},...last]}]":"[{lines:first},{lines:last}]"}});
    for(const id of ['a','b'])f.focus.forgetTerminalLines(id);
    const mark={agentId:'a',path,kind:'edit',at,fidelity:'save',source:'watch',confidence:'likely',label:'Builder A',accent:'#edb36a'};
    f.latestWrites.set('a',mark);f.presence.setState(s=>({rev:s.rev+1,byAgent:{a:mark},following:'a',followWas:'a',followMode:'writer',followPaused:false}));
  })()`);
  await until(`document.querySelector('.fv-container')?.dataset.filePath==='D:/same/${name}'`,'first shell write opens '+name);
  await check('first shell write does not present an older diff block as its line ('+(sameHunk?'one hunk':'two hunks')+')',`document.querySelector('.rpe-focus-detail').textContent==='Writing · ${name}'`);
  await check('new writer event does not reuse coordinates from the previous file ('+name+')','![...document.querySelectorAll(".spres-caret")].some(n=>n.title.startsWith("Builder A"))');
}
await check('unknown first-save positions do not query Git for edit chronology','__fixture.gitRequests.length===0');
await client.evaluate(`(()=>{const f=__fixture;f.presence.getState().breakFollow();f.panel.getState().setCollapsed(false);f.panel.getState().setView('editor')})()`);
await until('!!document.querySelector(".rpe-tree .exp-root [data-path=\\"D:/same/from-explorer.txt\\"]")','integrated Explorer file row');
await check('the sidebar contains one complete Explorer and no separate explorer host','document.querySelectorAll(".exp-root").length===1&&!!document.querySelector(".rpe-tree .exp-root")&&!document.getElementById("explorer")&&!document.querySelector(".rpe-tree-scroll")');
await check('integrated Explorer retains file search recent favorites and file actions','[...document.querySelectorAll(".exp-tab-label")].map(n=>n.textContent).join(",")==="Files,Search,Recent,Favorites"&&!!document.querySelector(".exp-root button[title=\\"New file\\"]")&&!!document.querySelector(".exp-root button[title=\\"New folder\\"]")&&!!document.querySelector(".exp-root button[title=\\"Refresh\\"]")&&!!document.querySelector(".exp-filter-input")&&!!document.querySelector(".exp-trust")');
await client.evaluate('document.querySelector(".exp-root button[title=\\"More options\\"]").click()');
await check('Explorer sorting hidden ignored and collapse options remain available','(()=>{const text=document.querySelector(".exp-menu").textContent;return["Sort by","Show hidden files","Show ignored","Collapse all folders","Open folder"].every(label=>text.includes(label))})()');
await client.evaluate('[...document.querySelectorAll(".exp-menu button")].find(n=>n.textContent.includes("Show hidden files")).click()');
await check('Explorer hidden-file preference changes through its existing control','__fixture.files.getState().showHidden===true');
await client.evaluate('document.querySelector(".exp-root button[title=\\"More options\\"]").click()');
await client.evaluate('[...document.querySelectorAll(".exp-menu button")].find(n=>n.textContent.includes("Show hidden files")).click()');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Search")).click()');
await client.evaluate('__fixture.input(document.querySelector(".exp-search input"),"from-explorer")');
await client.evaluate('document.querySelector(".exp-search-form").requestSubmit()');
await until('!!document.querySelector(".exp-search .exp-listrow")','integrated project search result');
await check('Explorer search uses the current editor folder','__fixture.searches.at(-1).root==="D:/same"&&__fixture.searches.at(-1).query==="from-explorer"&&document.querySelector(".exp-search .exp-listrow").title==="D:/same/from-explorer.txt"');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Files")).click()');
await client.evaluate('document.querySelector(".exp-root [data-path=\\"D:/same/from-explorer.txt\\"]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:120,clientY:160}))');
await check('Explorer context menu retains terminal external copy rename and delete actions','(()=>{const text=document.querySelector(".exp-ctx").textContent;return["Open in terminal","Open with default app","Copy relative path","Copy full path","Rename","Duplicate","Delete"].every(label=>text.includes(label))})()');
await client.evaluate('[...document.querySelectorAll(".exp-ctx button")].find(n=>n.textContent.includes("Add to favourites")).click()');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Favorites")).click()');
await check('Explorer favorites remain usable inside the editor','!!document.querySelector(".exp-root .exp-listrow-main[title=\\"D:/same/from-explorer.txt\\"]")&&__fixture.files.getState().favorites.includes("D:/same/from-explorer.txt")');
await client.evaluate('document.querySelector(".exp-root .exp-listrow-main[title=\\"D:/same/from-explorer.txt\\"]").click()');
await until('document.querySelector(".fv-container")?.dataset.filePath==="D:/same/from-explorer.txt"','Explorer opens shared sidebar editor');
await check('Explorer click opens its shared editor with Run and one buffer','!__fixture.panel.getState().collapsed&&__fixture.panel.getState().current().view==="editor"&&!!document.querySelector(".fv-container .run-toolbar")&&document.querySelectorAll(".cm-editor").length===1');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Recent")).click()');
await check('Explorer recent files include files opened from its favorites','!!document.querySelector(".exp-root .exp-listrow-main[title=\\"D:/same/from-explorer.txt\\"]")');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Files")).click()');
await client.evaluate('document.querySelector(".cm-content").focus()');
await client.call('Input.insertText',{text:'draft text '});
await until('__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt")?.isDirty','real typing updates shared buffer');
await client.evaluate('__fixture.runner.setState({launchConfigs:[{id:"saved-config",name:"Saved run configuration",command:"fixture"}],activeConfigId:"saved-config"});__fixture.files.getState().openFile("D:/same/other.txt")');
await until('document.querySelector(".fv-container")?.dataset.filePath==="D:/same/other.txt"','switch second file');
await check('file switching preserves unsaved contents and selected Run configuration','__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").content.includes("draft text ")&&__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").isDirty&&document.querySelector(".run-toolbar-config-label").textContent==="Saved run configuration"&&__fixture.writes.length===0');
await client.evaluate('[...document.querySelectorAll(".rpe-tab")].find(n=>n.title==="D:/same/from-explorer.txt").click()');
await until('document.querySelector(".fv-container")?.dataset.filePath==="D:/same/from-explorer.txt"&&document.querySelector(".cm-content").textContent.includes("draft text ")','return to unsaved buffer');
await check('manual editing pauses Focus without losing its chosen agent','__fixture.presence.getState().followPaused&&__fixture.presence.getState().followWas==="a"');
await client.evaluate('document.querySelector(".fv-container button[title=\\"Save (Ctrl+S)\\"]").click()');
await until('__fixture.writes.length===1&&!__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").isDirty','save through shared viewer');
await check('FileViewer saves exactly the edited shared buffer','__fixture.writes[0][0]==="D:/same/from-explorer.txt"&&__fixture.writes[0][1].includes("draft text ")');
await client.evaluate('__fixture.runner.getState().setActiveConfig(null)');
await client.evaluate('__fixture.frames()');
await client.evaluate('document.querySelector(".run-toolbar button[title=\\"Run (F5)\\"]").click()');
await check('sidebar Run targets the visible file through the existing runner API','__fixture.runs.length===1&&__fixture.runs[0]==="D:/same/from-explorer.txt"');
await client.call('Emulation.setDeviceMetricsOverride',{width:480,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await check('Run remains visible within a narrow sidebar','(()=>{const r=document.querySelector(".run-toolbar").getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth})()');
await client.evaluate(`(()=>{const f=__fixture;f.terminals.setState({sessions:[...f.terminals.getState().sessions,...['extra1','extra2','extra3'].map(id=>f.session(id,'ws-a'))]});f.focus.recordTerminalLines('extra3','Read(D:/same/code.txt:2:1)')})()`);
await until('!!document.querySelector(".rpe-more")','overflow trigger');
await check('Focus overflow counts every hidden owned agent','document.querySelector(".rpe-more").textContent==="+2 agents"');
await client.evaluate('document.querySelector(".rpe-more").click()');
await until('document.querySelectorAll("[data-focus-agent]").length===2','overflow menu dots');
await check('Focus overflow shows both hidden labels and status dots','[...document.querySelectorAll("[data-focus-agent]")].map(n=>n.dataset.focusAgent).join(",")==="extra2,extra3"&&!!document.querySelector("[data-focus-agent][data-tier]")');
await client.evaluate('document.querySelector("[data-focus-agent=extra3]").closest("button").click()');
await check('selecting a hidden agent pins Focus and closes the menu','__fixture.presence.getState().following==="extra3"&&__fixture.presence.getState().followMode==="pinned"&&!document.querySelector("[data-focus-agent]")');
await client.evaluate('document.querySelector(".rpe-more").click()');
await client.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
await check('Escape closes overflow and returns focus to its trigger','!document.querySelector("[data-focus-agent]")&&document.activeElement===document.querySelector(".rpe-more")');
await client.call('Emulation.setDeviceMetricsOverride',{width:320,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await check('overflow trigger stays inside a 320px sidebar','(()=>{const r=document.querySelector(".rpe-more").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()');
await client.evaluate('document.querySelector(".rpe-more").click()');
await client.evaluate('__fixture.frames()');
await check('overflow menu stays inside a narrow viewport','(()=>{const r=document.querySelector(".zenith-ctx-menu").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()');
await client.evaluate('document.querySelector(".zenith-ctx-overlay").dispatchEvent(new MouseEvent("mousedown",{bubbles:true}))');
await check('outside click closes Focus overflow','!document.querySelector("[data-focus-agent]")');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'merged-editor.png'),Buffer.from(r.data,'base64')));
await client.call('Emulation.setDeviceMetricsOverride',{width:980,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate(`(()=>{const f=__fixture;f.presence.getState().breakFollow();f.files.getState().updateFileContent('D:/same/from-explorer.txt','retained workspace draft');f.secondary=true;f.ownerABefore=f.panel.getState().states['row:a'].editorOpenFile;f.selectWorkspace('row:b')})()`);
await until('!!document.querySelector("[data-owner=\\"row:b\\"] .exp-root [data-path=\\"D:/other/owned-by-b.txt\\"]")','second workspace owns the Explorer folder');
await check('retained editors mount only the active workspace Explorer','document.querySelectorAll(".fixture-owner").length===2&&document.querySelectorAll(".exp-root").length===1&&!!document.querySelector("[data-owner=\\"row:b\\"] .exp-root")&&!document.querySelector("[data-owner=\\"row:a\\"] .exp-root")');
await check('switching workspaces cannot reuse another editor folder','__fixture.files.getState().rootPath==="D:/other"&&document.querySelector("[data-owner=\\"row:b\\"] .exp-root").textContent.includes("owned-by-b.txt")&&!document.querySelector("[data-owner=\\"row:b\\"] .exp-root").textContent.includes("from-explorer.txt")');
await client.evaluate('document.querySelector("[data-owner=\\"row:b\\"] .exp-root [data-path=\\"D:/other/owned-by-b.txt\\"]").click()');
await until('document.querySelector("[data-owner=\\"row:b\\"] .fv-container")?.dataset.filePath==="D:/other/owned-by-b.txt"','second owner opens its file');
await check('Explorer opens affect only the selected workspace and preserve parked drafts','__fixture.panel.getState().states["row:b"].editorOpenFile==="D:/other/owned-by-b.txt"&&__fixture.panel.getState().states["row:a"].editorOpenFile===__fixture.ownerABefore&&__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").content==="retained workspace draft"&&__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").isDirty');
await client.evaluate('__fixture.selectWorkspace("row:a")');
await until('!!document.querySelector("[data-owner=\\"row:a\\"] .exp-root [data-path=\\"D:/same/from-explorer.txt\\"]")','return to first workspace Explorer');
await check('returning to a workspace restores its own Explorer root and leaves the other file tab intact','document.querySelectorAll(".exp-root").length===1&&__fixture.files.getState().rootPath==="D:/same"&&__fixture.panel.getState().states["row:b"].editorOpenFile==="D:/other/owned-by-b.txt"');
await client.evaluate('__fixture.panel.getState().closeAllEditorTabs("row:b");__fixture.selectWorkspace("row:b")');
await client.call('Emulation.setDeviceMetricsOverride',{width:480,height:780,deviceScaleFactor:1,mobile:false});
await until('!!document.querySelector("[data-owner=\\"row:b\\"] .exp-root")','empty narrow Editor offers its Explorer');
await check('a narrow editor with no selected file keeps its full Explorer visible','(()=>{const n=document.querySelector("[data-owner=\\"row:b\\"] .exp-root"),r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth})()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-narrow.png'),Buffer.from(r.data,'base64')));
await client.call('Emulation.setDeviceMetricsOverride',{width:850,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('document.querySelector("[data-owner=\\"row:b\\"] .exp-root [data-path=\\"D:/other/owned-by-b.txt\\"]").click()');
await until('!!document.querySelector("[data-owner=\\"row:b\\"] .fv-container")','second owner editor opens before rename');
await client.evaluate('__fixture.panel.getState().openEditorFile("D:/other/owned-by-b.txt",undefined,"row:a")');
await client.evaluate('document.querySelector(".exp-root [data-path=\\"D:/other/owned-by-b.txt\\"] .exp-close").click()');
await until('!__fixture.panel.getState().states["row:b"].editorTabs.includes("D:/other/owned-by-b.txt")','tree close releases only the active owner tab');
await check('closing a shared file from the tree preserves the other owner tab and buffer','__fixture.panel.getState().states["row:a"].editorTabs.includes("D:/other/owned-by-b.txt")&&!!__fixture.files.getState().getOpenFile("D:/other/owned-by-b.txt")&&!document.querySelector(".exp-root [data-path=\\"D:/other/owned-by-b.txt\\"] .exp-close")');
await client.evaluate('document.querySelector(".exp-root [data-path=\\"D:/other/owned-by-b.txt\\"]").click()');
await until('__fixture.panel.getState().states["row:b"].editorOpenFile==="D:/other/owned-by-b.txt"','reopen the active owner file before rename');

await client.evaluate('__fixture.files.getState().updateFileContent("D:/other/owned-by-b.txt","unsaved rename draft");__fixture.panel.getState().openEditorFile("D:/other/owned-by-b.txt",undefined,"row:a")');
await client.evaluate('document.querySelector(".exp-root [data-path=\\"D:/other/owned-by-b.txt\\"]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:120,clientY:160}))');
await client.evaluate('[...document.querySelectorAll(".exp-ctx button")].find(n=>n.textContent.trim().startsWith("Rename")).click()');
await until('!!document.querySelector(".exp-inline-input")','inline Explorer rename');
await client.evaluate('__fixture.input(document.querySelector(".exp-inline-input"),"renamed-b.txt")');
await client.evaluate('document.querySelector(".exp-inline-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
await until('__fixture.panel.getState().states["row:b"].editorOpenFile==="D:/other/renamed-b.txt"&&!!document.querySelector(".exp-root [data-path=\\"D:/other/renamed-b.txt\\"]")','renamed Explorer row and editor');
await check('Explorer rename preserves dirty contents and updates every owning editor tab','__fixture.renames.length===1&&__fixture.files.getState().getOpenFile("D:/other/renamed-b.txt")?.content==="unsaved rename draft"&&__fixture.files.getState().getOpenFile("D:/other/renamed-b.txt").isDirty&&!__fixture.files.getState().getOpenFile("D:/other/owned-by-b.txt")&&["row:a","row:b"].every(owner=>__fixture.panel.getState().states[owner].editorTabs.includes("D:/other/renamed-b.txt")&&!__fixture.panel.getState().states[owner].editorTabs.includes("D:/other/owned-by-b.txt"))');
await client.evaluate('__fixture.confirmReply=false;document.querySelector(".exp-root [data-path=\\"D:/other/renamed-b.txt\\"]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:120,clientY:160}))');
await client.evaluate('[...document.querySelectorAll(".exp-ctx button")].find(n=>n.textContent.trim().startsWith("Delete")).click()');
await check('cancelled Explorer delete retains dirty tabs and clearly warns about unsaved edits','__fixture.confirmations.at(-1).body.includes("Unsaved changes")&&__fixture.deletes.length===0&&__fixture.files.getState().getOpenFile("D:/other/renamed-b.txt").isDirty&&["row:a","row:b"].every(owner=>__fixture.panel.getState().states[owner].editorTabs.includes("D:/other/renamed-b.txt"))');
await client.evaluate('__fixture.confirmReply=true;document.querySelector(".exp-root [data-path=\\"D:/other/renamed-b.txt\\"]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:120,clientY:160}))');
await client.evaluate('[...document.querySelectorAll(".exp-ctx button")].find(n=>n.textContent.trim().startsWith("Delete")).click()');
await until('__fixture.deletes.length===1&&!__fixture.files.getState().getOpenFile("D:/other/renamed-b.txt")','confirmed Explorer delete clears shared buffer');
await check('confirmed Explorer delete closes every owning tab and preserves unrelated dirty files','["row:a","row:b"].every(owner=>!__fixture.panel.getState().states[owner].editorTabs.includes("D:/other/renamed-b.txt"))&&__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").content==="retained workspace draft"&&__fixture.files.getState().getOpenFile("D:/same/from-explorer.txt").isDirty');
await client.evaluate('__fixture.holdCreate=true;document.querySelector(".exp-root button[title=\\"New file\\"]").click()');
await until('!!document.querySelector(".exp-inline-input")','inline new file');
await client.evaluate('__fixture.input(document.querySelector(".exp-inline-input"),"late-created.txt")');
await client.evaluate('document.querySelector(".exp-inline-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');
await until('!!__fixture.pendingCreate','native create intentionally deferred');
await client.evaluate('__fixture.lateOwnerA=__fixture.panel.getState().states["row:a"].editorOpenFile;__fixture.selectWorkspace("row:a")');
await until('!!document.querySelector("[data-owner=\\"row:a\\"] .exp-root [data-path=\\"D:/same/from-explorer.txt\\"]")','original owner restored before create reply');
await client.evaluate('__fixture.finishCreate()');
await until('__fixture.panel.getState().states["row:b"].editorOpenFile==="D:/other/late-created.txt"','late create stays with its originating owner');
await check('a late Explorer create opens only its original owner without switching the active folder','__fixture.panel.getState().workspaceId==="row:a"&&__fixture.panel.getState().states["row:a"].editorOpenFile===__fixture.lateOwnerA&&__fixture.files.getState().rootPath==="D:/same"&&!__fixture.panel.getState().states["row:a"].editorTabs.includes("D:/other/late-created.txt")&&document.querySelectorAll(".exp-root").length===1');
await client.evaluate('document.querySelector(".exp-root [data-path=\\"D:/same/from-explorer.txt\\"]").click()');
await until('document.querySelector("[data-owner=\\"row:a\\"] .fv-container")?.dataset.filePath==="D:/same/from-explorer.txt"','wide editor and Explorer screenshot');
await client.evaluate('__fixture.frames()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-850.png'),Buffer.from(r.data,'base64')));
await client.call('Emulation.setDeviceMetricsOverride',{width:400,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await check('the shared editor and Run remain visible at 400px','(()=>{const n=document.querySelector("[data-owner=\\"row:a\\"] .run-toolbar"),r=n.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth})()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-editor-400.png'),Buffer.from(r.data,'base64')));
await client.evaluate('document.querySelector("[data-owner=\\"row:a\\"] button[title=\\"Show file tree\\"]").click()');
await client.evaluate('__fixture.frames()');
await check('the Explorer can replace the narrow editor and keep all four tabs visible','(()=>{const tree=document.querySelector("[data-owner=\\"row:a\\"] .exp-root"),r=tree.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&[...tree.querySelectorAll(".exp-tab")].every(n=>{const t=n.getBoundingClientRect();return t.width>0&&t.right<=innerWidth})})()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-400.png'),Buffer.from(r.data,'base64')));
await client.call('Emulation.setDeviceMetricsOverride',{width:320,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await check('the full Explorer stays inside a 320px panel','(()=>{const tree=document.querySelector("[data-owner=\\"row:a\\"] .exp-root"),r=tree.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&[...tree.querySelectorAll(".exp-tab")].every(n=>{const t=n.getBoundingClientRect();return t.width>0&&t.right<=innerWidth})})()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-320.png'),Buffer.from(r.data,'base64')));
await client.evaluate('document.documentElement.dataset.theme="graphite";__fixture.theme.setState({resolved:"dark"})');
await client.call('Emulation.setDeviceMetricsOverride',{width:400,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-dark-400.png'),Buffer.from(r.data,'base64')));
await client.call('Emulation.setDeviceMetricsOverride',{width:320,height:780,deviceScaleFactor:1,mobile:false});
await client.evaluate('__fixture.frames()');
await client.call('Page.captureScreenshot',{format:'png'}).then(r=>fs.writeFileSync(path.join(artifact,'integrated-explorer-dark-320.png'),Buffer.from(r.data,'base64')));



await client.evaluate('__fixture.holdReadRoot="D:/other";__fixture.searchCountBeforePending=__fixture.searches.length;__fixture.selectWorkspace("row:b")');
await until('!!__fixture.pendingDirectory','next workspace root read intentionally pending');
await check('pending Explorer root hides search and file controls from the previous folder','(()=>{const own=document.querySelector("[data-owner=\\"row:b\\"] .exp-root");return own?.textContent.includes("Loading files")&&!own.querySelector(".exp-tabs")&&!own.querySelector(".exp-search input")&&!own.querySelector(".exp-filter-input")&&!own.querySelector("[data-path]")&&!own.querySelector("button[title=\\"New file\\"]")&&__fixture.searches.length===__fixture.searchCountBeforePending})()');
await client.evaluate('(()=>{const f=__fixture,p=f.pendingDirectory;f.holdReadRoot=null;f.pendingDirectory=null;p.resolve(f.directoryEntries.get(p.dir)??[])})()');
await until('!!document.querySelector("[data-owner=\\"row:b\\"] .exp-root [data-path=\\"D:/other/late-created.txt\\"]")','pending root finishes with its own files');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Search")).click()');
await client.evaluate('__fixture.input(document.querySelector(".exp-search input"),"late-created")');
await client.evaluate('document.querySelector(".exp-search-form").requestSubmit()');
await until('!!document.querySelector(".exp-search .exp-listrow")','search after loading new workspace root');
await check('search after an awaited folder switch targets only the new folder','__fixture.searches.at(-1).root==="D:/other"&&document.querySelector(".exp-search .exp-listrow").title==="D:/other/late-created.txt"');
await client.evaluate('(()=>{const f=__fixture;f.rootlessSearchCount=f.searches.length;f.rootOverrides["row:b"]=null;f.panel.getState().closeAllEditorTabs("row:b");f.panel.getState().setEditorRootPath(null,"row:b");f.render()})()');
await until('!!document.querySelector("[data-owner=\\"row:b\\"] .exp-root")&&!document.querySelector("[data-owner=\\"row:b\\"] .exp-search input")','rootless Editor retires its previous search');
await check('rootless Explorer search cannot display or query the previous global folder','(()=>{const own=document.querySelector("[data-owner=\\"row:b\\"] .exp-root");return __fixture.files.getState().rootPath==="D:/other"&&!own.querySelector(".exp-search input")&&!own.querySelector(".exp-search .exp-listrow")&&!own.querySelector(".exp-search-form")&&!own.textContent.includes("late-created.txt")&&__fixture.searches.length===__fixture.rootlessSearchCount})()');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Files")).click()');
await check('rootless Editor exposes Open Folder and all Explorer tabs','(()=>{const own=document.querySelector("[data-owner=\\"row:b\\"] .exp-root");return [...own.querySelectorAll("button")].some(n=>n.textContent.trim()==="Open Folder")&&[...own.querySelectorAll(".exp-tab-label")].map(n=>n.textContent).join(",")==="Files,Search,Recent,Favorites"&&!own.querySelector("[data-path]")})()');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Recent")).click()');
await check('Recent remains reachable when the editor has no folder','!!document.querySelector(".exp-root .exp-listrow-main[title=\\"D:/same/from-explorer.txt\\"]")');
await client.evaluate('[...document.querySelectorAll(".exp-tab")].find(n=>n.textContent.startsWith("Favorites")).click()');
await check('Favorites remains reachable when the editor has no folder','!!document.querySelector(".exp-root .exp-listrow-main[title=\\"D:/same/from-explorer.txt\\"]")&&__fixture.searches.length===__fixture.rootlessSearchCount');
assert.deepEqual(results.errors,[]);assert.deepEqual(results.failedChecks,[],'browser assertions failed');}
main().catch(e=>{results.failure=e.stack;process.exitCode=1;console.error(e.stack)}).finally(async()=>{if(client){try{await client.call('Browser.close')}catch{}client.close()}if(server)await server.close();fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.checks.length,failedChecks:results.failedChecks,errors:results.errors,artifact,failure:results.failure}))});
