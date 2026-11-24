const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

const sent = [];
const arrived = [];
let delays = [];
let mode = 'answer';
const answer = (label) => {
  sent.push(label);
  if (mode === 'throw') { mode = 'answer'; throw new Error('bridge gone'); }
  if (mode === 'reject') { mode = 'answer'; return Promise.reject(new Error('refused')); }
  if (mode === 'hang') return new Promise(() => {});
  const delay = delays.length ? delays.shift() : 1;
  return new Promise(resolve => setTimeout(() => { arrived.push(label); resolve(true); }, delay));
};
const window = { spalestudio: {
  terminalWrite: (id, data) => answer(`${id}:${JSON.stringify(data)}`),
  terminalPaste: (id, data) => answer(`${id}:paste ${data}`),
} };
const unhandled = [];
process.on('unhandledRejection', reason => unhandled.push(String(reason)));
const input = {};
vm.runInNewContext(compile(fs.readFileSync(path.join(root, 'src/renderer/lib/terminal-input.ts'), 'utf8')), { exports: input, window, Promise, Map, setTimeout });
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
const reset = () => { sent.length = 0; arrived.length = 0; delays = []; mode = 'answer'; };
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };

(async () => {
  {
    reset();
    delays = [40, 1, 1];
    for (const key of ['g', 'i', 't']) window.spalestudio.terminalWrite('direct', key);
    await settle(60);
    assert.deepEqual(arrived, ['direct:"i"', 'direct:"t"', 'direct:"g"'], 'the unordered door really does swap keys');
    pass('Without the lane a held key arrives last');
  }
  {
    reset();
    delays = [40, 1, 1];
    input.writeTerminal('a', 'g');
    assert.deepEqual(sent, ['a:"g"'], 'an idle terminal sends in the caller\'s own turn');
    input.writeTerminal('a', 'i');
    input.writeTerminal('a', 't');
    await settle(80);
    assert.deepEqual(arrived, ['a:"g"', 'a:"i"', 'a:"t"']);
    assert.equal(sent.length, 3, 'writes are never joined: a terminal reply must stay a write of its own');
    pass('Keys arrive in the order they were typed');
  }
  {
    reset();
    delays = [40, 1];
    input.pasteTerminal('b', 'tell the agent');
    input.writeTerminal('b', '\r');
    await settle(80);
    assert.deepEqual(arrived, ['b:paste tell the agent', 'b:"\\r"'], 'the Enter never overtakes its paste');
    pass('A paste is in before its Enter');
  }
  {
    reset();
    const typing = input.pasteThenSubmit('g', 'build the login page\nthen test it');
    await settle(100);
    assert.deepEqual(sent, ['g:paste build the login page\rthen test it'], 'the paste goes alone, line breaks as a terminal pastes them');
    await typing;
    assert.deepEqual(arrived, ['g:paste build the login page\rthen test it', 'g:"\\r"'], 'then one Enter, in a write of its own');
    reset();
    mode = 'reject';
    await assert.rejects(input.pasteThenSubmit('h', 'refused'), /refused/);
    await settle(20);
    assert.deepEqual(sent, ['h:paste refused'], 'a refused paste gets no Enter');
    pass('A message is a paste, then its Enter on its own');
  }
  {
    reset();
    mode = 'reject';
    const refused = input.writeTerminal('c', 'x');
    await assert.rejects(refused, /refused/, 'a caller that waits still sees the failure');
    input.writeTerminal('c', 'y');
    await settle(20);
    assert.deepEqual(arrived, ['c:"y"'], 'a refused write does not stop the next one');
    mode = 'throw';
    input.writeTerminal('c', 'z');
    input.writeTerminal('c', 'w');
    await settle(20);
    assert.deepEqual(arrived, ['c:"y"', 'c:"w"'], 'a bridge that throws does not stop the next one');
    assert.deepEqual(unhandled, [], 'callers that do not wait see no unhandled rejection');
    pass('Failures reach waiting callers and do not block the terminal');
  }
  {
    reset();
    delays = [60, 1];
    input.writeTerminal('d', 'slow');
    input.writeTerminal('e', 'fast');
    await settle(20);
    assert.deepEqual(arrived, ['e:"fast"'], 'another terminal does not wait behind this one');
    await settle(60);
    pass('Terminals do not wait for each other');
  }
  {
    reset();
    mode = 'hang';
    input.writeTerminal('f', 'a');
    input.writeTerminal('f', 'b');
    await settle(200);
    assert.deepEqual(sent, ['f:"a"'], 'the next write waits for the answer');
    pass('Later input waits for an earlier write that has not answered');
  }
  console.log(`${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
