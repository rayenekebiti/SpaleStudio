const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src-tauri/src/ipc-windows.js'), 'utf8');
const sent = [], failures = [];
let sendError = false;
const window = {
  __TAURI_INTERNALS__: { runCallback: (id, error) => failures.push({ id, error }) },
  ipc: { postMessage: data => { if (sendError) throw Error('Unavailable'); sent.push(JSON.parse(data)); } },
};
vm.runInNewContext(source.replace('__INVOKE_KEY__', '"fixture-key"'), {
  window, Map, Uint8Array, ArrayBuffer, console,
  fetch: () => { throw Error('Custom-protocol fetch must never be used'); },
});
const send = (payload, options) => window.__TAURI_INTERNALS__.postMessage({ cmd: 'bridge', callback: 11, error: 12, payload, options });
let checks = 0;
function check(name, run) { run(); checks++; console.log('PASS ' + name); }
check('one terminal input dispatch, authenticated native channel, no fetch', () => {
  send({ method: 'writeTerminal', args: ['fixture', 'hello\r'] });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].__TAURI_INVOKE_KEY__, 'fixture-key');
  assert.equal(sent[0].payload.args[1], 'hello\r');
  assert.equal(sent[0].options.customProtocolIpcBlocked, true);
});
check('callbacks, options and Unicode survive serialization', () => {
  send({ value: 'Šuma 中文' }, { headers: { 'X-Fixture': 'yes' }, customProtocolIpcBlocked: false });
  assert.equal(sent[1].callback, 11); assert.equal(sent[1].error, 12);
  assert.equal(sent[1].payload.value, 'Šuma 中文');
  assert.equal(sent[1].options.headers['X-Fixture'], 'yes');
  assert.equal(sent[1].options.customProtocolIpcBlocked, true);
});
check('Tauri channels and binary payloads keep their wire representations', () => {
  send({ channel: { __TAURI_TO_IPC_KEY__: () => '__CHANNEL__:42' }, bytes: new Uint8Array([0, 128, 255]), buffer: new Uint8Array([4, 5]).buffer, map: new Map([['key', 'value']]) });
  assert.deepEqual(sent[2].payload, { channel: '__CHANNEL__:42', bytes: [0, 128, 255], buffer: [4, 5], map: { key: 'value' } });
});
check('large responses can use channel fetch without a custom-protocol request', () => {
  window.__TAURI_INTERNALS__.postMessage({ cmd: 'plugin:__TAURI_CHANNEL__|fetch', callback: 21, error: 22, options: { headers: { 'Tauri-Channel-Id': '99' } } });
  assert.equal(sent.at(-1).cmd, 'plugin:__TAURI_CHANNEL__|fetch');
  assert.equal(sent.at(-1).options.customProtocolIpcBlocked, true);
});
check('local send failure rejects once and never replays an uncertain command', () => {
  const before = sent.length;
  sendError = true; send({ method: 'writeTerminal', args: ['fixture', 'do not repeat\r'] });
  assert.equal(sent.length, before); assert.equal(failures.length, 1);
  assert.equal(failures[0].id, 12); assert.match(failures[0].error, /Unavailable/);
  sendError = false;
});
check('serialization failure releases the error callback without dispatch', () => {
  const cycle = {}; cycle.self = cycle;
  const before = sent.length; send(cycle);
  assert.equal(sent.length, before); assert.equal(failures.length, 2);
  assert.equal(failures[1].id, 12);
});
console.log(`${checks} Windows IPC transport checks passed.`);
