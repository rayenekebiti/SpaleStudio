const fixtureHtml = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import{create}from'zustand';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';
window.__fixture={};const f=window.__fixture;localStorage.setItem('spale_lang','sr');
f.store=create(()=>({settings:{},loaded:true,snapshot:{settings:{maxLogicalAgents:100}},swarms:{},sessions:[]}));
window.spalestudio=new Proxy({},{get:(_,k)=>typeof k==='string'&&/^on[A-Z]/.test(k)?()=>()=>{}:undefined});
f.swarm={workspaceId:'ws',status:'active',rootPath:'C:/fixture',agents:[{id:'coord',label:'Coordinator 1',role:'coordinator',agentType:'codex',status:'running'}]};
f.calls=0;f.closes=0;f.behavior='reject';f.add=async()=>{f.calls++;if(f.behavior==='reject')throw Error('CLI could not start: fixture failure');if(f.behavior==='null')return null;if(f.behavior==='deferred')return new Promise(resolve=>f.resolve=resolve);return 'new-agent';};
const{SwarmAddAgentDialog}=await import('/components/swarm/SwarmAddAgentDialog.tsx');
const{setLang,t,useLang,useT}=await import('/lib/i18n.ts');f.setLang=setLang;f.t=t;function LanguageProbe(){const lang=useLang();const text=useT();return React.createElement('p',{id:'language-probe'},lang+':'+text('common.cancel')+':'+text('android.files'));}
function Fixture(){const[open,setOpen]=React.useState(true);f.open=()=>setOpen(true);return open?React.createElement(SwarmAddAgentDialog,{swarm:f.swarm,onClose:()=>{f.closes++;setOpen(false);}}):React.createElement('p',null,'Dialog closed');}
createRoot(document.getElementById('root')).render(React.createElement(React.Fragment,null,React.createElement(LanguageProbe),React.createElement(Fixture)));f.ready=true;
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
  const overrides = { useCliCaps: '()=>({installed:true})', SWARM_SELECT_AGENT_EVENT: JSON.stringify('spalestudio:swarm-select-agent') };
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
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-add-agent-'));
const port = 5201;
let cdpPort;
const candidates = process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real add dialog, AgentSlotRow and localisation in Chromium. Controller startup and stores are fixtures; native startup rollback is verified by the controller owner.', checks: [], measurements: [], errors: [], cleanup: {} };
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
async function screenshot(name) { const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(artifact, name), Buffer.from(shot.data, 'base64')); }
async function main() {
    const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
    server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'swarm-board-fixture', enforce: 'pre', load(id) {
      const clean=id.split('?')[0].replaceAll('\\','/');
      if(clean.includes('/src/renderer/stores/')&&clean.endsWith('.ts')&&!clean.endsWith('/subagent-store.ts'))return{code:storeStubFor(clean),map:null};
      if(clean.endsWith('/lib/swarm/controller.ts'))return{code:"export const swarmController={addAgent:(...a)=>window.__fixture.add(...a)};",map:null};
      if(clean.endsWith('/lib/notify/index.ts'))return{code:'export const isAway=()=>false;export const isWatching=()=>true;export const markReadOn=()=>{};export const onWindowStateChange=()=>()=>{};export const unreadFromAgents=()=>[];export const chatGlows=()=>false;export const noteBoardUserAction=()=>{};export const noteUserAction=()=>{};export const raise=()=>{};export const goToTarget=()=>{};export const startNotifications=()=>()=>{};export const playChime=()=>{};export const watchBoardProject=()=>()=>{};',map:null};
      if(clean.endsWith('/terminal/TerminalPanel.tsx'))return{code:'export const TerminalPanel=()=>null;',map:null};
      if(clean.endsWith('/swarm/SwarmDock.tsx'))return{code:'export const SwarmDock=()=>null;export const AgentDetailPane=()=>null,PlanPane=()=>null,ChatPane=()=>null,ActivityPane=()=>null,RosterPane=()=>null,MemoryPane=()=>null,GitPane=()=>null,MessageModal=()=>null;export const useSwarmMemoryUnread=()=>0;',map:null};
      if(clean.endsWith('/swarm/PlanChangeCard.tsx'))return{code:'export const SwarmPlanChanges=()=>null;',map:null};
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
    await until('!!window.__fixture?.ready && !!document.querySelector(".swadd-card")', 'the add dialog');
    const screen=()=>client.evaluate('document.querySelector(".swadd-card")?.innerText');
    const submit=()=>client.evaluate('document.querySelector(".swadd-actions button:last-child").click()');
    check('dialog title uses English dictionary entry',(await screen()).includes('Add agent'));
    check('persisted Serbian preference migrates before rendering',await client.evaluate('localStorage.getItem("spale_lang")==="en"'));
    check('global language hooks render English after legacy startup',await client.evaluate('document.getElementById("language-probe").textContent==="en:Cancel:Files"'));
    await screenshot('add-agent-initial.png');
    await submit();
    await until('document.querySelector("[role=alert]")?.textContent.includes("fixture failure")','startup rejection visible');
    check('rejection leaves dialog open without success callback',await client.evaluate('!!document.querySelector(".swadd-card") && window.__fixture.closes===0'));
    check('failure retains the selected reports-to agent',await client.evaluate('document.querySelector(".swadd-report select").value==="Coordinator 1"'));
    check('failure enables retry',await client.evaluate('!document.querySelector(".swadd-actions button:last-child").disabled'));
    await screenshot('add-agent-failed.png');
    await client.evaluate('window.__fixture.behavior="null"');await submit();
    await until('document.querySelector("[role=alert]")?.textContent.includes("could not be added")','null failure visible');
    check('null result never closes dialog',await client.evaluate('window.__fixture.closes===0'));
    await client.evaluate('window.__fixture.setLang("sr")');
    check('legacy setter cannot restore Serbian output or preference',await client.evaluate('window.__fixture.t("common.cancel")==="Cancel" && window.__fixture.t("android.files")==="Files" && localStorage.getItem("spale_lang")==="en" && document.getElementById("language-probe").textContent==="en:Cancel:Files"'));
    check('legacy language override keeps dictionary English',await client.evaluate('window.__fixture.t("common.cancel",undefined,"sr")==="Cancel"'));
    const language=await screen();
    check('the complete dialog stays consistent with English swarm cards',language.includes('Add agent')&&language.includes('Reports to')&&language.includes('Cancel')&&!/Dodaj|Odgovara|Otka?i|Pokre?em|Dostignut|swarm\.add\./.test(language));
    await client.evaluate('window.__fixture.behavior="deferred";window.__fixture.before=window.__fixture.calls;document.querySelector(".swadd-actions button:last-child").click();document.querySelector(".swadd-actions button:last-child").click()');
    await until('!!window.__fixture.resolve','pending start');
    check('double submit starts one request',await client.evaluate('window.__fixture.calls===window.__fixture.before+1'));
    check('pending start disables both actions',await client.evaluate('[...document.querySelectorAll(".swadd-actions button")].every(b=>b.disabled)'));
    await client.evaluate('document.querySelector(".swadd-card").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));window.__fixture.resolve(null)');
    await until('!document.querySelector(".swadd-actions button:last-child").disabled','failed pending request settled');
    check('escape during startup does not imply success',await client.evaluate('window.__fixture.closes===0'));
    await client.evaluate('window.__fixture.behavior="success"');await submit();
    await until('!document.querySelector(".swadd-card")','successful result closes dialog');
    check('successful result closes exactly once',await client.evaluate('window.__fixture.closes===1'));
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
