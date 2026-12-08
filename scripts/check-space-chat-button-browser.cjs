const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

// The top bar's "All in chat" button, the model list's keyboard and the effort dial, in a real browser: the
// production components, store and actions, with only the shell around them (which surface is shown, the dock) stood in for.
const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-space-chat-'));
fs.mkdirSync(artifact, { recursive: true });
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const surfacesStub = "import React from 'react';const seen=new Set();window.__fixture.surfaceChanged=()=>{for(const bump of seen)bump(n=>n+1);};export function useActiveSurface(){const [,bump]=React.useState(0);React.useEffect(()=>{seen.add(bump);return()=>{seen.delete(bump);};},[]);return window.__fixture.surface;}";
const motionStub = "export const noteGathering=()=>{};export const justGathered=()=>false;export const settleStageMotion=()=>{};export const tileElement=()=>null;export const stageMotion=(move,hero,change)=>{change();};";
const dockStub = "const f=window.__fixture;const state={get model(){return{getNodeById:id=>f.dock.has(id)?{id}:null}},addDockTab:(id,name,component,config)=>{f.dock.set(id,{name,component,config});},removeTab:id=>{f.dock.delete(id);}};export const useDockStore={getState:()=>state};";
const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>All in chat</title>
<style>html,body{margin:0;background:var(--bg-void,#050505)}#bar{display:flex;align-items:center;justify-content:flex-end;height:38px;padding:0 12px;background:var(--bg-primary);border-bottom:1px solid var(--border-secondary);font:13px var(--font-sans)}#chips{display:flex;gap:6px;padding:14px 12px;font:13px var(--font-sans);color:var(--text-primary)}</style></head>
<body><div id="frame" style="width:1280px"><div id="root"></div></div><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';import '/components/terminal/agent-session-gui.css';
const f=window.__fixture={surface:'space',dock:new Map(),picked:[],efforts:[]};
window.spalestudio=new Proxy({},{get(target,key){if(typeof key!=='string'||key==='then'||key==='toJSON')return undefined;return()=>key.startsWith('on')?()=>{}:Promise.resolve(undefined);}});
const {useTerminalStore}=await import('/stores/terminal-store.ts');f.store=useTerminalStore;
const {useSshLaunchStore}=await import('/lib/ssh-launch.ts');f.remote=useSshLaunchStore;
const {SpaceChatButton}=await import('/components/layout/SpaceChatButton.tsx');
const {ChipSelect}=await import('/components/terminal/chat-composer.tsx');
const {EffortChip}=await import('/components/terminal/effort-dial.tsx');
const {Popover}=await import('/components/common/Popover.tsx');
const {SpaceEditButton}=await import('/components/layout/SpaceEditButton.tsx');
const tile=(id,over)=>({id,type:'agent',name:id,cliId:'claude',cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true,...over});
f.tile=tile;
useTerminalStore.setState({sessions:[tile('a'),tile('b',{guiMode:true}),tile('c',{cliId:'codex'}),{id:'s',type:'terminal',name:'Shell',cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true},tile('bg',{background:true}),tile('own',{chatOwned:true})],activeId:'a'});
f.places=()=>useTerminalStore.getState().sessions.map(s=>s.id+':'+(s.chatDeck===undefined?'tile':'tab')).join(' ');
f.button=()=>document.querySelector('.topbar-chat-btn');
const MODELS=['Fable','Opus','Sonnet','claude-opus-5','claude-sonnet-4-5','claude-opus-5-5','claude-sonnet-5','claude-haiku-4-5','claude-opus-4-8','claude-sonnet-4-6'].map((title,i)=>({id:'m'+i,title,disabled:i===3}));
const LEVELS=['low','medium','high','xhigh','max'].map(id=>({id}));
const Chips=()=>{const [model,setModel]=React.useState('m0');const [effort,setEffort]=React.useState(f.effortAtStart??'');f.setEffort=setEffort;
 return React.createElement('div',{id:'chips'},
  React.createElement(ChipSelect,{label:'Model',value:model,rows:MODELS,panelTitle:'Claude models',onSelect:id=>{f.picked.push(id);setModel(id);}}),
  React.createElement(ChipSelect,{label:'Few',value:'a',rows:[{id:'a',title:'Alpha'},{id:'b',title:'Beta'},{id:'c',title:'Gamma'}],onSelect:id=>{f.picked.push(id);}}),
  React.createElement(EffortChip,{value:effort,levels:LEVELS,onSelect:id=>{f.efforts.push(id);setEffort(id);}}),
  React.createElement(TeamList));};
const TeamList=()=>{const [open,setOpen]=React.useState(false);const anchor=React.useRef(null);const box=React.useRef(null);React.useEffect(()=>{if(!open)return;const frame=requestAnimationFrame(()=>box.current?.focus());return()=>cancelAnimationFrame(frame);},[open]);
 return React.createElement(React.Fragment,null,React.createElement('button',{ref:anchor,id:'team-list',type:'button',onClick:()=>setOpen(o=>!o)},'Team model'),
  open&&React.createElement(Popover,{anchorRef:anchor,role:'listbox','aria-label':'Choose model',className:'ssw-menu fx-list',onClose:()=>setOpen(false)},
   React.createElement('input',{ref:box,'aria-label':'Search models'}),
   ['Default','gpt-a','gpt-b','gpt-c'].map((o,i)=>React.createElement('button',{key:o,type:'button',role:'option',className:'ssw-menu-row',disabled:i===2,onClick:()=>{f.picked.push(o);setOpen(false);}},o))));};
f.focused=()=>document.activeElement?.tagName==='INPUT'?'search':document.activeElement?.textContent;
f.chip=name=>document.querySelector('#chips [aria-label="'+name+'"]');
f.marked=()=>document.querySelector('.asg-menu-row[data-active="true"] .asg-menu-row-title')?.textContent??null;
f.key=(key,target)=>{(target||document.activeElement).dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));};
f.type=text=>{const box=document.querySelector('.asg-menu-filter');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,text);box.dispatchEvent(new Event('input',{bubbles:true}));};
createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement('div',{id:'bar',className:'topbar'},React.createElement('div',{className:'topbar-actions',style:{display:'flex',alignItems:'center'}},React.createElement(SpaceChatButton),React.createElement(SpaceEditButton))),React.createElement(Chips)));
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
  for (const theme of ['graphite', 'light']) {
    await client.evaluate('document.documentElement.dataset.theme=' + JSON.stringify(theme) + ';true');
    await delay(260);
    const shot = await client.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 400, scale: 1 } });
    fs.writeFileSync(path.join(artifact, name + '-' + theme + '.png'), Buffer.from(shot.data, 'base64'));
  }
  await client.evaluate('document.documentElement.dataset.theme="graphite";true');
}

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'space-gui-fixture', enforce: 'pre', load(id) {
    const clean = id.split('?')[0].replaceAll('\\', '/');
    if (clean.endsWith('/src/renderer/lib/surfaces.ts')) return { code: surfacesStub, map: null };
    if (clean.endsWith('/src/renderer/lib/chat-deck-motion.ts')) return { code: motionStub, map: null };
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

  await check('with agents in tiles the button offers one chat for all of them, by name and filled', '(()=>{const b=__fixture.button();const r=[b.textContent==="All in chat",b.getAttribute("aria-pressed")==="false",getComputedStyle(b).backgroundColor!==getComputedStyle(document.querySelector(".topbar-space-btn")).backgroundColor,b.compareDocumentPosition(document.querySelector(".topbar-space-btn"))===Node.DOCUMENT_POSITION_FOLLOWING,b.title.includes("Ctrl+Alt+C")];return r.every(Boolean)||r})()');
  await screenshot('all-in-chat');
  await run('__fixture.button().click()');
  await check('one click gathers every agent of the Space into the chat, and nothing that is not an agent', '(__fixture.places()==="a:tab b:tab c:tab s:tile bg:tile own:tile"&&__fixture.dock.has("dock_chat_deck"))||__fixture.places()');
  await until('__fixture.button().textContent==="Back to grid"', 'the way back');
  await check('while the chat is up the button is the way back, and says so', '__fixture.button().getAttribute("aria-pressed")==="true"&&__fixture.button().title.startsWith("Back to grid")');
  await screenshot('back-to-grid');
  await run('__fixture.button().click()');
  await check('the second click puts every agent back in a tile of its own', '__fixture.places()==="a:tile b:tile c:tile s:tile bg:tile own:tile"||__fixture.places()');
  await until('__fixture.button().textContent==="All in chat"', 'the grid again');
  await run('document.getElementById("frame").style.width="1000px"');
  await until('__fixture.button().classList.contains("is-compact")&&__fixture.button().textContent===""', 'a narrow bar');
  await check('in a narrow bar the button keeps its place as an icon with its name for a screen reader', '__fixture.button().getAttribute("aria-label")==="All in chat"&&__fixture.button().getBoundingClientRect().width===30');
  await run('document.getElementById("frame").style.width="1280px"');
  await run('__fixture.surface="chat";__fixture.surfaceChanged()');
  await until('!__fixture.button()', 'another surface');
  await run('__fixture.surface="space";__fixture.surfaceChanged()');
  await until('!!__fixture.button()', 'the Space again');

  // The model list: the arrows of the keyboard.
  await run('__fixture.chip("Model").click()');
  await until('!!document.querySelector(".asg-menu-filter")&&document.activeElement===document.querySelector(".asg-menu-filter")', 'the model list with its filter in focus');
  await check('the list opens with the chosen model marked', '__fixture.marked()==="Fable"||__fixture.marked()');
  await run('__fixture.key("ArrowDown")');
  await until('__fixture.marked()==="Opus"', 'Down moves to the next model');
  await run('__fixture.key("ArrowDown");__fixture.key("ArrowDown")');
  await check('Down walks the list and steps over a row that cannot be chosen', '__fixture.marked()==="claude-sonnet-4-5"||__fixture.marked()');
  await run('__fixture.key("ArrowUp")');
  await check('Up walks back', '__fixture.marked()==="Sonnet"||__fixture.marked()');
  await run('__fixture.key("ArrowUp");__fixture.key("ArrowUp");__fixture.key("ArrowUp")');
  await check('Up from the first row goes round to the last', '__fixture.marked()==="claude-sonnet-4-6"||__fixture.marked()');
  await check('the marked row is scrolled into view and the filter keeps the focus', '(()=>{const row=document.querySelector(".asg-menu-row[data-active=\\"true\\"]").getBoundingClientRect();const box=document.querySelector(".asg-menu-rows").getBoundingClientRect();return row.top>=box.top-1&&row.bottom<=box.bottom+1&&document.activeElement===document.querySelector(".asg-menu-filter")})()');
  await screenshot('model-list-keyboard');
  await run('__fixture.type("opus")');
  await until('__fixture.marked()==="Opus"', 'typing marks the first match');
  await run('__fixture.key("ArrowDown")');
  await check('the arrows move among the matches only', '__fixture.marked()==="claude-opus-5-5"||__fixture.marked()');
  await run('__fixture.key("Enter")');
  await until('!document.querySelector(".asg-menu")', 'Enter picks and closes');
  await check('Enter chooses the marked model', '__fixture.picked.join()==="m5"||__fixture.picked.join()');
  await run('__fixture.chip("Model").focus();__fixture.key("ArrowDown")');
  await until('!!document.querySelector(".asg-menu")', 'Down on the chip opens its list');
  await check('opened from the keyboard, the list marks the model now chosen', '__fixture.marked()==="claude-opus-5-5"||__fixture.marked()');
  await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".asg-menu")', 'Escape closes');
  await run('__fixture.chip("Few").click()');
  await until('!!document.querySelector(".asg-menu")&&!document.querySelector(".asg-menu-filter")&&document.activeElement===__fixture.chip("Few")', 'a short list keeps the keys on its chip');
  await run('__fixture.key("ArrowDown");__fixture.key("ArrowDown");__fixture.key("Enter")');
  await until('!document.querySelector(".asg-menu")', 'a short list closes on Enter');
  await check('a short list without a filter takes the arrows and Enter too', '__fixture.picked.join()==="m5,c"||__fixture.picked.join()');

  // A list with a search box and option rows, as the Swarm setup lists are built: the popover itself walks it.
  await run('document.getElementById("team-list").click()');
  await until('__fixture.focused()==="search"', 'a list with its search box in focus');
  await run('__fixture.key("ArrowDown")');
  await check('Down leaves the search box for the first row', '__fixture.focused()==="Default"||__fixture.focused()');
  await run('__fixture.key("ArrowDown");__fixture.key("ArrowDown")');
  await check('the arrows walk the rows and step over one that cannot be chosen', '__fixture.focused()==="gpt-c"||__fixture.focused()');
  await run('__fixture.key("ArrowDown")');
  await check('Down from the last row goes round to the first', '__fixture.focused()==="Default"||__fixture.focused()');
  await run('__fixture.key("ArrowUp")');
  await check('Up on the first row steps back into the search box', '__fixture.focused()==="search"||__fixture.focused()');
  await run('__fixture.key("ArrowUp")');
  await check('and Up from the search box goes to the last row', '__fixture.focused()==="gpt-c"||__fixture.focused()');
  await run('document.activeElement.click()');
  await until('!document.querySelector(".fx-list")', 'a pick closes the list');
  await check('the row the arrows stopped on is the one picked', '__fixture.picked.join()==="m5,c,gpt-c"||__fixture.picked.join()');

  // The effort dial: a level is named only when one is known.
  await check('with no level known the chip names none', '__fixture.chip("Reasoning effort").textContent==="Effort"||__fixture.chip("Reasoning effort").textContent');
  await run('__fixture.chip("Reasoning effort").click()');
  await until('!!document.querySelector(".effort-panel")', 'the dial');
  await check('and its dial claims none: no level in its title, no thumb, nothing lit', '(()=>{const r=[document.querySelector(".effort-word").textContent==="Effort",!document.querySelector(".effort-thumb"),!document.querySelector(".effort-dot--lit"),!document.querySelector(".effort-scale--on"),document.querySelector(".effort-hint").textContent.includes("own default")];return r.every(Boolean)||r})()');
  await screenshot('effort-not-known');
  await run('document.querySelector(".effort-scale button").click()');
  await check('the lowest level can be picked from there: it is not taken for already set', '__fixture.efforts.join()==="low"||__fixture.efforts.join()');
  await until('__fixture.chip("Reasoning effort").textContent==="Low"', 'the chip names the picked level');
  await new Promise(done => setTimeout(done, 1600));
  await check('the dial stays open after a pick, to be set again', '!!document.querySelector(".effort-panel")&&document.querySelector(".effort-word").textContent==="Low effort"');
  await run('[...document.querySelectorAll(".effort-scale button")].at(-1).click()');
  await check('a second pick goes through without opening it again', '__fixture.efforts.join()==="low,max"||__fixture.efforts.join()');
  await new Promise(done => setTimeout(done, 120));
  await check('on the way to the last level the thumb and the fill stay inside the track', '(()=>{const t=document.querySelector(".effort-track").getBoundingClientRect();const th=document.querySelector(".effort-thumb").getBoundingClientRect();const f=document.querySelector(".effort-fill").getBoundingClientRect();return (th.right<=t.right+0.5&&f.right<=t.right+0.5&&th.left>=t.left-0.5)||[t.right,th.right,f.right]})()');
  await screenshot('effort-on-the-way');
  await new Promise(done => setTimeout(done, 700));
  await check('the colours of the fill are those of the level once it has settled, and the flow keeps running at the speed of that level', '(()=>{const p=document.querySelector(".effort-panel");const c=getComputedStyle(p).getPropertyValue("--effort-c0").split(" ").join("");const rates=document.querySelector(".effort-fill").getAnimations({subtree:true}).map(a=>a.playbackRate);const r=[c==="rgb(232,80,46)"||c==="#e8502e",rates.length===2,rates.every(x=>x===1.4)];return r.every(Boolean)||[c,rates]})()');
  await screenshot('effort-max');
  await run('document.querySelector(".effort-track").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}))');
  await check('an arrow key steps the level and leaves the dial open', '(__fixture.efforts.join()==="low,max,xhigh"&&!!document.querySelector(".effort-panel"))||__fixture.efforts.join()');
  await run('__fixture.setEffort("medium")');
  await until('document.querySelector(".effort-word")?.textContent==="Medium effort"', 'a level set from outside moves the open dial');
  await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until('!document.querySelector(".effort-panel")', 'the dial closes');
  await run('__fixture.setEffort("xhigh")');
  await until('__fixture.chip("Reasoning effort").textContent==="Extra High"', 'a level reported from outside shows on the chip');
  await run('__fixture.chip("Reasoning effort").click()');
  await until('!!document.querySelector(".effort-panel")', 'the dial again');
  await check('a known level is shown as before: named, with its thumb on it', '(()=>{const r=[document.querySelector(".effort-word").textContent==="Extra High effort",!!document.querySelector(".effort-thumb"),document.querySelectorAll(".effort-dot--lit").length===4];return r.every(Boolean)||r})()');
  await screenshot('effort-known');
  await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');

  await run('__fixture.store.setState({sessions:__fixture.store.getState().sessions.filter(s=>s.id==="s"||s.id==="bg")})');
  await until('!__fixture.button()', 'a Space with no agent');
  await check('the button is there only where there is an agent to gather: on the Space, with at least one agent tile', '!__fixture.button()');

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
