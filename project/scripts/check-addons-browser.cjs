const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');const{spawn}=require('node:child_process');
const bridgeMode=process.argv.includes('--agent-bridge');
const unavailableMode=process.argv.includes('--unavailable');
const uninstallMode=process.argv.includes('--uninstall');
const settingsHooksMode=process.argv.includes('--settings-hooks')||uninstallMode;
const localToYoursMode=process.argv.includes('--local-to-yours');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-addons-'));const results={checks:[],errors:[],artifact};let browser,server,client;
const delay=ms=>new Promise(r=>setTimeout(r,ms));const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
const stubs={
 '/stores/toast-store.ts':"import{create}from'zustand';export const useToastStore=create(()=>({addToast:(...args)=>(window.__fixture.toasts||=[]).push(args)}));",
 '/stores/snippets-store.ts':"import{create}from'zustand';export const useSnippetsStore=create(()=>({snippets:[],load:async()=>{}}));",
 '/stores/file-explorer-store.ts':"import{create}from'zustand';export const useFileExplorerStore=create(()=>({rootPath:null}));",
 '/components/skills/skill-drag.ts':"export const forgetSkills=()=>{},installSkillDropHooks=()=>{},registerSkills=()=>{},pasteSkillIntoActiveTerminal=()=>{};",
 '/components/browser/browser-store.ts':"export const useSuppressNativeOverlay=()=>{};"
};
const html=`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#root{background:var(--bg-primary)}</style></head><body><div id="root"></div><script type="module">
import React from'react';import{createRoot}from'react-dom/client';import'/styles/tokens.css';import'/styles/themes.css';import'/styles/global.css';import'/styles/components.css';import'/styles/primitives.css';import'/styles/settings.css';
import{HOOK_ADDONS,HOOK_BUNDLE_REVISION}from'/../shared/addons.ts';import{BUILTIN_SKILLS}from'/components/right-panel/skills-data.ts';
const f=window.__fixture={calls:[],writes:[],listener:true,failInstall:false,invalid:false,legacyCalls:[]};f.frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));f.states={claude:'missing',codex:'current',opencode:'outdated',kimi:'missing',cursor:'provider-missing',droid:'conflict',copilot:'error',antigravity:'missing'};
f.status=()=>({schema:1,bundleRevision:HOOK_BUNDLE_REVISION,available:true,nodeAvailable:!f.nodeMissing,listener:{listening:f.listener},providers:HOOK_ADDONS.map(row=>({...row,capabilities:[...row.capabilities],cliAvailable:f.states[row.id]!=='provider-missing',configuration:f.states[row.id]==='provider-missing'?'missing':f.states[row.id],state:f.states[row.id],...(f.composeIds?.includes(row.id)&&f.states[row.id]==='conflict'?{canCompose:true}:{}),...(f.states[row.id]==='conflict'?{error:'Existing custom configuration needs review.'}:{})}))});
f.oldSkill='Local instruction with edits';f.hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(f.oldSkill)))).map(n=>n.toString(16).padStart(2,'0')).join('');f.skill=BUILTIN_SKILLS[0];
window.spalestudio={agentHooksList:async()=>{f.legacyCalls.push('list');throw Error('Legacy hook list must not be used');},agentHooksInstall:async()=>{f.legacyCalls.push('install');throw Error('Legacy hook install must not be used');},agentHooksUninstall:async()=>{f.legacyCalls.push('remove');throw Error('Legacy hook remove must not be used');},skillsList:async()=>[],skillsLibraryRead:async()=>null,skillsPlacement:async()=>({}),skillsAddonCatalogue:async()=>({schema:1,addons:[]}),hubState:async()=>({}),
skillsScanInstalled:async()=>[{name:f.skill.id,title:f.skill.title,scope:'user',program:'claude',path:'C:/fixture/.claude/skills/'+f.skill.id+'/SKILL.md',root:'C:/fixture/.claude/skills',modifiedMs:1,sha256:f.hash}],
skillsInstalledOperation:async request=>{if(request.action==='read')return{success:true,content:f.oldSkill,sha256:f.hash};if(request.action==='write'){f.writes.push(request);return{success:true}}return{success:false}},skillsWrite:async(...args)=>{f.writes.push(args);return{success:true}},
addonsHooksStatus:async()=>{if(f.statusError)throw f.statusError;return f.invalid?null:f.status()},addonsHooksInstall:async id=>{f.calls.push({action:'install',id});if(f.installGate)await f.installGate;if(f.failInstall)return{ok:false,error:'Fixture installation failed; settings retained.'};f.states[id]='current';f.listener=true;return{ok:true}},addonsHooksUninstall:async id=>{f.calls.push({action:'remove',id});f.states[id]='missing';return{ok:true}},clipboardWriteText:async()=>{}};

if (${bridgeMode}) {
  f.bridgeCalls=[]; f.bridgeStates={"claude-code":"missing",codex:"current",cursor:"conflict",cline:"missing",opencode:"missing"};
  f.bridgeStatus=()=>({schema:1,available:true,name:'Agent Bridge',error:null,sourceReadable:true,entry:{command:'C:/fixture/SpaleStudio.exe',args:['--mcp-agent-bridge']},tools:Object.entries(f.bridgeStates).map(([id,configuration])=>({id,name:{'claude-code':'Claude Code',codex:'Codex',cursor:'Cursor',cline:'Cline',opencode:'OpenCode'}[id],present:id!=='cline',configuration}))});
  window.spalestudio.agentBridgeStatus=async()=>{if(f.bridgeOld)throw Error('Unsupported');return f.bridgeStatus()};
  window.spalestudio.agentBridgeInstall=async ids=>{f.bridgeCalls.push({action:'connect',ids});ids.forEach(id=>f.bridgeStates[id]='current');return{ok:true,results:ids.map(tool=>({tool,ok:true})),snapshot:f.bridgeStatus()}};
  window.spalestudio.agentBridgeUninstall=async ids=>{f.bridgeCalls.push({action:'disconnect',ids});ids.forEach(id=>f.bridgeStates[id]='missing');return{ok:true,results:ids.map(tool=>({tool,ok:true})),snapshot:f.bridgeStatus()}};
  window.spalestudio.hubOpen=async()=>{f.openedHub=true;return{ok:true,installed:true}};
}
${localToYoursMode ? `
f.userFiles=new Map([['existing-private',{slug:'existing-private',path:'C:/fixture/.spalecontest/skills/existing-private.spaleskills',content:'---\\ntitle: Existing private\\npublished: draft\\n---\\nMy existing private instruction\\n',modifiedAt:1}]]);
f.sourceText=new Map([
 ['local-planner','---\\nname: local-planner\\ntitle: Local Planner\\ndescription: A local planning instruction.\\nauthor: Original Author\\ncategory: workflow\\npublished: approved\\nprogram: claude\\n---\\n# Local plan\\nKeep these original instructions.\\n'],
 ['same-instruction','---\\nname: same-instruction\\n---\\n# Local plan\\nKeep these original instructions.\\n'],
 ['renamed-official',f.skill.content],
 ['read-failure','# Failed read'],['create-failure','# Retryable local instruction'],['changed-copy','# Original before scan'],['stale-folder','# Do not import after changing folders']]);
f.sourceOriginal=JSON.stringify([...f.sourceText]);f.readCalls=[];f.createCalls=[];f.sourceWrites=[];
f.digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).map(n=>n.toString(16).padStart(2,'0')).join('');
window.spalestudio.skillsList=async()=>{if(f.listFails)throw Error('Fixture catalog unavailable');return [...f.userFiles.values()]};
window.spalestudio.skillsScanInstalled=async()=>{const rows=[];for(const[name,content]of f.sourceText)rows.push({name,title:name==='local-planner'?'Local Planner':name,scope:name==='stale-folder'?'project':'user',program:'claude',path:'C:/fixture/.claude/skills/'+name+'/SKILL.md',root:'C:/fixture/.claude/skills',modifiedMs:1,sha256:await f.digest(content)});for(const file of f.userFiles.values())rows.push({name:file.slug,title:file.slug,scope:'user',program:'spalestudio',path:file.path,root:'C:/fixture/.spalecontest/skills',modifiedMs:1,sha256:await f.digest(file.content)});rows.push({name:f.skill.id,title:f.skill.title,scope:'user',program:'claude',path:'C:/fixture/.claude/skills/'+f.skill.id+'/SKILL.md',root:'C:/fixture/.claude/skills',modifiedMs:1,sha256:await f.digest(f.skill.content)});return rows;};
window.spalestudio.skillsInstalledOperation=async request=>{f.readCalls.push(request);if(request.action!=='read'){f.sourceWrites.push(request);throw Error('Source copy must never be changed');}if(f.readGate)await f.readGate;if(request.name==='read-failure')return{success:false,error:'Fixture source could not be read.'};const content=request.name==='changed-copy'?'# Changed since scan':f.sourceText.get(request.name);return{success:true,content,sha256:await f.digest(content)};};
window.spalestudio.skillsCreate=async(slug,content)=>{f.createCalls.push({slug,content});if(f.createGate)await f.createGate;if(f.oldCreate)throw Error('skillsCreate is not available in this build.');if(f.createFails)return{success:false,error:'Fixture exclusive create failed.'};if(f.raceCreate)f.userFiles.set(slug,{slug,path:'C:/fixture/.spalecontest/skills/'+slug+'.spaleskills',content:'OTHER WRITER CONTENT',modifiedAt:2});if(f.userFiles.has(slug))return{success:false,error:'This skill already exists in Yours.'};const target='C:/fixture/.spalecontest/skills/'+slug+'.spaleskills';f.userFiles.set(slug,{slug,path:target,content,modifiedAt:2});return{success:true,path:target};};
f.explorer=(await import('/stores/file-explorer-store.ts')).useFileExplorerStore;f.explorer.setState({rootPath:'C:/fixture/project'});
` : ''}
f.service=await import('/lib/addons/service.ts');f.nav=(await import('/components/addons/addons-navigation.ts')).useAddonsNavigation;f.openAddons=(await import('/components/addons/addons-navigation.ts')).openAddons;
const{AddonsPage}=await import('/components/addons/AddonsPage.tsx');f.root=createRoot(document.getElementById('root'));
${settingsHooksMode ? `const{AgentHooksSection}=await import('/components/settings/AgentHooksSection.tsx');const style=document.createElement('style');style.textContent='#root{height:auto;min-height:100%;padding:24px;box-sizing:border-box}.hook-sync-fixture{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}.hook-sync-fixture>section{min-width:0;padding:18px;border:1px solid var(--border-primary);border-radius:12px}.hook-sync-fixture h2{font-size:18px;margin:0 0 18px}.hook-sync-fixture .addons-page{min-height:650px}@media(max-width:900px){.hook-sync-fixture{grid-template-columns:1fr}}';document.head.appendChild(style);f.root.render(React.createElement('div',{className:'hook-sync-fixture'},React.createElement('section',{id:'settings-hooks-fixture'},React.createElement('h2',null,'Settings'),React.createElement(AgentHooksSection)),React.createElement('section',{id:'addons-hooks-fixture'},React.createElement(AddonsPage))));` : `f.root.render(React.createElement(AddonsPage));`}f.explorer=(await import('/stores/file-explorer-store.ts')).useFileExplorerStore;f.ready=true;
</script></body></html>`;
async function connect(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}else if(m.method==='Runtime.exceptionThrown')results.errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)};const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}))});return{call,close:()=>ws.close(),evaluate:async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value}}}
async function until(exp,label){for(let i=0;i<125;i++){if(await client.evaluate(exp))return;await delay(80)}throw Error('Timeout '+label+' '+results.errors.join('\n'))}async function check(name,exp){await client.evaluate('__fixture.frames()');assert.equal(await client.evaluate(exp),true,name);results.checks.push(name);console.log('PASS '+name)}
const tab=name=>'[...document.querySelectorAll(".addons-tabs button")].find(n=>n.textContent==='+JSON.stringify(name)+')';
const shelf=name=>'[...document.querySelectorAll(".addons-shelves button")].find(n=>n.textContent==='+JSON.stringify(name)+')';
async function click(exp){await client.evaluate('('+exp+').click();__fixture.frames()')}
async function screenshot(name){await delay(120);const r=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,name+'.png'),Buffer.from(r.data,'base64'))}
async function runLocalToYours(){
  await click(shelf('Yours'));
  await until('document.querySelectorAll(".sk-inst-add").length>0','local import actions');
  await client.evaluate('__fixture.localRow=name=>[...document.querySelectorAll(".sk-inst-row")].find(row=>row.querySelector(".sk-inst-name")?.textContent===name);__fixture.localButton=name=>__fixture.localRow(name)?.querySelector(".sk-inst-add");');
  await check('only uncatalogued local copies offer Add to Yours','__fixture.localButton("local-planner")?.textContent==="Add to Yours"&&!__fixture.localButton(__fixture.skill.id)&&!__fixture.localButton("existing-private")&&__fixture.createCalls.length===0&&__fixture.sourceWrites.length===0');
  await client.evaluate('__fixture.localButton("local-planner").scrollIntoView({block:"center"});__fixture.frames()');await screenshot('local-add-to-yours-dark');
  await client.evaluate('void(__fixture.readGate=new Promise(resolve=>__fixture.releaseRead=resolve))');
  await click('__fixture.localButton("stale-folder")');
  await until('__fixture.readCalls.some(call=>call.name==="stale-folder")','pending verified source read');
  await check('read uses the scanned identity and project rather than an arbitrary file path','(()=>{const call=__fixture.readCalls.at(-1);return call.action==="read"&&call.name==="stale-folder"&&call.scope==="project"&&call.program==="claude"&&call.project==="C:/fixture/project"&&!Object.hasOwn(call,"path")&&__fixture.createCalls.length===0;})()');
  await client.evaluate('__fixture.explorer.setState({rootPath:"C:/fixture/another-project"});__fixture.frames()');
  await client.evaluate('__fixture.releaseRead();__fixture.readGate=null;__fixture.frames()');
  await until('!__fixture.localButton("local-planner").disabled','old import settles');
  await check('changing the owner folder before read ACK prevents creation','__fixture.createCalls.length===0&&!__fixture.userFiles.has("stale-folder")');
  await client.evaluate('void(__fixture.createGate=new Promise(resolve=>__fixture.releaseCreate=resolve))');
  await click('__fixture.localButton("local-planner")');
  await until('__fixture.createCalls.length===1','exclusive create pending');
  await click('__fixture.localButton("local-planner")');
  await check('one explicit import waits for create ACK and blocks repeated clicks','__fixture.createCalls.length===1&&!__fixture.userFiles.has("local-planner")&&__fixture.localButton("local-planner").textContent==="Adding..."');
  await client.evaluate('__fixture.releaseCreate();__fixture.createGate=null');
  await until('__fixture.userFiles.has("local-planner")&&[...document.querySelectorAll(".sk-card .sk-name")].some(node=>node.textContent==="Local Planner")','private catalog copy visible');
  await check('import creates a private Studio draft preserving instruction and author','(()=>{const text=__fixture.userFiles.get("local-planner").content;return text.includes("published: draft")&&text.includes("program: spalestudio")&&!text.includes("program: claude")&&text.includes("author: Original Author")&&text.includes("# Local plan")&&text.includes("Keep these original instructions.");})()');
  await check('successful import preserves the original and becomes Yours without another action','JSON.stringify([...__fixture.sourceText])===__fixture.sourceOriginal&&__fixture.sourceWrites.length===0&&!__fixture.localButton("local-planner")&&(__fixture.toasts||[]).length===0');
  for(const[name,fragment]of [['same-instruction','already in Yours'],['renamed-official','already in Yours'],['changed-copy','changed'],['read-failure','could not be read']]){
    await click('__fixture.localButton('+JSON.stringify(name)+')');
    await until('!!__fixture.localRow('+JSON.stringify(name)+')?.querySelector("[role=alert]")','local import refusal '+name);
    await check(name+' refuses import without another create','__fixture.createCalls.length===1&&__fixture.localRow('+JSON.stringify(name)+').querySelector("[role=alert]").textContent.includes('+JSON.stringify(fragment)+')');
  }
  await client.evaluate('__fixture.listFails=true');await click('__fixture.localButton("create-failure")');
  await until('!!__fixture.localRow("create-failure")?.querySelector("[role=alert]")','catalog read failure');
  await check('unavailable Yours catalog is never treated as empty','__fixture.createCalls.length===1&&__fixture.localRow("create-failure").querySelector("[role=alert]").textContent.includes("catalog unavailable")');
  await client.evaluate('__fixture.listFails=false;__fixture.oldCreate=true');await click('__fixture.localButton("create-failure")');
  await until('__fixture.localRow("create-failure")?.querySelector("[role=alert]")?.textContent.includes("not available")','older native command refusal');
  await check('older native builds fail closed without falling back to overwrite','!__fixture.userFiles.has("create-failure")&&__fixture.writes.length===0&&__fixture.sourceWrites.length===0');
  await client.evaluate('__fixture.oldCreate=false;__fixture.raceCreate=true');await click('__fixture.localButton("create-failure")');
  await until('__fixture.localRow("create-failure")?.querySelector("[role=alert]")?.textContent.includes("already exists")','exclusive create collision');
  await check('concurrent target creation remains untouched and visible as a retryable refusal','__fixture.userFiles.get("create-failure").content==="OTHER WRITER CONTENT"&&__fixture.localButton("create-failure")!==null&&__fixture.sourceWrites.length===0');
  await client.evaluate('document.documentElement.dataset.theme="light"');await client.call('Emulation.setDeviceMetricsOverride',{width:640,height:900,deviceScaleFactor:1,mobile:false});await client.evaluate('__fixture.localButton("read-failure").scrollIntoView({block:"center"});__fixture.frames()');await screenshot('local-add-to-yours-light-narrow');
  await check('inline import action stays inside its existing row on narrow layouts','document.documentElement.scrollWidth<=640&&[...document.querySelectorAll(".sk-inst-add")].every(button=>{const b=button.getBoundingClientRect(),r=button.closest(".sk-inst-row").getBoundingClientRect();return b.left>=r.left&&b.right<=r.right+1;})');
  await client.evaluate('__fixture.root.unmount();__fixture.frames()');assert.deepEqual(results.errors,[]);
}

async function runSettingsHooks(){
  await client.call('Emulation.setDeviceMetricsOverride',{width:1500,height:1000,deviceScaleFactor:1,mobile:false});
  await click(tab('Hooks'));
  await until('document.querySelectorAll("#settings-hooks-fixture [data-hook-id]").length===8&&document.querySelectorAll("#addons-hooks-fixture [data-addon-id]").length===8','both hook views');
  await client.evaluate(`(()=>{const f=__fixture;f.settingsCard=id=>document.querySelector('#settings-hooks-fixture [data-hook-id="'+id+'"]');f.addonCard=id=>document.querySelector('#addons-hooks-fixture [data-addon-id="'+id+'"]');f.statusPair=id=>[f.settingsCard(id)?.querySelector('[data-hook-status]')?.textContent,f.addonCard(id)?.querySelector('.addons-status')?.textContent];f.sameStatus=(id,status)=>f.statusPair(id).every(value=>value===status);})()`);
  await check('both mounted views use one verified hook inventory without legacy reads or writes','__fixture.sameStatus("claude","Not installed")&&__fixture.sameStatus("codex","Installed")&&__fixture.sameStatus("opencode","Update available")&&__fixture.sameStatus("cursor","Agent not installed")&&__fixture.sameStatus("droid","Needs review")&&__fixture.calls.length===0&&__fixture.legacyCalls.length===0');
  await check('Settings renders the actual shared MCP cards and capability matrix styles','getComputedStyle(document.querySelector("#settings-hooks-fixture .mcp-tools")).display==="grid"&&getComputedStyle(__fixture.settingsCard("claude")).borderTopStyle==="solid"&&document.querySelectorAll("#settings-hooks-fixture .mcp-matrix thead th").length===9&&document.querySelectorAll("#settings-hooks-fixture .mcp-matrix tbody tr").length>0');
  await check('missing providers and noncomposable conflicts offer no mutation in either view','["cursor","droid"].every(id=>!__fixture.settingsCard(id).querySelector("button")&&!__fixture.addonCard(id).querySelector("button"))');
  await screenshot('settings-hooks-shared-dark');
  await client.evaluate('void(__fixture.installGate=new Promise(resolve=>__fixture.releaseInstall=resolve))');
  await click('__fixture.settingsCard("claude").querySelector("button")');
  await check('Settings install publishes pending state to both views before native ACK','__fixture.calls.length===1&&__fixture.calls[0].id==="claude"&&__fixture.sameStatus("claude","Working...")&&__fixture.service.getHookAddonSnapshot().providers.find(row=>row.id==="claude").state==="missing"');
  await click('__fixture.addonCard("claude").querySelector("button")');
  await check('shared pending lock prevents a duplicate Addons install','__fixture.calls.length===1&&[...document.querySelectorAll("#settings-hooks-fixture button,#addons-hooks-fixture [data-addon-id] button")].every(button=>button.disabled)');
  await client.evaluate('__fixture.releaseInstall();__fixture.installGate=null');
  await until('__fixture.sameStatus("claude","Installed")','Settings ACK shared');
  await check('Settings installation ACK updates Addons and the same capability matrix','__fixture.sameStatus("claude","Installed")&&!!document.querySelector("#settings-hooks-fixture .mcp-matrix .mcp-dot.on[aria-label^=\\"Claude\\"]")');
  await click('__fixture.addonCard("claude").querySelector("button")');
  await click('[...document.querySelectorAll(".addon-uninstall button")].find(button=>button.textContent==="Uninstall selected")');
  await until('__fixture.sameStatus("claude","Not installed")','Addons removal shared');
  await check('Addons removal updates mounted Settings without remount or manual refresh','__fixture.calls.at(-1).action==="remove"&&__fixture.calls.at(-1).id==="claude"&&__fixture.sameStatus("claude","Not installed")&&!document.querySelector("#settings-hooks-fixture .mcp-matrix .mcp-dot.on[aria-label^=\\"Claude\\"]")');
  await client.evaluate('void(__fixture.installGate=new Promise(resolve=>__fixture.releaseInstall=resolve))');
  await click('__fixture.addonCard("opencode").querySelector("button")');
  await check('Addons update publishes the same pending state in Settings','__fixture.sameStatus("opencode","Working...")&&__fixture.calls.at(-1).id==="opencode"');
  await client.evaluate('__fixture.releaseInstall();__fixture.installGate=null');
  await until('__fixture.sameStatus("opencode","Installed")','Addons update ACK shared');
  await check('Addons update ACK immediately becomes Installed in Settings','__fixture.sameStatus("opencode","Installed")');
  await client.evaluate('__fixture.states.codex="outdated";__fixture.service.loadHookAddons()');
  await until('__fixture.sameStatus("codex","Update available")','refreshed update shared');
  await client.evaluate('__fixture.bulkBefore=__fixture.calls.length');
  await click('[...document.querySelectorAll("#settings-hooks-fixture button")].find(button=>button.textContent.startsWith("Update installed"))');
  await until('__fixture.sameStatus("codex","Installed")','Settings update existing');
  await check('Update installed changes only the detected outdated provider','__fixture.calls.length===__fixture.bulkBefore+1&&__fixture.calls.at(-1).id==="codex"&&__fixture.sameStatus("kimi","Not installed")&&__fixture.sameStatus("droid","Needs review")');
  await client.evaluate('__fixture.failInstall=true');
  await click('__fixture.settingsCard("kimi").querySelector("button")');
  await until('!!document.querySelector("#settings-hooks-fixture [role=alert]")','Settings installation failure');
  await check('failed Settings change remains visible and both views preserve prior status','__fixture.sameStatus("kimi","Not installed")&&document.querySelector("#settings-hooks-fixture [role=alert]").textContent.includes("Fixture installation failed")');
  await client.evaluate('__fixture.failInstall=false;__fixture.states.codex="conflict";__fixture.composeIds=["codex"];__fixture.service.loadHookAddons()');
  await until('__fixture.settingsCard("codex").querySelector("button")?.textContent==="Connect"','safe compose status');
  await check('native-authorized Codex composition exposes Connect while Droid remains guarded','__fixture.settingsCard("codex").textContent.includes("Keeps your existing notifications")&&__fixture.addonCard("codex").querySelector("button").textContent==="Connect"&&!__fixture.settingsCard("droid").querySelector("button")&&!__fixture.addonCard("droid").querySelector("button")');
  await click('__fixture.addonCard("codex").querySelector("button")');
  await until('__fixture.sameStatus("codex","Installed")','composition ACK shared');
  await check('explicit composed install is verified in both views through canonical service','__fixture.calls.at(-1).id==="codex"&&__fixture.sameStatus("codex","Installed")&&__fixture.legacyCalls.length===0');
  await client.evaluate('__fixture.nodeMissing=true;__fixture.service.loadHookAddons()');
  await until('__fixture.sameStatus("codex","Node.js required")','missing prerequisite shared');
  await check('missing Node prerequisite blocks new installs and marks matrix disconnected','!__fixture.settingsCard("kimi").querySelector("button")&&!__fixture.addonCard("kimi").querySelector("button")&&!document.querySelector("#settings-hooks-fixture .mcp-matrix .mcp-dot.on")&&[...document.querySelectorAll("#settings-hooks-fixture button")].find(button=>button.textContent.startsWith("Update installed")).disabled');
  await client.evaluate('__fixture.nodeMissing=false;__fixture.listener=false;__fixture.service.loadHookAddons()');
  await until('__fixture.sameStatus("codex","Configured")','listener offline shared');
  await check('both views distinguish configured files from a connected listener','__fixture.sameStatus("codex","Configured")&&[...__fixture.settingsCard("codex").querySelectorAll("button")].some(button=>button.textContent==="Enable")&&!document.querySelector("#settings-hooks-fixture .mcp-matrix .mcp-dot.on")');
  await click('[...__fixture.settingsCard("codex").querySelectorAll("button")].find(button=>button.textContent==="Enable")');
  await until('__fixture.sameStatus("codex","Installed")','listener enable ACK shared');
  await check('Settings explicit listener enable refreshes Addons truthfully','__fixture.calls.at(-1).action==="install"&&__fixture.calls.at(-1).id==="codex"&&__fixture.sameStatus("codex","Installed")');
  await click('document.querySelector("#settings-hooks-fixture .hooks-settings-filter input")');
  await check('matrix filter hides only unavailable provider columns without changing installed data','document.querySelectorAll("#settings-hooks-fixture .mcp-matrix thead th").length===8&&document.querySelectorAll("#settings-hooks-fixture [data-hook-id]").length===8&&__fixture.sameStatus("cursor","Agent not installed")');
  await screenshot('settings-hooks-shared-updated-dark');
  await client.evaluate('document.documentElement.dataset.theme="light"');
  await client.call('Emulation.setDeviceMetricsOverride',{width:640,height:1000,deviceScaleFactor:1,mobile:false});
  await screenshot('settings-hooks-light-narrow');
  await check('narrow Settings uses contained matrix scrolling without page clipping','document.documentElement.scrollWidth<=640&&document.querySelector("#settings-hooks-fixture").getBoundingClientRect().right<=640&&getComputedStyle(document.querySelector(".hooks-settings-matrix")).overflowX==="auto"');
  await client.evaluate('__fixture.invalid=true;__fixture.service.loadHookAddons()');
  await until('!document.querySelector("#settings-hooks-fixture [data-hook-id]")&&!document.querySelector("#addons-hooks-fixture [data-addon-id]")','unsupported build shared');
  await check('unsupported status removes unsafe actions in both views and never becomes installed','document.querySelector("#settings-hooks-fixture").textContent.includes("does not support")&&document.querySelector("#addons-hooks-fixture").textContent.includes("Hook status unavailable")&&__fixture.legacyCalls.length===0');
  await client.evaluate('__fixture.root.unmount();__fixture.frames()');
  assert.deepEqual(results.errors,[]);
}


async function runUninstall(){
  await click(tab('Hooks'));
  await client.evaluate(`__fixture.states.claude='current';__fixture.states.codex='current';__fixture.states.opencode='outdated';__fixture.states.kimi='outdated';const oldStatus=__fixture.status;__fixture.status=()=>{const s=oldStatus();const c=s.providers.find(r=>r.id==='cursor');c.cliAvailable=false;c.configuration='current';c.state='provider-missing';return s};window.spalestudio.addonsHooksUninstall=async id=>{__fixture.calls.push({action:'remove',id});if(__fixture.removeGate)await __fixture.removeGate;if(__fixture.failRemove===id)return{ok:false,error:'Fixture refused this changed configuration.'};__fixture.states[id]='missing';if(id==='cursor'){const prior=__fixture.status;__fixture.status=()=>{const s=prior();const c=s.providers.find(r=>r.id==='cursor');c.configuration='missing';return s;}}return{ok:true}};__fixture.service.loadHookAddons()`);
  await until('document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Installed"','configured hooks');
  const hookButton=id=>'document.querySelector("#addons-hooks-fixture [data-addon-id='+id+'] button")';
  const confirm='[...document.querySelectorAll(".addon-uninstall button")].find(b=>b.textContent==="Uninstall selected")';
  const cancel='[...document.querySelectorAll(".addon-uninstall button")].find(b=>b.textContent==="Cancel")';
  const target=name=>'[...document.querySelectorAll(".addon-uninstall-target")].find(n=>n.querySelector("strong").textContent==='+JSON.stringify(name)+').querySelector("input")';
  await click(hookButton('claude'));
  await check('hook uninstall opens a populated modal with one selected client and no native mutation','document.querySelector("dialog.addon-uninstall").open&&document.activeElement.textContent==="Cancel"&&document.querySelectorAll(".addon-uninstall-target input:checked").length===1&&__fixture.calls.length===0');
  await check('configured missing CLI remains selectable while custom hook configuration is protected',target('Cursor')+'.disabled===false&&'+target('Droid')+'.disabled===true');
  await check('outdated OpenCode plugin cannot be removed as if it were unmodified',target('OpenCode')+'.disabled===true&&!'+target('OpenCode')+'.checked');
  await screenshot('uninstall-hooks-dark');
  await click(cancel);await check('Cancel keeps every hook configuration','!document.querySelector(".addon-uninstall")&&__fixture.calls.length===0');
  await click(hookButton('claude'));await click(target('Claude Code'));await click(target('Codex'));await click(confirm);
  await until('!document.querySelector(".addon-uninstall")','scoped removal ACK');
  await check('selected Codex only is removed and Settings agrees without remount','__fixture.calls.length===1&&__fixture.calls[0].id==="codex"&&__fixture.states.claude==="current"&&document.querySelector("#settings-hooks-fixture [data-hook-id=codex] .cnt").textContent==="Not installed"');
  await client.evaluate('__fixture.states.codex="current";__fixture.service.loadHookAddons();void(__fixture.removeGate=new Promise(r=>__fixture.releaseRemove=r));__fixture.failRemove="kimi"');
  await click(hookButton('claude'));await click('document.querySelector(".addon-uninstall-all input")');
  await check('All includes only safe installed configurations','document.querySelectorAll(".addon-uninstall-target input:checked").length===4&&!'+target('Droid')+'.checked');
  await click(confirm);await check('held ACK keeps actual installed state and blocks repeated confirmation','__fixture.calls.length===2&&document.querySelector(".addon-uninstall").getAttribute("aria-busy")==="true"&&document.querySelectorAll(".addon-uninstall button:not(:disabled)").length===0&&__fixture.states.claude==="current"');
  await client.evaluate('__fixture.states.antigravity="current";__fixture.releaseRemove();__fixture.removeGate=null');
  await until('!!document.querySelector(".addon-uninstall [role=alert]")','partial failure');
  await check('partial failure stops before remaining clients and retains a newly installed client','__fixture.calls.slice(1).map(c=>c.id).join(",")==="claude,codex,kimi"&&__fixture.states.kimi==="outdated"&&__fixture.states.antigravity==="current"&&document.querySelector("#settings-hooks-fixture [data-hook-id=claude] .cnt").textContent==="Not installed"');
  await client.evaluate('__fixture.failRemove=null');await click(confirm);await until('!document.querySelector(".addon-uninstall")','remaining retry');
  await check('retry targets only failed and remaining captured selections','__fixture.calls.slice(4).map(c=>c.id).join(",")==="kimi,cursor"&&__fixture.states.antigravity==="current"');
  await client.evaluate(`__fixture.explorer.setState({rootPath:'C:/fixture-project'});__fixture.skillCopies=[{scope:'user',program:'claude',path:'C:/fixture/.claude/skills/'+__fixture.skill.id+'/SKILL.md',root:'C:/fixture/.claude/skills',uninstallable:true},{scope:'project',program:'claude',path:'C:/fixture-project/.claude/skills/'+__fixture.skill.id+'/SKILL.md',root:'C:/fixture-project/.claude/skills',uninstallable:true},{scope:'project',program:'agents',path:'C:/fixture-project/.agents/skills/'+__fixture.skill.id+'/SKILL.md',root:'C:/fixture-project/.agents/skills',uninstallable:false},{scope:'user',program:'spalestudio',path:'C:/fixture/.spalecontest/skills/'+__fixture.skill.id+'.spaleskills',root:'C:/fixture/.spalecontest/skills',uninstallable:false}].map(r=>({...r,name:__fixture.skill.id,title:__fixture.skill.title,modifiedMs:1,sha256:__fixture.hash}));window.spalestudio.skillsScanInstalled=async()=>__fixture.skillCopies.map(r=>({...r}));window.spalestudio.skillsInstalledOperation=async req=>{__fixture.writes.push(req);if(req.action!=='uninstall')return{success:false};if(__fixture.skillRemoveGate)await __fixture.skillRemoveGate;if(__fixture.failSkill)return{success:false,error:'Fixture file changed; preserved.'};__fixture.skillCopies=__fixture.skillCopies.filter(r=>!(r.name===req.name&&r.scope===req.scope&&r.program===req.program));return{success:true}};window.dispatchEvent(new Event('focus'))`);
  await click(tab('Skills'));await until('[...document.querySelectorAll(".sk-inst-row button")].filter(b=>b.textContent==="Uninstall").length===3','real installed skill copies');
  const skillButton='[...document.querySelectorAll(".sk-inst-row button")].find(b=>b.textContent==="Uninstall")';
  await click(skillButton);
  await check('skill modal shows exact global and project locations but never the private library','document.querySelectorAll(".addon-uninstall-target").length===3&&document.querySelectorAll(".addon-uninstall-target input:disabled").length===1&&document.querySelector(".addon-uninstall").textContent.includes(".agents/skills")&&__fixture.writes.length===0');
  await client.evaluate('document.documentElement.dataset.theme="light"');await client.call('Emulation.setDeviceMetricsOverride',{width:640,height:700,deviceScaleFactor:1,mobile:false});await screenshot('uninstall-skills-light-narrow');
  await check('selection modal fits narrow viewport','document.querySelector(".addon-uninstall").getBoundingClientRect().right<=640&&document.querySelector(".addon-uninstall").getBoundingClientRect().left>=16&&document.documentElement.scrollWidth<=640');
  await client.evaluate('void(__fixture.skillRemoveGate=new Promise(r=>__fixture.releaseSkillRemove=r))');await click(confirm);
  await check('skill stays installed until exact native ACK','__fixture.writes.length===1&&__fixture.writes[0].scope==="user"&&__fixture.writes[0].program==="claude"&&__fixture.writes[0].expectedSha256===__fixture.hash&&__fixture.skillCopies.length===4&&document.querySelector(".addon-uninstall").open');
  await client.evaluate('__fixture.releaseSkillRemove();__fixture.skillRemoveGate=null');await until('!document.querySelector(".addon-uninstall")','skill ack');
  await check('single-client removal preserves project, shared modified and library copies','__fixture.skillCopies.length===3&&__fixture.skillCopies.some(r=>r.program==="spalestudio")&&__fixture.skillCopies.some(r=>r.scope==="project"&&r.program==="claude")');
  await until('[...document.querySelectorAll(".sk-inst-row button")].filter(b=>b.textContent==="Uninstall").length===2','remaining inventory');
  await click(skillButton);await client.evaluate('__fixture.beforeWrites=__fixture.writes.length;__fixture.skillCopies.find(r=>r.program==="claude").sha256="a".repeat(64)');await click(confirm);
  await until('!!document.querySelector(".addon-uninstall [role=alert]")','stale copy protection');
  await check('changed-after-selection copy is refused before native mutation','__fixture.writes.length===__fixture.beforeWrites&&__fixture.skillCopies.length===3');await click(cancel);
  await client.evaluate('__fixture.skillCopies.find(r=>r.program==="claude").sha256=__fixture.hash;window.dispatchEvent(new Event("focus"))');await delay(150);await click(skillButton);await client.evaluate('__fixture.explorer.setState({rootPath:"C:/other-project"})');await click(confirm);
  await until('!!document.querySelector(".addon-uninstall [role=alert]")','project switch guard');await check('project switch cannot redirect an old uninstall selection','__fixture.writes.length===__fixture.beforeWrites&&__fixture.skillCopies.length===3');await click(cancel);
  await client.evaluate('__fixture.explorer.setState({rootPath:"C:/fixture-project"});window.dispatchEvent(new Event("focus"))');await delay(150);await click(skillButton);await client.evaluate('__fixture.failSkill=true');await click(confirm);await until('!!document.querySelector(".addon-uninstall [role=alert]")','native skill failure');
  await check('native refusal keeps selection and remaining installed counts','__fixture.skillCopies.length===3&&document.querySelector(".addon-uninstall [role=alert]").textContent.includes("preserved")');
  await client.evaluate('__fixture.failSkill=false');await click('document.querySelector(".addon-uninstall-all input")');await click('document.querySelector(".addon-uninstall-all input")');await click(confirm);await until('!document.querySelector(".addon-uninstall")','safe remaining skill removal');
  await check('All removes only verified CLI copies, retaining edited shared copy and private library','__fixture.skillCopies.length===2&&__fixture.skillCopies.every(r=>r.program==="agents"||r.program==="spalestudio")');
  assert.deepEqual(results.errors,[]);
}

async function main(){const{createServer}=await import('vite');server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'addons-fixture',enforce:'pre',transform(code,id){const p=id.split('?')[0].replaceAll('\\','/');for(const[key,value]of Object.entries(stubs))if(p.endsWith(key))return value},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!='/__addons.html')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html))})}}]});await server.listen();const port=server.httpServer.address().port;
const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=900,700','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});const portFile=path.join(profile,'DevToolsActivePort');for(let i=0;i<100&&!fs.existsSync(portFile);i++)await delay(100);const cdp=fs.readFileSync(portFile,'utf8').split('\n')[0];const targets=await(await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();client=await connect(targets.find(t=>t.type==='page'));await client.call('Runtime.enable');await client.call('Page.enable');await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__addons.html'});
await until('window.__fixture?.ready&&document.querySelectorAll(".sk-card").length>0','official skills');

if(bridgeMode){
  await click(tab('MCP'));await until('!!document.querySelector(".bridge-addon-clients")','MCP addon inventory');
  await check('official MCP tab shows the real product addon','document.querySelector(".addons-tabs [aria-selected=true]").textContent==="MCP"&&document.querySelector("[data-addon-id=spalecontest-agent-bridge]").textContent.includes("Agent Bridge")');
  const action=label=>'[...document.querySelectorAll(".bridge-addon-actions button")].find(b=>b.textContent==='+JSON.stringify(label)+')';
  await check('no coding tool is silently selected','document.querySelectorAll(".bridge-addon-client input:checked").length===0&&'+action('Connect selected tools')+'.disabled');
  await check('custom configurations and missing clients are protected','[...document.querySelectorAll(".bridge-addon-client")].filter(l=>l.textContent.includes("Cursor")||l.textContent.includes("Cline")).every(l=>l.querySelector("input").disabled)');
  await click('[...document.querySelectorAll(".bridge-addon-client")].find(l=>l.textContent.includes("Claude Code")).querySelector("input")');
  await click(action('Connect selected tools'));await until('document.querySelector(".bridge-addon-notice")?.textContent.includes("Connected")','selected client connected');
  await check('installation connects only the chosen client and preserves terminals','__fixture.bridgeCalls.length===1&&__fixture.bridgeCalls[0].ids.length===1&&__fixture.bridgeCalls[0].ids[0]==="claude-code"&&document.querySelector(".bridge-addon-notice").textContent.includes("Existing terminals remain open")');
  await screenshot('agent-bridge-studio-900');
  await client.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
  await check('390px layout fits without horizontal overflow','document.documentElement.scrollWidth<=390&&document.querySelector(".bridge-addon").getBoundingClientRect().right<=390');await screenshot('agent-bridge-studio-390');
  await click('[...document.querySelectorAll(".bridge-addon-client")].find(l=>l.textContent.includes("Claude Code")).querySelector("input")');
  await click(action('Disconnect selected'));await until('document.querySelector(".bridge-addon-notice")?.textContent.includes("Disconnected")','client disconnected');
  await check('removal affects only the selected client','__fixture.bridgeCalls[1].action==="disconnect"&&__fixture.bridgeStates.codex==="current"&&__fixture.bridgeStates["claude-code"]==="missing"');
  await client.evaluate('__fixture.bridgeOld=true;window.dispatchEvent(new Event("focus"))');await until('document.querySelector(".bridge-addon").textContent.includes("This running build does not include")','old native build');
  await check('older native build has an honest update state','!document.querySelector(".bridge-addon-clients")');
  assert.deepEqual(results.errors,[]);return;
}
if(localToYoursMode){await runLocalToYours();return;}
if(uninstallMode){await runUninstall();return;}
if(settingsHooksMode){await runSettingsHooks();return;}
if(unavailableMode){
  await click(tab('Hooks'));await until('document.querySelectorAll(".addons-hook-row").length===8','initial actual inventory');
  await check('current and missing configuration labels come from the native snapshot','document.querySelector("[data-addon-id=codex] .addons-status").textContent==="Installed"&&document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Not installed"');
  await client.evaluate('__fixture.beforeStates=JSON.stringify(__fixture.states);__fixture.statusError="addonsHooksStatus is not available in this build.";__fixture.service.loadHookAddons()');
  await until('document.querySelector(".addons-hook-pane").textContent.includes("Update or rebuild the native app, then restart Studio.")','actionable missing native build');
  await check('actual Hooks view explains native update/restart without claiming uninstall or offering mutations','document.querySelector(".addons-hook-pane").textContent.includes("Your existing hook configuration has not been changed.")&&!document.querySelector(".addons-hook-list")&&!document.querySelector("[data-addon-id]")&&JSON.stringify(__fixture.states)===__fixture.beforeStates&&__fixture.calls.length===0&&__fixture.writes.length===0');
  await screenshot('native-update-required');
  await client.evaluate('__fixture.statusError="offline";__fixture.service.loadHookAddons()');
  await until('document.querySelector(".addons-hook-pane").textContent.includes("Could not read add-on status from the running Studio build.")','other error remains generic');
  await check('an unrelated read failure does not incorrectly demand a native update','!document.querySelector(".addons-hook-pane").textContent.includes("Update or rebuild")');
  await client.evaluate('__fixture.statusError=null;__fixture.service.loadHookAddons()');
  await until('document.querySelectorAll(".addons-hook-row").length===8','status recovered');
  await check('recovered native status restores the unchanged installed/update labels','document.querySelector("[data-addon-id=codex] .addons-status").textContent==="Installed"&&document.querySelector("[data-addon-id=opencode] .addons-status").textContent==="Update available"&&__fixture.calls.length===0&&__fixture.writes.length===0');
  assert.deepEqual(results.errors,[]);return;
}
await check('Addons opens Skills with Official/Yours sources and no install side effect','document.querySelector(".addons-heading h1").textContent==="Addons"&&document.querySelectorAll(".addons-shelves button").length===2&&__fixture.calls.length===0');
await screenshot('skills-dark');await click('document.querySelector(".sk-card")');await until('!!document.querySelector(".sk-doc")','skill detail');const detail=await client.evaluate('document.querySelector(".sk-doc").textContent');
await click(tab('Hooks'));await until('document.querySelectorAll(".addons-hook-row").length===8','hook inventory');await check('native current/missing/update/provider-missing states stay distinct','document.querySelector("[data-addon-id=codex] .addons-status").textContent==="Installed"&&document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Not installed"&&document.querySelector("[data-addon-id=opencode] .addons-status").textContent==="Update available"&&document.querySelector("[data-addon-id=cursor] .addons-status").textContent==="Agent not installed"');
await screenshot('hooks-dark');await click(tab('Skills'));await check('skill detail survives switching Addons tabs','document.querySelector(".sk-doc").textContent==='+JSON.stringify(detail));await click('document.querySelector("[aria-label=\\"Back to skills\\"]")');await until('!!document.querySelector(".sk-card")','skills list restored');
await click(shelf('Yours'));await click('document.querySelector(".addons-skills-toolbar button")');await until('!!document.querySelector("#sk-title")','skill form');await client.evaluate('document.querySelector("#sk-title").focus()');await client.call('Input.insertText',{text:'Preserved draft'});await click(tab('Hooks'));await click(tab('Skills'));await check('unsaved skill draft survives switching tabs','document.querySelector("#sk-title").value==="Preserved draft"&&__fixture.writes.length===0');
await click(tab('Hooks'));await click(shelf('Yours'));await check('Yours shows only actual managed local copies with truthful provenance','document.querySelector(".addons-hook-pane").textContent.includes("Installed on this computer")&&document.querySelector(".addons-hook-pane").textContent.includes("Official / local copy")&&document.querySelectorAll(".addons-hook-row").length===2&&!document.querySelector("[data-addon-id=claude]")');await click(shelf('Official'));
await client.evaluate('void(__fixture.installGate=new Promise(r=>__fixture.releaseInstall=r))');await click('document.querySelector("[data-addon-id=claude] button")');await check('install starts only on explicit click and stays pending until acknowledged','__fixture.calls.length===1&&__fixture.service.getHookAddonSnapshot().providers.find(r=>r.id==="claude").state==="missing"&&document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Working..."');await client.evaluate('__fixture.releaseInstall();__fixture.installGate=null');await until('document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Installed"','verified install');
await client.evaluate('__fixture.failInstall=true');await click('document.querySelector("[data-addon-id=opencode] button")');await until('!!document.querySelector(".addons-error")','explicit failure');await check('failed update retains truthful prior status and a visible reason','document.querySelector("[data-addon-id=opencode] .addons-status").textContent==="Update available"&&document.querySelector(".addons-error").textContent.includes("Fixture installation failed")');
await click('document.querySelector(".addons-section-heading [aria-label=\\"Refresh hook status\\"]")');await check('explicit refresh clears a stale action error','!document.querySelector(".addons-error")');
await client.evaluate('__fixture.states.codex="outdated";__fixture.service.loadHookAddons()');await until('document.querySelector("[data-addon-id=codex] .addons-status").textContent==="Update available"','shared snapshot publication');results.checks.push('shared service refresh updates retained Addons status');
await client.evaluate('__fixture.listener=false;__fixture.service.loadHookAddons()');await until('document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Configured"','configured listener offline');await check('configured hook does not claim a working listener','[...document.querySelectorAll("[data-addon-id=claude] button")].some(b=>b.textContent==="Enable")');
await client.evaluate('document.documentElement.dataset.theme="light"');await client.call('Emulation.setDeviceMetricsOverride',{width:640,height:700,deviceScaleFactor:1,mobile:false});await screenshot('hooks-light-narrow');await check('narrow light Addons fits without horizontal clipping','document.documentElement.scrollWidth<=640&&document.querySelector(".addons-navigation").getBoundingClientRect().right<=640');
await client.evaluate('document.querySelector(".addons-tabs [aria-selected=true]").focus()');await client.call('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft'});await check('type tabs support keyboard selection without discarding drafts','__fixture.nav.getState().tab==="skills"&&document.querySelector("#sk-title").value==="Preserved draft"');
await client.evaluate('__fixture.nodeMissing=true;window.addEventListener("spalestudio:setup",()=>__fixture.setupOpens=(__fixture.setupOpens||0)+1);__fixture.service.loadHookAddons()');await until('document.querySelector("[data-addon-id=claude] .addons-status").textContent==="Node.js required"','missing Node prerequisite');await check('configured hooks with missing Node are not installed or enabled','![...document.querySelectorAll("[data-addon-id=claude] button")].some(b=>b.textContent==="Enable")&&!document.querySelector("[data-addon-id=antigravity] button")&&!__fixture.setupOpens');await click('[...document.querySelectorAll(".addons-error button")].find(b=>b.textContent==="Open setup")');await check('Node repair opens setup only on explicit click','__fixture.setupOpens===1');
await client.evaluate('__fixture.nav.getState().setShelf("yours");__fixture.openAddons("hooks")');await check('explicit Addons hook route returns to Official and shows restart guidance','__fixture.nav.getState().shelf==="official"&&document.querySelector(".addons-hook-pane").textContent.includes("Restart existing agent sessions")');
await client.evaluate('__fixture.invalid=true;__fixture.service.loadHookAddons()');await until('document.querySelector(".addons-hook-pane").textContent.includes("Hook status unavailable")','old backend');await check('unsupported native status never becomes an empty installed list','!document.querySelector(".addons-hook-list")&&!document.querySelector("[data-addon-id]")');assert.deepEqual(results.errors,[]);}
main().catch(e=>{results.failure=e.stack;process.exitCode=1;console.error(e.stack)}).finally(async()=>{if(client){try{await client.call('Browser.close')}catch{}client.close()}if(server)await server.close();fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.checks.length,errors:results.errors,artifact,failure:results.failure}))});
