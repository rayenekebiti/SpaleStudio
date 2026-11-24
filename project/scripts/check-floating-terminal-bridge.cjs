const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../src-tauri/src/window_init.js'), 'utf8');
const calls = [];
class Channel { onmessage = () => {}; }
const core = { Channel, invoke: (name, args) => { calls.push({ name, args }); return Promise.resolve(null); } };
const document = { addEventListener() {}, documentElement: { style: { setProperty() {} } }, querySelector() { return null; } };
const window = { __TAURI__: { core }, addEventListener() {}, location: { search: '?floating=true', pathname: '/', href: 'tauri://localhost/' }, document };
vm.runInNewContext(script, { window, document, location: window.location, navigator: { platform: 'Win32', userAgent: 'Windows' }, console,
  URLSearchParams, URL, TextDecoder, ArrayBuffer, Uint8Array, DataView, Set, Map, Promise, setTimeout, clearTimeout });
async function main() {
  const api = window.spalestudio;
  assert.equal(api.isFloatingWindow(), true);
  await api.floatOpenTerminalLink('https://example.test/docs');
  const request = calls.at(-1);
  assert.equal(request.name, 'bridge');
  assert.equal(request.args.method, 'floatOpenTerminalLink');
  assert.deepEqual(Array.from(request.args.args), ['https://example.test/docs'], 'No renderer session, scope or panel reaches native');
  let received = 0;
  const payload = { requestId: 'request-one', panelId: 'panel-one', sessionId: 'terminal-one', url: 'https://example.test/docs', expiresAt: Date.now() + 7500 };
  const off = api.onFloatTerminalLink(value => { assert.equal(value, payload); received++; });
  assert.equal(typeof off, 'function');
  const channel = calls.find(call => call.name === 'events_subscribe').args.channel;
  channel.onmessage({ event: 'browser:openUrl', payload });
  assert.equal(received, 0, 'Browser popup events cannot invoke the terminal relay');
  channel.onmessage({ event: 'float:terminalLink', payload });
  assert.equal(received, 1);
  off(); channel.onmessage({ event: 'float:terminalLink', payload });
  assert.equal(received, 1, 'An unmounted main listener receives nothing');
  await api.floatTerminalLinkAck('request-one', 'Workspace closed.');
  assert.equal(calls.at(-1).args.method, 'floatTerminalLinkAck');
  assert.deepEqual(Array.from(calls.at(-1).args.args), ['request-one', 'Workspace closed.']);
  core.invoke = () => Promise.reject(Error('The source terminal closed.'));
  await assert.rejects(api.floatOpenTerminalLink(payload.url), /source terminal closed/);
  console.log('PASS actual floating terminal bridge: URL-only call, isolated event, unsubscribe, ack arguments and native rejection');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
