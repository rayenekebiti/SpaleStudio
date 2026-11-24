const fixtureHtml = `<!doctype html><html data-theme="graphite" data-low-cpu="true"><head><meta charset="utf-8"><title>Swarm board fit regression</title><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';import '/styles/components.css';import '/styles/primitives.css';
window.__fixture={bridge:[],controller:[],dataListeners:new Set(),exitListeners:new Set()};const f=window.__fixture;
f.store=create(()=>({swarms:{},sessions:Array.from({length:128},(_,i)=>({id:"s"+i,archiveId:"archive-"+i,cliId:"claude",workspaceId:"ws",isActive:true})),following:null,followMode:'pinned',followPaused:false,resolved:'dark',mode:'dark',
 // Read at module load by lib/cli-names.ts and friends: a store whose state is
 // missing these is an undefined dereference before the board ever renders.
 settings:{},loaded:true,snapshot:{settings:{}},byParent:{},sub:{},
 // stores/floating-store.ts: SwarmView reads floatingPanels to leave detached terminals out;
 // stores/open-workspaces-store.ts: SwarmHeader finds the active row in entries.
 floatingPanels:{},entries:[],activeKey:null}));
// The bridge: nothing answers. Subscriptions hand back a no-op unsubscribe; every other method is absent, the way an old shell's would be, so the feeds take their guarded paths.
window.spalestudio=new Proxy({},{get:(_,k)=>{if(typeof k!=='string'||k==='then')return undefined;f.bridge.push(k);if(/^on[A-Z]/.test(k))return()=>()=>{};return undefined;}});
const now=Date.now();
const mkAgent=(i,role,extra)=>({id:'a'+i,workspaceId:'ws',label:role==='coordinator'?'Coordinator':role[0].toUpperCase()+role.slice(1)+' '+i,role,agentType:'claude',autoApprove:false,launchMode:'normal',status:'running',paneId:'p'+i,sessionId:'s'+i,archiveId:'archive-'+i,startedAt:now-60000,...extra});
// An agent with no terminal has nothing saved: an archive here would hold the saved-history sheet open over the board for good.
f.mk=(n,o={})=>{const roles=['builder','reviewer','scout'];const agents=[];
 if(o.pair){agents.push(mkAgent(1,'builder',{currentTaskId:'t1',activityText:'Editing the parser and running its checks'}),mkAgent(2,'reviewer',{currentTaskId:'t2',activityText:'Reading the diff against the acceptance criteria'}));}
 else{agents.push(mkAgent(0,'coordinator',{currentTaskId:'t0',activityText:'Reading the plan and handing out the first tasks'}));
  for(let i=1;i<n;i++){const role=roles[(i-1)%3];const extra=i%4===0?{status:'standby',sessionId:undefined,archiveId:undefined}:i%5===0?{status:'done',sessionId:undefined,archiveId:undefined,finishedAt:now-5000}:{currentTaskId:'t'+i,activityText:'Editing src/renderer/components/swarm/SwarmView.tsx and running the checks'};agents.push(mkAgent(i,role,extra));}}
 if(o.handoff){const live=agents.filter(a=>a.role!=='coordinator'&&a.sessionId);if(live[0]){live[0].cooperativeHandoff=false;live[0].handoffReason='This CLI has no cooperative handoff.';}if(live[1]){live[1].scheduling='queued';}}
 const tasks=agents.filter(a=>a.currentTaskId).map(a=>({id:a.currentTaskId,workspaceId:'ws',goalId:'g1',title:'Task for '+a.label,status:'building',ownerAgentLabel:a.label,ownedFiles:[],acceptanceCriteria:[],dependsOn:[],notes:[],createdAt:now-30000,updatedAt:now-1000}));
 return{workspaceId:'ws',name:o.name||'Board fit',rootPath:'C:/fixture/project',goal:o.goal||'Make the SpaleSwarm board fit the stage for any roster at any window size, header first, and prove it with a check that measures the cards where they stand.',supportingKnowledge:[],selectedSkills:[],status:'active',createdAt:now-120000,agents,messages:[],goals:[{id:'g1',workspaceId:'ws',title:'Fit the board',status:'active',createdAt:now-120000,updatedAt:now-120000}],tasks,planEventIds:[]};};
const{SwarmView}=await import('/components/swarm/SwarmView.tsx');
function Fixture(){const[swarm,setSwarm]=React.useState(()=>f.mk(5,{handoff:true}));f.setSwarm=setSwarm;f.swarm=swarm;return React.createElement('div',{className:'ssv-panel-view',style:{height:'100%'}},React.createElement(SwarmView,{swarm,isActive:true}));}
const root=createRoot(document.getElementById('root'));f.root=root;root.render(React.createElement(Fixture));f.ready=true;
const{createActivityMonitor}=await import('/lib/swarm/activity-monitor.ts');
f.patch=(id,patch)=>{const a=f.swarm.agents.find(a=>a.id===id);if(!a)return;const next={...a,...patch};f.swarm={...f.swarm,agents:f.swarm.agents.map(a=>a.id===id?next:a)};f.setSwarm(f.swarm);f.monitor.updateAgentRef(next.sessionId,next);};
f.monitor=createActivityMonitor({onStatusChange:(ws,id,status)=>f.patch(id,{status}),onProviderStateChange:(ws,id,providerState,providerReason)=>f.patch(id,{providerState,providerReason}),onBatchActivity:patches=>patches.forEach(p=>f.patch(p.agentId,{activityText:p.activityText,lastActivityAt:p.timestamp}))});
f.emit=data=>f.dataListeners.forEach(fn=>fn('s2',data));

</script></body></html>`;
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
function storeStubFor(file) {
  let src = '';
  try { src = fs.readFileSync(file, 'utf8'); } catch { return 'export {};'; }
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:declare\s+)?(?:const|let|var|function|async function|class)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm))
    for (const part of m[1].split(','))
      { const n = part.split(/\s+as\s+/i).pop().trim(); if (/^[A-Za-z0-9_$]+$/.test(n)) names.add(n); }
  const overrides = { SWARM_SELECT_AGENT_EVENT: JSON.stringify('spalestudio:swarm-select-agent') };
  const body = [...names].map(n => {
    if (Object.prototype.hasOwnProperty.call(overrides, n)) return `export const ${n}=${overrides[n]};`;
    if (/^use[A-Z]/.test(n)) return `export const ${n}=hook;`;
    if (/^[A-Z0-9_]+$/.test(n)) return `export const ${n}=${JSON.stringify('fixture:' + n)};`;
    return `export const ${n}=()=>undefined;`;
  }).join('');
  return 'const hook=window.__fixture.store;' + body;
}
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-provider-state-'));
const port = 5203;
let cdpPort;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Production terminal decoder and activity monitor feed real SwarmBoard/SwarmView/SwarmHeader in Chromium. PTY events, controller, stores and terminal content are fixtures; native provider/resource behavior is not simulated as proof.', checks: [], measurements: [], errors: [], cleanup: {} };
let server, browser, client;
let browserExited = false;
async function connect(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = e => { const packet = JSON.parse(e.data); if (packet.id) {
        const waiter = pending.get(packet.id);
        if (waiter) {
            pending.delete(packet.id);
            clearTimeout(waiter.timer);
            packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result);
        }
    }
    else if (packet.method === 'Runtime.exceptionThrown')
        results.errors.push(packet.params.exceptionDetails); };
    const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => { const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (response.exceptionDetails)
        throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text); return response.result?.value; };
    return { call, evaluate, close: () => ws.close() };
}
async function until(expression, label) { for (let n = 0; n < 100; n++) {
    if (await client.evaluate(expression))
        return;
    await delay(100);
} throw Error('Timeout: ' + label); }
function check(name, ok, detail) { assert.equal(ok, true, name + ' [' + JSON.stringify(detail) + ']'); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function viewport(width, height) { await client.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); }
const historyClosed = () => until("!document.querySelector('[data-swarm-history-loading]')", 'the saved history sheet closes');
const boardOnTop = `(()=>{const t=document.querySelector('.ssb-tile');if(!t||document.querySelector('[data-swarm-history-loading]'))return false;const r=t.getBoundingClientRect();return !!document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('.ssb-tile')})()`;
async function screenshot(name) { await historyClosed(); const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(artifact, name), Buffer.from(shot.data, 'base64')); }
async function main() {
    const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
    server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'swarm-board-fixture', enforce: 'pre', load(id) {
      const clean=id.split('?')[0].replaceAll('\\','/');
      if(process.env.GRAPH_BASELINE && clean.endsWith('/swarm/SwarmBoard.tsx')){let source=require('node:child_process').execFileSync('git',['show',process.env.GRAPH_BASELINE + ':src/renderer/components/swarm/SwarmBoard.tsx'],{cwd:repo,encoding:'utf8',windowsHide:true});source=source.replace('data-state={state}', 'data-state={state} data-graph-node={agent.id}').replace('<g key={`trace-${a.id}`}', '<g key={`trace-${a.id}`} data-graph-from={hub.agent?.id} data-graph-to={a.id}');return{code:source,map:null};}
      if(clean.endsWith('/lib/swarm/terminal-feed.ts'))return{code:'const f=window.__fixture;export const onTerminalData=fn=>(f.dataListeners.add(fn),()=>f.dataListeners.delete(fn));export const onTerminalExit=fn=>(f.exitListeners.add(fn),()=>f.exitListeners.delete(fn));export const onTerminalInput=fn=>{f.inputListeners=f.inputListeners||new Set();f.inputListeners.add(fn);return()=>f.inputListeners.delete(fn);};export const emitTerminalInput=(id,data)=>{for(const l of f.inputListeners||[])l(id,data);};export const onSessionData=(sid,fn)=>onTerminalData((id,data)=>{if(id===sid)fn(data)});',map:null};
      if(clean.endsWith('/stores/cli-accounts-store.ts'))return{code:"export const useCliAccountsStore=()=>({loaded:true,accounts:[],active:{},scopes:{},load:async()=>{}});export const chosenAccount=()=>'own';",map:null};
      if(clean.includes('/src/renderer/stores/')&&clean.endsWith('.ts')&&!clean.endsWith('/subagent-store.ts'))return{code:storeStubFor(clean),map:null};
      if(clean.endsWith('/lib/swarm/controller.ts'))return{code:"export const swarmController=new Proxy({},{get:(_,k)=>k==='then'?undefined:k==='hasWatchers'?()=>false:k==='resumableCount'?()=>0:(...a)=>{window.__fixture.controller.push(String(k));return Promise.resolve();}});",map:null};
      if(clean.endsWith('/lib/notify/index.ts'))return{code:'export const isAway=()=>false;export const isWatching=()=>true;export const markReadOn=()=>{};export const onWindowStateChange=()=>()=>{};export const unreadFromAgents=()=>[];export const chatGlows=()=>false;export const noteBoardUserAction=()=>{};export const noteUserAction=()=>{};export const raise=()=>{};export const goToTarget=()=>{};export const startNotifications=()=>()=>{};export const playChime=()=>{};export const watchBoardProject=()=>()=>{};',map:null};
      if(clean.endsWith('/terminal/TerminalPanel.tsx'))return{code:"import {useEffect} from 'react';export const TerminalPanel=({session,onHistoryState})=>{useEffect(()=>{onHistoryState?.('ready')},[session.id,onHistoryState]);return null;};",map:null};
      if(clean.endsWith('/swarm/SwarmDock.tsx'))return{code:'export const SwarmDock=()=>null;export const AgentDetailPane=()=>null,PlanPane=()=>null,ChatPane=()=>null,ActivityPane=()=>null,RosterPane=()=>null,MemoryPane=()=>null,GitPane=()=>null,MessageModal=()=>null;export const useSwarmMemoryUnread=()=>0;',map:null};
      if(clean.endsWith('/swarm/PlanChangeCard.tsx'))return{code:'export const SwarmPlanChanges=()=>null;',map:null};
      if(clean.endsWith('/chat/AccountChip.tsx'))return{code:'export const AccountChip=()=>null;',map:null};
      if(clean.endsWith('/chat/UsageLimits.tsx'))return{code:'export const UsageLimitsChip=()=>null,AccountLimits=()=>null;',map:null};
    },configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url?.split('?')[0]!=='/__board.html')return next();try{res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml(req.url,fixtureHtml));}catch(error){next(error)}})}}]});
    await server.listen();
    const profile = path.join(artifact, 'chrome-profile-' + Date.now());
    browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=2560,1440', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    browser.once('exit', () => browserExited = true);
    browser.stderr.on('data', data => fs.appendFileSync(path.join(artifact, 'chrome.log'), data));
    results.browser = { pid: browser.pid, profile };
    let target;
    for (let n = 0; n < 80; n++) {
        try {
            cdpPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
            target = (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()).find(t => t.type === 'page');
            if (target)
                break;
        }
        catch { }
        await delay(100);
    }
    assert.ok(target);
    client = await connect(target);
    await client.call('Runtime.enable');
    await client.call('Page.enable');
    await viewport(1600, 900);
    await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__board.html' });
    await until('!!window.__fixture?.ready && document.querySelectorAll(".ssb-tile").length===5', 'the board is on screen');
    await delay(950);
    await historyClosed();
    check('the board stands on screen and the saved-history sheet is gone', await client.evaluate(boardOnTop));



    await until('!!window.__fixture.monitor','activity monitor installed');
    await client.evaluate(`(()=>{const f=window.__fixture;const s=f.mk(5);s.agents=s.agents.map(a=>({...a,status:a.id==='a2'?'running':'idle',scheduling:undefined,createdAt:Date.now(),lastActivityAt:Date.now()}));f.store.setState({sessions:s.agents.filter(a=>a.sessionId).map(a=>({id:a.sessionId,archiveId:a.archiveId,cliId:a.agentType,isActive:true,workspaceId:'ws',title:a.label,pid:1,cwd:'C:/fixture'}))});f.setSwarm(s);})()`);await delay(150);
    await client.evaluate('window.__fixture.monitor.registerAgent(window.__fixture.swarm.agents.find(a=>a.id==="a2"))');
    await screenshot('provider-before.png');
    await client.evaluate(`window.__fixture.emit("\\x1b[31mYou've hit your usage ".replace('\\x1b','\x1b'));window.__fixture.emit("limit. Try again later.\\x1b[0m".replace('\\x1b','\x1b'))`);
    await until('window.__fixture.swarm.agents.find(a=>a.id==="a2").providerState==="rate-limited"','provider diagnostic persisted');await delay(1100);
    check('PTY limit changes graph status',await client.evaluate('document.querySelector("[data-graph-node=a2] .ssb-tile-state").textContent==="rate limited"'));
    check('graph retains provider diagnostic',await client.evaluate('document.querySelector("[data-graph-node=a2]").textContent.includes("usage limit")'));
    check('header stops claiming running while only provider is blocked',await client.evaluate('document.querySelector(".ssv-runtime").textContent.includes("provider limit")'));
    check('blocked CLI keeps its resident session',await client.evaluate('window.__fixture.swarm.agents.find(a=>a.id==="a2").sessionId==="s2"'));
    await screenshot('provider-limited-graph.png');
    await client.evaluate(`document.querySelector('[aria-label="Terminals"]').click()`);await until('document.querySelectorAll(".ssv-tile-head").length>0','terminal tiles');
    check('Reviewer terminal panel says rate limited',await client.evaluate('[...document.querySelectorAll(".ssv-tile-head")].find(e=>e.textContent.includes("Reviewer 2")).textContent.includes("rate limited")'));
    await screenshot('provider-limited-terminal.png');
    await client.evaluate('window.__fixture.monitor.reportStatusBySession("s2","running");window.__fixture.emit("\\r\\x1b[2KWorking...")');await delay(1100);
    check('generic output and running hook cannot clear limit',await client.evaluate('window.__fixture.swarm.agents.find(a=>a.id==="a2").providerState==="rate-limited"'));
    await client.evaluate('window.__fixture.monitor.clearProviderStateBySession("s2");window.__fixture.monitor.reportStatusBySession("s2","running")');await delay(150);
    check('explicit retry restores running projection',await client.evaluate('[...document.querySelectorAll(".ssv-tile-head")].find(e=>e.textContent.includes("Reviewer 2")).textContent.includes("running")'));
    await client.evaluate('window.__fixture.emit("Authentication required. Please sign in.")');await delay(1100);
    check('authentication prompt projects awaiting input',await client.evaluate('[...document.querySelectorAll(".ssv-tile-head")].find(e=>e.textContent.includes("Reviewer 2")).textContent.includes("awaiting input")'));
    check('awaiting input is reflected in header',await client.evaluate('document.querySelector(".ssv-runtime").textContent==="Awaiting input"'));
    await screenshot('provider-awaiting-input.png');
    await client.evaluate('window.__fixture.monitor.destroy()');
    check('no browser runtime exceptions',results.errors.length===0,results.errors);
    results.pass=true;
}

main().catch(error => { results.pass = false; results.failure = error.stack; console.error(error); process.exitCode = 1; }).finally(async () => {
    if (client) {
        try {
            await client.call('Browser.close');
            results.cleanup.browserCloseRequested = true;
        }
        catch (error) {
            results.cleanup.browserCloseError = String(error);
        }
        client.close();
    }
    if (browser) {
        for (let n = 0; n < 50 && !browserExited; n++)
            await delay(100);
        results.cleanup.browserExited = browserExited;
        if (!browserExited) {
            browser.kill();
            results.cleanup.forcedRootCleanup = true;
        }
    }
    if (server) {
        await server.close();
        results.cleanup.viteClosed = true;
    }
    fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ pass: results.pass, checks: results.checks.length, artifact, cleanup: results.cleanup }));
});
