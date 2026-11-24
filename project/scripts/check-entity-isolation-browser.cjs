const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{pathToFileURL}=require('node:url');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-entity-isolation-'));
const html=String.raw`<!doctype html><html data-theme="graphite" data-low-cpu="true"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';
const f=window.__fixture={logs:[],owners:new Map(),seed:null,claims:[],applied:[],swarmReads:[],last:'S2'};
f.common=create(()=>({currentProject:{metadata:{id:'fixture-project',name:'fixture'}},currentFilePath:null,sessions:[],open:null,close:()=>{},land:()=>{},
 snapshot:{settings:{releaseInactive:false},pressure:'normal',budgets:{swarmCacheBytes:2000000}},setWorkspaceName:()=>{}}));
f.rows=create((set,get)=>({entries:[],activeKey:null,ensureWorkspaceRow:(id,name)=>set({entries:[...get().entries.filter(e=>e.workspaceId!==id),{key:'row-'+id,kind:'terminals',name,workspaceId:id,contents:['terminals']}],activeKey:'row-'+id}),activate:key=>set({activeKey:key})}));
// The synthetic native side. Archives are what a tile replays when it opens.
f.archives={'arc-S1':'S1 ran: npm test (Space S1 history)','arc-S2':'S2 ran: cargo build (Space S2 history)','arc-S4':'S4 own line'};
const tile=(name,line,archive)=>({name,type:'terminal',historyKey:line,archiveId:archive});
f.spaces={
 S1:{id:'S1',name:'spalestudio',projectId:'fixture-project',ownerKey:'space:S1',terminalConfigs:[tile('Enzo','line-S1','arc-S1')]},
 // Saved by an older build: same name, no owner key.
 S2:{id:'S2',name:'spalestudio',projectId:'fixture-project',terminalConfigs:[tile('Milo','line-S2','arc-S2')]},
 // A tampered row: its saved state is S1's, owner key and all.
 S3:{id:'S3',name:'tampered',projectId:'fixture-project',ownerKey:'space:S1',terminalConfigs:[tile('Enzo','line-S1','arc-S1')]},
 // A copy that kept S1's history line beside a line of its own.
 S4:{id:'S4',name:'spalestudio copy',projectId:'fixture-project',ownerKey:'space:S4',terminalConfigs:[tile('Enzo','line-S1','arc-S1'),tile('Theo','line-S4','arc-S4')]},
};
const recent=[['S1','2026-11-02T10:00:00Z'],['S2','2026-11-01T10:00:00Z'],['S3','2026-10-30T10:00:00Z'],['S4','2026-10-29T10:00:00Z']];
f.swarms={
 W1:{workspaceId:'W1',ownerKey:'swarm:W1',name:'spalestudio',messages:['W1 transcript: planner handed off']},
 W2:{workspaceId:'W2',name:'spalestudio 2',messages:['W2 transcript: reviewer approved']},
 // An older build saved this Swarm under Space S1's id.
 S1:{workspaceId:'S1',name:'spalestudio',messages:['Swarm-in-S1 transcript: builder done']},
 // Tampered: W3's row holds W1's record.
 W3:{workspaceId:'W1',ownerKey:'swarm:W1',name:'tampered swarm',messages:['W1 transcript: planner handed off']},
};
const swarmRecord=s=>({workspaceId:s.workspaceId,ownerKey:s.ownerKey,projectId:'fixture-project',name:s.name,rootPath:'D:/fixture',goal:'g',status:'idle',createdAt:1,agents:[],messages:[],goals:[],tasks:[],planEventIds:[],supportingKnowledge:[],selectedSkills:[]});
window.spalestudio={
 jslog:(level,line)=>f.logs.push(level+': '+line),
 isFloatingWindow:()=>false,
 workspaceList:async()=>recent.map(([id,lastOpened])=>({id,name:f.spaces[id].name,lastOpened,pinned:false,projectId:'fixture-project',projectName:'fixture'})),
 workspacePresets:async()=>Object.values(f.spaces).map(s=>({id:s.id,name:s.name,terminals:s.terminalConfigs.length})),
 workspaceLoad:async id=>structuredClone(f.spaces[id]??null),
 workspaceGetLast:async()=>structuredClone(f.spaces[f.last]),
 showConfirmDialog:async()=>false,
 // The owner table, as terminal_continuity.rs keeps it: first owner of a line keeps it.
 terminalHistoryClaim:async(owner,keys)=>{f.claims.push({owner,keys});const refused=[];for(const k of keys){const o=f.owners.get(k);if(!o)f.owners.set(k,owner);else if(o!==owner)refused.push(k)}return{ok:true,refused}},
 swarmHistory:async(op,input)=>{
  f.swarmReads.push({op,id:input.workspaceId});
  const s=f.swarms[input.workspaceId];
  if(op==='load')return{ok:true,record:s?swarmRecord(s):null};
  if(op==='messages'){const m=(s?.messages??[]).map((content,i)=>({id:input.workspaceId+'-'+i,workspaceId:s.workspaceId,content,timestamp:i,type:'message'}));return{ok:true,messages:m,count:m.length,more:false}}
  return{ok:true};
 },
};
const ws=(await import('/stores/enhanced-workspace-store.ts')).useEnhancedWorkspaceStore;
const swarm=(await import('/stores/swarm-store.ts')).useSwarmStore;
const {coldSwarm}=await import('/lib/swarm/history.ts');
const toasts=(await import('/stores/toast-store.ts')).useToastStore;
const {SpaceChooser}=await import('/components/workspace/SpaceChooser.tsx');
f.ws=ws;f.swarm=swarm;f.toasts=toasts;
// What a restored Space puts on screen: its tiles, each replaying its own archive.
f.screen=create(()=>({space:null}));
ws.getState().setWorkspaceApplier(async data=>{f.applied.push(data.id);f.screen.setState({space:{id:data.id,name:data.name,tiles:(data.terminalConfigs??[]).map(c=>({name:c.name,line:c.historyKey,text:f.archives[c.archiveId]??''}))}});return true;});
swarm.setState({swarms:Object.fromEntries(['W1','W2','S1','W3'].map(id=>[id,coldSwarm({...swarmRecord(f.swarms[id]),workspaceId:id,ownerKey:undefined})])),hydrated:true,hydratedFor:'fixture-project',view:'chooser',openedWorkspaceId:null});
function Screen(){
 const space=f.screen(s=>s.space);const view=swarm(s=>s.view),opened=swarm(s=>s.openedWorkspaceId),record=swarm(s=>opened?s.swarms[opened]:null);const list=toasts(s=>s.toasts);
 return React.createElement('div',{style:{display:'grid',gridTemplateColumns:'1fr 420px',height:'100%'}},
  React.createElement(SpaceChooser,{onNew:()=>{},onOpen:id=>{void ws.getState().openWorkspace(id)}}),
  React.createElement('aside',{style:{padding:12,overflow:'auto',color:'var(--text-primary)'}},
   React.createElement('section',{id:'space-screen','data-space':space?.id??''},space&&React.createElement('h2',null,'Space '+space.id),...(space?.tiles??[]).map((t,i)=>React.createElement('pre',{key:i,'data-tile':t.name},t.name+' | '+t.text))),
   React.createElement('section',{id:'swarm-screen','data-swarm':view==='swarm'?opened??'':''},view==='swarm'&&record&&[React.createElement('h2',{key:'h'},'Swarm '+opened),...record.messages.map(m=>React.createElement('p',{key:m.id,'data-message':m.workspaceId},m.content))]),
   React.createElement('ul',{id:'toasts'},list.map(t=>React.createElement('li',{key:t.id,'data-type':t.type},t.message)))));
}
createRoot(document.getElementById('root')).render(React.createElement(Screen));
// The Board chooser's name step, against a project that has a board "spalestudio".
f.boardCreates=[];
Object.assign(window.spalestudio,{boardProjectsGet:async()=>[{id:'B1',name:'spalestudio',taskCount:2,createdAt:'2026-11-01T00:00:00Z'}],
 boardProjectCreate:async name=>{f.boardCreates.push(name);return{ok:true,project:{id:'B-new',name,taskCount:0}}},selectDirectory:async()=>null});
const {BoardChooser}=await import('/components/board/BoardChooser.tsx');
const boardHost=document.createElement('div');boardHost.id='board-root';boardHost.style.cssText='position:fixed;left:0;bottom:0;width:60%;height:50%';document.body.appendChild(boardHost);
createRoot(boardHost).render(React.createElement(BoardChooser,{onOpen:id=>f.boardOpened=id}));
f.type=(selector,value)=>{const input=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
f.ready=true;
</script></body></html>`;
function moduleStub(file,except=[]){
 const names=[...fs.readFileSync(file,'utf8').matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+(\w+)/gm)].map(m=>m[1]).filter(n=>!except.includes(n));
 return names.map(n=>`export const ${n}=${/^use[A-Z]/.test(n)?'window.__fixture.common':/^[A-Z0-9_]+$/.test(n)?JSON.stringify(n):'()=>undefined'};`).join('');
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws,call,evaluate;const checks=[],errors=[];
async function frames(){await evaluate('new Promise(r=>{let n=4;const tick=()=>--n?requestAnimationFrame(tick):r();requestAnimationFrame(tick)})')}
async function until(exp){for(let n=0;n<100;n++){if(await evaluate('Boolean('+exp+')'))return;await delay(60)}throw Error('Timeout '+exp+'; errors='+JSON.stringify(errors))}
async function check(name,exp){const ok=await evaluate('Boolean('+exp+')');if(!ok)console.log(JSON.stringify(await evaluate(state),null,1));assert.ok(ok,name);checks.push(name);console.log('PASS '+name)}
const state=`({space:document.querySelector('#space-screen')?.innerText,swarm:document.querySelector('#swarm-screen')?.innerText,toasts:[...document.querySelectorAll('#toasts li')].map(l=>l.textContent),logs:__fixture.logs,owners:[...__fixture.owners]})`;
const spaceText=`document.querySelector('#space-screen').innerText`;
const swarmText=`document.querySelector('#swarm-screen').innerText`;
const toastText=`[...document.querySelectorAll('#toasts li')].map(l=>l.textContent).join('\\n')`;
const clearToasts=`__fixture.toasts.setState({toasts:[]})`;
async function openRow(n){await evaluate(`document.querySelectorAll('.ssp-saved-body .svl-row')[${n}].querySelector('.svl-act.is-open').click()`);await frames()}

async function main(){
 const{createServer}=await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'entity-isolation-fixture',enforce:'pre',load(id){const file=id.split('?')[0].replaceAll('\\','/');
  if(file.endsWith('/stores/open-workspaces-store.ts'))return'export const useOpenWorkspacesStore=window.__fixture.rows;export const suspendRowTrackingKeepingRows=fn=>fn();'+moduleStub(file,['useOpenWorkspacesStore','suspendRowTrackingKeepingRows']);
  if(file.endsWith('/stores/floating-store.ts'))return'export const dockProjectFloatingPanels=async()=>[];'+moduleStub(file,['dockProjectFloatingPanels']);
  if(file.endsWith('/stores/resource-store.ts'))return'export const useResourceStore=window.__fixture.common;export const reportResources=()=>{};';
  if(file.endsWith('/lib/swarm/debug-log.ts'))return moduleStub(file);
  if(file.includes('/stores/')&&file.endsWith('.ts')&&!['enhanced-workspace-store.ts','swarm-store.ts','toast-store.ts','empty-workspaces-rules.ts'].some(name=>file.endsWith('/'+name)))return moduleStub(file);
 },configureServer(v){v.middlewares.use(async(req,res,next)=>{if(req.url!=='/__isolation.html')return next();res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html))})}}]});await server.listen();
 const profile=path.join(artifact,'chrome');browser=spawn(process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync),['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;for(let n=0;n<100;n++){try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(100)}assert.ok(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let seq=0;const pending=new Map();
 ws.onmessage=e=>{const p=JSON.parse(e.data);if(p.id){const job=pending.get(p.id);if(!job)return;pending.delete(p.id);clearTimeout(job.timer);p.error?job.j(Error(p.error.message)):job.r(p.result)}else if(p.method==='Runtime.exceptionThrown')errors.push(p.params.exceptionDetails)};
 call=(method,params={})=>new Promise((r,j)=>{const id=++seq,timer=setTimeout(()=>j(Error('CDP timeout '+method)),15000);pending.set(id,{r,j,timer});ws.send(JSON.stringify({id,method,params}))});
 evaluate=async expression=>{const v=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result?.value};
 await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:server.resolvedUrls.local[0]+'__isolation.html'});
 await until('window.__fixture?.ready');await until(`document.querySelectorAll('.ssp-saved-body .svl-row').length===4`);
 await check('Saved history lists both Spaces called "spalestudio" as two rows',`[...document.querySelectorAll('.ssp-saved-body .svl-row')].filter(r=>/^spalestudio(?! copy)/.test(r.querySelector('.svl-title').textContent)).length===2`);

 await openRow(0);await until(`__fixture.applied.includes('S1')`);await frames();
 await check('Opening the first "spalestudio" shows only S1\'s tiles and history',`${spaceText}.includes('S1 ran: npm test')&&!${spaceText}.includes('S2 ran')&&document.querySelector('#space-screen').dataset.space==='S1'`);
 await openRow(1);await until(`__fixture.applied.includes('S2')`);await frames();
 await check('Opening the second "spalestudio" shows only S2\'s tiles and history',`${spaceText}.includes('S2 ran: cargo build')&&!${spaceText}.includes('S1 ran')&&document.querySelector('#space-screen').dataset.space==='S2'`);
 await openRow(0);await until(`__fixture.applied.filter(id=>id==='S1').length===2`);await frames();
 await check('Back to the first: S1 again, never S2',`${spaceText}.includes('S1 ran')&&!${spaceText}.includes('S2 ran')`);
 await check('History lines were claimed by kind and id, never by name',`__fixture.owners.get('line-S1')==='space:S1'&&__fixture.owners.get('line-S2')==='space:S2'`);

 await evaluate(clearToasts);await openRow(2);await until(`${toastText}.length>0`);await frames();
 await check('A Space whose saved state is another Space\'s is refused with a short message',`${toastText}.includes('This saved Space history belongs to something else, so it was not opened.')&&!__fixture.applied.includes('S3')&&document.querySelector('#space-screen').dataset.space==='S1'`);
 await check('The refusal is written to the local log',`__fixture.logs.some(l=>l.startsWith('isolation: refused space:S3 at saved record: the record is owned by space:S1'))`);
 await check('The refused open does not add a second error about a deleted Space',`!${toastText}.includes('may have been deleted')`);

 await evaluate(clearToasts);await openRow(3);await until(`__fixture.applied.includes('S4')`);await frames();
 await check('A copy that kept S1\'s history line opens with that tile empty and its own line intact',`(()=>{const t=[...document.querySelectorAll('#space-screen [data-tile]')].map(p=>p.textContent);return t.length===2&&t[0]==='Enzo | '&&t[1]==='Theo | S4 own line'&&!${spaceText}.includes('S1 ran')})()`);
 await check('...and says so in one line',`${toastText}.includes('One terminal in this Space had history that belongs to something else. It starts empty.')`);

 await evaluate(`__fixture.last='S2';__fixture.ws.getState().openLastWorkspace()`);await until(`__fixture.applied.at(-1)==='S2'`);await frames();
 await check('Reopening from the recent list shows S2\'s own history only',`document.querySelector('#space-screen').dataset.space==='S2'&&${spaceText}.includes('S2 ran')&&!${spaceText}.includes('S1 ran')`);
 await evaluate(`${clearToasts};__fixture.last='S3';__fixture.ws.getState().openLastWorkspace()`);await until(`${toastText}.length>0`);await frames();
 await check('The recent list cannot reopen the tampered Space either',`${toastText}.includes('belongs to something else')&&document.querySelector('#space-screen').dataset.space==='S2'`);

 await evaluate(`__fixture.ws.setState({workspaceRecovery:{S1:{...structuredClone(__fixture.spaces.S2),terminalSessionIds:['t']}}});__fixture.ws.getState().openWorkspace('S1')`);
 await until(`__fixture.applied.at(-1)==='S1'`);await frames();
 await check('A stale cache entry keyed S1 but holding S2 is dropped; S1 opens with its own history',`${spaceText}.includes('S1 ran')&&!${spaceText}.includes('S2 ran')&&!('S1' in __fixture.ws.getState().workspaceRecovery)&&__fixture.logs.some(l=>l.includes('refused space:S1 at recovery cache'))`);
 await evaluate(`__fixture.ws.getState().importWorkspaceRecovery({S2:{...structuredClone(__fixture.spaces.S1),terminalSessionIds:['t']},S1:{...structuredClone(__fixture.spaces.S1),terminalSessionIds:['t']}})`);
 await check('Restart recovery keeps an entry only under its own id',`Object.keys(__fixture.ws.getState().workspaceRecovery).join()==='S1'&&__fixture.logs.some(l=>l.includes('refused space:S2 at restart recovery'))`);
 await evaluate(`${clearToasts};__fixture.ws.getState().restoreWorkspaceIdentity('S3')`);await until(`${toastText}.length>0`);
 await check('Restoring the tampered Space as the open one after a restart is refused',`__fixture.ws.getState().currentWorkspaceId===null&&${toastText}.includes('belongs to something else')`);

 await evaluate(`__fixture.swarm.getState().openSaved('W1')`);await until(`document.querySelector('#swarm-screen').dataset.swarm==='W1'`);await frames();
 await check('Opening Swarm W1 ("spalestudio") shows only W1\'s transcript',`${swarmText}.includes('W1 transcript')&&!${swarmText}.includes('W2 transcript')&&!${swarmText}.includes('Swarm-in-S1')`);
 await evaluate(`__fixture.swarm.getState().openSaved('W2')`);await until(`document.querySelector('#swarm-screen').dataset.swarm==='W2'`);await frames();
 await check('Opening Swarm W2 shows only W2\'s transcript',`${swarmText}.includes('W2 transcript')&&!${swarmText}.includes('W1 transcript')`);
 await evaluate(`__fixture.swarm.getState().openSaved('S1')`);await until(`document.querySelector('#swarm-screen').dataset.swarm==='S1'`);await frames();
 await check('A Swarm and a Space with the same name AND id each show their own: the Swarm shows its transcript…',`${swarmText}.includes('Swarm-in-S1 transcript')&&!${swarmText}.includes('S1 ran')&&!${swarmText}.includes('W1 transcript')`);
 await evaluate(`__fixture.ws.getState().openWorkspace('S2').then(()=>__fixture.ws.getState().openWorkspace('S1'))`);await until(`__fixture.applied.at(-1)==='S1'&&__fixture.applied.at(-2)==='S2'`);await frames();
 await check('…and the Space shows its tiles, never the Swarm\'s transcript',`${spaceText}.includes('S1 ran')&&!${spaceText}.includes('Swarm-in-S1')&&${swarmText}.includes('Swarm-in-S1')`);
 await evaluate(`${clearToasts};__fixture.swarm.getState().openSaved('W3')`);await until(`${toastText}.length>0`);await frames();
 await check('A Swarm row holding another Swarm\'s record is refused and the screen keeps what it had',`${toastText}.includes('This saved Swarm history belongs to something else, so it was not opened.')&&document.querySelector('#swarm-screen').dataset.swarm==='S1'&&__fixture.logs.some(l=>l.includes('refused swarm:W3'))`);

 await until(`document.querySelector('#board-root [aria-label="New board"]')`);
 await evaluate(`document.querySelector('#board-root [aria-label="New board"]').click()`);await frames();
 const next=`[...document.querySelectorAll('#board-root .sbc-foot button')].find(b=>b.textContent.startsWith('Next'))`;
 await evaluate(`__fixture.type('#sbc-board-name','  SpaleStudio ')`);await frames();
 await check('A Board name another board has (other case and spacing) shows the inline error and turns Next off',`document.querySelector('#board-root .name-taken span')?.textContent==='A Board named "SpaleStudio" already exists.'&&${next}.disabled&&document.querySelector('#sbc-board-name').getAttribute('aria-invalid')==='true'`);
 await evaluate(`document.querySelector('#board-root .name-taken-use').click()`);await frames();
 await check('"Use" takes the suggested free name and turns Next back on',`document.querySelector('#sbc-board-name').value==='SpaleStudio 2'&&!document.querySelector('#board-root .name-taken')&&!${next}.disabled`);
 await evaluate(`__fixture.type('#sbc-board-name','tampered')`);await frames();
 await check('A Board may share a name with a Space (or a Swarm)',`!document.querySelector('#board-root .name-taken')&&!${next}.disabled&&__fixture.boardCreates.length===0`);
 assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e);process.exitCode=1;errors.push(String(e))}).finally(async()=>{if(call)try{await call('Browser.close')}catch{}if(ws)ws.close();if(browser){for(let n=0;n<30&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors},null,2));console.log(JSON.stringify({checks:checks.length,errors,artifact}))});
