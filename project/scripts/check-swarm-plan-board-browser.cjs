const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');
const repo = process.cwd();
const detailOnly = process.argv.includes('--detail-only');
const scrollOnly = process.argv.includes('--scroll-only');
const reviewOnly = process.argv.includes('--review-only');
const uiOnly = detailOnly || scrollOnly || reviewOnly;
const artifacts = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || path.join(os.tmpdir(), 'spale-sidebar-evidence'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-sidebar-chrome-'));
const nativeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-sidebar-native-'));
fs.mkdirSync(artifacts, { recursive: true });
const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Sidebar board regression</title><style>html,body{margin:0;background:var(--bg-primary);color:var(--text-primary);font-family:system-ui}#root{max-width:760px;margin:24px auto}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';
const f=window.__fixture={writes:[],actions:[],errors:[],fail:false};
const now=Date.now();const native=async(method,args=[])=>{const response=await fetch('/__native',{method:'POST',body:JSON.stringify({method,args})});if(!response.ok)throw Error(await response.text());return response.json()};
window.spalestudio={boardTasksGet:async id=>{const rows=await native('boardTasksGet',[id]);if(f.deferNext){f.deferNext=false;return new Promise(resolve=>f.resolveOld=()=>resolve(rows))}return rows},boardTaskMove:async(id,status)=>{f.writes.push({id,status});if(f.fail)return{ok:false,error:'Simulated write failure'};return native('boardTaskMove',[id,status])},boardTaskSync:(...args)=>native('boardTaskSync',args),boardTaskRemoveSource:(...args)=>native('boardTaskRemoveSource',args),swarmTaskUpdate:()=>{throw Error('A board move must not verify plan completion')}};
const{SwarmPlanBoard}=await import('/components/swarm/SwarmPlanBoard.tsx');
const{syncPlanBoard}=await import('/lib/swarm/board-mirror.ts');
const{applyPlanEvent}=await import('/lib/swarm/plan-fold.ts');
const initial={workspaceId:'w',boardProjectId:'b',boardTaskIds:{},agents:[],tasks:[{id:'t1',workspaceId:'w',goalId:'g',title:'Implement board sync',status:'open',createdAt:now,updatedAt:now,ownedFiles:[],acceptanceCriteria:[],dependsOn:[],notes:[]}]};
initial.boardTaskIds=(await syncPlanBoard(initial,'b',window.spalestudio)).map;f.cardId=initial.boardTaskIds.t1;
f.sync=async status=>{const next={...f.swarm,tasks:f.swarm.tasks.map(t=>({...t,status,updatedAt:t.updatedAt+1}))};next.boardTaskIds=(await syncPlanBoard(next,next.boardProjectId,window.spalestudio)).map;f.setSwarm(next);window.dispatchEvent(new CustomEvent('spalestudio:board-changed',{detail:next.boardProjectId}))};
f.restartNative=()=>native('__restart');
f.prepareOrdering=async()=>{
  const event=(id,type,timestamp,task)=>({id,type,timestamp,workspaceId:'ordering-browser',actorLabel:'Builder 1',task});
  const created=applyPlanEvent({goals:[],tasks:[]},event('create','task_created',100,{id:'ordered',goalId:'g',title:'Initial stamped title',status:'review'}));
  const older={...applyPlanEvent(created,event('title-a','task_updated',200,{id:'ordered',title:'Older stamped title'})),workspaceId:'ordering-browser',boardProjectId:'b',boardTaskIds:{},agents:[]};
  older.boardTaskIds=(await syncPlanBoard(older,'b',window.spalestudio)).map;
  // Capture both real folded snapshots; a retry must not fabricate a newer clock.
  const newer={...older,...applyPlanEvent(older,event('title-z','task_updated',200,{id:'ordered',title:'Newer stamped title'}))};
  f.ordering={older:JSON.parse(JSON.stringify(older)),newer:JSON.parse(JSON.stringify(newer)),cardId:older.boardTaskIds.ordered};
  f.ordering.newerSync=await syncPlanBoard(newer,'b',window.spalestudio);
  f.setSwarm(newer);
};
f.replayOlder=async()=>{
  const result=await syncPlanBoard(f.ordering.older,'b',window.spalestudio);
  const rows=await window.spalestudio.boardTasksGet('b');
  return !result.changed && result.map.ordered===f.ordering.cardId
    && rows.filter(row=>row.id===f.ordering.cardId).length===1
    && rows.find(row=>row.id===f.ordering.cardId).title==='Newer stamped title';
};
function Fixture(){const[swarm,setSwarm]=React.useState(initial);const[epoch,setEpoch]=React.useState(0);f.swarm=swarm;f.setSwarm=setSwarm;f.remount=()=>setEpoch(x=>x+1);return React.createElement(SwarmPlanBoard,{key:epoch,swarm,onFocusTask:id=>f.focused=id})};
createRoot(document.getElementById('root')).render(React.createElement(Fixture));
</script></body></html>`;
const detailHtml = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Task history regression</title><style>html,body{margin:0;background:var(--bg-primary);color:var(--text-primary);font-family:system-ui}#root{height:700px;max-width:760px;margin:auto;display:flex}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';
const f=window.__fixture={reads:[],lists:[],actions:[],delayReads:false,corrupt:false,missing:false};
const base=Date.UTC(2026,8,15,8,0,0);f.base=base;
const event=(id,type,minute,task)=>({id,type,timestamp:base+minute*60000,workspaceId:'history-ws',actorLabel:'Coordinator 1',task});
f.events=[event('create','task_created',0,{id:'history-task',goalId:'g',title:'Initial task title',status:'open',ownerAgentLabel:'Builder 1'}),
 event('move1','task_updated',1,{id:'history-task',status:'building'}),event('rename','task_updated',2,{id:'history-task',title:'Renamed task title'}),
 event('move2','task_updated',3,{id:'history-task',status:'review'}),event('owner','task_updated',4,{id:'history-task',ownerAgentLabel:'Reviewer 1'}),
 {id:'note-event',type:'task_note_added',timestamp:base+5*60000+1,workspaceId:'history-ws',actorLabel:'Reviewer 1',taskId:'history-task',note:{id:'note',agentLabel:'Reviewer 1',timestamp:base+5*60000,text:'Reviewed the recorded changes.'}}];
f.files=()=>Object.fromEntries([...f.events].reverse().concat(f.events[1],Array.from({length:70},(_,i)=>event('other-'+i,'task_updated',1,{id:'other-task',title:'Other'})),f.corrupt?[{id:'bad',type:'task_updated',task:{id:'history-task',title:'No timestamp must never become now'}}]:[]).map((e,i)=>['event-'+i+'.json',JSON.stringify(e)]));
window.spalestudio={boardTasksGet:async()=>f.cards||[{id:'history-card',projectId:'b',title:f.swarm.tasks[0].title,status:'review',sortOrder:0}],
 swarmListDir:async dir=>{f.lists.push(dir);return f.missing?[]:Object.keys(f.files()).map(name=>({name,isDirectory:false}))},
 swarmReadFiles:async paths=>{f.reads.push(paths);const values=paths.map(p=>f.files()[p.split(/[\\\\/]/).pop()]??null);if(f.delayReads)return new Promise(resolve=>f.releaseRead=()=>resolve(values));return values;}};
const{applyPlanEvents}=await import('/lib/swarm/plan-fold.ts');
const{SwarmPlanPane}=await import('/components/swarm/SwarmPlanPane.tsx');
f.fold=()=>applyPlanEvents({goals:[],tasks:[]},f.events).tasks;
const initial={workspaceId:'history-ws',rootPath:'C:/fixture/project',boardProjectId:'b',boardTaskIds:{'history-task':'history-card'},agents:[],goals:[],tasks:f.fold(),planEventIds:f.events.map(e=>e.id)};
function Fixture(){const[swarm,setSwarm]=React.useState(initial);f.swarm=swarm;f.setSwarm=setSwarm;return React.createElement(SwarmPlanPane,{swarm,onSelectAgent:()=>{}})};
f.root=createRoot(document.getElementById('root'));f.root.render(React.createElement(Fixture));
f.populateBoard=(count=120)=>{
 const statuses=['open','building','review','done'];const lanes=['todo','doing','review','done'];
 const tasks=Array.from({length:count},(_,i)=>({...initial.tasks[0],id:'scroll-task-'+i,title:'Card '+String(i).padStart(3,'0')+' with a readable task title',status:statuses[i%4],notes:[]}));
 f.cards=tasks.map((t,i)=>({id:'scroll-card-'+i,projectId:'b',title:t.title,status:lanes[i%4],sortOrder:i}));
 f.setSwarm(s=>({...s,tasks,boardTaskIds:Object.fromEntries(tasks.map((t,i)=>[t.id,f.cards[i].id]))}));
};
</script></body></html>`;
const candidates = process.platform === 'win32' ? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'] : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(fs.existsSync);
if (!chrome) throw Error('Set CHROME_PATH to an installed Chromium executable.');
let server, browser, client, nativeProcess, nativeExecutable;
let nativeSequence = 0; const nativePending = new Map();
let nativeQueue = Promise.resolve();
const evidence = { scope: 'Real SwarmPlanBoard, applyPlanEvent, syncPlanBoard, production main.rs board dispatch arms and board.rs transactions; isolated SQLite with native process restart and captured same-time snapshot replay. Test transport/profile lookup replaces Tauri. Chromium mouse drag and keyboard input.', checks: [], errors: [] };
if (uiOnly) evidence.scope = 'Real SwarmPlanPane/TaskDetailDialog, SwarmPlanBoard, event parser, task history derivation and styles in isolated Chromium. Filesystem/board IO and controller mocked; no native build or app restart.';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function prepareNative() {
  fs.writeFileSync(path.join(artifacts, 'native-runtime.log'), '');
  const shell = fs.readFileSync(path.join(repo, 'src-tauri/src/main.rs'), 'utf8');
  const methods = ['boardTasksGet', 'boardTaskMove', 'boardTaskSync', 'boardTaskRemoveSource'];
  const arms = methods.map(method => { const arm = shell.split('\n').find(line => line.trim().startsWith('"' + method + '" =>')); assert.ok(arm, 'Native dispatch missing: ' + method); return arm; }).join('\n');
  const data = fs.readFileSync(path.join(repo, 'src-tauri/src/data.rs'), 'utf8');
  const scope = data.match(/pub const UID_SCOPE:[^\n]+/)[0];
  const qualified = data.match(/pub fn uid_scope_for\([^]*?\n\}/)[0];
  fs.mkdirSync(path.join(nativeDir, 'src'));
  fs.writeFileSync(path.join(nativeDir, 'Cargo.toml'), '[package]\nname="spale-sidebar-native-check"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nrusqlite={version="=0.40.2",features=["bundled"]}\nserde_json="1"\ngetrandom="=0.4.3"\nicu_normalizer={version="=2.3.0",default-features=false,features=["compiled_data"]}\n');
  fs.writeFileSync(path.join(nativeDir, 'src/main.rs'), `#![allow(dead_code,non_snake_case)]
use serde_json::{json,Value}; use std::io::{BufRead,Write};
#[path=${JSON.stringify(path.join(repo, 'src-tauri/src/board.rs').replaceAll('\\', '/'))}] mod board;
#[path=${JSON.stringify(path.join(repo, 'src-tauri/src/entity_names.rs').replaceAll('\\', '/'))}] mod entity_names;
fn logline(msg:&str){eprintln!("{msg}");}
mod core {
 pub fn db_open()->Option<rusqlite::Connection>{rusqlite::Connection::open(std::env::var("SPALE_BOARD_FIXTURE_DB").unwrap()).ok()}
 pub fn db_write<T>(f:impl FnOnce(&rusqlite::Connection)->rusqlite::Result<T>)->Option<T>{let c=db_open()?;f(&c).map_err(|e|eprintln!("{e}")).ok()}
 pub fn now_iso()->String{db_open().unwrap().query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')",[],|r|r.get(0)).unwrap()}
 pub fn now_ms()->i64{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64}
}
mod data {pub fn read_uid()->i64{-1} pub fn write_uid()->i64{0} ${scope} ${qualified}}
mod project {
 pub struct BoardIdentity{pub key:String,pub root:String,pub project_ids:Vec<String>}
 pub fn current()->Option<String>{None}
 pub fn board_identity(_: &str)->Result<BoardIdentity,String>{Err("Project resolution outside sidebar fixture".into())}
}
fn main(){
 core::db_open().unwrap().execute_batch("CREATE TABLE IF NOT EXISTS board_projects(id TEXT PRIMARY KEY,user_id INTEGER,name TEXT,created_at TEXT,spv_project_id TEXT,last_opened_at TEXT);
 CREATE TABLE IF NOT EXISTS board_tasks(id TEXT PRIMARY KEY,user_id INTEGER,project_id TEXT,title TEXT,status TEXT,sort_order INTEGER,created_at TEXT,updated_at TEXT);
 INSERT OR IGNORE INTO board_projects(id,user_id,name,created_at,spv_project_id) VALUES('b',0,'Board','',NULL),('other',0,'Other','',NULL),('layout',0,'Layout','',NULL);
 INSERT OR IGNORE INTO board_tasks(id,user_id,project_id,title,status,sort_order,created_at,updated_at) VALUES('other-card',0,'other','Other project card','todo',0,'','');").unwrap();
 for line in std::io::stdin().lock().lines(){let request:Value=serde_json::from_str(&line.unwrap()).unwrap();let args=request["args"].as_array().unwrap();let null=Value::Null;
 let S=|i:usize|args.get(i).and_then(Value::as_str).unwrap_or("");let A=|i:usize|args.get(i).unwrap_or(&null);
 let result=match request["method"].as_str().unwrap(){${arms}\n _=>panic!("Unsupported fixture method")};
 println!("{}",json!({"id":request["id"],"result":result}));std::io::stdout().flush().unwrap();}
}`);
  const target = path.join(artifacts, 'native-build');
  const build = await promisify(execFile)('cargo', ['build', '--offline', '--manifest-path', path.join(nativeDir, 'Cargo.toml'), '--target-dir', target, '-j', '1'], { windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
  fs.writeFileSync(path.join(artifacts, 'native-build.log'), build.stdout + build.stderr);
  nativeExecutable = path.join(target, 'debug', 'spale-sidebar-native-check' + (process.platform === 'win32' ? '.exe' : ''));
  startNative();
}
function startNative() {
  nativeProcess = spawn(nativeExecutable, [], { windowsHide: true, env: { ...process.env, SPALE_BOARD_FIXTURE_DB: path.join(nativeDir, 'board.sqlite') }, stdio: ['pipe', 'pipe', 'pipe'] });
  nativeProcess.stderr.on('data', data => fs.appendFileSync(path.join(artifacts, 'native-runtime.log'), data));
  createInterface({ input: nativeProcess.stdout }).on('line', line => { const response = JSON.parse(line); const pending = nativePending.get(response.id); if (pending) { nativePending.delete(response.id); clearTimeout(pending.timer); pending.resolve(response.result); } });
  nativeProcess.on('error', rejectNative);
  nativeProcess.on('exit', () => rejectNative(Error('Native fixture exited')));
}
function rejectNative(error) { for (const pending of nativePending.values()) { clearTimeout(pending.timer); pending.reject(error); } nativePending.clear(); }
async function stopNative() { if (nativeProcess && nativeProcess.exitCode === null) { const ended = new Promise(resolve => nativeProcess.once('exit', resolve)); nativeProcess.stdin.end(); await Promise.race([ended, delay(3000)]); if (nativeProcess.exitCode === null) { nativeProcess.kill(); await ended; } } }
async function nativeCall(request) {
  if (request.method === '__restart') { assert.equal(nativePending.size, 0); await stopNative(); startNative(); return { ok: true }; }
  return new Promise((resolve, reject) => { const id = ++nativeSequence; const timer = setTimeout(() => { nativePending.delete(id); reject(Error('Native fixture timeout')); }, 10000); nativePending.set(id, { resolve, reject, timer }); nativeProcess.stdin.write(JSON.stringify({ ...request, id }) + '\n'); });
}
function queuedNative(request) { const result = nativeQueue.then(() => nativeCall(request)); nativeQueue = result.catch(() => {}); return result; }
async function connect(url) {
  const ws = new WebSocket(url); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0; const pending = new Map(); const drags = [];
  ws.onmessage = event => { const result = JSON.parse(event.data); if (result.id) { const call = pending.get(result.id); if (!call) return; pending.delete(result.id); clearTimeout(call.timer); result.error ? call.reject(Error(result.error.message)) : call.resolve(result.result); }
    else if (result.method === 'Runtime.exceptionThrown') evidence.errors.push(result.params.exceptionDetails);
    else if (result.method === 'Input.dragIntercepted') drags.push(result.params.data); };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; };
  return { call, evaluate, drags, close: () => ws.close() };
}
async function until(expression) { for (let n = 0; n < 100; n++) { if (await client.evaluate('Boolean(' + expression + ')')) return; await delay(40); } throw Error('Timed out: ' + expression); }
function check(name, result) { assert.ok(result, name); evidence.checks.push(name); console.log('PASS ' + name); }
async function shot(name) { const result = await client.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(artifacts, name), Buffer.from(result.data, 'base64')); }
async function key(key, code) { await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, ...(key === 'Enter' ? { text: '\r' } : {}), windowsVirtualKeyCode: code }); await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code }); }
async function taskHistoryChecks() {
  await client.call('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
  await client.call('Emulation.setLocaleOverride', { locale: 'en-US' });
  check('closed dialog does not read the event log', await client.evaluate('__fixture.reads.length===0 && __fixture.lists.length===0'));
  const open = async () => {
    await client.evaluate("document.querySelector('.sspb-card').focus()");
    await key('Enter', 13);
    await until("document.querySelector('.ssg-detail[open] [aria-label=\"Change history\"][aria-busy=false]')");
  };
  await open();
  const history = await client.evaluate(`({created:document.querySelector('[data-task-created] time').dateTime,
    last:document.querySelector('[data-task-last-changed] time').dateTime,
    local:document.querySelector('[data-task-created] time').textContent,
    rows:[...document.querySelectorAll('[data-task-change]')].map(e=>[e.dataset.taskChange,e.querySelector('time').dateTime,e.querySelector('p').textContent])})`);
  check('Created and Last changed use the saved absolute timestamps', history.created === '2026-09-15T08:00:00.000Z' && history.last === '2026-09-15T08:05:00.001Z');
  check('timestamp text includes the local calendar date and seconds', /2026/.test(history.local) && /08:00:00/.test(history.local));
  check('two lane moves and one rename keep their recorded order and times', JSON.stringify(history.rows.filter(row => ['lane', 'title'].includes(row[0]))) === JSON.stringify([
    ['lane', '2026-09-15T08:01:00.000Z', 'Lane: To do → In progress'],
    ['title', '2026-09-15T08:02:00.000Z', 'Renamed: “Initial task title” → “Renamed task title”'],
    ['lane', '2026-09-15T08:03:00.000Z', 'Lane: In progress → In review'],
  ]));
  check('duplicate event and resident note are each shown once', history.rows.length === 6 && history.rows.filter(row => row[0] === 'note').length === 1);
  check('Last changed identifies the note and owner history identifies both people', await client.evaluate("document.querySelector('[data-task-last-changed]').textContent.includes('Note added by Reviewer 1') && document.querySelector('[data-task-change=owner]').textContent.includes('Owner: Builder 1 → Reviewer 1')"));
  check('newest note keeps its label when the event is stamped one millisecond later', await client.evaluate("document.querySelector('[data-task-change=note] time').dateTime==='2026-09-15T08:05:00.001Z' && !document.querySelector('[data-task-last-changed]').textContent.includes('change details unavailable')"));
  check('history reads are batched and isolated to this swarm event directory', await client.evaluate("__fixture.reads.length===2 && __fixture.reads.every(paths=>paths.length<=64 && paths.every(path=>path.includes('\\\\plan\\\\events\\\\')))"));
  await shot('task-history-dark.png');
  for (const theme of ['graphite', 'light']) {
    await client.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 780, deviceScaleFactor: 1, mobile: false });
    await client.evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)};new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    check('history fits the phone width in ' + theme, await client.evaluate(`(()=>{const d=document.querySelector('.ssg-detail'),b=d.querySelector('.ssg-detail-body'),r=d.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && b.scrollWidth<=b.clientWidth+1})()`));
    check('timestamp contrast remains readable in ' + theme, await client.evaluate(`(()=>{
      const rgb=value=>value.match(/[0-9.]+/g).slice(0,3).map(Number);
      const lum=value=>rgb(value).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
      const ink=lum(getComputedStyle(document.querySelector('[data-task-created] time')).color),paper=lum(getComputedStyle(document.querySelector('.ssg-detail')).backgroundColor);
      return (Math.max(ink,paper)+.05)/(Math.min(ink,paper)+.05)>=4.5;
    })()`));
    await shot('task-history-phone-' + theme + '.png');
  }
  const pure = await client.evaluate(`(async()=>{
    const {taskChangeHistory}=await import('/lib/swarm/plan-diff.ts');const f=__fixture,t=f.swarm.tasks[0];
    const e=(id,minute,task)=>({id,type:'task_updated',workspaceId:t.workspaceId,timestamp:f.base+minute*60000,task:{id:t.id,...task}});
    const seeded={...f.events[0],task:{...f.events[0].task,status:undefined}};
    const result=taskChangeHistory(t,[e('same-z',2,{title:'Z title'}),e('blocked',3,{status:'blocked'}),seeded,e('plan',1,{status:'planning'}),e('same-a',2,{title:'A title'}),e('build',2,{status:'building'})]);
    const unknown=taskChangeHistory({...t,createdAt:NaN,updatedAt:NaN,completedAt:NaN,notes:[]},[]);
    const noOp=taskChangeHistory(t,[...f.events,e('same-status',3,{status:'review'})]);
    const missingBaseline=taskChangeHistory(t,[e('first-title',2,{title:'Only known title'})]);
    const noteEvent=f.events.find(e=>e.type==='task_note_added');
    const laterNote=taskChangeHistory(t,[...f.events.filter(e=>e!==noteEvent),{...noteEvent,note:{...noteEvent.note,timestamp:noteEvent.timestamp+1}}]);
    return{planning:result.entries.some(x=>x.kind==='lane'&&x.text==='Lane: To do → In progress'),
      blocked:result.entries.some(x=>x.kind==='status'&&x.text==='Status: building → blocked'),
      tied:result.entries.filter(x=>x.kind==='title').map(x=>x.text),
      unknown:unknown.createdAt===undefined && unknown.lastChangedAt===undefined,
      noOp:noOp.entries.filter(x=>x.kind==='lane').length===2,
      partial:!missingBaseline.hasCreation&&missingBaseline.entries.some(x=>x.text.includes('earlier title unavailable')),
      laterNote:laterNote.lastChangedAt===noteEvent.timestamp+1&&laterNote.lastChange==='Note added by Reviewer 1'};
  })()`);
  check('planning and blocked follow the existing board lane mapping', pure.planning && pure.blocked);
  check('equal-time title events use deterministic event-id order', pure.tied.length === 2 && pure.tied[1] === 'Renamed: “A title” → “Z title”');
  check('unknown timestamps and missing baselines stay unknown', pure.unknown && pure.partial);
  check('a note timestamp later than its event is preserved', pure.laterNote);
  check('same-status replay adds no lane move', pure.noOp);
  await client.evaluate(`(()=>{const f=__fixture;f.events.push({id:'live-title',type:'task_updated',timestamp:f.base+360000,workspaceId:'history-ws',actorLabel:'Coordinator 1',task:{id:'history-task',title:'Title changed while open'}});f.setSwarm(s=>({...s,tasks:f.fold(),planEventIds:f.events.map(e=>e.id)}))})()`);
  await until("document.querySelector('[data-task-last-changed]').textContent.includes('Title changed while open') && document.querySelector('[aria-label=\"Change history\"]').getAttribute('aria-busy')==='false'");
  check('an open dialog refreshes Last changed from the new title event', await client.evaluate("document.querySelector('[data-task-last-changed] time').dateTime==='2026-09-15T08:06:00.000Z' && document.querySelectorAll('[data-task-change=title]').length===2"));
  await key('Escape', 27);
  check('Escape returns keyboard focus to the board card', await client.evaluate("!document.querySelector('.ssg-detail') && document.activeElement===document.querySelector('.sspb-card')"));
  await client.call('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Shanghai' });
  await client.evaluate('__fixture.corrupt=true');
  await open();
  check('local timezone changes presentation without changing the recorded instant', await client.evaluate("document.querySelector('[data-task-created] time').dateTime==='2026-09-15T08:00:00.000Z' && /04:00:00/.test(document.querySelector('[data-task-created] time').textContent)"));
  check('an event without a timestamp never becomes a render-time change', await client.evaluate("document.querySelector('.ssg-detail').textContent.includes('Part of this history is missing') && !document.querySelector('.ssg-detail').textContent.includes('No timestamp must never become now') && document.querySelector('[data-task-last-changed] time').dateTime==='2026-09-15T08:06:00.000Z'"));
  await key('Escape', 27);
  await client.evaluate('__fixture.missing=true');
  await open();
  check('missing event files retain snapshot times and notes without inventing moves', await client.evaluate("document.querySelector('[data-task-created] time').dateTime==='2026-09-15T08:00:00.000Z' && document.querySelector('[data-task-last-changed]').textContent.includes('change details unavailable') && document.querySelector('.ssg-detail').textContent.includes('Part of this history is missing') && document.querySelectorAll('[data-task-change=lane],[data-task-change=title]').length===0 && document.querySelectorAll('[data-task-change=note]').length===1"));
  await key('Escape', 27);
  await client.evaluate('__fixture.missing=false;__fixture.delayReads=true;__fixture.reads=[];document.querySelector(".sspb-card").click()');
  await until('__fixture.releaseRead');
  await key('Escape', 27);
  await client.evaluate('__fixture.delayReads=false;__fixture.releaseRead();new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  check('closing during a read cancels the remaining batches and never reopens the dialog', await client.evaluate("__fixture.reads.length===1 && !document.querySelector('.ssg-detail')"));
  check('no browser runtime errors', evidence.errors.length === 0);
}
async function laneScrollChecks() {
  await client.evaluate("document.documentElement.style.overflow='hidden';document.body.style.overflow='hidden';__fixture.populateBoard()");
  await until("document.querySelectorAll('.sspb [data-card-id]').length===120");
  const measure = () => client.evaluate(`(()=>{
    const lanes=document.querySelector('.sspb-lanes'),pane=document.querySelector('.ssd-pane'),r=lanes.getBoundingClientRect(),p=pane.getBoundingClientRect();
    const heads=[...document.querySelectorAll('.sspb-lane-head')].map(e=>e.getBoundingClientRect());
    // Review metadata makes lanes different heights. The last visual card
    // belongs to the deepest lane, not necessarily the final task in the array.
    const last=[...document.querySelectorAll('.sspb-lane > [data-card-id]:last-child')]
      .map(e=>e.getBoundingClientRect()).sort((a,b)=>b.bottom-a.bottom)[0];
    return{top:lanes.scrollTop,max:lanes.scrollHeight-lanes.clientHeight,height:lanes.clientHeight,
      paneTop:pane.scrollTop,paneMax:pane.scrollHeight-pane.clientHeight,
      rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom},pane:{top:p.top,bottom:p.bottom},
      heads:heads.map(h=>({top:h.top,bottom:h.bottom})),last:{top:last.top,bottom:last.bottom},
      scrollbar:getComputedStyle(lanes,'::-webkit-scrollbar').width,overflow:getComputedStyle(lanes).overflowY,
      documentOverflow:document.documentElement.scrollWidth>innerWidth};
  })()`);
  const settle = () => client.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const settleScroll = () => client.evaluate(`new Promise(resolve=>{
    const e=document.querySelector('.sspb-lanes');let top=e.scrollTop,changed=performance.now();
    const frame=()=>{if(e.scrollTop!==top){top=e.scrollTop;changed=performance.now()}if(performance.now()-changed>=120)resolve();else requestAnimationFrame(frame)};requestAnimationFrame(frame);
  })`);
  const wheel = async deltaY => {
    const m=await measure();
    await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:m.rect.left+12,y:m.rect.top+8,deltaX:0,deltaY});
  };
  const scrollbarDrag = async down => {
    const m=await measure();const x=m.rect.right-3;
    const start=down?m.rect.top+10:m.rect.bottom-10;const end=down?m.rect.bottom-2:m.rect.top+2;
    await client.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:start});
    await client.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y:start,button:'left',buttons:1,clickCount:1});
    await client.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:end,button:'left',buttons:1});
    await client.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y:end,button:'left',buttons:0,clickCount:1});
  };
  for (const [width,height] of [[760,800],[520,500],[320,500],[760,220],[320,180]]) {
    const label=width+'x'+height;
    await client.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await client.evaluate(`document.getElementById('root').style.height='${height}px';document.querySelector('.ssd-pane').scrollTop=0;document.querySelector('.sspb-lanes').scrollTop=0`);
    await settle();
    let m=await measure();
    check('lane area has bounded vertical overflow at '+label,m.max>0&&m.height>32&&m.height<height&&['auto','scroll'].includes(m.overflow));
    await client.evaluate("document.querySelector('.sspb-lanes').focus();document.querySelector('.sspb-lanes').scrollIntoView({block:'nearest'})");
    await settle();
    m=await measure();
    check('lane viewport and scrollbar stay inside the pane at '+label,m.rect.left>=0&&m.rect.right<=width&&m.rect.top>=m.pane.top&&m.rect.bottom<=m.pane.bottom+1&&parseFloat(m.scrollbar)>=7&&!m.documentOverflow);
    await wheel(10000);
    await until("(()=>{const e=document.querySelector('.sspb-lanes');return e.scrollTop>=e.scrollHeight-e.clientHeight-1})()");
    m=await measure();
    (evidence.scrollMeasurements ??= []).push({label,stage:'last-card',...m});
    check('mouse wheel reaches the last card at '+label,m.top>=m.max-1&&m.last.bottom<=m.rect.bottom+1&&m.last.bottom>m.rect.top);
    check('every lane title remains readable at the last card at '+label,m.heads.every(h=>h.top>=m.rect.top-1&&h.bottom<=m.rect.bottom+1));
    await shot('last-card-'+label+'.png');
    await wheel(-10000);
    await until("document.querySelector('.sspb-lanes').scrollTop===0");
    check('mouse wheel returns to the first cards at '+label,(await measure()).top===0);
    await client.evaluate("document.querySelector('.sspb-lanes').focus({preventScroll:true})");
    await key('End',35);
    await until("(()=>{const e=document.querySelector('.sspb-lanes');return e.scrollTop>=e.scrollHeight-e.clientHeight-1})()");
    check('keyboard End reaches the last card at '+label,(await measure()).top>0);
    await key('Home',36);
    await until("document.querySelector('.sspb-lanes').scrollTop===0");
    await settleScroll();
    await key('PageDown',34);
    await until("document.querySelector('.sspb-lanes').scrollTop>0");
    check('keyboard PageDown scrolls the lane viewport at '+label,(await measure()).top>0);
    await key('Home',36);
    await until("document.querySelector('.sspb-lanes').scrollTop===0");
    await settleScroll();
    check('keyboard Home returns to the first cards at '+label,(await measure()).top===0);
    await scrollbarDrag(true);
    await until("(()=>{const e=document.querySelector('.sspb-lanes');return e.scrollTop>=e.scrollHeight-e.clientHeight-1})()");
    check('dragging the visible scrollbar reaches the last card at '+label,(await measure()).top>0);
    await scrollbarDrag(false);
    await until("document.querySelector('.sspb-lanes').scrollTop===0");
    check('dragging the scrollbar back reaches the first cards at '+label,(await measure()).top===0);
    m=await measure();
    if(m.paneMax>m.paneTop+10) {
      await client.evaluate("(()=>{const e=document.querySelector('.sspb-lanes');e.scrollTop=e.scrollHeight})()");
      await settleScroll();
      const before=(await measure()).paneTop;
      await wheel(240);
      await until(`document.querySelector('.ssd-pane').scrollTop>${before}`);
      check('wheel at the board boundary continues through the short pane at '+label,(await measure()).paneTop>before);
    }
    for (const lane of ['todo','doing','review','done']) {
      await client.evaluate(`document.querySelector('[data-lane="${lane}"] > [data-card-id]:last-child').scrollIntoView({block:'end'})`);
      await settleScroll();
      check('last card in '+lane+' remains reachable with unequal lane heights at '+label,await client.evaluate(`(()=>{
        const card=document.querySelector('[data-lane="${lane}"] > [data-card-id]:last-child').getBoundingClientRect();
        const view=document.querySelector('.sspb-lanes').getBoundingClientRect();return card.bottom<=view.bottom+1&&card.bottom>view.top;
      })()`));
    }
  }
  check('paging keys on a Move select keep their native behavior',await client.evaluate(`(()=>{
    const lanes=document.querySelector('.sspb-lanes'),select=lanes.querySelector('select'),before=lanes.scrollTop;
    const e=new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true});select.dispatchEvent(e);return !e.defaultPrevented&&lanes.scrollTop===before;
  })()`));
  check('zoom, horizontal and modified wheel input are not intercepted',await client.evaluate(`(()=>{
    const lanes=document.querySelector('.sspb-lanes'),pane=document.querySelector('.ssd-pane');lanes.scrollTop=lanes.scrollHeight;pane.scrollTop=0;
    return [{deltaY:120,ctrlKey:true},{deltaY:120,shiftKey:true},{deltaX:120}].every(options=>{
      const e=new WheelEvent('wheel',{...options,bubbles:true,cancelable:true});lanes.dispatchEvent(e);return !e.defaultPrevented&&pane.scrollTop===0;
    });
  })()`));
  await client.evaluate('__fixture.populateBoard(0)');
  await until("document.querySelector('.sspb').textContent.includes('No cards yet')");
  check('empty board has no unusable lane viewport',await client.evaluate("!document.querySelector('.sspb-lanes')"));
  check('no browser runtime errors',evidence.errors.length===0);
}
async function reviewEventChecks() {
  const ts = require('typescript'), vm = require('node:vm');
  const load = file => {
    const exports = {};
    const code = ts.transpileModule(fs.readFileSync(path.join(repo, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const siblings = name => load(path.join(path.dirname(file), name + '.ts'));
    vm.runInNewContext(code, { exports, require: siblings, console, Date, Set, Map }, { filename: file });
    return exports;
  };
  const fold = load('src/renderer/lib/swarm/plan-fold.ts');
  fs.rmSync(path.join(artifacts, 'review-cli'), { recursive: true, force: true });
  const bin = path.join(artifacts, 'review-cli', 'bin'); fs.mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'sp-swarm.cjs'); fs.writeFileSync(script, load('src/renderer/lib/swarm/scripts.ts').swarmScript());
  const run = async (args, expected = 0) => {
    let stdout = '', stderr = '', code = 0;
    try { ({ stdout, stderr } = await promisify(execFile)(process.execPath, [script, ...args], { env: { ...process.env, SWARM_AGENT_NAME: 'Scout 1' }, windowsHide: true })); }
    catch (error) { stdout = error.stdout || ''; stderr = error.stderr || ''; code = error.code; }
    (evidence.cli ??= []).push({ args, code, stdout, stderr });
    assert.equal(code, expected, stderr || args.join(' ')); return stdout;
  };
  const getTask = async () => JSON.parse(await run(['task', 'list', '--json']))[0];
  await run(['task', 'create', '--id', 'review-task', '--title', 'Review lifecycle fixture', '--owner', 'Builder 1', '--status', 'review']);
  check('legacy review lane does not assign its implementation author as reviewer', !(await getTask()).review);
  await run(['task', 'review', '--id', 'review-task', '--state', 'active'], 1);
  await run(['task', 'review', '--id', 'review-task', '--reviewer', 'Scout 1']);
  let task = await getTask();
  check('CLI assignment records a queued cross-review without changing author', task.review.state === 'queued' && task.review.reviewerAgentLabel === 'Scout 1' && task.ownerAgentLabel === 'Builder 1');
  await run(['task', 'review', '--id', 'review-task', '--state', 'active']);
  task = await getTask();
  check('CLI start records a durable start time', task.review.state === 'active' && task.review.startedAt >= task.review.assignedAt);
  await run(['task', 'review', '--id', 'review-task', '--state', 'returned']);
  task = await getTask();
  check('CLI result retains reviewer and start independently of task status', task.review.state === 'returned' && task.review.completedAt >= task.review.startedAt && task.status === 'review');
  await run(['task', 'review', '--id', 'review-task', '--reviewer', 'Verifier 1']);
  task = await getTask();
  check('review reassignment resets prior start and result', task.review.state === 'queued' && task.review.reviewerAgentLabel === 'Verifier 1' && task.review.startedAt === undefined && task.review.completedAt === undefined && task.ownerAgentLabel === 'Builder 1');
  await run(['task', 'review', '--id', 'review-task', '--state', 'active']);
  await run(['task', 'review', '--id', 'review-task', '--state', 'approved']);
  task = await getTask();
  check('approved review is durable without automatically completing the task', task.review.state === 'approved' && task.review.completedAt >= task.review.startedAt && task.status === 'review');
  const previousStart = task.review.startedAt;
  await run(['task', 'review', '--id', 'review-task', '--state', 'active']);
  task = await getTask();
  check('starting another round clears the previous result and records a new start', task.review.state === 'active' && task.review.startedAt > previousStart && task.review.completedAt === undefined);
  await run(['task', 'review', '--id', 'review-task', '--state', 'unavailable']);
  check('unavailable reviewer can be recorded explicitly', (await getTask()).review.state === 'unavailable');
  await run(['task', 'review', '--id', 'review-task', '--state', 'unassigned']);
  await run(['task', 'update', '--id', 'review-task', '--note', 'Reviewer 1 is actively reviewing and approved this task.']);
  task = await getTask();
  check('clearing assignment survives CLI reload and prose cannot recreate it', task.review === null && task.ownerAgentLabel === 'Builder 1');
  await run(['task', 'review', '--id', 'review-task', '--reviewer', 'Scout 1', '--state', 'invented'], 1);
  const eventsDir = path.join(bin, '..', 'plan', 'events');
  const raw = fs.readdirSync(eventsDir).map(name => JSON.parse(fs.readFileSync(path.join(eventsDir, name), 'utf8'))).sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  const events = raw.map(event => fold.parsePlanEvent(event, 'review-ws'));
  let state = fold.applyPlanEvents({ goals: [], tasks: [] }, events);
  check('renderer fold matches generated CLI review and author', state.tasks[0].review === task.review && state.tasks[0].ownerAgentLabel === task.ownerAgentLabel);
  const reverse = fold.applyPlanEvents({ goals: [], tasks: [] }, [...events].reverse());
  check('out-of-order replay preserves explicit unassignment', reverse.tasks[0].review === null);
  state = JSON.parse(JSON.stringify(state));
  const replay = fold.applyPlanEvents(state, [...events, ...events].reverse());
  check('snapshot resume and duplicate older files cannot resurrect a cleared reviewer', replay.tasks[0].review === null && replay.tasks[0].ownerAgentLabel === 'Builder 1');
  const activeRaw = raw.find(event => event.task?.review?.state === 'active');
  const active = fold.parsePlanEvent(activeRaw, 'review-ws');
  const approvedRaw = raw.find(event => event.task?.review?.state === 'approved');
  const approved = fold.parsePlanEvent({ ...approvedRaw, timestamp: active.timestamp, id: 'zz-review' }, 'review-ws');
  const tied = fold.applyPlanEvents({ goals: [], tasks: [] }, [approved, active]).tasks[0];
  check('equal-time review events resolve by event id without mixing reviewers', tied.review.state === 'approved' && tied.review.reviewerAgentLabel === 'Verifier 1');
  const bad = { ...activeRaw, id: 'invalid-review', timestamp: approved.timestamp + 99999, task: { id: task.id, review: { ...activeRaw.task.review, startedAt: undefined } } };
  const invalid = fold.parsePlanEvent(bad, 'review-ws');
  check('an active claim without a recorded start is ignored', invalid.task.review === undefined && fold.applyPlanEvent({ goals: [], tasks: [tied] }, invalid).tasks[0].review.state === 'approved');
  fs.writeFileSync(path.join(eventsDir, 'invalid.json'), JSON.stringify(bad));
  check('CLI parser also ignores an invalid active claim', (await getTask()).review === null);
  const roster = { status: 'active', agents: [{ label: 'Scout 1', status: 'running', sessionId: 'scout-live', role: 'scout' }] };
  const reviewTask = { ...task, review: activeRaw.task.review };
  check('an explicit start plus running reviewer shows active', fold.taskReviewSummary(reviewTask, roster).state === 'active');
  check('generic running status cannot activate a queued review', fold.taskReviewSummary({ ...reviewTask, review: { ...reviewTask.review, state: 'queued' } }, roster).state === 'queued');
  check('idle parked and closed swarm cannot imply active review',
    fold.taskReviewSummary(reviewTask, { ...roster, agents: [{ ...roster.agents[0], status: 'idle' }] }).state === 'queued'
    && fold.taskReviewSummary(reviewTask, { ...roster, agents: [{ ...roster.agents[0], scheduling: 'parked' }] }).state === 'queued'
    && fold.taskReviewSummary(reviewTask, { ...roster, status: 'completed' }).state === 'queued');
  check('missing or failed reviewers are unavailable', fold.taskReviewSummary(reviewTask, { ...roster, agents: [] }).state === 'unavailable'
    && fold.taskReviewSummary(reviewTask, { ...roster, agents: [{ ...roster.agents[0], status: 'error' }] }).state === 'unavailable');
}

async function reviewerUiChecks() {
  await client.evaluate(`(()=>{
    const f=__fixture,t=f.swarm.tasks[0];
    const names=['Unassigned review','Queued cross-review','Active cross-review','Returned review','Approved review','Unavailable review','Idle review'];
    const states=[null,'queued','active','returned','approved','unavailable','active'];
    f.cards=names.map((title,i)=>({id:'review-card-'+i,projectId:'b',title,status:'review',sortOrder:i}));
    const agents=[{id:'b',label:'Builder 1',role:'builder',status:'running',sessionId:'builder-live'},
      {id:'s',label:'Scout 1',role:'scout',status:'running',sessionId:'scout-live'},
      {id:'v',label:'Verifier 1',role:'verifier',status:'running',sessionId:'verifier-live'},
      {id:'r',label:'Reviewer 1',role:'reviewer',status:'error',sessionId:'failed'},
      {id:'i',label:'Idle reviewer',role:'reviewer',status:'idle',sessionId:'idle-live'}];
    const tasks=names.map((title,i)=>({...t,id:'review-task-'+i,title,ownerAgentLabel:'Builder 1',status:'review',notes:[],review:!states[i]?null:{
      reviewerAgentLabel:i===5?'Reviewer 1':i===6?'Idle reviewer':i===2?'Verifier 1':'Scout 1',state:states[i],
      assignedAt:f.base,startedAt:states[i]==='queued'?undefined:f.base+60000,completedAt:['approved','returned'].includes(states[i])?f.base+120000:undefined,
      updatedAt:f.base+120000,updatedBy:'Coordinator 1'}}));
    f.setSwarm(s=>({...s,status:'active',agents,tasks,boardTaskIds:Object.fromEntries(tasks.map((t,i)=>[t.id,f.cards[i].id]))}));
  })()`);
  await until("document.querySelectorAll('.sspb-card-review').length===7");
  await shot('review-cards-wide.png');
  const states = ['unassigned','queued','active','returned','approved','unavailable','queued'];
  for (let i = 0; i < states.length; i++) {
    check('card shows explicit '+states[i]+' review for case '+i, await client.evaluate(`document.querySelector('[data-card-id="review-card-${i}"] [data-review-state]').dataset.reviewState===${JSON.stringify(states[i])}`));
    await client.evaluate(`document.querySelector('[data-card-id="review-card-${i}"] .sspb-card').click()`);
    await until("!!document.querySelector('.ssg-detail[open]')");
    check('details preserve author and reviewer for case '+i, await client.evaluate(`(()=>{
      const d=document.querySelector('.ssg-detail'),t=__fixture.swarm.tasks[${i}];
      return d.querySelector('dl dd').textContent==='Builder 1' && d.querySelector('[data-task-reviewer]').textContent===(t.review?.reviewerAgentLabel||'Not assigned')
        && d.querySelector('[data-task-review-state]').dataset.taskReviewState===${JSON.stringify(states[i])};
    })()`));
    await key('Escape',27);
  }
  check('cross-review card names Verifier independently of Builder', await client.evaluate("document.querySelector('[data-card-id=review-card-2]').textContent.includes('Author: Builder 1')&&document.querySelector('[data-card-id=review-card-2]').textContent.includes('Reviewer: Verifier 1')"));
  await client.evaluate("__fixture.setSwarm(s=>({...s,agents:s.agents.map(a=>a.label==='Verifier 1'?{...a,status:'idle'}:a)}))");
  await until("document.querySelector('[data-card-id=review-card-2] [data-review-state]').dataset.reviewState==='queued'");
  check('a reviewer becoming idle changes active review to waiting', await client.evaluate("document.querySelector('[data-card-id=review-card-2]').textContent.includes('Waiting to resume')"));
  for (const theme of ['graphite','light']) {
    await client.call('Emulation.setDeviceMetricsOverride',{width:320,height:780,deviceScaleFactor:1,mobile:false});
    await client.evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)};new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
    check('reviewer and author wrap within narrow cards in '+theme, await client.evaluate(`(()=>{
      const cards=[...document.querySelectorAll('.sspb-card')];return document.documentElement.scrollWidth<=innerWidth
        &&cards.every(card=>card.scrollWidth<=card.clientWidth+1&&card.querySelector('.sspb-card-review').scrollWidth<=card.clientWidth);
    })()`));
    await shot('review-cards-'+theme+'.png');
    await client.evaluate("document.querySelector('[data-card-id=review-card-2] .sspb-card').click()");
    await until("!!document.querySelector('.ssg-detail[open]')");
    check('review details fit 320px in '+theme, await client.evaluate("(()=>{const d=document.querySelector('.ssg-detail'),r=d.getBoundingClientRect(),b=d.querySelector('.ssg-detail-body');return r.left>=0&&r.right<=innerWidth&&b.scrollWidth<=b.clientWidth+1})()"));
    await shot('review-detail-'+theme+'.png');
    await key('Escape',27);
  }
  check('review UI makes no mutations or browser errors', evidence.errors.length===0 && await client.evaluate('__fixture.actions.length===0'));
}

async function main() {
  if (reviewOnly) await reviewEventChecks();
  if (!uiOnly) await prepareNative();
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: false, root: path.join(repo, 'src/renderer'), resolve: { alias: { '@shared': path.join(repo, 'src/shared') } }, logLevel: 'error', server: { host: '127.0.0.1', port: 0 },
    plugins: [{ name: 'sidebar-fixture', enforce: 'pre', resolveId(id) {
      if (uiOnly && id.endsWith('/lib/swarm/controller')) return '\0fixture-controller';
      if (id.endsWith('/lib/board/open-project')) return '\0fixture-board-events';
      if (id.endsWith('/lib/notify/sources/board')) return '\0fixture-board-notify';
    }, load(id) { if (id === '\0fixture-controller') return 'export const swarmController={removeTask:()=>{throw Error("Unexpected task mutation")}};';
      if (id === '\0fixture-board-events') return 'export const BOARD_CHANGED_EVENT="spalestudio:board-changed";export const recordBoardUse=async()=>{};';
      if (id === '\0fixture-board-notify') return 'export const noteBoardUserAction=id=>window.__fixture.actions.push(id);'; },
      configureServer(s) { s.middlewares.use(async (request, response, next) => { try {
        if (request.url === '/__native' && request.method === 'POST') { let body = ''; for await (const chunk of request) { body += chunk; if (body.length > 128 * 1024) throw Error('Fixture request too large'); } response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await queuedNative(JSON.parse(body)))); }
        else if (request.url === '/') { response.setHeader('Content-Type', 'text/html'); response.end(await s.transformIndexHtml('/', uiOnly ? detailHtml : html)); } else next();
      } catch (error) { next(error); } }); } }] });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const activePort = path.join(profile, 'DevToolsActivePort');
  for (let n = 0; n < 100 && !fs.existsSync(activePort); n++) await delay(50);
  const port = fs.readFileSync(activePort, 'utf8').split('\n')[0];
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  client = await connect(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await client.call('Runtime.enable'); await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 760, height: 780, deviceScaleFactor: 1, mobile: false });
  await client.call('Page.navigate', { url });
  await until("document.querySelector('[data-card-id]')");
  if (detailOnly) { await taskHistoryChecks(); return; }
  if (scrollOnly) { await laneScrollChecks(); return; }
  if (reviewOnly) { await reviewerUiChecks(); return; }
  check('all four workflow drop lanes are visible, including empty review', await client.evaluate("['todo','doing','review','done'].every(id=>document.querySelector('[data-lane='+id+']'))"));
  await shot('before-move.png');
  await client.call('Input.setInterceptDrags', { enabled: true });
  const point = selector => client.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const source = await point('[data-card-id]'); const target = await point('[data-lane=doing]');
  await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...source });
  await client.call('Input.dispatchMouseEvent', { type: 'mousePressed', ...source, button: 'left', buttons: 1, clickCount: 1 });
  await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: source.x + 12, y: source.y + 3, button: 'left', buttons: 1 });
  await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target, button: 'left', buttons: 1 });
  for (let n = 0; n < 100 && !client.drags.length; n++) await delay(40);
  const dragData = client.drags.shift(); assert.ok(dragData, 'Chromium mouse input must start a native drag');
  await until("document.querySelector('[data-card-id]').style.opacity==='0.55'");
  await client.call('Input.dispatchDragEvent', { type: 'dragEnter', ...target, data: dragData });
  await client.call('Input.dispatchDragEvent', { type: 'dragOver', ...target, data: dragData });
  await until("document.querySelector('[data-lane=doing]').style.outline.includes('dashed')");
  await shot('drop-target.png');
  await client.call('Input.dispatchDragEvent', { type: 'drop', ...target, data: dragData });
  await client.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...target, button: 'left', buttons: 0, clickCount: 1 });
  await until("document.querySelector('[data-lane=doing] [data-card-id]') && !document.querySelector('select').disabled");
  check('a drag writes exactly one native status change using the stable card identity', await client.evaluate("__fixture.writes.length===1 && __fixture.writes[0].id===__fixture.cardId && __fixture.writes[0].status==='doing' && __fixture.swarm.tasks[0].status==='open'"));
  await client.evaluate("__fixture.sync('building')");
  await until("__fixture.swarm.tasks[0].status==='building'");
  await client.evaluate("__fixture.sync('review')");
  await until("document.body.textContent.includes('Operator placement; plan: review')");
  check('native sync preserves the Operator lane when the plan catches up then advances', await client.evaluate("document.querySelector('[data-lane=doing] [data-card-id]')?.dataset.cardId===__fixture.cardId && __fixture.writes.length===1"));
  await client.evaluate("document.querySelector('select').focus();true"); await key('ArrowDown', 40);
  await until("document.querySelector('[data-lane=review] [data-card-id]') && !document.querySelector('select').disabled");
  check('actual keyboard input uses the same one-write movement path', await client.evaluate("__fixture.writes.length===2 && __fixture.writes[1].status==='review'"));
  await client.evaluate("document.querySelector('select').focus();true"); await key('ArrowDown', 40);
  await until("document.querySelector('[data-lane=done] [data-card-id]') && !document.querySelector('select').disabled");
  check('manual Complete is attributed to Operator without completing the plan task', await client.evaluate("document.body.textContent.includes('Marked complete by Operator') && __fixture.swarm.tasks[0].status==='review' && __fixture.writes.length===3"));
  await client.evaluate("__fixture.sync('done')");
  await until("__fixture.swarm.tasks[0].status==='done'");
  await client.evaluate('__fixture.restartNative()');
  await client.evaluate("__fixture.sync('building')");
  await until("document.body.textContent.includes('plan: building')");
  await client.evaluate('__fixture.remount();true');
  await until("document.querySelector('[data-lane=done] [data-card-id]')");
  check('native process restart and component remount preserve placement and visible plan disagreement', await client.evaluate("document.body.textContent.includes('Marked complete by Operator; plan: building') && __fixture.writes.length===3"));
  await shot('operator-complete.png');
  await client.evaluate("__fixture.fail=true;document.querySelector('select').focus();true"); await key('ArrowUp', 38);
  await until("document.querySelector('[role=alert]') && !document.querySelector('select').disabled");
  check('a failed write remains visible and does not move the card', await client.evaluate("document.querySelector('[role=alert]').textContent.includes('Simulated write failure') && !!document.querySelector('[data-lane=done] [data-card-id]')"));
  await client.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 780, deviceScaleFactor: 1, mobile: false });
  await shot('narrow-error.png');
  check('narrow sidebar retains all keyboard controls without horizontal overflow', await client.evaluate('document.documentElement.scrollWidth<=innerWidth && document.querySelector("select").getBoundingClientRect().width>40'));
  await client.evaluate("__fixture.deferNext=true;window.dispatchEvent(new CustomEvent('spalestudio:board-changed',{detail:'b'}));true");
  await until('!!__fixture.resolveOld');
  await client.evaluate("__fixture.setSwarm({...__fixture.swarm,boardProjectId:'other',boardTaskIds:{},tasks:[]});true");
  await until("document.body.textContent.includes('Other project card')");
  await client.evaluate('__fixture.resolveOld();true');
  await client.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  check('an old project read cannot overwrite the newly selected board', await client.evaluate("document.body.textContent.includes('Other project card') && !document.body.textContent.includes('Implement board sync')"));
  await client.call('Emulation.setDeviceMetricsOverride', { width: 760, height: 780, deviceScaleFactor: 1, mobile: false });
  await client.evaluate('__fixture.prepareOrdering()');
  const orderedTitle = "document.querySelector('[data-card-id=\"'+__fixture.ordering.cardId+'\"] .sspb-card-title')?.textContent";
  await until(orderedTitle + "==='Newer stamped title'");
  check('a newer same-time folded snapshot updates the stable native card and rendered title', await client.evaluate("__fixture.ordering.newerSync.changed && __fixture.ordering.newerSync.map.ordered===__fixture.ordering.cardId && __fixture.ordering.older.tasks[0].updatedAt===__fixture.ordering.newer.tasks[0].updatedAt"));
  check('replaying the captured older same-time snapshot leaves the newer native title unchanged', await client.evaluate('__fixture.replayOlder()'));
  await client.evaluate('__fixture.restartNative()');
  const replayAfterRestart = await client.evaluate('__fixture.replayOlder()');
  await client.evaluate('__fixture.remount();true');
  await until(orderedTitle + "==='Newer stamped title'");
  check('native restart and remount retain the winning title after another older-snapshot replay', replayAfterRestart && await client.evaluate(orderedTitle + "==='Newer stamped title'"));
  await shot('stamped-replay.png');
  await client.evaluate(`(async()=>{
    const f=__fixture;const statuses=[...Array(15).fill('open'),'building','building','review',...Array(12).fill('done')];
    const next={...f.swarm,boardProjectId:'layout',tasks:statuses.map((status,i)=>({...f.swarm.tasks[0],id:'narrow-'+i,title:'Narrow board task '+i,status,updatedAt:Date.now()+i})),boardTaskIds:{}};
    const {syncPlanBoard}=await import('/lib/swarm/board-mirror.ts');
    next.boardTaskIds=(await syncPlanBoard(next,'layout',window.spalestudio)).map;f.setSwarm(next);
  })()`);
  await until("document.querySelectorAll('[data-lane=done] [data-card-id]').length===12");
  for(const width of [520,380,320,760]) {
    await client.call('Emulation.setDeviceMetricsOverride',{width,height:780,deviceScaleFactor:1,mobile:false});
    await client.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    check('Complete remains on the first row with 30 tasks at '+width+'px',await client.evaluate(`(async()=>{
      const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const viewport=document.querySelector('.sspb-lanes');viewport.scrollLeft=0;viewport.scrollTop=0;await frame();
      const port=viewport.getBoundingClientRect();
      const lanes=[...document.querySelectorAll('.sspb-lane')].map(e=>e.getBoundingClientRect());
      const done=document.querySelector('[data-lane=done] [data-card-id]').getBoundingClientRect();
      const firstRow=lanes.length===4 && lanes.every(r=>Math.abs(r.top-lanes[0].top)<1)
        && port.left>=0 && port.right<=innerWidth && done.top<300 && document.documentElement.scrollWidth<=innerWidth;
      // Complete is reached by scrolling the lane viewport sideways, never the page.
      viewport.scrollLeft=viewport.scrollWidth;await frame();
      const lane=document.querySelector('[data-lane=done]').getBoundingClientRect();
      const card=document.querySelector('[data-lane=done] [data-card-id]').getBoundingClientRect();
      const reachable=lane.left>=port.left-1 && lane.right<=port.right+1 && card.top<300 && card.left>=port.left-1 && card.right<=port.right+1
        && document.documentElement.scrollWidth<=innerWidth;
      viewport.scrollLeft=0;await frame();
      return firstRow && reachable;
    })()`));
    if(width===520)await shot('narrow-complete-visible.png');
  }
  check('no browser runtime errors', evidence.errors.length === 0);
}
main().catch(async error => {
  evidence.failure = String(error.stack || error); console.error(error); process.exitCode = 1;
  if (client) {
    try {
      evidence.failureState = await client.evaluate(`({focus:document.activeElement?.outerHTML.slice(0,2000),dialog:document.querySelector('.ssg-detail')?.outerHTML,body:document.body.innerText.slice(0,2500),reads:window.__fixture?.reads,lists:window.__fixture?.lists})`);
      await shot('failure.png');
    } catch {}
  }
}).finally(async () => {
  if (client) { try { await client.call('Browser.close'); } catch {} client.close(); }
  if (browser && browser.exitCode === null) { await Promise.race([new Promise(resolve => browser.once('exit', resolve)), delay(3000)]); if (browser.exitCode === null) browser.kill(); }
  if (server) await server.close();
  await stopNative();
  fs.writeFileSync(path.join(artifacts, 'results.json'), JSON.stringify(evidence, null, 2));
  for (const [folder, prefix] of [[profile, 'spale-sidebar-chrome-'], [nativeDir, 'spale-sidebar-native-']]) {
    const resolved = path.resolve(folder); if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith(prefix)) fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  console.log('Evidence: ' + artifacts);
});
