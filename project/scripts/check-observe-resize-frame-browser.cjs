const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-resize-frame-'));
const results = { scope: 'Real browser ResizeObserver; notification burst and late delivery are injected around a real observed resize', checks: [], measurements: {}, errors: [] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, ws, call, evaluate;
const entry = `
import {observeResizeFrame} from './src/renderer/lib/observe-resize-frame';
const f=window.__fixture={errors:[],ready:true};
window.addEventListener('error',event=>{
  f.errors.push(event.message);
  if(event.message.includes('ResizeObserver'))event.preventDefault();
});
const frames=(view,n=3)=>new Promise(resolve=>{const next=()=>--n?view.requestAnimationFrame(next):resolve();view.requestAnimationFrame(next)});
f.selfResize=async mode=>{
  const element=document.createElement('div');element.style.cssText='width:100px;height:24px;background:#e8855a;margin:12px';document.body.append(element);
  const startErrors=f.errors.length;let calls=0,writes=0,dispose=()=>{};
  await new Promise(resolve=>{
    const change=()=>{calls++;if(writes<5){writes++;element.style.width=(100+writes)+'px';}else{dispose();resolve();}};
    if(mode==='direct'){const observer=new ResizeObserver(change);dispose=()=>observer.disconnect();observer.observe(element);}
    else dispose=observeResizeFrame(element,change);
  });
  await frames(window);const width=element.getBoundingClientRect().width;element.remove();
  return{calls,writes,width,errors:f.errors.slice(startErrors)};
};
f.ownerBurst=async()=>{
  const iframe=document.createElement('iframe');iframe.style.cssText='width:320px;height:130px';document.body.append(iframe);
  const view=iframe.contentWindow,doc=iframe.contentDocument;const element=doc.createElement('div');element.style.cssText='width:100px;height:20px';doc.body.append(element);
  const NativeObserver=view.ResizeObserver,request=view.requestAnimationFrame.bind(view),cancel=view.cancelAnimationFrame.bind(view);
  let deliveries=0,requests=0,calls=0,synchronousCalls=0,disconnects=0,dispose=()=>{};
  view.requestAnimationFrame=callback=>{requests++;return request(callback)};
  view.ResizeObserver=class extends NativeObserver{
    constructor(callback){super((entries,observer)=>{deliveries++;for(let n=0;n<8;n++)callback(entries,observer)})}
    disconnect(){disconnects++;return super.disconnect()}
  };
  await new Promise(resolve=>{
    dispose=observeResizeFrame(element,()=>{calls++;dispose();resolve()});synchronousCalls=calls;
  });
  const result={deliveries,requests,calls,synchronousCalls,disconnects};
  view.ResizeObserver=NativeObserver;view.requestAnimationFrame=request;view.cancelAnimationFrame=cancel;iframe.remove();return result;
};
f.cleanup=async()=>{
  const element=document.createElement('div');element.style.cssText='width:110px;height:20px';document.body.append(element);
  const NativeObserver=window.ResizeObserver,request=window.requestAnimationFrame.bind(window),cancel=window.cancelAnimationFrame.bind(window);
  let calls=0,requests=0,cancels=0,disconnects=0,lateFrame=null,dispose=()=>{},settled;
  const delivered=new Promise(resolve=>settled=resolve);
  window.requestAnimationFrame=callback=>{requests++;lateFrame=callback;return request(callback)};
  window.cancelAnimationFrame=id=>{cancels++;return cancel(id)};
  window.ResizeObserver=class extends NativeObserver{
    constructor(callback){super((entries,observer)=>{
      callback(entries,observer); // Real delivery schedules a frame.
      dispose();dispose();element.remove();
      callback(entries,observer); // Already-dispatched stale observer delivery.
      lateFrame?.(performance.now()); // Frame already queued before disposal.
      request(()=>request(()=>request(settled)));
    })}
    disconnect(){disconnects++;return super.disconnect()}
  };
  dispose=observeResizeFrame(element,()=>calls++);await delivered;
  window.ResizeObserver=NativeObserver;window.requestAnimationFrame=request;window.cancelAnimationFrame=cancel;
  return{calls,requests,cancels,disconnects,connected:element.isConnected};
};
f.noWindow=()=>{
  const doc=document.implementation.createHTMLDocument('Detached');let calls=0;
  const dispose=observeResizeFrame(doc.createElement('div'),()=>calls++);dispose();dispose();
  return{noWindow:doc.defaultView===null,calls};
};
`;
function check(name, condition, detail) { assert.ok(condition, name + ' ' + JSON.stringify(detail)); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function main() {
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'ts', resolveDir: repo, sourcefile: 'resize-frame-fixture.ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', logLevel: 'silent' });
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Resize observer frame regression</title></head><body><script src="/fixture.js"></script></body></html>';
  fs.writeFileSync(path.join(artifact, 'fixture.html'), html);fs.writeFileSync(path.join(artifact, 'fixture.js'), bundle.outputFiles[0].contents);
  server = http.createServer((req,res) => { res.setHeader('Content-Type', req.url === '/fixture.js' ? 'text/javascript' : 'text/html');res.end(req.url === '/fixture.js' ? bundle.outputFiles[0].contents : html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = path.join(artifact, 'chrome');
  const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(chrome, 'Chrome/Edge available, or set CHROME_PATH');
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir='+profile, '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-sync', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target, spawnError;browser.on('error', error => { spawnError = error; });
  for (let n=0;n<100;n++) { if(spawnError)throw spawnError;try { const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break; }catch{}await delay(80); }
  assert.ok(target, 'Isolated browser target exists');
  ws = new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  let sequence=0;const pending=new Map();
  ws.onmessage=event=>{const message=JSON.parse(event.data);if(message.id){const job=pending.get(message.id);if(!job)return;pending.delete(message.id);clearTimeout(job.timer);message.error?job.reject(Error(message.error.message)):job.resolve(message.result);}else if(message.method==='Runtime.exceptionThrown')results.errors.push(message.params.exceptionDetails);};
  call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
  evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value;};
  await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
  for(let n=0;n<100;n++){if(await evaluate('!!window.__fixture?.ready'))break;await delay(40);}
  assert.ok(await evaluate('!!window.__fixture?.ready'),'Fixture ready');
  const baseline=results.measurements.baseline=await evaluate('__fixture.selfResize("direct")');
  check('Direct ResizeObserver write reproduces real window error notice',baseline.errors.some(error=>error.includes('ResizeObserver')),baseline);
  check('Baseline resize remains bounded and reaches its intended final size',baseline.writes===5&&baseline.width===105&&baseline.calls===6,baseline);
  const fixed=results.measurements.fixed=await evaluate('__fixture.selfResize("frame")');
  check('Deferred production helper reaches the same final size',fixed.writes===5&&fixed.width===105&&fixed.calls===6,fixed);
  check('Deferred self-resize settles without ResizeObserver window errors',fixed.errors.length===0,fixed);
  const burst=results.measurements.ownerBurst=await evaluate('__fixture.ownerBurst()');
  check('Observation does not invoke an initial synchronous callback',burst.synchronousCalls===0,burst);
  check('Real notification burst coalesces into one callback on target owner window',burst.deliveries===1&&burst.requests===1&&burst.calls===1&&burst.disconnects===1,burst);
  const cleanup=results.measurements.cleanup=await evaluate('__fixture.cleanup()');
  check('Unmount disconnects once and cancels its scheduled owner frame',cleanup.requests===1&&cleanup.cancels===1&&cleanup.disconnects===1&&!cleanup.connected,cleanup);
  check('Late observer/frame deliveries after disposal never invoke the callback',cleanup.calls===0,cleanup);
  const missing=results.measurements.noWindow=await evaluate('__fixture.noWindow()');
  check('An element without a document window has harmless idempotent cleanup',missing.noWindow&&missing.calls===0,missing);
  const unexpected=await evaluate('__fixture.errors.filter(message=>!message.includes("ResizeObserver"))');
  check('Fixture has no unrelated window errors',unexpected.length===0,unexpected);
  assert.deepEqual(results.errors, [], 'No browser runtime exceptions');
}
main().catch(error=>{results.errors.push(String(error.stack||error));console.error(error);process.exitCode=1;}).finally(async()=>{
  if(call)try{await call('Browser.close');}catch{}
  if(ws)ws.close();
  if(browser){for(let n=0;n<40&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill();}
  if(server)await new Promise(resolve=>server.close(resolve));
  fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({checks:results.checks.length,errors:results.errors.length,artifact}));
});
