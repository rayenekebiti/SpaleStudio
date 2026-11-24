const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spale-routine-agents-'));
fs.mkdirSync(artifact, { recursive: true });

const storeStub = `import {create} from 'zustand';
const f=window.__fixture;
const make=(state)=>create(()=>state);
export const useTerminalStore=f.terminals??(f.terminals=make({sessions:[]}));
export const useSwarmStore=f.swarms??(f.swarms=make({swarms:{},rev:0,openedWorkspaceId:null,hydrate(){}}));
export const useEnhancedWorkspaceStore=f.workspaces??(f.workspaces=make({workspaceList:[],currentWorkspaceId:null}));
export const useOpenWorkspacesStore=f.open??(f.open=make({entries:[]}));
export const workAreaEmpty=()=>f.open.getState().entries.length===0;
export const useFileExplorerStore=f.files??(f.files=make({rootPath:'D:/fixture'}));
export const useDestinationStore=f.destination??(f.destination=make({close(){}}));
export const useSettingsStore=f.settings??(f.settings=make({settings:{}}));
export const useThemeStore=f.theme??(f.theme=make({resolved:'dark'}));`;

const stubs = [
  [/stores\/(terminal|swarm|enhanced-workspace|open-workspaces|file-explorer|destination|settings|theme)-store$/, storeStub],
  [/lib\/create-terminal-session$/, `export async function createAgentSession(options){return window.__fixture.openTile(options)}`],
  [/lib\/swarm\/launcher$/, `export const waitForAgentScreen=async()=>{};`],
  [/lib\/agent-gate$/, `export const sessionHasOpenPrompt=()=>false;`],
  [/lib\/resource-command$/, `export const startTerminalWithAdmission=(id,cols,rows)=>window.spalestudio.terminalStart(id,cols,rows);`],
  [/lib\/terminal-runtime$/, `export const applyTerminalRuntimeSnapshots=async(rows)=>window.__fixture.applyRuntime(rows);`],
  [/lib\/swarm\/controller$/, `export const swarmController={attach:async()=>{await window.__fixture.attachGate;},sendOperatorMessage:(w,t,x)=>window.__fixture.mailed(w,t,x)};`],
  [/lib\/notify$/, `export const raise=(n)=>{window.__fixture.raised.push(n)};export const goToTarget=(t)=>window.__fixture.went.push(t);`],
  [/lib\/notify\/route$/, `export const resolveOpenTarget=()=>!window.__fixture.nowhereToGo;export const notificationRoute=()=>null;`],
  [/lib\/permission-context$/, `export const providerForSession=(id)=>window.__fixture.terminals.getState().sessions.find(s=>s.id===id)?.cliId;`],
  [/layout\/open-items$/, `export const showTerminal=()=>{};`],
  [/lib\/browser\/open-url$/, `export const browserTarget=()=>'app';export const openUrl=(url,target)=>window.__fixture.opened.push([url,target]);`],
];

const entry = String.raw`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {HOOK_ADDONS,HOOK_BUNDLE_REVISION} from './src/shared/addons';
const f = window.__fixture = { native: [], pastes: [], mails: [], went: [], opened: [], hookers: [], due: [], raised: [], tiles: [], updates: [], asked: [], caps: {}, confirm: true, connected: new Set(['claude', 'codex']) };
const clock = 'clock', day = 86400000;
const space = (id, name, prompt, cli, patch = {}) => ({ id, name, prompt, cadence: { kind: clock, hour: 9, minute: 0, weekdays: null }, enabled: true,
  target: { kind: 'space', cli, cwd: 'D:/fixture/app', label: cli + ' — app' }, createdAtMs: 1, nextRunAtMs: Date.now() + 3600000, lastRunAtMs: null, lastSessionId: null, lastError: null, pendingRunId: null, ...patch });
f.space = space;
f.shell = { revision: 'r'.repeat(64), routines: [] };
const answer = () => ({ ok: true, snapshot: { schemaVersion: 1, revision: f.shell.revision, routines: f.shell.routines } });
const write = () => { f.shell.revision = (Math.random().toString(16).slice(2) + 'x'.repeat(64)).slice(0, 64); return answer(); };
const api = {
  routinesList: async () => { f.native.push('routinesList'); if (f.listFails) throw Error(f.listFails); if (f.listHangs) return new Promise(() => {}); return answer(); },
  routinesCreate: async (a) => { f.native.push('routinesCreate'); f.updates.push(a.draft); f.shell.routines.push(space('new-' + (f.shell.routines.length + 1), a.draft.name, a.draft.prompt, a.draft.target.cli ?? 'claude', { target: a.draft.target, cadence: a.draft.cadence })); return write(); },
  routinesUpdate: async (a) => { f.native.push('routinesUpdate'); f.updates.push(a.update); Object.assign(f.shell.routines.find(r => r.id === a.id), a.update); return write(); },
  routinesSetEnabled: async (a) => { f.native.push('routinesSetEnabled'); f.shell.routines.find(r => r.id === a.id).enabled = a.enabled; return write(); },
  routinesDelete: async (a) => { f.native.push('routinesDelete'); f.shell.routines = f.shell.routines.filter(r => r.id !== a.id); return write(); },
  routinesRunNow: async (a) => { f.native.push('routinesRunNow'); const r = f.shell.routines.find(x => x.id === a.id); r.lastRequestId = a.requestId; f.fire(r); return { ...write(), started: true, replayed: false, runId: r.pendingRunId }; },
  routineNoteResult: async (a) => { f.native.push('routineNoteResult'); const r = f.shell.routines.find(x => x.id === a.id); r.pendingRunId = null; r.lastError = a.ok ? null : a.error; if (a.sessionId) r.lastSessionId = a.sessionId; return answer(); },
  onRoutineDue: (cb) => { f.due.push(cb); return () => { f.due = f.due.filter(x => x !== cb); }; },
  onClaudeHookEvent: (cb) => { f.hookers.push(cb); return () => { f.hookers = f.hookers.filter(x => x !== cb); }; },
  addonsHooksStatus: async () => ({ schema: 1, bundleRevision: HOOK_BUNDLE_REVISION, available: true, nodeAvailable: true, listener: { listening: true },
    providers: HOOK_ADDONS.map(row => { const c = f.connected.has(row.id) ? 'current' : 'missing'; return { ...row, capabilities: [...row.capabilities], cliAvailable: true, configuration: c, state: c }; }) }),
  gitGetStatus: async () => ({ files: [{}, {}] }),
  gitGetLog: async () => [{ date: new Date().toISOString() }],
  showConfirmDialog: async (title, message, label) => { f.asked.push({ title, message, label }); return f.confirm; },
  cliCapabilities: async (id) => ({ cli: id, installed: true, checkedAt: Date.now(), ...(f.caps[id] ?? {}) }),
  selectDirectory: async () => 'D:/fixture/chosen',
  // term.rs: a background terminal has no process, pid or archive until it is started.
  terminalStart: async (id) => { f.native.push('terminalStart ' + id); if (f.startFails) throw Error(f.startFails); const s = f.terminals.getState().sessions.find(x => x.id === id); f.live[id] = { archiveId: 'arch' + id.slice(1), cliId: s?.cliId }; },
  terminalRuntimeStates: async () => Object.entries(f.live).map(([id, l]) => ({ id, archiveId: l.archiveId, state: 'agent', cliId: l.cliId, processId: 'p-' + id })),
  terminalExecutionRequest: async (id, intent) => { f.intents[id] = intent; return { ok: true, lease: 'lease-' + intent.requestId }; },
  terminalExecutionCancel: async () => ({ ok: true }),
  terminalExecutionPaste: async (id) => { if (f.pasteAnswer !== 'written') return false; f.pastes.push({ id, text: f.intents[id].text }); return true; },
  terminalExecutionSubmit: async (id) => { f.native.push('terminalExecutionSubmit ' + id); return true; },
};
window.spalestudio = new Proxy(api, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' && /^on[A-Z]/.test(k) ? () => () => {} : undefined) });
let tiles = 0;
f.live = {}; f.intents = {};
f.openTile = async (o) => { tiles += 1; f.tiles.push(o); const s = { id: 't' + tiles, archiveId: null, pid: null, cliId: o.cli, isActive: true, name: o.name, cwd: o.cwd, createdAt: Date.now() }; f.terminals.setState({ sessions: [...f.terminals.getState().sessions, s] }); return s; };
f.applyRuntime = (rows) => f.terminals.setState({ sessions: f.terminals.getState().sessions.map(s => { const row = rows.find(r => r.id === s.id); return row ? { ...s, archiveId: row.archiveId, runtimeState: row.state } : s; }) });
f.pasteAnswer = 'written';
f.mailed = async (w, t, x) => { f.mails.push({ w, t, x }); return [{ label: 'Coordinator', state: 'typed' }]; };
f.fire = (r) => { const runId = 'run-' + Math.random().toString(36).slice(2); r.pendingRunId = runId; r.lastRunAtMs = Date.now(); r.lastError = null; const event = { routineId: r.id, runId, routine: JSON.parse(JSON.stringify(r)) }; setTimeout(() => f.due.forEach(cb => cb(event)), 0); return runId; };
f.hook = (session, name, patch = {}) => { const s = f.terminals.getState().sessions.find(x => x.id === session); const event = { hook_event_name: name, session_id: 'native-' + session, cli: s?.cliId, spale_archive_id: s?.archiveId, ...patch }; f.hookers.forEach(cb => cb({ agentId: session + '.' + 'a'.repeat(64), event })); };
f.mail = (w, patch) => { const swarms = f.swarms.getState().swarms; const rec = swarms[w]; const next = { ...rec, messages: [...rec.messages, { id: 'm' + Math.random(), workspaceId: w, fromAgentId: 'c', fromAgentLabel: 'Coordinator', toAgentLabel: '@operator', timestamp: Date.now(), type: 'message', read: false, content: '', ...patch }] }; f.swarms.setState({ swarms: { ...swarms, [w]: next }, rev: f.swarms.getState().rev + 1 }); };
const start = async () => {
  await import('./src/renderer/components/layout/open-marks');
  const { RoutinesPane } = await import('./src/renderer/components/routines/RoutinesPane');
  const { startRoutineRunner } = await import('./src/renderer/components/routines/routine-runner');
  f.routines = (await import('./src/renderer/components/routines/routines-store')).useRoutinesStore;
  f.runs = (await import('./src/renderer/components/routines/run-log')).useRunLog;
  f.root = createRoot(document.getElementById('root'));
  f.mount = () => { f.stopRunner = startRoutineRunner(); f.root.render(React.createElement(RoutinesPane)); };
  f.page = (on) => f.root.render(on ? React.createElement(RoutinesPane) : null);
  f.ready = true;
};
void start();
`;

let server, browser, ws, call, evaluate, passed = 0; const errors = [];
const delay = ms => new Promise(r => setTimeout(r, ms));
const frames = () => evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
async function until(expression) { for (let n = 0; n < 120; n++) { if (await evaluate(expression)) return; await delay(40); } throw Error('Timed out: ' + expression); }
async function check(name, expression) { await until(expression).catch(() => { throw Error('Failed: ' + name + '\n' + expression); }); console.log('PASS ' + name); passed++; }
const text = '(document.querySelector(".rt-root")?.innerText ?? "")';
const has = s => `${text}.includes(${JSON.stringify(s)})`;
const lacks = s => `!${text}.includes(${JSON.stringify(s)})`;
const row = name => `[...document.querySelectorAll(".rt-row")].find(e=>e.querySelector("strong")?.textContent===${JSON.stringify(name)})`;
const group = (title, name) => `[...document.querySelectorAll(".rt-agenda section")].some(s=>s.querySelector(".rt-group-title")?.textContent===${JSON.stringify(title)}&&[...s.querySelectorAll("strong")].some(n=>n.textContent===${JSON.stringify(name)}))`;
const status = (name, word) => `(${row(name)}?.querySelector(".rt-status")?.textContent===${JSON.stringify(word)})`;
async function click(label, scope = 'document') { await evaluate(`(()=>{const l=[...${scope}.querySelectorAll('button')].filter(e=>e.textContent.trim()===${JSON.stringify(label)}&&!e.disabled),b=l.find(e=>e.closest('.desk'))||l[0];if(!b)throw Error('Missing button '+${JSON.stringify(label)});b.click()})()`); await frames(); }
async function openRow(name) { await evaluate(`${row(name)}.querySelector(".rt-row-open").click()`); await frames(); }
async function type(selector, value) { await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing control '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))})()`); await frames(); }
async function width(value, height = 820) { await call('Emulation.setDeviceMetricsOverride', { width: value, height, deviceScaleFactor: 1, mobile: false }); await frames(); }
async function screenshot(name) { await frames(); const shot = await call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(artifact, name + '.png'), Buffer.from(shot.data, 'base64')); }
async function theme(value) { await evaluate('document.documentElement.dataset.theme=' + JSON.stringify(value)); await evaluate(`__fixture.theme.setState({resolved:${JSON.stringify(value === 'light' ? 'light' : 'dark')}})`); await frames(); }

async function load(setup) {
  await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/?' + Math.random() });
  await until('!!window.__fixture?.ready');
  if (setup) await evaluate(setup);
  await evaluate('__fixture.mount()'); await frames();
}

async function main() {
  const esbuild = require(path.join(repo, 'node_modules/esbuild'));
  const plugin = { name: 'fixture', setup(b) {
    for (const [i, [filter]] of stubs.entries()) b.onResolve({ filter }, () => ({ path: 'stub-' + i, namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: stubs[Number(a.path.slice(5))][1], loader: 'js', resolveDir: repo }));
  } };
  await esbuild.build({ stdin: { contents: entry, resolveDir: repo, sourcefile: 'routine-agents-fixture.tsx', loader: 'tsx' }, bundle: true, platform: 'browser', format: 'iife', outfile: path.join(artifact, 'fixture.js'), define: { 'process.env.NODE_ENV': '"development"' }, loader: { '.woff2': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.svg': 'dataurl', '.css': 'empty' }, plugins: [plugin], logLevel: 'error' });
  const css = ['tokens.css', 'themes.css', 'primitives.css'].map(file => fs.readFileSync(path.join(repo, 'src/renderer/styles', file), 'utf8')).join('\n');
  const html = '<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>' + css + fs.readFileSync(path.join(repo, 'src/renderer/components/routines/worlds/worlds.css'), 'utf8') + '\n*{box-sizing:border-box}html,body,#root{height:100%;margin:0}body{font:13px var(--font-sans);background:var(--bg-primary);color:var(--text-primary)}button,input,select,textarea{font:inherit}</style></head><body><main id="root"></main><script src="/fixture.js"></script></body></html>';
  server = http.createServer((req, res) => { if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(fs.readFileSync(path.join(artifact, 'fixture.js'))); } else { res.setHeader('content-type', 'text/html'); res.end(html); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-routine-agents-chrome-'));
  browser = spawn(process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync), ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--disable-extensions', '--disable-background-networking', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target; for (let n = 0; n < 100; n++) { try { const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(t => t.type === 'page'); if (target) break; } catch {} await delay(100); } assert.ok(target);
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); let seq = 0; const pending = new Map();
  ws.onmessage = e => { const p = JSON.parse(e.data); if (p.id) { const job = pending.get(p.id); if (!job) return; pending.delete(p.id); clearTimeout(job.timer); p.error ? job.j(Error(p.error.message)) : job.r(p.result); } else if (p.method === 'Runtime.exceptionThrown') errors.push(p.params.exceptionDetails.exception?.description ?? p.params.exceptionDetails.text); else if (p.method === 'Fetch.requestPaused') { const allowed = /^(http:\/\/127\.0\.0\.1(:|\/)|data:|blob:)/.test(p.params.request.url); void call(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: p.params.requestId, ...(allowed ? {} : { errorReason: 'BlockedByClient' }) }); if (!allowed) errors.push('Blocked external request ' + p.params.request.url); } };
  call = (method, params = {}) => new Promise((r, j) => { const id = ++seq, timer = setTimeout(() => j(Error('CDP timeout ' + method)), 15000); pending.set(id, { r, j, timer }); ws.send(JSON.stringify({ id, method, params })); });
  evaluate = async expression => { const v = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (v.exceptionDetails) throw Error(v.exceptionDetails.exception?.description || v.exceptionDetails.text); return v.result?.value; };
  await call('Runtime.enable'); await call('Page.enable'); await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await width(1280);

  await load();
  await check('an empty list says what a schedule is and offers one, with no world to meet', `${has('No schedules')}&&${has('opens an agent tile each time it runs')}&&!document.querySelector(".bw")&&[...document.querySelectorAll(".rt-empty button")].some(b=>b.textContent==="New schedule")`);
  await screenshot('empty');
  await load('__fixture.listHangs=true'); await delay(320);
  await check('a slow first answer is a skeleton, not the first visit', `!!document.querySelector(".rt-loading-row")&&!document.querySelector(".bw")`);
  await screenshot('loading');
  await load('__fixture.listFails="routinesList is not available in this build."');
  await check('an older shell says so', has('cannot keep Buds'));
  await load('__fixture.listFails="The file could not be read."');
  await check('a failed read is an error with a way to try again', `${has('Spale Buds did not open')}&&${has('The file could not be read.')}&&[...document.querySelectorAll("button")].some(b=>b.textContent==="Try again")`);

  const shell = `__fixture.shell.routines=[
    __fixture.space('sweep','Morning sweep','Read the diff since yesterday and list anything that needs a second look.','claude'),
    __fixture.space('notes','Release notes','Draft the notes for the next release.','aider',{nextRunAtMs:Date.now()+90000000}),
    __fixture.space('deps','Dependency check','Check for outdated packages.','opencode',{nextRunAtMs:Date.now()+7200000}),
    __fixture.space('core','Core swarm','Review the open tasks and close what is done.','claude',{target:{kind:'swarm',workspaceId:'w1',label:'Core'},nextRunAtMs:Date.now()+1800000}),
    __fixture.space('late','Nightly report','Summarise yesterday.','codex',{lastError:'Missed while SpaleStudio was closed.',lastRunAtMs:Date.now()-172800000}),
    __fixture.space('off','Paused one','Sleep.','codex',{enabled:false}),
  ];
  __fixture.swarms.setState({swarms:{w1:{workspaceId:'w1',name:'Core',rootPath:'D:/fixture/core',status:'active',messages:[],agents:[{label:'Coordinator',role:'coordinator',agentType:'claude',sessionId:'s1',historyKey:'hk-s1'},{label:'Builder 1',role:'builder',agentType:'claude',sessionId:'s2',historyKey:'hk-s2'}]}},rev:1});
  __fixture.terminals.setState({sessions:[{id:'s1',isActive:true,cliId:'claude',historyKey:'hk-s1'},{id:'s2',isActive:true,cliId:'claude',historyKey:'hk-s2'}]});`;
  await load(shell);
  await check('a saved routine opens as an agent: its name stays and its prompt is its brief', `${row('Morning sweep')}.innerText.includes("Read the diff since yesterday")`);
  await check('every agent says what it did last', `${row('Morning sweep')}.innerText.includes("Has not run yet")`);
  await check('and when it runs next', `/\\d\\d:\\d\\d/.test(${row('Morning sweep')}.querySelector(".rt-row-time").textContent)`);
  await check('the CLI logo is the real image', `${row('Morning sweep')}.querySelector(".rt-mark img")?.src.startsWith("data:image/png")`);
  await check('a swarm has the mark of a swarm', `!!${row('Core swarm')}.querySelector(".rt-mark svg")`);
  await check('the sheet reads the same fields, with the brief first', `(()=>{const d=[...document.querySelectorAll(".rt-facts dt")].map(e=>e.textContent);return d.join()==="Brief,Next,Schedule,Runs with,Works in"})()`);
  await check('missed runs still need a look, with what to do about it', `${group('Needs a look', 'Nightly report')}&&${row('Nightly report')}.innerText.includes("Missed while SpaleStudio was closed.")`);
  await check('a paused agent is filed as paused', group('Paused', 'Paused one'));
  await check('no scheduled write happened by opening the page', `__fixture.native.every(n=>n==="routinesList")`);
  await theme('graphite'); await screenshot('list-before');

  const noteCount = () => evaluate('__fixture.native.filter(n=>n==="routineNoteResult").length');
  await openRow('Morning sweep');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('the runner starts a background tile itself, because nothing else will', `__fixture.native.includes("terminalStart t1")`);
  await check('the brief is pasted into a tile opened for the run', `__fixture.pastes.length===1&&__fixture.pastes[0].text.startsWith("Read the diff")&&__fixture.pastes[0].id==="t1"`);
  await check('and submitted, with no pid in the store to go by', `__fixture.native.includes("terminalExecutionSubmit t1")&&__fixture.terminals.getState().sessions.find(s=>s.id==="t1").pid===null`);
  await check('the run line records which generation of the terminal it is', `__fixture.runs.getState().runs[0].archiveId==="arch1"`);
  await check('the run shows as running, and says so without guessing', status('Morning sweep', 'Running'));
  await check('the shell has heard, once', `__fixture.native.filter(n=>n==="routineNoteResult").length===1`);
  const revision = await evaluate('__fixture.shell.revision');
  const notes = await noteCount();
  await screenshot('running');
  await evaluate(`__fixture.hook("t1","UserPromptSubmit");__fixture.hook("t1","PreToolUse",{tool_name:"Read"})`);
  await check('a prompt or a tool call does not end a run', status('Morning sweep', 'Running'));
  await evaluate(`__fixture.hook("t1","Stop",{session_id:"nested-claude",last_assistant_message:"Nested."})`);
  await check('a nested conversation does not end it either', status('Morning sweep', 'Running'));
  await evaluate(`__fixture.hook("t1","Stop",{spale_archive_id:"someone-else",last_assistant_message:"Other."})`);
  await check('nor does another generation of the terminal', status('Morning sweep', 'Running'));
  const result = '## Two things need a look\n\n- **auth.ts** still imports the old client\n- the lock file changed\n\n<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:${JSON.stringify(result)}})`);
  await check('the CLI reporting its turn end leaves a result waiting', `${status('Morning sweep', 'Result waiting')}&&${group('To review', 'Morning sweep')}`);
  await check('what it did last is on the row', `${row('Morning sweep')}.querySelector(".rt-row-detail").textContent.includes("Two things need a look")`);
  await check('the head counts it', `document.querySelector(".rt-head-summary").textContent.startsWith("1 Bud to review")`);
  await check('it can be read in the sheet, as rendered text', `document.querySelector(".rt-result-text h2")?.textContent==="Two things need a look"&&document.querySelectorAll(".rt-result-text li").length===2`);
  await check('text from a CLI cannot run anything', `!document.querySelector(".rt-result-text script")&&!window.__xss&&!document.querySelector(".rt-result-text img")`);
  await check('what it changed is still there', has('In its folder since the last run started:'));
  await check('a result is not a schedule change', `__fixture.shell.revision===${JSON.stringify(revision)}&&__fixture.native.filter(n=>n==="routineNoteResult").length===${notes}`);
  await screenshot('result');
  await theme('light'); await screenshot('result-light'); await theme('graphite');

  await evaluate('__fixture.stopRunner()');
  await call('Page.reload'); await until('!!window.__fixture?.ready');
  await evaluate(shell + `;__fixture.shell.routines[0].lastRunAtMs=Date.now();__fixture.shell.routines[0].lastSessionId="t1";__fixture.terminals.setState({sessions:[...__fixture.terminals.getState().sessions,{id:"t1",archiveId:"arch1",pid:101,cliId:"claude",isActive:true,cwd:"D:/fixture/app",name:"Morning sweep"}]});__fixture.mount()`);
  await check('a waiting result survives a reload', status('Morning sweep', 'Result waiting'));
  await openRow('Morning sweep');

  await type('.rt-followup textarea', 'Fix the auth import.');
  await click('Send');
  await check('a follow-up goes to the terminal of that run', `__fixture.pastes.at(-1)?.id==="t1"&&__fixture.pastes.at(-1)?.text==="Fix the auth import."&&__fixture.native.includes("terminalExecutionSubmit t1")`);
  await check('the agent is working again', status('Morning sweep', 'Running'));
  await check('nothing was started or scheduled for it', `!__fixture.native.includes("routinesRunNow")&&__fixture.shell.routines[0].pendingRunId===null`);
  await check('the sheet shows what was asked', has('You asked: Fix the auth import.'));
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{session_id:"native-t1",prompt:"typed by hand"});__fixture.hook("t1","Stop",{session_id:"native-t1",last_assistant_message:"Another turn."})`);
  await check('a turn typed by hand is not its answer', status('Morning sweep', 'Running'));
  await evaluate(`__fixture.hook("t1","Stop",{session_id:"native-t1",last_assistant_message:"Not its turn yet."})`);
  await check('nor is an end with no prompt of its own', status('Morning sweep', 'Running'));
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{session_id:"native-t1",prompt:"Fix the auth import."});__fixture.hook("t1","Stop",{session_id:"native-t1",last_assistant_message:"Fixed in auth.ts."})`);
  await check('its answer waits for review the same way', `${status('Morning sweep', 'Result waiting')}&&document.querySelector(".rt-result-text")?.textContent.includes("Fixed in auth.ts.")`);
  await click('Mark reviewed');
  await check('marking it reviewed clears the waiting state', `!${group('To review', 'Morning sweep')}&&!${status('Morning sweep', 'Result waiting')}`);
  await check('and the agent still says what it did', `${row('Morning sweep')}.querySelector(".rt-row-detail").textContent.includes("Fixed in auth.ts.")`);
  await check('a reviewed result stays readable and says so', `document.querySelector(".rt-result-text")?.textContent.includes("Fixed in auth.ts.")&&${has('Reviewed')}`);

  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map((r,i)=>i===0?{...r,end:{...r.end,text:"See [the pull request](https://example.invalid/pr/1)."}}:r)}))`);
  await evaluate(`document.querySelector(".rt-result-text a").click()`);
  await check('a link in a result goes through the app door', `__fixture.opened.at(-1)?.[0]==="https://example.invalid/pr/1"`);
  const loading = ['- [x] ticked', '<video src="https://example.invalid/v.mp4" poster="https://example.invalid/p.png"></video>', '<audio src="https://example.invalid/a.mp3"></audio>', '<input type="image" src="https://example.invalid/i.png">', '<table background="https://example.invalid/t.png"><tr><td background="https://example.invalid/d.png">cell</td></tr></table>', '<div style="background:url(https://example.invalid/s.png)">styled</div>'].join('\n\n');
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map((r,i)=>i===0?{...r,end:{...r.end,text:${JSON.stringify(loading)}}}:r)}))`);
  await check('nothing in a result can load, and its words and ticks stay', `!document.querySelector(".rt-result-text :is(video,audio,source,img,svg,iframe,object,embed,[src],[poster],[background],[style],input:not([type=checkbox]))")&&document.querySelector(".rt-result-text input[type=checkbox]")?.checked&&document.querySelector(".rt-result-text td")?.textContent==="cell"&&document.querySelector(".rt-result-text").textContent.includes("styled")`);

  const remote = 'https://example.invalid/';
  const everything = [`![alt](${remote}m.png)`, `<img src="${remote}1.png" srcset="${remote}2.png 2x">`, `<picture><source srcset="${remote}3.png"><img src="${remote}4.png"></picture>`, `<svg><image href="${remote}5.png" xlink:href="${remote}6.png"></image></svg>`, `<object data="${remote}7"></object>`, `<embed src="${remote}8">`, `<iframe src="${remote}9"></iframe>`, `<link rel="stylesheet" href="${remote}10.css">`, `<link rel="preload" as="image" href="${remote}11.png">`, `<style>@import url(${remote}12.css);body{background:url(${remote}13.png)}</style>`, `<meta http-equiv="refresh" content="0;url=${remote}14">`, `<base href="${remote}">`, `<body background="${remote}15.png">`, `<marquee background="${remote}16.png">m</marquee>`, `<video poster="${remote}17.png"><source src="${remote}18.mp4"><track src="${remote}19.vtt"></video>`, `<form action="${remote}20"><button formaction="${remote}21">go</button></form>`, `<a href="${remote}22" ping="${remote}23" rel="prefetch">kept words</a>`, `<table><tr><td style="background:url(${remote}24.png)">cell two</td></tr></table>`, `<math href="${remote}25"><mi>x</mi></math>`, `<script src="${remote}26.js"></script>`].join('\n\n');
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map((r,i)=>i===0?{...r,end:{...r.end,text:${JSON.stringify(everything)}}}:r)}))`);
  await frames(); await delay(150);
  await check('no element or attribute that loads survives, and the words do', `!document.querySelector(".rt-result-text :is(img,picture,source,svg,image,object,embed,iframe,link,style,meta,base,marquee,video,audio,track,form,button,math,script,[src],[srcset],[poster],[background],[style],[ping],[action],[formaction],[data])")&&document.querySelector(".rt-result-text").textContent.includes("kept words")&&document.querySelector(".rt-result-text").textContent.includes("cell two")`);

  await evaluate(`__fixture.pasteAnswer="skipped"`);
  await type('.rt-followup textarea', 'Are you there?');
  await click('Send');
  await check('a follow-up that did not get through says so and leaves no line', `document.querySelector(".rt-followup [role=alert]")?.textContent.includes("would not take it")&&__fixture.runs.getState().runs.filter(r=>r.asked==="Are you there?").length===0`);
  await evaluate(`__fixture.pasteAnswer="written"`);

  await openRow('Release notes');
  await check('the sheet says this CLI cannot report before any run', has('Aider does not report when it finishes'));
  await click('Run now');
  await check('run now still goes through the shell', `__fixture.native.includes("routinesRunNow")`);
  await check('no signal is said plainly, and is the owner\'s to check', `${status('Release notes', 'No finish signal')}&&${group('To review', 'Release notes')}`);
  await check('the sheet does not claim a result', `${has('No finish signal')}&&!document.querySelector(".rt-result-text")`);
  await screenshot('no-signal');
  await click('Mark reviewed');
  await check('it can be let go of', `!${group('To review', 'Release notes')}`);

  await openRow('Dependency check');
  await check('a hook that is off says where to turn it on', has('The OpenCode hook is off'));

  await evaluate(`__fixture.connected.add("opencode")`);
  await evaluate(`__fixture.fire(__fixture.shell.routines[2])`);
  await check('a connected CLI runs', status('Dependency check', 'Running'));
  await evaluate(`__fixture.terminals.setState({sessions:__fixture.terminals.getState().sessions.filter(s=>s.cliId!=="opencode")})`);
  await check('closing its terminal before a report says no result', `${status('Dependency check', 'No result')}&&${has('Its terminal closed before it reported.')}`);
  await check('a follow-up has nowhere to go, and it says so', `${has('so a follow-up has nowhere to go')}&&!document.querySelector(".rt-followup")`);

  await openRow('Core swarm');
  await evaluate(`__fixture.fire(__fixture.shell.routines[3])`);
  await check('a swarm run goes out as a message from the owner', `__fixture.mails.length===1&&__fixture.mails[0].t==="@all"&&__fixture.mails[0].x.startsWith("Review the open tasks")`);
  await check('and it runs', status('Core swarm', 'Running'));
  await evaluate(`__fixture.mail("w1",{content:"Two tasks closed, one still open."})`);
  await check('mail to the owner is a report and the run goes on', `${status('Core swarm', 'Running')}&&${has('Latest from Coordinator')}&&${has('Two tasks closed, one still open.')}`);
  await evaluate(`__fixture.mail("w1",{type:"swarm_complete",toAgentLabel:"@all",fromAgentLabel:"Builder 1",content:"I think we are done."})`);
  await check('a worker cannot end it', status('Core swarm', 'Running'));
  await evaluate(`__fixture.mail("w1",{type:"swarm_complete",toAgentLabel:"@all",content:"All three tasks are closed."})`);
  await check('the coordinator completing it leaves a result waiting', `${status('Core swarm', 'Result waiting')}&&document.querySelector(".rt-result-text")?.textContent.includes("All three tasks are closed.")`);
  await check('and the report it replaced is gone from the result', `!${text}.includes('Latest from Coordinator')`);
  await screenshot('swarm-result');
  await type('.rt-followup textarea', 'And the docs?');
  await click('Send');
  await check('a swarm follow-up goes to that swarm', `__fixture.mails.at(-1)?.x==="And the docs?"&&__fixture.mails.at(-1)?.w==="w1"`);
  await evaluate(`__fixture.mail("w1",{type:"swarm_complete",toAgentLabel:"@all",content:"Docs updated."})`);
  await check('its answer comes back as a new result', `${status('Core swarm', 'Result waiting')}&&document.querySelector(".rt-result-text")?.textContent.includes("Docs updated.")`);

  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>r.routineId==="core"&&!r.asked?{...r,reviewedAtMs:null}:r)}))`);
  await check('more than one waiting is counted', status('Core swarm', '2 to review'));
  await check('each can be opened from the list', `document.querySelectorAll(".rt-run .rt-run-waiting").length===2`);
  await click('Read');
  await check('reading another line shows that run', `document.querySelector(".rt-result-text")?.textContent.includes("All three tasks are closed.")`);
  await click('Mark all reviewed');
  await check('all of them can be cleared at once', `!${group('To review', 'Core swarm')}`);

  await evaluate(`__fixture.terminals.setState({sessions:__fixture.terminals.getState().sessions.filter(s=>s.id!=="s1"&&s.id!=="s2")})`);
  await evaluate(`__fixture.fire(__fixture.shell.routines[3])`);
  await check('a swarm that is not running is not started, and the agent says so', `${group('Needs a look', 'Core swarm')}&&${row('Core swarm')}.innerText.includes("The swarm was not running, so nothing was sent.")`);

  const notesBefore = await noteCount();
  const mailsBefore = await evaluate('__fixture.mails.length');
  await evaluate(`__fixture.terminals.setState({sessions:[...__fixture.terminals.getState().sessions,{id:'s1',isActive:true,cliId:'codex',historyKey:'someone-else',workspaceId:'elsewhere'}]})`);
  await evaluate(`__fixture.fire(__fixture.shell.routines[3])`);
  await check('a tile that took a saved terminal id does not bring a swarm back to life', `__fixture.native.filter(n=>n==="routineNoteResult").length>${notesBefore}&&__fixture.mails.length===${mailsBefore}&&${row('Core swarm')}.innerText.includes("The swarm was not running, so nothing was sent.")`);
  await evaluate(`__fixture.terminals.setState({sessions:__fixture.terminals.getState().sessions.filter(s=>s.id!=="s1")})`);

  await evaluate(`${row('Paused one')}.querySelector("[role=switch]").click()`);
  await check('the switch resumes it', `__fixture.native.includes("routinesSetEnabled")&&__fixture.shell.routines[5].enabled===true`);
  await openRow('Paused one');
  await click('Pause');
  await check('the sheet pauses it', `__fixture.shell.routines[5].enabled===false`);
  await click('Edit');
  await check('Edit opens the same fields, filled in', `document.querySelector("#routine-name").value==="Paused one"&&document.querySelector("#routine-prompt").value==="Sleep."&&!!document.querySelector('.rt-agenda[data-locked="true"]')`);
  await screenshot('edit');
  await type('#routine-prompt', 'Sleep, then wake.');
  await click('Save Bud');
  await check('saving writes through the shell and lands back on the agent', `__fixture.native.includes("routinesUpdate")&&document.querySelector(".rt-prompt")?.textContent==="Sleep, then wake."`);
  await click('New schedule');
  await click('A swarm');
  await check('Swarm targets are offered, with their folder', `document.querySelector('[aria-label="Which swarm"]')?.value==="w1"&&${has('D:/fixture/core')}`);
  await click('One CLI');
  await evaluate(`document.querySelector(".t-path").click()`); await frames();
  await check('the folder picker still works', has('D:/fixture/chosen'));
  await type('[aria-label="Which CLI"]', 'aider');
  await check('the form warns before a CLI that cannot report is chosen', has('Aider does not report when it finishes'));
  await type('#routine-name', 'Fresh'); await type('#routine-prompt', 'Do the thing.');
  await click('Create Fresh');
  await check('a new Bud lands on the list', `__fixture.native.includes("routinesCreate")&&!!${row('Fresh')}`);
  await evaluate(`__fixture.confirm=false`);
  await openRow('Fresh'); await click('Delete…');
  await check('delete asks, and a refusal leaves it', `!!${row('Fresh')}&&!__fixture.native.includes("routinesDelete")`);
  await evaluate(`__fixture.confirm=true`);
  await click('Delete…');
  await check('an accepted delete removes it', `!${row('Fresh')}&&__fixture.native.includes("routinesDelete")`);
  await check('no em dash in anything drawn', `!document.querySelector(".rt-root").innerText.includes("\\u2014")`);

  await theme('graphite');
  await evaluate(`__fixture.fire(__fixture.shell.routines[2])`); await delay(200);
  await check('the third run goes out', `__fixture.pastes.some(p=>p.text.startsWith("Check for outdated"))`);
  await screenshot('list-after');
  await width(420, 760);
  await openRow('Morning sweep');
  await check('a narrow tile shows the sheet alone, with a way back', `getComputedStyle(document.querySelector(".rt-agenda")).display==="none"&&!!document.querySelector(".rt-back")`);
  await screenshot('narrow-sheet');
  await click('All Buds');
  await screenshot('narrow-list');
  await check('a narrow tile holds one column and nothing overflows', `(()=>{const l=document.querySelector(".rt-agenda-scroll");return l.scrollWidth<=l.clientWidth+1})()`);

  const clean = `localStorage.clear();__fixture.runs.setState({runs:[],unsaved:false});`;
  await width(1280);
  const elsewhereSwarm = `localStorage.setItem('spale.swarm-snapshot:other',JSON.stringify({swarms:{w2:{workspaceId:'w2',name:'Far',agents:[]}}}));`;
  await load(clean + elsewhereSwarm + `__fixture.shell.routines=[__fixture.space('far','Far agent','Look.','claude',{target:{kind:'swarm',workspaceId:'w2',label:'Far'}})];`);
  await openRow('Far agent');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a swarm in another project is said to be there, not deleted', `${row('Far agent')}.innerText.includes("in another project")&&${lacks('no longer in this workspace')}`);
  await check('and the agent reports back instead of holding its next run', `__fixture.native.includes("routineNoteResult")&&__fixture.shell.routines[0].pendingRunId===null`);
  await click('Edit');
  await check('the form names the project and does not hold the save back', `${has('That swarm is in another project.')}&&${lacks('was deleted')}&&!![...document.querySelectorAll("button")].find(b=>b.textContent==="Save Bud"&&!b.disabled)`);
  await click('Cancel');

  const liveFar = `__fixture.shell.routines=[__fixture.space('far','Far agent','Look.','claude',{target:{kind:'swarm',workspaceId:'w2',label:'Far'}})];__fixture.swarms.setState({swarms:{w2:{workspaceId:'w2',name:'Far',rootPath:'D:/fixture/far',status:'active',messages:[],agents:[{label:'Coordinator',role:'coordinator',agentType:'claude',sessionId:'s1',historyKey:'hk-s1'}]}},rev:1});__fixture.terminals.setState({sessions:[{id:'s1',isActive:true,cliId:'claude',historyKey:'hk-s1'}]});`;
  await load(clean + elsewhereSwarm + liveFar);
  await openRow('Far agent');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a swarm run goes out', status('Far agent', 'Running'));
  await evaluate(`__fixture.swarms.setState({swarms:{},rev:2});__fixture.terminals.setState({sessions:[]})`);
  await check('opening another project does not turn a run still going into no result', `${status('Far agent', 'Running')}&&${lacks('stopped before it reported')}`);
  await evaluate(`__fixture.nowhereToGo=true`);
  await click('Open swarm');
  await check('its link says where that swarm is', `${has('That swarm is in another project.')}`);

  await load(clean + `__fixture.startFails="RESOURCE_DEFERRED: Startup reservation expired or was cancelled.";__fixture.shell.routines=[__fixture.space('broken','Broken start','Do it.','claude')];`);
  await openRow('Broken start');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a terminal that could not start says why, in words', `${row('Broken start')}.innerText.includes("Startup reservation expired or was cancelled.")`);
  await check('with no internal code in it', `${lacks('RESOURCE_')}&&!__fixture.runs.getState().runs[0].sentence.includes("RESOURCE_")&&!__fixture.shell.routines[0].lastError.includes("RESOURCE_")`);
  await check('and the tile it left stays linked to the run', `__fixture.runs.getState().runs[0].sessionId==="t1"&&[...document.querySelectorAll(".rt-run button")].some(b=>b.textContent==="Open terminal")`);
  await evaluate(`__fixture.terminals.setState({sessions:[{id:"t1",isActive:true,cliId:"claude",createdAt:__fixture.terminals.getState().sessions[0].createdAt+60000}]})`);
  await check('a later tile that took that id is not offered as that run', `![...document.querySelectorAll(".rt-run button")].some(b=>b.textContent==="Open terminal")&&${has('Terminal closed')}`);

  await load(clean + `__fixture.listFails="The file could not be read.";__fixture.shell.routines=[__fixture.space('fired','Fired early','Pick me up.','claude',{pendingRunId:'empty-room',lastRunAtMs:Date.now()})];`);
  await check('a failed first list says so', has('Spale Buds did not open'));
  await evaluate(`__fixture.listFails=null;window.dispatchEvent(new Event("focus"))`);
  await check('the next good list opens the page', `!!${row('Fired early')}`);
  await check('and leaves no error from the failed one', `!document.querySelector(".rt-feedback-error")&&${lacks('The file could not be read.')}`);
  await check('a run fired into the empty room is still picked up', `__fixture.pastes.some(p=>p.text==="Pick me up.")&&__fixture.native.includes("routineNoteResult")`);

  const oneRun = `__fixture.shell.routines=[__fixture.space('solo','Solo agent','Do it.','claude')];`;
  await load(clean + oneRun);
  await openRow('Solo agent');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('the run is going', status('Solo agent', 'Running'));
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"Do it."})`);
  await check('its turn began', `!!__fixture.runs.getState().runs[0].turnAtMs`);
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-3700000,turnAtMs:r.turnAtMs-3700000}))}))`);
  await check('a run gone quiet can be followed up', `!!document.querySelector(".rt-followup textarea")`);
  await type('.rt-followup textarea', 'Still there?');
  await click('Send');
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"The turn already going."})`);
  await check('an end that lands while it is being typed is the quiet run\'s own', `__fixture.runs.getState().runs.find(r=>!r.asked).end?.text==="The turn already going."&&!__fixture.runs.getState().runs.find(r=>r.asked).end`);
  await check('the follow-up is delivered', `__fixture.pastes.at(-1)?.text==="Still there?"&&__fixture.native.includes("terminalExecutionSubmit t1")&&!__fixture.runs.getState().runs.find(r=>r.asked).typing`);
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"typed by hand"});__fixture.hook("t1","Stop",{last_assistant_message:"Hand work."})`);
  await check('a hand turn after delivery does not take it', `!__fixture.runs.getState().runs.find(r=>r.asked).end`);
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"Still there?"});__fixture.hook("t1","Stop",{last_assistant_message:"Yes, here."})`);
  await check('its own turn does', `__fixture.runs.getState().runs.find(r=>r.asked).end?.text==="Yes, here."`);

  await load(clean + oneRun);
  await openRow('Solo agent');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a second run is going', status('Solo agent', 'Running'));
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"   "})`);
  await check('it finished with no text', has('Claude sent no text with its finish.'));
  await evaluate(`Object.assign(__fixture.shell.routines[0],{target:{kind:'space',cli:'codex',cwd:'D:/fixture/app',label:'Codex · app'}});__fixture.routines.getState().refresh()`);
  await check('changing the agent\'s CLI does not rewrite what ran', `${has('Claude sent no text with its finish.')}&&${lacks('Codex sent no text')}`);
  await type('.rt-followup textarea', 'One more.');
  await click('Send');
  await check('a follow-up still goes to that run\'s terminal', `__fixture.pastes.at(-1)?.id==="t1"&&__fixture.pastes.at(-1)?.text==="One more."`);
  await check('and its line keeps that target', `(()=>{const l=__fixture.runs.getState().runs.find(r=>r.asked);return l.sessionId==="t1"&&l.archiveId==="arch1"&&l.cli==="claude"&&l.workspaceId===null})()`);

  await load(clean + liveFar.replaceAll("'far'", "'gone'").replace("'Far agent'", "'Going away'"));
  await openRow('Going away');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a run to follow up', status('Going away', 'Running'));
  await evaluate(`__fixture.mail("w2",{type:"swarm_complete",toAgentLabel:"@all",content:"Closed."})`);
  await check('its result', status('Going away', 'Result waiting'));
  await evaluate(`void(__fixture.attachGate=new Promise(r=>{__fixture.openGate=r}))`);
  await type('.rt-followup textarea', 'Too late.');
  await click('Send');
  await click('Delete…');
  await check('the Bud goes', `!${row('Going away')}&&__fixture.shell.routines.length===0`);
  await evaluate(`__fixture.openGate()`); await delay(120);
  await check('and nothing comes back for it', `__fixture.runs.getState().runs.length===0&&!__fixture.mails.some(m=>m.x==="Too late.")`);

  await load(clean + shell);
  const press = (scope, selector) => evaluate(`(()=>{const b=${scope}.querySelector(${JSON.stringify(selector)});if(!b)throw Error('Missing '+${JSON.stringify(selector)});b.focus();b.click()})()`);
  await press(row('Morning sweep'), '[role=switch]');
  await check('pausing keeps focus on that switch, in the group the row moved to', `${group('Paused', 'Morning sweep')}&&document.activeElement===${row('Morning sweep')}.querySelector("[role=switch]")`);
  await press(row('Release notes'), '[aria-label="Run Release notes now"]');
  await check('run now keeps focus on its button', `__fixture.native.includes("routinesRunNow")&&!document.querySelector("[aria-label='Run Release notes now']").disabled&&document.activeElement===document.querySelector("[aria-label='Run Release notes now']")`);
  await press(row('Dependency check'), '[aria-label="Edit Dependency check"]');
  await check('editing puts focus in the form', `document.activeElement===document.querySelector("#routine-name")`);
  await click('Cancel');
  await check('and leaving it puts focus back on the row', `document.activeElement===document.querySelector("[aria-label='Edit Dependency check']")`);
  await press(row('Dependency check'), '[aria-label="Delete Dependency check…"]');
  await check('a deleted row hands focus to the row beside it', `!${row('Dependency check')}&&document.activeElement?.classList.contains("rt-row-open")`);
  await openRow('Core swarm');
  await press('document', '.rt-sheet-foot .rt-btn:nth-child(2)');
  await check('the sheet keeps focus through a pause too', `document.activeElement===document.querySelector(".rt-sheet-foot .rt-btn:nth-child(2)")&&document.activeElement.textContent==="Resume"`);
  await width(420, 760);
  await click('All Buds');
  await check('going back in a narrow tile lands on a row', `document.activeElement?.classList.contains("rt-row-open")`);
  await press(row('Paused one'), '.rt-row-open');
  await check('opening a row in a narrow tile lands on the sheet', `document.activeElement===document.querySelector(".rt-back")`);

  await width(1280);
  await load(clean + shell);
  await openRow('Morning sweep');
  await evaluate(`__fixture.fire(__fixture.shell.routines[0])`);
  await check('a run to read', status('Morning sweep', 'Running'));
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"Done."})`);
  await check('a result to read', status('Morning sweep', 'Result waiting'));
  await width(320, 760);
  const whole = selector => `(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.clientWidth>=e.scrollWidth&&e.clientWidth>=60})()`;
  await check('at 320px the time of a result stays whole', whole('.rt-result-when'));
  await check('as does the time of a run', whole('.rt-run-when'));
  await evaluate(`__fixture.runs.setState(s=>({runs:[...s.runs,{...s.runs[0],id:'older',atMs:new Date(new Date().getFullYear()-1,8,30,18,39).getTime(),reviewedAtMs:null}]}))`);
  await check('the longest date beside every link of a run keeps its line', `(()=>{const e=[...document.querySelectorAll(".rt-run-when")];return e.length===2&&e.every(x=>x.clientWidth>=x.scrollWidth&&x.clientWidth>=60)&&[...document.querySelectorAll(".rt-run")].every(r=>r.scrollWidth<=r.clientWidth+1)})()`);
  await screenshot('phone-sheet');
  await click('Edit');
  await click('Custom');
  await check('and the fields of a chosen time', `[...document.querySelectorAll(".rt-time-fields input")].every(e=>e.clientWidth>=44&&e.scrollWidth<=e.clientWidth)`);
  await screenshot('phone-form');

  await width(1280);
  const every15 = `{cadence:{kind:'interval',seconds:900}}`;
  const longJob = `__fixture.shell.routines=[__fixture.space('solo','Solo agent','Do it.','claude',${every15})];`;
  const fire = `__fixture.fire(__fixture.shell.routines[0])`;
  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a job longer than its interval is going', `${status('Solo agent', 'Running')}&&__fixture.pastes.length===1`);
  await check('and its pending mark ended with the delivery', `__fixture.shell.routines[0].pendingRunId===null`);
  await check('a Bud set to nothing launches exactly as a routine always has', `__fixture.tiles[0].launchArgs===undefined&&__fixture.tiles[0].env===undefined`);
  await check('a Bud set to nothing tells the owner everything', `__fixture.raised.length===2`);
  await evaluate(`__fixture.raised.length=0`);
  await evaluate(fire);
  await check('the next scheduled fire is skipped, with a line in the run list', has('Skipped: the previous run was still working.'));
  await check('it opens nothing and types nothing', `__fixture.tiles.length===1&&__fixture.pastes.length===1`);
  await check('the shell is told, so its own mark clears', `__fixture.shell.routines[0].pendingRunId===null`);
  await check('nothing is wrong with the Bud', `__fixture.shell.routines[0].lastError===null&&${status('Solo agent', 'Running')}&&!${group('Needs a look', 'Solo agent')}`);
  await check('nothing is announced for it', `__fixture.raised.length===0`);
  await check('and no run is invented for the moment the shell moved', `document.querySelectorAll(".rt-run").length===2`);
  await check('its time is exact and it is not drawn as trouble', `(()=>{const l=[...document.querySelectorAll(".rt-run")].find(e=>e.innerText.includes("Skipped"));return !l.querySelector(".rt-run-when").textContent.startsWith("Seen")&&!l.querySelector(".rt-run-trouble")})()`);
  await evaluate(fire);
  await check('a job that outlasts several moments stays one line', `${has('Skipped 2 times: the previous run was still working.')}&&document.querySelectorAll(".rt-run").length===2`);
  await screenshot('held-back');
  await evaluate(`__fixture.confirm=false`);
  await click('Run now');
  await check('Run now asks first', `__fixture.asked.length===1&&__fixture.asked[0].title==="This Bud is still working"&&__fixture.asked[0].message.includes("Solo agent")&&__fixture.asked[0].label==="Start another"`);
  await check('and a no starts nothing', `!__fixture.native.includes("routinesRunNow")&&__fixture.tiles.length===1`);
  await evaluate(`__fixture.confirm=true`);
  await click('Run now');
  await check('a yes goes through the shell and is not skipped', `__fixture.native.includes("routinesRunNow")&&__fixture.tiles.length===2&&__fixture.pastes.length===2`);
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"First done."});__fixture.hook("t2","Stop",{last_assistant_message:"Second done."})`);
  await check('both runs can finish', status('Solo agent', '2 to review'));
  const asked = await evaluate('__fixture.asked.length');
  await click('Run now');
  await check('with nothing going Run now does not ask', `__fixture.asked.length===${asked}&&__fixture.tiles.length===3`);
  await evaluate(`__fixture.hook("t3","Stop",{last_assistant_message:"Third done."})`);
  await check('the third finishes', status('Solo agent', '3 to review'));
  await evaluate(fire);
  await check('and the next scheduled fire runs', `__fixture.tiles.length===4`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a run to go silent', status('Solo agent', 'Running'));
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-1860000}))}))`);
  await evaluate(fire);
  await check('a run silent past the limit no longer holds the Bud', `__fixture.tiles.length===2&&__fixture.pastes.length===2`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a run still at it', status('Solo agent', 'Running'));
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-1860000}))}))`);
  await evaluate(`__fixture.hook("t1","PreToolUse",{tool_name:"Read"})`);
  await check('thirty minutes in, a tool call is a run that is not silent', `__fixture.runs.getState().runs[0].heardAtMs>Date.now()-60000`);
  await evaluate(fire);
  await check('so the guard holds on what was heard, not on when it started', `__fixture.tiles.length===1&&${has('Skipped: the previous run was still working.')}`);
  await evaluate(`__fixture.stopRunner()`);
  await call('Page.reload'); await until('!!window.__fixture?.ready');
  await evaluate(longJob + `__fixture.terminals.setState({sessions:[{id:"t1",archiveId:"arch1",pid:101,cliId:"claude",isActive:true,cwd:"D:/fixture/app",name:"Solo agent"}]});__fixture.mount()`);
  await check('the run is still known after a reload', status('Solo agent', 'Running'));
  await evaluate(fire);
  await check('and the guard still holds', `__fixture.tiles.length===0&&${has('Skipped 2 times')}`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a run in one long step', status('Solo agent', 'Running'));
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"Do it."})`);
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-1860000}))}))`);
  await evaluate(fire);
  await check('thirty one minutes of silence in an open turn still holds the next moment', `__fixture.tiles.length===1&&${has('Skipped: the previous run was still working.')}`);
  await check('the row says what is known, not that the signal is missing', `${status('Solo agent', 'Not finished')}&&${lacks('No finish signal')}`);
  await check('the sheet says why it is silent', `${has('Claude has not closed this turn.')}&&${has('Not finished.')}`);
  const longAsked = await evaluate('__fixture.asked.length');
  await evaluate(`__fixture.confirm=false`);
  await click('Run now');
  await check('Run now asks before it goes beside it', `__fixture.asked.length===${longAsked + 1}&&__fixture.tiles.length===1`);
  await evaluate(`__fixture.confirm=true`);
  await click('Mark reviewed');
  await evaluate(fire);
  await check('Mark reviewed lets go of it, and the next moment starts', `__fixture.tiles.length===2`);
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"It was still going."})`);
  await check('its end still lands, and waits to be read', `__fixture.runs.getState().runs.find(r=>r.sessionId==="t1").end?.text==="It was still going."&&!__fixture.runs.getState().runs.find(r=>r.sessionId==="t1").reviewedAtMs`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a run whose prompt went unheard', status('Solo agent', 'Running'));
  await evaluate(`__fixture.hook("t1","PreToolUse",{tool_name:"Read"})`);
  await check('takes its turn from a tool call', `!!__fixture.runs.getState().runs[0].turnAtMs`);
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-1860000,heardAtMs:null}))}))`);
  await evaluate(fire);
  await check('and holds the same way', `__fixture.tiles.length===1&&${status('Solo agent', 'Not finished')}`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a turn left open', status('Solo agent', 'Running'));
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"Do it."})`);
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-1860000}))}))`);
  await check('offers a follow-up', `!!document.querySelector(".rt-followup textarea")`);
  await type('.rt-followup textarea', 'Are you still there?');
  await click('Send');
  await check('sending one lets go of that turn', `!!__fixture.runs.getState().runs.find(r=>!r.asked).reviewedAtMs`);
  await evaluate(`__fixture.hook("t1","UserPromptSubmit",{prompt:"Are you still there?"});__fixture.hook("t1","Stop",{last_assistant_message:"Yes."})`);
  await check('its answer waits for review', status('Solo agent', 'Result waiting'));
  await evaluate(fire);
  await check('and nothing holds the next moment', `__fixture.tiles.length===2`);

  await load(clean + `__fixture.shell.routines=[__fixture.space('mute','Mute agent','Do it.','aider',${every15})];`);
  await openRow('Mute agent');
  await evaluate(fire);
  await check('a CLI with no finish signal', status('Mute agent', 'No finish signal'));
  await check('says why once on the sheet, not twice', `(${text}.match(/Aider does not report when it finishes/g)??[]).length===1`);
  await evaluate(fire);
  await check('never locks its Bud', `__fixture.tiles.length===2`);
  await evaluate(fire);
  await check('a third moment opens a third tile', `__fixture.tiles.length===3&&${status('Mute agent', '3 to review')}`);
  await evaluate(`__fixture.raised.length=0`);
  await evaluate(fire);
  await check('with three left for the owner the next moment waits', `__fixture.tiles.length===3&&${has('Skipped: 3 runs with no finish signal are waiting for you. Mark one reviewed or close its terminal.')}`);
  await check('and the shell is told', `__fixture.shell.routines[0].pendingRunId===null&&__fixture.shell.routines[0].lastError===null`);
  await check('nothing is announced for it', `__fixture.raised.length===0`);
  await evaluate(fire);
  await check('more moments stay one line', `__fixture.tiles.length===3&&${has('Skipped 2 times: 3 runs with no finish signal')}&&document.querySelectorAll(".rt-run").length===4`);
  await screenshot('no-signal-waits');
  await click('Run now');
  await check('Run now still goes, unasked', `__fixture.tiles.length===4&&__fixture.asked.length===0`);
  await click('Mark all reviewed');
  await evaluate(fire);
  await check('reviewing them makes room again', `__fixture.tiles.length===5`);

  await load(clean + `__fixture.shell.routines=[__fixture.space('mute','Mute agent','Do it.','aider',${every15})];`);
  await openRow('Mute agent');
  for (const count of [1, 2, 3]) { await evaluate(fire); await check(`no-signal tile ${count}`, `__fixture.tiles.length===${count}&&__fixture.shell.routines[0].pendingRunId===null`); }
  await evaluate(`__fixture.terminals.setState(s=>({sessions:s.sessions.filter(x=>x.id!=="t1")}))`);
  await evaluate(fire);
  await check('closing a terminal makes room too', `__fixture.tiles.length===4`);

  await load(clean + `__fixture.shell.routines=[__fixture.space('mute','Mute agent','Do it.','aider',${every15})];`);
  await openRow('Mute agent');
  await evaluate(fire);
  await check('a run on one CLI', status('Mute agent', 'No finish signal'));
  await evaluate(`Object.assign(__fixture.shell.routines[0],{target:{kind:'space',cli:'gemini',cwd:'D:/fixture/app',label:'gemini · app'}});__fixture.routines.getState().refresh()`);
  await check('after a change of CLI the two different sentences both stand', `${has('Aider does not report when it finishes')}&&${has('Gemini does not report when it finishes')}`);

  await load(clean + longJob);
  await openRow('Solo agent');
  await evaluate(fire);
  await check('a run with a terminal', status('Solo agent', 'Running'));
  await evaluate(`__fixture.terminals.setState({sessions:[]})`);
  await check('its terminal goes', status('Solo agent', 'No result'));
  await evaluate(fire);
  await check('and a closed terminal holds nothing back', `__fixture.tiles.length===2`);

  await load(clean + liveFar);
  await openRow('Far agent');
  await evaluate(fire);
  await check('a swarm run is going', status('Far agent', 'Running'));
  await evaluate(fire);
  await check('it is guarded the same way', `__fixture.mails.length===1&&${has('Skipped: the previous run was still working.')}`);
  await evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>r.outcome==="sent"?{...r,atMs:r.atMs-1860000}:r)}))`);
  await evaluate(`__fixture.mail("w2",{content:"Still on it."})`);
  await check('mail from its agents counts as being heard', `__fixture.runs.getState().runs.find(r=>r.outcome==="sent").heardAtMs>0`);
  await evaluate(`__fixture.mail("w2",{type:"swarm_complete",toAgentLabel:"@all",content:"All closed."})`);
  await check('its finish lifts the guard', status('Far agent', 'Result waiting'));
  await evaluate(fire);
  await check('and the next fire goes out', `__fixture.mails.length===2`);

  const claudeCaps = `__fixture.caps.claude={model:{flag:'--model',separator:' ',choices:['opus','sonnet'],suggestions:[],help:'',source:'help'},effort:{flag:'--effort',separator:' ',choices:['low','high'],suggestions:[],help:'',source:'help'},permissionModes:['manual','default']};`;
  const key = name => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(name)},bubbles:true}))`).then(frames);
  const bud = (id) => `document.querySelector(".stage").dataset.bud===${JSON.stringify(id)}`;
  await load(clean + claudeCaps);
  await check('the first visit opens on one Bud with its name and role', `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")==="Snooze"&&document.querySelector(".world:not(.leaving) .w-role").textContent==="Night watch"&&document.querySelector(".world:not(.leaving) .w-line").textContent.startsWith("Reads what changed")`);
  await check('standing in its own world', `${bud('snooze')}&&!!document.querySelector(".world:not(.leaving) .w-art svg")`);
  await check('three things it is good at', `document.querySelectorAll(".world:not(.leaving) .w-try").length===3`);
  await check('a Start button with its name', `document.querySelector(".bw .start").textContent==="Start with Snooze"`);
  await check('and the whole crew below', `[...document.querySelectorAll(".bw .token")].map(b=>b.textContent).join()==="Snooze,Digby,Postie,Bricky,Scoot,Specs,Checkers,Cappy,Miumiu"`);
  await check('the crew row is the real 256px art and the Bud on show is the larger moving one', `new Promise(r=>setTimeout(r,400)).then(()=>[...document.querySelectorAll(".bw .crew img")].every(i=>i.complete&&i.naturalWidth===256)&&document.querySelector("img.w-bud").complete&&document.querySelector("img.w-bud").naturalWidth>=360)`);
  await check('no picture is cut by a mask, because a hand can reach the edge', `[...document.querySelectorAll(".bw img")].every(i=>!/gradient/.test(getComputedStyle(i).maskImage||getComputedStyle(i).webkitMaskImage))`);
  await check('the keyboard starts on Start', `document.activeElement===document.querySelector(".bw .start")`);
  await key('ArrowRight');
  await check('the right arrow meets the next one, in its colour', `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")==="Digby"&&${bud('digby')}&&document.querySelector(".bw .crew [aria-current=true]").textContent==="Digby"`);
  await key('ArrowLeft'); await key('ArrowLeft');
  await check('the left arrow goes round the other way', `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")==="Miumiu"&&${bud('miumiu')}`);
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true}))`); await frames();
  await check('an arrow pressed anywhere else is left alone', `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")==="Miumiu"`);
  await click('Specs');
  await check('a press in the crew meets that one too', `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")==="Specs"`);
  await click("Review today's commits");
  await check('what it is good at fills the brief', `document.querySelector("#routine-prompt").value==="Review today's commits."`);
  await check('as that Bud, with its name', `document.querySelector("#routine-name").value==="Specs"&&document.querySelector(".bw .token[aria-current=true]").textContent==="Specs"`);
  await check('the page says New Bud, with no agenda', `document.querySelector(".rt-head-title").textContent==="New Bud"&&!document.querySelector(".rt-agenda")`);
  await click('Cancel');
  await check('Cancel goes back to the crew', has('Pick a job'));
  await check('on the Bud that was on screen', has('Start with Specs'));
  await click('Snooze');
  await click('Start with Snooze');
  await check('Start uses its usual brief', `document.querySelector("#routine-prompt").value.startsWith("Read the diff since yesterday")`);

  const sum = '(document.querySelector(".d-sum")?.textContent??"")';
  await check('the identity row has the whole crew beside it', `document.querySelectorAll(".bw .token").length===9`);
  await check('three suggestions under the brief', `document.querySelectorAll(".d-try").length===3`);
  await check('the rows are the ones that work on this CLI', `[...document.querySelectorAll(".t-l")].map(e=>e.textContent).join()==="Runs with,Model,Effort,Permissions,Folder,Tell me"`);
  await check('nothing waits for a later round', `${lacks('Stop after')}&&${lacks('If missed')}&&${lacks('Skills')}&&${lacks('When it finishes')}`);
  await check('a summary sentence by the button', `${sum}.startsWith("Snooze runs every day at 9:00 with Claude in fixture.")&&document.querySelector("button[type=submit]").textContent==="Create Snooze"`);
  await check('the app-open rule stays by the button', has('It runs only while SpaleStudio is open.'));
  await check('and the trust note under the brief', has('An untrusted folder asks first'));
  await click('Every hour');
  await check('the summary follows the schedule', `${sum}.includes("runs every hour with")`);
  await evaluate(`document.querySelector('[aria-label="Digby"]').click()`); await frames();
  await check('until somebody types, name and brief follow the pick', `document.querySelector("#routine-name").value==="Digby"&&document.querySelector("#routine-prompt").value.startsWith("Go through last night")&&${sum}.startsWith("Digby runs")`);
  await click('Trace last night\'s crash', 'document.querySelector(".desk")');
  await check('a suggestion fills the brief', `document.querySelector("#routine-prompt").value==="Trace last night's crash."`);
  await type('#routine-name', 'Crash rake');
  await type('#routine-prompt', 'Find what crashed.');
  await evaluate(`document.querySelector('[aria-label="Scoot"]').click()`); await frames();
  await check('once typed they stay, whoever is picked', `document.querySelector("#routine-name").value==="Crash rake"&&document.querySelector("#routine-prompt").value==="Find what crashed."&&document.querySelector("button[type=submit]").textContent==="Create Crash rake"`);
  await click('Create Crash rake');
  await check('a new Bud lands on Spale Buds with its picture', `${row('Crash rake')}.querySelector(".rt-bud").dataset.bud==="scoot"&&document.querySelector(".rt-head-title").textContent==="Spale Buds"`);
  await check('the sheet shows who it is', `document.querySelector(".rt-sheet-role").textContent==="Scoot, explorer"&&!!document.querySelector(".rt-sheet-who .rt-bud")`);
  await check('nothing about the Bud goes to the shell', `Object.keys(__fixture.updates.at(-1)).sort().join()==="cadence,enabled,name,prompt,target"`);
  await check('it is kept beside the agent, by id', `JSON.parse(localStorage.getItem("spale.routine-buds")).choices[__fixture.shell.routines[0].id].bud==="scoot"`);

  await click('New Bud');
  await check('the next New Bud starts as somebody not on the list', `document.querySelector(".bw .token[aria-current=true]").getAttribute("aria-label")==="Snooze"`);
  await evaluate(`document.querySelector('[aria-label="Scoot"]').click()`); await frames();
  await check('a name that is taken is not offered', `document.querySelector("#routine-name").value==="Scoot"`);
  await type('#routine-name', 'crash rake ');
  await check('a clash is said before the shell has to refuse it', `${has('There is already a Bud with that name.')}&&document.querySelector("button[type=submit]").disabled`);
  await click('Cancel');

  const named = `__fixture.shell.routines=[__fixture.space('a','Morning sweep','x','claude'),__fixture.space('b','Log rake','x','claude'),__fixture.space('c','Tool watch','x','claude'),__fixture.space('d','Main check','x','claude'),__fixture.space('e','Plan keeper','x','claude',{target:{kind:'swarm',workspaceId:'w1',label:'Core'}})];`;
  await load(clean + 'localStorage.removeItem("spale.routine-buds");' + named);
  const face = (name, id) => `${row(name)}.querySelector(".rt-bud").dataset.bud===${JSON.stringify(id)}`;
  await check('a routine from before Buds gets one from its name', `${face('Morning sweep', 'snooze')}&&${face('Log rake', 'digby')}&&${face('Tool watch', 'scoot')}&&${face('Main check', 'checkers')}&&${face('Plan keeper', 'cappy')}`);
  await check('and nothing is written for it until it is changed', `localStorage.getItem("spale.routine-buds")===null&&__fixture.native.every(n=>n==="routinesList")`);
  await openRow('Morning sweep');
  await click('Edit');
  await check('Edit opens on its Bud', `document.querySelector(".bw .token[aria-current=true]").getAttribute("aria-label")==="Snooze"`);
  await evaluate(`document.querySelector('[aria-label="Bricky"]').click()`); await frames();
  await check('another Bud leaves its name and brief alone', `document.querySelector("#routine-name").value==="Morning sweep"&&document.querySelector("#routine-prompt").value==="x"`);
  await click('Save Bud');
  await check('and it is that Bud from now on', `${face('Morning sweep', 'bricky')}&&document.querySelector(".rt-sheet-role").textContent==="Bricky, builder"`);
  await call('Page.reload'); await until('!!window.__fixture?.ready');
  await evaluate(named + `__fixture.mount()`); await frames();
  await check('the choice survives a restart', face('Morning sweep', 'bricky'));
  await openRow('Morning sweep');
  await click('Edit');
  await type('#routine-name', 'Dawn patrol');
  await click('Save Bud');
  await check('a rename keeps it, though the new name would suggest another', `${face('Dawn patrol', 'bricky')}&&document.querySelector(".rt-sheet-role").textContent==="Bricky, builder"`);
  await click('Delete…');
  await check('deleting the Bud forgets the choice', `!${row('Dawn patrol')}&&!JSON.parse(localStorage.getItem("spale.routine-buds")).choices.a`);

  await load(clean + 'localStorage.removeItem("spale.routine-buds");' + claudeCaps + `__fixture.swarms.setState({swarms:{w1:{workspaceId:'w1',name:'Core',rootPath:'D:/fixture/core',status:'active',messages:[],agents:[]}},rev:1});`);
  await click('Start with Snooze');
  await check('a model the CLI offers', `[...document.querySelector('select[aria-label="Model"]').options].map(o=>o.textContent).join()==="CLI default,opus,sonnet"`);
  await type('select[aria-label="Model"]', 'opus');
  await click('High');
  await click('Full');
  await check('Full says what it means', has('It acts without asking on every run'));
  await click('Only problems');
  await click('Create Snooze');
  await check('the sheet says what it is set to', has('Model opus, high effort, acts without asking, tells you only about problems'));
  await evaluate(`__fixture.raised.length=0;${fire}`);
  await check('the run starts with those exact words', `(()=>{const a=__fixture.tiles.at(-1).launchArgs.join(" ");return a==="--dangerously-skip-permissions --model opus --effort high"})()`);
  await check('the tile says so too', `__fixture.terminals.getState().sessions.find(s=>s.id==="t1")?.autoAccept===true`);
  await check('and only problems: a good run is not announced', `__fixture.pastes.length===1&&__fixture.raised.length===0`);
  await click('Edit');
  await check('Edit opens on what it is set to', `document.querySelector('select[aria-label="Model"]').value==="opus"&&[...document.querySelectorAll(".chip[aria-pressed=true]")].map(b=>b.textContent).includes("Full")`);
  await click('Ask me');
  await click('Never');
  await click('Save Bud');
  await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"Done."})`);
  await evaluate(fire);
  await check('Ask me is said out loud on the command line', `__fixture.tiles.at(-1).launchArgs.join(" ").startsWith("--permission-mode manual")`);
  await check('and a tile that asks is not marked as one that does not', `!__fixture.terminals.getState().sessions.find(s=>s.id==="t2")?.autoAccept`);
  await check('never means no notification at all', `__fixture.raised.length===0`);
  await click('Edit');
  await type('[aria-label="Which CLI"]', 'aider');
  await check('another CLI starts clean, and shows no row it cannot honour', `!document.querySelector('select[aria-label="Model"]')&&${lacks('Effort')}`);
  await click('A swarm');
  await check('a swarm has only the rows that mean something for it', `[...document.querySelectorAll(".t-l")].map(e=>e.textContent).join()==="Runs with,Folder,Tell me"`);
  await click('Cancel');

  const pointer = async selector => {
    const at = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 });
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', buttons: 0, clickCount: 1 });
    await frames();
  };
  const shown = name => `document.querySelector(".world:not(.leaving) .w-name").getAttribute("aria-label")===${JSON.stringify(name)}`;
  const onStart = `document.activeElement===document.querySelector(".bw .start")`;
  const held = el => `const held=document.createElement(${JSON.stringify(el)});document.body.prepend(held);held.focus();`;
  await width(1400, 900);
  await load(clean + held('button'));
  await check('a sidebar row that opened the page gives the keyboard to Start', onStart);
  await key('ArrowRight');
  await check('so the first arrow after opening meets the next Bud', shown('Digby'));
  await load(clean + held('textarea'));
  await check('a field somebody is typing in keeps the keyboard', `document.activeElement.tagName==="TEXTAREA"`);
  await load(clean);
  await pointer('.w-hero');
  await check('a click on the world leaves the keyboard on the screen', `document.activeElement===document.querySelector(".stage")`);
  await key('ArrowRight');
  await check('so the arrows go on working', shown('Digby'));
  await pointer('.w-line');
  await key('ArrowRight');
  await check('and after a click on the words', shown('Postie'));
  await check('the screen adds no stop for Tab', `document.querySelector(".stage").tabIndex===-1`);
  await load(clean);
  const lastTry = `document.querySelectorAll(".world:not(.leaving) .w-try")[2]`;
  await evaluate(`${lastTry}.focus()`);
  await key('ArrowRight');
  await check('an arrow on a job keeps the keyboard on that place', `document.activeElement===${lastTry}&&document.activeElement.textContent==="List the slowest requests"`);
  await key('ArrowRight');
  await check('so the next arrow works too', shown('Postie'));
  await load(clean);
  await evaluate(`document.querySelectorAll(".bw .token")[3].focus()`);
  await click('Bricky');
  await key('ArrowRight');
  await check('on the crew row the keyboard walks with the arrows', `${shown('Scoot')}&&document.activeElement===document.querySelector(".bw .crew [aria-current=true]")`);
  await evaluate(`document.activeElement.click()`); await frames();
  await check('so Enter there stays on the Bud on screen', shown('Scoot'));

  const inside = `(()=>{const st=document.querySelector(".stage").getBoundingClientRect(),r=s=>document.querySelector(s).getBoundingClientRect();return r(".bw .start").right<=st.right+1&&r(".bw .start").bottom<=st.bottom+1&&r(".bw .crew").right<=r(".bw .start").left+1&&r(".world:not(.leaving) .w-line").right<=st.right+1})()`;
  await load(clean);
  for (const [w, h] of [[1400, 900], [1030, 598], [850, 608], [774, 598]]) {
    await width(w, h);
    await check(`at ${w}x${h} the world, the crew and Start fit without touching`, inside);
  }
  await width(1400, 900);

  const swarmHere = `__fixture.swarms.setState({swarms:{w1:{workspaceId:'w1',name:'Core',rootPath:'D:/fixture/core',status:'active',messages:[],agents:[]}},rev:1});`;
    await load(clean + 'localStorage.removeItem("spale.routine-buds");' + claudeCaps + swarmHere);
  await click('Start with Snooze');
  await check('every setting of a new Bud is a tile on the desk', `document.querySelectorAll(".desk .tile").length===6`);
  await check('how the brief is used is under the brief', `document.querySelector(".d-brief").innerText.includes("Used on every run.")`);
  await check('when it next runs is in the sentence on the desk', `document.querySelector(".d-sum strong").textContent.trim().startsWith("Next run ")`);
  const looks = (selector, read) => `getComputedStyle(document.querySelector(${JSON.stringify(selector)})).${read}`;
  await click('A swarm');
  await check('and what it means is under the brief', `document.querySelector(".d-brief").innerText.includes("A stopped swarm stays off.")&&!document.querySelector(".d-brief").innerText.includes("An untrusted fopens")`);
  await click('One CLI');
  await type('[aria-label="Which CLI"]', 'aider');
  await check('a warning about the chosen CLI stays on its row', `document.querySelector(".d-set").innerText.includes("Aider does not report when it finishes")`);
  await click('Cancel');

  await load(clean + 'localStorage.removeItem("spale.routine-buds");' + named);
  await openRow('Morning sweep');
  await click('Edit');
  await click("Read yesterday's diff");
  await evaluate(`document.querySelector('[aria-label="Bricky"]').click()`); await frames();
  await check('another face leaves a suggestion taken in Edit alone', `document.querySelector("#routine-prompt").value==="Read yesterday's diff."&&document.querySelector(".bw .token[aria-current=true]").getAttribute("aria-label")==="Bricky"`);
  await click('Save Bud');
  await check('and that is the brief saved', `__fixture.shell.routines[0].prompt==="Read yesterday's diff."`);

  const brief = '(document.querySelector("#routine-prompt")?.value??null)';
  const closeAndOpen = async () => { await evaluate('__fixture.page(false)'); await frames(); await evaluate('__fixture.page(true)'); await frames(); };
  await load(clean + 'localStorage.removeItem("spale.routine-buds");');
  await click('Start with Snooze');
  await type('#routine-prompt', 'My own words.');
  await click("Read yesterday's diff");
  await check('a suggestion goes under typed words', `${brief}==="My own words.\\nRead yesterday's diff."`);
  await check('with the keyboard in the field', `document.activeElement===document.querySelector("#routine-prompt")`);
  await evaluate(`document.execCommand("undo")`); await frames();
  await check('so undo takes it back', `${brief}==="My own words."`);
  await click("Read yesterday's diff");
  await click("Read yesterday's diff");
  await check('the same one twice goes in once', `${brief}==="My own words.\\nRead yesterday's diff."`);
  await evaluate(`document.querySelector('[aria-label="Digby"]').click()`); await frames();
  await check('and a later pick leaves it all alone', `${brief}==="My own words.\\nRead yesterday's diff."`);
  await click('Cancel');
  await load(clean + 'localStorage.removeItem("spale.routine-buds");');
  await click('Start with Snooze');
  await click('Sum up new issues');
  await check('over the usual brief a suggestion replaces it', `${brief}==="Sum up new issues."`);
  await evaluate(`document.execCommand("undo")`); await frames();
  await check('and undo brings that back too', `${brief}.startsWith("Read the diff since yesterday")`);
  await click('Sum up new issues');
  await evaluate(`document.querySelector('[aria-label="Digby"]').click()`); await frames();
  await check('a suggestion is nobody\'s typing, so the brief still follows the pick', `${brief}.startsWith("Go through last night")`);

  const submit = 'document.querySelector("button[type=submit]")';
  await type('#routine-name', '');
  await check('an empty name means the one shown in its place', `document.querySelector("#routine-name").placeholder==="Digby"&&${submit}.textContent==="Create Digby"&&!${submit}.disabled`);
  await type('#routine-prompt', '   ');
  await check('an empty brief says what is missing', `${submit}.disabled&&document.querySelector(".d-sum").textContent.includes("Write what it should do first.")`);
  await type('#routine-prompt', 'Dig.');
  await check('and the reason goes with it', `!${submit}.disabled&&!document.querySelector(".d-sum").textContent.includes("Write what it should do first.")`);
  await click('Create Digby');
  await check('the name shown is the name saved', `__fixture.updates.at(-1).name==="Digby"`);

  await load(clean + 'localStorage.removeItem("spale.routine-buds");__fixture.shell.routines=[__fixture.space("a","Digby","x","claude"),__fixture.space("b","Morning sweep","x","claude")];');
  await click('New Bud');
  await evaluate(`document.querySelector('[aria-label="Digby"]').click()`); await frames();
  await type('#routine-name', '');
  await check('a name that is taken is not what stands in', `document.querySelector("#routine-name").placeholder==="Digby 2"&&${submit}.textContent==="Create Digby 2"&&!${submit}.disabled`);
  await click('Cancel');
  await openRow('Morning sweep');
  await click('Edit');
  await type('#routine-name', '');
  await check('in Edit the name it has stands in', `document.querySelector("#routine-name").placeholder==="Morning sweep"&&!${submit}.disabled`);
  await click('Save Bud');
  await check('and stays its name', `__fixture.updates.at(-1).name==="Morning sweep"`);

  await load(clean + 'localStorage.removeItem("spale.routine-buds");');
  await click('Start with Snooze');
  await type('#routine-name', 'The morning review of everything that changed overnight');
  await check('and the sentence by it keeps the whole name', `document.querySelector(".d-sum b").textContent.endsWith("changed overnight")`);

  await type('#routine-prompt', 'Typed by hand.');
  await click('Every hour');
  await evaluate(`document.querySelector('[aria-label="Specs"]').click()`); await frames();
  await closeAndOpen();
  await check('closing the page leaves the form as it was', `${brief}==="Typed by hand."&&document.querySelector("#routine-name").value.startsWith("The morning review")&&document.querySelector(".bw .token[aria-current=true]").textContent==="Specs"&&[...document.querySelectorAll(".chip")].find(b=>b.textContent==="Every hour").getAttribute("aria-pressed")==="true"&&document.querySelector(".rt-head-title").textContent==="New Bud"`);
  await closeAndOpen();
  await check('and again with nothing changed', `${brief}==="Typed by hand."`);
  await click('Cancel');
  await check('Cancel throws it away', has('Pick a job'));
  await closeAndOpen();
  await check('for good', has('Pick a job'));
  await click('Start with Snooze');
  await closeAndOpen();
  await check('a form nobody touched leaves nothing', has('Pick a job'));
  await click('Start with Snooze');
  await type('#routine-name', 'Made it');
  await click('Create Made it');
  await check('it is made', `!!${row('Made it')}`);
  await closeAndOpen();
  await check('a saved Bud leaves no form behind', `!!${row('Made it')}&&!document.querySelector("#routine-prompt")`);
  await openRow('Made it');
  await click('Edit');
  await type('#routine-prompt', 'A better brief.');
  await closeAndOpen();
  await check('an edit comes back as that edit', `${brief}==="A better brief."&&document.querySelector(".rt-form").getAttribute("aria-label")==="Edit Made it"`);
  await click('Save Bud');
  await check('and saves to that Bud', `__fixture.updates.at(-1).prompt==="A better brief."`);

  await load(clean + 'localStorage.removeItem("spale.routine-buds");');
  await width(1280);
  await check('only the Bud on screen speaks', `document.querySelectorAll(".world:not(.leaving) .w-line").length===1`);

  const job = `__fixture.connected.add("cursor");__fixture.shell.routines=[__fixture.space("j","Long job","Do it.","cursor",{cadence:{kind:"interval",seconds:900}})];`;
  const age = minutes => evaluate(`__fixture.runs.setState(s=>({runs:s.runs.map(r=>({...r,atMs:r.atMs-${minutes * 60000}}))}))`);
  const moment = async () => { await evaluate('__fixture.fire(__fixture.shell.routines[0])'); await until('__fixture.shell.routines[0].pendingRunId===null'); await frames(); };
  const tiles = n => `__fixture.terminals.getState().sessions.length===${n}`;
  await load(clean + job);
  await moment();
  await check('it opens one tile', tiles(1));
  await age(31);
  await check('past half an hour it reads as not finished', status('Long job', 'Not finished'));
  await moment();
  await check('and holds the next moment', `${tiles(1)}&&__fixture.runs.getState().runs[0].heldFor===__fixture.runs.getState().runs[1].id`);
  await age(7 * 60);
  await moment();
  await check('past six hours it lets go', tiles(2));
  await age(7 * 60);
  await moment();
  await check('a third', tiles(3));
  await check('with nothing in To review yet', `!(${group('To review', 'Long job')})`);
  await age(7 * 60);
  await moment();
  await check('there it stops', `${tiles(3)}&&${has('Skipped: 3 runs with no finish signal are waiting for you.')}`);
  await check('and asks for the owner', `${group('To review', 'Long job')}&&${status('Long job', '3 to review')}`);
  await openRow('Long job');
  await click('Mark reviewed');
  await check('one look makes room and takes the rest off To review', `!(${group('To review', 'Long job')})`);
  await moment();
  await check('so the next moment runs', tiles(4));

  const stocked = clean + shell;
  for (const name of ['dark', 'void', 'light']) {
    await width(1400, 900);
    await load(clean + 'localStorage.removeItem("spale.routine-buds");' + claudeCaps);
    await theme(name); await delay(500);
    await screenshot('first-' + name);
    await check('the first visit reads in ' + name, `getComputedStyle(document.querySelector(".world:not(.leaving) .w-name")).color==='rgb(245, 227, 166)'||!!document.querySelector(".world:not(.leaving) .w-name")`);
    await click('Start with Snooze');
    await screenshot('new-' + name);
    await load(stocked);
    await theme(name);
    await openRow('Morning sweep');
    await evaluate(fire);
    await check('a run to review in ' + name, status('Morning sweep', 'Running'));
    await evaluate(`__fixture.hook("t1","Stop",{last_assistant_message:"Found **two** things that need a second look."})`);
    await check('a result on top in ' + name, group('To review', 'Morning sweep'));
    await delay(150);
    await screenshot('buds-' + name);
  }
  await width(1280);

  assert.deepEqual(errors, []);
  console.log(passed + ' routine agent browser checks passed. Screenshots: ' + artifact);
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { try { if (call) await call('Browser.close'); } catch {} try { ws?.close(); } catch {} if (browser && !browser.killed) browser.kill(); if (server) await new Promise(r => server.close(r)); });
