const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const repo = path.resolve(__dirname, '..');

const entry = String.raw`
import { Terminal } from '@xterm/xterm';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { createTerminalLinkHandler } from './src/renderer/lib/browser/terminal-links';
import { browserWebUrl } from './src/renderer/lib/browser/web-url';
import '@xterm/xterm/css/xterm.css';

const state = { ready:false, events:[], opened:[], blocked:0, external:0, confirms:0 };
const log = message => {
  state.events.push(message);
  document.getElementById('events').textContent = state.events.join('\n') || 'No activation events.';
  document.getElementById('counts').textContent = 'In-app: ' + state.opened.length +
    ' · Rejected URL: ' + state.blocked + ' · window.open: ' + state.external + ' · confirm: ' + state.confirms;
};
window.open = () => { state.external++; log('BLOCKED unexpected window.open'); return null; };
window.confirm = () => { state.confirms++; log('BLOCKED unexpected confirmation'); return false; };
let terminal;
const click = createTerminalLinkHandler({
  hasSelection: () => terminal.hasSelection(),
  open: url => {
    state.opened.push(url); log('Studio browser ← ' + url); return true;
  },
});
const activate = (event, uri) => {
  const eligible = event.button === 0 && !event.defaultPrevented && !terminal.hasSelection();
  log('xterm activation: button=' + event.button + ', ctrl=' + event.ctrlKey + ', selection=' + terminal.hasSelection());
  click(event, uri);
  if (eligible && !browserWebUrl(uri)) { state.blocked++; log('Rejected unsupported URL'); }
};
terminal = new Terminal({ cols:76, rows:18, fontSize:15, fontFamily:'Consolas, monospace',
  lineHeight:1.35, cursorBlink:false, disableStdin:true, scrollback:80,
  theme:{background:'#111318',foreground:'#e2e5ec',cursor:'#111318',selectionBackground:'#485875'},
  linkHandler:{activate},
});
terminal.loadAddon(new WebLinksAddon(activate));
terminal.open(document.getElementById('terminal'));
const osc = (url, label) => '\x1b]8;;' + url + '\x1b\\' + label + '\x1b]8;;\x1b\\';
const lines = [
  'Plain: http://127.0.0.1:4317/preview?mode=demo#ready',
  '',
  'OSC8: ' + osc('https://example.invalid/dashboard?from=osc8#details', 'Open fixture dashboard'),
  '',
  'Wrapped: https://example.invalid/terminal-link-preview/a-long-path-that-wraps-over-the-terminal-width?mode=wrapped#end',
  '',
  'Punctuation: (https://example.invalid/punctuation?q=1#ok).',
  '',
  'Blocked OSC8: ' + osc('javascript:alert(1)', 'JavaScript') + ' | ' + osc('file:///C:/fixture.txt', 'File') + ' | ' + osc('https://user:pass@example.invalid/', 'Credentials'),
  '',
  'Selection: https://example.invalid/drag-select',
  '',
  'OSC8 overlap: ' + osc('https://example.invalid/actual-destination', 'https://example.invalid/displayed-label'),
];
terminal.write(lines.join('\r\n'), () => { state.ready = true; document.getElementById('ready').textContent = 'Ready · real xterm, synthetic navigation'; });
terminal.onSelectionChange(() => {
  document.getElementById('selection').textContent = terminal.hasSelection() ? 'Selection active: ' + terminal.getSelection() : 'No text selection';
});
document.getElementById('terminal').addEventListener('contextmenu', event => event.preventDefault());
document.getElementById('clear').addEventListener('click', () => {
  state.events.length = 0; state.opened.length = 0; state.blocked = 0; state.external = 0; state.confirms = 0; log('Log reset.');
});
document.getElementById('deselect').addEventListener('click', () => terminal.clearSelection());
document.getElementById('write').addEventListener('click', () => terminal.write('\r\nPrinted only: https://example.invalid/new-output'));
Object.defineProperty(window, '__terminalLinksFixture', { value:{state,terminal} });
log('Printed fixture output. No URL should open until a click.');
`;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Terminal link fixture</title>
<link rel="stylesheet" href="/fixture.css"><style>
*{box-sizing:border-box}body{margin:0;background:#0b0d11;color:#e2e5ec;font:14px system-ui,sans-serif}
main{max-width:1000px;margin:24px auto;padding:0 24px}h1{font-size:22px;margin:0 0 8px}
p{line-height:1.5;color:#aeb7c7;margin:8px 0}#ready{color:#82dca3}
#terminal{padding:16px;background:#111318;border:1px solid #343d4f;border-radius:8px;margin-top:16px;overflow:hidden}
.controls{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}button{background:#232b39;color:#e2e5ec;border:1px solid #485875;border-radius:5px;padding:8px 12px;cursor:pointer}
#counts{font-weight:600;color:#82dca3}#selection{min-height:20px;overflow-wrap:anywhere}
#events{white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto;padding:12px;border:1px solid #343d4f;background:#111318;font:12px/1.5 Consolas,monospace}
</style></head><body><main><h1>Terminal links → Studio browser</h1>
<p id="ready">Preparing terminal…</p><p>Click a URL without Ctrl. Check the OSC8 label, wrapped URL, punctuation and overlap destination. Right/middle clicks, drag selection and new output must not open pages.</p>
<p>Selection checks: drag within the Selection URL and release inside it; then drag outside the link, return and release inside it. Both must preserve text selection without opening a page.</p>
<div id="terminal" aria-label="Terminal links fixture"></div>
<div class="controls"><button id="clear">Clear log</button><button id="deselect">Clear selection</button><button id="write">Write another URL</button></div>
<p id="counts"></p><p id="selection">No text selection</p><pre id="events" aria-live="polite"></pre>
</main><script type="module" src="/fixture.js"></script></body></html>`;

async function main() {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-terminal-links-'));
  await require('esbuild').build({
    stdin:{contents:entry,resolveDir:repo,sourcefile:'terminal-links-fixture.js',loader:'js'},
    outdir:output,entryNames:'fixture',bundle:true,format:'esm',platform:'browser',target:'chrome120',
  });
  const files = new Map([['/fixture.js','application/javascript'],['/fixture.css','text/css']]);
  const server = http.createServer((req,res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {res.writeHead(405);res.end();return;}
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    const url = new URL(req.url,'http://127.0.0.1');
    if(url.pathname === '/') {res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.method === 'HEAD' ? '' : html);return;}
    const type = files.get(url.pathname);
    if (!type) {res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',type);
    if(req.method === 'HEAD') {res.end();return;}
    fs.createReadStream(path.join(output,url.pathname.slice(1))).pipe(res);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5283,'127.0.0.1',resolve);});
  console.log('Terminal links fixture: http://127.0.0.1:5283/');
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
  await new Promise(resolve=>server.close(resolve));
}
if(require.main === module) main().catch(error=>{console.error(error);process.exitCode=1;});
