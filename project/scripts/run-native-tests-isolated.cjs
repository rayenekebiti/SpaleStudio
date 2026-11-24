#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const PREFIX = 'spale-native-iso-';
const repo = path.resolve(__dirname, '..');

const SETS = {
  'bridge-root': [
    'core::dev_release_tests::repro_publishing_into_the_shared_folders_takes_over_all_four_release_files',
    'core::dev_release_tests::the_dev_instance_publishes_all_four_beside_the_release_and_never_over_it',
    'core::dev_release_tests::every_published_path_follows_the_build_it_is_in',
    'agentbus::tests::a_subagent_view_before_the_paste_holds_the_message_until_main_is_back_and_through_unmount',
    'agentbus::tests::a_switch_to_a_subagent_after_the_paste_withholds_the_enter_and_nothing_is_typed_again',
    'agentbus::tests::a_hold_seen_immediately_before_enter_withholds_it_but_the_persons_own_send_is_theirs',
    'agentbus::tests::a_question_or_btw_reported_over_a_subagent_view_never_replaces_it_and_lapses',
    'agentbus::tests::the_same_tile_with_a_new_process_drops_the_old_hold_and_never_receives_the_old_mail',
  ],
};

const SPALE_PATH_OVERRIDES = ['SPALE_EXTERNAL_TEST_ROOT', 'SPALE_LICENCE_TEST_ROOT', 'SPALE_RESUME_FIXTURE_DIR',
  'SPALE_RESOURCE_MEASURE_ROOT', 'SPALE_CHAT_LIVE_DIR', 'SPALE_ACCEPTANCE_PROFILE'];
const STRIP = /^(SPALE|SWARM|CLAUDE|ANTHROPIC|CODEX|OPENAI)|^(HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|XDG_[A-Z_]+|ANDROID_HOME|ANDROID_SDK_ROOT|ONEDRIVE[A-Z]*)$/i;

const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const canonicalTemp = () => fs.realpathSync(os.tmpdir());

function makeOwned() {
  const dir = fs.mkdtempSync(path.join(canonicalTemp(), PREFIX));
  const home = path.join(dir, 'home');
  for (const sub of ['home/AppData/Roaming', 'home/AppData/Local', 'Temp', 'spale']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  return { dir: fs.realpathSync(dir), home };
}

function guardedRemove(dir, owned, prefix = PREFIX) {
  let real;
  try { real = fs.realpathSync(dir); } catch { return 'gone'; }
  const base = canonicalTemp();
  const ok = owned !== undefined && same(real, owned)
    && same(path.dirname(real), base) && path.basename(real).startsWith(prefix);
  if (!ok) return 'refused';
  fs.rmSync(real, { recursive: true, force: true, maxRetries: 3 });
  return fs.existsSync(real) ? 'left' : 'removed';
}

function isolatedEnv(parent, owned) {
  const env = {};
  for (const [key, value] of Object.entries(parent)) if (!STRIP.test(key)) env[key] = value;
  const home = path.join(owned.dir, 'home');
  Object.assign(env, {
    USERPROFILE: home, HOME: home,
    HOMEDRIVE: path.parse(home).root.replace(/\\$/, ''), HOMEPATH: home.slice(path.parse(home).root.length - 1),
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    TEMP: path.join(owned.dir, 'Temp'), TMP: path.join(owned.dir, 'Temp'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
  });
  for (const key of SPALE_PATH_OVERRIDES) env[key] = path.join(owned.dir, 'spale', key.toLowerCase());
  return env;
}

let spawned = 0;

function run(file, args, env, cwd, timeoutMs) {
  return new Promise(resolve => {
    spawned++;
    const child = cp.spawn(file, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => { out += `\n[runner] timed out after ${timeoutMs} ms; stopping its own child ${child.pid}\n`; child.kill(); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, out: out + String(error) }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out }); });
  });
}

function filesUnder(dir) {
  const found = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else found.push(path.relative(dir, p)); } };
  walk(dir);
  return found;
}

async function isolated(file, args, { timeoutMs = 600_000, body } = {}) {
  const owned = makeOwned();
  try {
    const env = isolatedEnv(process.env, owned);
    if (body) return await body(owned, env);
    const result = await run(file, args, env, owned.dir, timeoutMs);
    return { ...result, written: filesUnder(owned.dir), owned: owned.dir };
  } finally {
    const removed = guardedRemove(owned.dir, owned.dir);
    if (removed !== 'removed' && removed !== 'gone') console.error(`[runner] the owned temp folder was ${removed}: ${owned.dir}`);
  }
}

function defaultExe() {
  const deps = path.join(repo, 'src-tauri', 'target', 'debug', 'deps');
  const exes = fs.readdirSync(deps).filter(n => /^spale_shell-[0-9a-f]+\.exe$/.test(n))
    .map(n => ({ n, t: fs.statSync(path.join(deps, n)).mtimeMs })).sort((a, b) => b.t - a.t);
  if (!exes.length) throw new Error('no built test executable; run cargo test --no-run first');
  return path.join(deps, exes[0].n);
}
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function pin(exe, expected) {
  const hash = sha256(exe);
  const ok = typeof expected === 'string' && /^[0-9a-f]{64}$/i.test(expected) && expected.toLowerCase() === hash;
  return { hash, ok };
}

async function runTests(exe, names, expected, saveOutput, all = false) {
  const { hash, ok: pinned } = pin(exe, expected);
  console.log(`test executable: ${exe}\nsha256: ${hash}`);
  if ((all || expected !== undefined) && !pinned) { console.error(`refused: not the pinned sha256 ${expected}; nothing was started`); return 1; }
  const args = all ? ['--test-threads=1'] : [...names, '--exact', '--test-threads=1'];
  const result = await isolated(exe, args);
  if (saveOutput) {
    fs.writeFileSync(saveOutput, [`test executable: ${exe}`, `sha256: ${hash}`, `args: ${args.join(' ')}`, `exit: ${result.code}`,
      '--- child stdout+stderr (verbatim) ---', result.out, '--- files in the owned folder afterwards (that folder only; then removed) ---',
      ...(result.written.length ? result.written : ['(none)']), ''].join('\n'));
  }
  const lines = result.out.split(/\r?\n/).filter(l => /^test |test result/.test(l));
  lines.forEach(l => console.log(l));
  console.log(`files found in the owned folder afterwards (that folder only; then removed): ${result.written.join(', ') || '(none)'}`);
  const missing = names.filter(n => !lines.includes(`test ${n} ... ok`));
  const summary = lines.find(l => l.startsWith('test result:')) ?? '';
  const summaryCount = /^test result: ok\. (\d+) passed; 0 failed;/.exec(summary);
  const ok = result.code === 0 && missing.length === 0 && (all
    ? summaryCount !== null && Number(summaryCount[1]) > 0
    : summary.includes(`${names.length} passed; 0 failed`));
  if (!ok) console.error(`FAILED (exit ${result.code})${missing.length ? `; not ok: ${missing.join(', ')}` : ''}`);
  return ok ? 0 : 1;
}

async function selfTest(options) {
  let passed = 0, skipped = 0;
  const SKIP = Symbol('skip');
  const check = async (name, fn) => {
    if (await fn() === SKIP) { skipped++; console.log(`SKIP ${name}`); return; }
    passed++; console.log(`PASS ${name}`);
  };

  await check('the environment strips every inherited SPALE_*/SWARM_* and profile variable', async () => {
    const owned = makeOwned();
    try {
      const parent = { PATH: process.env.PATH, SPALE_BUS_URL: 'http://127.0.0.1:1', SPALE_BUS_TOKEN: 't', SPALE_AGENT_ID: 'a', SWARM_ID: 's',
        APPDATA: 'C:\\real\\Roaming', USERPROFILE: 'C:\\real', HOME: 'C:\\real', TEMP: 'C:\\real\\Temp', CODEX_HOME: 'C:\\real\\.codex', OneDrive: 'C:\\real\\OneDrive',
        NoDefaultCurrentDirectoryInExePath: '1', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'k', CODEX_SANDBOX: 's', OPENAI_API_KEY: 'k' };
      const env = isolatedEnv(parent, owned);
      for (const key of ['SPALE_BUS_URL', 'SPALE_BUS_TOKEN', 'SPALE_AGENT_ID', 'SWARM_ID', 'OneDrive',
        'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'ANTHROPIC_API_KEY', 'CODEX_SANDBOX', 'OPENAI_API_KEY']) assert.equal(env[key], undefined, key);
      assert.equal(env.NoDefaultCurrentDirectoryInExePath, '1');
      for (const [key, value] of Object.entries(env)) {
        if (key === 'PATH' || key === 'NoDefaultCurrentDirectoryInExePath') continue;
        assert.ok(value.toLowerCase().startsWith(owned.dir.toLowerCase()) || key === 'HOMEDRIVE' || key === 'HOMEPATH', `${key}=${value}`);
      }
    } finally { guardedRemove(owned.dir, owned.dir); }
  });

  await check('a hidden child sees only the owned folders (home, temp, AppData, tool homes)', async () => {
    const probe = `const os=require('os');console.log(JSON.stringify({home:os.homedir(),tmp:os.tmpdir(),appdata:process.env.APPDATA,local:process.env.LOCALAPPDATA,claude:process.env.CLAUDE_CONFIG_DIR,codex:process.env.CODEX_HOME,spale:Object.keys(process.env).filter(k=>/^(SPALE|SWARM)/i.test(k))}))`;
    const result = await isolated(process.execPath, ['-e', probe]);
    const seen = JSON.parse(result.out.trim().split(/\r?\n/).pop());
    for (const key of ['home', 'tmp', 'appdata', 'local', 'claude', 'codex']) assert.ok(seen[key].toLowerCase().startsWith(result.owned.toLowerCase()), `${key}=${seen[key]}`);
    assert.deepEqual(seen.spale.sort(), [...SPALE_PATH_OVERRIDES].sort(), 'only the runner\'s own path overrides');
    assert.equal(fs.existsSync(result.owned), false, 'removed after the run');
  });

  await check('the guard refuses anything but the exact owned folder', async () => {
    const tmp = canonicalTemp();
    assert.equal(guardedRemove(tmp, tmp), 'refused', 'the temp directory itself');
    assert.equal(guardedRemove(repo, repo), 'refused', 'a folder outside temp');
    const GUARDCHECK = 'spale-native-guardcheck-';
    const other = fs.realpathSync(fs.mkdtempSync(path.join(tmp, GUARDCHECK)));
    let owned;
    try {
      assert.equal(guardedRemove(other, other), 'refused', "a temp folder without the runner's prefix");
      owned = makeOwned();
      assert.equal(guardedRemove(owned.dir, other), 'refused', 'the owned folder named as another');
      assert.equal(guardedRemove(owned.dir, owned.dir), 'removed');
      assert.equal(fs.existsSync(other), true, 'nothing else was removed');
    } finally {
      if (owned) guardedRemove(owned.dir, owned.dir);
      const removed = guardedRemove(other, other, GUARDCHECK);
      if (removed !== 'removed' && removed !== 'gone') throw new Error(`guardcheck folder ${removed}: ${other}`);
    }
  });

  await check('the owned folder is removed after a failing child', async () => {
    const result = await isolated(process.execPath, ['-e', 'require("fs").writeFileSync(require("path").join(process.env.APPDATA,"x.log"),"x");process.exit(3)']);
    assert.equal(result.code, 3);
    assert.deepEqual(result.written.map(p => p.replace(/\\/g, '/')), ['home/AppData/Roaming/x.log'], 'the child wrote only inside the owned folder');
    assert.equal(fs.existsSync(result.owned), false);
  });

  await check('the owned folder is removed when the run itself throws', async () => {
    let seen;
    await assert.rejects(isolated(null, [], { body: async owned => { seen = owned.dir; throw new Error('boom'); } }), /boom/);
    assert.equal(fs.existsSync(seen), false);
  });

  await check('a pin mismatch starts no child', async () => {
    const before = spawned;
    const code = await runTests(process.execPath, ['anything'], 'f'.repeat(64));
    assert.equal(code, 1);
    assert.equal(spawned, before, 'refused before any spawn');
  });

  await check('--self-test --with-exe with a wrong or missing pin stops before any native run', async () => {
    for (const extra of [['--expect-sha256', 'f'.repeat(64)], []]) {
      const result = await isolated(process.execPath, [__filename, '--self-test', '--with-exe', '--exe', process.execPath, ...extra]);
      assert.equal(result.code, 2, result.out);
      assert.doesNotMatch(result.out, /^PASS /m);
      assert.match(result.out, extra.length ? /refused: .*nothing was started/ : /needs --exe <path> and --expect-sha256/);
    }
  });


  await check('--all needs a matching executable pin before any native run', async () => {
    for (const extra of [[], ['--expect-sha256', 'f'.repeat(64)]]) {
      const result = await isolated(process.execPath, [__filename, '--all', '--exe', process.execPath, ...extra]);
      assert.notEqual(result.code, 0);
      assert.match(result.out, /nothing was started/);
      assert.doesNotMatch(result.out, /^test result:/m);
    }
  });

  await check('a test name that does not exist fails the run, and still cleans up', async () => {
    if (!options.withExe) return SKIP;
    const owns = () => fs.readdirSync(canonicalTemp()).filter(n => n.startsWith(PREFIX)).length;
    const before = owns();
    const ran = await isolated(options.exe, ['no::such::test', '--exact']);
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /test result: ok. 0 passed; 0 failed/);
    const code = await runTests(options.exe, ['no::such::test'], options.sha256);
    assert.equal(code, 1);
    assert.equal(owns(), before, 'no owned folder left behind');
  });

  console.log(`\n${passed} passed; ${skipped} skipped; 0 failed`);
}

async function main() {
  const argv = process.argv.slice(2);
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const given = at('--exe') ? path.resolve(at('--exe')) : undefined;
  if (argv.includes('--self-test')) {
    const withExe = argv.includes('--with-exe');
    if (withExe && (!at('--exe') || !at('--expect-sha256'))) { console.error('--with-exe needs --exe <path> and --expect-sha256 <hex>'); process.exit(2); }
    if (withExe) {
      const { hash, ok } = pin(given, at('--expect-sha256'));
      console.log(`test executable: ${given}\nsha256: ${hash}`);
      if (!ok) { console.error(`refused: not the pinned sha256 ${at('--expect-sha256')}; nothing was started`); process.exit(2); }
    }
    return selfTest({ withExe, exe: given, sha256: at('--expect-sha256') });
  }
  if (argv.includes('--all') && (!given || !at('--expect-sha256'))) {
    console.error('--all needs --exe <path> and --expect-sha256 <hex>; nothing was started');
    process.exit(2);
  }
  const exe = given ?? defaultExe();
  if (!at('--exe')) console.log('(no --exe given: the most recently built test executable; pass --exe and --expect-sha256 to pin it)');
  if (argv.includes('--list')) {
    const result = await isolated(exe, ['--list']);
    const want = at('--list') ?? '';
    result.out.split(/\r?\n/).filter(l => l.endsWith(': test') && l.includes(want)).forEach(l => console.log(l.replace(/: test$/, '')));
    return;
  }
  if (argv.includes('--all')) {
    process.exitCode = await runTests(exe, [], at('--expect-sha256'), at('--save-output'), true);
    return;
  }
  const dash = argv.indexOf('--');
  const names = at('--set') ? SETS[at('--set')] : dash >= 0 ? argv.slice(dash + 1) : undefined;
  if (!names || !names.length) { console.error('usage: --set bridge-root | -- <exact test names> | --list <substring> | --self-test'); process.exit(2); }
  process.exitCode = await runTests(exe, names, at('--expect-sha256'), at('--save-output'));
}

main().catch(error => { console.error(error); process.exit(1); });
