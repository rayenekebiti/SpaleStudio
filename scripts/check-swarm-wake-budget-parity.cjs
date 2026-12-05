const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const readline = require('node:readline');

const PINNED = '9b26b9a';
const repo = path.resolve(__dirname, '..');
const ts = require(path.join(repo, 'node_modules', 'typescript'));

const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) {
  console.error('usage: node check-swarm-wake-budget-parity.cjs <test-exe> [owned-temp-dir]');
  console.error('  <test-exe> must be the exact compiled spale_shell test executable.');
  process.exit(2);
}
const TEMP_PREFIX = 'wake-budget-parity-';
const createdTemp = !process.argv[3];
const ownedTemp = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
function cleanupOwnedTemp() {
  if (!createdTemp) return;
  try {
    const resolved = path.resolve(ownedTemp);
    if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith(TEMP_PREFIX)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  } catch { }
}

const src = cp.execFileSync('git', ['-C', repo, 'show', `${PINNED}:src/renderer/lib/swarm/controller.ts`], { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
const MAX_WAKES = Number(/MAX_WAKES_WITHOUT_PROGRESS\s*=\s*(\d+)/.exec(src)[1]);
const MAX_RESPAWNS = Number(/MAX_RESPAWNS_WITHOUT_PROGRESS\s*=\s*(\d+)/.exec(src)[1]);
const slice = src.slice(0, src.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {');
const compiled = ts.transpileModule(slice, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const noop = () => undefined;
const deps = { key: (s) => s.trim().toLocaleLowerCase() };
const key = deps.key;

const savedWindow = globalThis.window;
const savedDocument = globalThis.document;
globalThis.window = { spalestudio: {} };
globalThis.document = { activeElement: {} };
const exportsObj = {};
new Function('require', 'exports', compiled)(() => new Proxy({}, { get: (_t, n) => deps[String(n)] ?? noop }), exportsObj);
const controller = new exportsObj.SwarmController();

const oracle = {
  _p() { return controller.policyFor('w'); },
  query(label) {
    const p = this._p();
    return {
      wake: p.wakeCountByLabel.get(key(label)) ?? 0,
      respawn: p.respawnCountByLabel.get(key(label)) ?? 0,
      canWake: controller.canWake(p, label),
      canRespawnMail: (p.respawnCountByLabel.get(key(label)) ?? 0) < MAX_RESPAWNS && controller.canWake(p, label),
    };
  },
  wakeReserve(label) { return controller.canWake(this._p(), label); },
  wakeCommit(label) { controller.countWake(this._p(), label); },
  chargeRespawnMail(label) {
    const p = this._p();
    const n = p.respawnCountByLabel.get(key(label)) ?? 0;
    if (n >= MAX_RESPAWNS || !controller.canWake(p, label)) return false;
    p.respawnCountByLabel.set(key(label), n + 1);
    controller.countWake(p, label);
    return true;
  },
  chargeRespawnWake(label) {
    const p = this._p();
    if (!controller.canWake(p, label)) return false;
    controller.countWake(p, label);
    return true;
  },
  progress(label) { controller.resetPolicyFor('w', label); },
};

async function main() {
  const env = { ...process.env, SPALE_WAKE_BUDGET_BRIDGE: '1', APPDATA: path.join(ownedTemp, 'appdata'), LOCALAPPDATA: path.join(ownedTemp, 'localappdata'), HOME: ownedTemp, USERPROFILE: ownedTemp };
  for (const k of Object.keys(env)) if (/^(SWARM|SENTRY|SPALE)/i.test(k) && k !== 'SPALE_WAKE_BUDGET_BRIDGE') delete env[k];
  const child = cp.spawn(exe, ['resource::wake_budget::tests::budget_bridge', '--exact', '--ignored', '--nocapture', '--test-threads=1'],
    { cwd: repo, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let seq = 0, errors = '', terminated = null;
  const waiters = new Map();
  const terminate = (reason) => {
    if (terminated === null) terminated = reason;
    for (const p of waiters.values()) { clearTimeout(p.timer); p.reject(Error(reason)); }
    waiters.clear();
  };
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const i = line.indexOf('BRIDGE_RESULT='); if (i < 0) return;
    const m = JSON.parse(line.slice(i + 14)); const p = waiters.get(m.id);
    if (p) { waiters.delete(m.id); clearTimeout(p.timer); p.resolve(m.result); }
  });
  child.stderr.on('data', (d) => (errors += d));
  child.on('error', (e) => terminate('native fixture spawn error: ' + e.message));
  child.on('exit', (code) => terminate('native fixture exited ' + code + ': ' + errors));

  let curEpoch = 0, lastGen = 0, newSeq = 0;
  const call = (op, rawArgs) => new Promise((resolve, reject) => {
    if (terminated !== null) return reject(Error(terminated));
    const id = ++seq;
    const args = { ...rawArgs };
    if ('label' in args) args.label = key(args.label);
    if (op !== 'CurrentEpoch' && op !== 'ResetWindow' && !('windowEpoch' in args)) args.windowEpoch = curEpoch;
    const timer = setTimeout(() => { waiters.delete(id); reject(Error('native fixture timeout on ' + op)); }, 10000);
    waiters.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, window: 'main', op, args }) + '\n');
  });

  let passed = 0, failed = 0;
  const check = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name, (e && e.message) || e); } };

  const neu = async () => {
    curEpoch = (await call('CurrentEpoch', {})).windowEpoch;
    const r = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: lastGen, id: 'new-' + (++newSeq) });
    lastGen = r.generation;
    controller.policy = new Map();
    return r.generation;
  };
  const assertParity = async (gen, label, step) => {
    const o = oracle.query(label);
    const n = await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: gen, label });
    assert.deepEqual({ wake: n.wake, respawn: n.respawn, canWake: n.canWake, canRespawnMail: n.canRespawnMail }, o, `parity @ ${step} (${label})`);
  };

  try {
    await check('wake nudges: committed only on written, blocked at the cap (3)', async () => {
      const g = await neu();
      for (let i = 0; i < MAX_WAKES + 2; i++) {
        const id = 'w' + i;
        const oAllow = oracle.wakeReserve('Builder 1');
        const nAllow = (await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id, label: 'Builder 1' })).allowed;
        assert.equal(nAllow, oAllow, 'reserve decision @ ' + i);
        if (oAllow) { oracle.wakeCommit('Builder 1'); await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id }); }
        await assertParity(g, 'Builder 1', 'wake ' + i);
      }
    });

    await check('respawn-mail charges BOTH to its cap (2), then blocks (PRIMITIVE parity)', async () => {
      const g = await neu();
      for (let i = 0; i < MAX_RESPAWNS + 2; i++) {
        const id = 'c' + i;
        const oAllow = oracle.chargeRespawnMail('B');
        const nAllow = (await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id, reason: 'respawn-mail', label: 'B' })).allowed;
        assert.equal(nAllow, oAllow, 'respawn-mail decision @ ' + i);
        await assertParity(g, 'B', 'respawn-mail ' + i);
      }
    });

    await check('respawn-wake charges wake only, blocked by the wake cap (PRIMITIVE parity)', async () => {
      const g = await neu();
      for (let i = 0; i < MAX_WAKES + 1; i++) {
        const id = 'rw' + i;
        const oAllow = oracle.chargeRespawnWake('B');
        const nAllow = (await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id, reason: 'respawn-wake', label: 'B' })).allowed;
        assert.equal(nAllow, oAllow, 'respawn-wake decision @ ' + i);
        await assertParity(g, 'B', 'respawn-wake ' + i);
      }
    });

    await check('A: pending reserve + respawn-mail cannot overshoot the wake cap', async () => {
      const g = await neu();
      await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'a', reason: 'respawn-wake', label: 'B' });
      await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'b', reason: 'respawn-wake', label: 'B' });
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'pending', label: 'B' });
      const mail = await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'mail', reason: 'respawn-mail', label: 'B' });
      assert.equal(mail.allowed, false, 'respawn-mail must be denied; pending counts against the cap');
      await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'pending' });
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'B' })).wake, 3);
    });

    await check('progress restores attempts identically on both', async () => {
      const g = await neu();
      oracle.wakeReserve('B'); oracle.wakeCommit('B'); await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'p0', label: 'B' }); await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'p0' });
      oracle.chargeRespawnMail('B'); await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'pc', reason: 'respawn-mail', label: 'B' });
      await assertParity(g, 'B', 'before progress');
      oracle.progress('B'); await call('Progress', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'B' });
      await assertParity(g, 'B', 'after progress');
    });

    await check('E: BOM / unicode-whitespace / case labels match via the canonical key', async () => {
      const g = await neu();
      for (const raw of ['﻿Builder 1﻿', ' Builder 1 ', 'BUILDER 1', 'builder 1']) {
        const oAllow = oracle.chargeRespawnWake(raw);
        const nAllow = (await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'k:' + Buffer.from(raw).toString('hex'), reason: 'respawn-wake', label: raw })).allowed;
        assert.equal(nAllow, oAllow, 'decision for ' + JSON.stringify(raw));
        await assertParity(g, 'builder 1', 'label ' + JSON.stringify(raw));
      }
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'builder 1' })).wake, oracle.query('builder 1').wake);
    });

    await check('two labels keep independent budgets in lockstep', async () => {
      const g = await neu();
      const seqOps = [['A'], ['B'], ['A'], ['A'], ['B'], ['A']];
      for (let i = 0; i < seqOps.length; i++) {
        const [label] = seqOps[i]; const id = 'm' + i;
        const oAllow = oracle.chargeRespawnWake(label);
        const nAllow = (await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id, reason: 'respawn-wake', label })).allowed;
        assert.equal(nAllow, oAllow, 'interleaved decision @ ' + i);
        await assertParity(g, 'A', 'interleave ' + i); await assertParity(g, 'B', 'interleave ' + i);
      }
    });

    await check('native: duplicate commit and lost-response retry count once', async () => {
      const g = await neu();
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'd1', label: 'B' });
      await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'd1' });
      await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'd1' });
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'B' })).wake, 1);
    });

    await check('B: late commit under a stale generation is rejected (no double-spend)', async () => {
      const g1 = await neu();
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g1, id: 'stale', label: 'B' });
      const g2 = (await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g1, id: 'reengage' })).generation;
      lastGen = g2;
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g2, id: 'fresh', label: 'B' });
      await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g2, id: 'fresh' });
      const late = await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g1, id: 'stale' });
      assert.equal(late.code, 'stale_generation');
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g2, label: 'B' })).wake, 1);
    });

    await check('B: a late New with a stale expected generation cannot delete the newer one', async () => {
      const g1 = await neu();
      const g2 = (await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g1, id: 're1' })).generation;
      lastGen = g2;
      await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g2, id: 'x', reason: 'respawn-wake', label: 'B' });
      const lateNew = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g1, id: 'late' });
      assert.equal(lateNew.code, 'stale_generation');
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g2, label: 'B' })).wake, 1);
    });

    await check('B: replacing the scope invalidates the old scope handle', async () => {
      const g1 = await neu();
      const g2 = (await call('New', { workspaceId: 'w', scopeId: 'new', windowEpoch: curEpoch, generation: g1, id: 'scope2' })).generation;
      lastGen = g2;
      const old = await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g1, id: 'old', reason: 'respawn-wake', label: 'B' });
      assert.equal(old.code, 'stale_scope');
      assert.equal((await call('Charge', { workspaceId: 'w', scopeId: 'new', generation: g2, id: 'ok', reason: 'respawn-wake', label: 'B' })).allowed, true);
    });

    await check('G: reload (shared reset) clears the budget; old document is stale; other state survives', async () => {
      const g = await neu();
      await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'x', reason: 'respawn-wake', label: 'B' });
      await call('ResetWindow', {});
      const stale = await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'y', reason: 'respawn-wake', label: 'B' });
      assert.equal(stale.code, 'stale_document');
      lastGen = 0;
      const g2 = await neu();
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g2, label: 'B' })).wake, 0);
    });

    await check('C: empty/missing identity fields are rejected, not coerced', async () => {
      assert.equal((await call('New', {})).code, 'invalid_request');
      const r = await call('Reserve', { generation: 1 });
      assert.equal(r.code, 'invalid_request');
      assert.equal(r.allowed, undefined);
    });

    await check('D: same id cannot change operation (reserve then charge)', async () => {
      const g = await neu();
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'same', label: 'B' });
      const bad = await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'same', reason: 'respawn-wake', label: 'B' });
      assert.equal(bad.code, 'operation_changed');
      await call('Commit', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'same' });
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'B' })).wake, 1);
    });

    await check('D: a denied reserve replays denied even after progress; a committed one is not a fresh right', async () => {
      const g = await neu();
      for (const id of ['a', 'b', 'c']) await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g, id, reason: 'respawn-wake', label: 'B' });
      const first = await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'retry', label: 'B' });
      assert.equal(first.allowed, false);
      await call('Progress', { workspaceId: 'w', scopeId: 'sc', generation: g, label: 'B' });
      const again = await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'retry', label: 'B' });
      assert.equal(again.allowed, false, 'denied reserve must not flip to allowed on replay');
      assert.equal(again.phase, 'denied');
      assert.equal((await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'retry2', label: 'B' })).allowed, true, 'a NEW id after progress is admitted');
    });

    await check('D: mutated payload under same id is rejected', async () => {
      const g = await neu();
      await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'mz', label: 'B' });
      assert.equal((await call('Reserve', { workspaceId: 'w', scopeId: 'sc', generation: g, id: 'mz', label: 'OTHER' })).code, 'payload_changed');
    });

    await check('new1: Drop then replay original New cannot resurrect; fresh start uses the returned revision', async () => {
      const g1 = await neu();
      await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g1, id: 'pre', reason: 'respawn-wake', label: 'B' });
      const revision = (await call('Drop', { workspaceId: 'w', scopeId: 'sc', generation: g1 })).revision;
      assert.notEqual(revision, g1);
      const stale = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: 0, id: 'orig-again' });
      assert.equal(stale.code, 'stale_generation', 'a stale-expected New after Drop must not resurrect');
      assert.equal((await call('Charge', { workspaceId: 'w', scopeId: 'sc', generation: g1, id: 'ghost', reason: 'respawn-wake', label: 'B' })).code, 'unknown_swarm');
      const g2 = (await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: revision, id: 'restart' })).generation;
      lastGen = g2;
      assert.notEqual(g2, g1);
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g2, label: 'B' })).wake, 0, 'no resurrection of the old budget');
    });

    await check('new1b: a REPLACEMENT New prepared before Drop fails after Drop; other slots untouched', async () => {
      const og = (await call('New', { workspaceId: 'w2', scopeId: 'sc', windowEpoch: curEpoch, generation: 0, id: 'other-1' })).generation;
      await call('Charge', { workspaceId: 'w2', scopeId: 'sc', generation: og, id: 'oc', reason: 'respawn-wake', label: 'B' });
      const g1 = (await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: lastGen, id: 'live' })).generation;
      lastGen = g1;
      const revision = (await call('Drop', { workspaceId: 'w', scopeId: 'sc', generation: g1 })).revision;
      const prepared = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g1, id: 'prepared-before-drop' });
      assert.equal(prepared.code, 'stale_generation', 'a pre-Drop replacement New must not pass after Drop');
      const g2 = (await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: revision, id: 'fresh-after-drop' })).generation;
      lastGen = g2;
      assert.equal((await call('Query', { workspaceId: 'w', scopeId: 'sc', generation: g2, label: 'B' })).wake, 0);
      assert.equal((await call('Query', { workspaceId: 'w2', scopeId: 'sc', generation: og, label: 'B' })).wake, 1);
    });

    await check('new2: missing / mistyped New id and generation are rejected, not coerced', async () => {
      assert.equal((await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: 0 })).code, 'invalid_request');
      assert.equal((await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: 0, id: 7, generation: 'bad' })).code, 'invalid_request');
    });

    await check('new3: same New id with a changed payload is rejected, not idempotent', async () => {
      const g = await neu();
      const base = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g, id: 'n3' });
      const same = await call('New', { workspaceId: 'w', scopeId: 'sc', windowEpoch: curEpoch, generation: g, id: 'n3' });
      assert.equal(same.idempotent, true);
      assert.equal(same.generation, base.generation);
      const changed = await call('New', { workspaceId: 'w', scopeId: 'different', windowEpoch: curEpoch, generation: g, id: 'n3' });
      assert.equal(changed.code, 'payload_changed');
      lastGen = base.generation;
    });

  } finally {
    globalThis.window = savedWindow;
    globalThis.document = savedDocument;
    try { child.stdin.end(); } catch { }
    try { child.kill(); } catch { }
    cleanupOwnedTemp();
  }

  console.log(`\n${passed} passed; ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { globalThis.window = savedWindow; globalThis.document = savedDocument; cleanupOwnedTemp(); console.error(e); process.exitCode = 1; });
