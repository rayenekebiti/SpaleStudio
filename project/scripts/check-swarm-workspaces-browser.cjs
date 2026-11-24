const fixtureHtml="<!doctype html><html data-theme=\"graphite\" data-low-cpu=\"true\"><head><meta charset=\"utf-8\"><title>Swarm workspace lifecycle regression</title><style>html,body,#root{height:100%;margin:0}</style></head><body><main id=\"root\"></main><script type=\"module\">\nimport React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';import '/styles/tokens.css';import '/styles/themes.css';import '/styles/motion.css';import '/styles/global.css';import '/styles/components.css';import '/styles/primitives.css';\nwindow.__fixture={calls:[],forbidden:[],attached:[],rendered:[],blockedWrites:0};const f=window.__fixture;\nf.store=create((set,get)=>({currentProject:{metadata:{id:'fixture-project'}},rootPath:'C:\\\\fixture\\\\project',settings:{},snapshot:{settings:{maxLogicalAgents:100}},currentWorkspaceId:'fixture-grid',currentWorkspace:null,workspaceList:[],hydrated:true,view:'wizard',openedWorkspaceId:null,openRequested:false,swarms:{},entries:[{key:'row-A',kind:'swarm',contents:['swarm'],swarmWorkspaceId:'scope-A'},{key:'row-B',kind:'swarm',contents:['swarm'],swarmWorkspaceId:'scope-B'},{key:'row-legacy',kind:'swarm',contents:['swarm']},{key:'row-Space',kind:'terminals',contents:['terminals'],workspaceId:'fixture-grid'}],activeKey:'row-A',model:{getNodeById:()=>({isVisible:()=>true})},setStage:(...args)=>f.calls.push({name:'stage',args}),showWizard:()=>set({view:'wizard',openedWorkspaceId:null}),consumeOpenRequest:()=>set({openRequested:false}),showChooser:()=>set({view:'chooser'}),openPanel:()=>set(state=>({view:Object.keys(state.swarms).length?'chooser':'wizard',openedWorkspaceId:null})),openSaved:id=>{f.calls.push({name:'openSaved',id});set({view:'swarm',openedWorkspaceId:id})},ensureSwarmWorkspaceRow:id=>{let row=get().entries.find(e=>e.contents.includes('swarm')&&e.swarmWorkspaceId===id);if(!row){const active=get().entries.find(e=>e.key===get().activeKey&&e.contents.includes('swarm'));if(active){row={...active,swarmWorkspaceId:id};set({entries:get().entries.map(e=>e.key===active.key?row:e)})}else{row={key:'row-saved-'+id,kind:'swarm',contents:['swarm'],swarmWorkspaceId:id};set({entries:[...get().entries,row]})}}get().activate(row.key);return true},activate:key=>{f.calls.push({name:'activateRow',key});set({activeKey:key})}}));\nf.selectScope=scope=>f.store.setState({activeKey:scope==='none'?null:'row-'+scope});\nconst originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(f.blockStorage&&key.startsWith('spale.draft.swarm-wizard')){f.blockedWrites++;throw new DOMException('fixture blocked','QuotaExceededError')}return originalSetItem.call(this,key,value)};\nwindow.spalestudio={pickerListFolders:async path=>{if(path===f.deferredPath)return new Promise(resolve=>f.resolveFolder=()=>resolve({ok:true,folders:[]}));return {ok:!path.includes('missing'),folders:[]}},fsSearch:async()=>[],fsReadDirectory:async()=>[]};\nconst{SwarmPanel}=await import('/components/panels/SwarmPanel.tsx');const{swarmDraftKey,hasPendingSwarmDrafts,flushPendingSwarmDrafts}=await import('/lib/swarm-wizard-drafts.ts');f.stage=await import('/stores/stage-store.ts');f.key=swarmDraftKey;f.hasPending=hasPendingSwarmDrafts;f.flush=flushPendingSwarmDrafts;\nfunction StageLabels(){f.stage.useStageStore(s=>s.swarmStages);const data=f.store();return React.createElement('aside',{'data-stage-labels':true},...data.entries.filter(row=>row.contents.includes('swarm')).map(row=>React.createElement('div',{'data-stage-scope':row.swarmWorkspaceId??'legacy:'+row.key,'data-active':data.activeKey===row.key,key:row.key},(row.swarmWorkspaceId?f.stage.resolveSwarmStage(data.currentProject?.metadata.id??null,row.swarmWorkspaceId,Object.keys(data.swarms).length>0,!!data.swarms[row.swarmWorkspaceId]):f.stage.resolveLegacySwarmStage(data.currentProject?.metadata.id??null,row.key,!!row.workspaceId&&!!data.swarms[row.workspaceId]))?.label??'')))}\nfunction Fixture(){const[show,setShow]=React.useState(true);f.setShow=setShow;return React.createElement(React.Fragment,null,React.createElement(StageLabels),show?React.createElement(SwarmPanel):null);}\nconst root=createRoot(document.getElementById('root'));f.root=root;root.render(React.createElement(React.StrictMode,null,React.createElement(Fixture)));f.ready=true;\n</script></body></html>";
const storeStub="const hook=window.__fixture.store;export const reportDiagnostic=()=>{};const forbidden=name=>()=>{window.__fixture.forbidden.push(name);throw Error('forbidden fixture '+name)};export const useOpenWorkspacesStore=hook,useProjectStore=hook,useEnhancedWorkspaceStore=hook,useSwarmStore=hook,useDockStore=hook,useResourceStore=hook,useFileExplorerStore=hook,useStageStore=hook,useCliCapsStore=hook,useCliInstallStore=hook,useSettingsStore=hook,useTerminalStore=hook,useToastStore=hook,useTrustStore=hook;export const captureWorkspaceProjectContext=forbidden('captureWorkspaceProjectContext'),isWorkspaceOpenInFlight=forbidden('isWorkspaceOpenInFlight'),publishCliPreparation=forbidden('publishCliPreparation');export const currentSwarmWorkspaceId=()=> 'legacy';export const stepStage=(label,step,total)=>label+' '+step+'/'+total;export const useCliCaps=()=>null;";
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const artifactArg=process.argv.slice(2).find(arg=>!arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-swarm-workspaces-'));
const port = 5196;
let cdpPort;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real SwarmPanel, SwarmWizard, styles and draft persistence in isolated Chromium. Stores, controller, record-view/chooser children and native IO are mocked; ownership callbacks and the actual wizard are exercised, with no provider or native launch.', checks: [], errors: [], cleanup: {} };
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
async function until(expression, label) { for (let n = 0; n < 80; n++) {
    if (await client.evaluate(expression))
        return;
    await delay(100);
} throw Error('Timeout: ' + label); }
async function check(name, expression) { const value = await client.evaluate(expression); assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function checkSpaceHidden(label, returnScope) {
    await client.evaluate('__fixture.ownershipBefore={attached:__fixture.attached.length,forbidden:__fixture.forbidden.length,rendered:__fixture.rendered.length};__fixture.selectScope("Space");true');
    await until('!document.querySelector(".ssw-root,[data-chooser],[data-swarm-view]")', label+' hidden in Space');
    await delay(70);
    await check(label+' is absent from the same-ID Space without attach or launch', '__fixture.store.getState().activeKey==="row-Space"&&__fixture.store.getState().currentWorkspaceId==="fixture-grid"&&!document.querySelector(".ssw-root,[data-chooser],[data-swarm-view]")&&__fixture.attached.length===__fixture.ownershipBefore.attached&&__fixture.forbidden.length===__fixture.ownershipBefore.forbidden');
    await client.evaluate('__fixture.selectScope('+JSON.stringify(returnScope)+');true');
}
async function screenshot(name) { const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(artifact, name), Buffer.from(shot.data, 'base64')); }
async function main() {
    const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
    server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{name:'swarm-workspace-fixture',enforce:'pre',transform(_code,id){
      const clean=id.split('?')[0].replaceAll('\\','/');
      if(clean.includes('/src/renderer/stores/')&&clean.endsWith('.ts')&&!clean.endsWith('/stage-store.ts'))return{code:storeStub,map:null};
      if(clean.endsWith('/lib/cli-names.ts'))return{code:'export const useCliNames=()=>({});export const cliDisplayName=id=>id;',map:null};
      if(clean.endsWith('/lib/swarm/fs.ts'))return{code:'export const homeDir=async()=>"C:/fixture-home";export const writeFile=async()=>{window.__fixture.forbidden.push("writeFile");throw Error("forbidden fixture IO")};',map:null};
      if(clean.endsWith('/lib/swarm/controller.ts'))return{code:'export const swarmController={start:async()=>{window.__fixture.calls.push({name:"controllerStart"});await window.__fixture.startGate?.();},attach:async id=>window.__fixture.attached.push(id),createSwarm:async()=>{window.__fixture.forbidden.push("createSwarm");throw Error("forbidden launch")}};',map:null};
      if(clean.endsWith('/lib/swarm/swarm-events.ts'))return{code:'export const onSwarmEvent=()=>()=>{};',map:null};
      if(clean.endsWith('/swarm/SwarmView.tsx'))return{code:'import React from "react";export const SwarmView=({swarm})=>{window.__fixture.rendered.push(swarm.workspaceId);return React.createElement("div",{"data-swarm-view":swarm.workspaceId},swarm.workspaceId)};',map:null};
      if(clean.endsWith('/swarm/SwarmChooser.tsx'))return{code:'import React from "react";export const SwarmChooser=({onOpen,onNew})=>React.createElement("div",{"data-chooser":true},React.createElement("button",{"data-new-wizard":true,onClick:onNew},"New"),React.createElement("button",{"data-open-scoped":true,onClick:()=>onOpen("scope-B")},"Scoped B"),React.createElement("button",{"data-open-unowned":true,onClick:()=>onOpen("unowned")},"Unowned"));',map:null};
      if(clean.endsWith('/swarm/SwarmLaunchScreen.tsx'))return{code:'export const SwarmLaunchScreen=()=>null;',map:null};
      if(clean.endsWith('/swarm/SwarmChoiceDialog.tsx'))return{code:'export const SwarmChoiceDialog=()=>null;',map:null};
      if(clean.endsWith('/common/FolderPicker.tsx'))return{code:'export const pickFolder=async options=>{window.__fixture.calls.push({name:"pickFolder",options});return window.__fixture.nextFolder??null;};',map:null};
    },configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url?.split('?')[0]!=='/__swarm.html')return next();try{res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml(req.url,fixtureHtml));}catch(error){next(error)}})}}]});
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
    await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__swarm.html' });
    if (process.argv.includes('--history-startup')) {
      await until('!!window.__fixture?.ready','history fixture ready');
      await client.evaluate('__fixture.setShow(false);true');
      await until('!document.querySelector(".ssw-root,[data-chooser],[data-swarm-view]")','history baseline unmounted');
      await client.evaluate('__fixture.stage.useStageStore.setState({stages:{},swarmStages:{}});__fixture.calls.length=0;__fixture.attached.length=0;__fixture.store.setState({swarms:{},view:null,openedWorkspaceId:null,activeKey:"row-A"});__fixture.historyGate=new Promise(resolve=>__fixture.finishHistory=resolve);__fixture.startGate=()=>__fixture.historyGate;__fixture.setShow(true);true');
      await until('__fixture.calls.some(c=>c.name==="controllerStart")','history load started');
      await delay(100);
      await client.evaluate('__fixture.loadingWasVisible=!!document.querySelector("[role=status]")&&!document.querySelector(".ssw-root,[data-chooser]");__fixture.store.setState({swarms:{"scope-A":{workspaceId:"scope-A",agents:[]},saved:{workspaceId:"saved",agents:[]}}});__fixture.finishHistory();true');
      await until('!!document.querySelector("[data-swarm-view=scope-A]")','saved row opens after delayed history');
      await check('a scoped saved swarm discovered after hydration opens its own view','__fixture.store.getState().view==="swarm"&&__fixture.store.getState().openedWorkspaceId==="scope-A"&&__fixture.attached.includes("scope-A")&&!document.querySelector("[data-chooser]")');
      await check('pending history shows a loading state without flashing a wizard or chooser','__fixture.loadingWasVisible===true');
      await screenshot('delayed-history-open.png');
      assert.deepEqual(results.errors,[]);results.pass=true;return;
    }
    if (process.argv.includes('--stages')) {
      await until('!!window.__fixture?.ready','stage fixture ready');
      await client.evaluate('__fixture.setShow(false);true');
      await until('!document.querySelector(".ssw-root,[data-chooser]")','stage baseline unmounted');
      await client.evaluate('__fixture.stage.useStageStore.setState({stages:{},swarmStages:{}});__fixture.store.setState({swarms:{saved:{workspaceId:"saved",agents:[]}},view:null,activeKey:"row-A"});__fixture.setShow(true);true');
      await until('!!document.querySelector("[data-chooser]")','A Start');
      await client.evaluate('document.querySelector("[data-new-wizard]").click();true');
      await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 2 of 5")','A Mission after chooser');
      await client.evaluate('__fixture.selectScope("B");true');await until('!!document.querySelector("[data-chooser]")','B own Start');
      await client.evaluate('__fixture.selectScope("Space");true');await until('!document.querySelector(".ssw-root,[data-chooser]")','Space hides Swarm');
      await check('inactive A Mission and B Start stay visible under exact owners while Space is active','document.querySelector("[data-stage-scope=scope-A]").textContent==="Mission · 2 of 5"&&document.querySelector("[data-stage-scope=scope-B]").textContent==="Start · 1 of 5"&&[...document.querySelectorAll("[data-stage-scope]")].every(n=>n.dataset.active==="false")');
      await client.evaluate('__fixture.selectScope("A");true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 2 of 5")','A retained wizard');
      await check('returning to exact A restores its wizard instead of B chooser','!!document.querySelector(".ssw-root")&&!document.querySelector("[data-chooser]")&&document.querySelector(".ssw-foot-status").textContent.startsWith("Step 2 of 5")');
      await client.evaluate('__fixture.nextFolder="C:/fixture/stage-A";document.querySelector(".ssw-dir-browse").click();true');await until('!document.querySelector("textarea")?.disabled','confirmed A folder');
      await client.evaluate('document.querySelector("textarea").focus();true');await client.call('Input.insertText',{text:'Keep this exact A mission'});
      await until('!document.querySelector(".ssw-launch").disabled','A Next ready');await client.evaluate('document.querySelector(".ssw-launch").click();true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 3 of 5")','A roster');
      await client.evaluate('__fixture.selectScope("B");true');await until('!!document.querySelector("[data-chooser]")','B still Start');
      await check('advancing A never changes inactive B stage','document.querySelector("[data-stage-scope=scope-A]").textContent==="Roster · 3 of 5"&&document.querySelector("[data-stage-scope=scope-B]").textContent==="Start · 1 of 5"');
      await client.evaluate('__fixture.selectScope("Space");true');await until('!document.querySelector(".ssw-root,[data-chooser]")','Space before restored draft');
      await client.evaluate('__fixture.stage.useStageStore.setState({swarmStages:{}});true');
      await check('cleared presentation registry hydrates A step from only its existing scoped draft','document.querySelector("[data-stage-scope=scope-A]").textContent==="Roster · 3 of 5"&&document.querySelector("[data-stage-scope=scope-B]").textContent==="Start · 1 of 5"');
      await client.evaluate('__fixture.selectScope("A");true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 3 of 5")','exact persisted A step');
      await check('actual wizard restores persisted step and original A mission','document.querySelector(".ssw-foot-status").textContent.startsWith("Step 3 of 5")&&JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.goal==="Keep this exact A mission"');
      await client.evaluate('__fixture.selectScope("Space");true');await until('!document.querySelector(".ssw-root,[data-chooser]")','Space before saved record');
      await client.evaluate('__fixture.store.setState(s=>({swarms:{...s.swarms,"scope-A":{workspaceId:"scope-A",agents:[]}}}));__fixture.selectScope("A");true');await until('!!document.querySelector("[data-swarm-view=scope-A]")','exact A record');
      await check('saved or running Swarm has no bogus setup stage','document.querySelector("[data-stage-scope=scope-A]").textContent===""&&document.querySelector("[data-stage-scope=scope-B]").textContent==="Start · 1 of 5"&&__fixture.forbidden.length===0');
      await client.evaluate('__fixture.legacyLabel=()=>[...document.querySelectorAll("[data-stage-scope]")].find(e=>e.dataset.stageScope==="legacy:row-legacy");__fixture.selectScope("legacy");true');await until('!!document.querySelector("[data-chooser]")','legacy own chooser');
      await client.evaluate('document.querySelector("[data-new-wizard]").click();true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 2 of 5")','legacy Mission');
      await client.evaluate('__fixture.nextFolder="C:/fixture/legacy-stage";document.querySelector(".ssw-dir-browse").click();true');await until('!document.querySelector("textarea")?.disabled','legacy folder confirmed');
      await client.evaluate('document.querySelector("textarea").focus();true');await client.call('Input.insertText',{text:'Keep legacy owner draft'});
      await until('!document.querySelector(".ssw-launch").disabled','legacy Next ready');await client.evaluate('document.querySelector(".ssw-launch").click();true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 3 of 5")','legacy roster');
      await client.evaluate('__fixture.selectScope("Space");true');await until('!document.querySelector(".ssw-root,[data-chooser]")','legacy hidden');
      await check('inactive first legacy row retains its exact Roster stage','__fixture.legacyLabel().textContent==="Roster · 3 of 5"');
      await client.evaluate('__fixture.stage.useStageStore.setState({swarmStages:{}});true');
      await check('legacy stage restores from its original draft key after registry reset','__fixture.legacyLabel().textContent==="Roster · 3 of 5"&&JSON.parse(localStorage.getItem(__fixture.key())).value.goal==="Keep legacy owner draft"');
      await client.evaluate('__fixture.selectScope("B");true');await until('!!document.querySelector("[data-chooser]")','B independent of legacy');
      await check('legacy wizard never changes the scoped sibling stage','document.querySelector("[data-stage-scope=scope-B]").textContent==="Start · 1 of 5"');
      await client.evaluate('__fixture.selectScope("legacy");true');await until('document.querySelector(".ssw-foot-status")?.textContent.startsWith("Step 3 of 5")','legacy return to roster');
      await check('legacy return restores exact step without synthetic binding or launch','!__fixture.store.getState().entries.find(e=>e.key==="row-legacy").swarmWorkspaceId&&__fixture.forbidden.length===0&&JSON.parse(localStorage.getItem(__fixture.key())).value.goal==="Keep legacy owner draft"');
      assert.equal(results.errors.length,0);results.pass=true;return;
    }
    await until('!!document.querySelector(".ssw-root textarea")', 'A first mission step');
    await check('scoped A starts on Mission step 1 with an empty goal', 'document.querySelector(".ssw-foot-status").textContent.startsWith("Step 1 of 4")&&document.querySelector("textarea").value===""');
    await client.evaluate('window.q=selector=>document.querySelector(selector);true');
    await until('document.activeElement===q(".ssw-dir input")', 'folder receives initial keyboard focus');
    await check('fresh creation requires its own folder despite the open project', 'q(".ssw-dir input").value===""&&q("textarea").matches(":disabled")&&q(".ssw-drop-cta").matches(":disabled")&&q(".ssw-launch").disabled&&[...document.querySelectorAll(".ssw-step")].slice(1).every(button=>button.disabled)');
    await check('locked settings are grey with a folder-first explanation', 'getComputedStyle(q("fieldset")).opacity==="0.4"&&document.body.textContent.includes("Choose a working folder first")');
    await screenshot('folder-required.png');
    await client.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await client.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await check('keyboard focus reaches Browse before any disabled setting', 'document.activeElement===q(".ssw-dir-browse")');
    await client.evaluate('window.__fixture.writes=[];window.__fixture.filePicks=0;window.spalestudio.fsWriteFileBase64=async(p,b)=>{__fixture.writes.push({p,b});return {success:true}};window.spalestudio.systemSelectFiles=async()=>{__fixture.filePicks++;return []};(()=>{const dt=new DataTransfer();dt.items.add(new File(["blocked"],"blocked.txt",{type:"text/plain"}));const root=q(".ssw-root");root.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));root.dispatchEvent(new DragEvent("dragenter",{dataTransfer:dt,bubbles:true,cancelable:true}));root.dispatchEvent(new DragEvent("drop",{dataTransfer:dt,bubbles:true,cancelable:true}));q(".ssw-drop-cta").click();return true})()');
    await check('click paste and drop cannot attach files before selecting a folder', '__fixture.writes.length===0&&__fixture.filePicks===0&&!q(".ssw-files-head")&&!q(".ssw-drop-veil")');
    await client.evaluate('q(".ssw-dir-browse").click();true');
    await check('cancelling Browse keeps settings locked', 'q(".ssw-dir input").value===""&&q("textarea").matches(":disabled")');
    await client.evaluate('__fixture.nextFolder="C:/fixture/missing";q(".ssw-dir-browse").click();true');
    await until('document.body.textContent.includes("That folder does not exist yet")', 'missing folder verdict');
    await check('an unavailable folder cannot unlock settings', 'q("textarea").matches(":disabled")&&q(".ssw-launch").disabled');
    await client.evaluate('__fixture.deferredPath="C:/fixture/slow";__fixture.nextFolder=__fixture.deferredPath;q(".ssw-dir-browse").click();true');
    await until('!!__fixture.resolveFolder', 'pending folder probe');
    await check('pending folder validation keeps settings locked', 'q("textarea").matches(":disabled")');
    await client.evaluate('__fixture.nextFolder="C:/fixture/missing-again";q(".ssw-dir-browse").click();true');
    await until('document.body.textContent.includes("That folder does not exist yet")', 'newer missing folder');
    await client.evaluate('__fixture.resolveFolder();true');
    await client.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await check('a late valid result cannot unlock a newer invalid folder', 'q("textarea").matches(":disabled")&&q(".ssw-dir input").value==="C:/fixture/missing-again"');
    await client.evaluate('__fixture.nextFolder="C:/fixture/project";q(".ssw-dir-browse").click();true');
    await until('!q("textarea").matches(":disabled")', 'chosen folder unlocks settings');
    await check('a valid folder unlocks brief and context but still requires a mission', '!q(".ssw-drop-cta").matches(":disabled")&&q(".ssw-launch").disabled&&getComputedStyle(q("fieldset")).opacity==="1"');
    await screenshot('folder-selected.png');
    await client.evaluate('window.__fixture.writes=[];window.spalestudio.fsWriteFileBase64=async(p,b)=>{window.__fixture.writes.push({p,b});return {success:true,path:p}};window.spalestudio.fsStat=async p=>({exists:true,isDirectory:false,size:10,modifiedAt:Date.now()});(()=>{const dt=new DataTransfer();dt.items.add(new File(["hello spec"],"spec.txt",{type:"text/plain"}));document.querySelector(".ssw-root textarea").dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));return true})()');
    await until('!!document.querySelector(".ssw-files-head")', 'a pasted file is attached');
    await check('Ctrl+V of a file writes its bytes under .spalecontest/.tmp-knowledge and attaches it as knowledge', '(()=>{const w=window.__fixture.writes;const p=w.length===1?w[0].p:"";return w.length===1&&p.includes(".spalecontest")&&p.includes(".tmp-knowledge")&&/spec-[0-9a-f-]+\\.txt$/.test(p)&&w[0].b==="aGVsbG8gc3BlYw=="&&document.querySelector(".ssw-files-head").textContent.includes("1 file")&&/spec-[0-9a-f-]+\\.txt/.test(document.querySelector(".ssw-files").textContent)})()');
    await check('a plain text paste is left to the textarea', '(()=>{const before=window.__fixture.writes.length;const dt=new DataTransfer();dt.setData("text/plain","just words");document.querySelector(".ssw-root textarea").dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));return window.__fixture.writes.length===before})()');
    await check('first scoped step offers no inert Cancel that spends the draft', '!document.querySelector(".ssw-foot .btn-secondary")||document.querySelector(".ssw-foot .btn-secondary").disabled');
    await client.evaluate('document.querySelector("textarea").focus();true');await client.call('Input.insertText',{text:'Workspace A mission survives switching'});
    await until('!document.querySelector(".ssw-launch").disabled', 'A goal makes Next available');
    await client.evaluate('q(".ssw-dir input").focus();q(".ssw-dir input").select();true');
    await client.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    await client.call('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    await until('q(".ssw-dir input").value===""','folder cleared');
    await check('clearing the folder relocks settings and preserves brief and attachments', 'q("textarea").matches(":disabled")&&q("textarea").value==="Workspace A mission survives switching"&&!!q(".ssw-files-head")&&q(".ssw-launch").disabled');
    await client.call('Input.insertText',{text:'C:/fixture/project'});
    await until('!q(".ssw-launch").disabled','typed folder checked');
    await check('typing a valid folder restores editing and continuation', '!q("textarea").matches(":disabled")&&!q(".ssw-files button").matches(":disabled")');
    await client.evaluate('document.querySelector(".ssw-launch").click();true');
    await until('document.querySelector(".ssw-foot-status").textContent.startsWith("Step 2 of 4")', 'A roster');
    await screenshot('workspace-a-roster.png');
    const roleWords = '[...document.querySelectorAll(".ssw-role-pill")].map(e=>e.textContent.replace(/[0-9]/g,"").trim().toLowerCase()).sort().join(",")';
    await client.evaluate('[...document.querySelectorAll(".ssw-preset")].find(b=>/SCOUTING/i.test(b.textContent)).click();true');
    await delay(80);
    await check('the Scouting preset really builds Scouting, not the default three', `${roleWords}.includes("scout")&&!${roleWords}.includes("reviewer")`);
    await client.evaluate('[...document.querySelectorAll(".ssw-preset")].find(b=>/VERIFIED/i.test(b.textContent)).click();true');
    await delay(80);
    await check('and Verified really builds the verifying five', `${roleWords}.includes("verifier")&&!${roleWords}.includes("scout")`);
    await client.evaluate('[...document.querySelectorAll(".ssw-preset")].find(b=>/TRIO/i.test(b.textContent)).click();true');
    await delay(80);
    await client.evaluate('__fixture.selectScope("none");true');await delay(70);
    await check('no active row (the app resting on the Dashboard) retains the existing scoped wizard and step', 'document.querySelector(".ssw-foot-status").textContent.startsWith("Step 2 of 4")');
    await client.evaluate('__fixture.selectScope("B");true');
    await until('!!document.querySelector("textarea")', 'B fresh mission');
    await check('B is blank at step 1 while A keeps its saved goal and step', 'document.querySelector("textarea").value===""&&document.querySelector(".ssw-foot-status").textContent.startsWith("Step 1 of 4")&&JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.goal==="Workspace A mission survives switching"&&JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.step==="agents"');
    await screenshot('workspace-b-fresh.png');
    await client.evaluate('__fixture.selectScope("A");true');
    await until('document.querySelector(".ssw-foot-status").textContent.startsWith("Step 2 of 4")', 'A restored roster');
    await check('returning to A restores its roster step without touching B', '!document.querySelector("textarea")&&!localStorage.getItem(__fixture.key("scope-B"))');
    await client.evaluate('document.querySelector(".ssw-foot .btn-secondary").click();true');
    await until('!!document.querySelector("textarea")', 'A mission restored');
    await check('A mission text is unchanged after returning from B', 'document.querySelector("textarea").value==="Workspace A mission survives switching"');
    await checkSpaceHidden('Scoped A wizard', 'A');
    await until('document.querySelector("textarea")?.value==="Workspace A mission survives switching"', 'scoped A draft returns after Space');
    await check('scoped draft returns unchanged after selecting another row', '__fixture.store.getState().activeKey==="row-A"&&document.querySelector("textarea").value==="Workspace A mission survives switching"');
    await until('!document.querySelector("textarea").matches(":disabled")', 'restored A folder revalidated before editing');
    await client.evaluate('__fixture.blockStorage=true;document.querySelector("textarea").focus();document.querySelector("textarea").select();true');await client.call('Input.insertText',{text:'A latest unsaved mission stays pinned'});
    await until('__fixture.hasPending()&&!!document.querySelector("[role=alert]")', 'storage failure is visible and pinned');
    await check('failed storage visibly warns and leaves latest A data in memory', '__fixture.blockedWrites>0&&document.querySelector("[role=alert]").textContent.includes("could not be saved")&&JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.goal!=="A latest unsaved mission stays pinned"');
    await client.evaluate('__fixture.selectScope("B");true');
    await until('document.querySelector("textarea")?.value===""', 'B remains empty after A write failure');
    await check('blocked-storage A does not leak into B', 'document.querySelector(".ssw-foot-status").textContent.startsWith("Step 1 of 4")&&!document.querySelector("[role=alert]")');
    await client.evaluate('__fixture.selectScope("A");true');
    await until('document.querySelector("textarea")?.value==="A latest unsaved mission stays pinned"', 'pinned A restored');
    await check('A restores its latest failed-save text on keyed remount', '!!document.querySelector("[role=alert]")&&__fixture.hasPending()');
    await client.evaluate('__fixture.setShow(false);true');await until('!document.querySelector(".ssw-root")','full panel unmount');
    await client.evaluate('__fixture.setShow(true);true');await until('document.querySelector("textarea")?.value==="A latest unsaved mission stays pinned"','full panel remount');
    await check('full panel remount retains pinned A without a successful disk write', '__fixture.hasPending()&&!!document.querySelector("[role=alert]")');
    await screenshot('workspace-a-storage-warning.png');
    await client.evaluate('__fixture.blockStorage=false;__fixture.flush();true');
    await check('storage recovery flush saves the latest A and releases its pin', '!__fixture.hasPending()&&JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.goal==="A latest unsaved mission stays pinned"');
    await until('!document.querySelector("textarea").matches(":disabled")', 'remounted A folder revalidated before editing');
    await client.evaluate('const field=document.querySelector("textarea");field.focus();field.setSelectionRange(field.value.length,field.value.length);true');await client.call('Input.insertText',{text:' plus final edit'});await until('document.querySelector("textarea").value.endsWith(" plus final edit")','final edit is present');
    await client.evaluate('__fixture.selectScope("B");true');await until('document.querySelector("textarea")?.value===""','last-edit B');
    await check('an immediate scope switch flushes the most recent A edit', 'JSON.parse(localStorage.getItem(__fixture.key("scope-A"))).value.goal.endsWith(" plus final edit")');
    await check('viewing and switching contexts never launches or attaches providers', '__fixture.forbidden.length===0&&__fixture.attached.length===0');
    await client.evaluate('__fixture.selectScope("A");true');
    await until('document.querySelector("textarea")?.value.endsWith(" plus final edit")','A before late foreign update');
    await client.evaluate('__fixture.wizardNode=document.querySelector(".ssw-root");__fixture.store.setState({view:"swarm",openedWorkspaceId:"scope-old",swarms:{"scope-old":{workspaceId:"scope-old"}}});true');
    await until('__fixture.store.getState().view==="wizard"','late foreign update repaired');
    await check('late old global Swarm view preserves the current draft DOM without attaching it', 'document.querySelector(".ssw-root")===__fixture.wizardNode&&document.querySelector("textarea").value.endsWith(" plus final edit")&&__fixture.attached.length===0&&__fixture.rendered.length===0');
    await client.evaluate('const saved=JSON.parse(localStorage.getItem(__fixture.key("scope-A")));saved.value={...saved.value,goal:"Legacy draft remains independent",step:"review",folderSelected:undefined};localStorage.setItem(__fixture.key(),JSON.stringify(saved));__fixture.store.setState({activeKey:"row-B",view:"swarm",openedWorkspaceId:"scope-B",swarms:{"scope-B":{workspaceId:"scope-B"},unowned:{workspaceId:"unowned"}}});true');
    await until('!!document.querySelector("[data-swarm-view=scope-B]")','launched scoped B view');
    await check('explicit scoped B owns its rendered record and controller attachment', '__fixture.store.getState().activeKey==="row-B"&&__fixture.attached.includes("scope-B")');
    await checkSpaceHidden('Scoped B saved record', 'B');
    await until('!!document.querySelector("[data-swarm-view=scope-B]")','scoped B record returns only on its row');
    await client.evaluate('__fixture.attached=[];__fixture.rendered=[];__fixture.selectScope("legacy");true');
    await until('!!document.querySelector("[data-chooser]")','legacy chooser after scoped B');
    await check('legacy selection never renders or attaches scoped B even transiently', '!document.querySelector("[data-swarm-view]")&&__fixture.attached.length===0&&__fixture.rendered.length===0&&__fixture.store.getState().activeKey==="row-legacy"');
    await client.evaluate('document.querySelector("[data-new-wizard]").click();true');
    await until('document.querySelector("textarea")?.value==="Legacy draft remains independent"','legacy own draft');
    await check('legacy draft survives returning from a launched scoped record', '!__fixture.attached.includes("scope-B")&&JSON.parse(localStorage.getItem(__fixture.key())).value.goal==="Legacy draft remains independent"');
    await check('legacy draft content is retained while folder confirmation is required', 'q("textarea").matches(":disabled")&&q(".ssw-foot-status").textContent.startsWith("Step 2 of 5")');
    await client.evaluate('__fixture.nextFolder="C:/fixture/project";q(".ssw-dir-browse").click();true');
    await until('!q("textarea").matches(":disabled")','legacy same-folder confirmation');
    await screenshot('legacy-own-draft.png');
    await checkSpaceHidden('Legacy Swarm wizard', 'legacy');
    await until('document.querySelector("textarea")?.value==="Legacy draft remains independent"','legacy draft returns after Space');
    await check('legacy row keeps its draft after Space hides the shared panel', '__fixture.store.getState().activeKey==="row-legacy"&&JSON.parse(localStorage.getItem(__fixture.key())).value.goal==="Legacy draft remains independent"');
    await client.evaluate('__fixture.store.getState().showChooser();true');
    await until('!!document.querySelector("[data-open-scoped]")','legacy chooser scoped action');
    await client.evaluate('document.querySelector("[data-open-scoped]").click();true');
    await until('!!document.querySelector("[data-swarm-view=scope-B]")','chooser activates scoped owner');
    await check('choosing a scoped saved record activates its owning row', '__fixture.store.getState().activeKey==="row-B"&&__fixture.calls.some(c=>c.name==="activateRow"&&c.key==="row-B")');
    await client.evaluate('__fixture.selectScope("legacy");true');
    await until('!!document.querySelector("[data-open-unowned]")','legacy chooser unowned action');
    await client.evaluate('document.querySelector("[data-open-unowned]").click();true');
    await until('!!document.querySelector("[data-swarm-view=unowned]")','legacy opens unowned record');
    await check('an unowned saved record reuses the current row without changing its retained draft', '__fixture.store.getState().activeKey==="row-legacy"&&__fixture.attached.includes("unowned")&&__fixture.forbidden.length===0');
    await client.evaluate('__fixture.setShow(false);true');
    await until('!document.querySelector(".ssw-root")&&!document.querySelector("[data-chooser]")', 'panel down before the arrival case');
    await client.evaluate('__fixture.store.setState({activeKey:"row-A",view:null,openedWorkspaceId:null});__fixture.setShow(true);true');
    await until('!!document.querySelector(".ssw-root")', 'retained scope A resumes');
    await check('returning to an exact retained row restores only its own draft', 'document.querySelector("textarea")?.value==="A latest unsaved mission stays pinned plus final edit"&&!document.querySelector("[data-chooser]")');
    await client.evaluate('__fixture.store.setState(s=>({entries:[...s.entries,{key:"row-C",kind:"swarm",contents:["swarm"],swarmWorkspaceId:"scope-C"}],activeKey:"row-C"}));true');
    await until('!!document.querySelector("[data-chooser]")', 'new scope C chooses');
    await check('a genuinely new scoped row offers saved swarms instead of an unrelated draft', '!!document.querySelector("[data-chooser]")&&!document.querySelector(".ssw-root")&&!localStorage.getItem(__fixture.key("scope-C"))');
    await checkSpaceHidden('Scoped saved-swarm chooser', 'C');
    await until('!!document.querySelector("[data-chooser]")','scoped chooser returns only on owning row');
    await screenshot('scoped-arrival-chooser.png');
    await client.evaluate('document.querySelector("[data-new-wizard]").click();true');
    await until('!!document.querySelector(".ssw-root")', 'scoped new mission from the chooser');
    await check('New on the fresh chooser creates only its empty scoped wizard', 'document.querySelector("textarea")?.value===""&&!document.querySelector("[data-chooser]")');
    await client.evaluate('__fixture.root.unmount();true');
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
