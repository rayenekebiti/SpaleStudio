const fixtureHtml="<!doctype html><html data-theme=\"graphite\"><head><meta charset=\"utf-8\"><title>Desktop bootstrap UI regression</title></head><body><main id=\"root\"></main><script type=\"module\">\nimport React from 'react'; import {createRoot} from 'react-dom/client';\nimport '/styles/tokens.css'; import '/styles/themes.css'; import '/styles/motion.css'; import '/styles/global.css'; import '/styles/components.css'; import '/styles/primitives.css';\nconst callbacks = new Map(); const subscriptions = []; const calls = [];\nconst on = (name, cb) => { if(!callbacks.has(name))callbacks.set(name,new Set()); callbacks.get(name).add(cb); subscriptions.push({kind:'subscribe',name}); return()=>{callbacks.get(name).delete(cb);subscriptions.push({kind:'unsubscribe',name})} };\nconst emit = (name, value) => {for(const cb of [...callbacks.get(name)||[]])cb(value)};\nconst f=window.__fixture={callbacks,subscriptions,calls,workspaceModuleLoads:0,workspaceMounts:0,workspaceUnmounts:0,workspaceClose:0,closeConfirm:0,\n emit,counts:()=>Object.fromEntries([...callbacks].map(([key,set])=>[key,set.size])),\n workspaceHold:new Promise(resolve=>{window.__releaseWorkspace=resolve}),\n};\nwindow.spalestudio={\n getSettings:async()=>({theme:'graphite',performance:{lowCpu:true}}),\n onBeforeClose:cb=>on('beforeClose',cb),confirmClose:async()=>{f.closeConfirm++},\n crashGetPending:async()=>null,isFloatingWindow:()=>false,\n};\nif(new URLSearchParams(location.search).has('missingBridge'))delete window.spalestudio;\nconst {DesktopBootstrap}=await import('/DesktopBootstrap.tsx');\nconst {markStartupWorkspaceCommitted}=await import('/lib/startup-recovery.ts'); f.commitWorkspace=markStartupWorkspaceCommitted;\nconst root=createRoot(document.getElementById('root')); f.root=root;\nroot.render(React.createElement(React.StrictMode,null,React.createElement(DesktopBootstrap)));\nf.ready=true;\n</script></body></html>";
const workspaceStub="import React, {useEffect} from 'react';\nconst f=window.__fixture; f.workspaceModuleLoads++; f.workspaceRequested=true;\nawait f.workspaceHold;\nexport function App(){\n useEffect(()=>{f.workspaceMounts++;const offClose=window.spalestudio.onBeforeClose(()=>{f.workspaceClose++});return()=>{f.workspaceUnmounts++;offClose()}},[]);\n return <section id=\"workspace-stub\" style={{padding:32}}>\n <h1>Instrumented workspace handoff</h1>\n <textarea id=\"workspace-draft\" defaultValue=\"Unsaved workspace fixture state\" style={{width:600,height:120}}/>\n <p>This workspace is a lifecycle stub; the Bootstrap is the real component.</p></section>\n}";

const startupFaultHtml=String.raw `<!doctype html><html><body><div id="root"></div><script type="module">
import React,{useLayoutEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{StartupBoundary}from'/components/common/StartupBoundary.tsx';
import{hasStartupWorkspaceCommitted,markStartupWorkspaceCommitted}from'/lib/startup-recovery.ts';
const mode=new URLSearchParams(location.search).get('fault');const key='fixture-startup-'+mode;
const loads=Number(sessionStorage.getItem(key)||0)+1;sessionStorage.setItem(key,String(loads));
const f=window.__fault={loads,closed:0,guardCalls:0,closeListeners:new Set(),failClose:true};
window.spalestudio={onBeforeClose:cb=>{f.closeListeners.add(cb);return()=>f.closeListeners.delete(cb)},confirmClose:async()=>{f.closed++},showConfirmDialog:async()=>false};
function Work(){useLayoutEffect(markStartupWorkspaceCommitted,[]);const[bad,setBad]=useState(false);f.fail=()=>setBad(true);if(bad)throw TypeError('Failed to fetch dynamically imported module: postcommit.js');return React.createElement('textarea',{defaultValue:'Dirty workspace fixture'});}
const failureUrl='/__startup-network-failure.js';const Lazy=React.lazy(()=>mode==='success'||mode==='recovery'&&loads>1?Promise.resolve({default:Work}):mode==='general'?Promise.reject(Error('Fixture ordinary render error')):import(/* @vite-ignore */ failureUrl).then(m=>({default:m.default})));
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(StartupBoundary,{canReloadAutomatically:mode==='unknown'?undefined:()=>!hasStartupWorkspaceCommitted(),nativeClose:'workspace'},React.createElement(React.Suspense,{fallback:React.createElement('div',null,'Loading fixture')},React.createElement(Lazy)))));
</script></body></html>`;
const failureProjectStub="export const useProjectStore={getState:()=>({isDirty:!!window.__fault.projectDirty,currentProject:null,currentFilePath:null,handleBeforeClose:async save=>{const f=window.__fault;f.guardCalls++;await save();if(f.failClose)throw Error('Fixture important draft save failed');await window.spalestudio.confirmClose();}})};";
const failureFileStub="export const useFileExplorerStore={getState:()=>({openFiles:[{isDirty:!!window.__fault.editorDirty}]})};";
const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');const {spawn}=require('node:child_process');const {pathToFileURL}=require('node:url');
const os=require('node:os');
const repo=path.resolve(__dirname,'..');
const artifact=process.argv[2]?path.resolve(process.argv[2]):fs.mkdtempSync(path.join(os.tmpdir(),'spalestudio-bootstrap-ui-'));
let port=0,cdpPort;
const candidates=process.platform==='win32'?[path.join(process.env.PROGRAMFILES||'C:/Program Files','Google/Chrome/Application/chrome.exe'),path.join(process.env['PROGRAMFILES(X86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe')]:process.platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']:['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser'];
const chrome=process.env.CHROME_PATH||candidates.find(candidate=>fs.existsSync(candidate));
if(!chrome||!fs.existsSync(chrome))throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
fs.mkdirSync(artifact,{recursive:true});
const results={at:new Date().toISOString(),scope:'Real DesktopBootstrap in Chromium; lazy App replaced by an explicitly instrumented lifecycle stub. Native bridge is mocked; no native app or provider is launched.',checks:[],errors:[],cleanup:{}};
let server,browser,client;let browserExited=false;
async function connect(target){
 const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});let seq=0;const pending=new Map();
 ws.onmessage=e=>{const packet=JSON.parse(e.data);if(packet.id){const waiter=pending.get(packet.id);if(waiter){pending.delete(packet.id);clearTimeout(waiter.timer);packet.error?waiter.reject(Error(packet.error.message)):waiter.resolve(packet.result)}}else if(packet.method==='Runtime.exceptionThrown')results.errors.push(packet.params.exceptionDetails)};
 const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});
 const evaluate=async expression=>{const response=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description||response.exceptionDetails.text);return response.result?.value};
 return{call,evaluate,close:()=>ws.close()};
}
async function until(expression,label){for(let n=0;n<80;n++){if(await client.evaluate(expression))return;await delay(100)}throw Error('Timeout: '+label)}
async function check(name,expression){const value=await client.evaluate(expression);assert.equal(value,true,name+' ['+JSON.stringify(value)+']');results.checks.push({name,pass:true});console.log('PASS '+name)}
async function screenshot(name){const shot=await client.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifact,name),Buffer.from(shot.data,'base64'))}
async function main(){
 const {createServer}=process.env.SPALE_PROTECT_BROWSER==='1' ? {createServer:(await import('./protect-browser-fixture.mjs')).createProtectedFixtureServer} : await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')).href);
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port,strictPort:true,hmr:false},logLevel:'warn',
 optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','zustand','lucide-react']},
 plugins:[{name:'bootstrap-ui-fixture',enforce:'pre',transform(_code,id){const clean=id.split('?')[0].replaceAll('\\','/');if(clean===path.join(repo,'src/renderer/App.tsx').replaceAll('\\','/'))return {code:workspaceStub,map:null};if(clean.endsWith('/src/renderer/stores/project-store.ts'))return {code:failureProjectStub,map:null};if(clean.endsWith('/src/renderer/stores/file-explorer-store.ts'))return {code:failureFileStub,map:null}},configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url?.split('?')[0]==='/__startup-network-failure.js'){res.statusCode=503;res.end('Fixture startup network interruption');return;}const route=req.url?.split('?')[0];if(route!=='/__bootstrap-ui.html'&&route!=='/__startup-fault.html')return next();try{const html=await vite.transformIndexHtml(req.url,route==='/__startup-fault.html'?startupFaultHtml:fixtureHtml);res.statusCode=200;res.setHeader('Content-Type','text/html');res.end(html)}catch(error){next(error)}})}}]});
 await server.listen(); port=server.httpServer.address().port;
 const profile=path.join(artifact,'chrome-profile-'+Date.now());
 browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-default-apps','--disable-extensions','--disable-sync','--window-size=1200,900','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
 browser.once('exit',()=>{browserExited=true});browser.stderr.on('data',data=>fs.appendFileSync(path.join(artifact,'chrome.log'),data));
 results.browser={pid:browser.pid,profile,executable:chrome,headless:true};results.server={port,pid:process.pid};
 let target;for(let n=0;n<80;n++){try{const activePort=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];cdpPort=Number(activePort);if(!Number.isInteger(cdpPort)||cdpPort<=0)throw Error('Invalid owned browser port');const targets=await(await fetch('http://127.0.0.1:'+cdpPort+'/json/list')).json();target=targets.find(t=>t.type==='page');if(target)break}catch{}await delay(100)}
 assert.ok(target,'isolated Chrome CDP page');results.browser.cdpPort=cdpPort;client=await connect(target);await client.call('Runtime.enable');await client.call('Page.enable');
 await client.call('Emulation.setDeviceMetricsOverride',{width:1200,height:900,deviceScaleFactor:1,mobile:false});
 await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__bootstrap-ui.html'});
 await until('!!window.__fixture?.ready && window.__fixture.counts().beforeClose===1','bootstrap mounted');
 await until('__fixture.workspaceRequested===true','workspace requested without any gate');
 await check('the workspace is requested directly and shows the splash while it loads','__fixture.workspaceModuleLoads===1 && !document.querySelector("#workspace-stub") && !!document.querySelector(".splash")');
 await client.evaluate('__fixture.emit("beforeClose");true');
 await check('native close is confirmed during pending lazy workspace import','__fixture.closeConfirm===1 && __fixture.counts().beforeClose===1');
 await client.evaluate('(async()=>{__fixture.commitWorkspace();__fixture.emit("beforeClose");return true})()');
 await check('layout commit blocks cold auto-confirm before passive close handoff','__fixture.closeConfirm===1&&__fixture.workspaceClose===0');
 await client.evaluate('__releaseWorkspace();true');
 await until('!!document.querySelector("#workspace-stub") && __fixture.counts().beforeClose===1','workspace handoff');
 await delay(100);
 await client.evaluate('__fixture.emit("beforeClose");true');
 await check('workspace receives close after commit without cold auto-confirm','__fixture.workspaceClose===1 && __fixture.closeConfirm===1');
 results.subscriptionHistory=await client.evaluate('__fixture.subscriptions');results.calls=await client.evaluate('__fixture.calls');
 await client.evaluate('__fixture.root.unmount();true');await delay(100);
 await check('final unmount removes every mocked native listener','Object.values(__fixture.counts()).every(count=>count===0)');
 await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__bootstrap-ui.html?missingBridge=1'});
 await until('!!document.querySelector("[role=alert]")','missing desktop bridge fallback');
 await check('missing desktop bridge remains visible without loading workspace','document.body.innerText.includes("could not connect to the desktop")&&__fixture.workspaceModuleLoads===0');
 assert.deepEqual(results.errors,[],'no browser runtime exceptions');
 await client.evaluate('sessionStorage.clear();true');
 await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__startup-fault.html?fault=network'});
 await until('window.__fault?.loads===3 && !!document.querySelector("[role=alert]")','two startup reloads then fallback');
 await delay(1500);
 await check('network import failure stops at two automatic reloads with visible fallback','__fault.loads===3&&document.body.innerText.includes("could not finish loading")&&JSON.parse(sessionStorage.getItem("spalestudio:startup-reloads:v1")).attempts===2');
 await client.evaluate('sessionStorage.clear();true');
 await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__startup-fault.html?fault=recovery'});
 await until('window.__fault?.loads===2 && !!document.querySelector("textarea")','network recovery successfully commits workspace');
 await check('successful retry renders workspace and retains its consumed budget','document.querySelector("textarea").value==="Dirty workspace fixture"&&JSON.parse(sessionStorage.getItem("spalestudio:startup-reloads:v1")).attempts===1');
 await client.evaluate('__fault.fail();true');
 await until('!!document.querySelector("[role=alert]")','postcommit error fallback');
 await delay(1500);
 await check('postcommit module failure never reloads dirty work','__fault.loads===2&&JSON.parse(sessionStorage.getItem("spalestudio:startup-reloads:v1")).attempts===1');
 await check('postcommit fallback retains one guarded native close owner','__fault.closeListeners.size===1');
 await client.evaluate('__fault.editorDirty=true;for(const cb of __fault.closeListeners)cb();true');
 await until('document.body.innerText.includes("Unsaved editor files")','dirty editor close denial');
 await check('postcommit dirty editor cannot reach a stale project close/save','__fault.closed===0&&__fault.guardCalls===0');
 await client.evaluate('__fault.editorDirty=false;__fault.projectDirty=true;for(const cb of __fault.closeListeners)cb();true');
 await until('document.body.innerText.includes("live save view is unavailable")','dirty project close denial');
 await check('postcommit dirty project cannot save a stale workspace snapshot','__fault.closed===0&&__fault.guardCalls===0');
 await client.evaluate('__fault.projectDirty=false;true');
 await client.evaluate('for(const cb of __fault.closeListeners)cb();true');
 await until('__fault.guardCalls===1 && document.body.innerText.includes("kept open")','failed existing close guard');
 await check('failed postcommit persistence blocks native close','__fault.closed===0&&document.body.innerText.includes("important draft save failed")');
 await client.evaluate('__fault.failClose=false;for(const cb of __fault.closeListeners)cb();true');
 await until('__fault.closed===1','successful existing close guard');
 await check('postcommit native close reuses project/draft guard','__fault.guardCalls===2&&__fault.closed===1');
 for(const mode of ['general','unknown']){
   await client.evaluate('sessionStorage.clear();true');
   await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__startup-fault.html?fault='+mode});
   await until('window.__fault?.loads===1&&!!document.querySelector("[role=alert]")',mode+' fallback');
   await delay(1500);
   await check(mode+' errors never automatically reload','__fault.loads===1&&sessionStorage.getItem("spalestudio:startup-reloads:v1")===null');
 }
 results.expectedFaultErrors=results.errors.splice(0);
 results.pass=true;
}
main().catch(error=>{results.pass=false;results.failure=error.stack;console.error(error);process.exitCode=1}).finally(async()=>{
 if(client){try{await client.call('Browser.close');results.cleanup.browserCloseRequested=true}catch(error){results.cleanup.browserCloseError=String(error)}client.close()}
 if(browser){for(let n=0;n<50&&!browserExited;n++)await delay(100);results.cleanup.browserExited=browserExited;if(!browserExited){browser.kill();results.cleanup.forcedRootCleanup=true}}
 if(server){await server.close();results.cleanup.viteClosed=true}
 fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({pass:results.pass,checks:results.checks.length,artifact,cleanup:results.cleanup}));
});
