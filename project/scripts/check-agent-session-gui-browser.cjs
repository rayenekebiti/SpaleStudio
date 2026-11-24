const fixtureHtml = String.raw `<!doctype html><html><head><meta charset="utf-8"><title>Agent session GUI regression</title><style>html,body,#root{height:100%;margin:0;background:#0a0a0a}#root{padding:18px;box-sizing:border-box}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
const entry={id:'archive-current',sessionId:'live-session',provider:'codex',title:'Review the workspace',cwd:'/fixture/workspace',createdAt:1788711000000,updatedAt:1788711000000,mode:'gui'};
const older={...entry,id:'archive-saved',sessionId:'live-session',title:'Previous saved session'};
const f=window.__fixture={calls:[],sends:[],interrupts:0,visible:true,failSave:false,failSend:false,holdSend:false,serverDraft:'Saved draft from native storage',serverDraftRevision:0,confirmReload:false,confirmCalls:0,selectedLive:null,holdPrefix:true,prefixWaiters:[],entry,older};
const prefixRecord={kind:'output',seq:1,endCursor:100,data:'Earlier saved output\r\n'};
f.releasePrefixes=()=>{f.holdPrefix=false;for(const resolve of f.prefixWaiters.splice(0))resolve();};
window.spalestudio={agentSessionHistory:async(op,input)=>{f.calls.push({op,input});await new Promise(r=>setTimeout(r,20));if(op==='get')return{ok:true,entry:input.id===older.id?older:entry,draft:f.serverDraft,draftRevision:f.serverDraftRevision};if(op==='update'){if(f.failSave)throw Error('Fixture disk unavailable');if(input.draftRevision!==f.serverDraftRevision)return{ok:false,error:'Draft changed in another window. Reload the saved draft to resolve the conflict.'};f.serverDraft=input.draft;f.serverDraftRevision++;return{ok:true,entry,draftRevision:f.serverDraftRevision};}if(op==='list')return{ok:true,entries:input.search?[older]:[entry,older],more:false};if(op==='read'){if(f.largeRecord&&input.maxBytes===65536)return{ok:true,records:[],cursor:0,nextCursor:0,fileBytes:100000,eof:false,requiredBytes:100000};if(input.cursor===0){if(f.holdPrefix)await new Promise(resolve=>f.prefixWaiters.push(resolve));return{ok:true,records:[prefixRecord],cursor:0,nextCursor:100,fileBytes:500,eof:false};}if(input.before===100)return{ok:true,records:[prefixRecord],cursor:0,nextCursor:100,fileBytes:500,eof:false};if(input.cursor===500)return{ok:true,records:[],cursor:500,nextCursor:500,fileBytes:500,eof:true};return{ok:true,records:[{kind:'input',seq:2,endCursor:200,data:'Show the project files'},{kind:'output',seq:3,endCursor:500,data:'\x1b[32mReady\x1b[0m\r\n<img src=x onerror="window.injected=true">\n\x1b]0;hidden title\x07Literal output only.'}],cursor:100,nextCursor:500,fileBytes:500,eof:true};}throw Error('Unknown op '+op)}};
window.spalestudio.showConfirmDialog=async()=>{f.confirmCalls++;return f.confirmReload;};
window.spalestudio.providerHistoryList=async input=>{f.calls.push({op:'providerList',input});return {entries:[{...older,id:'provider-saved',provider:input.provider,title:'Provider saved conversation'}],more:input.offset===0,nextOffset:30};};
window.spalestudio.providerHistoryRead=async input=>{f.calls.push({op:'providerRead',input});return {messages:[{id:'provider-message',role:'assistant',text:input.cursor?'Second provider page':'Provider reply <img src=x onerror=window.injected=true>'}],cursor:input.cursor,more:!input.cursor,nextCursor:input.cursor?undefined:'opaque-next',truncated:true,title:'Provider saved conversation'};};
f.drafts=await import('/components/terminal/agent-session-gui-drafts.ts');
const {AgentSessionGui}=await import('/components/terminal/AgentSessionGui.tsx');
const {ChatComposer,ChipSelect}=await import('/components/terminal/chat-composer.tsx');
f.landingSends=[];
const Landing=()=>{const [text,setText]=React.useState('');const [agent,setAgent]=React.useState('claude');const [plan,setPlan]=React.useState(false);
 return React.createElement('div',{className:'asg-landing'},React.createElement(ChatComposer,{value:text,onChange:setText,onSend:()=>{f.landingSends.push({text,agent,plan});setText('');},placeholder:'Ask anything…',sendDisabled:!text.trim(),ariaLabel:'First message',controls:React.createElement(React.Fragment,null,
  React.createElement(ChipSelect,{label:'Agent',value:agent,rows:[{id:'claude',title:'Claude',detail:'Long runs, edits spread over many files'},{id:'codex',title:'Codex',detail:'Tight, sandboxed changes'}],onSelect:setAgent,panelTitle:'Coding agents',panelDetail:'Choose the agent that runs this chat.'}),
  React.createElement(ChipSelect,{label:'Model',value:'',triggerLabel:'Automatic',rows:[{id:'',title:'Automatic',detail:"Claude's own default"},{id:'opus',title:'opus',ruleBefore:true}],onSelect:()=>{}}),
  React.createElement('span',{className:'asg-composer-divider','aria-hidden':'true'}),
  React.createElement(ChipSelect,{label:'Permissions',value:'ask',rows:[{id:'ask',title:'Ask before acting'},{id:'auto',title:'Auto-approve'}],onSelect:()=>{}}),
  React.createElement('button',{type:'button',className:'asg-chip-toggle'+(plan?' asg-chip-toggle--active':''),'aria-pressed':plan,onClick:()=>setPlan(p=>!p)},plan?'Plan':'Build'))}));};
f.renderLanding=()=>root.render(React.createElement(AgentSessionGui,{session:{id:'spale-chat-home',type:'agent',name:'SpaleChat',cwd:'',shell:'',createdAt:0,isActive:false},historyOnly:true,rail:'always',heading:'New chat',landing:React.createElement(Landing),onShowTerminal:()=>{},onSend:async()=>{throw Error('no session');},onInterrupt:()=>{}}));
const root=createRoot(document.getElementById('root'));f.root=root;
f.render=()=>root.render(React.createElement(React.StrictMode,null,React.createElement(AgentSessionGui,{session:{id:'live-session',archiveId:'archive-current',historyArchiveIds:['archive-saved'],type:'agent',name:entry.title,cwd:entry.cwd,shell:'powershell',createdAt:entry.createdAt,isActive:true,cliId:'codex'},archiveId:'archive-current',visible:f.visible,historyOnly:!!f.historyOnly,onShowTerminal:()=>{f.visible=false;f.render()},onSend:async text=>{f.sends.push(text);if(f.failSend)throw Error('Permission prompt is waiting in Terminal');if(f.holdSend)await new Promise(resolve=>f.releaseSend=resolve);f.entry.title='Durable native title';},onInterrupt:()=>f.interrupts++})));
f.render();f.ready=true;
</script></body></html>`;
const storeStub = "const state={sessions:[{id:'live-session',archiveId:'archive-current',isActive:true}],restoreSession:id=>window.__fixture.selectedLive=id,setActive:id=>window.__fixture.selectedLive=id};export const useTerminalStore={getState:()=>state,subscribe:()=>()=>{}};";
const projectStub = String.raw `const f=window.__fixture;f.projectId='project-a';f.projectListeners=new Set();f.changeProject=id=>{f.projectId=id;for(const cb of [...f.projectListeners])cb();};export const useProjectStore={getState:()=>({currentProject:{metadata:{id:f.projectId}}}),subscribe:cb=>{f.projectListeners.add(cb);return()=>f.projectListeners.delete(cb);}};`;
const workspaceStub = String.raw `const f=window.__fixture;f.workspaceId='workspace-a';f.workspaceListeners=new Set();export const useEnhancedWorkspaceStore={getState:()=>({currentWorkspaceId:f.workspaceId}),subscribe:cb=>{f.workspaceListeners.add(cb);return()=>f.workspaceListeners.delete(cb);}};`;
const resumeStub = String.raw `export function canResumeAgentHistory(input){return ['claude','codex','opencode'].includes(input.provider)&&!!input.nativeSessionId&&!!input.cwd;}
export function resumeAgentHistory(input,options){const f=window.__fixture;f.resumeCalls=(f.resumeCalls||[]).concat([input]);options.onQueued?.('fixture budget');return new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>{f.resumeAborts=(f.resumeAborts||0)+1;reject(Error('Canceled fixture resume'));},{once:true});});}`;
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-agent-gui-'));
const port = 5194;
let cdpPort;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real AgentSessionGui, CSS and archive presentation helper in isolated Chromium. Native history and parent send/interrupt are mocked; terminal-store is a narrow routing stub; the governed resume helper is replaced by a pending/cancelable launch stub. No native application or provider runs.', checks: [], errors: [], cleanup: {} };
let server, browser, client;
let browserExited = false;
async function connect(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = e => {
        const packet = JSON.parse(e.data);
        if (packet.id) {
            const waiter = pending.get(packet.id);
            if (waiter) {
                pending.delete(packet.id);
                clearTimeout(waiter.timer);
                packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result);
            }
        }
        else if (packet.method === 'Runtime.exceptionThrown')
            results.errors.push(packet.params.exceptionDetails);
    };
    const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => {
        const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (response.exceptionDetails)
            throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
        return response.result?.value;
    };
    return { call, evaluate, close: () => ws.close() };
}
async function until(expression, label) {
    for (let n = 0; n < 80; n++) {
        if (await client.evaluate(expression))
            return;
        await delay(100);
    }
    throw Error('Timeout: ' + label);
}
async function check(name, expression) { const value = await client.evaluate(expression); assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function screenshot(name) { const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(artifact, name), Buffer.from(shot.data, 'base64')); }
async function main() {
    const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
    server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', '@xterm/xterm'] }, plugins: [{ name: 'gui-fixture', enforce: 'pre', transform(_code, id) {
                    if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/renderer/lib/resume-agent-history.ts'))
                        return { code: resumeStub, map: null };
                    if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/renderer/stores/project-store.ts'))
                        return { code: projectStub, map: null };
                    if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/renderer/stores/enhanced-workspace-store.ts'))
                        return { code: workspaceStub, map: null };
                    if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/renderer/stores/terminal-store.ts'))
                        return { code: storeStub, map: null };
                }, configureServer(vite) {
                    vite.middlewares.use(async (req, res, next) => {
                        if (req.url?.split('?')[0] !== '/__gui.html')
                            return next();
                        try {
                            res.setHeader('Content-Type', 'text/html');
                            res.end(await vite.transformIndexHtml(req.url, fixtureHtml));
                        }
                        catch (error) {
                            next(error);
                        }
                    });
                } }] });
    await server.listen();
    const profile = path.join(artifact, 'chrome-profile-' + Date.now());
    browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1200,900', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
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
    await client.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__gui.html' });
    await until('document.querySelector("textarea")?.value==="Saved draft from native storage" && __fixture.prefixWaiters.length>0', 'native draft and deferred archive prefix');
    await check('tail waits for its actual archive prefix before displaying output', '__fixture.calls.some(c=>c.op==="read"&&c.input.tail===true)&&__fixture.calls.some(c=>c.op==="read"&&c.input.cursor===0)&&!document.querySelector(".asg-output-message")&&!document.body.innerText.includes("Ready")');
    await client.evaluate('__fixture.releasePrefixes();true');
    await until('document.body.innerText.includes("Ready") && !!document.querySelector(".asg-output-message")', 'native draft and reconstructed output');
    await check('prefix and tail are replayed in sequence without a context-gap error', 'document.body.innerText.includes("Earlier saved output")&&document.body.innerText.includes("Ready")&&!document.body.innerText.includes("Saved history context")');
    await check('native draft restored into real composer', 'document.querySelector("textarea").value===__fixture.serverDraft');
    await check('ANSI and OSC stripped; terminal HTML remains inert text', '[...document.querySelectorAll(".asg-output-message")].some(e=>e.textContent.includes("<img src=x"))&&!document.querySelector(".asg img")&&!window.injected&&!document.body.innerText.includes("hidden title")');
    await check('One layout uses 720px transcript and neutral pane', 'Math.round(document.querySelector(".asg-column").getBoundingClientRect().width)===720&&getComputedStyle(document.querySelector(".asg")).backgroundColor==="rgb(20, 20, 20)"');
    await screenshot('current-session.png');
    await client.evaluate('(()=>{const e=[...document.querySelectorAll("select")].find(e=>e.getAttribute("aria-label")==="Saved terminal run");e.value="archive-saved";e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await until('document.body.innerText.includes("Previous saved session")&&!document.querySelector("textarea")', 'previous run selected');
    await check('saved terminal run opens its exact archive without writing to the new process', '__fixture.calls.some(c=>c.op==="get"&&c.input.id==="archive-saved")&&__fixture.calls.some(c=>c.op==="read"&&c.input.id==="archive-saved")&&__fixture.sends.length===0&&(__fixture.resumeCalls||[]).length===0');
    await client.evaluate('(()=>{const e=[...document.querySelectorAll("select")].find(e=>e.getAttribute("aria-label")==="Saved terminal run");e.value="archive-current";e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await until('!!document.querySelector("textarea")&&[...document.querySelectorAll(".asg-page-controls button")].some(e=>e.textContent.includes("Latest"))', 'current run selected');

    await client.evaluate('__fixture.largeRecord=true;[...document.querySelectorAll(".asg-page-controls button")].find(e=>e.textContent.includes("Latest")).click();true');
    await delay(100);
    await check('large record retries once within128KiB budget', '__fixture.calls.some(c=>c.op==="read"&&c.input.maxBytes===131072)');
    await client.evaluate('__fixture.largeRecord=false;true');
    await client.evaluate('__fixture.visible=false;__fixture.render();true');
    await delay(100);
    await client.evaluate('__fixture.hiddenReads=__fixture.calls.filter(x=>x.op==="read").length;true');
    await delay(1450);
    await check('hidden GUI stops native archive polling', '__fixture.calls.filter(x=>x.op==="read").length===__fixture.hiddenReads');
    await client.evaluate('__fixture.visible=true;__fixture.render();true');
    await delay(100);
    await client.evaluate('document.getElementById("root").style.display="none";true');
    await delay(100);
    await client.evaluate('__fixture.dockHiddenReads=__fixture.calls.filter(x=>x.op==="read").length;true');
    await delay(1400);
    await check('hidden panel retains its loaded page for scroll restoration', '!!document.querySelector(".asg-output-message")');
    await check('hidden dock panel pauses reads through intersection gating', '__fixture.calls.filter(x=>x.op==="read").length===__fixture.dockHiddenReads');
    await client.evaluate('document.getElementById("root").style.display="";true');
    await delay(100);
    const edit = async (text) => client.evaluate('(()=>{const e=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + JSON.stringify(text) + ');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    await client.evaluate('__fixture.failSend=true;true');
    await edit('Keep after rejection');
    await client.evaluate('document.querySelector(".asg-send").click();true');
    await delay(100);
    await check('rejected native send keeps the draft and shows actionable error', 'document.querySelector("textarea").value==="Keep after rejection"&&document.body.innerText.includes("Permission prompt is waiting")');
    await client.evaluate('__fixture.failSend=false;__fixture.holdSend=true;true');
    await client.evaluate('document.querySelector(".asg-send").click();true');
    await until('!!__fixture.releaseSend', 'send held');
    await edit('Newer draft during send');
    await client.evaluate('__fixture.releaseSend();true');
    await delay(100);
    await check('late send ACK cannot erase a newer draft', 'document.querySelector("textarea").value==="Newer draft during send"');
    await client.evaluate('__fixture.holdSend=false;document.querySelector(".asg-send").click();true');
    await delay(100);
    await check('successful ACK clears unchanged draft', 'document.querySelector("textarea").value===""');
    await check('current header uses durable native title', 'document.querySelector(".asg-heading strong").textContent==="Durable native title"');
    await edit(String.fromCharCode(0x6c49).repeat(6000));
    await delay(100);
    await check('oversized UTF8 draft remains intact with explicit error', 'document.querySelector("textarea").value.length===6000&&document.querySelector(".asg-send").disabled&&document.body.innerText.includes("16 KiB")');
    await client.evaluate('__fixture.failSave=true;true');
    await edit('Unsaved draft is pinned');
    await delay(750);
    await check('storage failure surfaces without discarding draft', 'document.body.innerText.includes("Storage error: Fixture disk unavailable")&&document.querySelector("textarea").value==="Unsaved draft is pinned"');
    await client.evaluate('document.querySelector(".asg-header button").click();true');
    await until('document.querySelectorAll(".asg-session").length===2', 'history list');
    await screenshot('history-open.png');
    await client.evaluate('document.querySelectorAll(".asg-session")[1].click();true');
    await delay(100);
    await check('reused runtime ID does not associate a different saved archive', '!document.body.innerText.includes("Go to open session")');
    await check('saved history is read only and does not submit to live PTY', '!document.querySelector("textarea")&&document.body.innerText.includes("Saved session / Read only")');
    await client.evaluate('document.querySelector(".asg-page-controls button").click();true');
    await delay(100);
    await check('earlier output requests native bounded reverse page', '__fixture.calls.some(c=>c.op==="read"&&c.input.before===100&&c.input.maxBytes===65536)&&document.body.innerText.includes("Earlier saved output")');
    await client.evaluate('[...document.querySelectorAll("button")].find(e=>e.textContent==="Return to current").click();true');
    await delay(100);
    await check('returning from saved history preserves failed-save draft', 'document.querySelector("textarea").value==="Unsaved draft is pinned"');
    await client.evaluate('__fixture.failSave=false;[...document.querySelectorAll("button")].find(e=>e.textContent==="Retry save").click();true');
    await delay(100);
    await check('retry saves the latest draft durably', '__fixture.serverDraft==="Unsaved draft is pinned"&&!document.body.innerText.includes("Storage error")');
    await edit('Local writer A unsaved text');
    await client.evaluate('(()=>{const writerB={draftRevision:__fixture.serverDraftRevision};return window.spalestudio.agentSessionHistory("update",{id:"archive-current",draft:"Saved by writer B",draftRevision:writerB.draftRevision})})()');await delay(750);
    await check('two writers cannot silently overwrite a newer saved draft', 'document.querySelector("textarea").value==="Local writer A unsaved text"&&__fixture.serverDraft==="Saved by writer B"&&document.body.innerText.includes("Draft changed in another window")&&__fixture.drafts.hasUnsavedAgentDrafts()');
    await client.evaluate('__fixture.beforeConflictSend=__fixture.sends.length;document.querySelector(".asg-send").click();true');await delay(100);
    await check('conflicting draft cannot reach native send', '__fixture.sends.length===__fixture.beforeConflictSend&&__fixture.serverDraft==="Saved by writer B"');
    await client.evaluate('__fixture.root.render(null);true');await delay(50);await client.evaluate('__fixture.render();true');await until('document.querySelector("textarea")?.value==="Local writer A unsaved text"','dirty conflict restored');await delay(700);
    await check('remount does not rebase dirty text onto another writer revision', '__fixture.serverDraft==="Saved by writer B"&&document.body.innerText.includes("Draft changed in another window")');
    await client.evaluate('[...document.querySelectorAll("button")].find(e=>e.textContent==="Reload saved draft").click();true');await delay(100);
    await check('canceling reload preserves local conflicting text', '__fixture.confirmCalls===1&&document.querySelector("textarea").value==="Local writer A unsaved text"');
    await client.evaluate('__fixture.confirmReload=true;[...document.querySelectorAll("button")].find(e=>e.textContent==="Reload saved draft").click();true');await delay(100);
    await check('confirmed reload adopts saved text and its revision', 'document.querySelector("textarea").value==="Saved by writer B"&&!__fixture.drafts.hasUnsavedAgentDrafts()&&!document.body.innerText.includes("Storage error")');
    await client.evaluate('document.querySelector(".asg-stop").click();true');
    await check('interrupt delegates to existing-session parent', '__fixture.interrupts===1');
    await edit('Send before close');
    await client.evaluate('__fixture.holdSend=true;__fixture.releaseSend=null;document.querySelector(".asg-send").click();true');
    await until('!!__fixture.releaseSend', 'send before close pending');
    await client.evaluate('__fixture.drafts.setAgentDraftCloseLocked(true);__fixture.prepared=false;void __fixture.drafts.flushAllAgentDrafts().then(()=>__fixture.prepared=true);true');
    await delay(100);
    await check('close prepare blocks new edits/sends and waits for existing send', 'document.querySelector("textarea").readOnly&&document.querySelector(".asg-send").disabled&&document.querySelector(".asg-stop").disabled&&!__fixture.prepared');
    await client.evaluate('__fixture.releaseSend();true');
    await until('__fixture.prepared', 'send settled and draft flushed');
    await check('close prepare persists ACK clear before acknowledgement', 'document.querySelector("textarea").value===""&&__fixture.serverDraft===""&&!__fixture.drafts.hasUnsavedAgentDrafts()');
    await client.evaluate('__fixture.drafts.setAgentDraftCloseLocked(false);__fixture.holdSend=false;true');
    await edit('Final saved draft');
    await delay(700);
    await client.evaluate('if(!document.querySelector(".asg-search input"))document.querySelector(".asg-header button").click();true');await delay(100);
    await client.evaluate('(()=>{const e=document.querySelector(".asg-search input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"previous");e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    await delay(400);
    await check('search is passed to native metadata query', '__fixture.calls.some(c=>c.op==="list"&&c.input.search==="previous")&&document.querySelectorAll(".asg-session").length===1');
    await screenshot('saved-draft-and-search.png');
    await client.evaluate('__fixture.historyOnly=true;__fixture.render();true');
    await delay(100);
    await check('global history has no composer, interrupt, or live-terminal action', '!document.querySelector("textarea")&&!document.querySelector(".asg-stop")&&!document.querySelector(".asg-terminal-button")&&document.body.innerText.includes("Choose a saved session")');
    await client.evaluate('document.querySelector(".asg-session").click();true');
    await delay(100);
    await check('global history reads saved archive without a PTY', 'document.body.innerText.includes("Viewing a saved session")&&!document.querySelector("textarea")');
    await screenshot('global-history.png');
    await client.evaluate('(()=>{const e=document.querySelector("select[aria-label=\\"History source\\"]");e.value="codex";e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await until('document.body.innerText.includes("Provider saved conversation")', 'provider list');
    await client.evaluate('document.querySelector(".asg-session").click();true');
    await delay(100);
    await check('provider source is readonly and renders literal messages', 'document.body.innerText.includes("Read-only provider history")&&document.querySelector(".asg-provider-message")?.textContent.includes("<img")&&!document.querySelector("textarea")&&!window.injected');
    await check('provider previews identify truncation', 'document.body.innerText.includes("Some messages are shortened")');
    await client.evaluate('[...document.querySelectorAll(".asg-page-controls button")].find(e=>e.textContent.includes("Next page")).click();true');
    await delay(100);
    await check('provider message paging uses opaque native cursor', '__fixture.calls.some(c=>c.op==="providerRead"&&c.input.cursor==="opaque-next")&&document.body.innerText.includes("Second provider page")');
    await screenshot('provider-history.png');
    await check('viewing provider history never launches a session', '(__fixture.resumeCalls||[]).length===0');
    await client.evaluate('__fixture.drafts.setAgentDraftCloseLocked(true);true');
    await delay(50);
    await check('close prepare disables explicit history continuation', 'document.querySelector(".asg-resume button").disabled');
    await client.evaluate('__fixture.drafts.setAgentDraftCloseLocked(false);true');
    await delay(50);
    await client.evaluate('document.querySelector(".asg-resume button").click();true');
    await until('document.body.innerText.includes("Queued: fixture budget")', 'explicit resume queued');
    await check('only explicit Continue submits the exact provider session identity', '__fixture.resumeCalls.length===1&&__fixture.resumeCalls[0].provider==="codex"&&__fixture.resumeCalls[0].nativeSessionId==="provider-saved"');
    await client.evaluate('document.querySelector(".asg-resume button").click();true');
    await delay(50);
    await check('Cancel aborts a queued continuation', '__fixture.resumeAborts===1&&document.querySelector(".asg-resume button").textContent==="Continue session"');
    await client.evaluate('document.querySelector(".asg-resume button").click();true');
    await until('document.body.innerText.includes("Queued: fixture budget")', 'second queued continuation');
    await client.evaluate('document.getElementById("root").style.display="none";__fixture.changeProject("project-b");true');
    await delay(100);
    await check('hidden retained history cancels on project switch and releases subscriptions', '__fixture.resumeAborts===2&&__fixture.projectListeners.size===0&&__fixture.workspaceListeners.size===0');
    await client.evaluate('document.getElementById("root").style.display="";true');
    await delay(100);
    await client.evaluate('document.querySelector(".asg-resume button").click();true');
    await until('document.body.innerText.includes("Queued: fixture budget")', 'third queued continuation');
    await client.evaluate('(()=>{const select=document.querySelector(".asg-source select");select.value="studio";select.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
    await delay(100);
    await check('leaving provider view aborts an untransferred queued continuation', '__fixture.resumeAborts===3');
    await client.evaluate('__fixture.renderLanding();true');
    await until('!!document.querySelector(".asg-hero") && document.querySelectorAll(".asg-session").length>=1', 'landing with rail');
    await check('landing shows the heading, the composer chips and the chats rail', '(()=>{const r=[document.querySelector(".asg-hero h1")?.textContent==="What\'s on your mind?",document.querySelectorAll(".asg-chip").length===3,!!document.querySelector(".asg-chip-toggle"),!!document.querySelector(".asg-rail .asg-new-conversation"),!!document.querySelector(".asg-send")?.disabled];return r.every(Boolean)||r})()');
    await client.evaluate('document.querySelector(".asg-chip").click();true');
    await delay(60);
    await check('a chip opens its list beside the composer', '!!document.querySelector(".asg-menu")&&document.querySelectorAll(".asg-menu-row").length===2');
    await screenshot('landing-chip-open.png');
    await client.evaluate('document.querySelectorAll(".asg-menu-row")[1].click();true');
    await delay(60);
    await check('picking a row closes the list and names the chip after it', '!document.querySelector(".asg-menu")&&document.querySelector(".asg-chip-label").textContent==="Codex"');
    await client.evaluate('(()=>{const e=document.querySelector("textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,"Build me a login page");e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
    await delay(50);
    await screenshot('landing.png');
    await client.evaluate('document.querySelector(".asg-send").click();true');
    await delay(50);
    await check('Enter/Send on the landing hands text, agent and mode to the panel', '__fixture.landingSends.length===1&&__fixture.landingSends[0].text==="Build me a login page"&&__fixture.landingSends[0].agent==="codex"&&document.querySelector("textarea").value===""');
    await client.evaluate('__fixture.root.unmount();true');
    await delay(100);
    await client.evaluate('__fixture.afterUnmount=__fixture.calls.filter(x=>x.op==="read").length;true');
    await delay(1300);
    await check('unmount stops all GUI archive polling', '__fixture.calls.filter(x=>x.op==="read").length===__fixture.afterUnmount');
    assert.deepEqual(results.errors, []);
    results.pass = true;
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
