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
const count = Number(process.env.CREW || 6);
const pass = (name) => console.log('PASS ' + name);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-build-'));
const siteDir = path.join(work, 'site');
const logs = path.join(work, 'session');
const flow = path.join(logs, 'subagents', 'workflows', 'wf_check');
fs.mkdirSync(siteDir);
fs.mkdirSync(flow, { recursive: true });
fs.writeFileSync(`${logs}.jsonl`, '');
const mark = (i) => `<!--slot-${String(i + 1).padStart(2, '0')}-->`;
const part = (i) => `<section id="s${i}"><h2>Part ${i}</h2><p>Words about this part of the page, long enough for a line or two.</p><div class="grid">${[1, 2, 3].map((n) => `<div class="card"><h3>Card ${i}.${n}</h3><p>One short thing.</p></div>`).join('')}</div></section>`;
const css = 'body{margin:0;background:rgb(13,16,32);color:#eee;font:17px/1.6 system-ui}section{padding:60px 40px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.card{padding:20px;border:1px solid #334;border-radius:10px;background:#151a33}';
const pagePath = path.join(siteDir, 'index.html');
fs.writeFileSync(pagePath, `<!doctype html><html><head><meta charset="utf-8"><title>Build</title><style>${css}</style></head><body>\n${Array.from({ length: count }, (_, i) => mark(i)).join('\n')}\n</body></html>\n`);
const site = http.createServer((req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'text/html');
  res.end(fs.readFileSync(pagePath));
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
const env = { ...process.env, AGENT_BROWSER_CDP: grant.url, AGENT_BROWSER_SESSION: 'build-check-' + process.pid, AGENT_BROWSER_NO_VERSION_CHECK: '1', AGENT_BROWSER_IDLE_TIMEOUT_MS: '60000' };
const run = (...args) => new Promise((resolve) => execFile(cli, args, { env, windowsHide: true, timeout: 40000 }, (error, stdout, stderr) => resolve({ ok: !error, text: (stdout + stderr).trim() })));
const last = async (...args) => (await run(...args)).text.split('\n').pop();
assert.ok((await run('open', base + '/')).ok);
await wait(2200);

await run('eval', `window.seen_ = {}; window.frames_ = []; window.lowest_ = 0; let last = performance.now(); (function tick(now) { window.frames_.push(now - last); last = now; window.lowest_ = scrollY < window.lowest_ - 2 ? -1 : Math.max(window.lowest_, scrollY); document.querySelectorAll('h2').forEach((el) => { if (!window.seen_[el.textContent] && getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).clipPath === 'none') window.seen_[el.textContent] = now; }); requestAnimationFrame(tick); })(last); 1`);

const tool = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const answered = { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } };
const finished = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };
const says = Array.from({ length: count }, (_, i) => {
  const log = path.join(flow, `agent-b${i}.jsonl`);
  fs.writeFileSync(log.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ description: `Part ${i + 1}` }));
  return (line) => fs.appendFileSync(log, JSON.stringify(line) + '\n');
});
const crew = async () => (await evaluate('window.spalestudio.browserBridgeStatus()')).find((d) => d.workspaceId === scope)?.crew ?? [];
says.forEach((say) => say(tool('Read', { file_path: pagePath })));
await wait(2500);
assert.ok((await crew()).length >= count, 'every helper is listed');
const saved = [];
const save = async (i) => {
  says[i](tool('Edit', { file_path: pagePath, old_string: mark(i), new_string: part(i) }));
  await wait(80);
  fs.writeFileSync(pagePath, fs.readFileSync(pagePath, 'utf8').replace(mark(i), () => part(i)));
  saved[i] = Number(await last('eval', 'performance.now()'));
};
const seen = async () => JSON.parse(JSON.parse(await last('eval', `JSON.stringify(window.seen_)`)));

const end = count - 1;
await save(end);
await wait(3500);
assert.equal(await last('eval', `getComputedStyle(document.body).backgroundColor`).then((text) => text.replace(/"/g, '')), 'rgb(13, 16, 32)');
assert.ok((await seen())[`Part ${end}`], 'the part that was saved is up, though the parts above it are missing');
assert.equal(await last('eval', `document.querySelectorAll('section').length`), '1');
pass('a part comes up as soon as it is saved, on the page\'s own background, whatever is missing above it');

for (let i = 0; i < end; i++) {
  await save(i);
  await wait(350);
}
says[0](tool('StructuredOutput', { result: 'ok' }));
says[0](answered);
for (let i = 1; i < count; i++) says[i](finished);
const lastEnded = Number(await last('eval', 'performance.now()'));
await wait(1200);
assert.equal((await crew()).filter((row) => !['Working', 'Idle', 'Building'].includes(row.doing)).length, 0, 'a helper that finished has stopped working');
pass('helpers stop when they end, whichever way they end');

for (let i = 0; i < 30 && Object.keys(await seen()).length < count; i++) await wait(500);
const shown = await seen();
const times = Array.from({ length: count }, (_, i) => shown[`Part ${i}`]);
assert.ok(times.every(Boolean), 'everything came up: ' + JSON.stringify(shown));
const behind = times.map((at, i) => Math.round(at - saved[i]));
console.log(`     each part's heading was up ${behind.join(', ')} ms after its save`);
assert.ok(Math.max(...behind) < 4000, 'no part waits for another: ' + behind.join(', '));
pass('every part came up when it was saved, not when its turn in the page came');
for (let i = 0; i < 20 && (await last('eval', `[...document.querySelectorAll('h2,h3,p,.card')].filter((el) => getComputedStyle(el).visibility !== 'visible').length`)) !== '0'; i++) await wait(250);
const builtAt = Number(await last('eval', 'performance.now()'));
console.log(`     the page was built ${Math.round(builtAt - lastEnded)} ms after the last helper ended`);
assert.ok(builtAt - lastEnded < 6000, 'the page is finished about when the helpers are');
pass('and the page was finished about when the helpers were');
await wait(3000);
assert.equal(await last('eval', `window.lowest_ < 0`), 'false');
pass('the page only went down');
const stats = JSON.parse(JSON.parse(await last('eval', `JSON.stringify((() => { const f = window.frames_.slice(1).sort((a, b) => a - b); return { frames: f.length, p95: Math.round(f[Math.floor(f.length * 0.95)]), worst: Math.round(f[f.length - 1]) }; })())`)));
console.log(`     frames ${stats.frames}, 95% within ${stats.p95} ms, worst ${stats.worst} ms`);
assert.ok(stats.p95 < 40);
pass('and stayed smooth');
assert.equal(await last('eval', `document.querySelectorAll('section').length`), String(count));
assert.equal(await last('eval', `[...document.querySelectorAll('h2,h3,p,.card')].filter((el) => getComputedStyle(el).visibility !== 'visible').length`), '0');
pass('nothing is left hidden at the end');
assert.equal((await crew()).filter((row) => row.doing === 'Building').length, 0, 'and finished helpers have left the list');
pass('and those that finished leave the list with their arrows');

await evaluate(`window.spalestudio.browserBridgeStop(${JSON.stringify(scope)})`);
ws.close();
site.close();
fs.rmSync(work, { recursive: true, force: true });
console.log('Browser build checks passed.');
process.exit(0);
