const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const {pathToFileURL}=require('node:url');
const repo=path.resolve(__dirname,'..');const artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-automation-ui-'));
const html=String.raw`<!doctype html><html data-theme="graphite"><body><div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/settings.css';import '/styles/primitives.css';import '/styles/components.css';
const f=window.f={state:{enabled:false},eligibility:{eligible:false,reason:'This account does not include SpaleStudio yet.'},events:[],enable:[],taken:0,completed:[],queue:[],snippets:[{id:1,name:'Fixture',command:'fixture'}],memoryChecks:0,memoryInstalls:0,errors:[]};
import {EditorState} from '@codemirror/state';import {EditorView} from '@codemirror/view';import {history} from '@codemirror/commands';
import * as editorAutomation from '/lib/automation-editor';
f.mountEditor=()=>{const parent=document.createElement('div');document.body.append(parent);f.editor=new EditorView({parent,state:EditorState.create({doc:'const original = 1;',extensions:[history(),editorAutomation.automationEditorUpdates]})});f.unmountEditor=editorAutomation.registerAutomationEditor('D:/fixture/app.ts',f.editor);};
window.addEventListener('unhandledrejection',e=>{f.errors.push(String(e.reason));e.preventDefault()});
const api={isFloatingWindow:()=>false,onAutomationChanged:cb=>{f.events.push(cb);return()=>{}},
 automationStatus:async()=>({...f.state,eligibility:f.eligibility}),automationEnable:async input=>{if(!f.eligibility.eligible)throw Error('Not entitled');f.enable.push(input);f.state={...input,enabled:true,expiresAt:Date.now()+3600000,connections:0,recent:[]};f.events.forEach(cb=>cb(f.state));return{enabled:true}},
 automationDisable:async()=>{f.state={enabled:false};f.events.forEach(cb=>cb(f.state));return f.state},automationTake:async()=>{f.taken++;return f.queue.shift()||null},automationActive:async()=>f.state.enabled,automationCheckPaths:async()=>true,floatGetIds:async()=>[],
 automationComplete:async(...a)=>{f.completed.push(a);return true},automationConnectionConfig:async()=>({command:'node',args:['fixture','mcp'],env:{}}),clipboardWriteText:async()=>{},
 memoryMcpState:async()=>{f.memoryChecks++;return{ok:true,claude:true}},memoryMcpEnsure:async()=>{f.memoryInstalls++;return{ok:true}},getSettings:async()=>({}),
 getSnippets:async()=>f.snippets,deleteSnippet:async id=>{f.snippets=f.snippets.filter(s=>s.id!==id);return null}};
window.spalestudio=new Proxy(api,{get:(t,p)=>t[p]||(String(p).startsWith('on')?()=>()=>{}:async()=>null)});
const [{AutomationSection},{MemoryClaudeSection},{useProjectStore},{useFileExplorerStore},automation]=await Promise.all([import('/components/settings/AutomationSection.tsx'),import('/components/settings/MemoryClaudeSection.tsx'),import('/stores/project-store.ts'),import('/stores/file-explorer-store.ts'),import('/lib/automation.ts')]);
useProjectStore.setState({currentProject:{metadata:{id:'fixture',name:'Fixture'}},isSwitchingProject:false,isRestoringWorkspace:false});
useFileExplorerStore.setState({rootPath:'D:/fixture'});
f.projectStore=useProjectStore;f.files=useFileExplorerStore;
const [terminals,swarms]=await Promise.all([import('/stores/terminal-store.ts'),import('/stores/swarm-store.ts')]);f.terminals=terminals.useTerminalStore;f.swarms=swarms.useSwarmStore;
f.api=api;f.native=[];
api.automationNativeExecute=async(...args)=>{f.native.push(['automationNativeExecute',...args]);return{ok:true}};
f.mcp=await import('/lib/automation-mcp');
f.runner=(await import('/stores/runner-store.ts')).useRunnerStore;
api.automationRunnerRead=async(...args)=>{f.native.push(['automationRunnerRead',...args]);return{revision:'fixture-plan',name:'Run fixture',command:'node app.js',cwd:'D:/fixture',ownerPath:'D:/fixture/app.ts'}};
api.automationRunnerStart=async(...args)=>{f.native.push(['automationRunnerStart',...args]);return{plan:{name:'Run fixture',command:'node app.js',cwd:'D:/fixture',ownerPath:'D:/fixture/app.ts'},session:{id:'approved-run',name:'Run fixture',type:'agent',cwd:'D:/fixture',shell:'cmd.exe'}}};
api.workspaceRead=async id=>{f.native.push(['workspaceRead',id]);return id==='foreign'?{id,projectId:'other'}:{id,projectId:'fixture',name:'Saved',terminals:[],openFilePaths:['D:/fixture/app.ts','D:/outside/secret']}};
api.memoryHubsGet=async()=>[{path:'D:/fixture',name:'Project'},{path:'D:/outside',name:'Other'}];
api.routinesList=async()=>({ok:true,revision:'v1',routines:f.routines??[]});
api.routinesCreate=async args=>{f.native.push(['routinesCreate',args]);return{ok:true,revision:'v2',routines:[]}};
f.dispatch=(operation,input={})=>new Promise((resolve,reject)=>{const requestId='extended-'+Math.random();f.queue.push({sessionId:'fixture',requestId,operation,input,projectId:'fixture',rootPath:'D:/fixture'});let n=0;const t=setInterval(()=>{const receipt=f.completed.find(r=>r[1]===requestId);if(receipt){clearInterval(t);resolve(receipt)}else if(++n>100){clearInterval(t);reject(Error('Timed out '+operation))}},100)});
f.stop=automation.installAutomation();f.root=createRoot(document.getElementById('root'));f.root.render(React.createElement(React.Fragment,null,React.createElement(AutomationSection),React.createElement(MemoryClaudeSection)));f.ready=true;
</script></body></html>`;
let server,browser,ws;let seq=0;const pending=new Map();const errors=[];const checks=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function call(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>reject(Error('CDP timeout '+method)),15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function until(expression){for(let i=0;i<120;i++){if(await evaluate(expression))return;await delay(100)}throw Error('Fixture timeout: '+expression);}
async function check(name,expression){assert.equal(await evaluate(`(async()=>(${expression}))()`),true,name);checks.push(name);console.log('PASS '+name);}
const button=text=>`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes(${JSON.stringify(text)})).click()`;
(async()=>{
 const {createServer}=await import(pathToFileURL(path.join(repo,'node_modules/vite/dist/node/index.js')));
 server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),server:{host:'127.0.0.1',port:0},plugins:[{name:'automation-fixture',configureServer(v){v.middlewares.use(async(req,res,next)=>{if(req.url!=='/__automation.html')return next();try{res.setHeader('Content-Type','text/html');res.end(await v.transformIndexHtml(req.url,html))}catch(e){next(e)}})}}]});await server.listen();
 const chrome=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);assert(chrome);
 const profile=path.join(artifact,'browser-profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-background-networking','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;for(let i=0;i<100;i++){try{const port=Number(fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]);target=(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page');if(target)break;}catch{}await delay(100)}assert(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
 ws.onmessage=e=>{const r=JSON.parse(e.data);if(r.id){const p=pending.get(r.id);if(p){pending.delete(r.id);clearTimeout(p.timer);r.error?p.reject(Error(JSON.stringify(r.error))):p.resolve(r.result)}}else if(r.method==='Runtime.exceptionThrown')errors.push(r.params.exceptionDetails.exception?.description||r.params.exceptionDetails.text);};
 await call('Runtime.enable');await call('Page.enable');await call('Emulation.setDeviceMetricsOverride',{width:1050,height:1000,deviceScaleFactor:1,mobile:false});
 await call('Page.navigate',{url:`http://127.0.0.1:${server.httpServer.address().port}/__automation.html`});await until('window.f?.ready && document.querySelectorAll("button").length>0');await delay(1100);
 await check('disabled by default; no background queue polling','!f.state.enabled && f.taken===0 && f.enable.length===0');
 await check('automatic ineligibility disables Enable with native reason','Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Enable selected")).disabled && document.body.textContent.includes("This account does not include")');
 for(const [w,h] of [[1050,1000],[560,1000]]){await call('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await delay(150);const shot=await call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'agent-access-off-'+w+'.png'),Buffer.from(shot.data,'base64'));await check('Agent Access fits '+w+'px with nothing cut off','[...document.querySelectorAll(".agent-access *")].every(e=>{const r=e.getBoundingClientRect();return !r.width||(r.left>=-0.5&&r.right<=innerWidth+0.5)})');}
 await call('Emulation.setDeviceMetricsOverride',{width:1050,height:1000,deviceScaleFactor:1,mobile:false});
 await check('no mutations selected by default','!Array.from(document.querySelectorAll("label")).filter(l=>l.querySelector("code")?.textContent.includes("_")).some(l=>l.querySelector("input").checked)');
 await evaluate(button('Check registration'));await until('f.memoryChecks===1');
 await check('existing Claude registration is not reinstalled','f.memoryInstalls===0 && Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Connect Claude")).disabled');
 await evaluate('f.eligibility={eligible:true,reason:null}');await until('!Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Enable selected")).disabled');
 await check('eligibility never enables access without opt-in','!f.state.enabled && f.enable.length===0');
 await evaluate(`const durationSelect=document.querySelector('select[aria-label="Access duration"]');durationSelect.value='5';durationSelect.dispatchEvent(new Event('change',{bubbles:true}))`);await delay(100);
 await evaluate(button('Enable selected access'));await until('f.state.enabled');
 await check('selected short lease is passed to native enable','f.enable[0].durationMinutes===5');
 await check('read-only opt-in carries exact project and areas','f.enable[0].projectId==="fixture" && f.enable[0].mutations.length===0 && f.enable[0].domains.includes("swarm")');
 await evaluate(`f.queue.push({sessionId:'fixture',requestId:'read-1',operation:'studio_status',input:{},projectId:'fixture',rootPath:'D:/fixture'})`);await until('f.completed.length===1');
 await check('real worker executes an approved read and returns receipt','f.completed[0][1]==="read-1" && f.completed[0][2]===true && f.completed[0][3].projectId==="fixture"');
 await evaluate(`f.projectStore.setState({saveProject:async()=>false});f.queue.push({sessionId:'fixture',requestId:'save-1',operation:'project_save',input:{},projectId:'fixture',rootPath:'D:/fixture'})`);await until('f.completed.length===2');
 await check('cancelled save reports failure','f.completed[1][2]===false && f.completed[1][3].error.includes("not saved")');
 await evaluate(`f.queue.push({sessionId:'fixture',requestId:'snippet-1',operation:'snippet_delete',input:{id:1},projectId:'fixture',rootPath:'D:/fixture'})`);await until('f.completed.length===3');
 await check('void-returning delete verifies resulting state','f.completed[2][2]===true && f.completed[2][3].deleted===1 && f.snippets.length===0');
 const screenshot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(artifact,'automation.png'),Buffer.from(screenshot.data,'base64'));
 await evaluate(button('Stop and revoke'));await until('!f.state.enabled');await delay(700);const taken=await evaluate('f.taken');await delay(1100);
 await check('Stop halts queue polling',`f.taken===${taken}`);
 await evaluate(button('Enable selected access'));await until('f.state.enabled');
 await evaluate('f.eligibility={eligible:false,reason:"The SpaleStudio access has expired."};f.state={enabled:false};f.events.forEach(cb=>cb(f.state))');
 await until('document.body.textContent.includes("access has expired")');const revokedTaken=await evaluate('f.taken');await delay(1100);
 await check('entitlement loss disables UI and halts worker',`!f.state.enabled && f.taken===${revokedTaken} && Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Enable selected")).disabled`);
 await evaluate('f.eligibility={eligible:true,reason:null}');await until('!Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Enable selected")).disabled');
 await check('entitlement recovery still requires fresh opt-in','!f.state.enabled && f.enable.length===2');
 await evaluate(button('Enable selected access'));await until('f.state.enabled');
 await evaluate(`f.files.setState({openFiles:[{path:'D:/fixture/app.ts',content:'concurrent change',isDirty:true}],activeFilePath:'D:/fixture/app.ts'})`);
 await check('editor optimistic edit rejects concurrent content',`(await f.dispatch('editor_edit',{path:'D:/fixture/app.ts',expectedContent:'old',content:'new'}))[2]===false && f.files.getState().openFiles[0].content==='concurrent change'`);
 await check('editor edit updates buffer without saving',`(await f.dispatch('editor_edit',{path:'D:/fixture/app.ts',expectedContent:'concurrent change',content:'reviewed'}))[2]===true && f.files.getState().openFiles[0].content==='reviewed' && f.files.getState().openFiles[0].isDirty`);
 await check('file tree mutations refuse dirty descendants',`(await f.dispatch('file_delete',{path:'D:/fixture'}))[2]===false`);
 await check('runner preview uses the receipt-bound native resolver',`((r)=>r[2]===true && r[3].revision==='fixture-plan')(await f.dispatch('runner_plan',{path:'D:/fixture',target:{kind:'file',filePath:'D:/fixture/app.ts',action:'run'}})) && f.native.some(r=>r[0]==='automationRunnerRead'&&r[1]==='fixture')`);
 await check('runner refuses dirty editors before requesting native execution',`(await f.dispatch('runner_start',{path:'D:/fixture',target:{kind:'file',filePath:'D:/fixture/app.ts',action:'run'},expectedRevision:'fixture-plan'}))[2]===false && !f.native.some(r=>r[0]==='automationRunnerStart')`);
 await check('SDK publication reaches the renderer idle guard before native acceptance',`(await f.dispatch('android_install_publish',{planId:'fixture',expectedRevision:'fixture'}))[2]===false && !f.native.some(r=>r[0]==='automationNativeExecute')`);
 await check('AVD creation reaches the renderer idle guard before native acceptance',`(await f.dispatch('android_avd_create',{name:'Fixture',systemImage:'system-images;android-35;google_apis;x86_64',deviceProfile:'pixel',expectedRevision:'fixture'}))[2]===false && !f.native.some(r=>r[0]==='automationNativeExecute')`);
 await evaluate('f.releaseMcpEditor=f.mcp.registerMcpSourceEditor()');
 await check('MCP review preserves a mounted source draft before native dispatch',`(await f.dispatch('mcp_source_create_plan'))[2]===false && !f.native.some(r=>r[0]==='automationNativeExecute')`);
 await evaluate('f.releaseMcpEditor()');
 await evaluate(`f.files.setState({openFiles:[{path:'D:/fixture/app.ts',content:'saved',isDirty:false}]});f.terminals.setState({sessions:[{id:'unrelated-run',name:'Existing',cwd:'D:/fixture',type:'agent'}]})`);
 await check('approved run is tracked without closing an existing terminal',`((r)=>r[2]===true && r[3].accepted && f.runner.getState().tasks.some(t=>t.id===r[3].taskId && t.terminalId==='approved-run'))(await f.dispatch('runner_start',{path:'D:/fixture',target:{kind:'file',filePath:'D:/fixture/app.ts',action:'run'},expectedRevision:'fixture-plan'})) && f.terminals.getState().sessions.some(s=>s.id==='unrelated-run')`);
 await check('Space metadata rejects a foreign project',`(await f.dispatch('space_read',{id:'foreign'}))[2]===false`);
 await check('Space inspection uses the non-mutating saved-record reader',`((r)=>r[2]===true && r[3].openFilePaths.length===1)(await f.dispatch('space_read',{id:'saved'})) && f.native.some(r=>r[0]==='workspaceRead')`);
 await evaluate(`f.swarms.setState({hydrated:true,hydratedFor:'fixture',swarms:{team:{workspaceId:'team',name:'Fixture',rootPath:'D:/fixture',messages:[],tasks:[],goals:[],agents:[{id:'live',sessionId:'existing',status:'working'}]},foreign:{workspaceId:'foreign',rootPath:'D:/elsewhere',messages:[],tasks:[],goals:[],agents:[]}}});f.routines=[{id:'local',target:{kind:'swarm',workspaceId:'team'}},{id:'foreign',target:{kind:'swarm',workspaceId:'foreign'}}]`);
 await check('routines reads exclude targets outside the project',`((r)=>r[2]===true&&r[3].routines.length===1&&r[3].routines[0].id==='local')(await f.dispatch('routines_list'))`);
 await check('routine creation is always disabled',`(await f.dispatch('routine_create',{expectedRevision:'v1',draft:{name:'Fixture',prompt:'Review',cadence:{kind:'interval',seconds:900},target:{kind:'swarm',workspaceId:'team',label:'Fixture'}}}))[2]===true && f.native.find(r=>r[0]==='routinesCreate')[1].draft.enabled===false`);
 await check('routine mutations refuse stale revision',`(await f.dispatch('routine_enabled',{id:'local',expectedRevision:'stale',enabled:true}))[2]===false`);
 await check('removing a live Swarm agent is refused',`(await f.dispatch('swarm_agent_remove',{workspaceId:'team',agentId:'live'}))[2]===false && f.swarms.getState().swarms.team.agents.length===1`);
 await check('memory hub enumeration stays in scope',`((r)=>r[2]===true&&r[3].length===1&&r[3][0].path==='D:/fixture')(await f.dispatch('memory_hubs'))`);
 await evaluate(`(async()=>{f.mountEditor();f.selection=(await f.dispatch('editor_selection',{path:'D:/fixture/app.ts'}))[3]})()`);
 await check('mounted editor selection uses real character offsets',`(await f.dispatch('editor_select',{path:'D:/fixture/app.ts',expectedRevision:f.selection.revision,ranges:[{anchor:6,head:14}]}))[2]===true && f.editor.state.selection.main.from===6 && f.editor.state.selection.main.to===14`);
 await check('editor command rejects a stale selection revision',`(await f.dispatch('editor_command',{path:'D:/fixture/app.ts',expectedRevision:f.selection.revision,command:'undo'}))[2]===false`);
 await evaluate(`(async()=>{f.editor.dispatch({changes:{from:0,to:5,insert:'let'}});f.selection=(await f.dispatch('editor_selection',{path:'D:/fixture/app.ts'}))[3]})()`);
 await check('editor undo uses the actual history stack',`(await f.dispatch('editor_command',{path:'D:/fixture/app.ts',expectedRevision:f.selection.revision,command:'undo'}))[2]===true && f.editor.state.doc.toString()==='const original = 1;'`);
 await evaluate('f.unmountEditor();f.editor.destroy()');
 await check('unmounted editor controller cannot be reused',`(await f.dispatch('editor_selection',{path:'D:/fixture/app.ts'}))[2]===false`);
 await evaluate(`(async()=>{f.layout=(await f.dispatch('layout_read'))[3];f.originalTerminalIds=f.terminals.getState().sessions.map(s=>s.id)})()`);
 await check('grid arrangement retains every active terminal',`(await f.dispatch('layout_columns',{expectedRevision:f.layout.revision,columns:2}))[2]===true && JSON.stringify(f.originalTerminalIds)===JSON.stringify(f.terminals.getState().sessions.map(s=>s.id))`);
 await check('layout rejects stale edits without closing sessions',`(await f.dispatch('layout_columns',{expectedRevision:f.layout.revision,columns:1}))[2]===false && JSON.stringify(f.originalTerminalIds)===JSON.stringify(f.terminals.getState().sessions.map(s=>s.id))`);
 await evaluate(`(async()=>{f.media=(await import('/stores/media-store.ts')).useMediaStore;f.media.getState().setQueue([{path:'D:/fixture/a.mp3',name:'a',mediaType:'audio',format:'mp3'},{path:'D:/fixture/b.mp3',name:'b',mediaType:'audio',format:'mp3'}]);f.mediaState=(await f.dispatch('media_queue'))[3]})()`);
 await evaluate(`(async()=>{f.queueEdit=await f.dispatch('media_queue_remove',{expectedRevision:f.mediaState.revision,index:0})})()`);
 await check('queue edit uses reviewed item index and preserves other files',`f.queueEdit[2]===true && f.media.getState().queue.length===1 && f.media.getState().queue[0].name==='b'`);
 await check('queue edits reject stale collection revision',`(await f.dispatch('media_queue_clear',{expectedRevision:f.mediaState.revision}))[2]===false && f.media.getState().queue.length===1`);
 await evaluate(button('Stop and revoke'));await until('!f.state.enabled');
 await evaluate(`f.terminals.setState({sessions:[{id:'internal',name:'Approved Codex',cliId:'codex',historyKey:'selected-history',cwd:'D:/fixture'}]})`);await until(`Array.from(document.querySelectorAll('option')).some(o=>o.value==='selected-history')`);
 await evaluate(`const s=document.querySelector('select[aria-label="Connect client"]');s.value='selected-history';s.dispatchEvent(new Event('change',{bubbles:true}))`);await delay(100);
 await check('internal selection permits explicit Swarm grants with mandatory native confirmation',`Array.from(document.querySelectorAll('label code')).some(s=>s.textContent==='swarm_create') && document.body.textContent.includes('Every internal-agent change opens a native confirmation')`);
 await evaluate(button('Enable selected access'));await until('f.state.enabled');
 await check('internal opt-in carries exactly the selected history',`f.enable.at(-1).internalHistoryKey==='selected-history' && f.enable.at(-1).mutations.length===0`);
 await check('no fixture application errors','f.errors.length===0');assert.equal(errors.length,0,errors.join('\n'));
 console.log('Artifact: '+artifact);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify({checks,errors},null,2));ws?.close();browser?.kill();await server?.close();});
