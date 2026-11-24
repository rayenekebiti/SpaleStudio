const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-bots-'));
fs.mkdirSync(artifact, { recursive: true });
const port = 5221;
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const inStudio = !!process.env.SPALE_BUS_HELPER;
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!inStudio && (!chrome || !fs.existsSync(chrome))) throw Error('No Chromium browser found. Set CHROME_PATH to its executable.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const fixtureHtml = String.raw`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Buds</title>
<style>html,body,#root{height:100%;margin:0}#root{display:grid;grid-template-columns:250px minmax(0,1fr);background:var(--bg-void,#050505)}
#side{display:flex;flex-direction:column;min-width:0;padding-top:8px;border-right:1px solid var(--border-secondary);background:var(--bg-secondary);overflow:auto}
#pane,#page{min-width:0;min-height:0;height:100%}#page{display:none}
body[data-show=page] #page{display:block}body[data-show=page] #pane{display:none}</style></head>
<body><main id="root"><aside id="side"></aside><div id="pane"></div><div id="page"></div></main><div id="dialogs"></div><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';import '/styles/terminal.css';
const f=window.__fixture={calls:[],lists:[],reads:[],sends:[],sent:[],confirms:[],unexpected:[],listeners:new Set(),hooks:new Set(),seq:500,made:0,turns:0};
const now=Date.now(),H=3600000,D=86400000;
const efforts=[{id:'low',label:'Low'},{id:'high',label:'High',isDefault:true}];
const cap=(provider,label)=>({provider,label,installed:true,modelsSource:'help',models:[{id:provider+'-1',label:label+' One',isDefault:true,efforts}],modes:['ask','acceptEdits','fullAccess','readOnly'],supportsPlan:true,supportsResume:true,checkedAt:1});
f.providers=[cap('claude','Claude'),cap('codex','Codex')];
const mk=(id,over)=>({id,provider:'claude',cwd:'D:/fixture/spalestudio',model:null,effort:null,mode:'ask',plan:false,title:'Chat '+id,status:'idle',nativeSessionId:null,createdAt:now-D,updatedAt:now-2*H,hasContent:true,lastError:null,usage:{inputTokens:1200,outputTokens:300,costUsd:null},activeTurnId:null,pendingApprovals:0,...over});
f.threads={a:mk('a',{title:'An ordinary chat',updatedAt:now-40000})};
const item=(id,kind,text,over={})=>({id,kind,text,streaming:false,createdAt:now-60000,seq:++f.seq,turnId:'turn-1',...over});
f.items={a:[item('a-u','user','Question in a'),item('a-a','assistant','Answer in a.')]};
f.conversations={};f.history=[];
f.emit=e=>{for(const cb of [...f.listeners])cb(e);};
/** The agent answers and its turn ends, as the shell reports it. */
/** The agent asks to do something: an approval card, as the shell raises one. */
f.approval=(id,approval)=>{const t=f.threads[id];const it={id:'ap'+(++f.turns),kind:'approval',text:'',streaming:false,createdAt:Date.now(),seq:++f.seq,turnId:t.activeTurnId,approval};f.items[id].push(it);Object.assign(t,{status:'waiting',pendingApprovals:(t.pendingApprovals||0)+1,updatedAt:Date.now()});f.emit({type:'approval',threadId:id,item:it});f.emit({type:'thread',thread:{...t}});return true;};
f.titled=title=>Object.values(f.threads).find(t=>t&&t.title===title);
f.reply=(id,text)=>{const t=f.threads[id];const it={id:'r'+(++f.turns),kind:'assistant',text,streaming:false,createdAt:Date.now(),seq:++f.seq,turnId:t.activeTurnId};f.items[id].push(it);
 const turnId=t.activeTurnId;Object.assign(t,{status:'idle',activeTurnId:null,updatedAt:Date.now()});f.emit({type:'item',threadId:id,item:it});f.emit({type:'turn',threadId:id,turnId,status:'completed'});f.emit({type:'thread',thread:{...t}});return true;};
const base={
 trustLoadFolders:async()=>[{path:'D:/fixture',level:'trusted',indicators:[],trustedAt:1}],
 fsListNames:async()=>['package.json'],fsSearch:async()=>[],
 usageLimits:async()=>({status:'ok',plan:'Pro',checkedAt:Date.now(),windows:[{id:'week',kind:'weekly',label:'Weekly',usedPercent:9,windowMinutes:10080,resetsAt:Date.now()+H}]}),
 cliAccounts:async()=>({ok:true,accounts:[],active:{},scopes:{}}),
 chatThreads:async(op,input)=>{f.calls.push({op,input});await new Promise(r=>setTimeout(r,5));
  switch(op){
   case 'providers':return {ok:true,providers:structuredClone(f.providers)};
   case 'list':return {ok:true,threads:Object.values(f.threads).sort((x,y)=>y.updatedAt-x.updatedAt),more:false,nextBefore:null};
   case 'get':return {ok:true,thread:{...f.threads[input.id],items:(f.items[input.id]??[]).slice(),moreItems:false,draft:'',draftRevision:0}};
   case 'create':{const id='new'+(++f.made);f.threads[id]=mk(id,{provider:input.provider,cwd:input.cwd,title:input.title||'New chat',mode:input.mode||'ask',hasContent:false,createdAt:Date.now(),updatedAt:Date.now()});f.items[id]=[];return {ok:true,thread:{...f.threads[id],items:[],moreItems:false,draft:'',draftRevision:0}};}
   case 'send':{const t=f.threads[input.id];f.sent.push({id:input.id,text:input.text});const turnId='turn-'+(++f.turns);Object.assign(t,{status:'running',activeTurnId:turnId,hasContent:true,updatedAt:Date.now()});const it={id:'u'+f.turns,kind:'user',text:input.text,streaming:false,createdAt:Date.now(),seq:++f.seq,turnId};(f.items[input.id]=f.items[input.id]||[]).push(it);setTimeout(()=>{f.emit({type:'item',threadId:input.id,item:it});f.emit({type:'turn',threadId:input.id,turnId,status:'started'});f.emit({type:'thread',thread:{...t}});},0);return {ok:true,turnId};}
   case 'rename':{f.threads[input.id].title=input.title;return {ok:true,thread:{...f.threads[input.id]}};}
   case 'delete':{delete f.threads[input.id];return {ok:true};}
   case 'draft':return {ok:true,draftRevision:(f.revision=(f.revision||0)+1)};
   case 'configure':{const t=f.threads[input.id];for(const k of ['model','effort','mode','plan','cwd','provider'])if(k in input)t[k]=input[k];return {ok:true,thread:{...t}};}
   default:return {ok:true};
  }},
 onChatEvent:cb=>{f.listeners.add(cb);return ()=>f.listeners.delete(cb);},
 onResourceUpdate:()=>()=>{},
 showConfirmDialog:async(title,message)=>{f.confirms.push(title+': '+message);return true;},selectDirectory:async()=>'D:/fixture/picked',
 agentSessionHistory:async(op,input)=>op==='get'&&input.id==='arch-1'?{ok:true,entry:{id:'arch-1',sessionId:'t1',provider:'claude',title:'',cwd:'D:/fixture/spalestudio',createdAt:1,updatedAt:1,mode:'terminal',nativeSessionId:'conv-live'},draft:'',draftRevision:0}:{ok:false,error:'Session is not in Studio history'},
 providerHistoryList:async input=>{f.lists.push(input);await new Promise(r=>setTimeout(r,5));const offset=input.offset||0;const rows=f.history.filter(e=>!input.cwd||e.cwd.toLowerCase()===String(input.cwd).replaceAll('\\','/').toLowerCase());
  return {entries:rows.slice(offset,offset+input.limit),more:offset+input.limit<rows.length,nextOffset:offset+input.limit<rows.length?offset+input.limit:undefined};},
 providerHistoryRead:async input=>{f.reads.push(input.id);await new Promise(r=>setTimeout(r,5));const messages=f.conversations[input.id];if(!messages)throw Error('Provider conversation not found');return {messages,more:false};},
 onClaudeHookEvent:cb=>{f.hooks.add(cb);return ()=>f.hooks.delete(cb);},
};
window.spalestudio=new Proxy(base,{get(target,key){if(key in target)return target[key];if(typeof key!=='string'||key==='then'||key==='toJSON')return undefined;
 return(...args)=>{f.unexpected.push(key);return key.startsWith('on')?()=>{}:Promise.resolve(null);};}});
const store=await import('/stores/chat-store.ts');f.store=store.useChatStore;
const settings=await import('/stores/settings-store.ts');settings.useSettingsStore.setState(s=>({settings:{...s.settings,chat:{folder:'D:/fixture/spalestudio'}}}));
const destination=await import('/stores/destination-store.ts');destination.useDestinationStore.getState().show('chat');
f.bots=await import('/lib/bots/bots.ts');f.bots.wireBots();
f.toasts=(await import('/stores/toast-store.ts')).useToastStore;
f.panel=(await import('/components/right-panel/right-panel-store.ts')).useRightPanelStore;
const {SpaleChatPanel}=await import('/components/panels/SpaleChatPanel.tsx');
const {SidebarBots}=await import('/components/bots/SidebarBots.tsx');
const {BotSheetHost}=await import('/components/bots/BotSheet.tsx');
createRoot(document.getElementById('side')).render(React.createElement(SidebarBots,{collapsed:false}));
createRoot(document.getElementById('pane')).render(React.createElement(SpaleChatPanel));
createRoot(document.getElementById('dialogs')).render(React.createElement(BotSheetHost));
const {BudsPage}=await import('/components/bots/BudsPage.tsx');
createRoot(document.getElementById('page')).render(React.createElement(BudsPage));
// The page stands where the chat does; the destination store says which is on show.
const showWhich=()=>{document.body.dataset.show=destination.useDestinationStore.getState().open==='routines'?'page':'pane';};
destination.useDestinationStore.subscribe(showWhich);showWhich();
f.destination=destination.useDestinationStore;
f.stage=()=>{const l=document.querySelector('[data-bud-stage]');return l?l.dataset.bud+':'+l.querySelector('.bud-stage-name').textContent:null;};
f.roster=()=>all('.sb-bot-row[data-bot]').map(r=>r.dataset.bot+':'+r.querySelector('.sb-bud-face').dataset.bud).join(' ');
const all=sel=>[...document.querySelectorAll(sel)];
// The Buds are listed in the sidebar, the way chats are; the messenger has no list of its own.
f.surface=()=>document.body.dataset.show==='page'?'#page':'#pane';
f.budRows=()=>all('.sb-bot-row[data-bot]');
f.rowOf=name=>f.budRows().find(r=>(r.dataset.bot||r.dataset.budRow)===name);
f.rows=()=>f.budRows().map(r=>(r.dataset.bot||r.dataset.budRow)+':'+[...r.classList].find(c=>c.startsWith('is-')&&c!=='is-selected'&&c!=='is-on').slice(3)+((r.classList.contains('is-selected')||r.classList.contains('is-on'))?'*':'')).join(' ');
f.bot=name=>Object.values(f.bots.useBots.getState().bots).find(b=>b.name===name);
f.said=()=>all('#pane .chat-user-row p').map(p=>p.textContent).join(' | ');
// A field of the sheet while one is open, otherwise of the page: the fixture keeps the page mounted behind the chat.
f.field=label=>[...(document.querySelector('[data-bot-sheet]')||document).querySelectorAll('.bot-field,.bud-set-field')].find(x=>x.querySelector(':scope > span')?.textContent===label)?.querySelector('input,textarea,select');
f.threadRows=()=>all('#pane .cth-entry').map(e=>e.dataset.thread).join(',');
// Text typed at the page lands nowhere while the Browser's view is not the one with the keyboard (somebody is
// typing elsewhere in the app). A box that did not take the words is then given them the way a paste gives them.
f.typed=(el,text)=>{if(el.value!==text){const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));}el.focus();return el.value===text;};
f.savedBots=()=>Object.values(JSON.parse(localStorage.getItem('spale.bots.v1')||'{"bots":{}}').bots);
f.groups=()=>{const s=f.bots.useBots.getState();return s.groupOrder.map(id=>s.groups[id]);};
f.savedGroups=()=>Object.values(JSON.parse(localStorage.getItem('spale.bots.v1')||'{}').groups||{});
f.room=(await import('/lib/group-chat.ts')).useGroupChat;
f.ready=true;
</script></body></html>`;
const openStub = "import {useChatStore} from '../stores/chat-store';import {useDestinationStore} from '../stores/destination-store';export function openSpaleChat(id){if(id!==undefined)useChatStore.getState().select(id);useDestinationStore.getState().show('chat');}export async function openNewSpaleChat(){return null;}export async function closeSpaleChat(){return true;}";
const explorerStub = "const state={rootPath:'D:/fixture/spalestudio'};const hook=sel=>sel?sel(state):state;hook.getState=()=>state;hook.subscribe=()=>()=>{};export const useFileExplorerStore=hook;";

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
function workspaceBrowser() {
  const ab = (...args) => {
    const done = spawnSync('agent-browser', args, { encoding: 'utf8', windowsHide: true, timeout: 45000 });
    if (done.error) throw done.error;
    if (done.status !== 0) throw Error('agent-browser ' + args[0] + ': ' + String(done.stderr || done.stdout || '').trim().split('\n').pop());
    return String(done.stdout || '');
  };
  const evaluate = async expression => {
    let out;
    try { out = ab('eval', expression).trim(); } catch (error) { return 'agent-browser: ' + error.message; }
    try { return JSON.parse(out); } catch { return out; }
  };
  const call = async (method, params = {}) => {
    if (method === 'Page.navigate') {
      for (let attempt = 0; attempt < 4; attempt++) {
        try { ab('eval', 'setTimeout(()=>{location.href=' + JSON.stringify(params.url) + '},60);true'); }
        catch { try { ab('open', params.url); } catch { } }
        for (let n = 0; n < 12; n++) {
          await delay(700);
          let at = '';
          try { at = JSON.parse(ab('eval', 'location.href').trim()); } catch { }
          if (at === params.url) return {};
        }
      }
      return {};
    }
    else if (method === 'Input.insertText') ab('eval', '(()=>{document.execCommand("insertText",false,' + JSON.stringify(params.text) + ');return true})()');
    else if (method === 'Input.dispatchKeyEvent') {
      const type = params.type === 'keyUp' ? 'keyup' : 'keydown';
      ab('eval', '(()=>{(document.activeElement||document.body).dispatchEvent(new KeyboardEvent(' + JSON.stringify(type) + ',{key:' + JSON.stringify(params.key) + ',code:' + JSON.stringify(params.code || params.key)
        + ',keyCode:' + Number(params.windowsVirtualKeyCode || 0) + ',which:' + Number(params.windowsVirtualKeyCode || 0) + ',shiftKey:' + !!((params.modifiers || 0) & 8) + ',ctrlKey:' + !!((params.modifiers || 0) & 2) + ',bubbles:true,cancelable:true}));return true})()');
    }
    else if (method === 'Emulation.setDeviceMetricsOverride') ab('set', 'viewport', String(params.width), String(params.height));
    else if (method === 'Page.captureScreenshot') {
      const file = path.join(artifact, 'shot-' + Date.now() + '.png');
      ab('screenshot', file);
      const data = fs.readFileSync(file).toString('base64');
      fs.rmSync(file, { force: true });
      return { data };
    }
    return {};
  };
  return { call, evaluate, close() {} };
}
async function until(expression, label) { for (let n = 0; n < 200; n++) { if (await client.evaluate(expression) === true) return; await delay(50); } throw Error('Timeout: ' + label + ' [' + JSON.stringify(await client.evaluate(expression).catch(error => String(error))) + '] page errors: ' + JSON.stringify(results.errors)); }
async function check(name, expression) {
  let value = await client.evaluate(expression);
  for (let again = 0; again < 3 && typeof value === 'string' && value.startsWith('agent-browser:'); again++) { await delay(1200); value = await client.evaluate(expression); }
  assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push(name); console.log('PASS ' + name);
}
const run = expression => client.evaluate('(()=>{' + expression + ';return true})()');
const click = selector => client.evaluate('(()=>{const e=document.querySelector(' + JSON.stringify(selector) + ');if(!e)throw Error("missing "+' + JSON.stringify(selector) + ');e.click();return true})()');
const CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Backspace: 8 };
const key = async (name, modifiers = 0) => {
  await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: CODES[name] ?? 0, modifiers });
  await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: CODES[name] ?? 0, modifiers });
};
async function typeAt(box, text) {
  await client.evaluate('(()=>{const e=' + box + ';if(!e)throw Error("no box: "+' + JSON.stringify(box) + ');e.focus();e.select();document.execCommand("delete");return true})()');
  await client.call('Input.insertText', { text });
  await delay(40);
  await until('__fixture.typed(' + box + ',' + JSON.stringify(text) + ')', 'the words in the box');
}
const size = (width, height) => client.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
async function fill(label, text) { await typeAt('__fixture.field(' + JSON.stringify(label) + ')', text); }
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
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', 'zustand', 'marked', 'dompurify', 'highlight.js/lib/core', ...['bash', 'c', 'cpp', 'css', 'diff', 'go', 'java', 'javascript', 'json', 'markdown', 'python', 'rust', 'shell', 'sql', 'typescript', 'xml', 'yaml'].map(name => 'highlight.js/lib/languages/' + name)] }, plugins: [{ name: 'chat-threads-fixture', enforce: 'pre', transform(_code, id) {
    const clean = id.split('?')[0].replaceAll('\\', '/');
    if (clean.endsWith('/src/renderer/lib/open-spale-chat.ts')) return { code: openStub, map: null };
    if (clean.endsWith('/src/renderer/stores/file-explorer-store.ts')) return { code: explorerStub, map: null };
  }, configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] === '/__empty.html') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>empty</title>'); return; }
      if (req.url?.split('?')[0] !== '/__bots.html') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, fixtureHtml)); } catch (error) { next(error); }
    });
  } }] });
  await server.listen();
  if (inStudio) client = workspaceBrowser();
  else {
    const profile = path.join(artifact, 'profile-' + Date.now());
    browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1280,860', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    let target, cdp;
    for (let n = 0; n < 80 && !target; n++) {
      try { cdp = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); target = (await (await fetch('http://127.0.0.1:' + cdp + '/json/list')).json()).find(t => t.type === 'page'); } catch { }
      if (!target) await delay(100);
    }
    assert.ok(target, 'browser target');
    client = await connect(target);
  }
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const url = 'http://127.0.0.1:' + port + '/__bots.html';
  if (inStudio) {
    await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__empty.html' });
    await until('location.pathname==="/__empty.html"&&document.title==="empty"', 'the empty page of this origin');
    await client.evaluate('(()=>{localStorage.clear();sessionStorage.clear();return true})()');
  }
  await client.call('Page.navigate', { url });
  await until('window.__fixture?.ready===true&&!!document.querySelector("[data-sidebar-bots]")&&__fixture.store.getState().listLoaded===true', 'the sidebar and the chat');

  await check('Spale Buds has one place in the sidebar: a section whose heading opens the page, with a way to make one', 'document.querySelector(".sb-bots-title .sb-head-label").textContent==="Spale Buds"&&/Meet the crew/.test(document.querySelector(".sb-bot-empty").textContent)&&!!document.querySelector("[aria-label=\\"New Bud\\"]")');

  await check('with no Bud yet the section is one row like the rows to come: three of the crew under the heading, and no count of none',
    '(()=>{const row=document.querySelector(".sb-bot-empty"),head=document.querySelector(".sb-bots-title .sb-head-label").getBoundingClientRect(),crew=row.querySelector(".sb-bot-crew").getBoundingClientRect();return (row.classList.contains("sb-bot-row")&&[...row.querySelectorAll(".sb-bot-crew .rt-bud")].map(i=>i.dataset.bud).join()==="specs,snooze,cappy"&&!document.querySelector(".sb-bots .sb-head-count")&&Math.abs(crew.left-head.left)<=4&&row.getBoundingClientRect().height>=34)||[crew.left,head.left,row.getBoundingClientRect().height]})()');
  await size(1680, 940);
  await click('.sb-bots-title');
  await until('document.body.dataset.show==="page"&&!!document.querySelector("[data-bud-stage]")', 'the Spale Buds page');
  await check('with no Bud yet the page is the choice: the nine of the crew first, one of them chosen, and beside them that one with what it needs to start',
    '(()=>{const s=document.querySelector("[data-bud-stage]"),crew=document.querySelector("[data-bud-crew]");return (document.querySelector(".bud-home-head h1").textContent==="Choose your first Bud"&&crew.querySelectorAll("[role=radio]").length===9&&crew.querySelector("[aria-checked=true]").dataset.bud==="snooze"&&__fixture.stage()==="snooze:Snooze"&&s.querySelector(".bud-stage-role").textContent==="Night watch"&&__fixture.field("Its job").value==="Read the diff since yesterday and list anything that needs a second look."&&s.querySelectorAll(".bud-set-picks button").length===3&&/spalestudio/.test(s.querySelector("[data-bud-folder]").textContent)&&__fixture.field("Runs on").options.length===2&&/Start with Snooze/.test(s.querySelector("[data-bud-start]").textContent)&&crew.getBoundingClientRect().right<=s.getBoundingClientRect().left&&!document.querySelector("#page .bm-roster")&&!document.querySelector("[data-bot-sheet]"))||__fixture.stage()})()');
  await check('there is no world: no scene is drawn, the Bud stands on its own colour in its own typeface',
    '(()=>{const l=document.querySelector("[data-bud-stage]"),n=getComputedStyle(l.querySelector(".bud-stage-name"));return (!document.querySelector(".bw, .world, .w-art")&&getComputedStyle(l).backgroundColor==="rgb(18, 23, 58)"&&/W Snooze/.test(n.fontFamily)&&n.fontWeight==="300")||[getComputedStyle(l).backgroundColor,n.fontFamily]})()');
  await check('everything is in view at once: the crew, whoever is chosen and its key, with nothing to scroll for',
    '(()=>{const sc=document.querySelector("[data-buds-home]"),k=document.querySelector("[data-bud-start]").getBoundingClientRect();return (sc.scrollHeight<=sc.clientHeight+1&&k.top>0&&k.bottom<=innerHeight)||[sc.scrollHeight,sc.clientHeight,k.bottom,innerHeight]})()');
  await screenshot('page-choose');
  await check('the Bud stands in front of a disc of its own, centred on it: nothing it has to stand on',
    '(()=>{const fig=document.querySelector(".bud-stage-figure"),d=fig.querySelector(".bud-disc").getBoundingClientRect(),a=fig.querySelector(".bud-stage-art").getBoundingClientRect();const off=Math.abs((d.left+d.width/2)-(a.left+a.width/2))+Math.abs((d.top+d.height/2)-(a.top+a.height/2));return (off<3&&d.width>a.width&&Math.abs(d.width-d.height)<2)||[off,d.width,a.width]})()');
  await check('the whole crew is on the page, each on its own colour with its name in its own typeface, its name over its picture and never across it', '(()=>{const t=[...document.querySelectorAll("[data-bud-crew] .bud-tile")];const colours=new Set(t.map(x=>getComputedStyle(x).backgroundColor)),faces=new Set(t.map(x=>getComputedStyle(x.querySelector(".bud-tile-name")).fontFamily.split(",")[0]));const clear=t.every(x=>x.querySelector(".bud-tile-role").getBoundingClientRect().bottom<=x.querySelector(".bud-tile-art").getBoundingClientRect().top+24);return (t.length===9&&colours.size===9&&faces.size===9&&clear)||[colours.size,faces.size,clear]})()');
  const lum = 'c=>{const [r,g,b]=c.match(/[\\d.]+/g).slice(0,3).map(v=>{v=Number(v)/255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b}';
  const crewReport = await client.evaluate('(async()=>{const lum=' + lum + ';const rgb=c=>c.match(/[\\d.]+/g).slice(0,3).map(Number);const con=(a,b)=>{a=lum("rgb("+a.join(",")+")");b=lum("rgb("+b.join(",")+")");return Math.round((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)*10)/10};const of=e=>rgb(getComputedStyle(e).color);const drawn=(e,under)=>{const c=getComputedStyle(e).backgroundColor,n=c.match(/[\\d.]+(?:e-?\\d+)?/g).map(Number),srgb=/^color\\(srgb/.test(c),a=n[3]??1;return n.slice(0,3).map((v,i)=>(srgb?v*255:v)*a+under[i]*(1-a))};const out=[];for(const tile of [...document.querySelectorAll("[data-bud-crew] [role=radio]")]){tile.click();await new Promise(r=>setTimeout(r,520));await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const l=document.querySelector("[data-bud-stage]"),n=l.querySelector(".bud-stage-name"),cs=getComputedStyle(n),ink=of(n),bg=rgb(getComputedStyle(l).backgroundColor),ta=l.querySelector(".bud-set textarea"),wash=drawn(ta,bg);ta.focus();await new Promise(r=>setTimeout(r,220));const lit=drawn(ta,bg);ta.blur();const lines=Math.round(n.getBoundingClientRect().height/parseFloat(cs.lineHeight));const tn=tile.querySelector(".bud-tile-name"),tbg=rgb(getComputedStyle(tile).backgroundColor),go=l.querySelector("[data-bud-start]");out.push({bud:l.dataset.bud,lines,fits:n.scrollWidth<=n.clientWidth+1,contrast:con(ink,bg),label:con(of(l.querySelector(".bud-set-field > span")),bg),field:Math.min(con(of(ta),wash),con(of(ta),lit)),seen:con(wash,bg)>=1.08,key:con(of(go),rgb(getComputedStyle(go).backgroundColor)),keySeen:con(rgb(getComputedStyle(go).backgroundColor),bg),tileFits:tn.scrollWidth<=tn.clientWidth+1,tileContrast:con(of(tn),tbg),tileRole:con(of(tile.querySelector(".bud-tile-role")),tbg)});}return JSON.stringify(out)})()');
  const crew = JSON.parse(crewReport);
  assert.equal(crew.length, 9, 'all nine chosen in turn');
  for (const one of crew) {
    assert.ok(one.lines === 1 && one.fits, one.bud + ': its name is on one line and fits its column ' + JSON.stringify(one));
    assert.ok(one.contrast >= 4.5, one.bud + ': its name can be read on its own ground (contrast ' + one.contrast + ')');
    assert.ok(one.label >= 4.5 && one.field >= 4.5 && one.key >= 4.5, one.bud + ': and so can the labels of its fields, what is written in them, and its key ' + JSON.stringify(one));
    assert.ok(one.seen, one.bud + ': a field can be told from the ground it lies on ' + JSON.stringify(one));
    assert.ok(one.keySeen >= 1.3, one.bud + ': its key can be told from the ground it is on ' + JSON.stringify(one));
    assert.ok(one.tileFits && one.tileContrast >= 4.5 && one.tileRole >= 4.5, one.bud + ': and its name and role on its tile ' + JSON.stringify(one));
  }
  results.checks.push('every one of the nine: its name on one line, and its name, its labels, its fields and its key in ink that can be read on its own ground, chosen and on its tile');
  console.log('PASS every one of the nine: its name on one line, and everything on its panel readable on its own ground ' + crew.map(one => one.bud + ' ' + one.contrast + '/' + one.label + '/' + one.field + '/' + one.key).join(', '));
  await screenshot('page-light-bud');
  await click('[data-bud-crew] [data-bud="cappy"]');
  await until('__fixture.stage()==="cappy:Cappy"', 'another of the crew is chosen');
  await delay(520);
  await check('whoever is chosen, the panel takes its colour and its typeface', '(()=>{const l=document.querySelector("[data-bud-stage]"),n=getComputedStyle(l.querySelector(".bud-stage-name"));return (getComputedStyle(l).backgroundColor==="rgb(194, 51, 31)"&&/W Cappy/.test(n.fontFamily))||[getComputedStyle(l).backgroundColor,n.fontFamily]})()');
  await client.evaluate('(()=>{document.querySelector("[data-bud-crew]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));return true})()');
  await until('__fixture.stage()==="miumiu:Miumiu"', 'the arrow keys walk the crew');
  await click('.bud-set-picks button:nth-child(2)');
  await check('one of the three things it is good at becomes its job, there on the page: nothing opens over it',
    '__fixture.field("Its job").value==="Update the project notes"&&document.querySelector(".bud-set-picks button:nth-child(2)").getAttribute("aria-pressed")==="true"&&!document.querySelector("[data-bot-sheet]")&&__fixture.stage()==="miumiu:Miumiu"');
  await click('[data-bud-crew] [data-bud="specs"]');
  await until('__fixture.stage()==="specs:Specs"', 'Specs chosen');
  await check('a job that was not typed follows the Bud that is chosen', '/^Review today.s commits and flag anything risky\\.$/.test(__fixture.field("Its job").value)');
  await run('__fixture.destination.getState().show("chat")');
  await until('document.body.dataset.show==="pane"', 'back in the chat');
  await click('[aria-label="New Bud"]');
  await until('document.body.dataset.show==="page"&&!!document.querySelector("[data-bud-stage]")', 'New Bud leads to the page');
  await check('New Bud in the sidebar leads to the page a Bud is chosen on, not to a sheet over it', '!document.querySelector("[data-bot-sheet]")&&document.querySelector("#page [data-buds-page]").dataset.tab==="new"&&__fixture.stage()==="specs:Specs"');
  await click('[data-bud-more-toggle]');
  await until('!!document.querySelector("[data-bud-more]")', 'the rest of what can be set');
  await check('its name, how other Buds see it and what it may do before asking are one press away, each offered from the Bud itself',
    '(()=>{const modes=[...document.querySelectorAll(".bud-set-modes [role=radio]")];return (__fixture.field("Name").placeholder==="Specs"&&/Reads every line/.test(__fixture.field("How other Buds see it").placeholder)&&modes.map(m=>m.textContent).join("|")==="Ask|Auto|Ask, except for edits|Never ask"&&document.querySelector(".bud-set-modes [aria-checked=true]").textContent==="Ask")||modes.map(m=>m.textContent)})()');
  await fill('Name', 'Rev');
  await fill('Its job', 'Review every commit before I push. Tell me what is risky.');
  await click('.bud-set-modes [role=radio]:last-child');
  await check('the key says who is about to start, and is still in view with everything open', '(()=>{const k=document.querySelector("[data-bud-start]"),b=k.getBoundingClientRect();return (/Start with Rev/.test(k.textContent)&&b.top>0&&b.bottom<=innerHeight)||[k.textContent,b.bottom,innerHeight]})()');
  await screenshot('page-setup');
  const callsBefore = await client.evaluate('__fixture.calls.length');
  await click('[data-bud-start]');
  await until('/^Rev:(idle|working)\\*$/.test(__fixture.rows())&&document.body.dataset.show==="pane"&&!document.querySelector("[data-bot-sheet]")', 'the Bud made, its conversation open');
  await size(1280, 800);
  await until('__fixture.sent.length===1&&__fixture.rows()==="Rev:working*"', 'the Bud started on its job');
  await check('a new Bud has one conversation of its own, under its name, with the approvals it was given, and it is started there: one message, sent once',
    '(()=>{const b=__fixture.bot("Rev"),t=__fixture.threads[b.threadId];const made=__fixture.calls.slice(' + callsBefore + ').filter(c=>c.op==="create"||c.op==="send");return (t.title==="Rev"&&t.mode==="fullAccess"&&b.bud==="specs"&&made.map(c=>c.op).join()==="create,send"&&made[1].input.id===b.threadId&&__fixture.store.getState().selectedId===b.threadId)||[t,made]})()');
  await check('its conversation says whose it is and that it is already at work: its name over the chat, and under it what it is doing', 'document.querySelector("[data-bot-bar]").dataset.botBar==="Rev"&&document.querySelector(".bot-bar-who strong").textContent==="Rev"&&document.querySelector(".bot-bar-who span").textContent==="working"');
  await check('the Bud is listed in the sidebar, lit while its conversation is open, and not among the chats', '(()=>{const rows=[...document.querySelectorAll(".sb-bot-row[data-bot]")];return (rows.length===1&&rows[0].dataset.bot==="Rev"&&!document.querySelector("#pane .bm-roster, #pane [data-bud-row]")&&rows[0].getAttribute("aria-current")==="true"&&!document.querySelector("#pane .cth-entry"))||rows.length})()');

  const firstWords = "Review every commit before I push. Tell me what is risky.";
  const firstNote = "Your owner has just started you: this is your first day. The message below is your job, in their words. Say hello in a line, then start on it now. If it is work that comes round again (every morning, every week), give yourself a routine for it and say when it runs.";
  await until('__fixture.said()===' + JSON.stringify(firstWords), 'its job said in its conversation');
  await check('its first message is its job, whatever its owner wrote there, and nothing else: how to begin (hello, start now, a routine where the work comes round again) is told in the block in front, that once',
    '(()=>{const m=__fixture.sent[0];return (m.id===__fixture.bot("Rev").threadId&&m.text.endsWith("\\n\\n"+' + JSON.stringify(firstNote) + '+"\\n[[/spale-context]]\\n\\n"+' + JSON.stringify(firstWords) + '))||m})()');
  await check('the first message carries who it is: its name, its job, its empty memory and how to remember',
    '(()=>{const t=__fixture.sent[0].text;return (/^\\[\\[spale-context [a-z0-9]+\\]\\]\\nYou are Rev, a persistent teammate/.test(t)&&t.includes("in your owner\\u0027s words:\\nReview every commit before I push.")&&t.includes("Your memory is empty so far.")&&t.includes("REMEMBER:"))||t})()');
  await check('the transcript shows the job as its owner wrote it, not what the app put in front, and a Bud that has started is not asked to pick an agent',
    '!/spale-context|persistent teammate|first day|Pick an agent/.test(document.querySelector("#pane").textContent)&&!document.querySelector("[data-bud-start-here]")');
  await until('__fixture.rows()==="Rev:working*"', 'working');
  await run('__fixture.reply(__fixture.bot("Rev").threadId,"Hello. I will look at each commit.\\n\\nREMEMBER: The owner wants every commit reviewed before a push.")');
  await until('__fixture.bot("Rev").notes.length===1', 'it remembered');
  await check('what it asks to remember is kept with it, and its conversation says how much it has written down', '__fixture.bot("Rev").notes[0].text==="The owner wants every commit reviewed before a push."&&__fixture.rows()==="Rev:idle*"');
  await check('once it has answered, what stands under its name is what it is', 'document.querySelector(".bot-bar-who span").textContent==="Reviewer"');
  await click('#pane .bm-pill');
  await until('!!document.querySelector("#pane [data-bud-panel=Rev]")', 'the panel beside the conversation');
  await check('its name opens who it is: its picture and name in its own colours and typeface, with its routines, its memory and what it was told to be',
    '(()=>{const p=document.querySelector("#pane [data-bud-panel]"),card=p.querySelector(".bm-profile"),n=getComputedStyle(p.querySelector(".bm-profile-name"));return (getComputedStyle(card).backgroundColor==="rgb(255, 216, 77)"&&/W Specs/.test(n.fontFamily)&&n.color==="rgb(31, 26, 10)"&&p.querySelector(".bm-profile-role").textContent==="Reviewer"&&[...p.querySelectorAll("[data-bud-tab]")].map(t=>t.textContent).join("|")==="Routines|Memory1|About")||p.textContent})()');
  await click('#pane [data-bud-tab=memory]');
  await check('and its memory is read there, beside the conversation', '/every commit reviewed before a push/.test(document.querySelector("#pane [data-bud-panel] [data-bot-memory]").textContent)');
  await click('#pane .bm-pill');
  await until('!document.querySelector("#pane [data-bud-panel]")', 'the panel closed');
  await run('__fixture.store.getState().send(__fixture.bot("Rev").threadId,"second")');
  await until('__fixture.sent.length===2', 'the second message');
  await check('its memory changed, so it is told again, with what it wrote down, and how to begin is not said a second time', '(()=>{const t=__fixture.sent[1].text;return (t.includes("- The owner wants every commit reviewed before a push.")&&!t.includes("first day")&&t.endsWith("[[/spale-context]]\\n\\nsecond"))||t})()');
  await run('__fixture.reply(__fixture.bot("Rev").threadId,"Noted.\\n\\nREMEMBER: password is hunter2\\n\\n~~~\\nREMEMBER: only an example\\n~~~")');
  await until('__fixture.store.getState().threads[__fixture.bot("Rev").threadId].status==="idle"', 'idle');
  await delay(80);
  await check('a secret is never remembered, and a line shown inside a code block is not a request', '__fixture.bot("Rev").notes.length===1');
  await run('__fixture.store.getState().send(__fixture.bot("Rev").threadId,"third")');
  await until('__fixture.sent.length===3', 'the third message');
  await check('nothing about it changed, so the next message is only what was typed', '__fixture.sent[2].text==="third"&&__fixture.said()===' + JSON.stringify(firstWords + ' | second | third'));
  await run('__fixture.reply(__fixture.bot("Rev").threadId,"Ok.")');
  await screenshot('bud-chat');

  await check('its bar says what it may do without asking, and it was told the same in plain words',
    '(()=>{const chip=document.querySelector("[data-bot-approvals]"),t=__fixture.sent[0].text;return (chip.dataset.botApprovals==="fullAccess"&&/Never asks/.test(chip.textContent)&&t.includes("Your computer: you work in the folder D:/fixture/spalestudio")&&t.includes("You may act without asking. That is trust, not licence"))||[chip.textContent,t]})()');
  await click('[data-bot-computer]');
  await until('__fixture.panel.getState().collapsed===false&&__fixture.panel.getState().current().view==="browser"&&document.querySelector("[data-bot-computer]").getAttribute("aria-pressed")==="true"', 'its computer open');
  await check('a Bud\'s computer opens beside its conversation: the panel with the Browser that belongs to this chat', '__fixture.panel.getState().collapsed===false');
  await click('[data-bot-computer]');
  await until('__fixture.panel.getState().collapsed===true&&document.querySelector("[data-bot-computer]").getAttribute("aria-pressed")==="false"', 'its computer closed');
  await run('const t=__fixture.threads[__fixture.bot("Rev").threadId];Object.assign(t,{status:"waiting",pendingApprovals:1});__fixture.emit({type:"thread",thread:{...t}})');
  await until('__fixture.rows()==="Rev:asking*"', 'a question waiting');
  await check('a Bud that is waiting for its owner\'s answer says so on its row and over its conversation', '/needs you/.test(__fixture.rowOf("Rev").querySelector(".sb-bud-line").textContent)&&__fixture.rowOf("Rev").classList.contains("is-asking")&&/needs you/.test(document.querySelector(".bot-bar-who span").textContent)');
  await run('const t=__fixture.threads[__fixture.bot("Rev").threadId];Object.assign(t,{status:"idle",pendingApprovals:0});__fixture.emit({type:"thread",thread:{...t}})');
  await until('__fixture.rows()==="Rev:idle*"', 'answered');

  await click('.bot-bar-icon');
  await until('!!document.querySelector("[data-bot-memory]")', 'the sheet with its memory');
  await check('the sheet a Bud is changed in is drawn above a destination, which the Buds\' page and a Bud\'s chat both are: it used to come up underneath',
    '(()=>{const probe=document.createElement("div");probe.className="dest-overlay";probe.style.display="none";document.body.appendChild(probe);const page=Number(getComputedStyle(probe).zIndex);probe.remove();const sheet=Number(getComputedStyle(document.querySelector("[data-bot-sheet]").parentElement).zIndex);return (page>0&&sheet>page)||[sheet,page]})()');
  await check('its sheet shows what it has written down', 'document.querySelectorAll("[data-bot-memory] li").length===1&&/reviewed before a push/.test(document.querySelector("[data-bot-memory] li").textContent)');
  await typeAt('document.querySelector(".bot-note-add input")', 'We ship on Fridays.');
  await key('Enter');
  await until('__fixture.bot("Rev").notes.length===2', 'a note added by hand');
  await screenshot('sheet-edit');
  await fill('Name', 'Reviewer');
  await click('.bot-sheet-foot .btn-primary');
  await until('__fixture.rows()==="Reviewer:idle*"', 'renamed');
  await check('a new name is its conversation\'s name too', '__fixture.threads[__fixture.bot("Reviewer").threadId].title==="Reviewer"');
  await run('__fixture.store.getState().send(__fixture.bot("Reviewer").threadId,"who are you")');
  await until('__fixture.sent.length===4', 'a message after the change');
  await check('and it is told who it is now, with the note its owner added', '(()=>{const t=__fixture.sent[3].text;return (/You are Reviewer, a persistent teammate/.test(t)&&t.includes("- We ship on Fridays.")&&t.endsWith("\\n\\nwho are you"))||t})()');
  await run('__fixture.reply(__fixture.bot("Reviewer").threadId,"I am Reviewer.")');

  await run('const id=__fixture.bot("Reviewer").threadId;__fixture.old=id;delete __fixture.threads[id];__fixture.emit({type:"removed",threadId:id})');
  await until('!__fixture.store.getState().threads[__fixture.old]', 'its conversation deleted from under it');
  await run('__fixture.rowOf("Reviewer").click()');
  await until('(()=>{const b=__fixture.bot("Reviewer");return b.threadId!==__fixture.old&&!!__fixture.threads[b.threadId]&&__fixture.store.getState().selectedId===b.threadId})()', 'a new conversation');
  await until('!!document.querySelector("#pane [data-bud-start-here=Reviewer]")', 'the start of an empty conversation with a Bud');
  await check('an empty conversation with a Bud says whose it is and what it would start on, with one key, in place of the app asking to pick an agent',
    '(()=>{const h=document.querySelector("#pane [data-bud-start-here]"),keys=[...h.querySelectorAll("button")];return (h.querySelector("h1").textContent==="Reviewer has not started yet"&&h.querySelector("p").textContent==="Review every commit before I push. Tell me what is risky."&&keys.length===1&&keys[0].textContent==="Start Reviewer"&&getComputedStyle(keys[0]).backgroundColor!=="rgba(0, 0, 0, 0)"&&getComputedStyle(keys[0]).backgroundColor!==getComputedStyle(keys[0]).color&&!/Pick an agent/.test(document.querySelector("#pane").textContent)&&!!document.querySelector("#pane .asg-composer"))||h.textContent})()');
  await screenshot('bud-start');
  await click('#pane [data-bud-start-here] button');
  await until('__fixture.sent.length===5&&!document.querySelector("#pane [data-bud-start-here]")', 'a message in the new conversation');
  await check('its key starts it: its job is said there, and a Bud that already has a memory is told its conversation starts again, not that it is its first day',
    '(()=>{const m=__fixture.sent[4];return (m.id===__fixture.bot("Reviewer").threadId&&m.text.endsWith("\\n\\n"+' + JSON.stringify("Your owner has started your conversation again. The message below is your job, in their words. Say hello in a line, then start on it now. If it is work that comes round again (every morning, every week), give yourself a routine for it and say when it runs.") + '+"\\n[[/spale-context]]\\n\\n"+' + JSON.stringify(firstWords) + ')&&__fixture.said()===' + JSON.stringify(firstWords) + ')||m})()');
  await check('a Bud whose conversation was deleted gets a new one and is told everything again: it is its name, its job and its memory', '(()=>{const t=__fixture.sent[4].text;return (/You are Reviewer/.test(t)&&t.includes("- We ship on Fridays.")&&t.includes("Review every commit"))||t})()');
  await run('__fixture.reply(__fixture.bot("Reviewer").threadId,"Back.")');
  await until('__fixture.rows()==="Reviewer:idle*"', 'idle again');

  const tid = '__fixture.bot("Reviewer").threadId';
  await run('__fixture.store.getState().send(' + tid + ',"every weekday at 8 tell me what changed")');
  await until('__fixture.sent.length===6', 'the request for a routine');
  await check('a Bud is told how to start a routine, in the same block as its name', '/To start a routine or a reminder, write a line of its own: "ROUTINE: <when> \\| <what to do>"/.test(__fixture.sent[4].text)');
  await run('__fixture.reply(' + tid + ',"Done, every weekday at eight.\\n\\nROUTINE: weekdays 08:00 | Tell me what changed on the board since yesterday.")');
  await until('__fixture.bot("Reviewer").routines.length===1', 'a routine from the chat');
  await check('a routine asked for in the chat is made from the Bud\'s own line, and its conversation says it has one',
    '(()=>{const r=__fixture.bot("Reviewer").routines[0];return (r.when.kind==="daily"&&r.when.at===480&&r.when.days.join()==="1,2,3,4,5"&&r.enabled&&r.nextAt>Date.now()&&document.querySelector("[data-bot-routines-count] b").textContent==="1")||r})()');
  const due = 'const b=__fixture.bot("Reviewer");__fixture.bots.useBots.setState(s=>({bots:{...s.bots,[b.id]:{...b,routines:b.routines.map(r=>({...r,nextAt:Date.now()-1000}))}}}));__fixture.bots.tickRoutines()';
  await run(due);
  await until('__fixture.sent.length===7', 'the routine ran');
  await check('when its time comes the routine is said in the Bud\'s own conversation, the Bud is told it has it, and its next time is set',
    '(()=>{const t=__fixture.sent[6].text,r=__fixture.bot("Reviewer").routines[0];return (t.endsWith("[Routine: weekdays at 08:00]\\nTell me what changed on the board since yesterday.")&&t.includes("1. weekdays 08:00 | Tell me what changed on the board since yesterday.")&&r.nextAt>Date.now()&&r.lastAt>0)||[t,r]})()');
  await check('the person sees it in the chat as what was asked, by the routine', '__fixture.said().endsWith("[Routine: weekdays at 08:00]\\nTell me what changed on the board since yesterday.")');
  await run(due);
  await delay(250);
  await check('a routine whose time comes while the Bud is in a turn waits for the turn to end', '__fixture.sent.length===7');
  await run('__fixture.reply(' + tid + ',"Nothing changed.")');
  await until('__fixture.sent.length===8', 'the waiting routine ran when the conversation came free');
  await check('and runs once it is free, with nothing put in front of it this time', '__fixture.sent[7].text==="[Routine: weekdays at 08:00]\\nTell me what changed on the board since yesterday."');
  await run('__fixture.reply(' + tid + ',"Still nothing. Stopping it.\\n\\nSTOP ROUTINE: 1")');
  await until('__fixture.bot("Reviewer").routines.length===0&&!document.querySelector("[data-bot-routines-count]")', 'the Bud stopped its routine');
  await click('.bot-bar-icon');
  await until('!!document.querySelector("[data-bot-routines]")', 'the sheet with its routines');
  const typeInto = (selector, text) => typeAt('document.querySelector(' + JSON.stringify(selector) + ')', text);
  await typeInto('.bot-routine-when', 'sometimes');
  await typeInto('[aria-label="What the routine does"]', 'Check the build on main');
  await click('.bot-routine-add button');
  await until('!!document.querySelector(".bot-routine-error")', 'a time that cannot be read');
  await check('a time that cannot be read is refused with the forms that can', '/is not a time a routine can run at/.test(document.querySelector(".bot-routine-error").textContent)&&__fixture.bot("Reviewer").routines.length===0');
  await typeInto('.bot-routine-when', 'every 2h');
  await click('.bot-routine-add button');
  await until('document.querySelectorAll("[data-bot-routines] li").length===1', 'a routine added by hand');
  await check('a routine can be added by hand, and says when it runs next', '(()=>{const li=document.querySelector("[data-bot-routines] li");return (/Check the build on main/.test(li.textContent)&&/every 2 hours, next /.test(li.textContent))||li.textContent})()');
  await screenshot('sheet-routines');
  await click('[data-bot-routines] li [aria-label^="Pause"]');
  await until('document.querySelector("[data-bot-routines] li").classList.contains("is-paused")', 'paused');
  await check('a paused routine is never due', '(()=>{__fixture.bots.tickRoutines(Date.now()+86400000*3);return __fixture.sent.length===8&&/paused/.test(document.querySelector("[data-bot-routines] li").textContent)})()');
  await click('[data-bot-routines] li [aria-label^="Resume"]');
  await until('!document.querySelector("[data-bot-routines] li").classList.contains("is-paused")', 'resumed');
  await click('.bot-sheet-foot .btn-secondary');
  await until('!document.querySelector("[data-bot-sheet]")', 'the sheet closed');

  await run('__fixture.bots.createBot({name:"Postie",bud:"postie",job:"Tell what changed.",about:"Knows what changed on the board",provider:"claude",cwd:"D:/fixture/spalestudio",mode:"ask"})');
  await until('__fixture.rows().includes("Postie:idle")', 'a second Bud');
  const pid = '__fixture.bot("Postie").threadId';
  await run('__fixture.store.getState().send(' + tid + ',"what changed today?")');
  await until('__fixture.sent.length===9', 'a question for the first Bud');
  await check('a Bud with a teammate is told who it is and how to ask it', '(()=>{const t=__fixture.sent[8].text;return (t.includes("Your teammates here: Postie (Knows what changed on the board).")&&t.includes("ASK @Name: <question>"))||t})()');
  await run('__fixture.reply(' + tid + ',"Let me ask.\\n\\nASK @Postie: What changed on the board today?")');
  await until('__fixture.sent.length===10', 'the question carried to the teammate');
  await check('a Bud\'s question is said in its teammate\'s own conversation, as a message from it, and the teammate is told who it is',
    '(()=>{const m=__fixture.sent[9];return (m.id===' + pid + '&&/^\\[\\[spale-context [a-z0-9]+\\]\\]\\nYou are Postie/.test(m.text)&&/\\[Message from Reviewer, your teammate\\. Answer it here: your answer is carried back to Reviewer, not to your owner\\. Ref g-[a-z2-9]{6}\\]\\nWhat changed on the board today\\?$/.test(m.text))||m})()');
  await check('and the teammate is seen to be working on it', '/Postie:working/.test(__fixture.rows())');
  await run('__fixture.reply(' + pid + ',"Three tasks moved to done.\\n\\nREMEMBER: Reviewer asks about the board.")');
  await until('__fixture.sent.length===11', 'the answer carried back');
  await check('its answer is carried back into the asker\'s conversation, without the lines that were for the app, and what it chose to remember is its own',
    '(()=>{const m=__fixture.sent[10];return (m.id===' + tid + '&&m.text.endsWith("[Answer from Postie]\\nThree tasks moved to done.")&&__fixture.bot("Postie").notes.length===1)||m})()');
  await run('__fixture.reply(' + tid + ',"Postie says three tasks moved.\\n\\nASK @Postie: one\\nASK @Postie: two\\nASK @Postie: three\\nASK @Postie: four")');
  await until('__fixture.toasts.getState().toasts.some(t=>/has asked Postie several times in a few minutes/.test(t.message))', 'the limit');
  await until('__fixture.sent.length===12', 'the first of them carried');
  await check('a Bud that keeps asking the same teammate is stopped, its owner is told, and its teammate answers one question at a time',
    '(()=>{const m=__fixture.sent[11];return (m.id===' + pid + '&&m.text.endsWith("\\none")&&__fixture.sent.length===12)||m})()');

  await click('.sb-bots-title');
  await until('document.body.dataset.show==="page"&&__fixture.roster()==="Reviewer:specs Postie:postie"', 'the page with two Buds');
  await check('the Buds are in the sidebar the way chats are: the room for all of them first, then each Bud a row with its face on its own colour, its name and one line; the page has no list of its own',
    '(()=>{const list=document.querySelector(".sb-bot-list"),r=list.querySelector("[data-bot=Reviewer]"),disc=getComputedStyle(r.querySelector(".sb-bud-face"),"::before");return (list.firstElementChild.matches("[data-buds-groups]")&&list.querySelector("[data-bot-room]").dataset.botRoom==="everyone"&&disc.backgroundColor==="rgb(255, 216, 77)"&&r.querySelector(".sb-bud-top .sb-bot-name").textContent==="Reviewer"&&r.querySelector(".sb-bud-line").textContent.length>0&&!document.querySelector("#page .bm-roster, #page [data-bud-row]")&&document.querySelector("#page [data-buds-page]").dataset.budsPlace==="home")||list.textContent})()');
  await check('a row says what its Bud is doing, and beside the list somebody not on the crew yet is offered, under a heading that says this adds one', '/working/.test(document.querySelector(".sb-bot-row[data-bot=Postie] .sb-bud-line").textContent)&&__fixture.stage()==="snooze:Snooze"&&/Add Snooze/.test(document.querySelector("[data-bud-start]").textContent)&&document.querySelector("#page .bud-home-head h1").textContent==="Add a Bud"&&[...document.querySelectorAll("#page .bud-tile-yours")].map(e=>e.closest(".bud-tile").dataset.bud).join()==="postie,specs"');
  await check('every name in the list is on one line, and no row is wider than the list', '(()=>{const rows=[...document.querySelectorAll(".sb-bot-list .sb-bud-row")];return rows.length===3&&rows.every(r=>{const b=r.querySelector(".sb-bot-name").getBoundingClientRect();return b.height<24&&r.scrollWidth<=r.clientWidth+1})})()');
  await screenshot('page-crew');
  await click('.sb-bot-row[data-bot=Reviewer]');
  await until('document.body.dataset.show==="pane"&&__fixture.store.getState().selectedId===' + tid, 'a row opens its conversation');
  await check('with a conversation open the sidebar still lists the Buds, the open one lit, and its heading is not', '!!document.querySelector(".sb-bot-list [data-bot=Reviewer][aria-current=true]")&&!document.querySelector(".sb-bots-title").classList.contains("is-active")&&document.querySelector(".sb-bots .sb-head-count").textContent==="2"');
  await check('a row opens that Bud\'s conversation, with no list beside it in the chat','document.querySelector("[data-bot-bar]").dataset.botBar==="Reviewer"&&!document.querySelector("#pane .bm-roster, #pane [data-bud-row]")&&[...document.querySelectorAll(".sb-bot-row[data-bot]")].map(r=>r.dataset.bot+(r.getAttribute("aria-current")?"*":"")).join(" ")==="Reviewer* Postie"');

  await size(1680, 940);
  await check('with two Buds the list has two parts, each under its own heading, and Groups has its own way to add beside it',
    '(()=>{const secs=[...document.querySelectorAll(".sb-bot-sec")].map(s=>s.textContent.trim());return (secs.join("|")==="Groups|Buds"&&document.querySelector(".sb-bots [data-buds-new-group]").getAttribute("aria-label")==="New group"&&document.querySelector(".sb-bots .sb-head-add").getAttribute("aria-label")==="New Bud")||secs})()');
  await click('.sb-bots [data-buds-new-group]');
  await until('document.body.dataset.show==="page"&&!!document.querySelector("[data-bud-group-form]")', 'the screen a group is made on');
  await check('a group is made on the page, not over it: your own Buds to choose from on the left, the group as it will be on the right',
    '(()=>{const f=document.querySelector("[data-bud-group-form]"),card=f.querySelector("[data-bud-group-card]");return (document.querySelector("#page [data-buds-page]").dataset.tab==="group"&&[...f.querySelectorAll("[data-bud-member]")].map(t=>t.dataset.budMember).join()==="Reviewer,Postie"&&f.querySelector(".bud-group-tiles").getBoundingClientRect().right<=card.getBoundingClientRect().left&&f.querySelector("[data-bud-group-save]").getAttribute("aria-disabled")==="true"&&!document.querySelector("#page .bm-roster")&&!document.querySelector(".modal-overlay"))||f.textContent})()');
  await click('[data-bud-group-save]');
  await until('!!document.querySelector(".bud-group-error")', 'why it is not a group yet');
  await check('with nobody chosen it is not a group, and the screen says why in words', '/Choose at least 2 Buds/.test(document.querySelector(".bud-group-error").textContent)&&__fixture.groups().length===0');
  await click('[data-bud-member=Postie]');
  await click('[data-bud-member=Reviewer]');
  await check('the Buds pressed in are the group, in the order they were pressed: the first is the one who answers when nobody is named',
    '(()=>{const f=document.querySelector("[data-bud-group-form]");const order=[...f.querySelectorAll(".bud-group-order li span")].map(s=>s.textContent).join();return (order==="Postie,Reviewer"&&/answers first/.test(f.querySelector("[data-bud-member=Postie]").textContent)&&f.querySelectorAll(".bud-group-face").length===2&&f.querySelector(".bud-group-field input").placeholder==="Postie and Reviewer"&&/Create group of 2/.test(f.querySelector("[data-bud-group-save]").textContent)&&!f.querySelector(".bud-group-error"))||order})()');
  await typeAt('document.querySelector(".bud-group-field input")', 'Release');
  await check('every name on the group screen is on one line and inside its tile', '[...document.querySelectorAll("[data-bud-group-form] .bud-tile-name")].every(n=>n.scrollWidth<=n.clientWidth+1&&n.getBoundingClientRect().height<48)');
  await screenshot('group-new');
  const sentAtGroup = await client.evaluate('__fixture.sent.length');
  await click('[data-bud-group-save]');
  await until('document.body.dataset.show==="pane"&&__fixture.groups().length===1&&!!document.querySelector("#pane [data-group-chat]")', 'the group, and its conversation');
  await check('making a group sends nothing, opens its conversation under its name, and lists it under Groups after Everyone',
    '(()=>{const g=__fixture.groups()[0],rooms=[...document.querySelectorAll(".sb-bot-list [data-bot-room]")],row=rooms[1],head=document.querySelector("#pane [data-buds-room-head]");const names=g.members.map(id=>__fixture.bots.useBots.getState().bots[id].name).join();return (g.name==="Release"&&names==="Postie,Reviewer"&&__fixture.sent.length===' + sentAtGroup + '&&rooms.length===2&&rooms[0].dataset.botRoom==="everyone"&&row.dataset.botRoom===g.id&&row.getAttribute("aria-current")==="true"&&row.querySelector(".sb-bot-name").textContent==="Release"&&head.dataset.budsRoomHead===g.id&&head.querySelector("strong").textContent==="Release"&&__fixture.savedGroups().length===1)||[g,names,rooms.length]})()');
  await check('the room says who answers when nobody is named, in the same words above the box and in its welcome', '(()=>{const how=document.querySelector(".grp-how").textContent,hello=document.querySelector(".grp-empty p").textContent;return (how==="nobody named, so Postie answers"&&/With nobody named, Postie answers and brings in the others\\./.test(hello))||[how,hello]})()');
  await screenshot('group-room');
  await click('#pane [data-buds-room-head] .bm-pill');
  await until('document.body.dataset.show==="page"&&/Change this group/.test(document.querySelector("[data-bud-group-form] h1")?.textContent||"")', 'the group, to change');
  await check('a group is changed where it was made, starting from what it is', '(()=>{const f=document.querySelector("[data-bud-group-form]");return (f.querySelector(".bud-group-field input").value==="Release"&&[...f.querySelectorAll("[aria-checked=true]")].map(t=>t.dataset.budMember).sort().join()==="Postie,Reviewer"&&!!f.querySelector("[data-bud-group-delete]")&&/Save group/.test(f.querySelector("[data-bud-group-save]").textContent))||f.textContent})()');
  await client.evaluate('(()=>{const b=[...document.querySelectorAll("[data-bud-group-form] .bud-quiet")].find(x=>x.textContent==="Cancel");b.click();return true})()');
  await until('document.body.dataset.show==="pane"&&!!document.querySelector("#pane [data-group-chat]")', 'back in the group, unchanged');
  await size(1280, 800);

  await check('the Buds are kept on this computer', '(()=>{const s=__fixture.savedBots().find(b=>b.name==="Reviewer");return (__fixture.savedBots().length===2&&s.notes.length===2&&s.routines.length===1&&s.routines[0].when.minutes===120)||__fixture.savedBots()})()');
  await client.call('Page.navigate', { url });
  await until('window.__fixture?.ready===true&&__fixture.rows().startsWith("Reviewer:")&&__fixture.rows().includes("Postie:")', 'the Buds after a restart');
  await check('and are there after a restart, routines and all', '__fixture.bot("Reviewer").notes.length===2&&__fixture.bot("Reviewer").routines.length===1');
  await check('and so is the group that was made, listed in the sidebar after Everyone', '(()=>{const rooms=[...document.querySelectorAll(".sb-bot-row--room")].map(r=>r.querySelector(".sb-bot-name").textContent).join("|");return (__fixture.groups().map(g=>g.name).join()==="Release"&&rooms==="Everyone|Release")||rooms})()');

  const typeRoom = (text) => typeAt('document.querySelector("[data-group-chat] textarea")', text);
  const rid = '__fixture.bot("Reviewer").threadId', qid = '__fixture.bot("Postie").threadId';
  await click('[data-bot-room]');
  await until('!!document.querySelector("#pane [data-group-chat]")&&document.querySelector("[data-bot-room]").getAttribute("aria-current")==="true"', 'the Buds\' room');
  await check('with two Buds there is a room for all of them, and with nobody named the first Bud is the one who answers',
    '(()=>{const pressed=[...document.querySelectorAll(".grp-chip[aria-pressed=true]")].map(c=>c.textContent).join("|"),how=document.querySelector(".grp-how").textContent;return (pressed==="Reviewer"&&how==="nobody named, so Reviewer answers"&&document.querySelectorAll(".grp-chip").length===3&&!document.querySelector("[data-bot-bar]"))||[pressed,how]})()');
  await typeRoom('what is the status?');
  await key('Enter');
  await until('__fixture.sent.length===1', 'the room\'s message reached the first Bud');
  await check('a message in the room is said in that Bud\'s own conversation, with its name in the room', '(()=>{const m=__fixture.sent[0];return (m.id===' + rid + '&&m.text.includes("[Group chat. Your name here is Reviewer. Also in the room: Postie")&&m.text.includes("This message is for you.")&&m.text.endsWith("what is the status?"))||m})()');
  await run('__fixture.reply(' + rid + ',"Let me ask.\\n\\nASK @Postie: What is the status?")');
  await until('__fixture.sent.length===2&&__fixture.sent[1].id===' + qid, 'the first Bud brought in its teammate');
  await delay(1400);
  await check('while its teammate is still answering, the Bud is still working on the room\'s message', '(()=>{const a=[...document.querySelectorAll(".grp-answer")].map(x=>x.dataset.roomAnswer+":"+[...x.classList].find(c=>c.startsWith("is-")).slice(3)).join(" ");return a==="Reviewer:working"||a})()');
  await run('__fixture.reply(' + qid + ',"All green.")');
  await until('__fixture.sent.length===3&&__fixture.sent[2].id===' + rid, 'the teammate\'s answer carried back');
  await run('__fixture.reply(' + rid + ',"Postie says everything is green.")');
  await until('document.querySelector(".grp-answer[data-room-answer=Reviewer]").classList.contains("is-done")', 'the first Bud answered the room');
  await check('its answer in the room is everything it said, before and after asking, without the lines that were for the app', '(()=>{const t=document.querySelector(".grp-answer[data-room-answer=Reviewer] .grp-said").textContent;return (/Let me ask\\./.test(t)&&/Postie says everything is green\\./.test(t)&&!/ASK @Postie/.test(t)&&!/Answer from/.test(t))||t})()');
  await typeRoom('@everyone one line each: what are you on?');
  await key('Enter');
  await until('__fixture.sent.length===5', '@everyone reached both');
  await check('@everyone goes to every Bud, each in its own conversation', '[__fixture.sent[3].id,__fixture.sent[4].id].sort().join()===[' + rid + ',' + qid + '].sort().join()&&__fixture.sent[3].text.includes("This message is for everyone.")');
  await run('__fixture.reply(' + rid + ',"Reviewing.");__fixture.reply(' + qid + ',"Summarising.")');
  await until('[...document.querySelectorAll(".grp-answer.is-done")].length===3', 'both answered');
  await screenshot('buds-room');
  await run('__fixture.rowOf("Reviewer").click()');
  await until('!document.querySelector("#pane [data-group-chat]")&&document.querySelector("[data-bot-bar]")?.dataset.botBar==="Reviewer"', 'out of the room, into one Bud\'s conversation');
  await check('a Bud\'s row leaves the room for its own conversation, where what it said in the room is too', '__fixture.said().includes("what is the status?")');

  await run('__fixture.store.getState().send(' + rid + ',"where is the storage key read?")');
  await until('__fixture.sent.length===6', 'a question that can be handed off');
  await check('a Bud with a folder is told it can hand work to a helper', '__fixture.sent.some(m=>m.id===' + rid + '&&m.text.includes("HELPER: <the whole task>"))');
  await run('__fixture.reply(' + rid + ',"I will have that looked up.\\n\\nHELPER: Find every file under src that reads the storage key spale.bots.v1 and list them.")');
  await until('__fixture.sent.length===7&&!!__fixture.titled("Reviewer: helper")', 'the helper started');
  const hid = '__fixture.titled("Reviewer: helper").id';
  await check('a helper is a conversation of its own for that one task, read-only, told it is nobody, and not listed among the chats',
    '(()=>{const t=__fixture.titled("Reviewer: helper"),m=__fixture.sent[6];return (t.mode==="readOnly"&&m.id===t.id&&/^\\[You are a short-lived helper for Reviewer\\./.test(m.text)&&m.text.endsWith("Find every file under src that reads the storage key spale.bots.v1 and list them.")&&__fixture.bots.botThreadIds(__fixture.bots.useBots.getState().bots).has(t.id))||[t,m]})()');
  await check('it shows as a card over the Bud\'s chat, running', '(()=>{const c=document.querySelector("[data-bot-helpers] li");return (c.classList.contains("is-running")&&/Find every file under src/.test(c.textContent)&&/Running/.test(c.textContent))||c?.outerHTML})()');
  await run('window.__hid=' + hid + ';__fixture.reply(window.__hid,"Two files: lib/bots/bots.ts and scripts/check-bots-browser.cjs.")');
  await until('__fixture.sent.length===8&&__fixture.sent[7].id===' + rid, 'the helper\'s result carried back');
  await check('its result is carried into the Bud\'s conversation, its card says completed, and its conversation is gone',
    '(()=>{const m=__fixture.sent[7],c=document.querySelector("[data-bot-helpers] li");return (m.text.startsWith("[Helper result: Find every file under src")&&m.text.endsWith("Two files: lib/bots/bots.ts and scripts/check-bots-browser.cjs.")&&c.classList.contains("is-done")&&/Completed/.test(c.textContent)&&!__fixture.threads[window.__hid])||[m,c.outerHTML,Object.keys(__fixture.threads)]})()');
  await run('__fixture.reply(' + rid + ',"It is read in two files.")');
  await screenshot('helpers');

  await click('.bot-bar-icon');
  await until('!!document.querySelector("[data-bot-sheet]")', 'the sheet');
  await client.evaluate('(()=>{const b=[...document.querySelectorAll(".bot-modes [role=radio]")].find(x=>x.textContent==="Auto");b.click();return true})()');
  await click('.bot-sheet-foot .btn-primary');
  await until('__fixture.bot("Reviewer").auto===true&&!document.querySelector("[data-bot-sheet]")', 'Auto chosen');
  await check('Auto is the Ask mode with a review, and the Bud\'s line says so', '__fixture.threads[' + rid + '].mode==="ask"&&/Asks when it should/.test(document.querySelector("[data-bot-approvals]").textContent)');
  await run('__fixture.store.getState().send(' + rid + ',"rename the helper function in bots.ts")');
  await until('__fixture.sent.length===9', 'what the owner asked for');
  await check('and the Bud is told how its requests are handled now', '__fixture.sent[8].text.includes("passed by a reviewer")');
  const options = '[{id:"allow_always",label:"Always allow"},{id:"allow",label:"Allow"},{id:"deny",label:"Deny",destructive:true}]';
  await run('__fixture.approval(' + rid + ',{requestId:"req-1",kind:"fileChange",summary:"Edit src/renderer/lib/bots/bots.ts",detail:"- function helper()\\n+ function helperOf()",options:' + options + '})');
  await until('__fixture.sent.length===10&&!!__fixture.titled("Reviewer: approvals")', 'the request went to a review');
  await check('a request that the rules do not settle goes to a read-only review, with the owner\'s words and the action quoted as data',
    '(()=>{const t=__fixture.titled("Reviewer: approvals"),m=__fixture.sent[9];return (t.mode==="readOnly"&&m.id===t.id&&/^\\[Approval review g-[a-z2-9]{6}\\]/.test(m.text)&&m.text.includes("rename the helper function in bots.ts")&&m.text.includes("Edit src/renderer/lib/bots/bots.ts")&&!__fixture.calls.some(c=>c.op==="approve"))||[t,m]})()');
  await run('__fixture.reply(__fixture.titled("Reviewer: approvals").id,"ALLOW")');
  await until('__fixture.calls.some(c=>c.op==="approve")', 'the request passed');
  await check('a plain ALLOW presses "allow once" for that one request, never "always"', '(()=>{const c=__fixture.calls.filter(x=>x.op==="approve");return (c.length===1&&c[0].input.id===' + rid + '&&c[0].input.requestId==="req-1"&&c[0].input.decision==="allow")||c.map(x=>x.input)})()');
  await run('__fixture.approval(' + rid + ',{requestId:"req-2",kind:"command",summary:"Run rm -rf build",detail:"rm -rf build",options:' + options + '})');
  await until('(__fixture.bots.useBots.getState().autoNotes[__fixture.bot("Reviewer").id]||[]).some(n=>n.why==="it deletes")', 'the refused request was looked at');
  await delay(400);
  await check('a request the rules refuse never reaches a review and is left on its card: nothing was pressed for it', '(()=>{const r=[__fixture.sent.length,__fixture.calls.filter(c=>c.op==="approve").length,(__fixture.bots.useBots.getState().autoNotes[__fixture.bot("Reviewer").id]||[]).map(n=>n.verdict+":"+n.why).join("|")];return (r[0]===10&&r[1]===1&&r[2].endsWith("left:it deletes"))||r})()');
  await run('__fixture.approval(' + rid + ',{requestId:"req-3",kind:"command",summary:"Run npm test",detail:"npm test",options:' + options + '})');
  await until('__fixture.sent.length===11', 'a second review');
  await run('__fixture.reply(__fixture.titled("Reviewer: approvals").id,"ASK\\nThe owner asked for a rename, not a test run.")');
  await until('__fixture.bots.useBots.getState().autoNotes[__fixture.bot("Reviewer").id].at(-1).why==="the review said to ask you"', 'the review said ask');
  await check('and when the review says ask, the request stays on its card for the owner', '__fixture.calls.filter(c=>c.op==="approve").length===1');
  await click('.bot-bar-icon');
  await until('!!document.querySelector("[data-bot-auto-notes]")', 'the sheet with what Auto did');
  await check('the sheet says what Auto did with each request, and why', '(()=>{const t=[...document.querySelectorAll("[data-bot-auto-notes] li")].map(l=>l.textContent);return (t.length===3&&/Left for you.*Run npm test.*the review said to ask you/.test(t[0])&&/Left for you.*rm -rf build.*it deletes/.test(t[1])&&/Passed.*bots\\.ts.*it fits what you asked for/.test(t[2]))||t})()');
  await screenshot('sheet-auto');
  await click('.bot-sheet-foot .btn-secondary');
  await until('!document.querySelector("[data-bot-sheet]")', 'the sheet closed');
  await run('const t=__fixture.threads[' + rid + '];Object.assign(t,{status:"idle",pendingApprovals:0,activeTurnId:null});__fixture.emit({type:"thread",thread:{...t}})');
  const gid = '__fixture.groups()[0].id';
  await client.evaluate('(()=>{document.querySelector(".sb-bot-list [data-bot-room=\\""+' + gid + '+"\\"]").click();return true})()');
  await until('document.querySelector("#pane [data-buds-room-head]")?.dataset.budsRoomHead===' + gid + '&&!!document.querySelector("#pane [data-group-chat]")', 'the group\'s conversation');
  await check('in a group, with nobody named, the first of its Buds is the one who answers', '(()=>{const pressed=[...document.querySelectorAll(".grp-chip[aria-pressed=true]")].map(c=>c.textContent).join("|"),how=document.querySelector(".grp-how").textContent;return (pressed==="Postie"&&how==="nobody named, so Postie answers"&&document.querySelectorAll(".grp-chip").length===3)||[pressed,how]})()');
  const sentBeforeGroup = await client.evaluate('__fixture.sent.length');
  await typeRoom('is the release ready?');
  await key('Enter');
  await until('(()=>{if(__fixture.sent.length===' + (sentBeforeGroup + 1) + ')return true;const chat=__fixture.store.getState();return {sent:__fixture.sent.length,box:document.querySelector("[data-group-chat] textarea")?.value,answers:[...document.querySelectorAll(".grp-answer")].map(a=>a.dataset.roomAnswer+":"+a.className+":"+a.textContent.slice(0,90)),buds:Object.values(__fixture.bots.useBots.getState().bots).map(b=>b.name+":"+(chat.threads[b.threadId]?.status)+":"+(chat.threads[b.threadId]?.pendingApprovals)+":"+!!chat.busy[b.threadId]+":"+__fixture.bots.budBusyWithTeam(b.id))}})()', 'the group\'s message reached its first Bud');
  await check('a message in a group is said in that Bud\'s own conversation, and names the Buds of the group', '(()=>{const m=__fixture.sent.at(-1);return (m.id===' + qid + '&&m.text.includes("[Group chat. Your name here is Postie. Also in the room: Reviewer")&&m.text.includes("This message is for you.")&&m.text.endsWith("is the release ready?"))||m})()');
  await run('__fixture.reply(' + qid + ',"Ready.")');
  await until('document.querySelector(".grp-answer[data-room-answer=Postie]")?.classList.contains("is-done")===true', 'its answer in the group');
  await check('a group keeps its own threads, apart from the room everyone is in', '(()=>{const t=Object.values(__fixture.room.getState().threads),g=' + gid + ';return (t.filter(x=>x.scope==="buds:"+g).length===1&&t.filter(x=>x.scope==="buds").length>=1)||t.map(x=>x.scope)})()');
  await client.evaluate('(()=>{const r=__fixture.rowOf("Reviewer");const b=r.getBoundingClientRect();r.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:b.left+30,clientY:b.top+10}));return true})()');
  await until('!!document.querySelector(".zenith-ctx-menu")', 'the row menu');
  await client.evaluate('(()=>{const item=[...document.querySelectorAll(".zenith-ctx-item")].find(e=>/Delete/.test(e.textContent));item.click();return true})()');
  await until('!__fixture.rows().includes("Reviewer")', 'the Bud deleted');
  await check('deleting a Bud asks first, in words that say what goes with it, and leaves the others', '__fixture.confirms.length===1&&/its memory and its job are deleted with it/.test(__fixture.confirms[0])&&__fixture.savedBots().length===1&&__fixture.rows().startsWith("Postie:")');
  await until('Object.values(__fixture.room.getState().threads).every(t=>!t.scope.startsWith("buds:"))', 'what was said in the group let go');
  await check('a group left with one Bud is no longer a group: it is gone from the list and from what is kept, and so is the room for everyone', '__fixture.groups().length===0&&__fixture.savedGroups().length===0&&!document.querySelector("[data-bot-room]")');
  await check('through all of it no terminal and no process was asked of the shell: a Bud is a conversation', '(()=>{const bad=__fixture.unexpected.filter(k=>/terminal|pty|spawn|agentSession|write/i.test(k));return bad.length===0||bad})()');

  assert.deepEqual(results.errors, [], 'page errors');
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ pass: true, checks: results.checks.length, artifact }));
}

main().catch(error => {
  console.error('FAIL ' + (error && error.message ? error.message : error));
  if (results.errors.length) console.error('Page errors: ' + JSON.stringify(results.errors, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  if (inStudio) { try { spawnSync('agent-browser', ['set', 'viewport', '0', '0'], { windowsHide: true, timeout: 20000 }); } catch { } }
  try { client?.close(); } catch { }
  try { browser?.kill(); } catch { }
  try { await server?.close(); } catch { }
});
