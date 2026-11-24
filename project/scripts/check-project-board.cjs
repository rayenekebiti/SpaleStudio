const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const {pathToFileURL}=require('node:url');
const repo=process.cwd(),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-project-board-'));
const html="<!doctype html><html data-theme=\"graphite\"><head><meta charset=\"utf-8\"><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><div id=\"root\"></div><script type=\"module\">\nimport React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';\nimport '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';import '/styles/components.css';\nconst f=window.__fixture={calls:[],opened:[],front:0,links:{A:'a',B:'b'}};\nf.store=create(()=>({currentProject:{metadata:{id:'projectA'},explorerRootPath:'D:/A'},currentFilePath:null,byParent:{},resolved:'dark',settings:{},setStage:()=>{},addToast:()=>{},goToTool:async()=>{f.front++},routeToolWindow:async()=>{f.front++;return 'dock_spale_board'}}));\nf.projects={a:{id:'a',name:'Same project name',taskCount:1,createdAt:'2026-01-01'},b:{id:'b',name:'Same project name',taskCount:1,createdAt:'2026-01-01'},c1:{id:'c1',name:'C one',taskCount:1,createdAt:'2026-01-01'},c2:{id:'c2',name:'C two',taskCount:1,createdAt:'2026-01-01'}};\nwindow.spalestudio={boardProjectOpened:async id=>{f.opened.push(id);return {ok:true,lastOpenedAt:new Date().toISOString()}},boardProjectResolve:async input=>{f.calls.push(input);const key=input.rootPath.split('/').at(-1);if(f.delayA&&key==='A')await new Promise(r=>f.releaseA=r);if(input.boardId)f.links[key]=input.boardId;const id=f.links[key];return id?{ok:true,project:f.projects[id]}:{ok:false,error:'Several project boards match. Choose the board.',candidates:[f.projects.c1,f.projects.c2]}},boardProjectsGet:async()=>[f.projects.a],boardTasksGet:async id=>[{id:id+'task',projectId:id,title:id==='a'?'Alpha task':id==='b'?'Beta task':id+' task',status:'todo',sortOrder:0}],showConfirmDialog:async()=>false,selectDirectory:async()=>null};\nf.bridge=await import('/lib/board/open-project.ts');const{BoardPanel}=await import('/components/panels/BoardPanel.tsx');\nf.root=createRoot(document.getElementById('root'));f.mounted=true;f.render=()=>f.root.render(React.createElement(React.StrictMode,null,f.mounted?React.createElement(BoardPanel,{restoreState:f.restoreState||{version:1,kind:'board',boardId:'a',context:{rootPath:'D:/A'}}}):null));f.render();f.ready=true;\n</script></body></html>";
function stub(file){const src=fs.readFileSync(file,'utf8');const names=[...src.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+(\w+)/gm)].map(m=>m[1]);return 'const hook=window.__fixture.store;'+names.map(n=>`export const ${n}=${/^use[A-Z]/.test(n)?'hook':/^[A-Z0-9_]+$/.test(n)?JSON.stringify(n):'()=>undefined'};`).join('')}
const delay=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws,call,evaluate;const checks=[];const errors=[];
async function frames(){await evaluate('new Promise(r=>{let n=6;const f=()=>--n?requestAnimationFrame(f):r();requestAnimationFrame(f)})')}
async function measure(){return evaluate('__fixture.measure()')}
function check(name,ok,detail){assert.ok(ok,name+' '+JSON.stringify(detail));checks.push(name);console.log('PASS '+name)}

async function checkAssociationRaces(){
 const ts=require(path.join(repo,'node_modules/typescript'));
 const source=ts.createSourceFile('controller.ts',fs.readFileSync(path.join(repo,'src/renderer/lib/swarm/controller.ts'),'utf8'),ts.ScriptTarget.Latest,true);
 const owner=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='SwarmController');
 const method=owner?.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='syncBoard');
 assert.ok(method,'production syncBoard exists');
 const code=ts.transpileModule('class Probe {'+method.getText(source)+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}};
 for(const [name,change,phase] of [
  ['unchanged association publishes normally',null,'sync'],
  ['board changed during sync retains its own map',s=>({...s,boardProjectId:'board-b',boardTaskIds:{task:'new-card'}}),'sync'],
  ['project changed during sync retains its own map',s=>({...s,projectId:'project-b',rootPath:'D:/b',boardTaskIds:{task:'new-card'}}),'sync'],
  ['association changed during resolution never starts old-board sync',s=>({...s,boardProjectId:'board-b',boardTaskIds:{task:'new-card'}}),'resolve'],
 ]){
  const pending=deferred(),entered=deferred();let firstResolve=true,firstSync=true;
  const state={current:{workspaceId:'w',projectId:'project-a',rootPath:'D:/a',createdAt:1,boardProjectId:'board-a',boardTaskIds:{task:'old-card'}},writes:[],calls:[],events:[]};
  const store={getState:()=>({upsertSwarm:value=>{state.writes.push(value);state.current=value}})};
  const sync=async(record,board)=>{state.calls.push({root:record.rootPath,board});if(firstSync&&phase==='sync'){firstSync=false;entered.resolve();return pending.promise}return{map:{task:'fresh-map'},changed:true,changedCardIds:['fresh-map']}};
  const win={spalestudio:{},dispatchEvent:event=>state.events.push(event.detail)};
  const Event=class{constructor(type,init){this.type=type;Object.assign(this,init)}};
  const Probe=new Function('useSwarmStore','syncPlanBoard','window','CustomEvent','noteBoardUserAction','swarmDebug','BOARD_CHANGED_EVENT','recordBoardUse','console',code+';return Probe;')(store,sync,win,Event,()=>{},()=>{},'board-changed',async()=>{},{warn:(...args)=>{throw Error(args.map(String).join(' '))}});
  const probe=new Probe();probe.boardSyncBusy=new Set();probe.boardSyncAgain=new Set();probe.swarm=()=>state.current;
  probe.ensureBoard=async()=>{if(firstResolve&&phase==='resolve'){firstResolve=false;entered.resolve();return pending.promise}return state.current.boardProjectId};
  const running=probe.syncBoard('w');await entered.promise;if(change)state.current=change(state.current);
  pending.resolve(phase==='resolve'?'board-a':{map:{task:'obsolete-map'},changed:true,changedCardIds:['obsolete-map']});await running;
  for(let n=0;n<20&&probe.boardSyncBusy.size;n++)await Promise.resolve();
  const safe=change?!state.writes.some(s=>s.boardTaskIds.task==='obsolete-map')&&(phase!=='resolve'||!state.calls.some(c=>c.board==='board-a')):state.current.boardTaskIds.task==='obsolete-map'&&state.events.includes('board-a');
  check(name,safe,state);
  check(name+' releases or drains the sync queue',probe.boardSyncBusy.size===0&&probe.boardSyncAgain.size===0,state);
 }
}

async function main(){
 await checkAssociationRaces();
 const{createServer}=await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'chat-reader-fixture',enforce:'pre',load(id){const file=id.split('?')[0].replaceAll('\\','/');if((file.includes('/src/renderer/stores/')&&file.endsWith('.ts'))||file.endsWith('/right-panel/right-panel-store.ts'))return stub(file);if(file.endsWith('/lib/browser/open-url.ts'))return'export const openUrl=()=>{};';if(file.endsWith('/swarm/PlanChangeCard.tsx'))return'export const BoardPlanChanges=()=>null;export const noteBoardEdit=()=>{};';if(file.endsWith('/lib/notify/index.ts'))return'export const watchBoardProject=()=>{};';},configureServer(v){v.middlewares.use(async(req,res,next)=>{if(req.url!=='/__reader.html')return next();res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html))})}}]});await server.listen();
 const profile=path.join(artifact,'chrome');const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
 browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;for(let n=0;n<100;n++){try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(100)}assert.ok(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let seq=0;const pending=new Map();
 ws.onmessage=e=>{const p=JSON.parse(e.data);if(p.id){const job=pending.get(p.id);pending.delete(p.id);clearTimeout(job.timer);p.error?job.j(Error(p.error.message)):job.r(p.result)}else if(p.method==='Runtime.exceptionThrown')errors.push(p.params.exceptionDetails)};
 call=(method,params={})=>new Promise((r,j)=>{const id=++seq;const timer=setTimeout(()=>j(Error('CDP timeout '+method)),15000);pending.set(id,{r,j,timer});ws.send(JSON.stringify({id,method,params}))});
 evaluate=async expression=>{const v=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result?.value};
 await call('Runtime.enable');await call('Page.enable');await call('Emulation.setDeviceMetricsOverride',{width:900,height:700,deviceScaleFactor:1,mobile:false});
 await call('Page.navigate',{url:server.resolvedUrls.local[0]+'__reader.html'});
 for(let n=0;n<120;n++){if(await evaluate('!!window.__fixture?.ready && !!document.querySelector(".bd-task")'))break;await delay(100)}
 assert.deepEqual(errors,[]);await frames();

 check('opening Board records actual use',await evaluate('__fixture.opened.includes("a")'));
 check('opening Board selects the active project',await evaluate('document.body.textContent.includes("Alpha task")'));
 await evaluate('__fixture.bridge.resolveProjectBoard({rootPath:"D:/B",projectId:"projectB"})');await frames();
 check('background resolution does not record an opening',await evaluate('!__fixture.opened.includes("b")'));
 check('background resolution does not switch the board or front a tab',await evaluate('document.body.textContent.includes("Alpha task")&&!document.body.textContent.includes("Beta task")&&__fixture.front===0'));
 await evaluate('__fixture.bridge.requestBoardProject({context:{rootPath:"D:/B",projectId:"projectB"}})');await frames();
 check('foreground request records the selected board use',await evaluate('__fixture.opened.includes("b")'));
 check('foreground request opens the selected repository board',await evaluate('document.body.textContent.includes("Beta task")&&!document.body.textContent.includes("Alpha task")'));
 await evaluate('window.dispatchEvent(new CustomEvent(__fixture.bridge.BOARD_CHANGED_EVENT,{detail:"a"}))');await frames();
 check('background board events retain the visible board',await evaluate('document.body.textContent.includes("Beta task")'));
 await evaluate('__fixture.delayA=true;__fixture.bridge.requestBoardProject({context:{rootPath:"D:/A"}})');await frames();
 await evaluate('__fixture.bridge.requestBoardProject({context:{rootPath:"D:/B"}})');await frames();
 await evaluate('__fixture.delayA=false;__fixture.releaseA()');await frames();
 check('late resolution cannot replace the newer selection',await evaluate('document.body.textContent.includes("Beta task")&&!document.body.textContent.includes("Alpha task")'));
 await evaluate('__fixture.bridge.requestBoardProject({context:{rootPath:"D:/C"}})');await frames();
 check('ambiguous project shows an explicit correction',await evaluate('document.body.textContent.includes("Several project boards match")&&[...document.querySelectorAll("button")].some(b=>b.title==="Use C two")'));
 const correction=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'board-correction.png'),Buffer.from(correction.data,'base64'));
 await evaluate('[...document.querySelectorAll("button")].find(b=>b.title==="Use C two").click()');await frames();
 check('correction opens the chosen board',await evaluate('document.body.textContent.includes("c2 task")&&__fixture.links.C==="c2"'));
 await evaluate('__fixture.restoreState={version:1,kind:"board",boardId:"c2",context:{rootPath:"D:/C"}};__fixture.mounted=false;__fixture.render()');await frames();
 await evaluate('__fixture.store.setState({currentProject:{metadata:{id:"projectC"},explorerRootPath:"D:/C"}});__fixture.mounted=true;__fixture.render()');await frames();
 check('remount resolves the saved project association',await evaluate('document.body.textContent.includes("c2 task")'));
 const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'project-board.png'),Buffer.from(shot.data,'base64'));assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e);process.exitCode=1;errors.push(String(e))}).finally(async()=>{if(call)try{await call('Browser.close')}catch{}if(ws)ws.close();if(browser){for(let n=0;n<40&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors},null,2));console.log(JSON.stringify({checks:checks.length,errors,artifact}))});
