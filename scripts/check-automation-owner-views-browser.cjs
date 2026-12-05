const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-owner-views-'));
let server,browser,ws,seq=0;const pending=new Map(),checks=[],errors=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},30000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
const run=code=>evaluate('(async()=>{'+code+'})()');
async function until(expression){for(let i=0;i<200;i++){if(await evaluate(expression))return;await delay(100);}throw Error('Fixture timeout: '+expression+'; '+JSON.stringify(await evaluate('({text:frames[1]?.document.body.textContent.slice(0,1500),sourceError:frames[1]?.fixtureError,ownerError:frames[0]?.fixtureError,sourceUnhandled:frames[1]?.f?.errors,ownerUnhandled:frames[0]?.f?.errors})')));}
async function check(name,code){assert.equal(await run(code),true,name);checks.push(name);console.log('PASS '+name);}
function outerFixture(){
  const bridge=window.bridge={rows:new Map(),generation:1,project:'fixture',saves:0,notifications:0,operations:[],delayed:false,queued:[],selected:[],pickerWait:null};
  const clone=value=>JSON.parse(JSON.stringify(value));
  bridge.current=row=>{if(row.generation!==bridge.generation||row.scope.projectId!==bridge.project||!frames[1].f?.connected)throw Error('Fixture source replaced or disconnected');};
  bridge.request=(panelId,input)=>new Promise((resolve,reject)=>{
    const row={requestId:crypto.randomUUID(),panelId,component:frames[1].f.component,generation:bridge.generation,scope:{projectId:bridge.project},input:clone(input),resolve,reject,claimed:false};
    bridge.current(row);bridge.rows.set(row.requestId,row);bridge.operations.push(input.action);
    const deliver=()=>bridge.listener({requestId:row.requestId});if(bridge.delayed)bridge.queued.push(deliver);else queueMicrotask(deliver);
  });
  bridge.claim=id=>{const row=bridge.rows.get(id);if(!row||row.claimed)throw Error('Already claimed');bridge.current(row);row.claimed=true;return clone({requestId:id,panelId:row.panelId,component:row.component,generation:row.generation,scope:row.scope,input:row.input});};
  bridge.check=id=>{const row=bridge.rows.get(id);if(!row?.claimed)throw Error('Not claimed');bridge.current(row);return true;};
  bridge.complete=(id,value)=>{const row=bridge.rows.get(id);if(!row?.claimed)throw Error('Not claimed');try{bridge.current(row);row.resolve(clone(value));}catch(error){row.reject(error);}bridge.rows.delete(id);return true;};
  bridge.invalidate=()=>{bridge.generation++;for(const [id,row]of bridge.rows){row.reject(Error('Fixture source replaced or disconnected'));bridge.rows.delete(id);}};
}
async function rendererFixture(){
  const floating=location.search.includes('float'),f=window.f={floating,connected:true,component:'playlist',errors:[],unexpected:[],writes:0};
  const nativeSet=Storage.prototype.setItem;Storage.prototype.setItem=function(...args){if(floating)f.writes++;return nativeSet.apply(this,args);};
  window.addEventListener('unhandledrejection',event=>{f.errors.push(String(event.reason));event.preventDefault();});
  const api={isFloatingWindow:()=>floating,
    onOwnerViewRequest:callback=>{parent.bridge.listener=callback;return()=>{};},
    ownerViewRequest:async(panel,input)=>parent.bridge.request(panel,input),ownerViewClaim:async id=>parent.bridge.claim(id),ownerViewCheck:async id=>parent.bridge.check(id),ownerViewComplete:async(id,value)=>parent.bridge.complete(id,value),
    selectFile:async()=>{if(parent.bridge.pickerWait)await parent.bridge.pickerWait;return JSON.parse(JSON.stringify(parent.bridge.selected));},
    studySessionSave:async()=>{parent.bridge.saves++;return true;},studySessionsGet:async()=>[],studyStatsGet:async()=>({todaySessions:0,todayMinutes:0,weekSessions:0,weekMinutes:0,totalSessions:0,totalMinutes:0}),
    nativeNotify:async()=>{parent.bridge.notifications++;return true;},getSettings:async()=>({}),
  };
  window.spalestudio=new Proxy(api,{get:(target,key)=>target[key]||(String(key).startsWith('on')?()=>()=>{}:async()=>{f.unexpected.push(String(key));return null;})});
  const React=(await import('react')).default,{createRoot}=await import('react-dom/client'),{flushSync}=await import('react-dom');
  const [views,media,study,project]=await Promise.all([import('/lib/automation-owner-views.tsx'),import('/stores/media-store.ts'),import('/stores/study-store.ts'),import('/stores/project-store.ts')]);
  f.media=media.useMediaStore;f.study=study.useStudyStore;f.project=project.useProjectStore;f.views=views;f.root=createRoot(document.getElementById('root'));
  f.project.setState({currentProject:{metadata:{id:'fixture',name:'Fixture'}}});
  if(!floating){f.off=views.installOwnerViews();f.media.setState({playlists:[{id:'fixture-playlist',name:'Fixture music',pinned:false,createdAt:1,updatedAt:1,items:[{path:'D:/fixture/a.mp3',name:'Alpha',format:'mp3',mediaType:'audio'},{path:'D:/fixture/b.mp3',name:'Bravo',format:'mp3',mediaType:'audio'}]}],activePlaylistId:'fixture-playlist'});}
  f.mount=component=>{f.component=component;flushSync(()=>f.root.render(React.createElement(views.FloatingOwnerView,{key:component,panelId:'panel-'+component,component})));};
  f.leave=()=>views.ownerViewLeave('panel-'+f.component);
  f.unmount=()=>flushSync(()=>f.root.render(null));
  f.busy=()=>{try{f.leave();return false;}catch{return true;}};
  if(floating){while(!parent.frames[0]?.f?.ready)await new Promise(resolve=>setTimeout(resolve,10));f.mount('playlist');}f.ready=true;
}
(async()=>{
  const {createServer}=await import('vite'),{default:react}=await import('@vitejs/plugin-react');
  const outer='<!doctype html><html><body><script>('+outerFixture.toString()+')()</script><iframe src="/__renderer.html" style="width:850px;height:720px"></iframe><iframe src="/__renderer.html?float" style="width:850px;height:720px"></iframe></body></html>';
  const inner='<!doctype html><html><body><div id="root" style="width:820px;height:690px"></div><script type="module">('+rendererFixture.toString()+')().catch(error=>{window.fixtureError=String(error.stack||error);console.error(error);});</script></body></html>';
  server=await createServer({configFile:false,root:path.join(repo,'src/renderer'),cacheDir:path.join(artifact,'vite-cache'),define:{__SPALE_MOCK_AUTH__:'false',__SPALE_SWARM_DEBUG__:'false'},resolve:{alias:{'@shared':path.join(repo,'src/shared')}},plugins:[react(),{name:'owner-view-fixture',configureServer(v){v.middlewares.use(async(req,res,next)=>{const html=req.url==='/__fixture.html'?outer:req.url.startsWith('/__renderer.html')?inner:null;if(!html)return next();try{res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html));}catch(error){next(error);}});}}],server:{host:'127.0.0.1',port:0,fs:{allow:[repo]}}});await server.listen();
  const chrome=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);assert(chrome);const profile=path.join(artifact,'profile');
  browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-background-networking','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
  let target;for(let i=0;i<150;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break;}catch{}await delay(100);}assert(target);
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});ws.onmessage=e=>{const result=JSON.parse(e.data);if(result.id){const p=pending.get(result.id);if(p){pending.delete(result.id);clearTimeout(p.timer);result.error?p.reject(Error(JSON.stringify(result.error))):p.resolve(result.result);}}else if(result.method==='Runtime.exceptionThrown')errors.push(result.params.exceptionDetails.exception?.description||result.params.exceptionDetails.text);};
  await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:'http://127.0.0.1:'+server.httpServer.address().port+'/__fixture.html'});
  await until('frames.length===2&&(frames[0].fixtureError||frames[1].fixtureError||frames[0].f?.ready&&frames[1].f?.ready)');assert.equal(await evaluate('frames[0].fixtureError||frames[1].fixtureError'),undefined);
  await run('window.m=frames[0].f;window.v=frames[1].f;window.doc=frames[1].document;');await until('doc.body.textContent.includes("Fixture music")');
  await check('real playlist mirror displays main data with empty local media store','return v.media.getState().playlists.length===0&&doc.querySelectorAll(".plp-item").length===2&&v.writes===0;');
  await run('doc.querySelector(".plp-detail-title").dispatchEvent(new frames[1].MouseEvent("dblclick",{bubbles:true}));');await until('!!doc.querySelector(".plp-rename-input")');
  await run('const input=doc.querySelector(".plp-rename-input");Object.getOwnPropertyDescriptor(frames[1].HTMLInputElement.prototype,"value").set.call(input,"Unsaved name");input.dispatchEvent(new frames[1].Event("input",{bubbles:true}));');
  await check('playlist name draft blocks source leave','try{v.leave();return false;}catch(error){return String(error).includes("playlist name");}');
  await run('m.media.getState().renamePlaylist("fixture-playlist","Concurrent name");doc.querySelector(".plp-rename-input").dispatchEvent(new frames[1].KeyboardEvent("keydown",{key:"Enter",bubbles:true}));');await until('doc.body.textContent.includes("owner changed")');
  await check('rejected rename preserves the typed draft and owner change','return doc.querySelector(".plp-rename-input")?.value==="Unsaved name"&&m.media.getState().playlists[0].name==="Concurrent name";');
  await run('doc.querySelector(".plp-rename-input").dispatchEvent(new frames[1].KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');await until('!v.busy()');
  await run('doc.querySelector(".plp-item-play").click();');await until('m.media.getState().isPlaying&&!v.busy()');
  await check('playlist playback changes only main store','return m.media.getState().currentItem.name==="Alpha"&&v.media.getState().currentItem===null&&!doc.querySelector("audio,video");');
  await run('v.mount("queue");');await until('doc.querySelectorAll(".qp-item").length===2');await run('doc.querySelectorAll(".qp-remove-btn")[1].click();');await until('m.media.getState().queue.length===1&&!v.busy()');
  await check('queue removes exact owner entry without copying playback','return m.media.getState().queue[0].name==="Alpha"&&v.media.getState().queue.length===0;');
  await run('bridge.delayed=true;doc.querySelector(".qp-remove-btn").click();m.media.getState().addToQueue([{path:"D:/fixture/c.mp3",name:"Charlie",format:"mp3",mediaType:"audio"}]);bridge.delayed=false;bridge.queued.splice(0).forEach(fn=>fn());');await until('!v.busy()&&doc.body.textContent.includes("owner changed")');
  await check('stale rendered queue revision cannot target a changed owner','return m.media.getState().queue.length===2&&m.media.getState().queue[0].name==="Alpha";');
  await run('v.mount("playlist");');await until('doc.querySelectorAll(".plp-item").length===2');
  await run('bridge.selected=[{path:"D:/fixture/c.mp3",name:"Charlie",format:"mp3",mediaType:"audio"}];bridge.pickerWait=new Promise(resolve=>bridge.pickerDone=resolve);[...doc.querySelectorAll("button")].find(button=>button.textContent.trim()==="Add Files").click();');
  await until('bridge.operations.includes("playlistAddFiles")');
  await check('pending picker prevents source dock or close','try{v.leave();return false;}catch(error){return String(error).includes("Wait for this view command");}');
  await run('bridge.invalidate();bridge.pickerDone();bridge.pickerWait=null;');await until('!v.busy()');
  await check('replaced source cannot add late picker results','return m.media.getState().playlists[0].items.length===2;');
  await run('v.mount("study-timer");m.study.getState().configure({focus:1,autoStart:false,sound:false});');await until('!!doc.querySelector(".stp-go")');await delay(450);await run('doc.querySelector(".stp-go").click();');await until('m.study.getState().state==="running"&&!v.busy()');
  await check('real Study controls start only the main timer','return v.study.getState().state==="idle"&&v.study.getState().startedAt===null&&v.writes===0;');
  await run('m.study.setState({startedAt:Date.now()-61000});');await until('bridge.saves===1&&m.study.getState().state==="paused"');await delay(600);
  await check('Study completion saves once while the mirror stays inert','return bridge.saves===1&&v.study.getState().completedSessions===0&&m.study.getState().completedSessions===1&&v.writes===0;');
  await run('v.connected=false;bridge.invalidate();');await until('doc.body.textContent.includes("disconnected")');
  await check('disconnected mirror retains display but refuses controls','return !!doc.querySelector(".stp-go")&&doc.querySelector("fieldset").disabled;');
  console.log('Fixture diagnostics: '+JSON.stringify(await evaluate('({sourceUnhandled:v.errors,ownerUnhandled:m.errors,sourceNative:v.unexpected,ownerNative:m.unexpected,writes:v.writes})')));
  await check('no unhandled errors, unexpected native calls or floating persistence','return !v.errors.length&&!m.errors.length&&!v.unexpected.length&&!m.unexpected.length&&bridge.notifications===1&&v.writes===0;');
  assert.equal(errors.length,0,errors.join('\n'));console.log('Artifact: '+artifact);
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors},null,2));ws?.close();browser?.kill();await server?.close();});
