const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const repo = path.resolve(__dirname, '..');
const artifactArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const artifact = artifactArg ? path.resolve(artifactArg) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-swarm-usage-'));
fs.mkdirSync(artifact, { recursive: true });
const port = 5216;
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const fixtureHtml = String.raw`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Swarm usage</title>
<style>html,body{height:100%;margin:0}#root{min-height:100%;padding:18px 20px;box-sizing:border-box;background:var(--bg-primary,#141414)}</style></head>
<body><main id="root"></main><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';import '/components/swarm/swarm-styles.css';import '/components/terminal/agent-session-gui.css';
const f=window.__fixture={limits:[],accounts:[]};
const H=3600000,now=Date.now();
const speed=(tokensPerSec,samples)=>({tokensPerSec,last:tokensPerSec,samples,exact:true,models:[]});
const use=(input,output,cacheRead,cacheWrite,model,sp)=>({input,output,cacheRead,cacheWrite,fresh:input+output+cacheWrite,total:input+output+cacheWrite+cacheRead,model,source:'fixture',at:now,...(sp?{speed:sp}:{})});
const agent=(id,label,agentType,usage,over={})=>({id,workspaceId:'ws',label,role:'builder',agentType,autoApprove:false,launchMode:'normal',status:'done',usage,...over});
// The 2026-11-12 "game" swarm, exactly as its three Claude transcripts read (per message, not per line).
f.game=[
 agent('g1','Coordinator 1','claude',use(130,31759,5335454,87283,'claude-fable-5-2',speed(68,63))),
 agent('g2','Builder 1','claude',use(458,563699,97964144,711316,'claude-opus-5-5',speed(103,62))),
 agent('g3','Reviewer 1','claude',use(226,76099,24621022,330608,'claude-opus-5-5',speed(92,107))),
];
// Four CLIs, and two Claude agents on two different accounts.
f.mixed=[
 agent('m1','Coordinator 1','claude',use(120,20000,900000,40000,'claude-opus-5-5',speed(80,10)),{status:'running',sessionId:'s1'}),
 agent('m2','Builder 1','claude',use(300,150000,8000000,200000,'claude-opus-5-5',speed(100,10))),
 agent('m3','Builder 2','codex',use(131446,23861,4055168,0,'gpt-6-astra')),
 agent('m4','Scout 1','opencode',use(16583,2278,158208,0,'k3.1-pro')),
 agent('m5','Reviewer 1','gemini',undefined),
];
const win=(id,kind,label,usedPercent,minutes,left)=>({id,kind,label,usedPercent,windowMinutes:minutes,resetsAt:now+left});
f.answers={
 'claude:own':{status:'ok',plan:'Max',windows:[win('five','session','5-hour',12,300,2*H),win('week','weekly','Weekly',9,10080,90*H)]},
 'claude:acct-work':{status:'ok',plan:'Pro',windows:[win('five','session','5-hour',86,300,H),win('week','weekly','Weekly',40,10080,60*H)]},
 'codex:own':{status:'ok',plan:'Plus',windows:[win('five','session','5-hour',100,300,H),win('week','weekly','Weekly',64,10080,30*H)]},
};
window.spalestudio={
 usageLimits:async input=>{f.limits.push(input.cli+':'+input.account);await new Promise(r=>setTimeout(r,5));return {...(f.answers[input.cli+':'+input.account]??{status:'none',windows:[]}),checkedAt:Date.now()};},
 cliAccounts:async op=>{f.accounts.push(op);return {ok:true,accounts:[{id:'acct-work',cli:'claude',name:'Work Pro',kind:'login'}],active:{},scopes:{'swarm:m2':'acct-work'}};},
 chatThreads:async()=>({ok:true}),onChatEvent:()=>()=>{},
};
const {SwarmTokens,SwarmPlanLimits}=await import('/components/swarm/SwarmUsage.tsx');
const e=React.createElement;
// The header's run line, as SwarmHeader lays it out around these two.
const Line=({agents,state,counts,tasks})=>e('header',{className:'ssv-header',style:{marginBottom:28}},e('div',{className:'ssv-bar'},e('div',{className:'ssv-run'},
 e('span',{className:'ssv-runtime'},state),
 e('span',{className:'ssv-tally'},e('span',null,e('b',null,agents.length),' agents'),...counts.map(([n,word])=>e('span',{key:word},e('b',null,n),' ',word)),e(SwarmTokens,{agents})),
 e('span',{className:'ssv-tasks'},e('span',null,tasks)),
 e(SwarmPlanLimits,{agents}))));
createRoot(document.getElementById('root')).render(e(React.Fragment,null,
 e('div',{id:'game'},e(Line,{agents:f.game,state:'Done',counts:[[3,'done']],tasks:'7 of 7 tasks'})),
 e('div',{id:'mixed'},e(Line,{agents:f.mixed,state:'Running',counts:[[1,'working'],[4,'done']],tasks:'3 of 9 tasks'}))));
f.marks=scope=>[...document.querySelectorAll(scope+' .ssv-limit')].map(m=>m.classList.contains('ssv-limit--none')?'none':(m.querySelector('.limit-chip b')?.textContent??m.querySelector('.limit-chip > span')?.textContent??'?'));
f.ready=true;
</script></body></html>`;

const results = { at: new Date().toISOString(), checks: [], errors: [] };
let server, browser, client;
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const packet = JSON.parse(event.data);
    if (packet.id) {
      const waiter = pending.get(packet.id);
      if (waiter) { pending.delete(packet.id); clearTimeout(waiter.timer); packet.error ? waiter.reject(Error(packet.error.message)) : waiter.resolve(packet.result); }
    } else if (packet.method === 'Runtime.exceptionThrown') results.errors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function until(expression, label) { for (let n = 0; n < 100; n++) { if (await client.evaluate(expression) === true) return; await delay(50); } throw Error('Timeout: ' + label + ' [' + JSON.stringify(await client.evaluate(expression)) + ']'); }
async function check(name, expression) { const value = await client.evaluate(expression); assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']'); results.checks.push(name); console.log('PASS ' + name); }
const click = selector => client.evaluate('(()=>{const e=document.querySelector(' + JSON.stringify(selector) + ');if(!e)throw Error("missing "+' + JSON.stringify(selector) + ');e.click();return true})()');
async function screenshot(name) {
  for (const theme of ['graphite', 'void', 'light']) {
    await client.evaluate('document.documentElement.dataset.theme=' + JSON.stringify(theme) + ';true');
    await delay(300);
    const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(artifact, name + '-' + theme + '.png'), Buffer.from(shot.data, 'base64'));
  }
  await client.evaluate('document.documentElement.dataset.theme="graphite";true');
}

async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn', optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'zustand'] }, plugins: [{ name: 'swarm-usage-fixture', configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__swarm-usage.html') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await vite.transformIndexHtml(req.url, fixtureHtml)); } catch (error) { next(error); }
    });
  } }] });
  await server.listen();
  const profile = path.join(artifact, 'profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1100,420', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target, cdp;
  for (let n = 0; n < 80 && !target; n++) {
    try { cdp = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); target = (await (await fetch('http://127.0.0.1:' + cdp + '/json/list')).json()).find(t => t.type === 'page'); } catch { }
    if (!target) await delay(100);
  }
  assert.ok(target, 'browser target');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 420, deviceScaleFactor: 1, mobile: false });
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__swarm-usage.html' });
  await until('window.__fixture?.ready===true&&!!document.querySelector("#game .ssv-tokens")', 'fixture');
  await until('__fixture.marks("#game").join("|")==="12%"&&__fixture.marks("#mixed").filter(m=>m.endsWith("%")).length===3', 'limits read');

  await check('tokens are said as what went in and what came out, with the speed beside the output it measures', '(()=>{const t=document.querySelector("#game .ssv-tokens").textContent.replace(/\\s+/g," ").trim();return t==="1.1M in · 672k out · 88 tok/s"||t})()');
  await check('in and out together are the fresh figure the cards show: 1.8M, with nothing counted twice', '(()=>{const u=__fixture.game.map(a=>a.usage),i=u.reduce((n,x)=>n+x.input+x.cacheWrite,0),o=u.reduce((n,x)=>n+x.output,0);return (i===1130021&&o===671557&&i+o===1801578)||[i,o]})()');
  await check('the tooltip says what each half is made of and what is not counted', '(()=>{const t=document.querySelector("#game .ssv-tokens").title;return (t.includes("1.1M in: 814 new input, 1.1M written to the cache")&&t.includes("672k out: generated, thinking included")&&t.includes("127.9M re-read from cache")&&t.includes("129.7M processed in all")&&t.includes("88 tok/s: generation speed")&&!/Codex|OpenCode/.test(t))||t})()');
  await check('the three figures stay on one line', 'getComputedStyle(document.querySelector("#game .ssv-tokens")).whiteSpace==="nowrap"');

  await check('one CLI on one account is one mark: the CLI\'s own, a meter and the fullest window', '(()=>{const m=document.querySelectorAll("#game .ssv-limit");const chip=m[0].querySelector(".limit-chip--mark");return (m.length===1&&!!chip.querySelector("img,svg")&&!!chip.querySelector(".limit-meter")&&chip.querySelector("b").textContent==="12%"&&!/Weekly|5-hour/.test(chip.textContent))||m.length})()');
  await check('the mark says in words what the meter shows, for the pointer and for a reader', '(()=>{const c=document.querySelector("#game .limit-chip--mark");return (/Max/.test(c.title)&&/5-hour 12% used/.test(c.title)&&/5-hour 12% used/.test(c.getAttribute("aria-label")))||c.title})()');
  await check('it reads the account the agents run on', '__fixture.limits.includes("claude:own")&&__fixture.accounts.includes("list")');
  await screenshot('line-game');

  await check('a mixed swarm has a mark per CLI and account in use, in roster order', '(()=>{const m=__fixture.marks("#mixed").join("|");return m==="12%|86%|100%|none|none"||m})()');
  await check('each account is asked for itself: the agent pointed at another account is not read from the default', '["claude:own","claude:acct-work","codex:own"].every(k=>__fixture.limits.includes(k))&&!__fixture.limits.some(k=>k.startsWith("opencode")||k.startsWith("gemini"))');
  await check('a window near its end and one that ran out are toned, the calm one is not', '(()=>{const t=[...document.querySelectorAll("#mixed .limit-chip--mark b")].map(b=>b.dataset.tone);return t.join("|")==="calm|near|out"||t})()');
  await check('a CLI whose plan cannot be read keeps its mark, set back, and says so with its model', '(()=>{const n=[...document.querySelectorAll("#mixed .ssv-limit--none")];return (n.length===2&&/no plan limit can be read/.test(n[0].title)&&/k3\\.1-pro/.test(n[0].title)&&/Scout 1/.test(n[0].title)&&/Reviewer 1/.test(n[1].title)&&Number(getComputedStyle(n[0]).opacity)<1)||n.map(x=>x.title)})()');
  await check('the account button follows a CLI\'s marks once, not once per account', 'document.querySelectorAll("#mixed .acct-chip").length===2&&document.querySelectorAll("#mixed .ssv-limit:nth-child(1) .acct-chip").length===0');
  await check('with more than one CLI the tooltip says what each spent', '(()=>{const t=document.querySelector("#mixed .ssv-tokens").title;return (/Codex[^\\n]*: 131k in, 24k out/.test(t)&&/OpenCode[^\\n]*: 17k in, 2\\.3k out/.test(t)&&/Claude[^\\n]*: 240k in, 170k out/.test(t))||t})()');
  await check('the run line is one row at this width, limits at its end', '(()=>{const run=document.querySelector("#mixed .ssv-run").getBoundingClientRect(),lim=document.querySelector("#mixed .ssv-limits").getBoundingClientRect();return (run.height<=30&&lim.right<=run.right+1&&lim.width<380)||[run.height,lim.width]})()');
  await screenshot('line-mixed');

  await click('#mixed .ssv-limit:nth-child(2) .limit-chip');
  await until('!!document.querySelector(".limit-menu .limit-row")', 'card open');
  await check('a mark\'s card names the CLI, the plan, the account and the agents that draw on it', '(()=>{const m=document.querySelector(".limit-menu"),h=m.querySelector(".limit-head-text");return (/Pro/.test(h.querySelector("strong").textContent)&&h.querySelector("span").textContent==="Work Pro"&&m.querySelector(".limit-used").textContent==="Used byBuilder 1"&&m.querySelectorAll(".limit-row").length===2)||m.textContent})()');
  await screenshot('card');

  assert.deepEqual(results.errors, [], 'page errors');
  console.log(JSON.stringify({ pass: true, checks: results.checks.length, artifact }));
}

main().catch(error => {
  console.error('FAIL ' + (error && error.message ? error.message : error));
  if (results.errors.length) console.error('Page errors: ' + JSON.stringify(results.errors, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  try { client?.close(); } catch { }
  try { browser?.kill(); } catch { }
  try { await server?.close(); } catch { }
});
