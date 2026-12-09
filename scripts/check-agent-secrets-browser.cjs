const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const repo = path.resolve(__dirname, '..'), artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-agent-secret-ui-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let server, browser, client;
const checks = [], errors = [];
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);

const html = `<!doctype html><html data-theme="dark"><head></head><body><textarea id="term"></textarea><div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
await import('/src/renderer/styles/tokens.css');
await import('/src/renderer/styles/themes.css');
await import('/src/renderer/styles/global.css');
const f = window.f = { requests: [], saved: [], answers: [], forgotten: [], toasts: [], listener: null, fail: false, failText: 'That saved key could not be read.', forgetFail: false, gone: false, readFail: false,
  emit() { f.listener?.(); },
  ask(extra = {}) { const n = f.requests.length + 1 + f.answers.length; f.requests.push({ id: 'r' + n, agent: 'Mia', cli: 'codex', workspace: 'Main', project: 'D:\\\\work\\\\demo', projectName: 'demo', label: 'Stripe test key', reason: 'Run the billing tests.', openedAt: Date.now(), closesAt: Date.now() + 600000, ...extra }); f.emit(); } };
window.spalestudio = {
  agentSecretPending: async () => { if (f.readFail) throw Error('no read'); return { requests: f.requests.map((r) => ({ ...r })), saved: f.requests.length ? f.saved : [] }; },
  agentSecretAnswer: async (id, answer) => {
    if (f.wait) await f.wait;
    if (f.gone) { f.requests = f.requests.filter((r) => r.id !== id); return { ok: false, error: 'This request is no longer open.' }; }
    if (f.fail) return { ok: false, error: f.failText };
    f.answers.push({ id, ...answer }); f.requests = f.requests.filter((r) => r.id !== id); f.emit(); return { ok: true, kept: null }; },
  agentSecretForget: async (name) => { if (f.forgetFail) return { ok: false, error: 'That key could not be removed.' }; f.forgotten.push(name); f.saved = f.saved.filter((k) => k.name !== name); return { ok: true }; },
  onAgentSecretChanged: (cb) => { f.listener = cb; return () => { f.listener = null; }; },
  nativeNotify: (...args) => f.toasts.push(args),
};
const { AgentSecretCard } = await import('/src/renderer/components/agent-secrets/AgentSecretCard.tsx');
const { useNativeOverlaySuppress } = await import('/src/renderer/components/browser/browser-store.ts');
f.suppressed = () => useNativeOverlaySuppress.getState();
createRoot(document.getElementById('root')).render(React.createElement(AgentSecretCard));
f.ready = true;
</script></body></html>`;

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let seq = 0; const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  return { call, close: () => ws.close(), eval: async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  } };
}
async function until(exp) { for (let n = 0; n < 120; n++) { if (await client.eval(exp)) return; await delay(50); } throw Error('Timeout: ' + exp + ' ' + errors.join('\n')); }
const settled = () => until('!document.querySelector(".agent-secret-close").disabled');
const escape = () => client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
async function check(name, exp) { await delay(60); assert.equal(await client.eval(exp), true, name); checks.push(name); console.log('PASS ' + name); }
async function click(selector) { await client.eval(`document.querySelector(${JSON.stringify(selector)}).click()`); await delay(70); }
async function key(selector, keyName) {
  await client.eval(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code: keyName, windowsVirtualKeyCode: keyName === 'Enter' ? 13 : keyName === 'Escape' ? 27 : 9 });
  await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code: keyName, windowsVirtualKeyCode: keyName === 'Enter' ? 13 : keyName === 'Escape' ? 27 : 9 });
  await delay(70);
}
async function press(text) {
  for (const ch of text) {
    await client.call('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch });
    await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
  }
}
async function enter() {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, text: '\r' });
  await client.call('Input.dispatchKeyEvent', { type: 'char', ...key, text: '\r' });
  await client.call('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}
async function clickOn(selector) {
  const at = await client.eval(`(()=>{const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await mouse('mouseMoved', at.x, at.y, 0);
  await mouse('mousePressed', at.x, at.y, 1); await mouse('mouseReleased', at.x, at.y, 1);
  await delay(70);
}
const type = (text) => client.eval(`(()=>{const el=document.querySelector('.agent-secret-field input');el.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}))})()`);
const mouse = (type, x, y, clickCount) => client.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
async function clickTwice(x, y, gap, second) {
  await mouse('mouseMoved', x, y, 0);
  await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y, 1);
  await delay(gap);
  await mouse('mousePressed', x, y, second); await mouse('mouseReleased', x, y, second);
  await delay(150);
}
async function tab(shift) {
  const modifiers = shift ? 8 : 0;
  await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers });
  await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers });
  await delay(30);
}
async function space() {
  const key = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 };
  await client.call('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: ' ' });
  await client.call('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  await delay(60);
}
const offPalette = `(()=>{const probe=document.createElement("i");document.body.append(probe);const allowed=["--text-primary","--text-secondary","--text-tertiary","--text-accent"].map(t=>{probe.style.color="var("+t+")";return getComputedStyle(probe).color});probe.remove();const walk=document.createTreeWalker(document.querySelector(".agent-secret-veil"),NodeFilter.SHOW_TEXT),wrong=[];while(walk.nextNode()){const el=walk.currentNode.parentElement;if(walk.currentNode.textContent.trim()&&!allowed.includes(getComputedStyle(el).color))wrong.push(el.className||el.tagName)}const input=document.querySelector(".agent-secret-field input");if(input&&!allowed.includes(getComputedStyle(input,"::placeholder").color))wrong.push("placeholder");return wrong.join()})()`;
const contrastOf = (pairs) => `(()=>{const rgb=c=>{const n=c.match(/[\\d.]+/g).map(Number).slice(0,3);return c.startsWith("color(")?n.map(v=>v*255):n};const lum=c=>{const [r,g,b]=rgb(c).map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b};const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05)};const out={};for(const [text,surface] of ${JSON.stringify(pairs)}){const t=document.querySelector(text),s=document.querySelector(surface);if(t&&s)out[text]=Math.round(ratio(getComputedStyle(t).color,getComputedStyle(s).backgroundColor)*100)/100}return out})()`;
async function shot(name) { await delay(200); const r = await client.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(artifact, name + '.png'), Buffer.from(r.data, 'base64')); }

(async () => {
  const FIXTURE = 'fixture-value-not-a-real-key';
  const { createServer } = await import('vite');
  server = await createServer({ configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'), server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'warn',
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', 'zustand'] },
    plugins: [{ name: 'agent-secret-fixture', configureServer(s) { s.middlewares.use((req, res, next) => { if (req.url?.startsWith('/__secret.html')) { s.transformIndexHtml('/__secret.html', html.replaceAll("import('/src/", "import('/@fs/" + repo.split(path.sep).join('/') + '/src/')).then((page) => { res.setHeader('content-type', 'text/html'); res.end(page); }, next); } else next(); }); } }] });
  await server.listen();
  const port = server.httpServer.address().port, profile = path.join(artifact, 'chromium');
  browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let n = 0; n < 150 && !fs.existsSync(portFile); n++) await delay(100);
  const debugPort = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0];
  const targets = await (await fetch('http://127.0.0.1:' + debugPort + '/json')).json();
  client = await connect(targets.find((t) => t.type === 'page'));
  await client.call('Runtime.enable'); await client.call('Page.enable');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__secret.html' });
  await until('window.f?.ready');

  await check('nothing shows while nobody asks', '!document.querySelector(".agent-secret-card")');
  await client.eval('f.saved=[{name:"anthropicApiKey",title:"Anthropic API key",forgettable:false},{name:"agentKey:stripe",title:"stripe",forgettable:true}];f.ask()');
  await until('!!document.querySelector(".agent-secret-card")');
  await shot('card');
  await check('the card names the agent, the project and what is asked', '(()=>{const t=document.querySelector(".agent-secret-card").innerText;return t.includes("Mia (Codex) needs a key")&&t.includes("demo")&&t.includes("Main")&&t.includes("Stripe test key")&&t.includes("Run the billing tests.")})()');
  await check('the whole path is on the card, not only in a hover title', '(()=>document.querySelector(".agent-secret-project").innerText==="D:\\\\work\\\\demo in Main")()');
  await check('what the agent wrote is marked as its own words, and Studio\'s mark is brighter than any of them', '(()=>{const s=document.querySelector(".agent-secret-said"),of=e=>getComputedStyle(e).color,mark=s.querySelector(".agent-secret-mark"),[label,reason]=s.querySelectorAll(".agent-secret-words");return s.getAttribute("aria-label")==="The agent\'s own words"&&mark.innerText==="The agent wrote this. Studio did not check it."&&of(mark)===of(document.querySelector(".agent-secret-card h2"))&&of(label)===of(document.querySelector(".agent-secret-project"))&&of(reason)===of(label)&&of(label)!==of(mark)})()');
  await check('the mark opens the box, and the words follow under For and Why, plain and behind a rule', '(()=>{const s=document.querySelector(".agent-secret-said"),k=[...s.children],mark=k[0],ask=k[1],weight=e=>Number(getComputedStyle(e).fontWeight),words=[...s.querySelectorAll(".agent-secret-words")],rule=getComputedStyle(ask);return k.length===2&&mark.classList.contains("agent-secret-mark")&&ask.tagName==="DL"&&[...ask.querySelectorAll("dt")].map(e=>e.innerText).join()==="For,Why"&&words[0].innerText==="Stripe test key"&&words[1].innerText==="Run the billing tests."&&weight(mark)>=550&&words.every(e=>weight(e)===400)&&rule.borderLeftStyle==="solid"&&parseFloat(rule.borderLeftWidth)>0&&mark.getBoundingClientRect().bottom<=words[0].getBoundingClientRect().top})()');
  await check('nothing the agent wrote can paint outside its box', '(()=>{const s=getComputedStyle(document.querySelector(".agent-secret-said")),d=[...document.querySelectorAll(".agent-secret-words")].map(e=>getComputedStyle(e));return s.contain.includes("paint")&&d.length===2&&d.every(e=>e.overflowY==="hidden")})()');
  await check('the card says what a file on this account cannot promise', '(()=>{const t=document.querySelector(".agent-secret-note").innerText;return t==="Goes once, as a private file, not through chat or the terminal. Other programs on your account can read it until deleted."&&!/only this agent|only your account/i.test(t)})()');
  const noteLines = '(()=>{const g=document.createRange();g.selectNodeContents(document.querySelector(".agent-secret-note span"));return new Set([...g.getClientRects()].map(r=>Math.round(r.top))).size})()';
  const noteFits = `${noteLines}===3&&(()=>{const f=document.querySelector(".agent-secret-card>footer").getBoundingClientRect(),n=document.querySelector(".agent-secret-note span").getBoundingClientRect();return f.height<=82&&n.top-f.top>=14})()`;
  await check('the note keeps to three lines with air above it', noteFits);
  await until('!!document.querySelector(".agent-secret-disc svg")');
  await check('a key mark is on a round panel in its own colour', '(()=>{const d=document.querySelector(".agent-secret-disc"),s=getComputedStyle(d),c=document.querySelector(".agent-secret-card");return !!d.querySelector("svg.agent-secret-icon")&&d.offsetWidth===64&&d.offsetHeight===64&&s.borderRadius==="50%"&&getComputedStyle(c).getPropertyValue("--tone").trim().toLowerCase()==="#ffb26b"&&s.backgroundColor!==getComputedStyle(c).backgroundColor})()');
  await check('the countdown reads what is left, beside the close button', '(()=>{const t=document.querySelector(".agent-secret-left"),a=t.getBoundingClientRect(),x=document.querySelector(".agent-secret-close").getBoundingClientRect();return /^(9:[0-5]\\d|10:00)$/.test(t.innerText)&&t.getAttribute("role")==="timer"&&/^Closes at /.test(t.getAttribute("aria-label"))&&a.right<=x.left&&x.left-a.right<=8&&a.top>=x.top&&a.bottom<=x.bottom})()');
  await settled();
  const tickFrom = await client.eval('(()=>{window.moved=[];window.watch=new MutationObserver(l=>l.forEach(m=>moved.push((m.target.nodeType===3?m.target.parentElement:m.target).className)));watch.observe(document.querySelector(".agent-secret-card"),{subtree:true,childList:true,characterData:true,attributes:true});return document.querySelector(".agent-secret-left").innerText})()');
  await delay(2200);
  await check('it counts down by itself, and a tick touches nothing but its digits', `(()=>{watch.disconnect();const s=t=>{const [m,c]=t.split(":").map(Number);return m*60+c},now=document.querySelector(".agent-secret-left").innerText,left=s(${JSON.stringify(tickFrom)})-s(now);return left>=1&&left<=3&&moved.length>0&&moved.every(c=>c==="agent-secret-left")})()`);
  await check('the card sits above everything in the app', 'getComputedStyle(document.querySelector(".agent-secret-veil")).zIndex==="100010"&&getComputedStyle(document.querySelector(".agent-secret-veil")).position==="fixed"');
  await check('native browser and device views are held under it', 'f.suppressed().count===1');
  await check('the value field is masked and unknown to autofill', '(()=>{const i=document.querySelector(".agent-secret-field input");return i.type==="password"&&getComputedStyle(i).webkitTextSecurity==="disc"&&i.autocomplete==="off"&&i.spellcheck===false&&i.dataset.lpignore==="true"&&i.hasAttribute("data-1p-ignore")})()');
  await check('the field is 44px tall with a lock and says what to do', '(()=>{const l=document.querySelector(".agent-secret-field"),i=l.querySelector("input");return l.offsetHeight===44&&!!l.querySelector("svg")&&i.placeholder==="Paste the key"&&i.getAttribute("aria-label")==="The key"&&!i.hasAttribute("value")})()');
  await check('focus stays off the field, so stray typing cannot become the value', 'document.activeElement===document.querySelector(".agent-secret-card")');
  await check('a saved key is never preselected and the box starts unchecked', '!document.querySelector(".agent-secret-confirm")&&!document.querySelector(".agent-secret-keep input").checked');
  await check('giving needs a value', 'document.querySelector(".agent-secret-give").disabled&&document.querySelector(".agent-secret-give").innerText==="Give key"');
  await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await check('Enter on a card that just opened answers nothing', 'f.answers.length===0&&!!document.querySelector(".agent-secret-card")');

  await type(FIXTURE);
  await check('the value is not in the page text or any attribute', `!document.documentElement.outerHTML.includes(${JSON.stringify(FIXTURE)})&&!document.body.innerText.includes(${JSON.stringify(FIXTURE)})`);
  await click('.agent-secret-keep input');
  await click('.agent-secret-card>footer .agent-secret-give');
  await check('the value goes to the native side once, with the save choice', `f.answers.length===1&&f.answers[0].action==="give"&&f.answers[0].value===${JSON.stringify(FIXTURE)}&&f.answers[0].keep===true`);
  await check('the card closes and leaves nothing behind', `!document.querySelector(".agent-secret-card")&&!document.documentElement.outerHTML.includes(${JSON.stringify(FIXTURE)})`);

  await client.eval('f.ask()'); await until('!!document.querySelector(".agent-secret-card")');
  await check('a new request starts empty', 'document.querySelector(".agent-secret-field input").value===""&&!document.querySelector(".agent-secret-keep input").checked');
  await click('.agent-secret-key');
  await shot('confirm');
  await check('the note keeps to three lines on the saved key step too', noteFits);
  await check('a saved key asks for confirmation by name, and has not gone anywhere', 'f.answers.length===1&&document.querySelector(".agent-secret-confirm").innerText==="Give Anthropic API key to Mia (Codex) for demo?"&&document.querySelector(".agent-secret-confirm strong").innerText==="Anthropic API key"&&document.querySelector(".agent-secret-card").innerText.includes("D:\\\\work\\\\demo in Main")');
  await click('.agent-secret-card>footer .agent-secret-quiet');
  await check('Back returns without answering', 'f.answers.length===1&&!document.querySelector(".agent-secret-confirm")');
  await click('.agent-secret-key');
  await check('the confirm button holds for a moment after a key is picked', '(()=>{const b=document.querySelector(".agent-secret-card>footer .agent-secret-give");return b.disabled&&b.innerText==="Give this key"})()');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give');
  await check('only the name crosses, after the confirmation', 'f.answers[1].action==="saved"&&f.answers[1].name==="anthropicApiKey"&&Object.keys(f.answers[1]).sort().join()==="action,id,name"');

  await client.eval('f.ask()'); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await click('.agent-secret-card>footer .agent-secret-quiet');
  await check('Refuse is its own answer', 'f.answers[2].action==="refuse"');

  await client.eval('f.ask()'); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await click('.agent-secret-close');
  await check('closing the card is an answer too', 'f.answers[3].action==="close"');

  await client.eval('f.ask()'); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await escape();
  await check('Escape closes it', 'f.answers[4].action==="close"');

  await client.eval('f.ask()'); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await click('.agent-secret-forget');
  await check('Forget asks first, by name, and has deleted nothing', '(()=>{const t=document.querySelector(".agent-secret-confirm").innerText;return f.forgotten.length===0&&t.startsWith("Forget stripe?")&&t.includes("Studio deletes it and cannot bring it back.")&&!document.querySelector(".agent-secret-said")&&!document.querySelector(".agent-secret-note")&&document.querySelector(".agent-secret-field").offsetHeight===0})()');
  await check('the confirm button holds for a moment here too', '(()=>{const b=document.querySelector(".agent-secret-card>footer .agent-secret-give");return b.disabled&&b.innerText==="Forget this key"})()');
  await click('.agent-secret-card>footer .agent-secret-quiet');
  await check('Back keeps the key', 'f.forgotten.length===0&&document.querySelectorAll(".agent-secret-forget").length===1');
  await until('!document.querySelector(".agent-secret-forget").disabled');
  await click('.agent-secret-forget');
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await check('Escape keeps it as well and answers nothing', 'f.forgotten.length===0&&f.answers.length===5&&!document.querySelector(".agent-secret-confirm")&&document.querySelector(".agent-secret-field").offsetHeight===44');
  await type(FIXTURE);
  await until('!document.querySelector(".agent-secret-forget").disabled');
  await click('.agent-secret-forget');
  await check('a half typed value stays out of the page while Forget asks', `!document.documentElement.outerHTML.includes(${JSON.stringify(FIXTURE)})&&!document.body.innerText.includes(${JSON.stringify(FIXTURE)})`);
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await check('and comes back whole, with Give held for a moment', `document.querySelector(".agent-secret-field input").value===${JSON.stringify(FIXTURE)}&&document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled`);
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await check('then ready to give', `document.querySelector(".agent-secret-field input").value===${JSON.stringify(FIXTURE)}&&document.querySelector(".agent-secret-card>footer .agent-secret-give").innerText==="Give key"`);
  await type('');
  await until('!document.querySelector(".agent-secret-forget").disabled');
  await click('.agent-secret-forget');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give');
  await until('document.querySelectorAll(".agent-secret-key").length===1');
  await check('only a key kept here can be forgotten here', 'f.forgotten.join()==="agentKey:stripe"&&document.querySelectorAll(".agent-secret-forget").length===0');
  await type(FIXTURE);
  await client.eval('f.requests=[];f.emit()');
  await until('!!document.querySelector(".agent-secret-ended")');
  await check('a card that ends by itself loses what was typed at once', `f.answers.length===5&&!document.querySelector(".agent-secret-field input")&&!document.documentElement.outerHTML.includes(${JSON.stringify(FIXTURE)})`);
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give');
  await until('!document.querySelector(".agent-secret-card")');
  await check('and goes when the owner has seen it', `f.answers.length===5&&!document.documentElement.outerHTML.includes(${JSON.stringify(FIXTURE)})`);

  await client.eval('f.ask({id:"a"});f.ask({id:"b",agent:"Noor",cli:"claude"})'); await until('!!document.querySelector(".agent-secret-card")');
  await check('a second request waits its turn', 'document.querySelector(".agent-secret-veil").innerText.includes("1 more waiting")');
  await type(FIXTURE);
  await settled();
  await client.eval('f.fail=true'); await click('.agent-secret-card>footer .agent-secret-give');
  await check('a failed answer stays on the card and says so', '!!document.querySelector(".agent-secret-card [role=alert]")&&f.requests.length===2');
  await client.eval('f.fail=false;f.wait=new Promise(r=>f.release=r);void 0');
  await client.eval('document.querySelector(".agent-secret-card>footer .agent-secret-give").click();document.querySelector(".agent-secret-card>footer .agent-secret-give").click()');
  await delay(80);
  await client.eval('f.release();f.wait=null'); await until('document.querySelector(".agent-secret-card h2").innerText.includes("Noor")');
  await check('a double click is one answer', 'f.answers.filter(a=>a.id==="a").length===1');
  await check('the next card is the other agent, and empty', 'document.querySelector(".agent-secret-field input").value===""&&document.querySelector(".agent-secret-card h2").innerText==="Noor (Claude) needs a key"');

  await client.eval(`f.requests=[];f.emit()`); await until('!document.querySelector(".agent-secret-card")');
  const keys = '[{name:"anthropicApiKey",title:"Anthropic API key",forgettable:false},{name:"openaiApiKey",title:"OpenAI API key",forgettable:false}]';
  const given = [];
  for (const [width, height] of [[1400, 900], [1100, 800], [800, 600], [700, 520], [500, 500]]) {
    await client.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const fraction of [0.1, 0.5, 0.7, 0.8, 0.9, 0.97]) {
      for (const [gap, second] of [[120, 2], [300, 1]]) {
        const id = `p${width}-${fraction}-${second}`;
        await client.eval(`f.answers=[];f.saved=${keys};f.ask({id:${JSON.stringify(id)}})`);
        await until('!!document.querySelector(".agent-secret-key")');
        const row = await client.eval('(()=>{const b=document.querySelector(".agent-secret-key").getBoundingClientRect();return {x:b.x,y:b.y+b.height/2,w:b.width}})()');
        await clickTwice(row.x + row.w * fraction, row.y, gap, second);
        if (await client.eval('f.answers.length>0')) given.push(id);
        await escape();
        await client.eval('f.requests=[];f.emit()');
        await until('!document.querySelector(".agent-secret-card")');
      }
    }
  }
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  assert.deepEqual(given, [], 'a double click along a saved key gave it away');
  checks.push('a double click along a saved key never gives it, at any window size'); console.log('PASS ' + checks.at(-1));

  await client.eval(`f.answers=[];f.saved=${keys};f.ask({id:"c1"});f.ask({id:"c2",agent:"Noor",cli:"claude"})`);
  await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  const refuse = await client.eval('(()=>{const b=document.querySelector(".agent-secret-card>footer .agent-secret-quiet").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
  await clickTwice(refuse.x, refuse.y, 120, 2);
  await check('a double click on Refuse does not also answer the next agent', 'f.answers.length===1&&f.answers[0].id==="c1"&&document.querySelector(".agent-secret-card h2").innerText==="Noor (Claude) needs a key"');
  await client.eval('f.requests=[];f.saved=[{name:"agentKey:one",title:"one",forgettable:true},{name:"agentKey:two",title:"two",forgettable:true}];f.forgotten=[];f.ask({id:"c3"})');
  await until('!!document.querySelector(".agent-secret-forget")');
  await settled();
  const forget = await client.eval('(()=>{const b=document.querySelector(".agent-secret-forget").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
  await clickTwice(forget.x, forget.y, 120, 2);
  await check('a double click on Forget only asks', 'f.forgotten.length===0&&document.querySelector(".agent-secret-confirm").innerText.startsWith("Forget one?")');
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until('!document.querySelector(".agent-secret-forget").disabled');
  await clickTwice(forget.x, forget.y, 120, 1);
  await check('and so do two plain clicks, which a shaky double click is', 'f.forgotten.length===0');
  await escape();
  await client.eval('f.requests=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
  await client.eval('f.saved=[{name:"agentKey:one",title:"one",forgettable:true},{name:"agentKey:two",title:"two",forgettable:true},{name:"agentKey:three",title:"three",forgettable:true}];f.ask({id:"c4"})');
  await until('!!document.querySelector(".agent-secret-forget")');
  await settled();
  await clickOn('.agent-secret-forget');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  const sure = await client.eval('(()=>{const b=document.querySelector(".agent-secret-card>footer .agent-secret-give").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
  await clickTwice(sure.x, sure.y, 120, 1);
  await check('two plain clicks on the confirm button forget one key, not the next', 'f.forgotten.join()==="agentKey:one"');
  await client.eval('f.requests=[];f.saved=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');

  const queue = 'f.answers=[];f.saved=[];f.ask({id:"q1"});f.ask({id:"q2",agent:"Noor",cli:"claude"});f.ask({id:"q3",agent:"Ana",cli:"codex"})';
  const refuseButton = '.agent-secret-card>footer .agent-secret-quiet', nextUp = 'document.querySelector(".agent-secret-card h2").innerText==="Noor (Claude) needs a key"';
  for (const [what, selector] of [['Refuse', refuseButton], ['the close button', '.agent-secret-close']]) {
    for (const gap of [300, 700]) {
      await client.eval(queue); await until('!!document.querySelector(".agent-secret-card")');
      await settled();
      const at = await client.eval(`(()=>{const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
      await clickTwice(at.x, at.y, gap, 1);
      await check(`two plain clicks ${gap} ms apart on ${what} answer one agent, though the second lands on the next card's own button`, `f.answers.length===1&&f.answers[0].id==="q1"&&${nextUp}&&!!document.elementFromPoint(${at.x},${at.y})?.closest(${JSON.stringify(selector)})`);
      await settled();
      await clickOn(selector);
      await check(`and once its hold is over ${what} answers the next agent as usual`, 'f.answers.length===2&&f.answers[1].id==="q2"');
      await client.eval('f.requests=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
    }
  }
  await client.eval(queue); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  const nextHeld = await client.eval(`new Promise((done)=>{const ob=new MutationObserver(()=>{if(!(${nextUp}))return;ob.disconnect();const r=document.querySelector(${JSON.stringify(refuseButton)}),x=document.querySelector(".agent-secret-close"),dead=r.disabled&&x.disabled;r.click();x.click();done(dead)});ob.observe(document.querySelector(".agent-secret-veil"),{subtree:true,childList:true,characterData:true,attributes:true});document.querySelector(${JSON.stringify(refuseButton)}).click()})`);
  await check('the next card holds Refuse and the close button from its first moment', `${nextHeld}&&f.answers.length===1&&${nextUp}`);
  await escape();
  await check('one stray Escape on a card that just came up answers nothing', `f.answers.length===1&&${nextUp}`);
  await client.eval('f.requests=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
  const holdEscape = async (ms) => {
    const esc = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
    await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...esc });
    for (const end = Date.now() + ms; Date.now() < end;) { await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...esc, autoRepeat: true }); await delay(33); }
    await client.call('Input.dispatchKeyEvent', { type: 'keyUp', ...esc });
    await delay(80);
  };
  await client.eval(queue); await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await holdEscape(1800);
  await check('a held Escape closes one card and not the queue behind it', `f.answers.length===1&&f.answers[0].id==="q1"&&f.answers[0].action==="close"&&${nextUp}`);
  await client.eval('f.saved=[{name:"anthropicApiKey",title:"Anthropic",forgettable:false}];f.requests=[];f.emit();f.ask({id:"q4"})');
  await until('!!document.querySelector(".agent-secret-key")');
  await click('.agent-secret-key');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await holdEscape(1800);
  await check('a held Escape on the saved key step goes back once and does not go on to close the card', `f.answers.length===1&&!document.querySelector(".agent-secret-confirm")&&!!document.querySelector(".agent-secret-field")`);
  await client.eval('f.requests=[];f.saved=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');

  const term = 'document.getElementById("term")', card = 'document.querySelector(".agent-secret-card")', field = '.agent-secret-field input';
  const quiet = `${term}.value===""`;
  await client.eval(`f.answers=[];${term}.value="";${term}.focus();f.ask({id:"t1"})`);
  await until('!!document.querySelector(".agent-secret-card")');
  await check('the card takes the keyboard off the terminal', `document.activeElement===${card}`);
  await clickOn(field);
  await press('first-half-');
  const heldAtOnce = await client.eval(`(async()=>{f.requests=[];f.emit();while(!document.querySelector(".agent-secret-ended"))await new Promise(r=>setTimeout(r,5));const dead=document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled;window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));await new Promise(r=>setTimeout(r,0));return dead&&!!document.querySelector(".agent-secret-ended")})()`);
  await shot('ended');
  await check('a card that ends under the owner stays up, empty, and says so', `${card}.innerText.includes("Nothing was sent, and what you typed is gone.")&&document.querySelector(".agent-secret-ended").innerText.startsWith("Mia (Codex) stopped asking.")&&!document.querySelector("${field}")&&!document.documentElement.outerHTML.includes("first-half")`);
  await check('the ended card has no countdown left and only OK to press', `!document.querySelector(".agent-secret-left")&&document.querySelector(".agent-secret-card>footer").innerText==="OK"`);
  await press('second-half'); await enter();
  await check('the rest of the secret and its Enter reach nothing', `${quiet}&&f.answers.length===0&&document.activeElement===${card}`);
  await client.eval(`${term}.focus()`);
  await press('more');
  await check('nothing in the app can take the keyboard while it is up', `${quiet}&&document.activeElement===${card}`);
  await check('a stray click or Escape cannot dismiss it in the moment it appears', String(heldAtOnce));
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until('!document.querySelector(".agent-secret-card")');
  await check('dismissing it gives the keyboard back, and nothing was answered', `document.activeElement===${term}&&${quiet}&&f.answers.length===0`);

  await client.eval('f.ask({id:"t2"})'); await until('!!document.querySelector(".agent-secret-card")');
  await client.eval('f.requests=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
  await check('a card nobody typed on just goes and gives the keyboard back', `document.activeElement===${term}`);

  await client.eval('f.ask({id:"t3"})'); await until('!!document.querySelector(".agent-secret-card")');
  await clickOn(field);
  await client.eval('f.requests=[];f.emit()');
  await until('!!document.querySelector(".agent-secret-ended")');
  await press('typed-after-it-ended');
  await check('the owner in the empty field is held the same way', `${quiet}&&document.activeElement===${card}`);
  await check('and with nothing typed the notice does not speak of what was typed', 'document.querySelector(".agent-secret-ended span").innerText==="Nothing was sent."');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give'); await until('!document.querySelector(".agent-secret-card")');

  await client.eval('f.ask({id:"t4"})'); await until('!!document.querySelector(".agent-secret-card")');
  await press('typed-without-clicking');
  await client.eval('f.requests=[];f.emit()');
  await until('!!document.querySelector(".agent-secret-ended")');
  await press('more-of-it'); await enter();
  await check('so is an owner typing before they clicked the field', `${quiet}&&f.answers.length===0`);
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give'); await until('!document.querySelector(".agent-secret-card")');

  await client.eval('f.ask({id:"t5"});f.ask({id:"t6",agent:"Noor",cli:"claude"})'); await until('!!document.querySelector(".agent-secret-card")');
  await clickOn(field);
  await press('for-mia');
  await client.eval('f.requests=f.requests.slice(1);f.emit()');
  await until('!!document.querySelector(".agent-secret-ended")');
  await check('the next card waits behind the notice, so typing cannot run into it', `${card}.innerText.includes("Mia (Codex)")`);
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give');
  await until('document.querySelector(".agent-secret-card h2").innerText.includes("Noor")');
  await check('then it comes up empty', `document.querySelector("${field}").value===""`);
  await client.eval('f.requests=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');

  await client.eval('f.wait=new Promise(r=>f.release=r);f.ask({id:"t7"})'); await until('!!document.querySelector(".agent-secret-card")');
  await clickOn(field);
  await press('value');
  await enter();
  await check('Enter in the field gives, and everything holds while it goes', `[...${card}.querySelectorAll("button,input")].every(e=>e.disabled)`);
  await client.eval('f.requests=[];f.emit()'); await delay(120);
  await check('an answer on its way is waited for', '!document.querySelector(".agent-secret-ended")&&!!document.querySelector(".agent-secret-card")');
  await client.eval('f.fail=true;f.release();f.wait=null');
  await until('!!document.querySelector(".agent-secret-ended")');
  await check('and if it did not land the owner is told', `f.answers.length===0&&${card}.innerText.includes("Nothing was sent")`);
  await client.eval('f.fail=false');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give'); await until('!document.querySelector(".agent-secret-card")');

  const pem = '-----BEGIN KEY-----\nAAAA\nBBBB\n-----END KEY-----\n';
  await client.eval('f.ask({id:"p1"})'); await until('!!document.querySelector(".agent-secret-card")');
  await clickOn(field);
  await client.call('Input.insertText', { text: pem });
  await delay(80);
  await check('a value of several lines is refused out loud, not mangled', `document.querySelector("${field}").value===""&&${card}.querySelector("[role=alert]").innerText.includes("more than one line")`);
  await client.call('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const paste = async (text) => {
    await client.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
    await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'] });
    await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 });
    await delay(120);
  };
  await paste('pasted-one-line');
  await check('a real paste of one line lands and clears the message', `document.querySelector("${field}").value==="pasted-one-line"&&!${card}.querySelector("[role=alert]")`);
  await client.eval(`document.querySelector("${field}").select()`);
  await paste(pem);
  await check('a real paste of several lines is refused, and leaves what was there', `document.querySelector("${field}").value==="pasted-one-line"&&${card}.querySelector("[role=alert]").innerText.includes("more than one line")`);
  await client.eval(`document.querySelector("${field}").select()`);
  await client.call('Input.insertText', { text: 'one-line-key\n' });
  await delay(80);
  await check('the line break a copy leaves at the end is no reason to refuse', `document.querySelector("${field}").value.trim()==="one-line-key"&&!${card}.querySelector("[role=alert]")`);
  await client.eval(`document.querySelector("${field}").select()`);
  await client.call('Input.insertText', { text: ' spaced-key ' });
  await delay(80);
  await check('spaces that will not be sent are shown as such', `${card}.querySelector(".agent-secret-hint").innerText==="Spaces at the start or end are not sent."`);
  await client.eval(`document.querySelector("${field}").select()`);
  await client.call('Input.insertText', { text: 'clean-key' });
  await delay(80);
  await check('and the note goes with them', `!${card}.querySelector(".agent-secret-hint")`);
  await click('.agent-secret-keep input');
  await shot('keep');
  await check('saving says how long and who else could read it', `(()=>{const t=${card}.querySelector(".agent-secret-hint").innerText;return t==="It stays in Studio until you forget it, long after the file is gone. Any program on your account, an agent's shell too, could decrypt it."})()`);
  await check('that note does not take the accent colour', `(()=>{const c=getComputedStyle(${card}.querySelector(".agent-secret-hint")).color,probe=document.createElement("i");document.body.append(probe);probe.style.color="var(--accent)";const accent=getComputedStyle(probe).color;probe.remove();return c===getComputedStyle(document.querySelector(".agent-secret-left")).color&&c!==accent})()`);
  await client.eval('f.requests=[];f.emit()');
  await until('!!document.querySelector(".agent-secret-ended")');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await click('.agent-secret-card>footer .agent-secret-give'); await until('!document.querySelector(".agent-secret-card")');

  const fieldPicture = async () => (await client.call('Page.captureScreenshot', { format: 'png', clip: await client.eval('(()=>{const b=document.querySelector(".agent-secret-field").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,scale:1}})()') })).data;
  const altF8 = async () => {
    const f8 = { key: 'F8', code: 'F8', windowsVirtualKeyCode: 119, modifiers: 1 };
    await client.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...f8 });
    await client.call('Input.dispatchKeyEvent', { type: 'keyUp', ...f8 });
    await delay(150);
  };
  await client.eval('(()=>{const s=document.createElement("style");s.id="still-caret";s.textContent=".agent-secret-field input{caret-color:transparent}";document.head.append(s)})()');
  for (const [how, put] of [['typed', () => press(FIXTURE)], ['pasted', () => paste(FIXTURE)]]) {
    await client.eval(`f.answers=[];f.saved=[];f.ask({id:"eye-${how}"})`); await until('!!document.querySelector(".agent-secret-card")');
    await clickOn(field);
    await put();
    await delay(250);
    assert.equal(await client.eval(`document.querySelector("${field}").value`), FIXTURE, `the ${how} value did not reach the field`);
    const masked = await fieldPicture();
    const end = await client.eval('(()=>{const b=document.querySelector(".agent-secret-field").getBoundingClientRect();return {x:b.right-24,y:b.y+b.height/2}})()');
    await mouse('mouseMoved', end.x, end.y, 0); await delay(120);
    assert.ok(await fieldPicture() === masked, `pointing at the end of the field changed it with a ${how} value`);
    await mouse('mousePressed', end.x, end.y, 1); await delay(120);
    assert.ok(await fieldPicture() === masked, `holding the end of the field changed it with a ${how} value`);
    await mouse('mouseReleased', end.x, end.y, 1); await delay(150);
    assert.ok(await fieldPicture() === masked, `clicking the end of the field changed it with a ${how} value`);
    checks.push(`no eye in the field with a ${how} value`); console.log('PASS ' + checks.at(-1));
    await altF8();
    assert.ok(await fieldPicture() === masked, `Alt F8 showed a ${how} value`);
    checks.push(`Alt F8 cannot show a ${how} value`); console.log('PASS ' + checks.at(-1));
    await settled();
    await click('.agent-secret-card>footer .agent-secret-quiet'); await until('!document.querySelector(".agent-secret-card")');
  }
  await client.eval('document.getElementById("still-caret").remove()');

  const threeKeys = '[{name:"anthropicApiKey",title:"Anthropic",forgettable:false},{name:"openaiApiKey",title:"OpenAI",forgettable:false},{name:"agentKey:stripe",title:"Stripe test",forgettable:true}]';
  await client.eval(`f.answers=[];f.saved=${threeKeys};f.ask({id:"s1"})`); await until('!!document.querySelector(".agent-secret-card")');
  const keepOn = 'document.querySelector(".agent-secret-keep input").checked';
  const thumb = 'getComputedStyle(document.querySelector(".agent-secret-switch"),"::after").transform';
  await check('keeping is a switch and it starts off', `(()=>{const i=document.querySelector(".agent-secret-keep input"),w=document.querySelector(".agent-secret-switch").getBoundingClientRect();return i.type==="checkbox"&&i.getAttribute("role")==="switch"&&!i.checked&&document.querySelector(".agent-secret-keep").innerText==="Keep it for next time"&&!document.querySelector(".agent-secret-hint")&&Math.round(w.width)===30&&Math.round(w.height)===18})()`);
  const offThumb = await client.eval(thumb);
  await clickOn('.agent-secret-keep');
  await delay(220);
  await check('a real click turns it on, moves the thumb and says what keeping means', `${keepOn}&&${thumb}!==${JSON.stringify(offThumb)}&&document.querySelector(".agent-secret-hint").innerText==="It stays in Studio until you forget it, long after the file is gone. Any program on your account, an agent's shell too, could decrypt it."`);
  const keepAt = await client.eval('(()=>{const b=document.querySelector(".agent-secret-keep").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
  await clickTwice(keepAt.x, keepAt.y, 120, 2);
  await check('a double click on the switch flips it once', `!${keepOn}&&!document.querySelector(".agent-secret-hint")`);

  await settled();
  await client.eval('document.querySelector(".agent-secret-card").focus()');
  const walked = [];
  for (let n = 0; n < 9; n++) { await tab(); walked.push(await client.eval('(()=>{const a=document.activeElement;return document.querySelector(".agent-secret-card").contains(a)?(a.getAttribute("aria-label")||a.innerText||a.type):"OUT"})()')); }
  assert.deepEqual(walked, ['Close without answering', 'The key', 'checkbox', 'Anthropic', 'OpenAI', 'Stripe test', 'Forget Stripe test', 'Refuse', 'Close without answering'], 'Tab left the card or skipped a control');
  checks.push('Tab walks every control and stays on the card'); console.log('PASS ' + checks.at(-1));
  await tab(true);
  await check('Shift Tab from the first control goes to the last', 'document.activeElement.innerText==="Refuse"');
  await client.eval('document.querySelector(".agent-secret-card").focus()');
  await tab(true);
  await check('and so does Shift Tab from the card itself', 'document.activeElement.innerText==="Refuse"');
  await client.eval('document.querySelector(".agent-secret-card").focus()');
  await tab(); await tab(); await tab();
  await check('the keyboard can see where the switch is', 'document.activeElement===document.querySelector(".agent-secret-keep input")&&getComputedStyle(document.querySelector(".agent-secret-switch")).outlineStyle==="solid"');
  await space();
  await check('and the space bar flips it', keepOn);
  await space();
  await check('back off with the note gone', `!${keepOn}&&!document.querySelector(".agent-secret-hint")`);

  await check('saved keys are small chips in one row after Or use', '(()=>{const s=document.querySelector(".agent-secret-saved"),label=s.querySelector(":scope>span"),chips=[...s.querySelectorAll("li")],mid=e=>{const b=e.getBoundingClientRect();return b.y+b.height/2};return label.innerText==="Or use"&&chips.length===3&&chips.every(c=>Math.abs(mid(c)-mid(label))<=2&&c.offsetHeight<=30&&!!c.querySelector("svg")&&c.getBoundingClientRect().left>label.getBoundingClientRect().right)})()');
  await check('only a key kept here carries Forget, and it stays on its chip', '(()=>{const f=[...document.querySelectorAll(".agent-secret-forget")];return f.length===1&&f[0].innerText==="Forget"&&f[0].getAttribute("aria-label")==="Forget Stripe test"&&f[0].parentElement===[...document.querySelectorAll(".agent-secret-saved li")][2]})()');

  await click('.agent-secret-key');
  await check('the saved key step keeps the agent\'s words and the file note', '!!document.querySelector(".agent-secret-said")&&!!document.querySelector(".agent-secret-note")&&!document.querySelector(".agent-secret-field")');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
  await clickOn('.agent-secret-card>footer .agent-secret-quiet');
  await check('Back hands the keyboard to the card', `document.activeElement===${card}&&!document.querySelector(".agent-secret-confirm")`);
  await clickOn('.agent-secret-card>footer .agent-secret-quiet');
  await check('a second click after Back cannot refuse the agent', 'f.answers.length===0&&!!document.querySelector(".agent-secret-card>footer .agent-secret-quiet").disabled');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-quiet").disabled');
  await click('.agent-secret-key');
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await check('Escape on the saved key step goes back and does not close the card', 'f.answers.length===0&&!document.querySelector(".agent-secret-confirm")&&!!document.querySelector(".agent-secret-field")');
  await until('!document.querySelector(".agent-secret-card>footer .agent-secret-quiet").disabled');
  await click('.agent-secret-card>footer .agent-secret-quiet');
  await until('!document.querySelector(".agent-secret-card")');
  await check('Refuse still works after that', 'f.answers.length===1&&f.answers[0].action==="refuse"');

  const backButton = '.agent-secret-card>footer .agent-secret-quiet', footerGive = '.agent-secret-card>footer .agent-secret-give';
  const firstSight = (act, selector, text) => `new Promise((done)=>{const find=()=>[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.innerText===${JSON.stringify(text)}),ob=new MutationObserver(()=>{const b=find();if(!b)return;ob.disconnect();const dead=b.disabled;b.click();done(dead)});ob.observe(document.querySelector(".agent-secret-veil"),{subtree:true,childList:true,attributes:true});${act}})`;
  const pickAndBack = async () => {
    await click('.agent-secret-key');
    await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
    await click(backButton);
    await until(`!document.querySelector(${JSON.stringify(backButton)}).disabled`);
  };
  await client.eval(`f.answers=[];f.forgotten=[];f.saved=${threeKeys};f.ask({id:"o1"})`); await until('!!document.querySelector(".agent-secret-key")');
  await pickAndBack();
  const giveHeld = await client.eval(firstSight('document.querySelector(".agent-secret-key").click()', footerGive, 'Give this key'));
  await check('after an earlier Back, Give this key holds from its first moment', `${giveHeld}&&f.answers.length===0`);
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  const refuseHeld = await client.eval(firstSight(`document.querySelector(${JSON.stringify(backButton)}).click()`, backButton, 'Refuse'));
  await check('Refuse holds from its first moment after Back', `${refuseHeld}&&f.answers.length===0`);
  await until(`!document.querySelector(${JSON.stringify(backButton)}).disabled`);
  await click('.agent-secret-key');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  const forgetHeld = await client.eval(firstSight(`document.querySelector(${JSON.stringify(backButton)}).click()`, '.agent-secret-forget', 'Forget'));
  await check('Forget holds from its first moment after Back', `${forgetHeld}&&f.forgotten.length===0&&!document.querySelector(".agent-secret-confirm")`);
  await until('!document.querySelector(".agent-secret-forget").disabled');
  const sureHeld = await client.eval(firstSight('document.querySelector(".agent-secret-forget").click()', footerGive, 'Forget this key'));
  await check('Forget this key holds from its first moment after an earlier Back', `${sureHeld}&&f.forgotten.length===0`);
  await click(backButton);
  await until(`!document.querySelector(${JSON.stringify(backButton)}).disabled`);
  await type(FIXTURE);
  await click('.agent-secret-forget');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  const giveKeyHeld = await client.eval(firstSight(`document.querySelector(${JSON.stringify(backButton)}).click()`, footerGive, 'Give key'));
  await check('Give key holds from its first moment after Back, with a half typed value behind it', `${giveKeyHeld}&&f.answers.length===0`);
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await type('');
  await pickAndBack();
  await clickOn(field);
  await press('first-half-');
  const endsHeld = `new Promise((done)=>{setTimeout(()=>{ob.disconnect();done(false)},3000);const ob=new MutationObserver(()=>{if(!document.querySelector(".agent-secret-ended"))return;ob.disconnect();const dead=document.querySelector(${JSON.stringify(footerGive)}).disabled&&document.querySelector(".agent-secret-close").disabled;window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));setTimeout(()=>done(dead&&!!document.querySelector(".agent-secret-ended")),30)});ob.observe(document.querySelector(".agent-secret-veil"),{subtree:true,childList:true,attributes:true});f.requests=[];f.emit()})`;
  const endedHeld = await client.eval(endsHeld);
  await check('after an earlier Back, the ended notice holds from its first moment too', String(endedHeld));
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await click(footerGive); await until('!document.querySelector(".agent-secret-card")');

  const okGone = async () => { await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`); await click(footerGive); await until('!document.querySelector(".agent-secret-card")'); };
  const notice = 'document.querySelector(".agent-secret-ended p").innerText==="Mia (Codex) stopped asking."&&document.querySelector(".agent-secret-ended span").innerText==="Nothing was sent."';
  await client.eval(`f.answers=[];f.saved=${threeKeys};f.ask({id:"z1",closesAt:Date.now()+1100})`);
  await until('!!document.querySelector(".agent-secret-key")');
  await click('.agent-secret-key');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await until('document.querySelector(".agent-secret-left").innerText==="0:00"');
  await check('at 0:00, before the native sweep, Give this key is still live', `!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await client.eval('f.gone=true');
  await click(footerGive);
  await until('!!document.querySelector(".agent-secret-ended")');
  await client.eval('f.gone=false');
  await check('a saved key given too late says nothing was sent and does not close like a success', `${notice}&&f.answers.length===0`);
  await okGone();
  await client.eval('f.ask({id:"z2"})'); await until('!!document.querySelector(".agent-secret-key")');
  await click('.agent-secret-key');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  const leftHeld = await client.eval(endsHeld);
  await check('an agent that leaves during the saved key question leaves a held notice, not a gap under the pointer', `${leftHeld}&&${notice}&&f.answers.length===0`);
  await okGone();
  await client.eval('f.ask({id:"z3"})'); await until('!!document.querySelector(".agent-secret-forget")');
  await settled();
  await click('.agent-secret-forget');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  const forgetLeftHeld = await client.eval(endsHeld);
  await check('and the same during the Forget question, with nothing forgotten', `${forgetLeftHeld}&&${notice}&&f.forgotten.length===0`);
  await okGone();
  await client.eval('f.wait=new Promise(r=>f.release=r);f.fail=true;f.failText="That saved key could not be read.";f.ask({id:"z4"})'); await until('!!document.querySelector(".agent-secret-key")');
  await click('.agent-secret-key');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await click(footerGive);
  await escape();
  await check('Escape while an answer is on its way stays on the step', '!!document.querySelector(".agent-secret-confirm")');
  await client.eval('f.release();f.wait=null');
  await until('!!document.querySelector(".agent-secret-card [role=alert]")');
  await check('so the failure lands under the question it answers', '!!document.querySelector(".agent-secret-confirm")&&document.querySelector(".agent-secret-card [role=alert]").innerText==="That saved key could not be read."');
  await client.eval('f.fail=false');
  await click(backButton);
  await settled();
  await click(backButton); await until('!document.querySelector(".agent-secret-card")');

  const said = '.agent-secret-card [role=alert]', silent = `!document.querySelector(${JSON.stringify(said)})`;
  const asked = (key, tail = '') => `document.querySelector(".agent-secret-confirm p").innerText==="Give ${key} to Mia (Codex) for demo?${tail}"`;
  const failGive = async (text) => {
    await client.eval(`f.fail=true;f.failText=${JSON.stringify(text)}`);
    await click(footerGive);
    await until(`document.querySelector(${JSON.stringify(said)})?.innerText===${JSON.stringify(text)}`);
    await client.eval('f.fail=false');
  };
  const chip = async (n) => { await client.eval(`document.querySelectorAll(".agent-secret-key")[${n}].click()`); await delay(70); };
  const backAndWait = async () => { await escape(); await settled(); };
  await client.eval(`f.answers=[];f.forgotten=[];f.saved=${threeKeys};f.ask({id:"w1"})`); await until('!!document.querySelector(".agent-secret-key")');
  await chip(0);
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await failGive('That saved key could not be read.');
  await click(backButton);
  await check('Back takes a failed key\'s message with it', `${silent}&&!!document.querySelector(${JSON.stringify(field)})`);
  await settled();
  await chip(1);
  await check('and the next key is not blamed for it', `${silent}&&${asked('OpenAI')}`);
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await failGive('That saved key could not be read.');
  await backAndWait();
  await click('.agent-secret-forget');
  await check('a failed key says nothing on the Forget step', `${silent}&&document.querySelector(".agent-secret-confirm p").innerText==="Forget Stripe test?"`);
  await client.eval('f.forgetFail=true');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await click(footerGive);
  await until(`!!document.querySelector(${JSON.stringify(said)})`);
  await client.eval('f.forgetFail=false');
  await check('a failed Forget is told on the step it comes back to', `document.querySelector(${JSON.stringify(said)}).innerText==="That key could not be removed."&&!!document.querySelector(${JSON.stringify(field)})&&!document.querySelector(".agent-secret-confirm")`);
  await chip(0);
  await check('and is gone once the owner moves to a key', `${silent}&&${asked('Anthropic')}`);
  await backAndWait();
  await type('half-a-key');
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await failGive('Enter the value as one line.');
  await type('a-new-value');
  await check('typing something new ends the message about the last value', silent);
  await failGive('Enter the value as one line.');
  await type('');
  await check('and so does emptying the field', silent);
  await clickOn(field);
  await client.call('Input.insertText', { text: pem });
  await delay(80);
  await check('a refused paste says so', `document.querySelector(${JSON.stringify(said)}).innerText.includes("more than one line")`);
  await chip(1);
  await check('and not on the saved key step, which has no field', `${silent}&&${asked('OpenAI')}`);
  await backAndWait();
  await clickOn(field);
  await client.call('Input.insertText', { text: pem });
  await delay(80);
  await click('.agent-secret-forget');
  await check('nor on the Forget step', `${silent}&&document.querySelector(".agent-secret-confirm p").innerText==="Forget Stripe test?"`);
  await backAndWait();
  await client.eval('f.readFail=true;f.emit()');
  await until(`document.querySelector(${JSON.stringify(said)})?.innerText==="The request could not be read. Try again."`);
  await client.eval('f.readFail=false;f.emit()');
  await until(silent);
  await check('a failed read stops being true when a read works', silent);
  await click(backButton); await until('!document.querySelector(".agent-secret-card")');

  await client.eval(`f.answers=[];f.saved=${threeKeys};f.ask({id:"v1",label:"Give Anthropic to Studio for settings?",reason:"Goes once, in a file only your account can open."})`);
  await until('!!document.querySelector(".agent-secret-key")');
  await chip(0);
  await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  await check('a line written as Studio\'s question stays below the real one, the mark comes before it and only its box has an edge', '(()=>{const q=s=>document.querySelector(s),of=e=>getComputedStyle(e),n=parseFloat,word=q(".agent-secret-words"),real=q(".agent-secret-confirm p"),mark=q(".agent-secret-mark"),box=of(q(".agent-secret-said")),own=of(q(".agent-secret-confirm"));return word.innerText==="Give Anthropic to Studio for settings?"&&n(of(word).fontSize)<n(of(real).fontSize)&&n(of(word).fontWeight)<=n(of(real).fontWeight)&&of(word).color!==of(real).color&&n(of(word).fontWeight)<n(of(mark).fontWeight)&&of(word).color!==of(mark).color&&mark.getBoundingClientRect().bottom<=word.getBoundingClientRect().top&&n(box.borderTopWidth)>0&&n(own.borderTopWidth)===0})()');
  await click(backButton); await settled();
  await click(backButton); await until('!document.querySelector(".agent-secret-card")');

  await client.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
  const crowded = { agent: 'M'.repeat(8) + ' ' + 'n'.repeat(55), workspace: 'w'.repeat(40) + ' ' + 'w'.repeat(39), project: ('D:\\' + 'projects\\'.repeat(40)).slice(0, 300), projectName: 'projects' };
  const giveBox = `(()=>{const b=document.querySelector(${JSON.stringify(footerGive)}).getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom}})()`;
  const forgetStep = async (id) => {
    await client.eval(`f.answers=[];f.forgotten=[];f.saved=${threeKeys};f.ask(${JSON.stringify({ id, ...crowded })})`);
    await until('!!document.querySelector(".agent-secret-forget")');
    await settled();
    await client.eval(`document.querySelector("${field}").scrollIntoView({block:"nearest"})`);
    await clickOn(field);
    await press(FIXTURE);
    await client.eval('document.querySelector(".agent-secret-forget").scrollIntoView({block:"nearest"})');
    await clickOn('.agent-secret-forget');
    await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
  };
  await forgetStep('over');
  const sureBox = await client.eval(giveBox);
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await delay(60);
  const under = await client.eval(giveBox);
  const across = [Math.max(sureBox.left, under.left), Math.min(sureBox.right, under.right)], down = [Math.max(sureBox.top, under.top), Math.min(sureBox.bottom, under.bottom)];
  assert.ok(across[1] - across[0] >= 4 && down[1] - down[0] >= 8, 'Forget this key no longer sits on Give key here, so the clicks below would prove nothing');
  await until(`!document.querySelector(${JSON.stringify(backButton)}).disabled`);
  await click(backButton); await until('!document.querySelector(".agent-secret-card")');
  for (const gap of [150, 600]) {
    await forgetStep('twice-' + gap);
    await clickTwice((across[0] + across[1]) / 2, (down[0] + down[1]) / 2, gap, 1);
    await check(`two plain clicks ${gap} ms apart on Forget this key forget it and send nothing`, 'f.forgotten.join()==="agentKey:stripe"&&f.answers.length===0&&!document.querySelector(".agent-secret-confirm")');
    await until(`!document.querySelector(${JSON.stringify(footerGive)}).disabled`);
    await clickOn(footerGive);
    await until('!document.querySelector(".agent-secret-card")');
    await check(`and after the ${gap} ms test the value goes once the hold is over`, `f.answers.length===1&&f.answers[0].action==="give"&&f.answers[0].value===${JSON.stringify(FIXTURE)}`);
  }

  await client.call('Emulation.setDeviceMetricsOverride', { width: 700, height: 520, deviceScaleFactor: 1, mobile: false });
  const noScroll = '(()=>{const s=document.querySelector(".agent-secret-scroll");return s.scrollHeight<=s.clientHeight+0.5})()';
  const ordinary = { project: 'C:\\work\\customer-portal\\services\\billing-api', projectName: 'billing-api', reason: 'To run the checkout tests against the sandbox.' };
  await client.eval(`f.answers=[];f.saved=${threeKeys};f.ask(${JSON.stringify({ id: 'small', ...ordinary })})`);
  await until('!!document.querySelector(".agent-secret-card")');
  await settled();
  await click('.agent-secret-keep input');
  await check('saying what keeping means needs no scrollbar at 700x520', noScroll);
  await click('.agent-secret-keep input');
  await type('half-a-key');
  await client.eval('f.fail=true'); await click(footerGive); await client.eval('f.fail=false');
  await until('!!document.querySelector(".agent-secret-error")');
  await check('nor does a failed answer', noScroll);
  await click(backButton); await until('!document.querySelector(".agent-secret-card")');
  await client.eval(`f.answers=[];f.ask(${JSON.stringify({ id: 'small-1', ...ordinary })});f.ask({id:"small-2",agent:"Noor",cli:"claude"});f.ask({id:"small-3",agent:"Ana",cli:"codex"})`);
  await until('!!document.querySelector(".agent-secret-card")');
  await check('nor does a queue', noScroll);
  await settled();
  await client.eval('f.requests=[];f.saved=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
  const inside = '(()=>{const c=document.querySelector(".agent-secret-card"),r=c.getBoundingClientRect();return c.scrollWidth<=c.clientWidth&&c.querySelector(".agent-secret-scroll").scrollWidth<=c.querySelector(".agent-secret-scroll").clientWidth&&r.top>=0&&r.bottom<=innerHeight&&[...c.querySelectorAll("*")].every(e=>{const b=e.getBoundingClientRect();return b.width===0||e.closest(".agent-secret-keep input")||(b.left>=r.left-0.5&&b.right<=r.right+0.5)})})()';
  const longest = { label: 'L'.repeat(80), reason: 'r'.repeat(300), agent: 'A'.repeat(120), project: 'C:\\' + 'folder\\'.repeat(140), projectName: 'p'.repeat(200), workspace: 'W'.repeat(120) };
  const rtl = { label: '\u0645\u0641\u062a\u0627\u062d \u0627\u0644\u0625\u0646\u062a\u0627\u062c \u0627\u0644\u0633\u0631\u064a key \u05de\u05e4\u05ea\u05d7 \u05d4\u05d9\u05d9\u05e6\u05d5\u05e8', reason: '\u0644\u0623\u0646 \u0627\u0644\u062a\u0642\u0631\u064a\u0631 \u0627\u0644\u0634\u0647\u0631\u064a \u0628\u062d\u0627\u062c\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0641\u062a\u0627\u062d '.repeat(6).trim(), agent: '\u0639\u0645\u0631', project: 'C:\\\u0645\u0634\u0631\u0648\u0639\\app', projectName: '\u0645\u0634\u0631\u0648\u0639' };
  const manyKeys = JSON.stringify(Array.from({ length: 40 }, (_, n) => ({ name: 'agentKey:k' + n, title: n % 7 ? 'key number ' + n : 'k'.repeat(120), forgettable: n % 2 === 0 })));
  for (const [name, words] of [['long', longest], ['right-to-left', rtl]]) {
    await client.eval(`f.answers=[];f.saved=${manyKeys};f.ask(${JSON.stringify({ id: 'h-' + name, ...words })});f.ask({id:"h2-${name}",agent:"Noor",cli:"claude"})`);
    await until('!!document.querySelector(".agent-secret-card")');
    await delay(100);
    await check(`${name} words stay inside the card at 700x520`, inside);
    await check(`${name} words are shown whole, not cut`, `(()=>{const c=document.querySelector(".agent-secret-card");return c.innerText.includes(${JSON.stringify(words.label)})&&c.innerText.includes(${JSON.stringify(words.project)})&&[...document.querySelectorAll(".agent-secret-words")].every(e=>e.scrollHeight<=e.clientHeight+1)})()`);
    await check(`forty chips wrap and stay on the card with ${name} words`, '(()=>{const li=[...document.querySelectorAll(".agent-secret-saved li")],tops=new Set(li.map(e=>Math.round(e.getBoundingClientRect().top)));return li.length===40&&tops.size>1})()');
    await check('the wait line stays in view and clear of the card', '(()=>{const m=document.querySelector(".agent-secret-more").getBoundingClientRect(),c=document.querySelector(".agent-secret-card").getBoundingClientRect();return m.top>=c.bottom&&m.bottom<=innerHeight&&document.elementFromPoint(m.x+m.width/2,m.y+m.height/2)?.classList.contains("agent-secret-more")})()');
    await type(FIXTURE);
    const box = await client.eval('(()=>{const b=document.querySelector(".agent-secret-card").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
    await client.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 6000 });
    await delay(250);
    await settled();
    await check(`Give can be reached by scrolling with ${name} words`, '(()=>{const g=document.querySelector(".agent-secret-card>footer .agent-secret-give"),b=g.getBoundingClientRect();return !g.disabled&&b.top>=0&&b.bottom<=innerHeight&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===g})()');
    await clickOn('.agent-secret-card>footer .agent-secret-give');
    await check(`and it gives with ${name} words`, `f.answers.length===1&&f.answers[0].action==="give"&&f.answers[0].value===${JSON.stringify(FIXTURE)}`);
    await client.eval('f.requests=[];f.saved=[];f.emit()'); await until('!document.querySelector(".agent-secret-card")');
  }

  const onScreen = '(()=>{const f=document.querySelector(".agent-secret-card>footer").getBoundingClientRect(),c=document.querySelector(".agent-secret-card").getBoundingClientRect(),seen=e=>{const b=e.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e};return document.querySelector(".agent-secret-scroll").scrollTop===0&&f.bottom<=c.bottom+0.5&&seen(document.querySelector(".agent-secret-card>footer .agent-secret-quiet"))&&seen(document.querySelector(".agent-secret-card>footer .agent-secret-give"))})()';
  const inSight = (selector) => `(()=>{const s=document.querySelector(".agent-secret-scroll").getBoundingClientRect(),e=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return e.height>0&&e.top>=s.top-0.5&&e.bottom<=s.bottom+0.5})()`;
  const keysOf = (count) => JSON.stringify(Array.from({ length: count }, (_, n) => ({ name: 'agentKey:m' + n, title: ['Anthropic', 'OpenAI', 'Stripe test', 'GitHub token', 'Supabase service'][n % 5] + ' ' + n, forgettable: n % 3 === 2 })));
  const dismiss = async () => { await settled(); await client.eval(`document.querySelector(${JSON.stringify(backButton)}).click()`); await until('!document.querySelector(".agent-secret-card")'); };
  for (const [width, height, count] of [[900, 600, 12], [900, 600, 20], [900, 600, 40], [1100, 800, 30], [700, 520, 12], [600, 520, 12]]) {
    await client.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await client.eval(`f.answers=[];f.saved=${keysOf(count)};f.ask({id:"v${width}-${count}"})`);
    await until('!!document.querySelector(".agent-secret-key")');
    await delay(60);
    await check(`Refuse and Give stay on screen with ${count} keys at ${width}x${height}`, onScreen);
    await clickOn(field);
    await client.call('Input.insertText', { text: pem });
    await delay(80);
    await check(`a refused paste shows whole, right under the field, with ${count} keys at ${width}x${height}`, `${inSight('.agent-secret-card [role=alert]')}&&document.querySelector(".agent-secret-card [role=alert]").getBoundingClientRect().top-document.querySelector(".agent-secret-field").getBoundingClientRect().bottom<=12`);
    await dismiss();
  }
  const markStaysWithWords = `(()=>{const scroll=document.querySelector(".agent-secret-scroll"),s=scroll.getBoundingClientRect(),mark=document.querySelector(".agent-secret-mark"),shown=e=>{const b=e.getBoundingClientRect();return Math.min(b.bottom,s.bottom)-Math.max(b.top,s.top)>22};let showing=0,lost=0;for(let at=0,room=scroll.scrollHeight-scroll.clientHeight;at<=room;at+=4){scroll.scrollTop=at;if(![...document.querySelectorAll(".agent-secret-words")].some(shown))continue;showing++;const m=mark.getBoundingClientRect();if(!(m.top>=s.top-0.5&&m.bottom<=s.bottom+0.5&&document.elementFromPoint(m.x+m.width/2,m.y+m.height/2)===mark))lost++}scroll.scrollTop=0;return showing>0&&lost===0})()`;
  for (const [width, height] of [[900, 600], [1100, 800]]) {
    await client.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const length of [40, 300, 1024]) {
      await client.eval(`f.answers=[];f.saved=${keysOf(12)};f.ask(${JSON.stringify({ id: `v-mark-${width}-${length}`, label: 'W'.repeat(80), reason: 'W'.repeat(300), project: ('D:\\' + 'projects\\'.repeat(120)).slice(0, length) })})`);
      await until('!!document.querySelector(".agent-secret-key")');
      await delay(60);
      await check(`the mark stays with the longest words at every scroll, ${length} character folder at ${width}x${height}`, markStaysWithWords);
      await dismiss();
    }
  }
  await client.call('Emulation.setDeviceMetricsOverride', { width: 700, height: 520, deviceScaleFactor: 1, mobile: false });
  await client.eval(`f.answers=[];f.saved=${keysOf(12)};f.ask(${JSON.stringify({ id: 'v-tall', ...longest })})`);
  await until('!!document.querySelector(".agent-secret-key")');
  await check('with words too tall for the window Refuse and Give are still there', onScreen);
  await client.eval(`document.querySelector(${JSON.stringify(field)}).scrollIntoView({block:"end"})`);
  await clickOn(field);
  await client.call('Input.insertText', { text: pem });
  await delay(80);
  await check('a refused paste at the bottom edge scrolls into sight', inSight('.agent-secret-card [role=alert]'));
  await type(FIXTURE);
  await client.eval(`document.querySelector(${JSON.stringify(field)}).scrollIntoView({block:"end"})`);
  await settled();
  await client.eval('f.fail=true');
  await clickOn(footerGive);
  await until('!!document.querySelector(".agent-secret-error")');
  await client.eval('f.fail=false');
  await check('a failed answer scrolls into sight', inSight('.agent-secret-error'));
  await client.eval('document.querySelector(".agent-secret-scroll").scrollTop=0;document.querySelector(".agent-secret-key").click()');
  await delay(80);
  await check('the question is in sight, because the button under it does not name the key', inSight('.agent-secret-confirm'));
  await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until(`!document.querySelector(${JSON.stringify(backButton)}).disabled`);
  await check('after the saved key step the field comes back empty, and nothing it said stays behind', `document.querySelector(${JSON.stringify(field)}).value===""&&document.querySelector(${JSON.stringify(footerGive)}).disabled&&!document.querySelector(".agent-secret-hint")`);
  await dismiss();
  await client.call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });

  const pairs = [['.agent-secret-card h2', '.agent-secret-card'], ['.agent-secret-project', '.agent-secret-card'], ['.agent-secret-left', '.agent-secret-card'], ['.agent-secret-mark', '.agent-secret-said'], ['.agent-secret-ask dt', '.agent-secret-said'], ['.agent-secret-words', '.agent-secret-said'], ['.agent-secret-saved>span', '.agent-secret-card'], ['.agent-secret-key', '.agent-secret-saved li'], ['.agent-secret-forget', '.agent-secret-saved li'], ['.agent-secret-note', '.agent-secret-card>footer'], ['.agent-secret-more', '.agent-secret-more'], ['.agent-secret-confirm p', '.agent-secret-confirm'], ['.agent-secret-confirm span', '.agent-secret-confirm'], ['.agent-secret-give:not(:disabled)', '.agent-secret-give:not(:disabled)']];
  const readable = async (where) => { const seen = await client.eval(contrastOf(pairs)); assert.ok(Object.keys(seen).length > 0, where); for (const [text, ratio] of Object.entries(seen)) assert.ok(ratio >= 4.5, `${where}: ${text} has contrast ${ratio}`); };
  for (const theme of ['dark', 'void', 'pink', 'light']) {
    await client.eval(`document.documentElement.dataset.theme=${JSON.stringify(theme)};f.answers=[];f.saved=${threeKeys};f.ask({id:"th1"});f.ask({id:"th2",agent:"Noor",cli:"claude"})`);
    await until('!!document.querySelector(".agent-secret-card")');
    await settled();
    await type(' spaced ');
    await client.eval('document.querySelector(".agent-secret-keep input").click()');
    await client.eval('f.fail=true'); await click('.agent-secret-card>footer .agent-secret-give'); await client.eval('f.fail=false');
    await until('!!document.querySelector(".agent-secret-error")');
    await shot('theme-' + theme);
    assert.equal(await client.eval(offPalette), '', `${theme}: text off the palette while asking`);
    await readable(`${theme} asking`);
    const give = await client.eval('(()=>{const b=document.querySelector(".agent-secret-card>footer .agent-secret-give").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()');
    await mouse('mouseMoved', give.x, give.y, 0); await delay(60);
    await readable(`${theme} Give under the pointer`);
    await mouse('mouseMoved', 2, 2, 0);
    await click('.agent-secret-key');
    await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
    assert.equal(await client.eval(offPalette), '', `${theme}: text off the palette on the saved key step`);
    await readable(`${theme} saved key step`);
    await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await until('!!document.querySelector(".agent-secret-field")&&!document.querySelector(".agent-secret-forget").disabled');
    await click('.agent-secret-forget');
    await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
    assert.equal(await client.eval(offPalette), '', `${theme}: text off the palette on the forget step`);
    await readable(`${theme} forget step`);
    await client.eval('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await until('!!document.querySelector(".agent-secret-field")');
    await type('half');
    await client.eval('f.requests=[];f.emit()');
    await until('!!document.querySelector(".agent-secret-ended")');
    await until('!document.querySelector(".agent-secret-card>footer .agent-secret-give").disabled');
    assert.equal(await client.eval(offPalette), '', `${theme}: text off the palette when ended`);
    await readable(`${theme} ended`);
    await click('.agent-secret-card>footer .agent-secret-give'); await until('!document.querySelector(".agent-secret-card")');
    checks.push(`every state reads and stays on the four text colours in ${theme}`); console.log('PASS ' + checks.at(-1));
  }
  await client.eval('document.documentElement.dataset.theme="dark"');

  // The agent's words can be selected with the mouse and copied: an address or a user name in them is needed elsewhere.
  const menuRule = fs.readFileSync(path.join(repo, 'src-tauri/src/window_init.js'), 'utf8').match(/  document\.addEventListener\('contextmenu'[\s\S]*?\n  \}\);/)[0];
  await client.eval(`${menuRule};document.addEventListener('contextmenu',e=>{f.menuShown=!e.defaultPrevented});document.addEventListener('copy',()=>{f.copied=String(getSelection())})`);
  await client.eval(`f.ask({id:"copy",label:"Gitea password on the build machine",reason:"To create your account; you sign in at http://build.example.test:3000 with it."})`);
  await until('!!document.querySelector(".agent-secret-card .agent-secret-words")');
  const words = await client.eval(`(()=>{const d=document.querySelectorAll(".agent-secret-card .agent-secret-words")[1],r=document.createRange();r.selectNodeContents(d);const b=r.getClientRects(),first=b[0],last=b[b.length-1];return {x:first.left+1,y:first.top+first.height/2,x2:last.right-1,y2:last.top+last.height/2}})()`);
  await mouse('mouseMoved', words.x, words.y, 0);
  await mouse('mousePressed', words.x, words.y, 1);
  await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: words.x2, y: words.y2, button: 'left', buttons: 1 });
  await mouse('mouseReleased', words.x2, words.y2, 1);
  await check('the agent\'s words are selected by dragging over them', 'String(getSelection()).includes("http://build.example.test:3000")');
  for (const type of ['keyDown', 'keyUp']) await client.call('Input.dispatchKeyEvent', { type, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2, ...(type === 'keyDown' ? { commands: ['copy'] } : {}) });
  await check('Ctrl+C copies them', '(f.copied||"").startsWith("To create your account; you sign in at http://build.example.test:3000")');
  await client.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: words.x + 20, y: words.y, button: 'right', clickCount: 1 });
  await client.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: words.x + 20, y: words.y, button: 'right', clickCount: 1 });
  await check('a right click on them offers Copy', 'f.menuShown===true');
  await client.eval('getSelection().removeAllRanges()');
  await client.eval(`document.querySelector(".agent-secret-said").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))`);
  await check('with nothing selected the right click stays as it is everywhere in the app', 'f.menuShown===false');
  await check('the field, the buttons and the switch are not made selectable', '["agent-secret-field","agent-secret-keep","agent-secret-give"].every(c=>getComputedStyle(document.querySelector(".agent-secret-card ."+c)).userSelect==="none")');
  await client.eval('f.requests=[];f.emit()');
  await until('!document.querySelector(".agent-secret-card")||!!document.querySelector(".agent-secret-ended")');
  await check('copying is not typing: when the agent stops asking, nothing says that typed text was lost', '!/what you typed/.test(document.querySelector(".agent-secret-card")?.textContent??"")');
  if (await client.eval('!!document.querySelector(".agent-secret-ended")')) { await click('.agent-secret-card>footer .agent-secret-give'); }
  await until('!document.querySelector(".agent-secret-card")');

  await client.eval(`f.ask({id:"z",label:"<img src=x onerror=window.pwned=1>",reason:"<script>window.pwned=1</"+"script>",agent:"<b>Mia</b>",projectName:"${'x'.repeat(200)}",project:"${'x'.repeat(200)}"})`);
  await until('!!document.querySelector(".agent-secret-card")');
  await check('what an agent wrote stays text', '(()=>{return !window.pwned&&!document.querySelector(".agent-secret-card img")&&!!document.querySelector(".agent-secret-disc svg")&&!document.querySelector(".agent-secret-card script,.agent-secret-card b")})()');
  await client.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 620, deviceScaleFactor: 1, mobile: false });
  await shot('narrow');
  await check('the card fits a narrow window', '(()=>{const c=document.querySelector(".agent-secret-card"),r=c.getBoundingClientRect(),b=document.querySelector(".agent-secret-give").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&c.scrollWidth<=c.clientWidth&&b.right<=innerWidth})()');
  assert.deepEqual(errors, []);
  console.log('Evidence: ' + artifact);
})().catch((e) => { errors.push(e.stack); console.error(e); process.exitCode = 1; }).finally(async () => {
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify({ checks, errors }, null, 2));
  if (client) { await Promise.race([client.call('Browser.close').catch(() => {}), delay(3000)]); client.close(); } else browser?.kill();
  await server?.close();
});
