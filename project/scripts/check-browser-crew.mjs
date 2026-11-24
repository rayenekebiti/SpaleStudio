import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repo, 'node_modules/agent-browser/bin/agent-browser-win32-x64.exe');
const cdpPort = process.env.BRIDGE_CDP || '9334';
const count = Number(process.env.CREW || 12);
const pass = (name) => console.log('PASS ' + name);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-crew-'));
const siteDir = path.join(work, 'site');
const logs = path.join(work, 'session');
const flow = path.join(logs, 'subagents', 'workflows', 'wf_check');
fs.mkdirSync(siteDir);
fs.mkdirSync(flow, { recursive: true });
fs.writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><title>Crew</title><link rel="stylesheet" href="live.css"><h1 class="top">One page</h1><div style="height:2400px"></div><section class="sims"><!--sim--></section>\n');
fs.writeFileSync(path.join(siteDir, 'live.css'), 'body {\n  margin: 0;\n  font: 16px system-ui;\n}\n');
fs.writeFileSync(`${logs}.jsonl`, '');

const site = http.createServer((req, res) => {
  const name = req.url === '/' ? 'index.html' : path.basename(req.url.split('?')[0]);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'text/html');
  try { res.end(fs.readFileSync(path.join(siteDir, name))); } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;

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

const scope = await evaluate(`(async()=>{const n=performance.getEntriesByType('resource').map(r=>r.name).filter(x=>x.includes('lib/browser/workspace-browser.ts')).pop();const m=await import(n||'/lib/browser/workspace-browser.ts');const s=m.currentBrowserWorkspace();m.openWorkspaceBrowser(${JSON.stringify(base + '/')});await new Promise(r=>setTimeout(r,2000));return s})()`);
await evaluate(`window.spalestudio.browserBridgeDevCrew(${JSON.stringify(`${logs}.jsonl`)}, ${JSON.stringify(siteDir)})`);
const grant = await evaluate(`window.spalestudio.browserBridgeDevGrant(${JSON.stringify(scope)})`);
assert.ok(grant?.ok, 'a debug build hands out a test grant');
const env = { ...process.env, AGENT_BROWSER_CDP: grant.url, AGENT_BROWSER_SESSION: 'crew-check-' + process.pid, AGENT_BROWSER_NO_VERSION_CHECK: '1', AGENT_BROWSER_IDLE_TIMEOUT_MS: '40000' };
const run = (...args) => new Promise((resolve) => execFile(cli, args, { env, windowsHide: true, timeout: 40000 }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout + stderr).trim() })));
assert.ok((await run('open', base + '/')).ok);
await wait(2200);

const tool = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const answered = { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } };
const finished = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };
const pagePath = path.join(siteDir, 'index.html');
const sheetPath = path.join(siteDir, 'live.css');
let saving = Promise.resolve();
const save = (file, change) => (saving = saving.then(() => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')))));

async function helper(i) {
  const log = path.join(flow, `agent-h${i}.jsonl`);
  fs.writeFileSync(log.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ description: `${String(i + 1).padStart(2, '0')} Block` }));
  const say = (line) => fs.appendFileSync(log, JSON.stringify(line) + '\n');
  await wait(i * 2000 / count);
  say(tool('Read', { file_path: pagePath }));
  await wait(3600);
  say(answered);
  say(tool('Edit', { file_path: pagePath, new_string: `<div class="sim-${i}">Block ${i + 1}</div>` }));
  await wait(100);
  await save(pagePath, (html) => html.replace('<!--sim-->', `<div class="sim-${i}">Block ${i + 1}</div>\n<!--sim-->`));
  await wait(900);
  say(answered);
  say(tool('Edit', { file_path: sheetPath, new_string: `.sim-${i} { background: hsl(${i * 47} 70% 80%); }` }));
  await wait(100);
  await save(sheetPath, (css) => `${css}.sim-${i} {\n  padding: 12px;\n  background: hsl(${i * 47} 70% 80%);\n}\n`);
  await wait(3500);
  say(finished);
}

const crew = async () => (await evaluate('window.spalestudio.browserBridgeStatus()')).find((d) => d.workspaceId === scope)?.crew ?? [];
const band = () => evaluate(`document.querySelector('.sb-driver')?.getAttribute('aria-label') ?? null`);
await run('eval', `window.frames_ = []; let last = performance.now(); (function tick(now) { window.frames_.push(now - last); last = now; requestAnimationFrame(tick); })(last); 1`);
await evaluate(`(() => { const open = document.querySelector('.sb-crew-open[aria-expanded="true"]'); if (open) open.click(); })()`);
const helpers = Promise.all(Array.from({ length: count }, (_, i) => helper(i)));

await wait(3000);
const reading = await crew();
assert.ok(reading.length >= count, `all ${count} show, not one: ${reading.length}`);
assert.ok(reading.filter((row) => row.doing === 'Reading index.html').length >= count - 1, JSON.stringify(reading.slice(0, 3)));
assert.equal(new Set(reading.map((row) => row.key)).size, reading.length);
assert.equal(new Set(reading.map((row) => row.colour)).size >= count - 1, true, 'each has its own colour');
pass(`${reading.length} helpers in one terminal show as ${reading.length}, each with what it is doing`);
assert.equal(await band(), `${reading.length} agents working`);
assert.equal(await evaluate(`document.querySelectorAll('.sb-driver-face.sb-face').length`), 3);
await evaluate(`(() => { const open = document.querySelector('.sb-crew-open[aria-expanded="true"]'); if (open) open.click(); })()`);
await wait(150);
assert.equal(await evaluate(`document.querySelectorAll('.sb-crew-row').length`), 0);
pass('the band stays small: three logos and how many there are');
await evaluate(`document.querySelector('.sb-crew-open').click()`);
await wait(150);
assert.equal(await evaluate(`document.querySelectorAll('.sb-crew-row').length`), reading.length);
assert.equal(await evaluate(`document.querySelectorAll('.sb-crew-row .sb-face-art').length`), reading.length);
pass('and a press on it lists everyone, each with its logo');

await wait(2400);
const editing = await crew();
assert.ok(editing.some((row) => /^Editing (index\.html|live\.css)$/.test(row.doing)), JSON.stringify(editing.slice(0, 3)));
pass('what each is doing changes as it happens');
fs.mkdirSync(path.join(work, 'shots'), { recursive: true });
await helpers;
const smooth = JSON.parse(JSON.parse((await run('eval', `JSON.stringify((() => { const f = window.frames_.slice(1).sort((a, b) => a - b); return { frames: f.length, p95: Math.round(f[Math.floor(f.length * 0.95)]), worst: Math.round(f[f.length - 1]) }; })())`)).text.split('\n').pop()));
console.log(`     frames ${smooth.frames}, 95% within ${smooth.p95} ms, worst ${smooth.worst} ms`);
assert.ok(smooth.p95 < 60, 'the page stays smooth with a crowd on it');
pass('and the page stayed smooth under all of them');
assert.equal((fs.readFileSync(pagePath, 'utf8').match(/class="sim-/g) || []).length, count);
await wait(1500);
assert.equal((await crew()).filter((row) => /Reading|Editing/.test(row.doing)).length, 0);
pass('and each leaves when it is done');
assert.equal((await run('eval', `document.querySelectorAll('[class^="sim-"]').length`)).text.split('\n').pop(), String(count));
pass('every save reached the one page, live');
let reached = 0;
for (let i = 0; i < 40 && reached <= 1000; i++) {
  await wait(1000);
  reached = Number((await run('eval', 'Math.round(scrollY)')).text.split('\n').pop());
}
assert.ok(reached > 1000, `the page went to where the work is: ${reached}`);
pass('and the page went down to the work, a piece at a time');

await evaluate(`window.spalestudio.browserBridgeStop(${JSON.stringify(scope)})`);
const source = fs.readFileSync(path.join(repo, 'src-tauri/src/browser_bridge.rs'), 'utf8');
assert.match(source, /#\[cfg\(debug_assertions\)\]\s+pub fn dev_crew/);
assert.match(fs.readFileSync(path.join(repo, 'src-tauri/src/main.rs'), 'utf8'), /#\[cfg\(debug_assertions\)\]\s+"browserBridgeDevCrew"/);
pass('the test door is compiled out of a release');

ws.close();
site.close();
fs.rmSync(work, { recursive: true, force: true });
console.log('Browser crew checks passed.');
