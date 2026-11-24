const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const ts = require('typescript');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-dock-back-'));
const results = { checks: [], measurements: [], errors: [], scope: 'Production dock store and hook, real FlexLayout; inert terminal contents, no native IPC' };
const delay = ms => new Promise(r => setTimeout(r, ms));
let browser, server, ws, call, evaluate;
const source = fs.readFileSync(path.join(repo, 'src/renderer/stores/dock-store.ts'), 'utf8');
const ast = ts.createSourceFile('dock-store.ts', source, ts.ScriptTarget.Latest, true);
const body = ast.statements.filter(n => !ts.isImportDeclaration(n)).map(n => n.getText(ast)).join('\n');
const entry = `
import React,{useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {create} from 'zustand';
import {Layout,Model,Actions,DockLocation,TabNode,TabSetNode} from 'flexlayout-react';
import {useDockResize} from './src/renderer/components/dock/useDockResize';
import {gridShape} from './src/renderer/stores/grid-shape';
const state={sessions:[],activeId:null};
const useTerminalStore={getState:()=>state};
const useRightPanelStore={getState:()=>({})};
const pendingScrollback=new Map(),terminalSerializeAddons=new Map();
const withoutChatDockTabs=v=>v,isChatDockTab=()=>false,retireEmulatorDockTabs=()=>[];
const confirmRightPanelClose=async()=>true,consumeRightPanelCloseApproval=()=>true,requestExplorerFocus=()=>{};
${body}
const f=window.f={dock:()=>useDockStore.getState(),state,pendingScrollback,terminalSerializeAddons};
f.seed=(ids)=>{f.dock().resetModel();state.sessions=ids.map(id=>({id,name:id}));f.dock().arrangeTerminalGrid(ids.map(sessionId=>({sessionId,name:sessionId})),ids[0])};
f.detach=id=>{f.dock().model.doAction(Actions.deleteTab('dock_terminal_'+id));f.dock().arrangeTerminalGrid(state.sessions.filter(s=>s.id!==id).map(s=>({sessionId:s.id,name:s.name})),null)};
f.back=id=>f.dock().addDockTab('dock_terminal_'+id,'Terminal','terminal',{sessionId:id});
f.frames=()=>new Promise(r=>{let n=12;const step=()=>--n?requestAnimationFrame(step):r();requestAnimationFrame(step)});
f.rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};
f.measure=()=>({host:f.rect(document.querySelector('#host')),contents:[...document.querySelectorAll('.flexlayout__tabset_content')].map(f.rect),tabs:[...document.querySelectorAll('.flexlayout__tab')].filter(e=>getComputedStyle(e).display!=='none').map(f.rect),json:f.dock().model.toJson()});
f.mounts={};
function Probe({node}){const id=node.getId();React.useEffect(()=>{f.mounts[id]=(f.mounts[id]||0)+1},[]);return <div className='probe'>{node.getName()}<input defaultValue='Terminal fixture'/></div>}
function Fixture(){const host=useRef(null),layout=useRef(null),model=useDockStore(s=>s.model);useDockStore(s=>s._version);useDockResize(host,layout,model);return <div id='host' ref={host}><Layout ref={layout} model={model} factory={node=><Probe node={node}/>}/></div>}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;
async function run(name, code, count) {
  await evaluate('(async()=>{' + code + '})()'); await evaluate('f.frames()');
  const m = await evaluate('f.measure()');
  results.measurements.push({ name, ...m });
  assert.equal(m.tabs.length, count, name + ' tab count');
  assert.equal(m.contents.length, count, name + ' cell count');
  assert.ok(m.tabs.every(tab => m.contents.some(c => ['x','y','width','height'].every(k => Math.abs(tab[k]-c[k]) < 1.1))), name + ' bounds');
  if (count === 1) assert.ok(Math.abs(m.tabs[0].width - m.host.width) < 3, name + ' fills host: ' + JSON.stringify(m));
  results.checks.push(name); console.log('PASS ' + name);
}
async function main() {
  const bundle = await esbuild.build({ stdin:{contents:entry,loader:'tsx',resolveDir:repo},bundle:true,write:false,platform:'browser',format:'iife',logLevel:'silent' });
  const css=fs.readFileSync(path.join(repo,'node_modules/flexlayout-react/style/dark.css'),'utf8');
  const html=`<!doctype html><style>${css}\nhtml,body{margin:0;background:#111;color:white}#host{position:relative;width:1400px;height:850px}.probe{position:absolute;inset:0;border:2px solid #8aa;background:#151515;box-sizing:border-box}.flexlayout__tab{animation:none!important}</style><div id='root'></div><script src='/fixture.js'></script>`;
  server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/fixture.js'?'text/javascript':'text/html');res.end(req.url==='/fixture.js'?bundle.outputFiles[0].contents:html)});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const profile=path.join(artifact,'chrome');
  const exe=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(exe,'Browser available');
  browser=spawn(exe,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','about:blank'],{windowsHide:true,stdio:'ignore'});
  let target,spawnError;browser.on('error',e=>spawnError=e);
  for(let i=0;i<100;i++){if(spawnError)throw spawnError;try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(80)}
  assert.ok(target,'Browser target');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
  let sequence=0;const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')results.errors.push(m.params.exceptionDetails)};
  call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});
  evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value};
  await call('Runtime.enable');await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
  for(let i=0;i<100;i++){if(await evaluate('!!window.f && !!document.querySelector("#host")'))break;await delay(50)}
  await run('One terminal fills host',"f.seed(['one'])",1);
  await run('Sole terminal dock back',"f.detach('one');await f.frames();f.back('one')",1);
  await run('Two terminals',"f.seed(['one','two'])",2);
  await run('Survivor fills host after detach',"f.detach('two')",1);
  await run('Return from a split',"f.back('two')",2);
  await run('Return after closing the other session',"f.detach('two');await f.frames();f.state.sessions=f.state.sessions.filter(s=>s.id==='two');f.dock().arrangeTerminalGrid([],null);await f.frames();f.back('two')",1);
  await run('Repeated detach and return',"for(let i=0;i<5;i++){f.detach('two');await f.frames();f.back('two');await f.frames()}",1);
  await run('Restore adds four terminals one by one',"f.seed(['r1']);await f.frames();f.terminalSerializeAddons.set('r1',{serialize:()=>'buffer of r1'});f.mounts={};const ids=['r1'];for(const id of ['r2','r3','r4']){ids.push(id);f.state.sessions=ids.map(s=>({id:s,name:s}));f.dock().arrangeTerminalGrid(ids.map(sessionId=>({sessionId,name:sessionId})),ids[0]);await f.frames();for(const s of ids)f.terminalSerializeAddons.set(s,{serialize:()=>'buffer of '+s})}",4);
  const mounts = await evaluate('f.mounts');
  assert.deepEqual(mounts, { dock_terminal_r2: 1, dock_terminal_r3: 1, dock_terminal_r4: 1 }, 'each terminal mounts once while the others are added: ' + JSON.stringify(mounts));
  assert.deepEqual(await evaluate('[...f.pendingScrollback.keys()]'), [], 'no replay capture for terminals that stay mounted');
  results.checks.push('Re-tiles keep mounted terminals'); console.log('PASS Re-tiles keep mounted terminals (no remount, no stale capture)');
  await run('Swap keeps both terminals mounted',"f.mounts={};f.dock().swapTerminalCells('r1','r4');await f.frames()",4);
  assert.deepEqual(await evaluate('f.mounts'), {}, 'a swap moves cells without mounting them again');
  results.checks.push('Swap keeps terminals mounted'); console.log('PASS Swap keeps terminals mounted');
  const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'dock-back.png'),Buffer.from(shot.data,'base64'));
  assert.deepEqual(results.errors,[]);
}
main().catch(e=>{results.errors.push(String(e.stack||e));console.error(e);process.exitCode=1}).finally(async()=>{
  if(call)try{await call('Browser.close')}catch{}if(ws)ws.close();
  if(browser){for(let i=0;i<40&&browser.exitCode===null;i++)await delay(100);if(browser.exitCode===null)browser.kill()}
  if(server)await new Promise(r=>server.close(r));
  fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({checks:results.checks.length,artifact,errors:results.errors.length}));
});
