const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

const sent = [];
const applied = [];
let delays = [];
let hang = false;
const window = { spalestudio: { terminalResize(id, cols, rows) {
  sent.push(`${id}:${cols}x${rows}`);
  if (hang) return new Promise(() => {});
  const delay = delays.length ? delays.shift() : 1;
  return new Promise(resolve => setTimeout(() => { applied.push(`${id}:${cols}x${rows}`); resolve(true); }, delay));
} } };
const lane = {};
vm.runInNewContext(compile(fs.readFileSync(path.join(root, 'src/renderer/lib/pty-resize.ts'), 'utf8')), { exports: lane, window, setTimeout, clearTimeout, Promise, Map });
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
const reset = () => { sent.length = 0; applied.length = 0; delays = []; hang = false; };
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };

(async () => {
  const frames = [38, 36, 35, 34, 33];
  {
    reset();
    delays = [50, 40, 30, 20, 10];
    for (const cols of frames) window.spalestudio.terminalResize('direct', cols, 25);
    await settle(80);
    assert.equal(applied.at(-1), 'direct:38x25', 'the unordered door really does end on the oldest size');
    pass('Without the lane the oldest size lands last');
  }
  {
    reset();
    delays = [50, 40, 30, 20, 10];
    for (const cols of frames) lane.resizePty('a', cols, 25);
    await settle(150);
    assert.deepEqual(sent, ['a:38x25', 'a:33x25'], 'the first size is in flight, the rest wait as one');
    assert.equal(applied.at(-1), 'a:33x25');
    pass('A narrowing tile ends on its last size, with two resizes');
  }
  {
    reset();
    delays = [40];
    lane.resizePty('b', 40, 25);
    lane.resizePty('b', 41, 25, true);
    lane.resizePty('b', 40, 25);
    await settle(100);
    assert.deepEqual(applied, ['b:40x25', 'b:41x25', 'b:40x25'], 'a repaint jiggle reaches the PTY whole');
    pass('A jiggle is not merged away');
  }
  {
    reset();
    delays = [40];
    lane.resizePty('c', 40, 25);
    lane.resizePty('c', 41, 25, true);
    lane.resizePty('c', 40, 25);
    lane.resizePty('c', 39, 25);
    lane.resizePty('c', 38, 25);
    await settle(100);
    assert.deepEqual(applied, ['c:40x25', 'c:41x25', 'c:38x25'], 'later sizes replace only the plain size after the jiggle');
    pass('Sizes after a jiggle still merge');
  }
  {
    reset();
    delays = [60, 1];
    lane.resizePty('d', 50, 25);
    lane.resizePty('e', 70, 25);
    await settle(20);
    assert.deepEqual(applied, ['e:70x25'], 'another tile does not wait behind this one');
    await settle(60);
    pass('Tiles do not wait for each other');
  }
  {
    reset();
    hang = true;
    lane.resizePty('f', 50, 25);
    lane.resizePty('f', 45, 25);
    await settle(200);
    assert.deepEqual(sent, ['f:50x25'], 'the next size waits for the answer');
    hang = false;
    await settle(1000);
    assert.deepEqual(sent, ['f:50x25', 'f:45x25'], 'a call that never answers does not stop the tile resizing');
    pass('An unanswered call does not block the lane');
  }
  console.log(`${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
