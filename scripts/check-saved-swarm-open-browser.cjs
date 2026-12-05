const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process'),{pathToFileURL}=require('node:url');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-saved-swarm-open-'));
const before=process.argv.includes('--before'),outputBefore=process.argv.includes('--output-before');
const html=String.raw`<!doctype html><html data-theme="graphite" data-low-cpu="true"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style></head><body><main id="root"></main><aside id="browser-root" style="position:fixed;right:0;top:0;bottom:0;width:420px;display:flex;flex-direction:column"></aside><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';
const f=window.__fixture={forbidden:[],attaches:[],reads:[],boards:[],transitions:[],gates:{},release:{},full:{},wizardMounts:0};
const forbid=name=>(...args)=>{f.forbidden.push(name);throw Error('Forbidden native operation: '+name)};
const tabs=new Set();
f.browser={calls:[],pages:new Map(),events:new Set(),opens:new Set(),requests:new Set(),output:new Set(),resources:{},toasts:[],nextInstance:100};
f.common=create(()=>({open:null,show:()=>{},land:()=>{},close:()=>{},currentProject:{metadata:{id:'fixture-project'}},currentWorkspaceId:'untouched-space',currentWorkspace:{id:'untouched-space',name:'Existing Space'},workspaceList:[],sessions:[{id:'untouched-terminal',workspaceId:'untouched-space',background:false}],floatingPanels:{},settings:{shortcuts:[],browserTarget:"system"},snapshot:{settings:{releaseInactive:false},pressure:'normal',budgets:{swarmCacheBytes:2000000}},markDirty:()=>{},addToast:(...args)=>f.browser.toasts.push(args),openWorkspace:forbid('openWorkspace'),removeSession:forbid('removeSession'),
 // stores/chat-store.ts defaults: BrowserPanel retires a Chat's browser when its thread disappears.
 threads:{},selectedId:null}));
f.dock=create((set,get)=>({_version:0,model:{getNodeById:id=>tabs.has(id)?{isVisible:()=>true}:undefined,getMaximizedTabset:()=>null,getActiveTabset:()=>null,visitNodes:()=>{}},activateTab:()=>{},toggleSwarm:()=>tabs.add('dock_spale_swarm'),bump:()=>set({_version:get()._version+1})}));
window.spalestudio={isFloatingWindow:()=>false,terminalCreate:forbid('terminalCreate'),terminalWrite:forbid('terminalWrite'),swarmHistory:async(op,input)=>{
 f.reads.push({op,...input});
 if(!['load','messages'].includes(op))return forbid('swarmHistory '+op)();
 if(op==='load'){if(f.gates[input.workspaceId])await f.gates[input.workspaceId];return {ok:true,record:structuredClone(f.full[input.workspaceId])};}
 const messages=[{id:'mail-'+input.workspaceId,workspaceId:input.workspaceId,type:'message',fromAgentLabel:'Planner',content:'Saved handoff '+input.workspaceId,timestamp:20}];
 return {ok:true,messages,count:1,more:false};
},showConfirmDialog:async()=>false,
 openExternalUrl:forbid('openExternalUrl'),
 onAgentWorkspaceRequest:cb=>{f.browser.requests.add(cb);return()=>f.browser.requests.delete(cb)},
 onBrowserState:cb=>{f.browser.events.add(cb);return()=>f.browser.events.delete(cb)},
 onBrowserOpenUrl:cb=>{f.browser.opens.add(cb);return()=>f.browser.opens.delete(cb)},
 browserMount:async(bounds,url,fullscreen,scope,resumeExisting)=>{
  let page=f.browser.pages.get(scope);const cold=!page;
  if(cold){page={url,instanceId:++f.browser.nextInstance,formValue:0};f.browser.pages.set(scope,page)}else if(!resumeExisting)page.url=url;
  f.browser.calls.push({op:'mount',scope,url,resumeExisting,cold,instanceId:page.instanceId});
  return{ok:true,workspaceId:scope,instanceId:page.instanceId,path:cold?'cold':'fast',url:page.url,title:'Saved page',isLoading:false};
 },
 browserSetVisible:async(visible,scope)=>{f.browser.calls.push({op:'visible',scope,visible});return true},
 browserDestroy:async scope=>{f.browser.calls.push({op:'destroy',scope});f.browser.pages.delete(scope);return true},
};
const {useSwarmStore:swarm}=await import('/stores/swarm-store.ts');const {useOpenWorkspacesStore:rows,parseRows}=await import('/stores/open-workspaces-store.ts');const {coldSwarm}=await import('/lib/swarm/history.ts');
f.swarm=swarm;f.rows=rows;f.parseRows=parseRows;
f.make=id=>({workspaceId:id,projectId:'fixture-project',name:'Saved '+id,rootPath:'D:/fixture/'+id,goal:'Last mission '+id,status:'paused',createdAt:1,goals:[],tasks:[{id:'task-'+id,title:'Retained task',status:'building',ownerAgentLabel:'Builder'}],messages:[],planEventIds:['event-'+id],agents:['Planner','Builder','Reviewer'].map((label,i)=>({id:id+'-agent-'+i,workspaceId:id,label,agentType:i===1?'codex':'claude',role:i===0?'coordinator':i===1?'builder':'reviewer',status:i===1?'done':'idle',historyKey:'history-'+id+'-'+i,archiveId:'archive-'+id+'-'+i,nativeSessionId:'native-'+id+'-'+i,historyOwner:i===1?'codex':'claude',lastSessionId:'old-terminal-'+id+'-'+i,sessionSuspended:true,createdAt:1}))});
for(const id of ['Alpha','Beta']){f.full[id]=f.make(id);f.gates[id]=new Promise(r=>f.release[id]=r)}
swarm.setState({swarms:Object.fromEntries(Object.entries(f.full).map(([id,s])=>[id,coldSwarm(s)])),hydrated:true,hydratedFor:'fixture-project',view:null,openedWorkspaceId:null});
f.stopTrace=swarm.subscribe(s=>f.transitions.push({view:s.view,id:s.openedWorkspaceId}));
rows.setState({entries:[{key:'space',kind:'terminals',name:'Existing Space',contents:['terminals'],workspaceId:'untouched-space',renamed:false}],activeKey:'space'});
f.freshId=rows.getState().createSwarmWorkspace();f.freshKey=rows.getState().activeKey;f.initialCount=rows.getState().entries.length;
localStorage.setItem('fixture-retained-draft',JSON.stringify({scope:f.freshId,goal:'Draft to preserve'}));
const {SwarmPanel}=await import('/components/panels/SwarmPanel.tsx');
f.root=createRoot(document.getElementById('root'));f.root.render(React.createElement(SwarmPanel));
// The real BrowserPanel, routing and stores run against an inert native child bridge.
f.initBrowser=async()=>{
 const{BrowserPanel}=await import('/components/browser/BrowserPanel.tsx');
 f.bs=(await import('/components/browser/browser-store.ts')).useBrowserStore;
 f.rp=(await import('/components/right-panel/right-panel-store.ts')).useRightPanelStore;
 f.routing=await import('/lib/browser/open-url.ts');f.routing.installAgentUrlWatcher();f.routing.installAgentUrlWatcher();
 const scope='row:'+rows.getState().activeKey;f.rp.getState().setWorkspace(scope);f.rp.getState().setView('editor');f.rp.getState().setCollapsed(true);
 function BrowserHost(){
  const key=rows(s=>s.activeKey),scope='row:'+key;
  const view=f.rp(s=>s.states[scope]?.view),collapsed=f.rp(s=>s.collapsed);
  React.useEffect(()=>f.rp.getState().setWorkspace(scope),[scope]);
  return view==='browser'&&!collapsed?React.createElement(BrowserPanel,{workspaceKey:scope}):null;
 }
 f.browserRoot=createRoot(document.getElementById('browser-root'));f.browserRoot.render(React.createElement(BrowserHost));
 f.emit=(id,text)=>f.browser.output.forEach(cb=>cb(id,text));f.request=value=>f.browser.requests.forEach(cb=>cb(value));
};f.ready=true;
</script></body></html>`;
function moduleStub(file,except=[]){
 const names=[...fs.readFileSync(file,'utf8').matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+(\w+)/gm)].map(m=>m[1]).filter(n=>!except.includes(n));
 return names.map(n=>`export const ${n}=${/^use[A-Z]/.test(n)?'window.__fixture.common':/^[A-Z0-9_]+$/.test(n)?JSON.stringify(n):'()=>undefined'};`).join('');
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws,call,evaluate;const checks=[],errors=[];
async function frames(){await evaluate('new Promise(r=>{let n=4;const tick=()=>--n?requestAnimationFrame(tick):r();requestAnimationFrame(tick)})')}
async function until(exp){for(let n=0;n<100;n++){if(await evaluate("Boolean("+exp+")"))return;await delay(70)}throw Error('Timeout '+exp+'; errors='+JSON.stringify(errors))}
async function check(name,exp){assert.equal(await evaluate(exp),true,name);checks.push(name);console.log('PASS '+name)}
async function clickSaved(id,main=false){await evaluate(`([...document.querySelectorAll(${JSON.stringify(main?'.svl-main':'.svl-act.is-open')})].find(e=>e.getAttribute('title')?.endsWith('Saved '+${JSON.stringify(id)})||e.getAttribute('aria-label')?.endsWith('Saved '+${JSON.stringify(id)}))).click()`);await frames()}
async function main(){
 const {createServer}=await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand','flexlayout-react']},plugins:[{name:'saved-swarm-fixture',enforce:'pre',load(id){const file=id.split('?')[0].replaceAll('\\','/');
  if(before&&file.endsWith('/panels/SwarmPanel.tsx'))return execFileSync('git',['show','HEAD:src/renderer/components/panels/SwarmPanel.tsx'],{cwd:repo,encoding:'utf8'});
  if(outputBefore&&file.endsWith('/lib/browser/open-url.ts'))return execFileSync('git',['show','HEAD:src/renderer/lib/browser/open-url.ts'],{cwd:repo,encoding:'utf8'});
  if(file.endsWith('/lib/swarm/terminal-feed.ts'))return'export const onTerminalData=cb=>{window.__fixture.browser.output.add(cb);return()=>window.__fixture.browser.output.delete(cb)};';
  if(file.endsWith('/lib/terminal-io.ts'))return'export const terminalArchiveId=id=>window.__fixture.common.getState().sessions.find(s=>s.id===id)?.archiveId;'+moduleStub(file,['terminalArchiveId']);
  if(file.endsWith('/stores/resource-store.ts'))return'export const reportResources=(id,rows)=>window.__fixture.browser.resources[id]=rows;export const useResourceStore=window.__fixture.common;';
  if(file.endsWith('/hooks/useShortcuts.ts'))return'export const matchesShortcut=()=>false;export const parseShortcut=keys=>({keys});';
  if(file.endsWith('/stores/dock-store.ts'))return'export const useDockStore=window.__fixture.dock;';
  if(file.includes('/stores/')&&file.endsWith('.ts')&&!['open-workspaces-store.ts','swarm-store.ts','stage-store.ts','sidebar-rows.ts'].some(name=>file.endsWith('/'+name)))return moduleStub(file);
  if(file.endsWith('/lib/swarm/controller.ts'))return'export const swarmController={start:async()=>{},attach:async(id,options)=>window.__fixture.attaches.push({id,options}),isAttached:()=>false,createSwarm:async()=>{window.__fixture.forbidden.push("createSwarm");throw Error("Forbidden")}};';
  if(file.endsWith('/swarm/SwarmView.tsx'))return`import React from 'react';export function SwarmView({swarm}){window.__fixture.boards.push(structuredClone(swarm));return React.createElement('section',{'data-saved-board':swarm.workspaceId},React.createElement('h1',{},swarm.name),React.createElement('p',{},swarm.goal),...swarm.agents.map(a=>React.createElement('div',{key:a.id,'data-agent':a.id},a.label+' '+a.historyKey+' '+a.archiveId)),...swarm.messages.map(m=>React.createElement('p',{key:m.id},m.content)));}`;
  if(file.endsWith('/swarm/SwarmWizard.tsx'))return`import React from 'react';export function SwarmWizard(){React.useEffect(()=>{window.__fixture.wizardMounts++},[]);return React.createElement('div',{'data-mission':true},'Mission');}`;
  if(file.endsWith('/swarm/SwarmChoiceDialog.tsx'))return'export const SwarmChoiceDialog=()=>null;';
  if(file.endsWith('/swarm/SwarmLaunchScreen.tsx'))return'export const SwarmLaunchScreen=()=>null;';
 },configureServer(v){v.middlewares.use(async(req,res,next)=>{if(req.url!=='/__saved.html')return next();res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html))})}}]});await server.listen();
 const profile=path.join(artifact,'chrome');browser=spawn(process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync),['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;for(let n=0;n<100;n++){try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(100)}assert.ok(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let seq=0;const pending=new Map();
 ws.onmessage=e=>{const p=JSON.parse(e.data);if(p.id){const job=pending.get(p.id);if(!job)return;pending.delete(p.id);clearTimeout(job.timer);p.error?job.j(Error(p.error.message)):job.r(p.result)}else if(p.method==='Runtime.exceptionThrown')errors.push(p.params.exceptionDetails);else if(p.method==='Fetch.requestPaused'){if(p.params.request.url.startsWith('https://icons.duckduckgo.com/')){void call('Fetch.fulfillRequest',{requestId:p.params.requestId,responseCode:204});return}const allowed=/^(https?:\/\/(localhost|127\.0\.0\.1)(:|\/)|data:|blob:)/.test(p.params.request.url);void call(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:p.params.requestId,...(allowed?{}:{errorReason:'BlockedByClient'})});if(!allowed)errors.push('Blocked external request '+p.params.request.url)}};
 call=(method,params={})=>new Promise((r,j)=>{const id=++seq,timer=setTimeout(()=>j(Error('CDP timeout '+method)),15000);pending.set(id,{r,j,timer});ws.send(JSON.stringify({id,method,params}))});evaluate=async expression=>{const v=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result?.value};
 await call('Runtime.enable');await call('Page.enable');await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});await call('Page.navigate',{url:server.resolvedUrls.local[0]+'__saved.html'});await until('!!window.__fixture?.ready');await until('document.querySelectorAll(".svl-row").length===2');
 await check('fresh scoped context offers actual saved rows without opening an agent','__fixture.attaches.length===0&&__fixture.reads.length===0&&__fixture.wizardMounts===0');
 await evaluate('__fixture.swarm.setState({openedWorkspaceId:"Alpha",view:"chooser"})');await frames();
 await check('last-selected saved record without an open owner shows Open and no open tag',`(()=>{const button=document.querySelector('[title="Open Saved Alpha"]');return button?.textContent==="Open"&&!button.closest(".svl-row").querySelector(".svl-tag")&&__fixture.swarm.getState().openedWorkspaceId==="Alpha"})()`);
 await clickSaved('Alpha');
 await check('saved Open rebinds the current workspace before deferred history resolves','__fixture.rows.getState().entries.find(e=>e.key===__fixture.rows.getState().activeKey).swarmWorkspaceId==="Alpha"&&__fixture.rows.getState().activeKey===__fixture.freshKey&&__fixture.rows.getState().entries.length===__fixture.initialCount&&__fixture.swarm.getState().view!=="wizard"&&__fixture.attaches.length===0');
 await evaluate('__fixture.release.Alpha()');await until('document.querySelector("[data-saved-board=Alpha]")');await frames();
 await check('real durable history load reaches saved board rather than Mission','__fixture.swarm.getState().view==="swarm"&&__fixture.swarm.getState().openedWorkspaceId==="Alpha"&&__fixture.wizardMounts===0&&__fixture.reads.some(r=>r.op==="load"&&r.workspaceId==="Alpha")&&__fixture.reads.some(r=>r.op==="messages"&&r.workspaceId==="Alpha")');
 await check('last mission, tasks, full roster and every terminal continuation identity survive','(()=>{const s=__fixture.boards.at(-1),saved=__fixture.full.Alpha;return s.goal===saved.goal&&s.status===saved.status&&JSON.stringify(s.tasks)===JSON.stringify(saved.tasks)&&JSON.stringify(s.agents)===JSON.stringify(saved.agents)&&s.messages[0].content==="Saved handoff Alpha"&&document.querySelectorAll("[data-agent]").length===3})()');
 await check('controller receives only saved ID and resumeSessions, no fresh create','__fixture.attaches.every(a=>a.id==="Alpha"&&a.options.resumeSessions===true)&&__fixture.attaches.length>0&&__fixture.forbidden.length===0');
 await evaluate('__fixture.alphaKey=__fixture.rows.getState().activeKey;__fixture.count=__fixture.rows.getState().entries.length;__fixture.swarm.getState().showChooser()');await until('document.querySelectorAll(".svl-row").length===2');
 await check('an actually owned saved Swarm still offers Go to it and an open tag',`(()=>{const button=document.querySelector('[title="Go to Saved Alpha"]');return button?.textContent==="Go to it"&&button.closest('.svl-row').querySelector('.svl-tag')?.textContent==="open"})()`);
 await clickSaved('Alpha',true);await until('document.querySelector("[data-saved-board=Alpha]")');
 await check('clicking saved row reuses the same workspace without duplicate rows or lost draft','__fixture.rows.getState().activeKey===__fixture.alphaKey&&__fixture.rows.getState().entries.length===__fixture.count&&__fixture.rows.getState().entries.filter(e=>e.swarmWorkspaceId==="Alpha").length===1&&__fixture.rows.getState().entries.some(e=>e.key===__fixture.freshKey)&&JSON.parse(localStorage.getItem("fixture-retained-draft")).goal==="Draft to preserve"');
 await evaluate('__fixture.swarm.getState().showChooser()');await until('document.querySelectorAll(".svl-row").length===2');await clickSaved('Alpha');await until('document.querySelector("[data-saved-board=Alpha]")');
 await check('Go to it from already active owner leaves chooser and restores the board','__fixture.rows.getState().activeKey===__fixture.alphaKey&&__fixture.rows.getState().entries.length===__fixture.count&&__fixture.swarm.getState().view==="swarm"');
 await evaluate('__fixture.rows.getState().createSwarmWorkspace();__fixture.betaChooserKey=__fixture.rows.getState().activeKey;__fixture.betaCount=__fixture.rows.getState().entries.length');await until('document.querySelectorAll(".svl-row").length===2');await clickSaved('Beta');
 await check('second chooser reuses its current row while the first saved workspace stays unchanged','__fixture.rows.getState().entries.find(e=>e.key===__fixture.rows.getState().activeKey).swarmWorkspaceId==="Beta"&&__fixture.rows.getState().activeKey===__fixture.betaChooserKey&&__fixture.rows.getState().entries.length===__fixture.betaCount&&__fixture.rows.getState().entries.some(e=>e.key===__fixture.alphaKey&&e.swarmWorkspaceId==="Alpha")');
 await evaluate('__fixture.betaKey=__fixture.rows.getState().activeKey;__fixture.rows.getState().activate(__fixture.alphaKey)');await until('document.querySelector("[data-saved-board=Alpha]")');await evaluate('__fixture.release.Beta()');await frames();
 await check('late history completion cannot replace a subsequently selected Swarm','__fixture.rows.getState().activeKey===__fixture.alphaKey&&__fixture.swarm.getState().openedWorkspaceId==="Alpha"&&!!document.querySelector("[data-saved-board=Alpha]")&&!__fixture.attaches.some(a=>a.id==="Beta")');
 await evaluate('__fixture.rows.getState().activate(__fixture.betaKey)');await until('document.querySelector("[data-saved-board=Beta]")');
 await check('reselecting loaded saved Swarm resumes exact saved roster without new mission','JSON.stringify(__fixture.boards.at(-1).agents)===JSON.stringify(__fixture.full.Beta.agents)&&__fixture.swarm.getState().openedWorkspaceId==="Beta"&&__fixture.wizardMounts===0');
 await check('saved row ownership survives export and parse for reload','(()=>{const v=__fixture.parseRows(__fixture.rows.getState().exportRows());return v.entries.filter(e=>e.swarmWorkspaceId==="Alpha").length===1&&v.entries.filter(e=>e.swarmWorkspaceId==="Beta").length===1&&v.activeKey===__fixture.betaKey})()');
 await check('all fixture history I/O is read only and existing Space/terminal untouched','__fixture.reads.every(r=>["load","messages"].includes(r.op)&&r.projectId==="fixture-project"&&["Alpha","Beta"].includes(r.workspaceId))&&__fixture.common.getState().currentWorkspaceId==="untouched-space"&&__fixture.common.getState().sessions[0].id==="untouched-terminal"&&__fixture.forbidden.length===0');
 await evaluate(`__fixture.initBrowser()`);await frames();
 await evaluate(String.raw`(()=>{const f=__fixture,a=f.swarm.getState().swarms.Beta.agents[1];f.swarm.setState(s=>({swarms:{...s.swarms,Beta:{...s.swarms.Beta,agents:s.swarms.Beta.agents.map(x=>x.id===a.id?{...x,sessionId:'live-beta',status:'idle'}:x)}}}));f.common.setState(s=>({sessions:[...s.sessions,{id:'live-beta',type:'agent',cliId:'codex',name:'Builder',workspaceId:'Beta',archiveId:a.archiveId,historyKey:a.historyKey,isActive:true,createdAt:2}]}));f.browserSnapshot=JSON.stringify({tabs:f.bs.getState().tabs,panels:f.rp.getState().states});f.emit('live-beta','Tip: visit https://chatgpt.com/codex?app-landing-page=true\n');f.emit('live-beta','Local: http://localhost:5173');f.emit('live-beta','/\n');})()`);await frames();
 await check('saved Codex launch tips and split terminal URLs cannot open tabs, select Browser or mount a child',`(()=>{const f=__fixture;return JSON.stringify({tabs:f.bs.getState().tabs,panels:f.rp.getState().states})===f.browserSnapshot&&f.browser.calls.length===0&&f.browser.toasts.length===0&&f.browser.output.size===0&&f.browser.requests.size===1&&f.rows.getState().activeKey===f.betaKey})()`);
 await evaluate(`__fixture.request({action:'browser',from:'live-beta',fromArchiveId:'archive-Beta-1',url:'https://saved-beta.example/page'})`);
 await until(`__fixture.bs.getState().status==='mounted'&&__fixture.browser.pages.get('row:'+__fixture.betaKey)?.url==='https://saved-beta.example/page'`);
 await check('authenticated explicit request opens the saved owner through real BrowserPanel',`__fixture.rp.getState().current().view==='browser'&&__fixture.bs.getState().tabs.length===1&&__fixture.browser.calls.filter(c=>c.op==='mount'&&c.cold).length===1&&__fixture.browser.pages.size===1&&document.querySelectorAll('.sb-root').length===1&&__fixture.forbidden.length===0`);
 await evaluate(`__fixture.betaTabs=__fixture.bs.getState().tabs.map(t=>t.id);__fixture.betaInstance=__fixture.browser.pages.get('row:'+__fixture.betaKey).instanceId;__fixture.browser.pages.get('row:'+__fixture.betaKey).formValue=17;__fixture.rows.getState().activate(__fixture.alphaKey)`);
 await until(`document.querySelector('[data-saved-board=Alpha]')&&__fixture.bs.getState().workspaceId==='row:'+__fixture.alphaKey`);await frames();
 await check('leaving saved Browser hides its native child without destroying or creating another one',`__fixture.browser.calls.some(c=>c.op==='visible'&&!c.visible&&c.scope==='row:'+__fixture.betaKey)&&!__fixture.browser.calls.some(c=>c.op==='destroy')&&__fixture.browser.pages.size===1`);
 for(let attempt=0;attempt<3;attempt++){
  await evaluate(`__fixture.swarm.getState().showChooser()`);await until('document.querySelectorAll(".svl-row").length===2');await clickSaved('Beta');
  await until(`document.querySelector('[data-saved-board=Beta]')&&__fixture.bs.getState().workspaceId==='row:'+__fixture.betaKey&&__fixture.bs.getState().status==='mounted'`);await frames();
  await check('saved chooser re-entry '+(attempt+1)+' preserves one child and exact logical tabs',`(()=>{const f=__fixture,p=f.browser.pages.get('row:'+f.betaKey);return p?.instanceId===f.betaInstance&&p.formValue===17&&f.browser.pages.size===1&&f.browser.calls.filter(c=>c.op==='mount'&&c.cold).length===1&&f.browser.calls.filter(c=>c.op==='mount').at(-1).resumeExisting===true&&JSON.stringify(f.bs.getState().tabs.map(t=>t.id))===JSON.stringify(f.betaTabs)&&document.querySelectorAll('.sb-root').length===1&&f.rows.getState().entries.filter(e=>e.swarmWorkspaceId==='Beta').length===1})()`);
  if(attempt<2){await evaluate(`__fixture.rows.getState().activate(__fixture.alphaKey)`);await until(`document.querySelector('[data-saved-board=Alpha]')`);await frames();}
 }
 await evaluate(`__fixture.bs.getState().newTab('about:blank',true);__fixture.bs.getState().newTab('about:blank',true);__fixture.intentionalTabs=__fixture.bs.getState().tabs.map(t=>t.id);__fixture.rows.getState().activate(__fixture.alphaKey)`);await until(`document.querySelector('[data-saved-board=Alpha]')`);await frames();
 await evaluate(`__fixture.rows.getState().activate(__fixture.betaKey)`);await until(`document.querySelector('[data-saved-board=Beta]')&&__fixture.bs.getState().workspaceId==='row:'+__fixture.betaKey`);await frames();
 await check('intentional multiple blank tabs survive saved workspace re-entry without automatic tabs',`__fixture.bs.getState().tabs.length===3&&__fixture.bs.getState().tabs.filter(t=>t.url==='about:blank').length===2&&JSON.stringify(__fixture.bs.getState().tabs.map(t=>t.id))===JSON.stringify(__fixture.intentionalTabs)&&__fixture.browser.pages.size===1`);
 await evaluate(`__fixture.bs.getState().activateTab(__fixture.betaTabs[0])`);
 await until(`__fixture.bs.getState().status==='mounted'`);
 await evaluate(String.raw`__fixture.browserAfter=JSON.stringify({tabs:__fixture.bs.getState().tabs,calls:__fixture.browser.calls});__fixture.emit('live-beta','Opening browser https://unrequested.example/\n');__fixture.request({action:'browser',from:'live-beta',fromArchiveId:'old-generation',url:'https://stale.example/'})`);await frames();
 await check('later output and stale explicit request cannot navigate retained saved page',`JSON.stringify({tabs:__fixture.bs.getState().tabs,calls:__fixture.browser.calls})===__fixture.browserAfter&&__fixture.browser.pages.get('row:'+__fixture.betaKey).url==='https://saved-beta.example/page'`);
 await evaluate(`__fixture.browserRoot.unmount()`);await frames();
 await evaluate('__fixture.rows.getState().createSwarmWorkspace();__fixture.swarm.setState({openedWorkspaceId:"Alpha",view:"chooser"})');await until('document.querySelectorAll(".svl-row").length===2');
 await check('another chooser identifies an existing saved owner without calling it on screen',`document.querySelector('[title="Go to Saved Alpha"]')?.closest('.svl-row').querySelector('.svl-tag')?.textContent==='open'`);
 await evaluate('__fixture.rows.setState({entries:__fixture.rows.getState().entries.filter(e=>e.key!==__fixture.alphaKey)})');
 await until(`!!document.querySelector('[title="Open Saved Alpha"]')`);
 await check('removing an owning row immediately changes its saved record back to Open',`(()=>{const button=document.querySelector('[title="Open Saved Alpha"]');return button?.textContent==='Open'&&!button.closest('.svl-row').querySelector('.svl-tag')&&!!document.querySelector('[title="Go to Saved Beta"]')&&__fixture.swarm.getState().openedWorkspaceId==='Alpha'&&__fixture.forbidden.length===0})()`);
 assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e);process.exitCode=1;errors.push(String(e))}).finally(async()=>{if(call)try{await call('Browser.close')}catch{}if(ws)ws.close();if(browser){for(let n=0;n<30&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors,before,outputBefore},null,2));console.log(JSON.stringify({checks:checks.length,errors,artifact,before,outputBefore}))});
