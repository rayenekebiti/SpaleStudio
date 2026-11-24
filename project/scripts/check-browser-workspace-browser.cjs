const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-browser-scopes-'));
const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
const delay=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,client;const result={checks:[],errors:[],artifact};
const agentMode=process.argv.includes('--agent-open');
const reviewedMode=process.argv.includes('--reviewed-restore');
const z=`import{create}from'zustand';`;
const stubs={
 '/stores/swarm-store.ts':z+`export const useSwarmStore=create(()=>({swarms:{}}));`,
 '/stores/project-store.ts':z+`export const useProjectStore=create(()=>({currentProject:{metadata:{id:'project'}}}));`,
 '/lib/terminal-io.ts':`export const terminalArchiveId=id=>window.__fixture.terminals?.getState().sessions.find(s=>s.id===id)?.archiveId;`,
 '/lib/swarm/terminal-feed.ts':`export const onTerminalData=cb=>()=>{};`,
 '/stores/open-workspaces-store.ts':z+`export const useOpenWorkspacesStore=create(()=>({activeKey:'A',entries:[{key:'A',workspaceId:'saved-A',contents:['terminals']},{key:'B',workspaceId:'saved-B',contents:['terminals']}]}));`,
 '/stores/enhanced-workspace-store.ts':z+`export const useEnhancedWorkspaceStore=create(()=>({currentWorkspaceId:'saved-A'}));`,
 '/stores/dock-store.ts':z+`export const useDockStore=create(()=>({_version:0}));`,
 '/stores/file-explorer-store.ts':z+`export const useFileExplorerStore=create(()=>({rootPath:null}));`,
 '/stores/terminal-store.ts':z+`export const useTerminalStore=create(()=>({sessions:[],activeId:null}));`,
 '/stores/settings-store.ts':z+`export const useSettingsStore=create(()=>({settings:{shortcuts:[],browserTarget:'system'}}));`,
 '/stores/toast-store.ts':z+`export const useToastStore=create(()=>({addToast:(...args)=>window.__fixture.toasts.push(args)}));`,
 '/stores/resource-store.ts':`export const reportResources=(id,rows)=>window.__fixture.resources[id]=rows;`,
 '/hooks/useShortcuts.ts':`export const matchesShortcut=()=>false;export const parseShortcut=keys=>({keys});`,
};
const html=`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#root{background:#111;color:white}.stage{position:fixed;inset:40px 0 0 315px;display:flex}.dock-placeholder{flex:1;background:#171717}.right-panel{width:480px;display:flex;flex-direction:column;border-left:1px solid #333}.rp-tabs{height:42px;flex:none;padding:10px;box-sizing:border-box}.rp-view{flex:1;min-height:0;position:relative}.sb-root{width:100%}</style></head><body><div id="root"></div><script type="module">
import React from'react';import{createRoot}from'react-dom/client';import'/styles/tokens.css';import'/styles/themes.css';import'/styles/global.css';
const f=window.__fixture={calls:[],toasts:[],resources:{},events:new Set(),opens:new Set(),pages:new Map(),pending:[],hold:null,active:true};
localStorage.setItem('spale.browser.tabs.saved-A',JSON.stringify({tabs:[{id:'legacy-A',url:'https://a.example/',title:'Page A'}],activeTabId:'legacy-A'}));
window.spalestudio={
 openExternalUrl:async url=>{f.calls.push({op:'external',url})},onAgentWorkspaceRequest:cb=>()=>{},
 onBrowserState:cb=>{f.events.add(cb);return()=>f.events.delete(cb)},onBrowserOpenUrl:cb=>{f.opens.add(cb);return()=>f.opens.delete(cb)},
 browserMount:async(bounds,url,fullscreen,scope,resumeExisting)=>{f.calls.push({op:'mount',bounds,url,fullscreen,scope,resumeExisting});let page=f.pages.get(scope);const cold=!page;if(!page){page={url,title:'Page '+scope,formValue:0,instanceId:f.pages.size+101};f.pages.set(scope,page)}else if(!resumeExisting)page.url=url;const reply={ok:true,workspaceId:scope,instanceId:page.instanceId,path:cold?'cold':'fast',url:page.url,title:page.title,isLoading:false};if(f.hold===scope)await new Promise(resolve=>f.pending.push(resolve));return reply;},
 browserSetVisible:async(visible,scope)=>{f.calls.push({op:'visible',visible,scope});return true},
 browserDestroy:async scope=>{f.calls.push({op:'destroy',scope});f.pages.delete(scope);return true},
 browserGoBack:async scope=>{f.calls.push({op:'back',scope});return true},browserGoForward:async scope=>{f.calls.push({op:'forward',scope});return true},
 browserReload:async scope=>{f.calls.push({op:'reload',scope});return true},browserStop:async scope=>{f.calls.push({op:'stop',scope});return true},
 browserCaptureToFile:async(dir,scope)=>{f.calls.push({op:'capture',dir,scope});return{ok:false,error:'fixture'}},
};
const{BrowserPanel}=await import('/components/browser/BrowserPanel.tsx');const{useBrowserStore,installReviewedBrowser,openReviewedBrowser,captureReviewedBrowser}=await import('/components/browser/browser-store.ts');
const{useOpenWorkspacesStore}=await import('/stores/open-workspaces-store.ts');const{useEnhancedWorkspaceStore}=await import('/stores/enhanced-workspace-store.ts');
f.bs=useBrowserStore;f.ow=useOpenWorkspacesStore;f.ws=useEnhancedWorkspaceStore;
f.installReviewedBrowser=installReviewedBrowser;f.openReviewedBrowser=openReviewedBrowser;f.captureReviewedBrowser=captureReviewedBrowser;
f.routing=await import('/lib/browser/open-url.ts');f.terminals=(await import('/stores/terminal-store.ts')).useTerminalStore;f.swarm=(await import('/stores/swarm-store.ts')).useSwarmStore;f.rp=(await import('/components/right-panel/right-panel-store.ts')).useRightPanelStore;
f.root=createRoot(document.getElementById('root'));f.render=()=>f.root.render(React.createElement('div',{className:'stage'},React.createElement('div',{className:'dock-placeholder'},'Workspace'),React.createElement('aside',{className:'right-panel'},React.createElement('div',{className:'rp-tabs'},'Browser / Editor / Git / Skills'),React.createElement('div',{className:'rp-view'},React.createElement(BrowserPanel,{workspaceKey:f.workspaceOverride||'row:'+f.ow.getState().activeKey,active:f.active})))));
f.select=key=>{const row=f.ow.getState().entries.find(x=>x.key===key);f.ws.setState({currentWorkspaceId:row?.workspaceId||null});f.ow.setState({activeKey:key});f.render()};
f.close=key=>{f.ow.setState(s=>({entries:s.entries.filter(x=>x.key!==key),activeKey:s.activeKey===key?'A':s.activeKey}));f.render()};
f.emit=state=>{for(const cb of f.events)cb(state)};f.render();
</script></body></html>`;
async function connect(t){const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let seq=0;const calls=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=calls.get(m.id);calls.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')result.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;calls.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});return{call,close:()=>ws.close(),eval:async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}}}
async function until(exp,label){for(let n=0;n<100;n++){if(await client.eval(exp))return;await delay(60)}throw Error('Timeout '+label)}
async function check(name,exp){assert.equal(await client.eval(exp),true,name);result.checks.push(name);console.log('PASS '+name)}

async function runAgentOpen(){
 await client.eval('__fixture.terminals.setState({sessions:[{id:"agent-a",type:"agent",name:"A",cliId:"claude",workspaceId:"saved-A",archiveId:"archive-A",isActive:true,createdAt:1},{id:"agent-b",type:"agent",name:"B",cliId:"codex",workspaceId:"saved-B",archiveId:"archive-B",isActive:true,createdAt:2,background:true,workspaceParked:true}]});__fixture.rp.getState().setWorkspace("row:A");__fixture.routing.openAgentBrowser("agent-a","https://agent-a.example/","archive-A")');
 await until('__fixture.pages.get("row:A")?.url==="https://agent-a.example/"','active agent URL rendered');
 await check('active agent opens real Browser/native owned page despite system preference','__fixture.bs.getState().activeTab().url==="https://agent-a.example/"&&__fixture.rp.getState().current().view==="browser"&&!__fixture.calls.some(c=>c.op==="external")');
 await client.eval('__fixture.select("B");__fixture.bs.getState().newTab("https://old-b.example/",true)');await until('__fixture.pages.get("row:B")?.url==="https://old-b.example/"&&__fixture.bs.getState().status==="mounted"','old B page');
 await client.eval('__fixture.select("A")');await until('__fixture.bs.getState().workspaceId==="row:A"&&__fixture.bs.getState().status==="mounted"','A resumed');
 await client.eval('__fixture.rp.getState().setWorkspace("row:A");__fixture.rp.getState().setView("editor");__fixture.beforeAgentMounts=__fixture.calls.filter(c=>c.op==="mount").length;__fixture.routing.openAgentBrowser("agent-b","https://new-b.example/","archive-B")');await delay(120);
 await check('background agent queues its own tab without switching current owner or native page','__fixture.ow.getState().activeKey==="A"&&__fixture.bs.getState().workspaceId==="row:A"&&__fixture.rp.getState().current().view==="editor"&&__fixture.pages.get("row:B").url==="https://old-b.example/"&&__fixture.calls.filter(c=>c.op==="mount").length===__fixture.beforeAgentMounts');
 await client.eval('__fixture.select("B")');await until('__fixture.pages.get("row:B")?.url==="https://new-b.example/"&&__fixture.bs.getState().status==="mounted"','queued B URL replaces retained native page');
 await check('return to owner honors explicit queued URL rather than restoring old native page','__fixture.bs.getState().activeTab().url==="https://new-b.example/"&&__fixture.calls.filter(c=>c.op==="mount"&&c.scope==="row:B").at(-1).resumeExisting===false');
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"S",kind:"swarm",contents:["swarm"],swarmWorkspaceId:"swarm-S"}]}));__fixture.swarm.setState({swarms:{"swarm-S":{workspaceId:"swarm-S",projectId:"project",agents:[{id:"worker",label:"Worker",sessionId:"agent-s",agentType:"opencode",historyKey:"history-S",archiveId:"archive-S"}]}}});__fixture.terminals.setState(s=>({sessions:[...s.sessions,{id:"agent-s",type:"terminal",name:"Worker",cliId:"opencode",workspaceId:"swarm-S",archiveId:"archive-S",historyKey:"history-S",isActive:true,background:true,createdAt:3}]}));__fixture.routing.openAgentBrowser("agent-s","https://swarm.example/","archive-S")');
 await check('Swarm background request leaves the selected Space intact','__fixture.ow.getState().activeKey==="B"&&__fixture.bs.getState().workspaceId==="row:B"&&__fixture.rp.getState().states["row:S"].openViews.includes("browser")');
 await client.eval('__fixture.select("S")');await until('__fixture.pages.get("row:S")?.url==="https://swarm.example/"&&__fixture.bs.getState().status==="mounted"','owned Swarm page');
 await check('Swarm request mounts only its exact Browser child and no external browser','__fixture.bs.getState().activeTab().url==="https://swarm.example/"&&!__fixture.calls.some(c=>c.op==="external")');
 await client.eval('__fixture.routing.openAgentBrowser("agent-s","https://stale.example/","old-archive")');await delay(70);await check('old native generation cannot change current page','__fixture.pages.get("row:S").url==="https://swarm.example/"');
 const shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'agent-owned-browser.png'),Buffer.from(shot.data,'base64'));
 await client.eval('__fixture.root.unmount()');assert.deepEqual(result.errors,[]);
}

async function main(){
 const{createServer}=await import('vite');server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'warn',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'browser-fixture',enforce:'pre',transform(code,id){const p=id.split('?')[0].replaceAll('\\','/');for(const[k,v]of Object.entries(stubs))if(p.endsWith(k))return v;},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!='/__browser.html')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html))})}}]});await server.listen();
 const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=1400,900','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});const pf=path.join(profile,'DevToolsActivePort');for(let n=0;n<100&&!fs.existsSync(pf);n++)await delay(100);const port=fs.readFileSync(pf,'utf8').split('\n')[0],targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();client=await connect(targets.find(t=>t.type==='page'));await client.call('Runtime.enable');await client.call('Page.enable');await client.call('Network.enable');await client.call('Network.setBlockedURLs',{urls:['https://*']});await client.call('Page.navigate',{url:'http://127.0.0.1:'+server.httpServer.address().port+'/__browser.html'});
 await until('window.__fixture?.calls.some(c=>c.op==="mount"&&c.scope==="row:A")&&__fixture.bs.getState().status==="mounted"','A mounted');
 if(agentMode){await runAgentOpen();result.pass=true;return;}
 if(reviewedMode){
  await client.eval(`__fixture.installReviewedBrowser('receipt','reviewed-space',{tabs:[{id:'frozen',url:'https://reviewed.example/path?token=private',title:'Frozen'}],activeTabId:'frozen'});localStorage.setItem('spale.browser.saved-workspace-tabs.reviewed-space',JSON.stringify({tabs:[{id:'injected',url:'https://unreviewed.example/'}],activeTabId:'injected'}));__fixture.calls=[];__fixture.ow.setState(s=>({entries:[...s.entries,{key:'reviewed-row',workspaceId:'reviewed-space',contents:['terminals']}]}));__fixture.select('reviewed-row');`);await delay(200);
  await check('restored Browser mounts no native page and fetches no favicon','!__fixture.calls.some(c=>c.op==="mount")&&!document.querySelector("img")&&document.body.textContent.includes("Saved tabs are held")');
  await check('held hydration uses exact reviewed tabs rather than changed durable cache','__fixture.bs.getState().tabs[0].id==="frozen"&&__fixture.bs.getState().tabs[0].url==="https://reviewed.example/path?token=private"&&!__fixture.bs.getState().tabs[0].pendingUrl');
  await check('wrong receipt cannot release frozen Browser','(()=>{try{__fixture.openReviewedBrowser("other","reviewed-space","frozen");return false}catch{return true}})()');
  await client.eval('__fixture.openReviewedBrowser("receipt","reviewed-space","frozen")');await until('__fixture.pages.get("row:reviewed-row")?.url==="https://reviewed.example/path?token=private"','reviewed exact destination mounted');
  await check('explicit release navigates exact frozen private URL and ignores mutable cache','__fixture.calls.filter(c=>c.op==="mount").every(c=>c.url==="https://reviewed.example/path?token=private")');
  await check('already-consumed Browser release cannot overwrite a live tab','(()=>{try{__fixture.openReviewedBrowser("receipt","reviewed-space","frozen");return false}catch{return true}})()');
  await client.eval('__fixture.root.unmount()');assert.deepEqual(result.errors,[]);result.pass=true;return;
 }
 await check('legacy saved tabs migrate once without deleting their original metadata','__fixture.bs.getState().tabs[0].id==="legacy-A"&&JSON.parse(localStorage.getItem("spale.browser.tabs.saved-A")).tabs.length===1');
 await check('native mount is scoped and preserves existing page on renderer entry','__fixture.calls.filter(c=>c.op==="mount")[0].resumeExisting===true&&__fixture.calls.every(c=>c.scope?.startsWith("row:"))');
 await client.eval('__fixture.pages.get("row:A").formValue=17;__fixture.select("B");true');await delay(60);await client.eval('__fixture.bs.getState().newTab("https://b.example/",true);true');
 await until('__fixture.calls.some(c=>c.op==="mount"&&c.scope==="row:B")&&__fixture.bs.getState().status==="mounted"','B mounted');
 await check('switch hides A and creates B without destroying A','__fixture.calls.some(c=>c.op==="visible"&&c.scope==="row:A"&&!c.visible)&&!__fixture.calls.some(c=>c.op==="destroy"&&c.scope==="row:A")&&__fixture.pages.size===2');
 await client.eval('__fixture.emit({workspaceId:"row:A",url:"https://late-a.example/",title:"Late A"});__fixture.emit({url:"https://unscoped.example/",title:"Unscoped"});__fixture.emit({workspaceId:"row:B",instanceId:999,url:"https://retired-instance.example/",title:"Retired"});true');await delay(40);
 await check('late other-owner, retired-instance and unscoped events cannot rewrite B','__fixture.bs.getState().tabs[0].url==="https://b.example/"');
 await client.eval('__fixture.select("A");true');await until('__fixture.bs.getState().workspaceId==="row:A"&&__fixture.bs.getState().status==="mounted"','return A');await delay(100);
 await check('return resumes A page and input state with a scoped fast mount','__fixture.pages.get("row:A").formValue===17&&__fixture.calls.filter(c=>c.op==="mount"&&c.scope==="row:A").at(-1).resumeExisting===true&&__fixture.bs.getState().tabs[0].id==="legacy-A"');
 await client.eval('document.querySelector(".right-panel").style.width="620px";true');await delay(160);
 await check('resize refits native content below both visible toolbars','(()=>{const r=document.querySelector(".sb-slot").getBoundingClientRect(),b=__fixture.calls.filter(c=>c.op==="mount"&&c.scope==="row:A").at(-1).bounds;return Math.abs(b.x-r.x)<=1&&Math.abs(b.y-r.y)<=1&&Math.abs(b.width-r.width)<=1&&Math.abs(b.height-r.height)<=1&&b.y>=120&&getComputedStyle(document.querySelector(".sb-toolbar")).visibility==="visible"})()');
 for(const [label,set,clear]of [['hidden ancestor','document.querySelector(".right-panel").hidden=true','document.querySelector(".right-panel").hidden=false'],['inert ancestor','document.querySelector(".right-panel").inert=true','document.querySelector(".right-panel").inert=false'],['transparent ancestor','document.querySelector(".right-panel").style.opacity="0"','document.querySelector(".right-panel").style.opacity="1"']]){
  await client.eval('__fixture.calls=[];'+set+';true');await delay(130);await check(label+' hides native page','__fixture.calls.some(c=>c.op==="visible"&&!c.visible&&c.scope==="row:A")&&!__fixture.calls.some(c=>c.op==="mount")');await client.eval(clear+';true');await delay(130);
 }
 await client.eval('__fixture.calls=[];__fixture.active=false;__fixture.render();true');await delay(130);
 await check('inactive Browser view cannot leave a native child over another tool','__fixture.calls.some(c=>c.op==="visible"&&!c.visible&&c.scope==="row:A")&&!__fixture.calls.some(c=>c.op==="mount")');
 await client.eval('__fixture.active=true;__fixture.render();true');await delay(120);await client.eval('__fixture.calls=[];__fixture.close("B");true');await delay(80);
 await check('closing hidden workspace destroys only its browser and clears its resource owner','__fixture.calls.filter(c=>c.op==="destroy").length===1&&__fixture.calls.find(c=>c.op==="destroy").scope==="row:B"&&__fixture.pages.get("row:A").formValue===17&&__fixture.resources["browser:row:B"].length===0');
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"C",workspaceId:"saved-C",contents:["terminals"]}]}));__fixture.hold="row:C";__fixture.select("C");true');await delay(50);await client.eval('__fixture.bs.getState().newTab("https://c.example/",true);true');await until('__fixture.pending.length===1','C pending');
 await client.eval('__fixture.close("C");__fixture.pending.shift()();true');await delay(160);
 await check('closed pending owner cannot replace selected workspace on late mount reply','__fixture.bs.getState().workspaceId==="row:A"&&__fixture.bs.getState().tabs[0].url==="https://a.example/"&&__fixture.calls.some(c=>c.op==="destroy"&&c.scope==="row:C")');
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"D",workspaceId:"saved-D",contents:["terminals"]}]}));__fixture.hold="row:D";__fixture.select("D");true');await delay(50);await client.eval('__fixture.bs.getState().newTab("https://d.example/",true);true');await until('__fixture.pending.length===1','D pending');
 await client.eval('const id=__fixture.pages.get("row:D").instanceId;__fixture.emit({workspaceId:"row:D",instanceId:999,url:"https://retired.example/"});__fixture.emit({workspaceId:"row:D",instanceId:id,url:"https://redirect-d.example/",title:"Redirected D",isLoading:false});true');
 await check('pre-mount events wait for the native instance acknowledgement','__fixture.bs.getState().tabs[0].url==="https://d.example/"');
 await client.eval('__fixture.hold=null;__fixture.pending.shift()();true');await until('__fixture.bs.getState().tabs[0].url==="https://redirect-d.example/"','early redirect applied');
 await check('matching pre-mount redirect and loading state survive a stale cold reply','__fixture.bs.getState().tabs[0].title==="Redirected D"&&!__fixture.bs.getState().tabs[0].isLoading');
 await client.eval('for(const cb of __fixture.opens)cb({workspaceId:"row:D",instanceId:999,url:"https://retired-open.example/"});true');await delay(30);
 await check('retired instance cannot open a tab in a new native owner','__fixture.bs.getState().tabs.length===1');
 await client.eval('__fixture.close("D");__fixture.ow.setState(s=>({entries:[...s.entries,{key:"E",workspaceId:"saved-E",contents:["terminals"]}]}));__fixture.hold="row:E";__fixture.select("E");true');await delay(50);await client.eval('__fixture.bs.getState().newTab("https://first-e.example/",true);true');await until('__fixture.pending.length===1','E pending');
 await client.eval('__fixture.bs.getState().newTab("https://second-e.example/",true);true');await delay(40);await client.eval('__fixture.hold=null;__fixture.pending.shift()();true');
 await until('__fixture.pages.get("row:E").url==="https://second-e.example/"','pending tab switch navigates');
 await check('switching logical tab during cold mount navigates the requested page after ownership resolves','__fixture.bs.getState().tabs.find(t=>t.id===__fixture.bs.getState().activeTabId).url==="https://second-e.example/"&&__fixture.calls.filter(c=>c.op==="mount"&&c.scope==="row:E").at(-1).resumeExisting===false');
 await client.eval('__fixture.close("E");true');await delay(80);
 await client.eval('__fixture.workspaceOverride="default";__fixture.render();true');await delay(60);await client.eval('__fixture.bs.getState().newTab("https://fallback.example/",true);true');await until('__fixture.bs.getState().status==="mounted"&&__fixture.calls.some(c=>c.op==="mount"&&c.scope==="row:unowned:default")','fallback owner');
 await check('no-row fallback uses a valid isolated scope rather than a shared raw default','__fixture.bs.getState().workspaceId==="row:unowned:default"');
 await client.eval('__fixture.workspaceOverride=null;__fixture.select("A");true');await delay(120);
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"saved-first",workspaceId:"durable-S",contents:["terminals"]}]}));__fixture.select("saved-first");true');await delay(50);
 await client.eval('__fixture.bs.getState().newTab("https://saved-one.example/",true);__fixture.bs.getState().newTab("https://saved-two.example/",true);true');await until('__fixture.bs.getState().status==="mounted"','saved first mounted');
 await client.eval('__fixture.close("saved-first");__fixture.ow.setState(s=>({entries:[...s.entries,{key:"saved-reopened",workspaceId:"durable-S",contents:["terminals"]}]}));__fixture.select("saved-reopened");true');
 await until('__fixture.bs.getState().workspaceId==="row:saved-reopened"&&__fixture.bs.getState().status==="mounted"','saved reopened');
 await check('explicit Saved Space close and new-row reopen restore its complete tab metadata','__fixture.bs.getState().tabs.map(t=>t.url).join(",")==="https://saved-one.example/,https://saved-two.example/"&&__fixture.bs.getState().tabs.find(t=>t.id===__fixture.bs.getState().activeTabId).url==="https://saved-two.example/"&&!__fixture.pages.has("row:saved-first")&&__fixture.calls.some(c=>c.op==="mount"&&c.scope==="row:saved-reopened")');
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"foreign-saved",workspaceId:"durable-other",contents:["terminals"]}]}));__fixture.select("foreign-saved");true');await delay(50);
 await check('another saved workspace does not inherit the closed Space tab snapshot','__fixture.bs.getState().tabs.length===0');
 await client.eval('__fixture.ow.setState(s=>({entries:[...s.entries,{key:"foreign-swarm",contents:["swarm"]}]}));__fixture.select("foreign-swarm");__fixture.ws.setState({currentWorkspaceId:"durable-S"});true');await delay(50);
 await check('foreign row cannot borrow tabs merely because the enhanced workspace still names that Space','__fixture.bs.getState().workspaceId==="row:foreign-swarm"&&__fixture.bs.getState().tabs.length===0');
 await client.eval('__fixture.close("saved-reopened");__fixture.ow.setState(s=>({entries:[...s.entries,{key:"empty-row",contents:[]}]}));__fixture.select("empty-row");true');await delay(50);
 await client.eval('__fixture.ow.setState(s=>({entries:s.entries.map(e=>e.key==="empty-row"?{...e,workspaceId:"durable-S",contents:["terminals"]}:e)}));__fixture.render();true');
 await until('__fixture.bs.getState().tabs.length===2&&__fixture.bs.getState().status==="mounted"','empty row adopted Saved Space');
 await check('an empty row adopting Saved Space restores tabs before it can overwrite the saved snapshot','__fixture.bs.getState().tabs[1].url==="https://saved-two.example/"&&JSON.parse(localStorage.getItem("spale.browser.saved-workspace-tabs.durable-S")).tabs.length===2');
 await client.eval('__fixture.close("empty-row");__fixture.select("A");true');await delay(80);
 const shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'browser-chrome.png'),Buffer.from(shot.data,'base64'));
 await client.eval('__fixture.calls=[];__fixture.root.unmount();true');await delay(100);
 await check('renderer unmount hides retained workspace rather than destroying its page','__fixture.calls.some(c=>c.op==="visible"&&!c.visible&&c.scope==="row:A")&&!__fixture.calls.some(c=>c.op==="destroy")&&__fixture.events.size===0&&__fixture.opens.size===0');
 assert.deepEqual(result.errors,[]);result.pass=true;
}
main().catch(e=>{result.pass=false;result.error=e.stack;console.error(e);process.exitCode=1}).finally(async()=>{if(client){try{await client.call('Browser.close')}catch{}client.close()}if(browser)browser.kill();if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))});
