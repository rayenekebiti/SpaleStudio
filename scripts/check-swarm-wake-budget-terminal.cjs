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
if (!exe || !fs.existsSync(exe)) { console.error('usage: node check-swarm-wake-budget-terminal.cjs <test-exe> [owned-temp]'); process.exit(2); }
const TEMP_PREFIX = 'wake-budget-terminal-';
const createdTemp = !process.argv[3];
const ownedTemp = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
function cleanupOwnedTemp() { if (!createdTemp) return; try { const r = path.resolve(ownedTemp); if (r.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(r).startsWith(TEMP_PREFIX)) fs.rmSync(r, { recursive: true, force: true }); } catch { } }

const transpile = (rel) => ts.transpileModule(fs.readFileSync(path.join(repo, rel), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const adapterSrc = transpile('src/renderer/lib/swarm/wake-budget.ts');
const ctlFull = fs.readFileSync(path.join(repo, 'src/renderer/lib/swarm/controller.ts'), 'utf8');
const ctlSlice = ctlFull.slice(0, ctlFull.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {');
const ctlCompiled = ts.transpileModule(ctlSlice, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const tick = () => new Promise((r) => setImmediate(r));
const noop = () => undefined;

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
  const rawCall = (op, args) => new Promise((resolve, reject) => { if (terminated !== null) return reject(new Error(terminated)); const id = ++seq; const timer = setTimeout(() => { waiters.delete(id); reject(new Error('timeout ' + op)); }, 8000); waiters.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, window: 'main', op, args }) + '\n'); });

  const adapterExports = {};
  vm.runInContext(adapterSrc, vm.createContext({ exports: adapterExports, window: { spalestudio: { swarmWakeBudget: (op, payload) => rawCall(op, payload) } }, Promise, Object, Math, Date, Map, Symbol }));
  const wakeBudget = adapterExports.wakeBudget;

  const pastes = [];
  const agent = { id: 'a', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'idle', sessionId: 't1', pid: 42, swarmScopeId: 'sc' };
  const record = { workspaceId: 'w', projectId: 'p', rootPath: 'D:/scratch', status: 'active', agents: [agent], tasks: [], goals: [], messages: [] };
  const store = {
    swarms: { w: record }, updateAgent: (_w, _id, patch) => Object.assign(agent, patch),
    setAgentStatus: (_w, _id, status) => { agent.status = status; }, patchAgents: noop,
  };
  const deps = {
    wakeBudget,
    useSwarmStore: { getState: () => store },
    useTerminalStore: { getState: () => ({ sessions: [{ id: 't1', runtimeProcessId: 'rt' }] }) },
    useToastStore: { getState: () => ({ addToast: noop }) },
    ownsSwarmTerminal: () => true,
    terminalInstances: new Map(), terminalComposerHasDraft: () => false,
    createMenuTailKeeper: () => ({ tail: () => '', feed: noop, retire: noop, prune: noop, witnessed: () => true }),
    createWitnessProbe: () => ({ probe: async () => 'active' }),
    awaitingPermissionMenu: () => false,
    automaticSwarmDeliveryAllowed: () => true, automaticSwarmProgressAllowed: () => true,
    emitSwarmEvent: noop, swarmScopeId: () => 'sc',
    pasteInstruction: async (_sid, _pid, text) => { pastes.push(text); return 'written'; },
  };
  const ctlExports = {};
  const ctx = vm.createContext({ window: { spalestudio: {} }, document: { activeElement: {} }, Promise, Object, Math, Date, Map, Set, Symbol, console, setTimeout, clearTimeout, setImmediate, AbortController, structuredClone, crypto: require('node:crypto').webcrypto });
  vm.runInContext(`(function(require, exports){${ctlCompiled}\n})`, ctx)((name) => new Proxy({}, { get: (_t, n) => deps[String(n)] ?? noop }), ctlExports);
  const controller = new ctlExports.SwarmController();
  controller.continueMission = noop; controller.postLifecycleLine = noop;
  controller.cliGone = async () => false;
  controller.monitor = { registerAgent: noop };

  let passed = 0, failed = 0;
  const check = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name, (e && e.message) || e); } };

  try {
    await check('a live owner wake reaches the terminal and charges one native wake', async () => {
      assert.equal(await wakeBudget.start('w', 'sc'), true);
      agent.status = 'idle'; agent.sessionId = 't1';
      const ok = await controller.wakeAgent('w', agent, 'Read task one', true, 'task');
      await tick();
      assert.equal(ok, true, 'the live wake should land');
      assert.deepEqual(pastes, ['Read task one'], 'the terminal write fired exactly once');
      assert.equal((await wakeBudget.view('w', 'sc', 'Builder 1')).wake, 1, 'the native wake count is exactly 1 after the committed write');
    });

    await check('after Drop, the STALE owner wake never reaches the terminal', async () => {
      const before = pastes.length;
      await wakeBudget.drop('w', 'sc');
      agent.status = 'idle'; agent.sessionId = 't1';
      const ok = await controller.wakeAgent('w', agent, 'Read task two', true, 'task');
      await tick();
      assert.equal(ok, false, 'the stale-owner wake must be refused');
      assert.equal(pastes.length, before, 'NO new terminal write fired for the stale owner');
      assert.equal((await wakeBudget.view('w', 'sc', 'Builder 1')).wake, 0, 'the fresh post-Drop budget stays at wake=0');
    });

    await check('an explicit restart reconciles; a fresh wake reaches the terminal again', async () => {
      assert.equal(await wakeBudget.start('w', 'sc'), true);
      agent.status = 'idle'; agent.sessionId = 't1';
      const before = pastes.length;
      const ok = await controller.wakeAgent('w', agent, 'Read task three', true, 'task');
      await tick();
      assert.equal(ok, true);
      assert.equal(pastes.length, before + 1, 'a reconciled owner can be woken again');
      assert.equal((await wakeBudget.view('w', 'sc', 'Builder 1')).wake, 1, 'the reconciled budget charges exactly one wake');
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
