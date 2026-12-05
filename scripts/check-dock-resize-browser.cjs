const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-dock-resize-'));
const baseline = process.argv.includes('--baseline');
const version = JSON.parse(fs.readFileSync(path.join(repo, 'node_modules/flexlayout-react/package.json'), 'utf8')).version;
const results = { version, baseline, scope: 'Real FlexLayout and browser rectangles; production hook except explicit baseline; no PTY or app', checks: [], measurements: [], errors: [] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, ws, call, evaluate;
const entry = `
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Layout,Model,Actions,DockLocation} from 'flexlayout-react';
${baseline ? 'const useDockResize=()=>{};' : "import {useDockResize} from './src/renderer/components/dock/useDockResize';"}
const f=window.__fixture={redraws:0,mounts:{},unmounts:{},nodes:{},observers:[]};
const NativeObserver=window.ResizeObserver;
window.ResizeObserver=class extends NativeObserver {
  constructor(callback){super(callback);this.targets=new Set();f.observers.push(this)}
  observe(target,options){this.targets.add(target);return super.observe(target,options)}
  unobserve(target){this.targets.delete(target);return super.unobserve(target)}
  disconnect(){this.targets.clear();return super.disconnect()}
};
const redraw=Layout.prototype.redraw;
Layout.prototype.redraw=function(...args){f.redraws++;return redraw.apply(this,args)};
const json=()=>({global:{tabSetEnableTabStrip:false,tabSetMinWidth:0,tabSetMinHeight:0,splitterSize:4},borders:[],layout:{type:'row',id:'row',children:[{type:'tabset',id:'set-a',children:[{type:'tab',id:'panel-a',name:'Probe A',component:'probe'}]}]}});
function Probe({id}) {
  const el=useRef(null);
  useEffect(()=>{f.mounts[id]=(f.mounts[id]||0)+1;f.nodes[id]=el.current;return()=>{f.unmounts[id]=(f.unmounts[id]||0)+1}},[]);
  return <div className='probe' ref={el} data-probe={id}><input defaultValue='retained input'/></div>;
}
const factory=node=><Probe id={node.getId()}/>;
function Fixture(){
  const host=useRef(null),layout=useRef(null);
  const [model,setModel]=useState(()=>Model.fromJson(json()));
  useDockResize(host,layout,model);
  f.model=model;f.replace=()=>setModel(Model.fromJson(model.toJson()));
  f.split=()=>model.doAction(Actions.addNode({type:'tab',id:'panel-b',name:'Probe B',component:'probe'},'set-a',DockLocation.RIGHT,-1));
  useEffect(()=>{f.ready=true},[]);
  return <div id='stage'><aside id='sidebar'/><div id='dock-host' ref={host}><Layout ref={layout} model={model} factory={factory}/></div></div>;
}
const root=createRoot(document.getElementById('root'));root.render(<Fixture/>);
f.unmount=()=>flushSync(()=>root.unmount());
f.frames=(n=8)=>new Promise(resolve=>{const next=()=>--n?requestAnimationFrame(next):resolve();requestAnimationFrame(next)});
f.rect=el=>{const r=el.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};
f.measure=()=>({host:f.rect(document.getElementById('dock-host')),root:f.rect(document.querySelector('.flexlayout__layout')),contents:[...document.querySelectorAll('.flexlayout__tabset_content')].map(f.rect),tabs:[...document.querySelectorAll('.flexlayout__tab')].filter(e=>getComputedStyle(e).display!=='none').map(e=>({...f.rect(e),inlineWidth:e.style.width,inlineHeight:e.style.height})),mounts:{...f.mounts},unmounts:{...f.unmounts},redraws:f.redraws});
f.same=()=>Object.entries(f.nodes).every(([id,node])=>document.querySelector('[data-probe="'+id+'"]')===node);
f.size=(width,height)=>{const e=document.getElementById('stage');e.style.width=width+'px';e.style.height=height+'px'};
f.lateSize=(width,height,index=0)=>{const e=document.querySelectorAll('.flexlayout__tabset_content')[index];e.style.flex='0 0 '+height+'px';e.style.width=width+'px'};
f.clearLate=()=>document.querySelectorAll('.flexlayout__tabset_content').forEach(e=>{e.style.flex='';e.style.width='' });
`;
async function check(name, ok, details) { assert.ok(ok, name + ' ' + JSON.stringify(details)); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function frames() { await evaluate('__fixture.frames()'); }
async function until(expression) { for (let n = 0; n < 100; n++) { if (await evaluate(expression)) return; await delay(50); } throw Error('Timed out: ' + expression); }
function matches(measurement) {
  return measurement.tabs.length === measurement.contents.length && measurement.tabs.every(tab => measurement.contents.some(content =>
    ['x','y','width','height'].every(k => Math.abs(tab[k] - content[k]) <= 1.1)));
}
async function measure(label) {
  const m = await evaluate('__fixture.measure()');
  results.measurements.push({ label, ...m });
  return m;
}
async function fits(label) { await frames(); const m = await measure(label); await check(label, matches(m), m); }
async function main() {
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'tsx', resolveDir: repo, sourcefile: 'dock-resize-fixture.tsx' }, bundle: true, write: false, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent' });
  const css = fs.readFileSync(path.join(repo, 'node_modules/flexlayout-react/style/dark.css'), 'utf8');
  const html = `<!doctype html><html><head><meta charset='utf-8'><style>${css}\nhtml,body{margin:0;background:#151515}#stage{display:flex;position:relative;width:100px;height:101px;margin:18px;overflow:hidden}#sidebar{width:0;flex-shrink:0}#dock-host{flex:1;min-width:0;min-height:0;position:relative;overflow:hidden}.probe{position:absolute;inset:0;background:#234;color:white}.probe input{max-width:80%;margin:8px}.flexlayout__tab{animation:none!important}</style></head><body><div id='root'></div><script src='/fixture.js'></script></body></html>`;
  fs.writeFileSync(path.join(artifact, 'fixture.html'), html);
  fs.writeFileSync(path.join(artifact, 'fixture.js'), bundle.outputFiles[0].contents);
  server = http.createServer((req,res) => { res.setHeader('Content-Type',req.url === '/fixture.js' ? 'text/javascript' : 'text/html'); res.end(req.url === '/fixture.js' ? bundle.outputFiles[0].contents : html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = path.join(artifact, 'chrome');
  const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(chrome, 'Chrome/Edge is available, or set CHROME_PATH');
  browser = spawn(chrome, ['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','--disable-sync','about:blank'], { windowsHide:true, stdio:'ignore' });
  let target, spawnError;
  browser.on('error', error => { spawnError = error; });
  for(let n=0;n<100;n++) { if(spawnError)throw spawnError; try { const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]; target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'); if(target)break; }catch{} await delay(80); }
  assert.ok(target,'Isolated browser target exists');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
  let sequence=0;const pending=new Map();
  ws.onmessage=e=>{const message=JSON.parse(e.data);if(message.id){const job=pending.get(message.id);if(!job)return;pending.delete(message.id);clearTimeout(job.timer);message.error?job.reject(Error(message.error.message)):job.resolve(message.result)}else if(message.method==='Runtime.exceptionThrown')results.errors.push(message.params.exceptionDetails)};
  call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});
  evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value};
  await call('Runtime.enable');await call('Page.enable');await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1200,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
  await until('!!window.__fixture?.ready && !!document.querySelector("[data-probe]")');
  await fits('Initial 100 by 101 host has matching real tab geometry');
  await evaluate('__fixture.size(1335,990)');await fits('Tiny host expands to 1335 by 990 without a model action');
  await evaluate('__fixture.lateSize(260,450)');await frames();
  const late=await measure('Late child resize while host and layout root are unchanged');
  if(baseline){
    await check('Baseline reproduces stale inline tab size after content-only resize',!matches(late),late);
    await evaluate('__fixture.clearLate();__fixture.replace()');await frames();
    await measure('Stock FlexLayout model replacement mount behavior without hook');
    return;
  }
  await check('Content-only size changes update absolute tab geometry',matches(late),late);
  await evaluate('__fixture.clearLate()');await fits('Removing late child constraints restores full content geometry');
  await evaluate('__fixture.size(0,0)');await frames();await evaluate('__fixture.size(1335,990)');await fits('Collapsed host recovers from zero dimensions');
  for(const [width,height] of [[480,300],[100,101],[1420,1050],[260,500],[1100,760]]){await evaluate('__fixture.size('+width+','+height+')');await fits('Repeated host resize '+width+' by '+height);}
  await evaluate('document.querySelector("#sidebar").style.width="315px"');await fits('Sidebar expansion changes host width without window resize');
  await evaluate('document.querySelector("#sidebar").style.width="0px";document.querySelector("#stage").style.marginLeft="160px"');await fits('Host moves and sidebar collapses without remounting panels');
  await evaluate('document.querySelector("#stage").style.display="none"');await frames();await evaluate('document.querySelector("#stage").style.display="flex";window.dispatchEvent(new PageTransitionEvent("pageshow"));window.dispatchEvent(new Event("focus"))');await fits('Hidden host returns with restored geometry');
  await check('Resize and visibility changes preserve original panel DOM and input',await evaluate('__fixture.same()&&__fixture.mounts["panel-a"]===1&&!__fixture.unmounts["panel-a"]&&document.querySelector("input").value==="retained input"'));
  await evaluate('__fixture.replace()');await fits('Replacing model with preserved IDs measures the current model');
  await evaluate('__fixture.generationMounts={...__fixture.mounts};__fixture.generationUnmounts={...__fixture.unmounts}');
  await evaluate('__fixture.split();undefined');await fits('New tabset created by a model action is measured');
  await evaluate('__fixture.lateSize(220,310,1)');await fits('Observer discovers content added after a model action');
  await check('Resizing the new model and adding a tab preserve its existing panel DOM',await evaluate('__fixture.same()&&__fixture.mounts["panel-a"]===__fixture.generationMounts["panel-a"]&&__fixture.mounts["panel-b"]===1&&JSON.stringify(__fixture.unmounts)===JSON.stringify(__fixture.generationUnmounts)'));
  await evaluate('__fixture.clearLate()');await frames();
  const beforeBurst=await evaluate('__fixture.redraws');
  await evaluate('for(let n=0;n<60;n++){window.dispatchEvent(new Event("resize"));window.dispatchEvent(new Event("focus"));window.dispatchEvent(new PageTransitionEvent("pageshow"))}');await frames();
  const burst=await evaluate('__fixture.redraws')-beforeBurst;
  await check('Restore event burst is coalesced into bounded redraws',burst>0&&burst<=4,{burst});
  await frames();const idle=await evaluate('__fixture.redraws');await delay(600);
  await check('Idle layout has no redraw loop',await evaluate('__fixture.redraws')===idle,{before:idle,after:await evaluate('__fixture.redraws')});
  const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'resized.png'),Buffer.from(shot.data,'base64'));
  const cleanup=await evaluate('(()=>{const hook=__fixture.observers.filter(o=>[...o.targets].some(e=>e.id==="dock-host"));window.dispatchEvent(new Event("focus"));const before=__fixture.redraws;__fixture.unmount();return{before,hookCount:hook.length,disconnected:hook.every(o=>o.targets.size===0)}})()');
  await check('Unmount disconnects real host observers',cleanup.hookCount>=1&&cleanup.disconnected,cleanup);
  await evaluate('window.dispatchEvent(new Event("resize"));window.dispatchEvent(new Event("focus"));window.dispatchEvent(new PageTransitionEvent("pageshow"))');await frames();
  await check('Unmount cancels scheduled redraw and removes restore listeners',await evaluate('__fixture.redraws')===cleanup.before);
  assert.deepEqual(results.errors,[],'No browser exceptions');
}
main().catch(error=>{results.errors.push(String(error.stack||error));console.error(error);process.exitCode=1}).finally(async()=>{
  if(call)try{await call('Browser.close')}catch{}
  if(ws)ws.close();
  if(browser){for(let n=0;n<40&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}
  if(server)await new Promise(resolve=>server.close(resolve));
  fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({checks:results.checks.length,errors:results.errors.length,baseline,artifact}));
});
