const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const sourcePath = process.argv[2] || path.join(__dirname, '../src/renderer/lib/swarm/scripts.ts');
function loadTs(file) {
  const mod = { exports: {} };
  const localRequire = (name) => {
    if (name.startsWith('.')) return loadTs(path.resolve(path.dirname(file), name) + '.ts');
    return require(name);
  };
  new Function('module', 'exports', 'require', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}
const mod = loadTs(sourcePath);
const program = mod.codexNotifyScript();
const payload = JSON.stringify({ type: 'agent-turn-complete', 'turn-id': 'fixture' });
function run(config, event = payload) {
  const calls = [], statuses = [];
  vm.runInNewContext(program, {
    __dirname: 'D:/fixture/bin', process: { argv: ['node', 'sp-codex-notify.cjs', event],
      execPath: 'D:/fixture/node.exe', env: { CODEX_HOME: 'D:/fixture/codex' } },
    require: name => {
      if (name === 'fs') return { readFileSync: file => {
        assert.equal(path.normalize(file), path.normalize('D:/fixture/codex/config.toml'));
        if (config instanceof Error) throw config;
        return config;
      } };
      if (name === 'os') return { homedir: () => { throw Error('Unexpected real home lookup'); } };
      if (name === 'path') return path;
      if (name === 'child_process') return {
        spawnSync: (...args) => { statuses.push(args); return { status: 0 }; },
        spawn: (...args) => { calls.push(args); return { on() {} }; },
      };
      throw Error('Unexpected require: ' + name);
    },
  }, { timeout: 1000 });
  return { calls, statuses };
}
const cases = [
  ['ordinary root array', 'notify=["node","hook.js"]', ['node', 'hook.js']],
  ['apostrophes inside basic strings', `notify=["C:/O'Brien/node.exe","C:/O'Brien/notify.js"]`, ["C:/O'Brien/node.exe", "C:/O'Brien/notify.js"]],
  ['literal Windows paths', String.raw`notify=['C:\tools\node.exe','C:\hooks\notify.js']`, ['C:\\tools\\node.exe', 'C:\\hooks\\notify.js']],
  ['escaped quotes and backslashes', String.raw`notify=["node","say \"hello\" at C:\\hooks"]`, ['node', 'say "hello" at C:\\hooks']],
  ['comments multiline array trailing comma', 'model="x"\nnotify=[\n"node", # command\n\'hook[#1].js\',\n]\n', ['node', 'hook[#1].js']],
  ['brackets and hashes remain string contents', 'notify=["node","process.argv[1] # literal"]', ['node', 'process.argv[1] # literal']],
  ['Unicode scalar escapes', String.raw`notify=["node","Jos\u00e9-\U0001F680"]`, ['node', 'José-🚀']],
  ['quoted root key', '"notify" = ["node", "root.js"]', ['node', 'root.js']],
  ['root selected before a profile', 'notify=["node","root.js"]\n[profiles.offline]\nnotify=["node","profile.js"]', ['node', 'root.js']],
  ['profile-only array is never global', '[profiles.offline]\nnotify=["node","profile.js"]', null],
  ['array-of-tables notify is never global', '[[profiles]]\nnotify=["node","profile.js"]', null],
  ['dotted profile key is not root notify', 'profiles.offline.notify=["node","profile.js"]', null],
  ['commented entry is ignored', '# notify=["node","comment.js"]\nnotify=["node","root.js"]', ['node', 'root.js']],
  ['multiline basic-string decoy is ignored', 'text="""\nnotify=["node","decoy.js"]\n[profiles.fake]\n"""\nnotify=["node","root.js"]', ['node', 'root.js']],
  ['multiline literal-string decoy is ignored', "text='''\nnotify=[\"node\",\"decoy.js\"]\n'''\nnotify=[\"node\",\"root.js\"]", ['node', 'root.js']],
  ['four closing quotes in another root value', 'text="""ends with a quote""""\nnotify=["node","root.js"]', ['node', 'root.js']],
  ['multiline nested root array does not end root scope', 'other=[\n["nested"],\n"[profile]",\n]\nnotify=["node","root.js"]', ['node', 'root.js']],
  ['CRLF and trailing comment', 'notify = ["node", "root.js"] # end\r\n', ['node', 'root.js']],
  ['no notify', 'model="x"', null],
  ['empty array does not spawn', 'notify=[]', null],
  ['empty command does not spawn', 'notify=[""]', null],
  ['nonstring arguments are unsupported', 'notify=["node",42]', null],
  ['nested array is unsupported', 'notify=["node",["nested"]]', null],
  ['multiline notify string is unsupported', 'notify=["""node"""]', null],
  ['unclosed notify array', 'notify=["node"', null],
  ['unclosed preceding string', 'text="""\nnotify=["node","decoy.js"]', null],
  ['missing comma', 'notify=["node" "hook.js"]', null],
  ['invalid escape', String.raw`notify=["node","bad\q"]`, null],
  ['surrogate Unicode escape', String.raw`notify=["node","bad\uD800"]`, null],
  ['out-of-range Unicode escape', String.raw`notify=["node","bad\U00110000"]`, null],
  ['duplicate notify is rejected', 'notify=["node","first.js"]\nnotify=["node","second.js"]', null],
  ['trailing expression is rejected', 'notify=["node","first.js"] + ["ignored"]', null],
  ['raw newline in basic string', 'notify=["node","first\nsecond"]', null],
  ['NUL argument is rejected', String.raw`notify=["node","bad\u0000"]`, null],
  ['recursive wrapper is rejected', 'notify=["node","sp-codex-notify.cjs"]', null],
  ['Windows case variant cannot recurse', 'notify=["node","SP-CODEX-NOTIFY.CJS"]', null],
  ['unreadable config still reports idle', new Error('fixture read denied'), null],
];
let passed = 0, failed = 0;
for (const [name, config, expected] of cases) {
  try {
    const r = run(config);
    assert.equal(r.statuses.length, 1, 'the ordinary per-process idle notification remains intact');
    assert.equal(r.statuses[0][1][1], 'idle');
    if (expected === null) assert.equal(r.calls.length, 0, 'no configured program starts');
    else {
      assert.equal(r.calls.length, 1);
      assert.equal(r.calls[0][0], expected[0]);
      assert.deepEqual(Array.from(r.calls[0][1]), [...expected.slice(1), payload]);
      assert.equal(r.calls[0][2].shell, undefined, 'no shell interpolation');
    }
    console.log('PASS ' + name); passed++;
  } catch (error) { console.error('FAIL ' + name + ': ' + error.message); failed++; }
}
try {
  const r = run('notify=["node","hook.js"]', '{"type":"agent-turn-started"}');
  assert.equal(r.statuses.length, 0); assert.equal(r.calls.length, 1);
  console.log('PASS non-final event only chains the configured notifier'); passed++;
} catch (error) { console.error(error.message); failed++; }
console.log(JSON.stringify({passed, failed, sourcePath, scope:'Actual generated Node notifier; configuration and child-process ports isolated'}));
process.exitCode = failed ? 1 : 0;
