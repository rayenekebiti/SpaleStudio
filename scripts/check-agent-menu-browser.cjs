// The Agent menu of a tile's chat, in isolated Chromium: installed CLIs, model shortcuts under them, adding and
// removing shortcuts, and what a pick hands to the tile. CLI detection and CLI capabilities are mocked.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-agent-menu-'));
const theme = process.argv.includes('--light') ? 'light' : 'dark';
const port = 5238;
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome) throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });

const fixtureHtml = String.raw`<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><title>Agent menu</title>
<style>html,body{margin:0;height:100%;background:var(--bg-primary)}#root{height:100%;display:flex;flex-direction:column;justify-content:flex-end}</style></head><body><div id="root"></div><script type="module">
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';
import React from 'react';import {createRoot} from 'react-dom/client';
const models={
 claude:[{id:'claude-opus-4-5',label:'Opus 4.5',isDefault:true,efforts:[]},{id:'claude-sonnet-4-5',label:'Sonnet 4.5',efforts:[]},{id:'claude-haiku-4-5',label:'Haiku 4.5',efforts:[]}],
 codex:[{id:'gpt-5.1-codex',label:'GPT-5.1 Codex',isDefault:true,efforts:[]},{id:'gpt-5.1-codex-mini',label:'GPT-5.1 Codex Mini',efforts:[]}],
 gemini:[]};
const f=window.__fixture={picked:[]};
window.spalestudio=new Proxy({
 cliCapabilities:async id=>({cli:id,installed:true,checkedAt:Date.now(),model:{flag:'--model',separator:' ',choices:[],suggestions:[],help:'',source:'help'},chat:{modelsSource:'cli',models:models[id]||[]}}),
 onCliCapabilities:()=>()=>{},
},{get(target,key){if(key in target)return target[key];if(typeof key!=='string'||key==='then')return undefined;return(...args)=>key.startsWith('on')?()=>{}:Promise.resolve(null);}});
localStorage.clear();
const {AgentChip}=await import('/components/terminal/agent-menu.tsx');
await import('/components/terminal/agent-session-gui.css');
const bar=(chip)=>React.createElement('div',{style:{padding:'10px'}},React.createElement('div',{className:'asg-composer'},React.createElement('div',{className:'asg-composer-footer'},React.createElement('div',{className:'asg-composer-controls'},chip))));
createRoot(document.getElementById('root')).render(React.createElement('section',{className:'asg',style:{height:'100%',display:'flex',flexDirection:'column',justifyContent:'flex-end'}},
 bar(React.createElement('span',{id:'locked'},React.createElement(AgentChip,{sessionId:'s0',provider:'codex',providerName:'Codex'}))),
 bar(React.createElement('span',{id:'live'},React.createElement(AgentChip,{sessionId:'s1',provider:'claude',providerName:'Claude',onSwitch:c=>f.picked.push(c)})))));
f.rows=()=>[...document.querySelectorAll('.agent-menu .agent-menu-item, .agent-menu .agent-menu-group')].map(e=>(e.classList.contains('agent-menu-item--model')?'  ':'')+(e.querySelector('.asg-menu-row-title')?.textContent??e.textContent).trim());
f.click=(selector,text)=>{const el=[...document.querySelectorAll(selector)].find(e=>text===undefined||e.textContent.trim().startsWith(text));if(!el)return false;el.click();return true;};
f.ready=true;
</script></body></html>`;

const results = { at: new Date().toISOString(), theme, checks: [], failures: [], errors: [] };
let server, browser, client;

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const packet = JSON.parse(e.data);
    if (packet.id && pending.has(packet.id)) { const waiter = pending.get(packet.id); pending.delete(packet.id); packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result); }
    else if (packet.method === 'Runtime.exceptionThrown') results.errors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function settle(expression, ms = 3000) {
  for (let waited = 0; waited < ms; waited += 50) { if (await client.evaluate(expression)) return true; await delay(50); }
  return false;
}
async function check(name, expression) {
  const ok = await settle(expression, 1500);
  if (ok) { results.checks.push(name); console.log('PASS ' + name); return; }
  const value = await client.evaluate('JSON.stringify(__fixture.rows())').catch(() => null);
  results.failures.push({ name, rows: value });
  console.log('FAIL ' + name + ' [' + value + ']');
}
const shot = async name => { const r = await client.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(artifact, name + '.png'), Buffer.from(r.data, 'base64')); };
const click = (selector, text) => client.evaluate(`__fixture.click(${JSON.stringify(selector)}${text === undefined ? '' : ',' + JSON.stringify(text)})`);
const rows = expected => `JSON.stringify(__fixture.rows())===${JSON.stringify(JSON.stringify(expected))}`;

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn',
    plugins: [{ name: 'agent-menu-fixture', enforce: 'pre', load(id) {
      if (id.split('?')[0].replaceAll('\\', '/').endsWith('/src/renderer/lib/installed-clis.ts')) return 'export const useInstalledClis=()=>({claude:true,codex:true,gemini:true});';
    }, configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url?.split('?')[0] !== '/__agent-menu.html') return next();
        try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, fixtureHtml)); } catch (error) { next(error); }
      });
    } }] });
  await server.listen();
  const profile = path.join(artifact, 'chrome-profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  browser.stderr.on('data', data => fs.appendFileSync(path.join(artifact, 'chrome.log'), data));
  let target;
  for (let n = 0; n < 100 && !target; n++) {
    try {
      const cdpPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      target = (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()).find(t => t.type === 'page');
    } catch { }
    if (!target) await delay(100);
  }
  if (!target) throw Error('Chromium did not open a page');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 520, height: 620, deviceScaleFactor: 2, mobile: false });
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__agent-menu.html' });
  if (!(await settle('window.__fixture?.ready===true', 30000))) throw Error('Fixture did not load: ' + results.errors.join('\n'));

  await check('a tile that cannot switch shows its agent locked', `document.querySelector('#locked .asg-chip').disabled && !!document.querySelector('#locked .asg-chip-lock')`);
  await click('#live .asg-chip');
  await check('the menu lists the installed agents, the running one first and marked', `${rows(['Claude', 'Codex', 'Gemini'])} && document.querySelector('.agent-menu .asg-menu-row[aria-current="true"]')?.textContent.includes('Running in this tile')`);
  await shot('1-open');
  await click('.agent-menu-add');
  await check('adding starts on the running agent and lists its models', `document.querySelector('.agent-menu-cli[aria-checked="true"]')?.textContent==='Claude' && [...document.querySelectorAll('.agent-menu-toggle')].map(e=>e.textContent.trim()).join('|')==='Claude, default model|Opus 4.5Default|Sonnet 4.5|Haiku 4.5'`);
  await click('.agent-menu-toggle', 'Sonnet 4.5');
  await click('.agent-menu-toggle', 'Opus 4.5');
  await click('.agent-menu-cli', 'Codex');
  await check('another agent shows its own models', `[...document.querySelectorAll('.agent-menu-toggle')].some(e=>e.textContent.includes('GPT-5.1 Codex Mini'))`);
  await click('.agent-menu-toggle', 'GPT-5.1 Codex Mini');
  await check('each picked model becomes a shortcut under its agent', rows(['Claude', '  Sonnet 4.5', '  Opus 4.5', 'Codex', '  GPT-5.1 Codex Mini', 'Gemini']));
  await click('.agent-menu-cli', 'Gemini');
  await check('an agent with no model list says so', `document.querySelector('.agent-menu-note')?.textContent==='Gemini gives no model list here.'`);
  await shot('2-adding');
  await click('.agent-menu-cli', 'Claude');
  await click('.agent-menu-toggle', 'Opus 4.5');
  await check('unticking a model removes its shortcut', rows(['Claude', '  Sonnet 4.5', 'Codex', '  GPT-5.1 Codex Mini', 'Gemini']));
  await click('.agent-menu-done');
  await check('Done closes the adding part and keeps the menu open', `!document.querySelector('.agent-menu-adder') && !!document.querySelector('.agent-menu-add')`);
  await check('the running agent cannot be taken off the list', `![...document.querySelectorAll('.agent-menu-item')][0].querySelector('.agent-menu-remove')`);
  await click('.agent-menu-remove[aria-label="Take Codex off this list"]');
  await check('taking an agent off keeps its shortcuts under its name', rows(['Claude', '  Sonnet 4.5', 'Codex', '  GPT-5.1 Codex Mini', 'Gemini']) + ` && !!document.querySelector('.agent-menu-group')`);
  await click('.agent-menu-add');
  await click('.agent-menu-cli', 'Codex');
  await click('.agent-menu-toggle', 'Codex, default model');
  await check('ticking its default model puts the agent back', `!document.querySelector('.agent-menu-group') && [...document.querySelectorAll('.agent-menu-item')].filter(e=>!e.classList.contains('agent-menu-item--model')).length===3`);
  await click('.agent-menu-done');
  await click('.agent-menu-remove[aria-label="Remove Claude · Sonnet 4.5"]');
  await check('the × on a shortcut removes it', rows(['Claude', 'Codex', '  GPT-5.1 Codex Mini', 'Gemini']));
  await check('the menu stays inside the window', `(()=>{const r=document.querySelector('.agent-menu').getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`);
  await check('the arrow keys walk the list, round at both ends', `(()=>{const key=k=>document.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));const list=[...document.querySelectorAll('.agent-menu .asg-menu-row')].filter(e=>!e.disabled);key('ArrowDown');const a=document.activeElement;key('ArrowDown');const b=document.activeElement;key('ArrowUp');const c=document.activeElement;key('ArrowUp');const d=document.activeElement;const r=[list.length>=3,a===list[0],b===list[1],c===list[0],d===list[list.length-1]];return r.every(Boolean)||JSON.stringify(r)})()`);
  await shot('3-list');
  await click('.agent-menu-item--model .asg-menu-row', 'GPT-5.1 Codex Mini');
  await check('a shortcut starts its agent on its model and closes the menu', `!document.querySelector('.agent-menu') && __fixture.picked.length===1 && __fixture.picked[0].cli==='codex' && __fixture.picked[0].model==='gpt-5.1-codex-mini' && __fixture.picked[0].label==='Codex · GPT-5.1 Codex Mini' && !!__fixture.picked[0].shortcutId`);
  await click('#live .asg-chip');
  await click('.agent-menu .asg-menu-row', 'Claude');
  await check('picking the running agent changes nothing', `!document.querySelector('.agent-menu') && __fixture.picked.length===1`);
  await check('shortcuts are kept', `JSON.parse(localStorage.getItem('spale.agent-shortcuts')).shortcuts.map(s=>s.cli+':'+s.model).join(',')==='codex:gpt-5.1-codex-mini'`);
  if (results.errors.length) results.failures.push({ name: 'page errors', errors: results.errors });
}

main().catch(error => { results.failures.push({ name: 'run', error: String(error?.stack || error) }); console.log('FAIL ' + (error?.message || error)); })
  .finally(async () => {
    try { client?.close(); } catch { }
    try { browser?.kill(); } catch { }
    try { await server?.close(); } catch { }
    fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ pass: !results.failures.length, checks: results.checks.length, failed: results.failures.length, artifact }));
    process.exit(results.failures.length ? 1 : 0);
  });
