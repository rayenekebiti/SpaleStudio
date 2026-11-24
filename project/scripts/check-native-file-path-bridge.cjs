const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../src-tauri/src/window_init.js'), 'utf8');
const start = source.indexOf('const nativeFilePaths = new WeakMap()');
const end = source.indexOf('const SYNC = {');
assert.ok(start > 0 && end > start, 'window_init.js must expose the native File identity section');
const code = source.slice(start, end);
function fixture(supported = true) {
  const calls = [], timers = new Map(), listeners = {};
  let receive, sequence = 0;
  class File { constructor(name) { this.name = name; } }
  const host = { addEventListener: (_event, listener) => { receive = listener; } };
  if (supported) host.postMessageWithAdditionalObjects = (raw, files) => {
    assert.equal(typeof raw, 'string', 'Wry requires a string before the native File listener runs');
    calls.push({ message: JSON.parse(raw), files });
  };
  const context = { File, crypto: { randomUUID }, window: { chrome: { webview: host }, addEventListener: (name, cb) => { listeners[name] = cb; } },
    setTimeout: cb => { const id = ++sequence; timers.set(id, () => { timers.delete(id); cb(); }); return id; }, clearTimeout: id => timers.delete(id) };
  vm.runInNewContext(code + ';globalThis.read = resolveNativeFiles; globalThis.cached = file => nativeFilePaths.get(file);', context);
  return { ...context, calls, timers, listeners, reply: (index, paths, extra = {}) => receive({ data: { type: 'spale:file-paths-result', requestId: calls[index].message.requestId, paths, ...extra } }) };
}
async function main() {
  const f = fixture();
  const first = new f.File('same.txt'), second = new f.File('same.txt');
  const a = f.read([first]), b = f.read([second]);
  assert.equal(f.calls[0].files[0], first, 'native receives the original File');
  assert.deepEqual(Object.keys(f.calls[0].message).sort(), ['count', 'requestId', 'type']);
  f.reply(1, ['D:\\two\\same.txt']); f.reply(0, ['C:\\one\\same.txt']);
  assert.deepEqual(await a, ['C:\\one\\same.txt']); assert.deepEqual(await b, ['D:\\two\\same.txt']);
  assert.equal(f.cached(first), 'C:\\one\\same.txt');
  assert.equal((await f.read([first]))[0], 'C:\\one\\same.txt'); assert.equal(f.calls.length, 2, 'cache is keyed by File identity');
  const synthetic = new f.File('guessed.exe'); const noDisk = f.read([synthetic]); f.reply(2, ['']);
  assert.deepEqual(await noDisk, ['']); assert.equal(f.cached(synthetic), '', 'no filename fallback');
  const timeout = f.read([new f.File('slow.txt')]); const timedOut = assert.rejects(timeout, /did not answer/);
  for (const cb of [...f.timers.values()]) cb(); await timedOut;
  f.reply(3, ['C:\\late.txt']); assert.equal(f.timers.size, 0);
  const cancelled = f.read([new f.File('cancelled.txt')]); const cancelledCheck = assert.rejects(cancelled, /cancelled/);
  f.listeners.pagehide(); await cancelledCheck; assert.equal(f.timers.size, 0);
  const invalid = f.read([new f.File('one.txt'), new f.File('two.txt')]); const invalidCheck = assert.rejects(invalid, /incomplete/);
  f.reply(5, ['C:\\only-one.txt']); await invalidCheck;
  const nativeFailure = f.read([new f.File('error.txt')]); const failureCheck = assert.rejects(nativeFailure, /Windows error/);
  f.reply(6, [], { error: 'Windows error' }); await failureCheck;
  await assert.rejects(f.read([{ name: 'fabricated.txt', path: 'C:\\guessed' }]), /256 local files/);
  const unavailable = fixture(false); await assert.rejects(unavailable.read([new unavailable.File('missing.txt')]), /Windows runtime/);
  console.log('PASS native File identity, out-of-order replies, identity cache, empty paths, timeout, late reply, navigation cancellation, errors and unavailable runtime');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
