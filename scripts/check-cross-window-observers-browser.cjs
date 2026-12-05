const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const esbuild = require('esbuild');
const ts = require('typescript');

const repo = path.resolve(__dirname, '..');
const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-cross-window-observers-'));
const results = { scope: 'Production bridge, native Chromium observers and real popup windows; no Studio or IPC', checks: [], errors: [] };
const sourceArg = process.argv.indexOf('--source');
let bridge = "import {installCrossWindowObservers} from './src/renderer/lib/cross-window-observers';";
if (sourceArg >= 0) {
  const sourcePath = path.resolve(process.argv[sourceArg + 1]);
  const source = fs.readFileSync(sourcePath, 'utf8');
  const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'installCrossWindowObservers');
  assert.ok(fn, 'Original production installation function exists');
  bridge = fn.getText(ast);
  results.source = sourcePath;
}
const entry = `
${bridge}
const f=window.__fixture={ready:false,errors:[],resize:[],intersection:[],windows:[]};
const error=event=>f.errors.push(event.message);
window.addEventListener('error',error);
f.frames=(n=4)=>new Promise(resolve=>{const tick=()=>--n?requestAnimationFrame(tick):resolve();requestAnimationFrame(tick)});
f.element=(doc,id,width)=>{const el=doc.createElement('div');el.id=id;el.style.cssText='width:'+width+'px;height:30px;margin:10px;background:teal';doc.body.append(el);return el};
f.open=async()=>{
  const child=window.open('/popout?'+f.windows.length,'observer-fixture-'+f.windows.length,'popup,width=480,height=320');
  if(!child)throw Error('Isolated fixture popup did not open');
  f.windows.push(child);
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Popup load timeout')),5000);child.addEventListener('load',()=>{clearTimeout(timer);resolve()},{once:true})});
  child.addEventListener('error',error);child.document.body.style.margin='0';return child;
};
f.prepare=async()=>{
  f.popout=await f.open();
  installCrossWindowObservers();
  const resizeConstructor=window.ResizeObserver,intersectionConstructor=window.IntersectionObserver;
  installCrossWindowObservers();installCrossWindowObservers();
  f.idempotent=resizeConstructor===window.ResizeObserver&&intersectionConstructor===window.IntersectionObserver;
  f.mainTarget=f.element(document,'main-target',100);
  f.popoutTarget=f.element(f.popout.document,'popout-target',140);
  f.ro=new ResizeObserver(function(entries,observer){f.resize.push(...entries.map(entry=>({id:entry.target.id,width:entry.contentRect.width,instance:observer===f.ro,receiver:this===f.ro}))) });
  f.io=new IntersectionObserver(function(entries,observer){f.intersection.push(...entries.map(entry=>({id:entry.target.id,visible:entry.isIntersecting,instance:observer===f.io,receiver:this===f.io}))) });
  for(const target of [f.mainTarget,f.popoutTarget]){f.ro.observe(target);f.io.observe(target)}
};
f.resizeBoth=()=>{f.mainTarget.style.width='170px';f.popoutTarget.style.width='210px'};
f.hideBoth=()=>{f.mainTarget.style.position='fixed';f.mainTarget.style.top='10000px';f.popoutTarget.style.position='fixed';f.popoutTarget.style.top='10000px'};
f.showBoth=()=>{f.mainTarget.style.position='';f.mainTarget.style.top='';f.popoutTarget.style.position='';f.popoutTarget.style.top=''};
f.explicitRoots=async()=>{
  const doc=f.popout.document;
  const root=doc.createElement('div');root.style.cssText='width:200px;height:80px;overflow:auto';doc.body.append(root);
  const target=doc.createElement('div');target.style.cssText='width:30px;height:30px';root.append(target);
  const spacer=doc.createElement('div');spacer.style.height='250px';root.append(spacer);
  f.rootEntries=[];f.docEntries=[];
  f.rootObserver=new IntersectionObserver(entries=>f.rootEntries.push(...entries.map(e=>e.isIntersecting)),{root});
  f.docObserver=new IntersectionObserver(entries=>f.docEntries.push(...entries.map(e=>e.isIntersecting)),{root:doc});
  f.rootObserver.observe(target);f.docObserver.observe(target);
  f.root=root;f.rootTarget=target;
};
f.stopRoots=async()=>{
  f.rootObserver.unobserve(f.rootTarget);f.docObserver.unobserve(f.rootTarget);
  const before=[f.rootEntries.length,f.docEntries.length];f.rootTarget.style.display='none';
  await f.frames();f.rootObserver.disconnect();f.docObserver.disconnect();f.root.remove();return before;
};
f.adopt=async()=>{
  f.adoptEntries=[];f.adopted=f.element(f.popout.document,'adopted',90);
  f.adoptObserver=new ResizeObserver(entries=>f.adoptEntries.push(...entries.map(e=>e.contentRect.width)));
  f.adoptObserver.observe(f.adopted);
};
f.moveAdopted=()=>{document.body.append(document.adoptNode(f.adopted));f.adoptObserver.observe(f.adopted);f.adopted.style.width='125px'};
f.stopAdopted=async()=>{f.popout.document.body.append(f.popout.document.adoptNode(f.adopted));f.adoptObserver.unobserve(f.adopted);const count=f.adoptEntries.length;f.adopted.style.width='155px';await f.frames();f.adoptObserver.disconnect();f.adopted.remove();return count};
f.disconnect=async()=>{
  f.ro.disconnect();f.io.disconnect();f.ro.disconnect();f.io.disconnect();
  const before=[f.resize.length,f.intersection.length];f.mainTarget.style.width='230px';f.popoutTarget.style.width='250px';f.hideBoth();
  await f.frames();return before;
};
f.reopen=async()=>{
  f.popout.close();f.popout=await f.open();installCrossWindowObservers(f.popout);
  f.popoutTarget=f.element(f.popout.document,'reopened-target',180);
  f.ro.observe(f.popoutTarget);f.io.observe(f.popoutTarget);
  f.reverse=[];f.reverseObserver=new f.popout.ResizeObserver(entries=>f.reverse.push(...entries.map(e=>e.contentRect.width)));
  f.reverseObserver.observe(f.mainTarget);
};
f.cleanup=()=>{f.ro?.disconnect();f.io?.disconnect();f.reverseObserver?.disconnect();f.rootObserver?.disconnect();f.docObserver?.disconnect();f.adoptObserver?.disconnect();for(const win of f.windows)if(!win.closed)win.close()};
f.ready=true;
`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let server, browser, ws, call, evaluate;
function check(name, condition, detail) {
  assert.ok(condition, name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)));
  results.checks.push({ name, pass: true }); console.log('PASS ' + name);
}
async function until(expression, label) {
  for (let n = 0; n < 100; n++) { if (await evaluate(expression)) return; await delay(60); }
  throw Error('Timed out: ' + label);
}
async function main() {
  const bundle = await esbuild.build({ stdin: { contents: entry, loader: 'ts', resolveDir: repo, sourcefile: 'cross-window-observers-fixture.ts' }, bundle: true, write: false, platform: 'browser', format: 'iife', logLevel: 'silent' });
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>Observer regression</title></head><body><script src="/fixture.js"></script></body></html>';
  fs.writeFileSync(path.join(artifact, 'fixture.js'), bundle.outputFiles[0].contents);
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/fixture.js' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/fixture.js' ? bundle.outputFiles[0].contents : req.url.startsWith('/popout') ? '<!doctype html><html><body></body></html>' : html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(candidate => candidate && fs.existsSync(candidate));
  assert.ok(chrome, 'Chrome/Edge available, or set CHROME_PATH');
  const profile = path.join(artifact, 'chrome');
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-popup-blocking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  results.browser = { executable: chrome, pid: browser.pid, profile };
  let target, spawnError;
  browser.on('error', error => { spawnError = error; });
  for (let n = 0; n < 100; n++) {
    if (spawnError) throw spawnError;
    try { const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(item => item.type === 'page'); if (target) break; } catch {}
    await delay(60);
  }
  assert.ok(target, 'Isolated Chromium target exists');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) { const job = pending.get(message.id); if (!job) return; pending.delete(message.id); clearTimeout(job.timer); message.error ? job.reject(Error(message.error.message)) : job.resolve(message.result); }
    else if (message.method === 'Runtime.exceptionThrown') results.errors.push(message.params.exceptionDetails);
  };
  call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; };
  await call('Runtime.enable'); await call('Page.enable');
  await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
  await until('!!window.__fixture?.ready', 'fixture ready');
  await evaluate('__fixture.prepare()');
  check('Repeated installation preserves constructors', await evaluate('__fixture.idempotent'));
  await until('__fixture.resize.some(e=>e.id==="main-target"&&e.width===100)&&__fixture.resize.some(e=>e.id==="popout-target"&&e.width===140)', 'native initial resize delivery');
  check('Main and popup ResizeObservers deliver real geometry', true);
  await until('__fixture.intersection.some(e=>e.id==="main-target"&&e.visible)&&__fixture.intersection.some(e=>e.id==="popout-target"&&e.visible)', 'native intersection delivery');
  check('Main and popup IntersectionObservers deliver visible targets', true);
  check('Native callbacks receive the public wrapper and receiver', await evaluate('[...__fixture.resize,...__fixture.intersection].every(e=>e.instance&&e.receiver)'));
  await evaluate('__fixture.resizeBoth()');
  await until('__fixture.resize.some(e=>e.id==="main-target"&&e.width===170)&&__fixture.resize.some(e=>e.id==="popout-target"&&e.width===210)', 'changed native geometry');
  check('Both documents report subsequent real resizes', true);
  await evaluate('__fixture.hideBoth()');
  await until('__fixture.intersection.some(e=>e.id==="main-target"&&!e.visible)&&__fixture.intersection.some(e=>e.id==="popout-target"&&!e.visible)', 'targets outside viewports');
  check('Each document reports its own viewport intersection changes', true);
  await evaluate('__fixture.showBoth();__fixture.explicitRoots()');
  await until('__fixture.rootEntries.includes(true)&&__fixture.docEntries.includes(true)', 'explicit element and document roots');
  check('Foreign Element and Document roots deliver native intersections', true);
  const rootBefore = await evaluate('__fixture.stopRoots()');
  check('Explicit roots stop delivering after unobserve', await evaluate('__fixture.rootEntries.length===' + rootBefore[0] + '&&__fixture.docEntries.length===' + rootBefore[1]));
  await evaluate('__fixture.adopt()'); await until('__fixture.adoptEntries.includes(90)', 'adoption source resize');
  await evaluate('__fixture.moveAdopted()'); await until('__fixture.adoptEntries.includes(125)', 'adoption destination resize');
  check('Reobserving an adopted element measures its new document', true);
  const adoptedBefore = await evaluate('__fixture.stopAdopted()');
  check('Unobserve finds adopted elements using their registration owner', await evaluate('__fixture.adoptEntries.length===' + adoptedBefore));
  const before = await evaluate('__fixture.disconnect()');
  check('Repeated disconnect stops both families across all documents', await evaluate('__fixture.resize.length===' + before[0] + '&&__fixture.intersection.length===' + before[1]));
  await evaluate('__fixture.reopen()');
  await until('__fixture.resize.some(e=>e.id==="reopened-target"&&e.width===180)&&__fixture.intersection.some(e=>e.id==="reopened-target"&&e.visible)&&__fixture.reverse.includes(230)', 'reopened independently patched popup');
  check('Observers work after popup close/reopen and foreign installation', true);
  check('A patched popup observer can measure the main document', await evaluate('__fixture.reverse.includes(230)'));
  check('Fixture has no main/popup window errors', await evaluate('__fixture.errors.length===0'), await evaluate('__fixture.errors'));
  assert.deepEqual(results.errors, [], 'No browser runtime exceptions');
}
main().catch(error => { results.errors.push(String(error.stack || error)); console.error(error); process.exitCode = 1; }).finally(async () => {
  if (evaluate) try { await evaluate('__fixture.cleanup()'); } catch {}
  if (call) try { await call('Browser.close'); } catch {}
  if (ws) ws.close();
  if (browser) { for (let n = 0; n < 40 && browser.exitCode === null; n++) await delay(100); if (browser.exitCode === null) browser.kill(); }
  if (server) await new Promise(resolve => server.close(resolve));
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ checks: results.checks.length, errors: results.errors.length, artifact }));
});
