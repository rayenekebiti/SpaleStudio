import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repo, 'node_modules/agent-browser/bin/agent-browser-win32-x64.exe');
const cdpPort = process.env.BRIDGE_CDP || '9334';
const pass = (name) => console.log('PASS ' + name);

const page = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find((p) => p.type === 'page' && /5180/.test(p.url));
assert.ok(page, 'the dev window answers on CDP');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const waiting = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
const evaluate = (expression) => new Promise((r) => {
  const id = ++seq;
  waiting.set(id, (d) => r(d.result?.result?.value));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});

const site = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(req.url === '/two' ? '<!doctype html><title>Second</title><h1>Second page</h1>'
    : '<!doctype html><title>First</title><h1 id="h">First</h1><label>Name <input id="name"></label><button id="go" onclick="h.textContent=\'Hello \'+document.getElementById(\'name\').value">Go</button>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

const scope = await evaluate(`(async()=>{const n=performance.getEntriesByType('resource').map(r=>r.name).filter(x=>x.includes('lib/browser/workspace-browser.ts')).pop();const m=await import(n||'/lib/browser/workspace-browser.ts');const s=m.currentBrowserWorkspace();m.openWorkspaceBrowser(${JSON.stringify(base + '/')});await new Promise(r=>setTimeout(r,2000));return s})()`);
const grant = await evaluate(`window.spalestudio.browserBridgeDevGrant(${JSON.stringify(scope)})`);
assert.ok(grant?.ok, 'a debug build hands out a test grant');
const endpoint = new URL(grant.url);

const env = { ...process.env, AGENT_BROWSER_CDP: grant.url, AGENT_BROWSER_SESSION: 'bridge-check-' + process.pid, AGENT_BROWSER_NO_VERSION_CHECK: '1', AGENT_BROWSER_IDLE_TIMEOUT_MS: '20000' };
const run = (...args) => new Promise((resolve) => execFile(cli, args, { env, windowsHide: true, timeout: 40000 }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout + stderr).trim() })));

const snapshot = await run('snapshot', '-i');
assert.match(snapshot.text, /textbox "Name"/, snapshot.text);
assert.match(snapshot.text, /button "Go"/);
pass('the page reads as a snapshot with references');
assert.ok((await run('fill', '#name', 'Alex')).ok);
assert.ok((await run('click', '#go')).ok);
const cursors = async () => (await run('eval', `document.documentElement.querySelectorAll(':scope > [data-spale-agents]').length`)).text.split('\n').pop();
assert.equal(await cursors(), '1');
pass('its cursor is on the page while it works');
assert.equal((await run('eval', `typeof globalThis.__spaleRun + typeof globalThis.spaleAgentAsk + String(document.querySelector('[data-spale-agents]').shadowRoot)`)).text.split('\n').pop().replace(/"/g, ''), 'undefinedundefinednull');
pass('and the page cannot reach it, or speak for the person');
const point = await new Promise((resolve, reject) => {
  const raw = new WebSocket(grant.url);
  let n = 0;
  const said = new Map();
  const ask = (method, params = {}) => new Promise((r) => { said.set(++n, r); raw.send(JSON.stringify({ id: n, method, params })); });
  raw.onerror = () => reject(new Error('the check could not connect'));
  raw.onmessage = (m) => { const d = JSON.parse(m.data); said.get(d.id)?.(d.result ?? d.error); said.delete(d.id); };
  raw.onopen = async () => {
    const tree = await ask('Page.getFrameTree');
    const world = await ask('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'spale-agents' });
    await ask('Runtime.evaluate', { contextId: world.executionContextId, expression: `for (let who = 1; who < 5000; who++) spaleAgentAsk(JSON.stringify({ who, sel: 'h1 "First"' }))` });
    raw.close();
    resolve();
  };
});
await point;
await new Promise((r) => setTimeout(r, 700));
assert.equal(await evaluate(`document.querySelector('.sb-driver-about')?.textContent ?? null`), 'h1 "First"');
assert.ok(await evaluate(`document.activeElement === document.querySelector('.sb-driver-field')`));
await evaluate(`document.querySelector('.sb-driver-close').click()`);
pass('pointing at something opens the band for that agent, with the keyboard there');
assert.equal((await run('get', 'text', '#h')).text.split('\n').pop(), 'Hello Alex');
pass('typing and clicking reach the page');
await run('open', base + '/two');
assert.equal((await run('get', 'title')).text.split('\n').pop(), 'Second');
pass('it navigates');
const picture = path.join(os.tmpdir(), `bridge-check-${process.pid}.png`);
assert.ok((await run('screenshot', picture)).ok);
assert.ok(fs.statSync(picture).size > 500);
fs.rmSync(picture);
pass('a screenshot comes back');
assert.equal((await run('eval', `getComputedStyle(document.querySelector('[data-spale-agents]')).visibility`)).text.split('\n').pop().replace(/"/g, ''), 'visible');
pass('and the cursor is back on the page after it');

assert.match((await run('cookies', 'get')).text, /out of an agent's reach/);
pass('cookies are refused');
const shake = (extra = '', pathname = endpoint.pathname, host = endpoint.host) => new Promise((resolve) => {
  const s = net.connect(Number(endpoint.port), '127.0.0.1', () => s.write(`GET ${pathname} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`));
  s.once('data', (d) => { s.destroy(); resolve(String(d).split('\r\n')[0]); });
});
assert.match(await shake('', '/devtools/browser/' + '0'.repeat(64)), / 404 /);
assert.match(await shake('Origin: https://example.invalid\r\n'), / 403 /);
assert.match(await shake('', endpoint.pathname, 'example.invalid'), / 404 /);
assert.match(await shake('', '/json/list'), / 404 /);
pass('a wrong token, a web page and a foreign host are refused, and no target list exists');

const driving = () => evaluate('window.spalestudio.browserBridgeStatus()');
const band = () => evaluate(`document.querySelector('.sb-driver')?.getAttribute('aria-label') ?? null`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(1800);
await run('get', 'url');
assert.ok((await driving()).some((d) => d.workspaceId === scope));
assert.match(await band(), / is working$/);
pass('the Browser says who is working while a command runs');
await run('eval', `setTimeout(() => { window.leftOnPage = document.querySelectorAll('[data-spale-agents]').length; }, 16200), 1`);
await wait(16800);
assert.equal(await band(), null);
pass('and says nothing once the agent is quiet, though its tool stays connected');
assert.equal((await run('eval', 'window.leftOnPage')).text.split('\n').pop(), '1');
pass('and its cursor stays on the page: it goes when the agent is off, not when it is idle');
await run('get', 'url');
assert.match(await band(), / is working$/);
pass('the next command brings it back');
await evaluate(`window.spalestudio.browserBridgeStop(${JSON.stringify(scope)})`);
await wait(900);
assert.ok(!(await driving()).some((d) => d.workspaceId === scope));
pass('Stop ends it at once');
assert.match(await shake(), / 403 /);
pass('and it stays stopped');

const source = fs.readFileSync(path.join(repo, 'src-tauri/src/browser_bridge.rs'), 'utf8');
assert.match(source, /#\[cfg\(debug_assertions\)\]\s+pub fn dev_grant/);
assert.match(fs.readFileSync(path.join(repo, 'src-tauri/src/main.rs'), 'utf8'), /#\[cfg\(debug_assertions\)\]\s+"browserBridgeDevGrant"/);
pass('the test door is compiled out of a release');

ws.close();
site.close();
console.log('Browser bridge checks passed.');
