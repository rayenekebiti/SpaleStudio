const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const binary = path.join(repo, 'src-tauri/target/debug/examples/windows-ipc-smoke.exe');
const baseline = process.argv.includes('--baseline');
const viewport = process.argv.includes('--viewport');
const viewportBaseline = process.argv.includes('--viewport-baseline');
fs.mkdirSync(path.join(repo, '.spale_build'), { recursive: true });
const root = fs.mkdtempSync(path.join(repo, '.spale_build/display-ipc-'));
const results = { baseline, viewport, viewportBaseline, scope: 'Native WebView2 fixture; emulated DPI and native window bounds, not a physical monitor disconnect', checks: [] };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, ws, call, evaluate;
function check(name, ok) { assert.ok(ok, name); results.checks.push(name); console.log('PASS ' + name); }
async function main() {
  if (process.argv.includes('--build')) {
    const build = spawnSync('cargo', ['rustc', '--manifest-path', 'src-tauri/Cargo.toml', '--example', 'windows-ipc-smoke', '--features', 'custom-protocol', '--',
      '-C', 'link-arg=/MANIFEST:EMBED', '-C', "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"],
      { cwd: repo, windowsHide: true, stdio: 'inherit' });
    if (build.error) throw build.error;
    assert.equal(build.status, 0, 'Native fixture build');
  }
  assert.ok(fs.existsSync(binary), 'Run this script with --build first');
  const socket = net.createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  let launchError;
  child = spawn(binary, [path.join(root, 'webview'), ...(baseline ? ['--baseline'] : []), ...(viewportBaseline ? ['--viewport-baseline'] : [])], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1` },
  });
  child.on('error', error => { launchError = error; });
  let target;
  for (let n = 0; n < 150; n++) {
    if (launchError) throw launchError;
    if (child.exitCode !== null) throw Error('Fixture exited ' + child.exitCode);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page' && t.url.includes('tauri.localhost')); } catch {}
    if (target) break; await delay(100);
  }
  assert.ok(target, 'Native fixture page is ready');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0; const pending = new Map(), requests = [];
  ws.onmessage = event => {
    const value = JSON.parse(event.data);
    if (value.method === 'Network.requestWillBeSent') requests.push(value.params.request.url);
    if (!value.id) return;
    const waiter = pending.get(value.id); if (!waiter) return;
    pending.delete(value.id); clearTimeout(waiter.timer);
    value.error ? waiter.reject(Error(value.error.message)) : waiter.resolve(value.result);
  };
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 10000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
  evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.exception?.value || result.exceptionDetails.text);
    return result.result.value;
  };
  await call('Network.enable');
  for (let n = 0; n < 100 && !await evaluate('!!window.fixtureReady && !!window.__TAURI__?.core'); n++) await delay(100);
  check('native command answers before display changes', (await evaluate('__TAURI__.core.invoke("bridge",{value:"before"})')).calls === 1);
  if (viewport) {
    const dims = '({width:innerWidth*devicePixelRatio,height:innerHeight*devicePixelRatio})';
    const matches = async () => {
      const actual = await evaluate(dims);
      const expected = await evaluate('__TAURI__.core.invoke("bridge",{value:"bounds"})');
      return Math.abs(actual.width-expected.width)<2 && Math.abs(actual.height-expected.height)<2;
    };
    for (let pass=0;pass<3;pass++) {
      await evaluate('__TAURI__.core.invoke("frames_subscribe",{width:144,height:19,viewportOnly:true})');
      for(let i=0;i<50 && !await evaluate('innerWidth*devicePixelRatio < 200');i++)await delay(50);
      check('undersized native renderer reproduced '+pass, await evaluate('innerWidth*devicePixelRatio < 200'));
      await call('Page.reload');
      for(let i=0;i<80 && !await matches();i++)await delay(50);
      const repaired=await matches();
      if(viewportBaseline){check('old resize-only handler leaves a loaded page undersized',!repaired);return;}
      check('finished page load restores native viewport '+pass,repaired);
      await evaluate(`__TAURI__.core.invoke('frames_subscribe',{width:${1000+pass*120},height:${700+pass*60}})`);
      for(let i=0;i<50&&!await matches();i++)await delay(50);
      check('window resize keeps page fitted '+pass,await matches());
    }
    return;
  }
  await evaluate('window.fixtureChannel=new __TAURI__.core.Channel(); window.fixtureMessages=[]; fixtureChannel.onmessage=m=>fixtureMessages.push(m); __TAURI__.core.invoke("terminal_subscribe",{channel:fixtureChannel})');
  await evaluate('window.originalFetch=window.fetch; window.blockedIpc=0; window.fetch=(input,options)=>{if(String(input).includes("ipc.localhost")){blockedIpc++;return new Promise(()=>{})}return originalFetch(input,options)}');
  if (baseline) {
    const result = await evaluate('Promise.race([__TAURI__.core.invoke("bridge",{value:"blocked"}).then(()=>"answered"),new Promise(r=>setTimeout(()=>r("stalled"),800))])');
    check('stock transport reproduces indefinite wait when custom-protocol fetch stalls', result === 'stalled');
    check('baseline attempted the affected transport', await evaluate('blockedIpc') === 1);
    return;
  }
  const sizes = [[2560,1440,1.25], [1920,1080,1], [2560,1440,1.5], [1920,1080,1]];
  let expected = 1;
  for (const [width,height,scale] of sizes) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await evaluate(`__TAURI__.core.invoke('frames_subscribe',{width:${width},height:${height}})`);
    const response = await evaluate(`__TAURI__.core.invoke('bridge',{value:${JSON.stringify({width,height,scale})}})`);
    check(`single native response after ${width}x${height} at ${scale} DPR`, response.calls === ++expected && response.value.width === width);
    await evaluate(`__TAURI__.core.invoke('jslog',{value:{sequence:${expected},body:'x'.repeat(100000)}})`);
    for (let n=0;n<60 && !await evaluate(`fixtureMessages.some(m=>m.sequence===${expected})`);n++) await delay(50);
    check(`original channel delivers large payload after display transition ${expected}`, await evaluate(`fixtureMessages.filter(m=>m.sequence===${expected}).length===1 && fixtureMessages.at(-1).body.length===100000`));
  }
  check('raw native bytes arrive intact through the same transport', await evaluate('__TAURI__.core.invoke("call_summary").then(v=>{const b=new Uint8Array(v);return b.length===65536&&b[128]===128&&b[65535]===255})'));
  check('native rejection settles the caller', await evaluate('__TAURI__.core.invoke("fixture_missing").then(()=>false,()=>true)'));
  check('no command or channel fetch uses ipc.localhost', await evaluate('blockedIpc') === 0 && requests.every(url => !url.includes('ipc.localhost')));
  check('page and original channel survive without reload', await evaluate('!!window.fixtureChannel && fixtureMessages.length===4'));
}
main().catch(error => { results.error = String(error.stack || error); console.error(error); process.exitCode = 1; }).finally(async () => {
  if (evaluate) try { await evaluate('window.fetch=window.originalFetch || window.fetch; void __TAURI__.core.invoke("frames_unsubscribe")'); } catch {}
  if (ws) ws.close();
  if (child) { for(let n=0;n<30&&child.exitCode===null;n++)await delay(100); if(child.exitCode===null)child.kill(); }
  fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify(results, null, 2));
  console.log('Evidence: ' + root);
});
