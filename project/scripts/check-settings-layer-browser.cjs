const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const artifact = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spalestudio-settings-layer-'));
const candidates = process.platform === 'win32'
  ? [path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe')]
  : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const chrome = process.env.CHROME_PATH || candidates.find(c => fs.existsSync(c));
if (!chrome || !fs.existsSync(chrome))
    throw Error('No Chromium browser found. Set CHROME_PATH to its executable; this check never installs a browser.');
const delay = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(artifact, { recursive: true });

const SHEETS = ['tokens.css', 'themes.css', 'global.css', 'components.css', 'workspace.css', 'settings.css'];
const css = SHEETS.map(f => `/* ${f} */\n` + fs.readFileSync(path.join(repo, 'src/renderer/styles', f), 'utf8')).join('\n');

const INTERRUPT_BAND = 8000;

const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><title>Page layers</title>
<style>html,body{height:100%;margin:0}</style>
<style>${css.replace(/<\/(script|style)/gi, '<\\/$1')}</style>
</head><body>
<div class="app-layout">
  <div class="app-side-panel" style="width:220px"><b id="side">sidebar</b></div>
  <div class="app-main">
    <div class="app-content"><b id="dock-probe">dock</b></div>
    <div class="dest-overlay" id="dest" hidden><b id="dest-probe">skills</b></div>
  </div>
  <div class="settings-page" id="settings" hidden><b id="settings-probe">settings</b></div>
</div>
<script>
window.__layer = {
  // The hidden attribute cannot hide these: each carries its own display in
  // the stylesheet, which beats the UA rule for [hidden].
  set(id, on) { const el = document.getElementById(id); el.hidden = !on; el.style.display = on ? '' : 'none'; },
  floating(on) { document.getElementById('dest').classList.toggle('dest-overlay--floating', on); },
  z(sel) { const el = document.querySelector(sel); if (!el) return null; const v = getComputedStyle(el).zIndex; return v === 'auto' ? null : Number(v); },
  // A point inside the main card and below the overlay's 40px top strip.
  topAt(x, y) { const el = document.elementFromPoint(x, y); if (!el) return null; const own = el.closest('.settings-page, .dest-overlay, .app-side-panel, .app-main'); return { tag: el.id || el.className || el.tagName, owner: own ? own.classList[0] : null }; },
  probe() { const r = document.querySelector('.app-main').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; },
};
</script></body></html>`;
const page = path.join(artifact, 'layers.html');
fs.writeFileSync(page, html);

const results = { at: new Date().toISOString(), scope: 'Page-layer stacking (Settings vs the destination overlay) against the repo stylesheets, in isolated Chromium. No app code, no stores, no bridge.', checks: [], errors: [], cleanup: {} };
let browser, client, browserExited = false;
async function connect(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = e => { const p = JSON.parse(e.data); if (p.id) { const w = pending.get(p.id); if (w) { pending.delete(p.id); clearTimeout(w.timer); p.error ? w.rej(Error(p.error.message)) : w.res(p.result); } } else if (p.method === 'Runtime.exceptionThrown') results.errors.push(p.params.exceptionDetails); };
    const call = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; const timer = setTimeout(() => { pending.delete(id); rej(Error('CDP timeout ' + method)); }, 15000); pending.set(id, { res, rej, timer }); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expr => { const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
    return { call, evaluate, close: () => ws.close() };
}
function check(name, ok, detail) { assert.equal(ok, true, name + ' [' + JSON.stringify(detail) + ']'); results.checks.push({ name, pass: true }); console.log('PASS ' + name); }
async function shot(name) { const s = await client.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(artifact, name), Buffer.from(s.data, 'base64')); }

async function main() {
    const profile = path.join(artifact, 'chrome-profile-' + Date.now());
    browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-default-apps', '--disable-extensions', '--disable-sync', '--window-size=1400,900', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    browser.once('exit', () => browserExited = true);
    browser.stderr.on('data', d => fs.appendFileSync(path.join(artifact, 'chrome.log'), d));
    let target, cdpPort;
    for (let n = 0; n < 80; n++) {
        try {
            cdpPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
            target = (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()).find(t => t.type === 'page');
            if (target) break;
        } catch { }
        await delay(100);
    }
    assert.ok(target, 'no page target');
    client = await connect(target);
    await client.call('Runtime.enable');
    await client.call('Page.enable');
    await client.call('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.call('Page.navigate', { url: 'file:///' + page.replace(/\\/g, '/') });
    for (let n = 0; n < 60 && !(await client.evaluate('!!window.__layer')); n++) await delay(100);
    assert.ok(await client.evaluate('!!window.__layer'), 'fixture did not load');

    const z = JSON.parse(await client.evaluate(`(()=>{__layer.set('settings',true);__layer.set('dest',true);return JSON.stringify({settings:__layer.z('.settings-page'),dest:__layer.z('.dest-overlay')})})()`));
    results.z = z;
    check(`Settings (${z.settings}) stands above the destination overlay (${z.dest})`, z.settings > z.dest, z);
    check(`Settings stays under the interrupt band, so a crash dialog, the setup sheet, a toast or a menu still comes up over it`, z.settings < INTERRUPT_BAND, { settings: z.settings, band: INTERRUPT_BAND });

    const probe = JSON.parse(await client.evaluate('JSON.stringify(__layer.probe())'));
    const at = async () => JSON.parse(await client.evaluate(`JSON.stringify(__layer.topAt(${probe.x},${probe.y}))`));

    await client.evaluate(`__layer.set('dest',true);__layer.set('settings',false);true`);
    const destOnly = await at();
    check('a destination on its own covers the work area', destOnly.owner === 'dest-overlay', destOnly);
    await shot('1-destination-only.png');

    await client.evaluate(`__layer.set('settings',true);true`);
    const both = await at();
    check('opening Settings over an open destination puts Settings on top', both.owner === 'settings-page', both);
    await shot('2-settings-over-destination.png');

    await client.evaluate(`__layer.floating(true);true`);
    const floating = await at();
    check('and over the floating destination a gate screen leaves behind', floating.owner === 'settings-page', floating);
    await client.evaluate(`__layer.floating(false);true`);

    await client.evaluate(`__layer.set('settings',false);true`);
    const destBack = await at();
    check('and the destination is back the moment Settings closes', destBack.owner === 'dest-overlay', destBack);
    await shot('3-destination-after-settings-closed.png');

    await client.evaluate(`__layer.set('dest',false);true`);
    const dockOnly = await at();
    check('with no destination the dock underneath is what is on screen', dockOnly.owner === 'app-main', dockOnly);

    await client.evaluate(`__layer.set('dest',true);__layer.set('settings',false);true`);
    const side = JSON.parse(await client.evaluate(`JSON.stringify(__layer.topAt(60, ${probe.y}))`));
    check('an open destination leaves the sidebar reachable, which is how Settings gets opened over it', side.owner === 'app-side-panel', side);

    assert.deepEqual(results.errors, []);
    results.pass = true;
}
main().catch(e => { results.pass = false; results.failure = e.stack; console.error(e); process.exitCode = 1; }).finally(async () => {
    if (client) { try { await client.call('Browser.close'); results.cleanup.browserCloseRequested = true; } catch (e) { results.cleanup.browserCloseError = String(e); } client.close(); }
    if (browser) { for (let n = 0; n < 50 && !browserExited; n++) await delay(100); results.cleanup.browserExited = browserExited; if (!browserExited) { browser.kill(); results.cleanup.forcedRootCleanup = true; } }
    fs.writeFileSync(path.join(artifact, 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ pass: results.pass, checks: results.checks.length, artifact, cleanup: results.cleanup }));
});
