const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-chat-deck-'));
fs.mkdirSync(artifact, { recursive: true });
const port = 5217;
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const panelStub = String.raw`import React from 'react';import {useTerminalStore} from '../../stores/terminal-store';
export const TerminalPanel=props=>{
 const live=useTerminalStore(s=>s.sessions.find(x=>x.id===props.session.id))||props.session;
 React.useEffect(()=>{const m=window.__fixture.mounts;m[live.id]=(m[live.id]||0)+1;return()=>{m[live.id]--;};},[live.id]);
 if(live.chatDeck!==undefined&&!props.deck&&!props.embedded)return null;
 const chat=!!live.guiMode&&(live.type==='agent'||!!live.cliId);
 return React.createElement('div',{className:'terminal-panel'+(props.embedded?' terminal-panel--embedded':''),'data-session-id':live.id,'data-face':chat?'chat':'terminal','data-visible':String(props.visible!==false),
  onClick:()=>useTerminalStore.getState().setActive(live.id)},
  chat?React.createElement('div',{className:'fx-chat'},React.createElement('p',{className:'fx-me'},'Wire the header button'),React.createElement('p',null,live.name+' is on it: reading the tile header and the dock sync.'),React.createElement('textarea',{placeholder:'Message '+live.name+'…','aria-label':'Message '+live.name}))
   :React.createElement('pre',{className:'fx-term'},'PS D:\\fixture> '+(live.cliId||'pwsh')+'\n'+live.name+' ready.\n> _'));
};`;
const dockStub = "const f=window.__fixture;const state={get model(){return{getNodeById:id=>f.dock.has(id)?{id}:null}},addDockTab:(id,name,component,config)=>{f.dock.set(id,{name,component,config});f.added.push(id);f.bump();},removeTab:id=>{if(f.dock.delete(id)){f.removed.push(id);f.bump();}}};export const useDockStore={getState:()=>state};";

const fixtureHtml = String.raw`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Chat deck</title>
<style>html,body,#root{height:100%;margin:0}#root{background:var(--bg-void,#050505)}
#space{display:grid;height:100%;padding:4px;box-sizing:border-box;gap:0}
.fx-cell{position:relative;display:flex;min-width:0;min-height:0}
.fx-tile{display:flex;flex-direction:column;flex:1;min-width:0;margin:3px;border:1px solid var(--border-primary);border-radius:var(--radius-lg);overflow:hidden;background:var(--bg-terminal,var(--bg-primary))}
.fx-head{display:flex;align-items:center;gap:8px;height:32px;padding:0 8px;border-bottom:1px solid var(--border-secondary);color:var(--text-secondary);font:12px var(--font-sans)}
.fx-head span{flex:1}.fx-head button{height:22px;padding:0 8px;border:1px solid var(--border-primary);border-radius:6px;background:transparent;color:var(--text-secondary);font:11px var(--font-sans);cursor:pointer}
.fx-tile>.terminal-panel{flex:1;margin:0;border:0;border-radius:0}
.terminal-panel{min-height:0;overflow:hidden}
.fx-term{margin:0;padding:12px;color:var(--text-secondary);font:12px/1.5 var(--font-mono)}
.fx-chat{display:flex;flex-direction:column;gap:10px;height:100%;padding:16px;box-sizing:border-box;color:var(--text-primary);font:13px/1.55 var(--font-sans)}
.fx-chat p{margin:0;max-width:80%}.fx-chat .fx-me{align-self:flex-end;padding:8px 12px;border-radius:14px;background:color-mix(in srgb,var(--text-primary) 10%,transparent)}
.fx-chat textarea{margin-top:auto;height:44px;padding:10px 12px;border:1px solid var(--border-primary);border-radius:12px;background:transparent;color:inherit;font:inherit;resize:none;outline:0}</style></head>
<body><main id="root"></main><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';import '/styles/terminal.css';
const f=window.__fixture={mounts:{},dock:new Map(),added:[],removed:[],unexpected:[],moves:[],bump:()=>{}};
// Anything the tabs reach for in the shell is recorded: they must start, stop and write nothing.
window.spalestudio=new Proxy({},{get(_,key){if(typeof key!=='string'||key==='then'||key==='toJSON')return undefined;return(...args)=>{f.unexpected.push(key);return key.startsWith('on')?()=>{}:Promise.resolve(null);};}});
// Each blended move of the Space is recorded: which way it went and what was pictured on its own.
{const start=Document.prototype.startViewTransition;document.startViewTransition=update=>{const transition=start.call(document,update);const move={kind:document.documentElement.dataset.stageMotion,names:null};f.moves.push(move);
 transition.ready.then(()=>{move.names=[...new Set(document.getAnimations().map(a=>a.effect?.pseudoElement||'').filter(p=>p.startsWith('::view-transition-group(')).map(p=>p.slice(24,-1)))].sort().join(',');},()=>{move.names='skipped';});return transition;};}
const {useTerminalStore}=await import('/stores/terminal-store.ts');f.store=useTerminalStore;
f.notes=(await import('/stores/notification-store.ts')).useNotificationStore;
f.turns=await import('/lib/tile-conversation.ts');
f.lib=await import('/lib/chat-deck.ts');
const {ChatDeck}=await import('/components/terminal/ChatDeck.tsx');
const {TerminalPanel}=await import('/components/terminal/TerminalPanel.tsx');
const agent=(id,name,cliId)=>({id,type:'agent',name,cliId,cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true,archiveId:'arch-'+id});
useTerminalStore.setState({sessions:[agent('a','Coordinator','claude'),agent('b','Builder','claude'),agent('c','Reviewer','codex'),agent('d','Scout','opencode'),
 {id:'s',type:'terminal',name:'Shell',cwd:'D:/fixture',shell:'pwsh.exe',createdAt:1,isActive:true}],activeId:'a'});
// What App.tsx's dock sync does last, after the grid has its cells: settle the tabs' block.
useTerminalStore.subscribe(()=>{f.lib.syncChatDeckBlock();});
const e=React.createElement;
function Tile({session}){const chat=session.type==='agent';
 return e('div',{className:'fx-tile','data-tile':session.id},e('div',{className:'fx-head'},e('span',null,session.name),
  chat&&e('button',{'data-tabs':session.id,onClick:()=>{if(f.lib.hasChatTabs())f.lib.addToChatTabs(session.id);else f.lib.showAllAsChatTabs(session.id);}},'Tabs')),
  e(TerminalPanel,{session,onRequestNewTerminal:()=>{}}));}
function Space(){const sessions=useTerminalStore(s=>s.sessions);const [,bump]=React.useState(0);f.bump=()=>bump(n=>n+1);
 const tiles=sessions.filter(s=>!s.background&&s.chatDeck===undefined);const deck=f.dock.has('dock_chat_deck');const blocks=tiles.length+(deck?1:0);
 const cols=blocks<=1?1:blocks<=4?2:3;
 return e('div',{id:'space','data-space-stage':'',style:{gridTemplateColumns:deck&&tiles.length?'minmax(0,1.7fr) '+('minmax(0,1fr) '.repeat(Math.max(1,Math.ceil(tiles.length/2)))):'repeat('+cols+',minmax(0,1fr))',gridAutoRows:'minmax(0,1fr)'}},
  deck&&e('div',{className:'fx-cell',key:'deck',style:{gridRow:tiles.length>1?'span 2':undefined}},e(ChatDeck,{onRequestNewTerminal:()=>{}})),
  tiles.map(s=>e('div',{className:'fx-cell',key:s.id},e(Tile,{session:s}))));}
createRoot(document.getElementById('root')).render(e(Space));
f.tabs=()=>[...document.querySelectorAll('.cdk-tab[data-deck-tab]')].map(t=>t.dataset.deckTab).join('');
f.tiles=()=>[...document.querySelectorAll('[data-tile]')].map(t=>t.dataset.tile).join('');
f.shown=()=>document.querySelector('.cdk-tab.is-shown')?.dataset.deckTab??null;
f.session=id=>useTerminalStore.getState().sessions.find(s=>s.id===id);
f.places=()=>useTerminalStore.getState().sessions.filter(s=>s.chatDeck!==undefined).sort((x,y)=>x.chatDeck-y.chatDeck).map(s=>s.id+s.chatDeck).join(' ');
f.faces=()=>useTerminalStore.getState().sessions.map(s=>s.id+(s.guiMode?'c':'t')).join(' ');
f.once=()=>['a','b','c','d','s'].every(id=>document.querySelectorAll('.terminal-panel[data-session-id="'+id+'"]').length===1);
f.box=sel=>{const r=document.querySelector(sel).getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width}};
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
async function until(expression, label) { for (let n = 0; n < 100; n++) { if (await client.evaluate(expression) === true) return; await delay(50); } throw Error('Timeout: ' + label + ' [' + JSON.stringify(await client.evaluate(expression)) + ']'); }
async function check(name, expression) { const value = await client.evaluate(expression); assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push(name); console.log('PASS ' + name); }
const click = selector => client.evaluate('(()=>{const e=document.querySelector(' + JSON.stringify(selector) + ');if(!e)throw Error("missing "+' + JSON.stringify(selector) + ');e.click();return true})()');
const box = selector => client.evaluate('__fixture.box(' + JSON.stringify(selector) + ')');
const mouse = (type, x, y, buttons = 0) => client.call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
async function drag(from, to, { hold = false } = {}) {
  await mouse('mouseMoved', from.x, from.y);
  await mouse('mousePressed', from.x, from.y, 1);
  for (let step = 1; step <= 12; step++) { await mouse('mouseMoved', from.x + (to.x - from.x) * step / 12, from.y + (to.y - from.y) * step / 12, 1); await delay(12); }
  if (!hold) await mouse('mouseReleased', to.x, to.y, 0);
}
const key = (name, modifiers = 0) => client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: { ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35 }[name] ?? 0, modifiers });
async function screenshot(name) {
  for (const theme of ['graphite', 'void', 'light']) {
    await client.evaluate('document.documentElement.dataset.theme=' + JSON.stringify(theme) + ';true');
    await delay(320);
    const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(artifact, name + '-' + theme + '.png'), Buffer.from(shot.data, 'base64'));
  }
  await client.evaluate('document.documentElement.dataset.theme="graphite";true');
}

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'chat-deck-fixture', enforce: 'pre', load(id) {
    const clean = id.split('?')[0].replaceAll('\\', '/');
    if (clean.endsWith('/src/renderer/components/terminal/TerminalPanel.tsx')) return { code: panelStub, map: null };
    if (clean.endsWith('/src/renderer/stores/dock-store.ts')) return { code: dockStub, map: null };
  }, configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__chat-deck.html') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, fixtureHtml)); } catch (error) { next(error); }
    });
  } }] });
  await server.listen();
  const profile = path.join(artifact, 'profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1280,800', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target, cdp;
  for (let n = 0; n < 80 && !target; n++) {
    try { cdp = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); target = (await (await fetch('http://127.0.0.1:' + cdp + '/json/list')).json()).find(t => t.type === 'page'); } catch { }
    if (!target) await delay(100);
  }
  assert.ok(target, 'browser target');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__chat-deck.html' });
  await until('window.__fixture?.ready===true&&document.querySelectorAll("[data-tile]").length===5', 'the Space with five tiles');
  await check('a Space starts as a grid: every tile a terminal, no chat tabs', '__fixture.tiles()==="abcds"&&!document.querySelector(".cdk")&&__fixture.faces()==="at bt ct dt st"&&__fixture.once()');
  await screenshot('grid');

  await click('[data-tabs="b"]');
  await until('document.querySelectorAll(".cdk-tab[data-deck-tab]").length===4', 'four tabs');
  await check('one press gathers every agent of the Space into tabs, in the order of their tiles, each showing its chat', '(()=>{const r=[__fixture.tabs(),__fixture.places(),__fixture.faces()];return (r[0]==="abcd"&&r[1]==="a0 b1 c2 d3"&&r[2]==="ac bc cc dc st")||r})()');
  await check('the shell has no chat face and keeps its tile beside the tabs', '__fixture.tiles()==="s"');
  await check('the tile whose button was pressed is the tab on show', '__fixture.shown()==="b"&&__fixture.store.getState().activeId==="b"');
  await check('every tile is drawn once: by the tabs if it stands among them, by the grid if not', '__fixture.once()&&Object.values(__fixture.mounts).every(n=>n===1)');
  await check('the tabs\' block joined the grid first, as its first block, before any tile left for it', '(()=>{const t=__fixture.dock.get("dock_chat_deck");return (__fixture.added.join()==="dock_chat_deck"&&t.component==="chat-deck"&&t.config.placement.mode==="cell"&&t.config.placement.index===0)||t})()');
  await until('__fixture.moves.length===1&&__fixture.moves[0].names!==null', 'the gathering pictured');
  await check('the gathering is one blended move: the Space, the pressed tile growing into the chat, and the shell sliding to its new place', '(__fixture.moves[0].kind==="gather"&&__fixture.moves[0].names==="space-hero,space-stage,space-tile-0")||__fixture.moves[0]');
  await delay(520);
  await check('nothing of the move is left once it is over', '!document.documentElement.hasAttribute("data-stage-motion")&&!document.querySelector("[style*=view-transition-name]")');
  await check('the tab on show stands on one piece of ground lying under it', '(()=>{const g=document.querySelector(".cdk-glider"),t=document.querySelector(".cdk-tab.is-shown");return (g.dataset.on==="true"&&g.style.transform==="translateX("+t.offsetLeft+"px)"&&g.style.width===t.offsetWidth+"px")||[g.style.transform,t.offsetLeft]})()');
  await check('the tiles not on show stay mounted at the block\'s size, only hidden, and are told they are not visible', '(()=>{const slots=[...document.querySelectorAll(".cdk-slot:not(.cdk-room)")],w=slots.map(s=>s.clientWidth),v=slots.map(s=>getComputedStyle(s).visibility),p=slots.map(s=>s.querySelector(".terminal-panel").dataset.visible);return (new Set(w).size===1&&w[0]>300&&v.join()==="hidden,visible,hidden,hidden"&&p.join()==="false,true,false,false"&&slots.filter(s=>s.hasAttribute("inert")).length===3)||[w,v,p]})()');
  await screenshot('tabs');

  await click('.cdk-tab[data-deck-tab="c"] .cdk-tab-main');
  await until('__fixture.shown()==="c"', 'tab c shown');
  await check('picking a tab shows its tile, makes it the active terminal, and hands the keyboard to its chat', '(()=>{const slot=document.querySelector(".cdk-slot.is-shown");return (slot.querySelector(".terminal-panel").dataset.sessionId==="c"&&__fixture.store.getState().activeId==="c"&&document.activeElement===slot.querySelector("textarea")&&slot.dataset.direction==="next")||[slot.dataset.direction,document.activeElement?.tagName]})()');
  await click('.cdk-tab[data-deck-tab="a"] .cdk-tab-main');
  await until('__fixture.shown()==="a"', 'tab a shown');
  await check('a tab to the left arrives from the left', 'document.querySelector(".cdk-slot.is-shown").dataset.direction==="previous"');
  await client.evaluate('__fixture.lib.stepChatTab(-1)');
  await until('__fixture.shown()==="d"', 'Ctrl+Shift+Tab');
  await client.evaluate('__fixture.lib.stepChatTab(1)&&__fixture.lib.stepChatTab(1)');
  await until('__fixture.shown()==="b"', 'Ctrl+Tab twice');
  await check('Ctrl+Tab and Ctrl+Shift+Tab walk the tabs round and round', 'true');
  await check('Ctrl+3 is the third tab; a number past the last is still the tabs\' key and does nothing', '__fixture.lib.jumpToChatTab(2)===true&&__fixture.store.getState().activeId==="c"&&__fixture.lib.jumpToChatTab(8)===true&&__fixture.store.getState().activeId==="c"');
  await client.evaluate('__fixture.store.getState().setActive("s");true');
  await check('with a tile outside the tabs active the tab keys are not the tabs\', and the tab on show stays', '__fixture.lib.stepChatTab(1)===false&&__fixture.lib.jumpToChatTab(0)===false&&__fixture.shown()==="c"');
  await client.evaluate('document.querySelector(".cdk-tab.is-shown [role=tab]").focus();true');
  await key('ArrowRight');
  await until('__fixture.shown()==="d"&&document.activeElement===document.querySelector(".cdk-tab[data-deck-tab=d] [role=tab]")', 'arrow keys on the row');
  await check('the arrow keys walk the row and the focus goes with the tab', 'document.querySelectorAll(".cdk-tab [role=tab][tabindex=\\"0\\"]").length===1');

  await click('.cdk-tools .terminal-view-switch button[aria-label="Show as terminal"]');
  await until('document.querySelector(".cdk-slot.is-shown .terminal-panel").dataset.face==="terminal"', 'terminal face');
  await check('a tab can show its terminal in place: it stays a tab, and only it changes face', '__fixture.tabs()==="abcd"&&__fixture.faces()==="ac bc cc dt st"');
  await check('a terminal has nothing drawn over its text', '!document.querySelector(".cdk-body [data-chat-surfaces]")');
  await click('.cdk-tools .terminal-view-switch button[aria-label="Show as chat"]');
  await until('__fixture.faces()==="ac bc cc dc st"', 'chat face again');
  await until('!!document.querySelector(".cdk-body [data-chat-surfaces]")', 'the list beside an agent shown as its chat');
  await check('an agent shown as its chat has its folder beside it: Changes, Browser, Terminal, Files and Emulator',
    '(()=>{const list=document.querySelector(".cdk-body [data-chat-surfaces]");if(list.dataset.chatSurfaces==="button")list.querySelector(".chs-toggle").click();return true})()');
  await until('document.querySelectorAll(".cdk-body .chs-row").length===5', 'its five rows');
  await check('and it is one list for the tabs, not one in every tab', 'document.querySelectorAll(".cdk [data-chat-surfaces]").length===1&&[...document.querySelectorAll(".cdk-body .chs-row")].map(r=>r.dataset.surface).join()==="git,browser,terminal,editor,emulator"');
  await client.evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));true');

  await client.evaluate('__fixture.turns.observeTileTurnHook("b",{spale_archive_id:"arch-b",cli:"claude",hook_event_name:"UserPromptSubmit"})');
  await until('document.querySelector(".cdk-tab[data-deck-tab=b]").classList.contains("is-working")', 'b working');
  await client.evaluate('__fixture.notes.setState({notifications:[{id:"n1",type:"agent",title:"Reviewer asks",message:"",timestamp:Date.now(),read:false,sessionId:"c",prompt:{id:"p1",kind:"permission",question:"Run npm test?",options:[]}}]});true');
  await until('document.querySelector(".cdk-tab[data-deck-tab=c]").classList.contains("is-asking")', 'c asking');
  await check('a tab says its agent is working, or waiting for an answer, in words too', '(()=>{const b=document.querySelector(".cdk-tab[data-deck-tab=b] [role=tab]").getAttribute("aria-label"),c=document.querySelector(".cdk-tab[data-deck-tab=c] [role=tab]").getAttribute("aria-label");return (/working/.test(b)&&/waiting for your answer/.test(c))||[b,c]})()');
  await screenshot('states');
  await client.evaluate('__fixture.turns.observeTileTurnHook("b",{spale_archive_id:"arch-b",cli:"claude",hook_event_name:"Stop"})');
  await until('document.querySelector(".cdk-tab[data-deck-tab=b]").classList.contains("is-done")', 'b done');
  await check('a turn that ended on a tab nobody was looking at leaves it marked', 'getComputedStyle(document.querySelector(".cdk-tab[data-deck-tab=b] .cdk-tab-name")).fontWeight==="600"');
  await click('.cdk-tab[data-deck-tab="b"] .cdk-tab-main');
  await until('__fixture.shown()==="b"&&!document.querySelector(".cdk-tab[data-deck-tab=b]").classList.contains("is-done")', 'looking clears it');
  await client.evaluate('__fixture.notes.setState({notifications:[]});true');

  let from = await box('.cdk-tab[data-deck-tab="a"]'), over = await box('.cdk-tab[data-deck-tab="c"]');
  await drag(from, { x: over.x + 12, y: from.y });
  await until('__fixture.tabs()==="bcad"', 'a carried past c');
  await check('a tab carried along the row lands where it was let go, and the places are written whole', '__fixture.places()==="b0 c1 a2 d3"&&!document.querySelector(".cdk-tab.is-carried")&&[...document.querySelectorAll(".cdk-tab[data-deck-tab]")].every(t=>!t.style.transform)');
  await check('the click that ends a carry is not a pick', '__fixture.shown()==="b"');

  const movesBefore = await client.evaluate('__fixture.moves.length');
  await click('.cdk-tab[data-deck-tab="c"] .cdk-tab-out');
  await until('__fixture.tiles()==="cs"&&__fixture.tabs()==="bad"', 'c pulled out');
  await check('one tab goes back to a tile of its own as its terminal; the others stay tabs and close ranks', '(()=>{const r=[__fixture.places(),__fixture.faces(),__fixture.once()];return (r[0]==="b0 a1 d2"&&r[1]==="ac bc ct dc st"&&r[2]===true&&__fixture.store.getState().activeId==="c")||r})()');
  await until('__fixture.moves.length===' + (movesBefore + 1) + '&&__fixture.moves.at(-1).names!==null', 'the pulling out pictured');
  await check('it is seen to shrink out of the chat into its tile', '(__fixture.moves.at(-1).kind==="spread"&&__fixture.moves.at(-1).names==="space-hero,space-stage,space-tile-0")||__fixture.moves.at(-1)');
  await delay(520);
  await screenshot('one-out');

  from = await box('.cdk-tab[data-deck-tab="d"]');
  await drag(from, { x: from.x - 40, y: from.y + 140 }, { hold: true });
  await until('!!document.querySelector("body > .cdk-carry")&&document.querySelector(".cdk-tabs").classList.contains("is-pulling")', 'carried out');
  await check('a tab carried off the row travels with the pointer as a copy on the page, and says what letting go will do', '(()=>{const c=document.querySelector("body > .cdk-carry").getBoundingClientRect(),bar=document.querySelector(".cdk-bar").getBoundingClientRect(),t=document.querySelector(".cdk-tab[data-deck-tab=d]");return (c.top>bar.bottom+60&&c.width>40&&c.height>20&&getComputedStyle(t).visibility==="hidden"&&document.querySelector("body > .cdk-carry").textContent.includes("Scout")&&getComputedStyle(document.querySelector(".cdk-body"),"::before").content.includes("Let go"))||[c.top,bar.bottom,getComputedStyle(t).visibility]})()');
  await screenshot('carried-out');
  await mouse('mouseReleased', from.x - 40, from.y + 140, 0);
  await until('__fixture.tiles()==="cds"&&__fixture.tabs()==="ba"', 'd let go outside the row');
  await check('let go off the row, it is a tile of its own again, and the copy is gone', '__fixture.faces()==="ac bc ct dt st"&&__fixture.once()&&!document.querySelector(".is-pulling")&&!document.querySelector(".cdk-carry")');

  await click('[data-tabs="c"]');
  await until('__fixture.tabs()==="bac"&&__fixture.shown()==="c"', 'c joined');
  await check('a tile left in the grid joins the tabs at the end, showing its chat, and is the tab on show', '__fixture.places()==="b0 a1 c2"&&__fixture.session("c").guiMode===true&&__fixture.added.length===1');
  await client.evaluate('(()=>{const t=document.querySelector(".cdk-tab[data-deck-tab=a]"),r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+20,clientY:r.top+10}));return true})()');
  await until('[...document.querySelectorAll(".zenith-ctx-item")].some(i=>i.textContent.includes("Its own tile, as chat"))', 'tab menu');
  await check('a tab\'s menu offers its own tile either way, a step left or right, and the whole grid back', '(()=>{const t=[...document.querySelectorAll(".zenith-ctx-item")].map(i=>i.textContent.trim()).join("|");return t.includes("Back to its own tile")&&t.includes("Its own tile, as chat")&&t.includes("Move left")&&t.includes("Move right")&&t.includes("Back to grid (all)")||t})()');
  await client.evaluate('[...document.querySelectorAll(".zenith-ctx-item")].find(i=>i.textContent.includes("Its own tile, as chat")).click();true');
  await until('__fixture.tiles().includes("a")&&__fixture.tabs()==="bc"', 'a out as chat');
  await check('pulled out as chat, it is a tile of its own that still shows its chat', '__fixture.session("a").guiMode===true&&__fixture.session("a").chatDeck===undefined');

  await click('.cdk-back');
  await until('!document.querySelector(".cdk")&&document.querySelectorAll("[data-tile]").length===5', 'back to grid');
  await check('Back to grid makes every tab a terminal tile again and the tabs\' block leaves after them', '(()=>{const r=[__fixture.places(),__fixture.faces(),__fixture.removed.join(),__fixture.dock.size,__fixture.once()];return (r[0]===""&&r[1]==="ac bt ct dt st"&&r[2]==="dock_chat_deck"&&r[3]===0&&r[4]===true)||r})()');
  await check('a tile that was its own chat tile before keeps its face: only the tabs go back to terminals', '__fixture.session("a").guiMode===true');

  await client.evaluate('__fixture.lib.toggleChatTabs()');
  await until('__fixture.tabs().length===4', 'toggle gathers');
  await client.evaluate('__fixture.lib.toggleChatTabs()');
  await until('!document.querySelector(".cdk")', 'toggle sends back');
  await check('the shortcut gathers the agents, and pressed again sends them back', '__fixture.places()===""');
  await delay(700);
  const movesStill = await client.evaluate('document.documentElement.setAttribute("data-low-cpu","true");__fixture.moves.length');
  await client.evaluate('__fixture.lib.showAllAsChatTabs("a")');
  await until('__fixture.tabs().length===4', 'gathered on a still machine');
  await delay(200);
  await check('on a weak CPU nothing moves: the tabs are simply there', '__fixture.moves.length===' + movesStill);

  const twice = label => client.evaluate('document.querySelector(\'.cdk-tools .terminal-view-switch button[aria-label="' + label + '"]\').dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));true');
  await client.evaluate('__fixture.store.getState().setGuiMode("b",false);__fixture.store.getState().setGuiMode("c",false);true');
  await until('__fixture.faces()==="ac bt ct dc st"', 'two tabs as their terminals');
  await twice('Show as chat');
  await until('__fixture.faces()==="ac bc cc dc st"', 'every tab as its chat');
  await check('a double press on Chat shows every tab as its chat; they stay tabs', '__fixture.tabs().length===4');
  await twice('Show as terminal');
  await until('!document.querySelector(".cdk")', 'every agent back to its terminal');
  await check('a double press on Terminal sends every agent back to its terminal: no tabs and no chat face left', '(()=>{const r=[__fixture.places(),__fixture.faces()];return (r[0]===""&&r[1]==="at bt ct dt st")||r})()');
  await check('through all of it the tabs only listened to the shell and read a folder: they started, stopped and wrote nothing', '__fixture.unexpected.every(k=>k.startsWith("on")||/^git(DiscoverRepository|GetStatus|GetBranches|IsRepo)$/.test(k))||__fixture.unexpected');

  assert.deepEqual(results.errors, [], 'page errors');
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
