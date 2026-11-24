const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const vm = require('node:vm');
const readline = require('node:readline');
const assert = require('node:assert/strict');

const repo = path.resolve(__dirname, '..');
const ts = require(path.join(repo, 'node_modules', 'typescript'));
const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) { console.error('usage: node check-swarm-wake-budget-adapter.cjs <test-exe> [owned-temp]'); process.exit(2); }
const TEMP_PREFIX = 'wake-budget-adapter-';
const createdTemp = !process.argv[3];
const ownedTemp = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
function cleanupOwnedTemp() {
  if (!createdTemp) return;
  try { const r = path.resolve(ownedTemp); if (r.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(r).startsWith(TEMP_PREFIX)) fs.rmSync(r, { recursive: true, force: true }); } catch { }
}

const source = fs.readFileSync(path.join(repo, 'src/renderer/lib/swarm/wake-budget.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function newAdapter(invoke) {
  const exports = {};
  const context = vm.createContext({ exports, window: { spalestudio: { swarmWakeBudget: invoke } }, Promise, Object, Math, Date, Map, Symbol });
  vm.runInContext(compiled, context, { filename: 'wake-budget.js' });
  return exports.wakeBudget;
}
function deferred() { let resolve; const promise = new Promise((r) => (resolve = r)); return { promise, resolve }; }

async function main() {
  const env = { ...process.env, SPALE_WAKE_BUDGET_BRIDGE: '1' };
  for (const k of Object.keys(env)) if (/^(SWARM|SENTRY|SPALE)/i.test(k) && k !== 'SPALE_WAKE_BUDGET_BRIDGE') delete env[k];
  for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP']) { env[k] = path.join(ownedTemp, k); fs.mkdirSync(env[k], { recursive: true }); }
  const child = cp.spawn(exe, ['resource::wake_budget::tests::budget_bridge', '--exact', '--ignored', '--nocapture', '--test-threads=1'], { cwd: repo, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let seq = 0, terminated = null, stderr = '';
  const waiters = new Map();
  const terminate = (reason) => { if (terminated === null) terminated = reason; for (const w of waiters.values()) { clearTimeout(w.timer); w.reject(new Error(reason)); } waiters.clear(); };
  readline.createInterface({ input: child.stdout }).on('line', (line) => { const i = line.indexOf('BRIDGE_RESULT='); if (i < 0) return; const m = JSON.parse(line.slice(i + 14)); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); clearTimeout(w.timer); w.resolve(m.result); } });
  child.stderr.on('data', (d) => (stderr += d));
  child.on('error', (e) => terminate('bridge spawn error: ' + e.message));
  child.on('exit', (code) => terminate('bridge exited ' + code + ': ' + stderr));
  const raw = (window, op, args) => new Promise((resolve, reject) => {
    if (terminated !== null) return reject(new Error(terminated));
    const id = ++seq; const timer = setTimeout(() => { waiters.delete(id); reject(new Error('timeout ' + op)); }, 8000);
    waiters.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, window, op, args }) + '\n');
  });

  let passed = 0, failed = 0;
  const check = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name, (e && e.message) || e); } };

  try {
    await check('A: epoch lookup error denies start and charge (no default-0 New)', async () => {
      const a = newAdapter(async (op, args) => { if (op === 'CurrentEpoch') throw new Error('offline transport refusal'); return raw('A', op, args); });
      assert.equal(await a.start('w', 's'), false);
      assert.equal((await a.charge('w', 's', 'Builder', 'respawn-wake')).allowed, false);
    });

    await check('B: obsolete start is discarded; the newer active slot is intact', async () => {
      const held = deferred(), release = deferred(); let first = true;
      const b = newAdapter(async (op, args) => {
        if (op === 'CurrentEpoch' && first) { first = false; const r = await raw('B', op, args); held.resolve(); await release.promise; return r; }
        return raw('B', op, args);
      });
      const oldStart = b.start('w', 'old'); await held.promise;
      assert.equal(await b.start('w', 'new'), true);
      assert.equal((await b.charge('w', 'new', 'Builder', 'respawn-wake')).allowed, true);
      assert.equal((await b.view('w', 'new', 'Builder')).wake, 1);
      release.resolve();
      assert.equal(await oldStart, false, 'the obsolete start must be rejected');
      const after = await b.view('w', 'new', 'Builder');
      assert.equal(after.wake, 1, 'the newer slot must not be replaced with empty counters');
      assert.equal(after.canWake, true);
    });

    await check('C: drop during a pending start is honoured; late New reply does not resurrect', async () => {
      const held = deferred(), release = deferred(); let first = true;
      const c = newAdapter(async (op, args) => { const r = await raw('C', op, args); if (op === 'New' && first) { first = false; held.resolve(); await release.promise; } return r; });
      const starting = c.start('w', 's'); await held.promise;
      await c.drop('w', 's'); release.resolve();
      assert.equal(await starting, false, 'the pending start must lose to the drop');
      assert.equal((await c.charge('w', 's', 'Builder', 'respawn-wake')).allowed, false, 'a dropped lifecycle must not charge');
    });

    await check('D: a failed Drop transport still makes the local lifecycle inactive', async () => {
      const d = newAdapter(async (op, args) => { if (op === 'Drop') throw new Error('offline transport refusal'); return raw('D', op, args); });
      assert.equal(await d.start('w', 's'), true);
      await d.drop('w', 's');
      assert.equal((await d.charge('w', 's', 'Builder', 'respawn-wake')).allowed, false, 'reserve/charge must not auto-revive a stopped lifecycle');
    });

    await check('E: an old pre-reset New reply cannot clobber the fresh local handle', async () => {
      const held = deferred(), release = deferred(); let first = true; let freshGen;
      const e = newAdapter(async (op, args) => { const r = await raw('E', op, args); if (op === 'New' && first) { first = false; held.resolve(); await release.promise; } else if (op === 'New') freshGen = r.generation; return r; });
      const starting = e.start('w', 's'); await held.promise;
      await raw('E', 'ResetWindow', {});
      e.forget('w');
      assert.equal(await e.start('w', 'fresh'), true);
      assert.equal((await e.charge('w', 'fresh', 'Builder', 'respawn-wake')).allowed, true);
      assert.equal((await e.view('w', 'fresh', 'Builder')).wake, 1);
      release.resolve();
      assert.equal(await starting, false, 'the old pre-reset start reply must be discarded');
      const after = await e.view('w', 'fresh', 'Builder');
      const native = await raw('E', 'Query', { workspaceId: 'w', scopeId: 'fresh', generation: freshGen, label: 'builder' });
      assert.equal(after.wake, 1, 'the fresh local handle must still read wake=1');
      assert.equal(after.canWake, true);
      assert.equal(native.wake, after.wake, 'adapter view must match a direct native query of the fresh handle');
    });
  } finally {
    try { child.stdin.end(); } catch { }
    try { child.kill(); } catch { }
    cleanupOwnedTemp();
  }

  console.log(`\n${passed} passed; ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { cleanupOwnedTemp(); console.error(e); process.exitCode = 1; });
