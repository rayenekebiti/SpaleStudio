
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const output = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'spale-preview-security-'));
fs.mkdirSync(output, {recursive: true});
const component = fs.readFileSync(path.join(root, 'src/renderer/components/files/HtmlPreview.tsx'), 'utf8');
const index = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const sandbox = component.match(/sandbox="([^"]+)"/)[1];
const csp = index.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
const browser = process.env.CHROME_PATH || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(p => fs.existsSync(p));
if (!browser) throw new Error('Set CHROME_PATH to a Chromium browser executable.');

const cases = [
  {id: 'actual-inline-payload', sandbox, inline: true},
  {id: 'actual-allowed-script', sandbox, inline: false},
  {id: 'unsafe-sandbox-control', sandbox: 'allow-scripts allow-same-origin', inline: false},
];
const probe = `
const result = {text:document.getElementById('hello').textContent, color:getComputedStyle(document.getElementById('hello')).color};
try { parent.spalestudio.probeOnly('MOCK_ONLY'); result.parentAccess='granted'; } catch (e) { result.parentAccess=e.name; }
document.getElementById('hello').textContent='Preview script ran';
result.updatedText=document.getElementById('hello').textContent;
parent.postMessage({previewSecurityFixture:result}, '*');
`;
const server = http.createServer((request, response) => {
  const parsed = new URL(request.url, 'http://127.0.0.1');
  if (parsed.pathname === '/probe.js') {
    response.setHeader('Content-Type', 'text/javascript'); response.end(probe); return;
  }
  if (parsed.pathname === '/parent.js') {
    const test = cases.find(c => c.id === parsed.searchParams.get('test'));
    if (!test) {response.writeHead(404).end(); return;}
    const child = `<html><body><h1 id="hello" style="color:rgb(20,120,40)">Preview remains usable</h1>${test.inline ? '<script>'+probe+'</script>' : '<script src="/probe.js"></script>'}</body></html>`;
    response.setHeader('Content-Type', 'text/javascript');
    response.end(`window.mockCalls=[]; window.spalestudio={probeOnly:value=>window.mockCalls.push(value)};
const frame=document.querySelector('iframe');let childResult=null;
addEventListener('message',event=>{if(event.source===frame.contentWindow&&event.data.previewSecurityFixture)childResult=event.data.previewSecurityFixture});
frame.srcdoc=${JSON.stringify(child)};
setTimeout(()=>{document.getElementById('result').textContent=JSON.stringify({mockCalls:window.mockCalls,childResult})},750);`);
    return;
  }
  const test = cases.find(c => parsed.pathname === '/'+c.id);
  if (!test) {response.writeHead(404).end(); return;}
  response.setHeader('Content-Type', 'text/html');
  response.end(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body><pre id="result">pending</pre><iframe sandbox="${test.sandbox}"></iframe><script src="/parent.js?test=${test.id}"></script></body></html>`);
});

function runBrowser(url, id) {
  return new Promise((resolve, reject) => {
    const process = spawn(browser, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run', '--user-data-dir='+path.join(output,'profile-'+id), '--dump-dom', '--virtual-time-budget=2000', url], {windowsHide: true});
    let stdout='', stderr='';
    process.stdout.on('data', data => stdout+=data);
    process.stderr.on('data', data => stderr+=data);
    const timer = setTimeout(()=>{process.kill(); reject(new Error('Fixture browser timed out'));},25000);
    process.on('error', error=>{clearTimeout(timer);reject(error)});
    process.on('close', code=>{
      clearTimeout(timer);
      const match=stdout.match(/<pre id="result">([^<]+)<\/pre>/);
      if(code!==0 || !match) {reject(new Error('Browser returned no result: '+stderr.slice(-1000)));return;}
      resolve(JSON.parse(match[1].replace(/&quot;/g,'"')));
    });
  });
}

server.listen(0,'127.0.0.1',async()=>{
  try {
    const results=[];
    for(const test of cases)results.push({test:test.id,...await runBrowser('http://127.0.0.1:'+server.address().port+'/'+test.id,test.id)});
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({sandbox,csp,scope:'Isolated Chromium pages with only a mock bridge.',results},null,2));
    assert(!sandbox.split(/\s+/).includes('allow-same-origin'), 'Untrusted preview must have an opaque origin');
    assert.deepEqual(results[0].mockCalls, [], 'Inline payload must not call the parent');
    assert.equal(results[0].childResult, null, 'The existing CSP must still block inline payloads');
    assert.deepEqual(results[1].mockCalls, [], 'Even an allowed preview script must not call the parent bridge');
    assert.equal(results[1].childResult.parentAccess, 'SecurityError');
    assert.equal(results[1].childResult.text, 'Preview remains usable');
    assert.equal(results[1].childResult.color, 'rgb(20, 120, 40)');
    assert.equal(results[1].childResult.updatedText, 'Preview script ran');
    assert.deepEqual(results[2].mockCalls, ['MOCK_ONLY'], 'Unsafe-sandbox control must expose the mock bridge');
    console.log('PASS: actual CSP blocks inline code; opaque preview renders styled HTML and allows CSP-approved scripts without parent bridge access.');
    console.log('Evidence: '+path.join(output,'results.json'));
  } catch(error) {console.error(error);process.exitCode=1;} finally {server.close();}
});
