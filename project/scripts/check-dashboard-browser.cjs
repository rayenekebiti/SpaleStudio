const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const shotsOnly = process.argv.includes('--shots');
const artifactArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spale-dashboard-'));
fs.mkdirSync(artifact, { recursive: true });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let server, browser, ws, call, evaluate; const checks = [], errors = [];

const stores = {
  'open-workspaces-store': ['useOpenWorkspacesStore', '{entries:[]}'],
  'project-store': ['useProjectStore', "{currentProject:{metadata:{id:'fixture'}}}"],
  'enhanced-workspace-store': ['useEnhancedWorkspaceStore', "{workspaceList:[],currentWorkspaceId:'space-1',currentWorkspace:{name:'Frontend'}}"],
  'terminal-store': ['useTerminalStore', '{sessions:[],activeId:null}'],
  'swarm-store': ['useSwarmStore', "{rev:0,view:'swarm',openedWorkspaceId:'swarm-1',hydratedFor:'fixture',swarms:{},hydrate:()=>{}}"],
  'agent-status-store': ['useAgentStatusStore', '{activeAgents:{}}'],
  'dock-store': ['useDockStore', '{_version:0}'], 'floating-store': ['useFloatingStore', '{floatingPanels:{}}'],
  'destination-store': ['useDestinationStore', "{close:()=>window.fixture.calls.push('close'),show:(kind)=>window.fixture.calls.push(['show',kind])}"],
  'theme-store': ['useThemeStore', "{resolved:'dark'}"],
};
const modules = {
  '/dashboard/space-live.ts': "import{create}from'zustand';export const useSpaceLiveStore=create(()=>({bySession:{},asks:{}}));(window.fixture??={}).useSpaceLiveStore=useSpaceLiveStore;export const acquireSpaceLive=()=>()=>{};",
  '/dashboard/workspace-accent.ts': "const accents={'space-1':'#e8855a','space-2':'#739dc8','swarm-1':'#97b080'};export const useWorkspaceAccents=()=>accents;",
  '/lib/cli-names.ts': 'const names={};export const useCliNames=()=>names;',
  '/layout/open-items.ts': "export const showSwarmAgent=(...a)=>window.fixture.calls.push(['swarm',...a]);export const showTerminal=(...a)=>window.fixture.calls.push(['space',...a]);",
  '/lib/surfaces.ts': "export const SURFACES=[['space','SpaleSpace','Space','A grid of shells, with an agent in each',268],['swarm','SpaleSwarm','Swarm','One goal, handed to every agent',208],['chat','SpaleChat','Chat','A conversation with an agent, kept',330]].map(([id,title,label,tagline,hue])=>({id,title,label,tagline,mark:id,hue}));export const openSurface=(kind)=>window.fixture.calls.push(['start',kind]);",
  '/lib/board/open-project.ts': "export const openBoardProject=(...a)=>window.fixture.calls.push(['board',...a]);",
  '/lib/memory/open-note.ts': "export const openMemoryNote=(...a)=>window.fixture.calls.push(['memory',...a]);",
  '/stores/cli-accounts-store.ts': "import{create}from'zustand';export const useCliAccountsStore=create(()=>({loaded:true,accounts:[],active:{},scopes:{},ownNames:{claude:'Work Max'},load:async()=>{}}));export const accountName=(s,cli,id)=>s.ownNames[cli]||(cli==='codex'?'Codex login':cli+' login');export const chosenAccount=()=>'own';",
  '/stores/usage-limits-store.ts': "import{create}from'zustand';const f=window.fixture??={};export const useUsageLimitsStore=create(()=>({limits:{},checking:{}}));f.useUsageLimitsStore=useUsageLimitsStore;export const useUsageLimits=(cli,account)=>({limits:useUsageLimitsStore(s=>s.limits[cli+':'+account]),checking:false,refresh:()=>{}});",
  '/routines/routines-store.ts': "import{create}from'zustand';const f=window.fixture??={};export const useRoutinesStore=create(()=>({collection:null,unsupported:false,refresh:async()=>{}}));f.useRoutinesStore=useRoutinesStore;",
};
const entry = `import React from 'react';import{createRoot}from'react-dom/client';
import{DashboardPane}from'./components/dashboard/DashboardPane';
import'./styles/tokens.css';import'./styles/themes.css';import'./styles/global.css';
const f=window.fixture;const now=Date.now(),H=3600e3;
window.spalestudio={
 workspaceAgentCounts:async()=>[{id:'closed',agents:8}],
 usageSummary:async()=>[{source:'agent',count:169},{source:'terminal',count:51}],
 memoryHubsGet:async()=>[{path:'C:/vault',name:'examples'}],
 memoryNotesGet:async()=>Array.from({length:9},(_,i)=>({id:'n'+i,hub:'C:/vault',title:['Workspace Browser refuses pointer lock','Memory index','Native test execution must isolate profile paths','Source-map provenance must check every chunk','Client security event retention','Shared agent relay protection','Study notes','Older note','Oldest note'][i],preview:'A line of prose about it.',updatedAtMs:now-(i+1)*H})),
 boardProjectsGet:async()=>[{id:'p1',name:'Release',taskCount:7}],
 boardTasksGet:async()=>Array.from({length:7},(_,i)=>({id:'t'+i,projectId:'p1',title:['Ship the dashboard roster','Review the tile header','Write the release notes','Check the Android build','Fix the grid notice','Tidy the fixtures','Old idea'][i],status:['doing','review','todo','todo','todo','todo','done'][i],updatedAt:new Date(now-i*H).toISOString()})),
 boardSummary:async()=>({open:6}),
};
f.calls=[];f.root=createRoot(document.getElementById('root'));
f.mount=()=>f.root.render(<DashboardPane/>);f.unmount=()=>f.root.render(null);
const row=(id,kind,name)=>({key:kind+':'+id,kind,name,renamed:kind==='space',contents:[kind==='space'?'terminals':'swarm'],...(kind==='space'?{workspaceId:id}:{swarmWorkspaceId:id})});
f.rows=[row('swarm-1','swarm','SpaleSwarm'),row('space-1','space','Frontend'),row('space-2','space','API review')];
const roles=['coordinator','builder','scout','reviewer','verifier'],labels=['Coordinator 1','Builder 1','Scout 1','Reviewer 1','Verifier 1'];
const agents=roles.map((role,i)=>({id:'a'+i,label:labels[i],role,agentType:i===0||i===3?'claude':'codex',status:i===0||i===3?'running':'done',sessionId:'swarm-session-'+i,startedAt:Date.now()-30000,currentTaskId:i===0?'task-1':undefined,activityText:i===0?'Checking token usage across the team':undefined}));
f.sessions=[...agents.filter(a=>a.status==='running').map(a=>({id:a.sessionId,type:'agent',cliId:a.agentType,background:true,workspaceId:'space-1'})),{id:'space-a',type:'agent',cliId:'codex',name:'Frontend builder',workspaceId:'space-1',cwd:'C:/fixture/app'},{id:'space-b',type:'agent',cliId:'claude',name:'UI review',workspaceId:'space-1',cwd:'C:/fixture/app'},{id:'space-c',type:'agent',cliId:'codex',name:'API verifier',workspaceId:'space-2',background:true,workspaceParked:true}];
f.useTerminalStore.setState({sessions:f.sessions});
f.useEnhancedWorkspaceStore.setState({workspaceList:['space-1','space-2','closed'].map(id=>({id,name:id,lastOpened:new Date().toISOString()}))});
f.useSwarmStore.setState({rev:1,swarms:{'swarm-1':{workspaceId:'swarm-1',name:'seize token usage spaleswarm',agents,tasks:[{id:'task-1',title:'Count what every agent spent this week',status:'doing'}]},closed:{workspaceId:'closed',name:'Old closed swarm',agents:[{...agents[0],id:'orphan'}],tasks:[]}}});
f.useSpaceLiveStore.setState({bySession:{'space-a':{text:'Improving workspace navigation',at:Date.now(),lines:['Read src/renderer/App.tsx (412 lines)','The sidebar order is rebuilt on every drag','Improving workspace navigation']},'space-b':{text:'Reviewing the latest changes',lines:['git diff --stat HEAD~3','Reviewing the latest changes']}}});
f.useUsageLimitsStore?.setState({limits:{'claude:own':{status:'ok',plan:'Max',checkedAt:now,windows:[{id:'s',kind:'session',label:'5-hour',usedPercent:62,windowMinutes:300,resetsAt:now+2*H},{id:'w',kind:'weekly',label:'Weekly',usedPercent:18,windowMinutes:10080,resetsAt:now+72*H}]},'codex:own':{status:'ok',plan:'Plus',checkedAt:now,windows:[{id:'s',kind:'session',label:'5-hour',usedPercent:91,windowMinutes:300,resetsAt:now+H}]}}});
f.useRoutinesStore?.setState({collection:{schemaVersion:1,routines:[{id:'r1',name:'Postie',prompt:'',cadence:{kind:'clock',hour:9,minute:0,weekdays:null},enabled:true,target:{kind:'space',cli:'claude',cwd:'C:/fixture',label:'Claude'},createdAtMs:now,nextRunAtMs:now+5*H,lastRunAtMs:null,lastSessionId:null,lastError:null,pendingRunId:null}]}});
f.agents=agents;
f.updateSwarm=over=>{const store=f.useSwarmStore.getState();f.useSwarmStore.setState({rev:store.rev+1,swarms:{...store.swarms,'swarm-1':{...store.swarms['swarm-1'],...over}}})};
f.open=()=>f.useOpenWorkspacesStore.setState({entries:f.rows});
f.empty=()=>f.useOpenWorkspacesStore.setState({entries:[]});
f.names=sel=>[...document.querySelectorAll(sel)].map(e=>e.textContent);
f.open();f.mount();`;

async function until(expression, label = expression) {
  for (let n = 0; n < 150; n++) { if (await evaluate('Boolean(' + expression + ')')) return; await delay(80); }
  throw Error('Timeout ' + label + ' ' + JSON.stringify(errors).slice(0, 800));
}
function check(name, ok, detail) { assert.ok(ok, name + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); checks.push(name); console.log('PASS ' + name); }
async function shot(name) { const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(artifact, name + '.png'), Buffer.from(r.data, 'base64')); }
async function click(selector) {
  const p = await evaluate('(()=>{const e=document.querySelector(' + JSON.stringify(selector) + ');e.scrollIntoView({block:"nearest"});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
}
async function press(key, code, vk, text) {
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(text ? { text, unmodifiedText: text } : {}) });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}
async function type(text) {
  await evaluate('(()=>{const el=document.querySelector(".dsh-find-input");el.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' + JSON.stringify(text) + ');el.dispatchEvent(new Event("input",{bubbles:true}))})()');
  await delay(120);
}

async function shots() {
  const size = (width, height) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const settle = async () => { await evaluate('document.fonts.ready'); await delay(700); };
  await size(1687, 1000);
  await until('document.querySelector(".dsh-root")', 'Dashboard mounted'); await settle();
  await evaluate('fixture.useOpenWorkspacesStore.setState({entries:fixture.rows.filter(r=>r.key==="space:space-1")})'); await settle(); await shot('few');
  await evaluate('fixture.open()'); await settle(); await shot('full');
  await size(1687, 1700); await settle(); await shot('full-tall'); await size(1687, 1000);
  await evaluate('fixture.useSpaceLiveStore.setState({asks:{"space-b":"Needs permission to run npm test in C:/fixture/app and write the coverage report to the shared folder"}})'); await settle(); await shot('asking');
  await evaluate('fixture.useSpaceLiveStore.setState({asks:{}});fixture.empty()'); await settle(); await shot('empty');
  await evaluate('fixture.open();document.documentElement.setAttribute("data-theme","light")'); await settle(); await shot('light');
  await evaluate('document.documentElement.setAttribute("data-theme","dark")');
  await size(1100, 1000); await settle(); await shot('medium');
  await size(620, 1400); await settle(); await shot('narrow');
  console.log('shots written to ' + artifact + (errors.length ? ' WITH PAGE ERRORS: ' + JSON.stringify(errors.slice(0, 3)) : ''));
}

async function main() {
  const { createServer } = await import('vite');
  server = await createServer({
    configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite'),
    server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'zustand', 'lucide-react'] },
    plugins: [{
      name: 'dashboard-fixture', enforce: 'pre',
      transform(code, id) {
        const file = id.split('?')[0].replaceAll('\\', '/');
        if (file.endsWith('/renderer/main.tsx')) return entry;
        for (const [name, [exportName, state]] of Object.entries(stores)) {
          if (file.endsWith('/stores/' + name + '.ts')) return "import{create}from'zustand';const f=window.fixture??={};export const " + exportName + '=create(()=>(' + state + '));f.' + exportName + '=' + exportName + ';' + (name === 'open-workspaces-store' ? 'export const toolPresent=()=>true;' : '');
        }
        for (const [suffix, source] of Object.entries(modules)) if (file.endsWith(suffix)) return source;
      },
    }],
  });
  await server.listen(); const profile = path.join(artifact, 'profile');
  browser = spawn(process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync), ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--disable-background-networking', '--disable-extensions', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target; for (let n = 0; n < 100; n++) { try { const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find((t) => t.type === 'page'); if (target) break; } catch { } await delay(100); } assert.ok(target);
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); let seq = 0; const pending = new Map();
  call = (method, params = {}) => new Promise((r, j) => { const id = ++seq, timer = setTimeout(() => j(Error('CDP timeout ' + method)), 20000); pending.set(id, { r, j, timer }); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (e) => { const p = JSON.parse(e.data); if (p.id) { const job = pending.get(p.id); if (!job) return; pending.delete(p.id); clearTimeout(job.timer); p.error ? job.j(Error(p.error.message)) : job.r(p.result); } else if (p.method === 'Runtime.exceptionThrown') errors.push(p.params.exceptionDetails.exception?.description || p.params.exceptionDetails.text); };
  evaluate = async (expression) => { const v = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, replMode: true }); if (v.exceptionDetails) throw Error(v.exceptionDetails.exception?.description || v.exceptionDetails.text); return v.result?.value; };
  await call('Runtime.enable'); await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1687, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: server.resolvedUrls.local[0] });
  if (shotsOnly) { await shots(); return; }
  await until('document.querySelectorAll(".dsh-group").length===3', 'real Dashboard mounted');
  await until('document.querySelectorAll(".dsh-task").length>0&&document.querySelectorAll("[data-memory]").length>0', 'board and memory reads answered');
  await evaluate('document.fonts.ready'); await delay(700);
  const q = (s) => JSON.stringify(s);

  check('only sidebar-owned Swarm and Space agents appear', await evaluate('document.querySelectorAll(".dsh-agent").length===8&&!document.body.innerText.includes("Old closed swarm")'));
  check('a swarm and the Spaces are groups of one wall, in the sidebar\'s order', await evaluate('JSON.stringify([...document.querySelectorAll(".dsh-area-agents .dsh-group")].map(g=>g.dataset.group))') === JSON.stringify(['swarm:swarm-1', 'space:space-1', 'space:space-2']));
  check('running swarm agents precede completed agents', await evaluate('fixture.names(\'[data-agent^="swarm:"] .dsh-agent-name\').slice(0,2).join(",")==="Coordinator 1,Reviewer 1"'));
  check('a Space agent and a Swarm agent are the same card', await evaluate('(()=>{const s=document.querySelector(\'[data-agent^="space:"]\'),w=document.querySelector(\'[data-agent^="swarm:"]\');const has=e=>!!e.querySelector(".dsh-agent-name")&&!!e.querySelector(".dsh-agent-state .dsh-lamp")&&!!e.querySelector(".dsh-agent-line");return has(s)&&has(w)&&getComputedStyle(s).borderRadius===getComputedStyle(w).borderRadius})()'));
  check('the cards of a group stand in even rows', await evaluate('(()=>{const cards=[...document.querySelectorAll(\'[data-group="swarm:swarm-1"] .dsh-agent\')];const rows=new Map();for(const c of cards){const r=c.getBoundingClientRect();const k=Math.round(r.top);rows.set(k,[...(rows.get(k)??[]),Math.round(r.height)])}return [...rows.values()].every(h=>new Set(h).size===1)})()'));
  check('nothing on a card is smaller than the page allows', await evaluate('[...document.querySelectorAll(".dsh-agent *")].filter(e=>e.childElementCount===0&&e.textContent.trim()).every(e=>parseFloat(getComputedStyle(e).fontSize)>=11.5)'));
  check('a swarm agent says the task it is on, and what its terminal last said', await evaluate('(()=>{const r=document.querySelector(\'[data-agent="swarm:swarm-1:a0"]\');return r.querySelector(".dsh-agent-line").textContent.startsWith("Count what every agent spent this week")&&r.textContent.includes("Checking token usage across the team")})()'));
  check('a Space agent shows the last lines its terminal printed, newest last, and where it works', await evaluate('(()=>{const r=document.querySelector(\'[data-agent="space:space-a"]\');const feed=r.querySelector(".dsh-agent-feed");return r.querySelector(".dsh-agent-line").textContent==="Improving workspace navigation"&&!!feed&&feed.textContent.includes("Read src/renderer/App.tsx (412 lines)")&&feed.textContent.indexOf("Read src/renderer")<feed.textContent.indexOf("The sidebar order")&&r.querySelector(".dsh-agent-where").textContent.length>0})()'));
  check('the hero says how the fleet stands, in words', await evaluate('document.querySelector(".dsh-headline").textContent') === '3 agents working');
  check('every card wears its state: the lamp and the card agree', await evaluate('[...document.querySelectorAll(".dsh-agent")].every(c=>c.querySelector(".dsh-agent-state .dsh-lamp").dataset.tone===c.dataset.tone)'));
  check('a finished agent is an outline, not a lit lamp', await evaluate('getComputedStyle(document.querySelector(".dsh-agent[data-tone=done] .dsh-lamp")).backgroundColor==="rgba(0, 0, 0, 0)"'));
  await shot('wall');

  const swarmGroup = '[data-group="swarm:swarm-1"]';
  const state = () => evaluate('document.querySelector(' + q(swarmGroup) + ').dataset.state');
  const word = () => evaluate('document.querySelector(' + q(swarmGroup + ' .dsh-group-status') + ').textContent');
  const ink = () => evaluate('getComputedStyle(document.querySelector(' + q(swarmGroup + ' .dsh-group-status') + ')).color');
  const stateIs = (s) => until('document.querySelector(' + q(swarmGroup) + ').dataset.state===' + q(s));
  check('live work labels the mission Running, in the live colour', await state() === 'running' && await word() === 'Running');
  const runningInk = await ink();
  await evaluate('fixture.updateSwarm({agents:fixture.agents.map(a=>({...a,status:"idle",scheduling:"parked"}))})'); await stateIs('paused');
  check('parking the team changes the word and its colour to Paused', await word() === 'Paused' && await ink() !== runningInk);
  await evaluate('fixture.updateSwarm({status:"idle",agents:fixture.agents.map(a=>({...a,status:"done"}))})'); await stateIs('stopped');
  check('a manual stop is never called completed', await word() === 'Stopped');
  await evaluate('fixture.updateSwarm({status:"completed"})'); await stateIs('completed');
  check('actual mission completion has its own word', await word() === 'Completed');
  await evaluate('fixture.updateSwarm({status:"active",agents:fixture.agents.map(a=>({...a,status:"running",sessionId:"stale-"+a.id}))})'); await stateIs('stopped');
  check('a saved active status cannot light stale sessions', await evaluate('[...document.querySelectorAll(\'[data-agent^="swarm:"]\')].every(c=>c.dataset.tone==="stopped")'));
  await evaluate('fixture.updateSwarm({status:"active",agents:fixture.agents.map(a=>({...a,providerState:"awaiting-input"}))})'); await stateIs('waiting');
  check('a provider prompt shows Waiting rather than Running', await word() === 'Waiting');
  await evaluate('fixture.updateSwarm({agents:fixture.agents})'); await stateIs('running');
  check('a Space group exposes the state of its live agents too', await evaluate('document.querySelector(\'[data-group="space:space-1"]\').dataset.state==="running"'));

  const before = await evaluate('fixture.calls.length');
  const swarmToggle = swarmGroup + ' .dsh-group-toggle', spaceToggle = '[data-group="space:space-1"] .dsh-group-toggle';
  const folded = (group) => 'document.querySelector(' + q(group + ' .dsh-group-cards') + ').hidden';
  await click(swarmToggle); await until(folded(swarmGroup));
  check('clicking a group\'s heading hides every one of its agents', await evaluate('[...document.querySelectorAll(\'[data-agent^="swarm:"]\')].every(e=>e.getClientRects().length===0)'));
  check('a folded group keeps its name, its count and its accessibility state', await evaluate('(()=>{const t=document.querySelector(' + q(swarmToggle) + ');return t.getAttribute("aria-expanded")==="false"&&t.innerText.includes("seize token usage spaleswarm")&&t.innerText.includes("5 agents")})()'));
  check('other groups remain open', await evaluate('[...document.querySelectorAll(\'[data-agent^="space:"]\')].every(e=>e.getClientRects().length>0)'));
  await shot('group-folded');
  await click(swarmToggle); await until('!' + folded(swarmGroup));
  check('a second click restores all five agents', await evaluate('[...document.querySelectorAll(\'[data-agent^="swarm:"]\')].filter(e=>e.getClientRects().length).length===5'));
  await click(spaceToggle); await until(folded('[data-group="space:space-1"]'));
  check('one Space folds without affecting another', await evaluate(folded('[data-group="space:space-2"]') + '===false'));
  await evaluate('fixture.unmount()'); await until('!document.querySelector(".dsh-root")'); await evaluate('fixture.mount()'); await until('document.querySelector(\'[data-group="space:space-1"] .dsh-group-cards\')');
  check('the fold survives reopening the Dashboard', await evaluate(folded('[data-group="space:space-1"]')));
  await evaluate('document.querySelector(' + q(spaceToggle) + ').focus()');
  await press('Enter', 'Enter', 13, '\r'); await until('!' + folded('[data-group="space:space-1"]')); check('Enter opens the focused group', true);
  await press(' ', 'Space', 32, ' '); await until(folded('[data-group="space:space-1"]')); check('Space folds the focused group', true);
  await click(spaceToggle); await until('!' + folded('[data-group="space:space-1"]'));
  check('folding and opening never calls an agent or a navigation action', await evaluate('fixture.calls.length') === before);

  check('the state chips are a radio group with one choice, and the counts add up', await evaluate('(()=>{const g=document.querySelector(".dsh-filters"),n=id=>Number(document.querySelector("[data-filter="+id+"] .dsh-filter-count")?.textContent??0);return g.getAttribute("role")==="radiogroup"&&g.querySelectorAll("[aria-checked=true]").length===1&&n("all")===8&&n("working")+n("waiting")+n("finished")+n("needs")===8&&!document.querySelector("[data-filter=needs]")})()'));
  await click('[data-filter=working]'); await delay(150);
  check('Working shows the agents that are working, and drops a group with none', await evaluate('document.querySelectorAll(".dsh-agent").length===3&&!document.querySelector(\'[data-group="space:space-2"]\')&&[...document.querySelectorAll(".dsh-agent")].every(c=>c.dataset.tone==="running")'));
  await shot('filter-working');
  await click('[data-filter=all]'); await delay(150);
  await type('review');
  check('typing narrows to the agents that say the word', await evaluate('JSON.stringify(fixture.names(".dsh-agent-name").sort())') === JSON.stringify(['API verifier', 'Reviewer 1', 'UI review'].sort()), await evaluate('fixture.names(".dsh-agent-name")'));
  await type('zzzqqq');
  check('a filter nobody answers to says so, and offers the way back', await evaluate('document.querySelector(".dsh-nomatch-line").textContent.includes("zzzqqq")&&!!document.querySelector(".dsh-nomatch-reset")&&document.querySelectorAll(".dsh-agent").length===0'));
  await click('.dsh-nomatch-reset'); await until('document.querySelectorAll(".dsh-agent").length===8');
  await evaluate('document.activeElement?.blur()'); await press('/', 'Slash', 191, '/');
  check('"/" puts the cursor in the filter', await evaluate('document.activeElement?.classList.contains("dsh-find-input")'));
  await evaluate('document.activeElement?.blur()');

  await evaluate('fixture.useSpaceLiveStore.setState({asks:{"space-b":"Needs permission to run npm test in C:/fixture/app and write the coverage report to the shared folder"}})');
  await until('document.querySelector(".dsh-agent.is-ask")');
  check('an agent sitting on a question comes first in its group and says so on its card, in the hero and in the chips', await evaluate('(()=>{const first=document.querySelector(\'[data-group="space:space-1"] .dsh-agent\');return first.dataset.agent==="space:space-b"&&first.classList.contains("is-ask")&&first.dataset.tone==="ask"&&first.querySelector(".dsh-agent-state").textContent.includes("Needs you")&&document.querySelector(".dsh-headline").textContent==="1 agent needs you"&&document.querySelector(".dsh-headline").classList.contains("is-needs")&&document.querySelector("[data-filter=needs] .dsh-filter-count").textContent==="1"})()'));
  check('the question is read in full, not cut', await evaluate('(()=>{const l=document.querySelector(".dsh-agent.is-ask .dsh-agent-line");return l.textContent.includes("coverage report to the shared folder")&&l.scrollHeight<=l.clientHeight+1&&l.scrollWidth<=l.clientWidth+1})()'));
  await shot('asking');
  await click('[data-filter=needs]'); await delay(150);
  check('Needs you shows that agent alone', await evaluate('document.querySelectorAll(".dsh-agent").length===1'));
  await evaluate('fixture.useSpaceLiveStore.setState({asks:{}})'); await until('document.querySelectorAll(".dsh-agent").length===8');
  check('once it is answered the filter lets go rather than showing an empty wall', await evaluate('document.querySelector("[data-filter=all]").getAttribute("aria-checked")==="true"'));

  await evaluate('fixture.calls.length=0'); await click('[data-agent="space:space-a"]');
  check('a Space card leaves the Dashboard and shows that terminal', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify(['close', ['space', 'space-a']]));
  await evaluate('fixture.calls.length=0'); await click('[data-agent="swarm:swarm-1:a0"]');
  check('a Swarm card shows that agent in its swarm', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify(['close', ['swarm', 'swarm-1', 'a0']]));

  check('the page stands in three lines: hero and plan limits, the wall, the cards around the work', await evaluate('(()=>{const top=s=>Math.round(document.querySelector(s).getBoundingClientRect().top);return top(".dsh-area-hero")===top(".dsh-area-limits")&&top(".dsh-area-agents")>top(".dsh-area-hero")&&top(".dsh-area-context")>top(".dsh-area-agents")&&JSON.stringify([...document.querySelectorAll(".dsh-area-context > [data-sec]")].map(s=>s.dataset.sec))===JSON.stringify(["board","memory","buds","week"])&&!!document.querySelector(".dsh-area-limits > [data-sec=limits]")})()'));
  await evaluate('fixture.calls.length=0'); await click('[data-start=space]'); await click('[data-start=swarm]'); await click('[data-start=chat]');
  check('the hero starts a Space, a Swarm or a chat through the surfaces\' own door', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify([['start', 'space'], ['start', 'swarm'], ['start', 'chat']]));
  await evaluate('fixture.calls.length=0'); await click('[data-place=plugins]'); await click('[data-place=skills]'); await click('[data-open=buds]'); await click('[data-open=board]'); await click('[data-open=memory]');
  check('and every card is a door to its own page: Plugins, Addons, Buds, the Board, Memory', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify([['show', 'plugins'], ['show', 'skills'], ['show', 'routines'], ['start', 'board'], ['start', 'memory']]));
  check('each account in use shows what it has used of its plan', await evaluate('(()=>{const c=document.querySelector(\'[data-limit="claude:own"]\'),x=document.querySelector(\'[data-limit="codex:own"]\');return c.querySelector(".dsh-limit-name").textContent==="Work Max"&&c.querySelector(".dsh-limit-plan").textContent==="Max"&&c.querySelectorAll(".dsh-limit-win").length===2&&c.querySelector(".dsh-limit-pct").textContent==="62%"&&c.querySelector(".dsh-limit-users").textContent==="3 agents"&&x.querySelector(".dsh-limit-users").textContent==="2 agents"&&x.querySelector(".dsh-limit-pct").dataset.tone!=="calm"&&c.querySelector(".dsh-limit-reset").textContent.startsWith("in ")})()'), await evaluate('document.querySelector(\'[data-sec="limits"]\').innerText'));
  check('the board is six lines at most, moving first, under the board\'s own total', await evaluate('document.querySelectorAll(".dsh-task").length===6&&document.querySelector(".dsh-task .dsh-item-title").textContent==="Ship the dashboard roster"&&document.querySelector(\'[data-sec="board"] .dsh-card-note\').textContent==="6 open"&&!document.body.innerText.includes("Old idea")'));
  check('memory is the six newest notes', await evaluate('document.querySelectorAll("[data-memory]").length===6&&document.querySelector("[data-memory] .dsh-item-title").textContent==="Workspace Browser refuses pointer lock"'));
  await evaluate('fixture.calls.length=0'); await click('[data-task=t0]'); await click('[data-memory=n0]');
  check('a task opens its board and a memory opens that note', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify(['close', ['board', 'p1'], 'close', ['memory', 'C:/vault', 'Workspace Browser refuses pointer lock']]));
  check('Buds says what runs next and when', await evaluate('(()=>{const b=document.querySelector("button[data-bud=r1]");return b.querySelector(".dsh-item-title").textContent==="Postie"&&b.querySelector(".dsh-item-sub").textContent==="every day at 9:00"&&b.querySelector(".dsh-item-when").textContent==="in 5h"})()'));
  check('the week\'s figures are there, and none of them is a token count', await evaluate('(()=>{const f=[...document.querySelectorAll(".dsh-figure")].map(e=>e.dataset.figure+"="+e.querySelector(".dsh-figure-value").textContent);return f.includes("prompts=169")&&f.includes("commands=51")&&!/token/i.test(document.querySelector(\'[data-sec="week"]\').innerText)})()'));
  await evaluate('fixture.useUsageLimitsStore.setState({limits:{}})');
  await until('!document.querySelector(\'[data-limit="claude:own"] .dsh-limit-win\')');
  check('an account in use that cannot be read says so instead of a figure', await evaluate('document.querySelector(\'[data-limit="claude:own"] .dsh-quiet\')?.textContent.length>0'));

  await evaluate('fixture.empty()'); await until('document.querySelectorAll(".dsh-agent").length===0');
  check('with no sidebar owners no agent is drawn, whatever the stores still hold', await evaluate('fixture.useTerminalStore.getState().sessions.length===5&&document.querySelectorAll(".dsh-group").length===0&&!document.querySelector(".dsh-area-agents")'));
  check('the hero then says nothing is running and its three doors are the page', await evaluate('document.querySelector(".dsh-headline").textContent==="Nothing is running"&&document.querySelectorAll(".dsh-hero .dsh-start").length===3&&!document.querySelector(".dsh-filters")&&!document.querySelector(".dsh-find")'));
  check('an account nobody is running, with nothing to report, leaves no card, and the hero takes the line', await evaluate('(()=>{const hero=document.querySelector(".dsh-area-hero").getBoundingClientRect(),page=document.querySelector(".dsh-page");const pad=parseFloat(getComputedStyle(page).paddingLeft)+parseFloat(getComputedStyle(page).paddingRight);return !document.querySelector("[data-sec=limits]")&&Math.abs(hero.width-(page.clientWidth-pad))<2})()'));
  await shot('empty');
  await evaluate('fixture.calls.length=0'); await click('[data-start=swarm]');
  check('the empty page starts a Swarm', await evaluate('JSON.stringify(fixture.calls)') === JSON.stringify([['start', 'swarm']]));
  await evaluate('fixture.open()'); await until('document.querySelectorAll(".dsh-agent").length===8');
  await evaluate('fixture.useOpenWorkspacesStore.setState({entries:fixture.rows.filter(r=>r.kind==="space")})'); await until('document.querySelectorAll(\'[data-agent^="swarm:"]\').length===0');
  check('closing just the Swarm keeps the Space agents, and three agents need no search field', await evaluate('document.querySelectorAll(\'[data-agent^="space:"]\').length===3&&!document.querySelector(".dsh-find")'));
  await evaluate('fixture.open();fixture.useProjectStore.setState({currentProject:{metadata:{id:"other"}}})'); await until('document.querySelectorAll(\'[data-agent^="swarm:"]\').length===0');
  check('a project switch hides the previous project\'s swarm while hydration catches up', true);
  await evaluate('fixture.useProjectStore.setState({currentProject:{metadata:{id:"fixture"}}})'); await until('document.querySelectorAll(\'[data-agent^="swarm:"]\').length===5');

  await evaluate('fixture.useUsageLimitsStore.setState({limits:{"claude:own":{status:"ok",plan:"Max",checkedAt:Date.now(),windows:[{id:"s",kind:"session",label:"5-hour",usedPercent:62,windowMinutes:300,resetsAt:Date.now()+7200000},{id:"w",kind:"weekly",label:"Weekly",usedPercent:18,windowMinutes:10080,resetsAt:Date.now()+259200000}]}}})');
  for (const [width, height, name] of [[1920, 1000, 'wide'], [1100, 900, 'medium'], [760, 900, 'small'], [620, 900, 'narrow']]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await delay(250);
    check(name + ' keeps everything within its width', await evaluate('(()=>{const r=document.querySelector(".dsh-root");return r.scrollWidth<=r.clientWidth+1&&[...document.querySelectorAll(".dsh-agent,.dsh-card,.dsh-group-toggle")].every(e=>e.getBoundingClientRect().right<=r.clientWidth+1)})()'));
    await shot(name);
  }
  check('at the narrowest width every card stands alone on its line', await evaluate('(()=>{const cards=[...document.querySelectorAll(".dsh-agent")].filter(c=>c.getClientRects().length);const tops=cards.map(c=>Math.round(c.getBoundingClientRect().top));return new Set(tops).size===tops.length})()'));
  await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate('fixture.updateSwarm({name:"seize token usage spaleswarm and review a very long mission title across every workspace and provider with additional details"})');
  await until('document.querySelector(' + q(swarmGroup + ' .dsh-group-name') + ').textContent.includes("additional details")');
  check('a long mission title stays on one line with its full text on hover, and its count stays on screen', await evaluate('(()=>{const n=document.querySelector(' + q(swarmGroup + ' .dsh-group-name') + '),w=document.querySelector(' + q(swarmGroup + ' .dsh-group-words') + '),h=document.querySelector(' + q(swarmToggle) + ');return n.title===n.textContent&&n.clientHeight<=parseFloat(getComputedStyle(n).lineHeight)+2&&n.getBoundingClientRect().right<=w.getBoundingClientRect().left+1&&w.getBoundingClientRect().right<=h.getBoundingClientRect().right+1&&h.scrollWidth<=h.clientWidth})()'));
  await call('Emulation.setDeviceMetricsOverride', { width: 1687, height: 1000, deviceScaleFactor: 1, mobile: false });
  await evaluate('fixture.updateSwarm({name:"seize token usage spaleswarm"})');
  for (const theme of ['light', 'graphite']) {
    await evaluate('document.documentElement.setAttribute("data-theme",' + q(theme) + ')'); await delay(250);
    check('the page holds its contrast in the ' + theme + ' theme', await evaluate('(()=>{const lum=c=>{const m=c.match(/[\\d.]+/g).map(Number);const f=v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)};return .2126*f(m[0])+.7152*f(m[1])+.0722*f(m[2])};const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};const bgOf=e=>{for(let n=e;n;n=n.parentElement){const c=getComputedStyle(n).backgroundColor;if(c&&!/rgba\\(.*, 0\\)$/.test(c)&&c!=="transparent")return c}return "rgb(0,0,0)"};const name=document.querySelector(".dsh-agent-name"),line=document.querySelector(".dsh-agent-line-output"),title=document.querySelector(".dsh-card-title");return ratio(getComputedStyle(name).color,bgOf(name))>=7&&ratio(getComputedStyle(line).color,bgOf(line))>=4.5&&ratio(getComputedStyle(title).color,bgOf(title))>=7})()'));
    await shot('theme-' + theme);
  }
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  check('reduced motion stops the lamps breathing and the cards rising', await evaluate('getComputedStyle(document.querySelector(".dsh-lamp[data-tone=running]")).animationName==="none"&&[...document.querySelectorAll(".dsh-rise")].every(e=>getComputedStyle(e).animationName==="none")'));
  check('browser run has no unhandled errors', errors.length === 0, errors.slice(0, 3));
  fs.writeFileSync(path.join(artifact, 'result.json'), JSON.stringify({ checks, errors }, null, 2)); console.log(checks.length + ' browser checks passed. Artifact ' + artifact);
}
main().catch((e) => { console.error(e); process.exitCode = 1; fs.writeFileSync(path.join(artifact, 'failure.json'), JSON.stringify({ checks, errors, error: String(e) }, null, 2)); console.error('Artifact ' + artifact); }).finally(async () => { try { ws?.close(); browser?.kill(); await server?.close(); } catch { } });
