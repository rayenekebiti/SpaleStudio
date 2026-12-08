const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

// The "All in GUI" button of the top bar, in a real browser: the production button, store and actions,
// with only the shell around them (which surface is shown, the dock) stood in for.
const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-space-gui-'));
fs.mkdirSync(artifact, { recursive: true });
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const surfacesStub = "import React from 'react';const seen=new Set();window.__fixture.surfaceChanged=()=>{for(const bump of seen)bump(n=>n+1);};export function useActiveSurface(){const [,bump]=React.useState(0);React.useEffect(()=>{seen.add(bump);return()=>{seen.delete(bump);};},[]);return window.__fixture.surface;}";
const dockStub = "const state={get model(){return{getNodeById:()=>null}},addDockTab(){},removeTab(){}};export const useDockStore={getState:()=>state};";
const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>All in GUI</title>
<style>html,body{margin:0;background:var(--bg-void,#050505)}#bar{display:flex;align-items:center;justify-content:flex-end;height:38px;padding:0 12px;background:var(--bg-primary);border-bottom:1px solid var(--border-secondary);font:13px var(--font-sans)}</style></head>
<body><div id="frame" style="width:1280px"><div id="root"></div></div><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';
const f=window.__fixture={surface:'space'};
window.spalestudio=new Proxy({},{get(target,key){if(typeof key!=='string'||key==='then'||key==='toJSON')return undefined;return()=>key.startsWith('on')?()=>{}:Promise.resolve(undefined);}});
const {useTerminalStore}=await import('/stores/terminal-store.ts');f.store=useTerminalStore;
const {useSshLaunchStore}=await import('/lib/ssh-launch.ts');f.remote=useSshLaunchStore;
const {SpaceGuiButton}=await import('/components/layout/SpaceGuiButton.tsx');
const {SpaceEditButton}=await import('/components/layout/SpaceEditButton.tsx');
const tile=(id,over)=>({id,type:'agent',name:id,cliId:'claude',cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true,...over});
f.tile=tile;
useTerminalStore.setState({sessions:[tile('a'),tile('b',{guiMode:true}),tile('c',{cliId:'codex'}),{id:'s',type:'terminal',name:'Shell',cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true},tile('bg',{background:true}),tile('own',{chatOwned:true})],activeId:'a'});
f.faces=()=>useTerminalStore.getState().sessions.map(s=>s.id+':'+(s.guiMode?'gui':'term')).join(' ');
f.button=()=>document.querySelector('.topbar-gui-btn');
createRoot(document.getElementById('root')).render(React.createElement('div',{id:'bar',className:'topbar'},React.createElement('div',{className:'topbar-actions',style:{display:'flex',alignItems:'center'}},React.createElement(SpaceGuiButton),React.createElement(SpaceEditButton))));
f.ready=true;
</script></body></html>`;

const results = { at: new Date().toISOString(), checks: [], errors: [] };
let server, browser, client;
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const packet = JSON.parse(event.data);
    if (packet.id) {
      const waiter = pending.get(packet.id);
      if (waiter) { pending.delete(packet.id); clearTimeout(waiter.timer); packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result); }
    } else if (packet.method === 'Runtime.exceptionThrown') results.errors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function until(expression, label) { for (let n = 0; n < 200; n++) { if (await client.evaluate(expression) === true) return; await delay(50); } throw Error('Timeout: ' + label + ' [' + JSON.stringify(await client.evaluate(expression).catch(error => String(error))) + '] page errors: ' + JSON.stringify(results.errors)); }
async function check(name, expression) { const value = await client.evaluate(expression); assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push(name); console.log('PASS ' + name); }
const run = expression => client.evaluate('(()=>{' + expression + ';return true})()');
async function screenshot(name) {
  for (const theme of ['graphite', 'void', 'light']) {
    await client.evaluate('document.documentElement.dataset.theme=' + JSON.stringify(theme) + ';true');
    await delay(260);
    const shot = await client.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 60, scale: 2 } });
    fs.writeFileSync(path.join(artifact, name + '-' + theme + '.png'), Buffer.from(shot.data, 'base64'));
  }
  await client.evaluate('document.documentElement.dataset.theme="graphite";true');
}

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'space-gui-fixture', enforce: 'pre', load(id) {
    const clean = id.split('?')[0].replaceAll('\\', '/');
    if (clean.endsWith('/src/renderer/lib/surfaces.ts')) return { code: surfacesStub, map: null };
    if (clean.endsWith('/src/renderer/stores/dock-store.ts')) return { code: dockStub, map: null };
  }, configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__space-gui.html') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, html)); } catch (error) { next(error); }
    });
  } }] });
  await server.listen();
  const profile = path.join(artifact, 'profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1280,400', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target;
  for (let n = 0; n < 80 && !target; n++) {
    try { const cdp = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); target = (await (await fetch('http://127.0.0.1:' + cdp + '/json/list')).json()).find(t => t.type === 'page'); } catch { }
    if (!target) await delay(100);
  }
  assert.ok(target, 'browser target');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 400, deviceScaleFactor: 1, mobile: false });
  await client.call('Page.navigate', { url: server.resolvedUrls.local[0] + '__space-gui.html' });
  await until('window.__fixture?.ready===true&&!!__fixture.button()', 'the bar with its button');

  await check('with an agent still in its terminal the button offers the GUI for all, by name and filled', '(()=>{const b=__fixture.button();const r=[b.textContent==="All in GUI",b.getAttribute("aria-pressed")==="false",getComputedStyle(b).backgroundColor!==getComputedStyle(document.querySelector(".topbar-space-btn")).backgroundColor,b.compareDocumentPosition(document.querySelector(".topbar-space-btn"))===Node.DOCUMENT_POSITION_FOLLOWING];return r.every(Boolean)||r})()');
  await screenshot('all-in-gui');
  await run('__fixture.button().click()');
  await check('one click puts every agent of the Space in its GUI, and nothing else', '__fixture.faces()==="a:gui b:gui c:gui s:term bg:term own:term"||__fixture.faces()');
  await until('__fixture.button().textContent==="All in terminals"', 'the way back');
  await check('once they all show their GUI the button is the way back, and says so', '__fixture.button().getAttribute("aria-pressed")==="true"&&__fixture.button().title.includes("back to its terminal")');
  await screenshot('all-in-terminals');
  await run('__fixture.store.getState().setGuiMode("c",false)');
  await until('__fixture.button().textContent==="All in GUI"', 'one agent back in its terminal');
  await run('__fixture.button().click()');
  await until('__fixture.button().textContent==="All in terminals"', 'all in GUI again');
  await run('__fixture.button().click()');
  await check('the second click sends every agent back to its terminal', '__fixture.faces()==="a:term b:term c:term s:term bg:term own:term"||__fixture.faces()');
  await run('__fixture.remote.setState({cliBySession:{s:"claude"}})');
  await run('__fixture.button().click()');
  await check('a shell an agent was started in on another computer counts as an agent', '__fixture.faces()==="a:gui b:gui c:gui s:gui bg:term own:term"||__fixture.faces()');
  await run('document.getElementById("frame").style.width="1000px"');
  await until('__fixture.button().classList.contains("is-compact")&&__fixture.button().textContent===""', 'a narrow bar');
  await check('in a narrow bar the button keeps its place as an icon with its name for a screen reader', '__fixture.button().getAttribute("aria-label")==="All in terminals"&&__fixture.button().getBoundingClientRect().width===30');
  await screenshot('narrow');
  await run('document.getElementById("frame").style.width="1280px"');
  await run('__fixture.surface="chat";__fixture.surfaceChanged()');
  await until('!__fixture.button()', 'another surface');
  await run('__fixture.surface="space";__fixture.surfaceChanged()');
  await until('!!__fixture.button()', 'the Space again');
  await run('__fixture.remote.setState({cliBySession:{}});__fixture.store.setState({sessions:__fixture.store.getState().sessions.filter(s=>s.id==="s"||s.id==="bg")})');
  await until('!__fixture.button()', 'a Space with no agent');
  await check('the button is there only where there is an agent to switch: on the Space, with at least one agent tile', '!__fixture.button()');

  assert.deepEqual(results.errors, [], 'page errors');
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ pass: true, checks: results.checks.length, artifact }));
}

main().catch(error => {
  console.error('FAIL ' + (error && error.message ? error.message : error));
  if (results.errors.length) console.error('Page errors: ' + JSON.stringify(results.errors, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  try { client?.close(); } catch { }
  try { browser?.kill(); } catch { }
  try { await server?.close(); } catch { }
});
