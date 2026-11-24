const fixtureHtml = String.raw `<!doctype html><html><head><meta charset="utf-8"><title>Saved session readability</title><style>html,body,#root{height:100%;margin:0;background:#0a0a0a}#root{height:100%}</style></head><body><main id="root"></main><script type="module">
import React from 'react';import {createRoot} from 'react-dom/client';
const E='\x1b';
const paintedRow=(row,label)=>E+'['+row+';3H'+E+'[48;2;28;64;96m'+label.padEnd(22,' ')+E+'[48;2;60;88;116m'+'BG_RIGHT'.padEnd(16,' ')+E+'[0m';
const frame=thought=>E+'[H'+E+'[2J'
 +E+'[1;3H'+E+'[36mBuild'+E+'[0m \u00b7 '+E+'[1;35mKimi K3'+E+'[0m Kimi For Coding \u00b7 max'
 +E+'[2;3H/D:\\examples\\example mcp'
 +E+'[4;3H12.0K (1%)  ctrl+p commands'
 +E+'[4;60HD:\\examples\\example mcp'
 +E+'[6;3HExact reply'
 +E+'[6;60HReply with exactly SPALE_HISTORY_20260911_A2.'
 +E+'[7;60H'+E+'[38;2;255;170;0mThought: '+thought+E+'[0m'
 +E+'[9;3H\u2022 spalecontest-memory Connected'
 +E+'[11;3H\u256d'+'\u2500'.repeat(40)+'\u256e'
 +E+'[12;3H\u2502 ask me anything'+' '.repeat(23)+'\u2502'
 +E+'[13;3H\u2570'+'\u2500'.repeat(40)+'\u256f'
 +paintedRow(17,'BG_ROW_A')+paintedRow(18,'BG_ROW_B')+paintedRow(19,'BG_ROW_C');
const LONG='The agent explained the change in one long sentence that the terminal wrapped across three rows because the grid was only 120 columns wide, and a reader should still see it as one sentence here.';
// A file an agent printed, with the red and green a diff is actually drawn in.
const tint=i=>i===3?E+'[32m':i===4?E+'[31m':'';
const code=Array.from({length:40},(_,i)=>tint(i)+'  '+String(i+1).padStart(3,' ')+' \u2502 '+(i===0?'export function handler(request) {':i===39?'}':i===3?'+   const parsed = schema.parse(request.body);':i===4?'-   const parsed = request.body;':'    const value = request.body[\''+'field'+i+'\'] ?? null;')+(tint(i)?E+'[0m':'')).join('\r\n');
const records=[
 {seq:1,kind:'start',cols:120,rows:30},
 {seq:2,kind:'output',data:E+'[?1049h'+frame('1.1s')+frame('3.4s')+frame('6.2s')},
 {seq:3,kind:'input',data:'are you there'},
 // The same window one turn later: a thread should not show it twice.
 {seq:4,kind:'output',data:frame('6.2s')+E+'[15;3HYes.'},
 {seq:5,kind:'input',data:'write the handler'},
 {seq:6,kind:'output',data:E+'[?1049l'+E+'[H'+E+'[2J'+LONG+'\r\n\r\nI rewrote src/app/handler.ts:\r\n'+code+'\r\nDone.\r\n'},
 {seq:7,kind:'input',data:'show the diff'},
 // A window with different content: kept, and the newest screen of the thread.
 {seq:8,kind:'output',data:E+'[?1049h'+E+'[H'+E+'[2J'+E+'[1;3H┌'+'─'.repeat(30)+'┐'+E+'[2;3H│ diff of handler.ts'+' '+'│'+E+'[4;3HReviewed 40 lines, 2 hunks'+E+'[6;3HPress q to leave the diff'},
];
const entry={id:'archive-current',sessionId:'live-session',provider:'opencode',title:'OpenCode history verification 2',cwd:'D:/examples/example mcp',createdAt:1788711000000,updatedAt:1788711000000,mode:'gui'};
const f=window.__fixture={records,entry,calls:[]};
f.paintedRows=()=>{
 const pre=document.querySelector('.asg-block--screen .asg-fixed');
 const box=el=>{const r=el.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};
 const spans=[...pre.querySelectorAll('span')].filter(el=>/^BG_ROW_[ABC]/.test(el.textContent));
 return{lineHeight:parseFloat(getComputedStyle(pre).lineHeight),fits:pre.scrollWidth<=pre.parentElement.clientWidth+1,rows:spans.map(el=>{
  const range=document.createRange();range.setStart(el.firstChild,0);range.setEnd(el.firstChild,1);
  const right=el.nextElementSibling;
  return{label:el.textContent.trim(),...box(el),columns:el.textContent.length,cellWidth:range.getBoundingClientRect().width,background:getComputedStyle(el).backgroundColor,rightRun:right?{...box(right),text:right.textContent,background:getComputedStyle(right).backgroundColor}:null};
 })};
};

window.spalestudio={agentSessionHistory:async(op,input)=>{f.calls.push(op);
 if(op==='get')return{ok:true,entry,draft:'',draftRevision:0};
 if(op==='list')return{ok:true,entries:[entry],more:false};
 if(op==='read')return input.cursor?{ok:true,records:[],cursor:input.cursor,nextCursor:input.cursor,fileBytes:900,eof:true}:{ok:true,records:f.records,cursor:0,nextCursor:900,fileBytes:900,eof:true};
 if(op==='update')return{ok:true,entry,draftRevision:1};
 throw Error('Unknown op '+op)}};
window.spalestudio.showConfirmDialog=async()=>false;
window.spalestudio.providerHistoryList=async()=>({entries:[],more:false});
window.spalestudio.providerHistoryRead=async()=>({messages:[]});
const {TERMINAL_THEMES}=await import('@shared/constants.ts');
f.palette=TERMINAL_THEMES['spale-dark'];
const {ArchiveReplay,withoutRepeats}=await import('/components/terminal/transcript-replay.ts');
f.probe=async()=>{const engine=new ArchiveReplay();try{const out=await engine.apply(records,()=>false);return withoutRepeats(out).map(m=>({kind:m.kind,cols:m.cols,screen:m.screen,lines:m.text.split(String.fromCharCode(10)).length,head:m.text.slice(0,90)}));}catch(error){return 'ERR '+error.message+' | '+error.stack;}};
const {AgentSessionGui}=await import('/components/terminal/AgentSessionGui.tsx');
const root=createRoot(document.getElementById('root'));
root.render(React.createElement(AgentSessionGui,{session:{id:'live-session',archiveId:'archive-current',type:'agent',name:entry.title,cwd:entry.cwd,shell:'powershell',createdAt:entry.createdAt,isActive:false,cliId:'opencode'},archiveId:'archive-current',visible:true,onShowTerminal:()=>{},onSend:async()=>{},onInterrupt:()=>{}}));
f.ready=true;
</script></body></html>`;
const storeStub = "const state={sessions:[],restoreSession:()=>{},setActive:()=>{}};export const useTerminalStore={getState:()=>state,subscribe:()=>()=>{}};";
const projectStub = "export const useProjectStore={getState:()=>({currentProject:{metadata:{id:'project-a'}}}),subscribe:()=>()=>{}};";
const workspaceStub = "export const useEnhancedWorkspaceStore={getState:()=>({currentWorkspaceId:'workspace-a'}),subscribe:()=>()=>{}};";
const resumeStub = "export function canResumeAgentHistory(){return false;}export function resumeAgentHistory(){return Promise.reject(Error('not in this fixture'));}";
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-transcript-'));
const port = 5196;
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const chrome = process.env.CHROME_PATH || candidates.find(candidate => fs.existsSync(candidate));
if (!chrome || !fs.existsSync(chrome)) throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
fs.mkdirSync(artifact, { recursive: true });
const results = { at: new Date().toISOString(), scope: 'Real AgentSessionGui replaying a mocked terminal archive in isolated Chromium. Native history is mocked; no CLI runs.', checks: [], errors: [] };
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
    } else if (packet.method === 'Runtime.exceptionThrown') results.errors.push(packet.params.exceptionDetails.text + ' ' + (packet.params.exceptionDetails.exception?.description || ''));
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 20000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const response = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result?.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function until(expression, label) {
  for (let n = 0; n < 100; n++) { if (await client.evaluate(expression)) return; await delay(100); }
  const dump = await client.evaluate("({html:document.querySelector('.asg-transcript')?.innerHTML.slice(0,1200)??document.body.innerHTML.slice(0,600),calls:window.__fixture?.calls})").catch(() => null);
  fs.writeFileSync(path.join(artifact, 'timeout-dump.json'), JSON.stringify(dump, null, 2));
  throw Error('Timeout: ' + label);
}
async function check(name, expression) {
  const value = await client.evaluate(expression);
  assert.equal(value, true, name + ' [' + JSON.stringify(value) + ']');
  results.checks.push({ name, pass: true });
  console.log('PASS ' + name);
}
async function checkPaintedRows(label) {
  const measured = await client.evaluate('window.__fixture.paintedRows()');
  fs.writeFileSync(path.join(artifact, 'painted-rows-' + label + '.json'), JSON.stringify(measured, null, 2));
  assert.equal(measured.rows.length, 3, 'three consecutive ANSI background rows are present');
  assert.ok(measured.rows.every(row => Math.abs(row.height - measured.lineHeight) <= 0.1), label + ': painted height fills row ' + JSON.stringify(measured));
  results.checks.push({ name: label + ': colored spans fill the terminal row height', pass: true });
  console.log('PASS ' + label + ': colored spans fill the terminal row height');
  assert.ok(measured.rows.slice(1).every((row, index) => Math.abs(row.top - measured.rows[index].bottom) <= 0.1), label + ': consecutive background rows leave no stripe ' + JSON.stringify(measured));
  results.checks.push({ name: label + ': consecutive background rows meet without gaps', pass: true });
  console.log('PASS ' + label + ': consecutive background rows meet without gaps');
  assert.ok(measured.fits && measured.rows.every(row => row.background === 'rgb(28, 64, 96)' && row.rightRun?.background === 'rgb(60, 88, 116)' && row.rightRun.text.startsWith('BG_RIGHT') && Math.abs(row.width - row.columns * row.cellWidth) <= 0.5 && Math.abs(row.rightRun.left - row.right) <= 0.1 && Math.abs(row.rightRun.top - row.top) <= 0.1), label + ': painted inline blocks preserve column width ' + JSON.stringify(measured));
  results.checks.push({ name: label + ': background columns preserve their widths and fit', pass: true });
  console.log('PASS ' + label + ': background columns preserve their widths and fit');
}
async function screenshot(name) {
  const shot = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(artifact, name), Buffer.from(shot.data, 'base64'));
}
async function main() {
  const { createServer } = await import(pathToFileURL(path.join(repo, 'node_modules/vite/dist/node/index.js')).href);
  server = await createServer({
    configFile: path.join(repo, 'vite.renderer.config.ts'), cacheDir: path.join(artifact, 'vite-cache'),
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'warn',
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react', '@xterm/xterm'] },
    plugins: [{
      name: 'transcript-fixture', enforce: 'pre',
      transform(_code, id) {
        const file = id.split('?')[0].replaceAll('\\', '/');
        if (file.endsWith('/src/renderer/lib/resume-agent-history.ts')) return { code: resumeStub, map: null };
        if (file.endsWith('/src/renderer/stores/project-store.ts')) return { code: projectStub, map: null };
        if (file.endsWith('/src/renderer/stores/enhanced-workspace-store.ts')) return { code: workspaceStub, map: null };
        if (file.endsWith('/src/renderer/stores/terminal-store.ts')) return { code: storeStub, map: null };
      },
      configureServer(vite) {
        vite.middlewares.use(async (request, response, next) => {
          if (request.url?.split('?')[0] !== '/__transcript.html') return next();
          try { response.setHeader('Content-Type', 'text/html'); response.end(await vite.transformIndexHtml(request.url, fixtureHtml)); }
          catch (error) { next(error); }
        });
      },
    }],
  });
  await server.listen();
  const profile = path.join(artifact, 'chrome-profile-' + Date.now());
  browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--disable-sync', '--window-size=1280,900', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let endpoint = '';
  browser.stderr.on('data', data => { endpoint += String(data); fs.appendFileSync(path.join(artifact, 'chrome.log'), data); });
  let target;
  for (let n = 0; n < 100 && !target; n++) {
    await delay(100);
    const match = /ws:\/\/([^\s]+)/.exec(endpoint);
    if (!match) continue;
    const list = await fetch('http://' + match[1].split('/devtools')[0] + '/json/list').then(response => response.json()).catch(() => null);
    target = list?.find(item => item.type === 'page');
  }
  if (!target) throw Error('The browser never reported a page target');
  client = await connect(target);
  await client.call('Runtime.enable');
  await client.call('Page.enable');
  await client.call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__transcript.html' });
  await until("!!window.__fixture && window.__fixture.ready", 'fixture mounted');
  const probe = await client.evaluate('window.__fixture.probe()');
  fs.writeFileSync(path.join(artifact, 'replay.json'), JSON.stringify(probe, null, 2));
  await until("!!document.querySelector('.asg-block--screen')", 'the replayed screen rendered');
  await until("!!document.querySelector('.asg-block--code')", 'the code block rendered');
  await screenshot('saved-session.png');

  await check('three repaints become one screen', "(()=>{const t=document.querySelector('.asg-transcript').innerText;return t.split('SPALE_HISTORY_20260911_A2').length-1===1&&t.includes('Thought: 6.2s')&&!t.includes('Thought: 1.1s')&&!t.includes('Thought: 3.4s')})()");
  await check('a redrawn window is one block, not one per turn', "(()=>{const screens=document.querySelectorAll('.asg-block--screen');const t=document.querySelector('.asg-transcript').innerText;return screens.length===2&&t.includes('Yes.')&&t.includes('are you there')&&t.includes('write the handler')})()");
  await check('only the newest screen stands open', "(()=>{const s=[...document.querySelectorAll('.asg-block--screen')];return s[0].dataset.open==='false'&&s[1].dataset.open==='true'&&s[1].textContent.includes('diff of handler.ts')})()");
  await client.evaluate("document.querySelector('.asg-block--screen .asg-block-toggle').click()");
  await delay(400);
  await check('an older screen opens on its header', "(()=>{const s=document.querySelector('.asg-block--screen');return s.dataset.open==='true'&&s.querySelector('.asg-block-body > div').getBoundingClientRect().height>60})()");
  await check('the screen is not padded with empty rows', "(()=>{const pre=document.querySelector('.asg-block--screen .asg-fixed');return !/\\n\\s*\\n\\s*\\n/.test(pre.textContent)})()");
  await client.evaluate("(()=>{const style=document.createElement('style');style.id='inline-background-baseline';style.textContent='.asg-block--screen .asg-fixed span { display:inline; height:auto; vertical-align:baseline; }';document.head.append(style)})()");
  const oldPaint = await client.evaluate('window.__fixture.paintedRows()');
  fs.writeFileSync(path.join(artifact, 'painted-rows-inline-baseline.json'), JSON.stringify(oldPaint, null, 2));
  assert.ok(oldPaint.rows.length === 3 && oldPaint.rows.some(row => row.height < oldPaint.lineHeight - 0.5), 'Inline baseline exposes background stripes');
  results.checks.push({ name: 'inline-span baseline reproduces shorter painted backgrounds', pass: true });
  await client.evaluate("document.getElementById('inline-background-baseline').remove()");
  await checkPaintedRows('wide');
  await check('the terminal keeps its colours', "(()=>{const hex=c=>{const m=/rgba?\\((\\d+), ?(\\d+), ?(\\d+)/.exec(c);return m?'#'+[1,2,3].map(i=>(+m[i]).toString(16).padStart(2,'0')).join(''):c};const seen=new Set([...document.querySelectorAll('.asg-block--screen .asg-fixed span')].map(s=>hex(getComputedStyle(s).color)));return seen.has('#ffaa00')&&seen.has(window.__fixture.palette.cyan)&&seen.has(window.__fixture.palette.magenta)&&[...document.querySelectorAll('.asg-fixed span')].some(el=>el.textContent.includes('Kimi K3')&&getComputedStyle(el).fontWeight==='600')})()");
  await check('a diff keeps its red and its green', "(()=>{const hex=c=>{const m=/rgba?\\((\\d+), ?(\\d+), ?(\\d+)/.exec(c);return m?'#'+[1,2,3].map(i=>(+m[i]).toString(16).padStart(2,'0')).join(''):c};const spans=[...document.querySelectorAll('.asg-block--code .asg-fixed span')];const added=spans.find(s=>s.textContent.includes('schema.parse'));const removed=spans.find(s=>s.textContent.includes('const parsed = request.body'));return !!added&&!!removed&&hex(getComputedStyle(added).color)===window.__fixture.palette.green&&hex(getComputedStyle(removed).color)===window.__fixture.palette.red})()");
  await check('the screen keeps its columns on one line', "(()=>{const pre=document.querySelector('.asg-block--screen .asg-fixed');return pre.textContent.split('\\n').some(line=>line.includes('Exact reply')&&line.includes('Reply with exactly'))})()");
  await check('the screen fits the window', "(()=>{const pre=document.querySelector('.asg-block--screen .asg-fixed');const body=pre.parentElement;return pre.scrollWidth<=body.clientWidth+1&&parseFloat(getComputedStyle(pre).fontSize)>=7})()");
  await check('the thread never scrolls sideways', "(()=>{const s=document.querySelector('.asg-transcript');return s.scrollWidth<=s.clientWidth+1})()");
  await check('the whole block is painted, not clipped', "(()=>{const b=[...document.querySelectorAll('.asg-block')].sort((x,y)=>y.getBoundingClientRect().width-x.getBoundingClientRect().width)[0];b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();const y=Math.min(Math.max(r.top+8,8),innerHeight-8);const hit=document.elementFromPoint(r.left+6,y);return b.contains(hit)&&getComputedStyle(b.closest('.asg-output-message')).contentVisibility!=='auto'&&r.width>document.querySelector('.asg-column').clientWidth})()");
  await check('wrapped prose is one sentence again', "document.querySelector('.asg-transcript').innerText.includes('across three rows because the grid was only 120 columns wide, and a reader should still see it as one sentence here.')");
  fs.writeFileSync(path.join(artifact, 'blocks.json'), JSON.stringify(await client.evaluate("(()=>{const box=el=>{const r=el.getBoundingClientRect();return {left:Math.round(r.left),right:Math.round(r.right),w:Math.round(r.width),h:Math.round(r.height)}};const col=document.querySelector('.asg-column');return {column:box(col),wide:getComputedStyle(col).getPropertyValue('--asg-wide'),transcript:box(document.querySelector('.asg-transcript')),blocks:Array.from(document.querySelectorAll('.asg-block')).map(b=>{const pre=b.querySelector('.asg-fixed');const body=b.querySelector('.asg-block-body > div');return {cls:b.className,open:b.dataset.open,name:b.querySelector('.asg-block-name').textContent,lines:b.querySelector('.asg-block-lines').textContent,block:box(b),head:box(b.querySelector('.asg-block-head')),body:box(body),pre:box(pre),scrollW:pre.scrollWidth,bodyScroll:body.scrollLeft,font:getComputedStyle(pre).fontSize,cols:b.style.getPropertyValue('--asg-cols')}})}})()"), null, 2));
  await check('the printed file is a folded block', "(()=>{const b=document.querySelector('.asg-block--code');return b.dataset.open==='false'&&b.querySelector('.asg-block-lines').textContent==='40 lines'&&b.querySelector('.asg-block-body > div').getBoundingClientRect().height<2})()");
  await check('folding is animated, not a jump', "getComputedStyle(document.querySelector('.asg-block--code .asg-block-body')).transitionProperty.includes('grid-template-rows')");
  await client.evaluate("document.querySelector('.asg-block--code .asg-block-toggle').click()");
  await delay(400);
  await check('the block opens', "(()=>{const b=document.querySelector('.asg-block--code');return b.dataset.open==='true'&&b.querySelector('.asg-block-body > div').getBoundingClientRect().height>60})()");
  await check('open code still fits', "(()=>{const pre=document.querySelector('.asg-block--code .asg-fixed');return pre.scrollWidth<=pre.parentElement.clientWidth+1})()");
  await screenshot('code-open.png');
  await client.evaluate("document.querySelector('.asg-block--code .asg-block-toggle').click()");
  await delay(400);
  await check('the block closes again', "document.querySelector('.asg-block--code').dataset.open==='false'");

  await client.call('Emulation.setDeviceMetricsOverride', { width: 620, height: 900, deviceScaleFactor: 1, mobile: false });
  await delay(400);
  await check('narrow window still fits the screen block', "(()=>{const s=document.querySelector('.asg-transcript');const pre=document.querySelector('.asg-block--screen .asg-fixed');return s.scrollWidth<=s.clientWidth+1&&pre.scrollWidth<=pre.parentElement.clientWidth+1})()");
  await checkPaintedRows('narrow');
  await screenshot('narrow.png');
  await client.call('Emulation.clearDeviceMetricsOverride');

  assert.deepEqual(results.errors, [], 'the page threw: ' + results.errors.join(' | '));
  results.checks.push({ name: 'no exceptions on the page', pass: true });
}
main().then(async () => {
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.log('\nArtifacts: ' + artifact);
}, error => {
  results.failure = String(error && error.stack || error);
  fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
  console.error('FAIL ' + error.message + '\nArtifacts: ' + artifact);
  process.exitCode = 1;
}).finally(async () => {
  try { client?.close(); } catch { }
  try { browser?.kill(); } catch { }
  try { await server?.close(); } catch { }
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
});
