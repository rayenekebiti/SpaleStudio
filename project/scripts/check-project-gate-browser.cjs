const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const repo=process.env.STUDIO_REPO||path.resolve(__dirname,'..');
const artifact=process.argv[2]?path.resolve(process.argv[2]):fs.mkdtempSync(path.join(os.tmpdir(),'studio-project-gate-'));
const html=String.raw`<!doctype html><html data-theme="graphite"><body><div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';import '/styles/primitives.css';import '/styles/components.css';
const f=window.__fixture={ready:0,calls:[],errors:[],mode:'reject',statMode:'pending',version:0};
const recent=[{id:'local',name:'Local project',filePath:'C:/fixture/local.spv',lastOpened:new Date().toISOString(),pinned:false},{id:'offline',name:'Disconnected drive',filePath:'//offline/share/project.spv',lastOpened:new Date().toISOString(),pinned:false}];
const data={magic:'SPALESTUDIO_SPV',formatVersion:1,appVersion:'1.0.0',metadata:{id:'local',name:'Local project',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()},layout:null,terminals:[],openRows:{entries:[],activeKey:null},activeView:'terminals',drafts:{},snippets:[]};
window.addEventListener('unhandledrejection',e=>{f.errors.push(String(e.reason));e.preventDefault()});
window.spalestudio={projectGetRecent:async()=>{f.calls.push('recent');return recent.map(x=>({...x}))},fsStat:async p=>{f.calls.push('stat');return f.statMode==='pending'?new Promise(()=>{}):{exists:!p.startsWith('//')}},projectRemoveRecent:async()=>{f.calls.push('remove')},
 projectOpen:async()=>{f.calls.push('open');if(f.mode==='reject')throw Error('Fixture native open failed');if(f.mode==='pending')return new Promise(resolve=>f.release=resolve);return null},
 projectOpenPath:async p=>{f.calls.push('openPath');if(f.mode==='reject')throw Error('Fixture unreadable project');return {data,filePath:p}},projectCurrentSet:async()=>true,setWindowTitle:async()=>{},
 projectCreateFile:async()=>{f.calls.push('create');return null},projectSaveAs:async()=>{f.calls.push('saveAs');if(f.mode==='reject')throw Error('Fixture create failed');if(f.mode==='pending')return new Promise(resolve=>f.release=resolve);return null},
 projectSetRecentPinned:async()=>{},isFloatingWindow:()=>false};
const [{ProjectGateScreen},{useProjectStore},{useToastStore},{ToastContainer}]=await Promise.all([import('/components/layout/ProjectGateScreen.tsx'),import('/stores/project-store.ts'),import('/stores/toast-store.ts'),import('/components/common/Toast.tsx')]);
f.project=useProjectStore;f.toast=useToastStore;f.root=createRoot(document.getElementById('root'));
f.mount=()=>{f.ready=0;f.root.render(React.createElement(React.StrictMode,null,React.createElement(ProjectGateScreen,{key:++f.version,onProjectReady:()=>{f.ready++}}),React.createElement(ToastContainer)))};
f.mount();f.loaded=true;
</script></body></html>`;
const delay=ms=>new Promise(r=>setTimeout(r,ms));let server,browser,ws;let seq=0;const pending=new Map();
const results={scope:'Real picker and project store; native filesystem/dialog bridge mocked; isolated browser profile',checks:[]};
function call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},12000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))})}
async function evaluate(expression){const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}
async function until(expression,label){for(let i=0;i<150;i++){if(await evaluate(expression))return;await delay(50)}throw Error('Timeout '+label)}
async function check(name,expression){const pass=await evaluate(expression);results.checks.push({name,pass:pass===true});if(!pass){results.failures??=[];results.failures.push({name,state:await evaluate('({toasts:__fixture.toast.getState().toasts,errors:__fixture.errors,calls:__fixture.calls,ready:__fixture.ready,current:__fixture.project.getState().currentProject})')})}console.log((pass?'PASS ':'FAIL ')+name)}
async function remount(mode='cancel'){await evaluate(`__fixture.mode=${JSON.stringify(mode)};__fixture.mount();true`);await delay(400)}
const clickOpen='Array.from(document.querySelectorAll(".pg-way")).find(e=>e.textContent.includes("Open project")).click();true';
(async()=>{
 fs.mkdirSync(artifact,{recursive:true});
 const{createServer}=process.env.SPALE_PROTECT_BROWSER==='1' ? {createServer:(await import('./protect-browser-fixture.mjs')).createProtectedFixtureServer} : await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')));
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),server:{host:'127.0.0.1',port:0,strictPort:false},plugins:[{name:'project-gate-fixture',configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url?.split('?')[0]!=='/__project-gate.html')return next();try{const page=await vite.transformIndexHtml(req.url,html);res.setHeader('Content-Type','text/html');res.end(page)}catch(e){next(e)}})}}]});await server.listen();
 const candidates=[path.join(process.env.PROGRAMFILES||'C:/Program Files','Google/Chrome/Application/chrome.exe'),path.join(process.env['PROGRAMFILES(X86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'),'/usr/bin/chromium','/usr/bin/google-chrome'];
 const chrome=process.env.CHROME_PATH||candidates.find(p=>fs.existsSync(p));assert(chrome,'Chromium not installed');
 const profile=path.join(artifact,'browser-profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;for(let i=0;i<120;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(100)}assert(target,'No owned browser target');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});ws.onmessage=e=>{const p=JSON.parse(e.data),q=pending.get(p.id);if(q){pending.delete(p.id);clearTimeout(q.timer);p.error?q.reject(Error(p.error.message)):q.resolve(p.result)}};
 await call('Emulation.setDeviceMetricsOverride',{width:1400,height:900,deviceScaleFactor:1,mobile:false});await call('Page.navigate',{url:`http://127.0.0.1:${server.httpServer.address().port}/__project-gate.html`});await until('window.__fixture?.loaded && !!document.querySelector(".pg-backdrop")','picker');await delay(600);
 await check('recents appear even when every filesystem stat would hang','document.querySelectorAll(".pg-row").length===2');
 await check('startup performs no filesystem probes or recent deletion','!__fixture.calls.includes("stat")&&!__fixture.calls.includes("remove")');
 const before=await evaluate('Array.from(document.querySelectorAll(".pg-way")).map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})');
 await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:before[0].x+20,y:before[0].y+20});await delay(600);
 const after=await evaluate('Array.from(document.querySelectorAll(".pg-way")).map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})');
 const stable=before.every((r,i)=>Object.keys(r).every(k=>Math.abs(r[k]-after[i][k])<1));
 results.checks.push({name:'hover leaves both project card hit targets stationary',pass:stable});console.log((stable?'PASS ':'FAIL ')+'hover leaves both project card hit targets stationary');
 await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});await delay(300);
 await evaluate('(()=>{const e=document.createElement("div");e.className="modal-overlay";e.id="gate-modal-fixture";e.innerHTML="<button>Fixture dialog</button>";document.body.append(e);return true})()');await delay(300);
 await check('normal dialog is clickable above the project picker','!!document.elementFromPoint(700,450)?.closest("#gate-modal-fixture")');
 await evaluate('document.getElementById("gate-modal-fixture").remove();true');

 await evaluate('__fixture.statMode="ready";__fixture.project.getState().loadRecent();true');await delay(250);
 await check('disconnected path remains in recents without database deletion','__fixture.project.getState().recentProjects.length===2&&!__fixture.calls.includes("remove")');
 await evaluate(clickOpen);await delay(250);
 await check('failed native Open releases the picker controls','!Array.from(document.querySelectorAll(".pg-way")).find(e=>e.textContent.includes("Open project")).disabled');
 await check('failed native Open reports an error and stays on the picker','__fixture.toast.getState().toasts.some(t=>t.message.includes("Fixture native open failed"))&&__fixture.ready===0&&__fixture.errors.length===0');
 await check('failed Open error is visible above the picker','(()=>{const e=document.querySelector(".toast");if(!e)return false;const r=e.getBoundingClientRect();return !!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest(".toast")})()');

 await evaluate('__fixture.mode="cancel";__fixture.calls=[];true');await evaluate(clickOpen);await delay(100);
 await check('Open can be retried after an error without restarting the picker','__fixture.calls.filter(x=>x==="open").length===1&&!document.querySelector(".pg-way:disabled")');
 await remount();await evaluate(clickOpen);await delay(150);
 await check('cancelled Open leaves all controls usable and does not admit a workspace','__fixture.ready===0&&!document.querySelector(".pg-way:disabled")');
 await evaluate('document.querySelector(".pg-way").click();true');await until('!!document.querySelector(".pg-name-input")','new form');await evaluate('document.querySelector(".pg-btn-primary").click();true');await delay(350);
 await check('cancelled Create stays on the picker without an empty workspace','__fixture.ready===0&&!document.querySelector(".pg-backdrop.is-leaving")');
 await remount('reject');await evaluate('document.querySelector(".pg-way").click();true');await delay(50);await evaluate('document.querySelector(".pg-btn-primary").click();true');await delay(100);
 await check('failed Create reports an error and allows another attempt','!document.querySelector(".pg-btn-primary").disabled&&__fixture.toast.getState().toasts.some(t=>t.message.includes("Fixture create failed"))');
 await remount('pending');await evaluate('__fixture.calls=[];true');await evaluate(clickOpen);await evaluate(clickOpen);await delay(100);
 await check('pending native picker gives visible feedback and accepts one open request','__fixture.calls.filter(x=>x==="open").length===1&&document.querySelector("[role=status]")?.textContent.includes("Waiting for the file picker")');
 await evaluate('__fixture.release(null);true');await delay(100);
 await check('cancelled slow picker releases controls and waiting feedback','!document.querySelector(".pg-way:disabled")&&!document.body.innerText.includes("Waiting for the file picker")');
 await remount('pending');await evaluate('__fixture.calls=[];document.querySelector(".pg-way").click();true');await delay(50);
 await evaluate('(()=>{const b=document.querySelector(".pg-btn-primary");b.click();b.click();document.querySelector(".pg-name-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));return true})()');await delay(150);
 await check('rapid Create and Enter submit exactly one native project write','__fixture.calls.filter(x=>x==="create").length===1');await evaluate('__fixture.release(null);true');await delay(100);
 await remount('cancel');await evaluate('__fixture.project.setState({recentProjects:[{id:"local",name:"Local project",filePath:"C:/fixture/local.spv",lastOpened:new Date().toISOString(),pinned:false}]});true');await delay(80);await evaluate('__fixture.calls=[];document.querySelector(".pg-row").click();document.querySelector(".pg-row").click();true');await delay(350);
 await check('recent project is opened and admitted exactly once','__fixture.calls.filter(x=>x==="openPath").length===1&&__fixture.ready===1&&__fixture.project.getState().currentProject?.metadata.id==="local"');
 const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'picker.png'),Buffer.from(shot.data,'base64'));
 if(results.checks.some(c=>!c.pass))process.exitCode=1;
})().catch(e=>{results.error=String(e.stack||e);console.error(e);process.exitCode=1}).finally(async()=>{fs.mkdirSync(artifact,{recursive:true});fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));if(ws){try{await call('Browser.close')}catch{}ws.close()}if(browser&&browser.exitCode===null)browser.kill();if(server)await server.close();console.log('Evidence: '+artifact)});
