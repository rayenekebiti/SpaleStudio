const fixtureHtml = `<!doctype html><html data-theme="graphite" data-low-cpu="true"><head><meta charset="utf-8"><title>Swarm board fit regression</title><style>html,body,#root{height:100%;margin:0;overflow:hidden}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';import '/styles/components.css';import '/styles/primitives.css';
window.__fixture={bridge:[],controller:[]};const f=window.__fixture;
f.store=create(()=>({swarms:{},sessions:Array.from({length:128},(_,i)=>({id:"s"+i,archiveId:"archive-"+i,cliId:"claude",workspaceId:"ws",isActive:true})),floatingPanels:{},entries:[],activeKey:null,following:null,followMode:'pinned',followPaused:false,resolved:'dark',mode:'dark',
 // Read at module load by lib/cli-names.ts and friends: a store whose state is
 // missing these is an undefined dereference before the board ever renders.
 settings:{},loaded:true,snapshot:{settings:{}},byParent:{},sub:{}}));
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
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-swarm-graph-'));
const port = Number(process.env.SWARM_GRAPH_PORT) || 5199;
let cdpPort;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real SwarmBoard within SwarmView and production CSS, measured SVG endpoints and card rectangles across sizing, transforms and transitions. Native IO, controller, terminals and stores are mocked.', checks: [], measurements: [], errors: [], cleanup: {} };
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


    const installMeasurement = () => {
      const f=window.__fixture;
      f.graph=()=>{
        const node=id=>{const e=[...document.querySelectorAll('[data-graph-node]')].find(e=>e.dataset.graphNode===id);return e?.querySelector('.ssb-tile-face')??e;};
        const endpoints=[];
        const distance=(p,r)=>Math.min(Math.hypot(p.x-r.left,p.y-(r.top+r.bottom)/2),Math.hypot(p.x-r.right,p.y-(r.top+r.bottom)/2),Math.hypot(p.x-(r.left+r.right)/2,p.y-r.top),Math.hypot(p.x-(r.left+r.right)/2,p.y-r.bottom));
        const underside=(p,r)=>p.x>=r.left&&p.x<=r.right?Math.abs(p.y-r.bottom):Infinity;
        for(const group of document.querySelectorAll('[data-graph-from]')){
          const from=node(group.dataset.graphFrom)?.getBoundingClientRect();const to=node(group.dataset.graphTo)?.getBoundingClientRect();if(!from||!to)throw Error('Missing graph node');
          for(const path of group.querySelectorAll('path.ssb-chan-line,path.ssb-sub-spur')){
            const matrix=path.getScreenCTM(),length=path.getTotalLength();
            const point=d=>{const p=path.getPointAtLength(d);return new DOMPoint(p.x,p.y).matrixTransform(matrix)};
            const start=point(0),end=point(length);
            let intrusions=0;for(let i=1;i<40;i++){const p=point(length*i/40);for(const r of [from,to])if(p.x>r.left+0.3&&p.x<r.right-0.3&&p.y>r.top+0.3&&p.y<r.bottom-0.3)intrusions++;}
            const layer=path.classList[0];const corners=(path.getAttribute('d').match(/[A-Za-z]/g)||[]).filter(c=>!'ML'.includes(c)).length;
            endpoints.push({from:group.dataset.graphFrom,to:group.dataset.graphTo,layer,startError:layer==='ssb-sub-spur'?underside(start,from):distance(start,from),endError:distance(end,to),intrusions,corners});
          }
        }
        return {endpoints,dots:document.querySelectorAll('.ssb-chan-fit, .ssb-bead').length,states:document.querySelectorAll('.ssb-tile-state').length};
      };
      f.graphReady=true;
    };
    await client.evaluate('('+installMeasurement.toString()+')()');
    async function aligned(name, min=3) {
      await delay(100);
      const m=await client.evaluate('__fixture.graph()');results.measurements.push({name,...m});
      check(name+' has measured routes',m.endpoints.length>=min,m.endpoints.length);
      check(name+' endpoints meet centred card boundaries',m.endpoints.every(p=>p.startError<0.5&&p.endError<0.5),m.endpoints);
      check(name+' paths stay outside both endpoint cards',m.endpoints.every(p=>p.intrusions===0),m.endpoints);
      check(name+' has no decorative endpoint dots',m.dots===0,m.dots);
      check(name+' paths are straight runs with square corners',m.endpoints.every(p=>p.corners===0),m.endpoints);
      check(name+' preserves in-card status indicators',m.states>=2,m.states);
    }
    await viewport(1440,1000);await delay(1200);await screenshot(process.env.GRAPH_BASELINE ? 'graph-before.png' : 'graph-after-initial.png');await aligned('initial graph');
    await client.evaluate("__fixture.setSwarm(__fixture.mk(5,{goal:'Graph regression'}))");await delay(1100);
    await client.evaluate("document.querySelector('.ssb-slot.is-core .ssb-tile-body').style.minHeight='183.5px'");await delay(100);await aligned('coordinator grows');
    await client.evaluate("document.querySelector('.ssb-lane-head').style.width='287.375px'");await aligned('fractional lane width');
    for(const [zoom,x,y] of [[0.35,-80,60],[1.25,35,-20],[0.8,0,0]]){
      await client.evaluate("document.querySelector('.ssb-world').style.transform="+JSON.stringify('translate('+x+'px, '+y+'px) scale('+zoom+')'));
      await aligned('transform '+zoom);
    }
    await client.evaluate("document.querySelector('.ssv-panel-view').style.zoom='1.15'");await aligned('outer UI scale');
    await client.evaluate("document.querySelector('.ssv-panel-view').style.zoom='1'");
    await client.evaluate("document.querySelector('[aria-label=\"Zoom in\"]').click()");await delay(600);await aligned('zoom control');
    const tileSize=async(word)=>{await client.evaluate("document.querySelector('[aria-label=\"Tile size\"]').click()");await delay(80);await client.evaluate("[...document.querySelectorAll('[aria-label=\"Tile size options\"] button')].find(b=>b.querySelector('b').textContent==="+JSON.stringify(word)+").click()");await delay(1000);};
    await tileSize('Small tiles');await aligned('compact cards');
    await tileSize('Fit the room');
    await client.evaluate("document.documentElement.removeAttribute('data-low-cpu')");
    await client.evaluate("document.querySelector('.ssb-lane-head').style.transition='left 700ms linear, top 700ms linear'");
    await client.evaluate("(()=>{const e=document.querySelector('.ssb-lane-head');e.style.left=(parseFloat(e.style.left)+85)+'px';e.style.top=(parseFloat(e.style.top)+6)+'px'})()");
    await delay(120);await aligned('mid-layout transition');await delay(600);await aligned('settled layout');
    await client.evaluate("document.querySelector('.ssb-slot.is-core .ssb-tile').dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}))");
    for(const [width,height] of [[650,500],[1440,1000],[500,430],[1440,1000]]){await viewport(width,height);await delay(1100);await aligned('viewport '+width+'x'+height);}
    await client.evaluate("document.querySelector('.ssb-canvas').style.display='none'");await delay(100);
    await client.evaluate("document.querySelector('.ssb-canvas').style.display=''");await delay(1100);await aligned('hidden and restored');
    await client.evaluate("__fixture.setSwarm(__fixture.mk(2,{pair:true}))");await delay(1100);await aligned('pair graph',1);
    await client.evaluate("__fixture.setSwarm((()=>{const s=__fixture.mk(5);s.agents[1].role='coordinator';return s})())");await delay(1100);await client.evaluate("document.querySelectorAll('.ssb-slot.is-core').forEach((e,i)=>{e.style.transition='left 200ms linear';e.style.left=(parseFloat(e.style.left)+(i?90:-90))+'px'})");await delay(650);await aligned('two coordinators',4);

    await client.evaluate("__fixture.setSwarm(__fixture.mk(2,{pair:true}))");await delay(900);
    await client.evaluate("document.querySelector('[aria-label=\"Fit to content\"]').click()");await delay(900);
    const hover=await client.evaluate("(()=>{const r=document.querySelector('.ssb-tile').getBoundingClientRect();return{x:(r.left+r.right)/2,y:(r.top+r.bottom)/2}})()");
    await client.call('Input.dispatchMouseEvent',{type:'mouseMoved',...hover});await aligned('hover transition',1);
    check('hover uses a real pointer',await client.evaluate("!!document.querySelector('.ssb-tile:hover')"), await client.evaluate("(()=>{const r=document.querySelector('.ssb-tile').getBoundingClientRect();return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2,width:innerWidth,height:innerHeight,hit:document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)?.outerHTML}})()"));
    await client.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});await delay(400);
    await client.evaluate("import('/stores/subagent-store.ts').then(({useSubagentStore})=>{window.__subs=useSubagentStore;useSubagentStore.getState().start('a1','probe','Graph geometry probe')})");await delay(1600);await screenshot('graph-subagent.png');await aligned('subagent boundary',2);
    const longName = await client.evaluate("(()=>{const t=document.querySelector('.ssb-sub-tile'),n=t.querySelector('.ssb-tile-name'),r=n.getBoundingClientRect();return{title:t.title,name:n.textContent,hit:t.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}})()");
    check('a sub-agent name cut by its tile comes up under the pointer',longName.title===longName.name&&longName.hit,longName);
    const fullName='A sub-agent with a name far too long for the small tile it stands on, read to the end';
    await client.evaluate(`window.__subs.getState().start('a1','long',${JSON.stringify(fullName)})`);await delay(900);
    await client.evaluate("document.querySelector('.ssb-tile[data-graph-node=\"a1\"]').focus()");
    const tab=async()=>{await client.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await client.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await delay(120);};
    await tab();await tab();
    const typed=await client.evaluate("(()=>{const t=document.activeElement,n=t.querySelector('.ssb-tile-name'),f=t.querySelector('.ssb-tile-face').getBoundingClientRect(),r=n.getBoundingClientRect(),s=t.querySelector('.ssb-tile-state').getBoundingClientRect();return{name:n.textContent,said:t.getAttribute('aria-label'),visible:t.matches(':focus-visible'),whole:n.scrollWidth<=n.clientWidth+1&&n.scrollHeight<=n.clientHeight+1,inside:r.top>=f.top&&r.bottom<=f.bottom&&r.left>=f.left&&r.right<=f.right,state:s.height>0&&s.bottom<=f.bottom&&s.right<=f.right,top:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('.ssb-sub-tile')===t}})()");
    check('Tab reaches a sub-agent and shows its whole name on the tile',typed.name===fullName&&typed.visible&&typed.whole&&typed.inside&&typed.top,typed);
    check('and it keeps its state and tells a screen reader the name',typed.state&&typed.said.startsWith(fullName),typed);
    await screenshot('graph-subagent-keyboard.png');
    await client.evaluate("window.__subs.getState().stop('a1','long')");await delay(700);
    check('a sub-agent that goes takes the focus nowhere near the page',await client.evaluate("document.activeElement!==document.body&&document.activeElement.matches('.ssb-tile')"),await client.evaluate("document.activeElement.outerHTML.slice(0,160)"));
    await client.evaluate("document.activeElement.blur()");
    await client.evaluate("document.querySelector('.ssb-sub-tile .ssb-tile-body').style.minHeight='85.375px'");await aligned('subagent growth',2);
    await client.evaluate("window.__subs.getState().stop('a1','probe')");await delay(700);await aligned('subagent cleanup',1);
    await client.evaluate("(()=>{const e=document.querySelector('.ssb-tile-face'),read=e.getBoundingClientRect.bind(e);window.__idleReads=0;e.getBoundingClientRect=()=>{window.__idleReads++;return read()}})()");await delay(250);
    check('geometry sampling stops after motion settles',await client.evaluate('window.__idleReads===0'));
    await screenshot('graph-after-resize.png');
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
