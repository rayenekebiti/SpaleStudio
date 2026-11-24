const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const vm = require('node:vm'), readline = require('node:readline'), assert = require('node:assert/strict');
const repo = path.resolve(__dirname, '..');
const ts = require(path.join(repo, 'node_modules/typescript'));
const exe = process.argv[2];
if (!exe || !fs.existsSync(exe)) { console.error('usage: node check-swarm-wake-budget-integration.cjs <test-exe> [owned-temp]'); process.exit(2); }
const TEMP_PREFIX = 'wake-budget-integration-';
const createdTemp = !process.argv[3];
const temp = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
function cleanup() { if (!createdTemp) return; try { const r = path.resolve(temp); if (r.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(r).startsWith(TEMP_PREFIX)) fs.rmSync(r, { recursive: true, force: true }); } catch { } }

const compile = (s) => ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const source = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const oldSource = cp.execFileSync('git', ['show', '9b26b9a:src/renderer/lib/swarm/controller.ts'], { cwd: repo, windowsHide: true, encoding: 'utf8', maxBuffer: 4000000 });
const controllerCode = (s) => compile(s.slice(0, s.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {'));
const sourceRev = process.env.WB_SOURCE_REV;
const underTest = (rel) => (sourceRev ? cp.execFileSync('git', ['show', `${sourceRev}:${rel}`], { cwd: repo, windowsHide: true, encoding: 'utf8', maxBuffer: 4000000 }) : source(rel));
const oldCode = controllerCode(oldSource), newCode = controllerCode(underTest('src/renderer/lib/swarm/controller.ts'));
const adapterCode = compile(underTest('src/renderer/lib/swarm/wake-budget.ts'));
const noop = () => undefined, tick = () => new Promise((r) => setImmediate(r));
function deferred() { let resolve; const promise = new Promise((r) => (resolve = r)); return { promise, resolve }; }
function load(code, deps, globals = {}) {
  const exports = {};
  const ctx = vm.createContext({ window: { spalestudio: {} }, document: { activeElement: {} }, console, setTimeout, clearTimeout, setImmediate, AbortController, structuredClone, crypto: require('node:crypto').webcrypto, ...globals });
  vm.runInContext('(function(require,exports){' + code + '\n})', ctx)(() => new Proxy({}, { get: (_t, n) => deps[String(n)] ?? noop }), exports);
  return exports;
}
const lifecycle = load(compile(source('src/renderer/lib/swarm/lifecycle.ts')), { isPairRoster: () => false });
const realPrompts = (() => {
  const mod = (rel, deps) => load(compile(source(rel)), deps);
  const T = mod('src/renderer/lib/swarm/types.ts', {}), S = mod('src/renderer/lib/swarm/scope.ts', { ...T });
  const K = mod('src/renderer/lib/swarm/skills.ts', { ...T }), PR = mod('src/renderer/lib/swarm/pair-review.ts', { ...T, ...S });
  return mod('src/renderer/lib/swarm/prompts.ts', { ...T, ...S, ...PR, ...K });
})();

async function main() {
  const env = { ...process.env, SPALE_WAKE_BUDGET_BRIDGE: '1' };
  for (const k of Object.keys(env)) if (/^(SWARM|SENTRY|SPALE)/i.test(k) && k !== 'SPALE_WAKE_BUDGET_BRIDGE') delete env[k];
  for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMP', 'TEMP']) { env[k] = path.join(temp, k); fs.mkdirSync(env[k], { recursive: true }); }
  const child = cp.spawn(exe, ['resource::wake_budget::tests::budget_bridge', '--exact', '--ignored', '--nocapture', '--test-threads=1'], { cwd: repo, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let seq = 0, failure, stderr = ''; const waiters = new Map();
  function fail(s) { failure = s; for (const w of waiters.values()) { clearTimeout(w.timer); w.reject(Error(s)); } waiters.clear(); }
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => { const i = line.indexOf('BRIDGE_RESULT='); if (i < 0) return; const m = JSON.parse(line.slice(i + 14)); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); clearTimeout(w.timer); w.resolve(m.result); } });
  child.stderr.on('data', (d) => (stderr += d)); child.on('error', (e) => fail(e.message));
  const closed = new Promise((resolve) => child.on('close', (c) => { fail('closed ' + c + ' ' + stderr); resolve(); }));
  const raw = (window, op, args) => new Promise((resolve, reject) => { if (failure) return reject(Error(failure)); const id = ++seq; const timer = setTimeout(() => { waiters.delete(id); reject(Error('timeout ' + op)); }, 8000); waiters.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ id, window, op, args }) + '\n'); });

  function fixture(name, baseline = false, agentsOverride) {
    const f = { name, allowed: true, intercept: undefined, pastes: [], launches: [], closes: [], nativeTrace: [], nativeCalls: [], effects: [], cleared: 0, scheduled: [] };
    const agent = { id: 'a', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'idle', sessionId: 't1', pid: 42, swarmScopeId: 'sc', scheduling: 'admitted' };
    const record = { workspaceId: 'w', projectId: 'p', rootPath: 'D:/scratch', status: 'active', goal: 'Ship the fixture', agents: agentsOverride ?? [agent], tasks: [], goals: [], messages: [], supportingKnowledge: [] };
    const update = (_w, id, p) => { record.agents = record.agents.map((a) => (a.id === id ? { ...a, ...p } : a)); };
    const store = { swarms: { w: record }, updateAgent: update, setAgentStatus: (_w, id, s) => update(_w, id, { status: s }), patchAgents: noop, upsertSwarm: (r) => Object.assign(record, r), markCompleted: noop, setChoiceRequests: noop, applyPlanEvents: (_w, events) => { for (const e of events) if (e.task) record.tasks = [...record.tasks.filter((t) => t.id !== e.task.id), e.task]; return events; } };
    const invoke = async (op, args) => { const call = async () => { const rec = { op, args }; f.nativeCalls.push(rec); const r = await raw(name, op, args); rec.result = r; f.nativeTrace.push(op); f.effects.push('native:' + op); return r; }; return f.intercept ? f.intercept(op, args, call) : call(); };
    const aExports = {}; vm.runInContext(adapterCode, vm.createContext({ exports: aExports, window: { spalestudio: { swarmWakeBudget: invoke } }, Promise, Object, Math, Date, Map, Symbol }));
    const budget = aExports.wakeBudget;
    const deps = {
      wakeBudget: budget, useSwarmStore: { getState: () => store }, useTerminalStore: { getState: () => ({ sessions: [{ id: 't1', runtimeProcessId: 'rt' }], removeSession: noop, removeStoppedSessions: noop }) }, useToastStore: { getState: () => ({ addToast: noop }) },
      ownsSwarmTerminal: () => true, terminalInstances: new Map(), terminalComposerHasDraft: () => false,
      createMenuTailKeeper: () => ({ tail: () => '', feed: noop, retire: noop, prune: noop, witnessed: () => true }), createWitnessProbe: () => ({ probe: async () => 'active' }), awaitingPermissionMenu: () => false,
      automaticSwarmDeliveryAllowed: () => f.allowed, automaticSwarmProgressAllowed: () => f.allowed, isRespawnOnMailEnabled: () => true,
      isPairRoster: () => false, OPERATOR_LABEL: '@operator', SYSTEM_LABEL: 'SYSTEM', swarmScopeId: () => 'sc',
      assignmentReaction: lifecycle.assignmentReaction, mayNudgeUnprompted: lifecycle.mayNudgeUnprompted, operatorStartsStandby: lifecycle.operatorStartsStandby,
      stopSwarmAgent: async () => true, swarmSkillNames: () => [],
      emitSwarmEvent: noop, pasteInstruction: async (_sid, _pid, text, opts) => { if (opts?.canWrite?.() === false) return 'skipped'; f.pastes.push(text); f.effects.push('paste'); return 'written'; },
      listDir: async () => [{ name: 'm.json', isDirectory: false }], joinPath: (...a) => a.join('/'), swarmPaths: (root, scope) => ({ inbox: root + '/' + scope + '/inbox', bin: root + '/bin', swarm: root + '/sw' }),
    };
    f.deps = deps;
    const exports = load(baseline ? oldCode : newCode, deps, { window: { spalestudio: { terminalClose: (s) => { f.closes.push(s); f.effects.push('close'); } } } });
    const ctl = new exports.SwarmController();
    ctl.continueMission = noop; ctl.postLifecycleLine = noop; ctl.recordPlanInMemory = noop; ctl.syncBoard = noop; ctl.cliGone = async () => false; ctl.monitor = { registerAgent: noop, unregisterAgent: noop, requestImmediateAudit: noop };
    ctl.resumeStaleAssignments = noop; ctl.launchAgents = async (...a) => { f.launches.push(a); f.effects.push('launch'); };
    ctl.taskWakeText = (_a, id) => 'task ' + id; ctl.reviewWakeText = (_a, id) => 'review ' + id;
    const wake = ctl.wakeAgent.bind(ctl); ctl.wakeAgent = (...a) => { const p = wake(...a); f.scheduled.push(p); return p; };
    Object.defineProperty(f, 'agent', { get: () => record.agents[0] });
    return Object.assign(f, { ctl, budget, record, store, invoke });
  }
  const settle = async (f) => { for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 3)); await Promise.all(f?.scheduled ?? []); } };
  const event = (id) => ({ id: 'e-' + id, type: 'task_created', actorLabel: 'Coordinator', task: { id, title: id, ownerAgentLabel: 'Builder 1', status: 'assigned', updatedAt: 200 } });

  const rejections = [];
  const EXPECTED_SPAWN_FAILURE = 'spawn failed (expected, MT): ';
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  const rejText = (e) => String((e && e.message) || e);

  let passed = 0, failed = 0;
  const check = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name, (e && e.message) || e); } };

  try {
    await check('1 stale admitted effect: held Reserve reply across Drop+restart is refused', async () => {
      const f = fixture('late1'); await f.budget.start('w', 'sc');
      const held = deferred(), release = deferred();
      f.intercept = async (op, args, call) => { const r = await call(); if (op === 'Reserve') { held.resolve(); await release.promise; } return r; };
      const oldWake = f.ctl.wakeAgent('w', f.agent, 'stale wake', true, 'task'); await held.promise;
      await f.budget.drop('w', 'sc'); await f.budget.start('w', 'sc'); release.resolve();
      const oldResult = await oldWake; await settle(f);
      assert.equal(oldResult, false, 'the stale admitted wake must be refused');
      assert.equal(f.pastes.length, 0, 'no terminal write for the stale owner');
      assert.equal((await f.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'the fresh budget stays wake=0');
    });

    await check('2 read-side init: cold first task writes once on BOTH controllers', async () => {
      const o = fixture('cold2old', true), n = fixture('cold2new');
      await o.ctl.onPlanEvents('w', [event('cold')]); await settle(o);
      await n.ctl.onPlanEvents('w', [event('cold')]); await settle(n);
      assert.equal(o.pastes.length, 1, 'pinned writes once');
      assert.equal(n.pastes.length, 1, 'current writes once (lazy-start on the read gate)');
      assert.ok(n.nativeTrace.length > 0, 'current established the native lifetime');
    });

    await check('3 post-await guard: permission off during mail Charge stops close+launch', async () => {
      const m = fixture('mail3'); m.agent.status = 'done'; await m.budget.start('w', 'sc');
      const mh = deferred(), mr = deferred();
      m.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { mh.resolve(); await mr.promise; } return r; };
      m.ctl.wakePolicy('w', { id: 'mail', type: 'message', fromAgentLabel: 'Other builder', toAgentLabel: 'Builder 1' }); await mh.promise;
      m.allowed = false; mr.resolve(); await settle(m);
      assert.equal(m.closes.length, 0, 'no terminalClose after permission revoked');
      assert.equal(m.launches.length, 0, 'no relaunch after permission revoked');
    });

    await check('4 lost task retry: denied Charge does not mark the task consumed', async () => {
      const q = fixture('mark4'); await q.budget.start('w', 'sc'); q.agent.status = 'done'; q.agent.sessionId = undefined;
      for (let i = 0; i < 2; i++) await q.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      const pending = await q.budget.reserveWake('w', 'sc', 'Builder 1'); assert.equal(pending.allowed, true);
      await q.ctl.onPlanEvents('w', [event('denied-task')]); await settle(q);
      assert.equal(q.launches.length, 0, 'the denied respawn does not launch');
      assert.equal(q.ctl.policyFor('w').respawnedForTask.has('denied-task'), false, 'the task is NOT marked consumed');
      await q.budget.cancel(pending.token);
      await q.ctl.onPlanEvents('w', [{ ...event('denied-task'), id: 'distinct-retry' }]); await settle(q);
      assert.equal(q.launches.length, 1, 'a fresh event launches once capacity returns');
    });

    await check('5 progress order: reset is applied before the task read on BOTH controllers', async () => {
      const o = fixture('prog5old', true); o.ctl.policyFor('w').wakeCountByLabel.set('builder 1', 3);
      o.ctl.resetPolicyFor('w', 'Builder 1'); await o.ctl.onPlanEvents('w', [event('after')]); await settle(o);
      assert.equal(o.pastes.length, 1, 'pinned writes once after the reset');
      const n = fixture('prog5new'); await n.budget.start('w', 'sc');
      for (let i = 0; i < 3; i++) await n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      n.ctl.resetPolicyFor('w', 'Builder 1');
      await n.ctl.onPlanEvents('w', [event('after')]); await settle(n);
      assert.equal(n.pastes.length, 1, 'current writes once: the reset is ordered before the read');
    });

    await check('6a commit idempotency: a failed-then-retried Commit counts exactly one wake', async () => {
      const c = fixture('commit6'); await c.budget.start('w', 'sc');
      const cr = await c.budget.reserveWake('w', 'sc', 'Builder 1'); let attempts = 0;
      c.intercept = async (op, args, call) => { if (op === 'Commit' && ++attempts === 1) throw Error('controlled failure before dispatch'); return call(); };
      await c.budget.commit(cr.token); await c.budget.commit(cr.token);
      assert.equal(attempts, 2, 'the retry re-sent the Commit on the same token');
      assert.equal((await c.budget.view('w', 'sc', 'Builder 1')).wake, 1, 'exactly one wake committed');
    });

    await check('6b unknown outcome: pending is retained; capacity is not refunded', async () => {
      const u = fixture('unknown6'); await u.budget.start('w', 'sc'); let submitted = 0;
      const launcherDeps = { processHasChildren: async () => true, createTerminalExecutionIntent: (kind, text, operatorPrefix) => ({ kind, text, operatorPrefix }), awaitTerminalExecutionIntent: async () => 'lease', cancelTerminalExecutionIntent: async () => {}, sessionHasOpenPrompt: () => false, emitTerminalInput: noop };
      const launcher = load(compile(source('src/renderer/lib/swarm/launcher.ts')), launcherDeps, { console: { warn: noop, log: noop }, setTimeout: (fn) => setImmediate(fn), clearTimeout: clearImmediate, window: { spalestudio: { terminalExecutionPaste: async () => true, terminalExecutionSubmit: async () => { submitted++; throw Error('lost response after recorded submit'); } } } });
      u.deps.pasteInstruction = launcher.pasteInstruction;
      for (let i = 0; i < 4; i++) await u.ctl.wakeAgent('w', u.agent, 'uncertain ' + i, true, 'task'); await settle(u);
      assert.equal(submitted, 3, 'only three submits: the 3 pendings fill the cap, the 4th is denied');
      const more = await u.budget.reserveWake('w', 'sc', 'Builder 1');
      assert.equal(more.allowed, false, 'capacity is NOT infinitely available: unknown outcomes kept their pending');
      assert.equal((await u.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'no unknown write was counted as committed');
    });

    await check('7 dual-controller matrix: wake-to-cap then suppress matches pinned effects', async () => {
      const o = fixture('mat7old', true), n = fixture('mat7new');
      for (let i = 0; i < 5; i++) {
        o.agent.status = 'idle'; o.agent.sessionId = 't1';
        n.agent.status = 'idle'; n.agent.sessionId = 't1';
        await o.ctl.onPlanEvents('w', [event('t' + i)]); await settle(o);
        await n.ctl.onPlanEvents('w', [event('t' + i)]); await settle(n);
      }
      assert.equal(o.pastes.length, 3, 'pinned nudges to the cap then suppresses');
      assert.equal(n.pastes.length, o.pastes.length, 'current matches the pinned effect trace exactly');
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).canWake, false, 'native cap reached');
    });

    await check('A delayed progress: the task read waits for the pending reset, event not lost', async () => {
      const n = fixture('progA'); await n.budget.start('w', 'sc');
      for (let i = 0; i < 3; i++) await n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      const ph = deferred(), pr = deferred();
      n.intercept = async (op, args, call) => { if (op === 'Progress' && args.label === 'builder 1') { ph.resolve(); await pr.promise; } return call(); };
      void n.ctl.resetPolicyFor('w', 'Builder 1'); await ph.promise;
      const planP = n.ctl.onPlanEvents('w', [event('after')]);
      await tick(); await tick();
      assert.equal(n.pastes.length, 0, 'the read WAITS for the pending reset (does not overtake and suppress)');
      pr.resolve(); await planP; await settle(n);
      assert.equal(n.pastes.length, 1, 'after the reset is applied, the task writes once — the event is NOT lost');
    });

    await check('B stale pre-charge: a mail Charge held across Drop+restart does not reach close/launch', async () => {
      const m = fixture('preB'); m.agent.status = 'done'; await m.budget.start('w', 'sc');
      const mh = deferred(), mr = deferred();
      m.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { mh.resolve(); await mr.promise; } return r; };
      m.ctl.wakePolicy('w', { id: 'mail', type: 'message', fromAgentLabel: 'Other builder', toAgentLabel: 'Builder 1' }); await mh.promise;
      await m.budget.drop('w', 'sc'); assert.equal(await m.budget.start('w', 'sc'), true); mr.resolve(); await settle(m);
      assert.equal(m.closes.length, 0, 'no terminalClose fired for the superseded lifetime');
      assert.equal(m.launches.length, 0, 'no relaunch fired for the superseded lifetime');
      assert.equal((await m.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'the fresh budget is untouched');
    });

    await check('C held flush: a held instruction across Drop+restart never reaches the terminal', async () => {
      const h = fixture('heldC'); await h.budget.start('w', 'sc');
      const hh = deferred(), hr = deferred();
      h.deps.createTerminalExecutionIntent = (kind, text, operatorPrefix) => ({ requestId: 'own-held', kind, text, operatorPrefix });
      h.deps.cancelTerminalExecutionIntent = async () => {};
      h.deps.tryTerminalExecutionIntent = async () => { hh.resolve(); await hr.promise; return { ok: true, lease: 'stub-only' }; };
      h.ctl.monitor.reportStatusBySession = noop;
      h.ctl.queueHeldPaste('w', 'a', 'held old instruction', undefined, false, undefined, 'task');
      const flushing = h.ctl.flushHeldPastes(); await hh.promise;
      await h.budget.drop('w', 'sc'); await h.budget.start('w', 'sc'); hr.resolve(); await flushing; await settle(h);
      assert.equal(h.pastes.length, 0, 'the held write is refused for the superseded lifetime');
      assert.equal((await h.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'the fresh budget is untouched');
    });

    const mail = { id: 'm', type: 'message', fromAgentLabel: 'Other builder', toAgentLabel: 'Builder 1' };
    const op = { id: 'm', type: 'message', fromAgentLabel: '@operator', toAgentLabel: 'Builder 1' };

    await check('M1 mail wake (idle): current effects equal pinned; current charges one native wake', async () => {
      const o = fixture('m1o', true), n = fixture('m1n'); await n.budget.start('w', 'sc');
      o.ctl.wakePolicy('w', mail); await settle(o); n.ctl.wakePolicy('w', mail); await settle(n);
      assert.equal(o.pastes.length, 1, 'pinned writes once');
      assert.deepEqual(n.pastes, o.pastes, 'current writes the same line(s) as pinned');
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1, 'current charges exactly one native wake');
    });

    await check('M2 mail respawn (done): current effects equal pinned; current charges respawn+wake', async () => {
      const o = fixture('m2o', true), n = fixture('m2n'); o.agent.status = 'done'; n.agent.status = 'done'; await n.budget.start('w', 'sc');
      o.ctl.wakePolicy('w', mail); await settle(o); n.ctl.wakePolicy('w', mail); await settle(n);
      assert.equal(o.launches.length, 1, 'pinned relaunches once');
      assert.equal(n.launches.length, o.launches.length, 'current relaunches the same as pinned');
      assert.deepEqual(n.closes, o.closes, 'current closes the same session(s) as pinned');
      const v = await n.budget.view('w', 'sc', 'Builder 1'); assert.equal(v.wake, 1); assert.equal(v.respawn, 1);
    });

    await check('M3 privileged (operator): both write once; current does NOT charge the budget', async () => {
      const o = fixture('m3o', true), n = fixture('m3n'); await n.budget.start('w', 'sc');
      o.ctl.wakePolicy('w', op); await settle(o); n.ctl.wakePolicy('w', op); await settle(n);
      assert.equal(o.pastes.length, 1); assert.equal(n.pastes.length, 1);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'privileged wake is exempt from the budget');
    });

    await check('M4 manual (automatic delivery off): both do nothing', async () => {
      const o = fixture('m4o', true), n = fixture('m4n'); o.allowed = false; n.allowed = false; await n.budget.start('w', 'sc');
      o.ctl.wakePolicy('w', mail); await settle(o); n.ctl.wakePolicy('w', mail); await settle(n);
      assert.equal(o.pastes.length, 0); assert.equal(n.pastes.length, 0);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0);
    });

    await check('M5 standby start (first task): both start; current charges nothing', async () => {
      const o = fixture('m5o', true), n = fixture('m5n');
      for (const f of [o, n]) { f.agent.status = 'standby'; f.agent.sessionId = undefined; }
      await n.budget.start('w', 'sc');
      await o.ctl.onPlanEvents('w', [event('s1')]); await settle(o); await n.ctl.onPlanEvents('w', [event('s1')]); await settle(n);
      assert.equal(o.launches.length, 1); assert.equal(n.launches.length, o.launches.length);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'standby start is exempt from the budget');
    });

    await check('M6 parked (mail): both relaunch via the parked path; current charges nothing', async () => {
      const o = fixture('m6o', true), n = fixture('m6n');
      for (const f of [o, n]) { f.agent.scheduling = 'parked'; f.agent.sessionId = undefined; }
      await n.budget.start('w', 'sc');
      o.ctl.wakePolicy('w', mail); await settle(o); n.ctl.wakePolicy('w', mail); await settle(n);
      assert.equal(o.launches.length, 1); assert.equal(n.launches.length, o.launches.length);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'the parked path bypasses the written-wake budget');
    });

    await check('R1 progress ordering: an OLDER delayed reset cannot erase a later charge', async () => {
      const n = fixture('r1n'); await n.budget.start('w', 'sc'); await n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      const h = deferred(), rel = deferred(); let first = true;
      n.intercept = async (op, args, call) => { if (op === 'Progress' && args.label === 'builder 1' && first) { first = false; h.resolve(); await rel.promise; } return call(); };
      const p1 = n.budget.progress('w', 'sc', 'Builder 1'); await h.promise;
      const p2 = n.budget.progress('w', 'sc', 'Builder 1');
      const charged = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      rel.resolve(); await Promise.all([p1, p2, charged]);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1, 'order P1->P2->Charge keeps the later charge (pinned final = 1)');
    });

    await check('R2 completion order: a confirmed write (Commit) is not reordered after Progress', async () => {
      const n = fixture('r2n'); await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred();
      n.intercept = async (op, args, call) => { if (op === 'Commit') { h.resolve(); await rel.promise; } return call(); };
      assert.equal(await n.ctl.wakeAgent('w', n.agent, 'confirmed write', true, 'task'), true);
      await h.promise;
      const prog = n.ctl.resetPolicyFor('w', 'Builder 1');
      rel.resolve(); await prog; await settle(n);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'Commit(1) then Progress(0) = final 0 (matches pinned)');
    });

    await check('R3 obsolete task: a cancel/reassign during the charge await stops mark+launch', async () => {
      const n = fixture('r3n'); n.agent.status = 'done'; n.agent.sessionId = undefined; await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred();
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { h.resolve(); await rel.promise; } return r; };
      const plan = n.ctl.onPlanEvents('w', [event('changed-task')]); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, status: 'cancelled', ownerAgentLabel: 'Other builder' }));
      rel.resolve(); await plan; await settle(n);
      assert.equal(n.launches.length, 0, 'no launch for the obsolete task');
      assert.equal(n.ctl.policyFor('w').respawnedForTask.has('changed-task'), false, 'the obsolete task is not marked respawned');
    });

    await check('R4 call order: charge then an immediate progress dispatch Charge BEFORE Progress', async () => {
      const o = fixture('r4o', true), n = fixture('r4n'); await n.budget.start('w', 'sc');
      const charged = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      const progressed = n.budget.progress('w', 'sc', 'Builder 1');
      await Promise.all([charged, progressed]);
      const nv = await n.budget.view('w', 'sc', 'Builder 1');
      o.ctl.policyFor('w').wakeCountByLabel.set('builder 1', 1); o.ctl.resetPolicyFor('w', 'Builder 1');
      const pinned = o.ctl.policyFor('w').wakeCountByLabel.get('builder 1') ?? 0;
      assert.equal(nv.wake, 0, 'Charge(1) then Progress(0) = 0');
      assert.equal(nv.wake, pinned, 'matches pinned (countWake then reset = 0)');
      const ci = n.nativeTrace.indexOf('Charge'), pi = n.nativeTrace.indexOf('Progress');
      assert.ok(ci >= 0 && pi >= 0 && ci < pi, 'native dispatch order is Charge BEFORE Progress: ' + n.nativeTrace.join(','));
    });

    await check('R5 queued progress across Drop: completes controlled (no TypeError / unhandled rejection)', async () => {
      const n = fixture('r5n'); await n.budget.start('w', 'sc');
      const held = deferred(), release = deferred();
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { held.resolve(); await release.promise; } return r; };
      const charged = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake'); await held.promise;
      const prog = n.budget.progress('w', 'sc', 'Builder 1').then(() => 'resolved', (e) => 'rejected:' + String(e));
      await n.budget.drop('w', 'sc');
      release.resolve(); await charged;
      assert.equal(await prog, 'resolved', 'the obsolete queued Progress completes WITHOUT touching the deleted slot or throwing');
      assert.equal(await n.budget.start('w', 'sc'), true, 'restart after the drop succeeds');
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'the restarted lifetime is fresh');
    });

    await check('R6 agent came alive: task respawn aborts if the done owner got a live session during the charge', async () => {
      const n = fixture('r6n'); n.agent.status = 'done'; n.agent.sessionId = undefined; await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred();
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { h.resolve(); await rel.promise; } return r; };
      const plan = n.ctl.onPlanEvents('w', [event('alive-task')]); await h.promise;
      n.record.agents = n.record.agents.map((x) => ({ ...x, status: 'running', sessionId: 'new-session', pid: 99 }));
      rel.resolve(); await plan; await settle(n);
      assert.equal(n.launches.length, 0, 'the now-live agent is not torn down and relaunched');
      assert.equal(n.agent.sessionId, 'new-session', 'its new live session is left intact');
      assert.equal(n.ctl.policyFor('w').respawnedForTask.has('alive-task'), false, 'the task is not marked respawned');
    });

    await check('R7 newly blocked stale task: resumeStaleAssignments aborts a respawn for a task blocked during the charge', async () => {
      const n = fixture('r7n'); n.agent.status = 'done'; n.agent.sessionId = undefined; delete n.ctl.resumeStaleAssignments;
      n.record.tasks = [{ id: 'blk', title: 'blk', ownerAgentLabel: 'Builder 1', status: 'assigned', updatedAt: 1 }];
      await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred();
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'Charge') { h.resolve(); await rel.promise; } return r; };
      const resume = n.ctl.resumeStaleAssignments('w'); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, status: 'blocked', updatedAt: 2 }));
      rel.resolve(); await resume; await settle(n);
      assert.equal(n.launches.length, 0, 'a blocked task is not respawned');
    });

    await check('R8 task nudge after Query: a cancelled/reassigned task is not nudged', async () => {
      const n = fixture('r8n'); await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred(); let hold = true;
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'Query' && hold) { hold = false; h.resolve(); await rel.promise; } return r; };
      const plan = n.ctl.onPlanEvents('w', [event('nudge-task')]); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, status: 'cancelled', ownerAgentLabel: 'Other builder' }));
      rel.resolve(); await plan; await settle(n);
      assert.equal(n.pastes.length, 0, 'no nudge for the cancelled/reassigned task');
    });


    for (const [op, scope2] of [['charge', 'sc'], ['reserveWake', 'sc'], ['view', 'sc'], ['charge', 'sc2']]) {
      await check(`Q1 queued ${op} across Drop+restart (${scope2 === 'sc' ? 'same scope' : 'other scope'}): bound to its lifetime, never dispatched on the replacement`, async () => {
        const n = fixture('q1-' + op + '-' + scope2); await n.budget.start('w', 'sc');
        const gen0 = n.nativeCalls.find((c) => c.op === 'New').result.generation;
        const h = deferred(), rel = deferred(); let first = true;
        n.intercept = async (o, args, call) => { const r = await call(); if (o === 'Charge' && first) { first = false; h.resolve(); await rel.promise; } return r; };
        try {
          const p1 = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake'); await h.promise;
          const queued = op === 'view' ? n.budget.view('w', 'sc', 'Builder 1') : op === 'reserveWake' ? n.budget.reserveWake('w', 'sc', 'Builder 1') : n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
          await n.budget.drop('w', 'sc'); assert.equal(await n.budget.start('w', scope2), true);
          const gen1 = n.nativeCalls.filter((c) => c.op === 'New').pop().result.generation;
          rel.resolve(); await p1; const out = await queued;
          if (op === 'view') { assert.equal(out.canWake, false, 'the stale read answers nothing'); assert.equal(n.budget.lifetimeLive('w', out.witness), false); }
          else { assert.equal(out.allowed, false, 'the stale queued op is refused'); assert.equal(n.budget.lifetimeLive('w', out.witness), false, 'its witness is not the live lifetime'); }
          const native = { charge: 'Charge', reserveWake: 'Reserve', view: 'Query' }[op];
          assert.deepEqual(n.nativeCalls.filter((c) => c.op === native && c.args.generation === gen1).length, 0, `no ${native} reached the replacement generation`);
          assert.equal((await n.budget.view('w', scope2, 'Builder 1')).wake, 0, 'the replacement lifetime is untouched (fresh wake 0)');
          assert.deepEqual(n.nativeCalls.filter((c) => c.op === 'Charge').map((c) => c.args.generation), [gen0], 'only the pre-drop Charge ever reached native');
        } finally { rel.resolve(); }
      });
    }

    await check('Q2 queued wakeAgent across Drop+restart: the old instruction never reaches the terminal', async () => {
      const n = fixture('q2'); await n.budget.start('w', 'sc');
      const h = deferred(), rel = deferred(), queued = deferred(); let first = true;
      n.intercept = async (o, args, call) => { const r = await call(); if (o === 'Charge' && first) { first = false; h.resolve(); await rel.promise; } return r; };
      try {
        const p1 = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake'); await h.promise;
        const reserve = n.budget.reserveWake.bind(n.budget); n.budget.reserveWake = (...a) => { const p = reserve(...a); queued.resolve(); return p; };
        const wake = n.ctl.wakeAgent('w', n.agent, 'OLD QUEUED INSTRUCTION', true, 'task'); await queued.promise;
        await n.budget.drop('w', 'sc'); await n.budget.start('w', 'sc'); rel.resolve(); await p1;
        assert.equal(await wake, false, 'the stale wake is refused'); await settle(n);
        assert.deepEqual(n.pastes, [], 'no terminal write');
        assert.equal(n.nativeCalls.filter((c) => c.op === 'Reserve').length, 0, 'no Reserve was dispatched at all');
        assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 0, 'fresh lifetime wake 0');
      } finally { rel.resolve(); }
    });

    await check('Q3 pending lifetime: charge then progress keep call order (Charge before Progress, wake 0 == pinned)', async () => {
      const n = fixture('q3'), o = fixture('q3o', true); const h = deferred(), rel = deferred();
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'New') { h.resolve(); await rel.promise; } return r; };
      try {
        const started = n.budget.start('w', 'sc'); await h.promise;
        const charged = n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake'); const progressed = n.budget.progress('w', 'sc', 'Builder 1');
        rel.resolve(); await Promise.all([started, charged, progressed]);
        const ops = n.nativeCalls.map((c) => c.op), ci = ops.indexOf('Charge'), pi = ops.indexOf('Progress');
        assert.ok(ci >= 0 && pi > ci, 'Charge is dispatched before Progress: ' + ops.join(','));
        o.ctl.countWake(o.ctl.policyFor('w'), 'Builder 1'); o.ctl.resetPolicyFor('w', 'Builder 1');
        const pinned = o.ctl.policyFor('w').wakeCountByLabel.get('builder 1') ?? 0;
        assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, pinned, 'current equals pinned'); assert.equal(pinned, 0);
      } finally { rel.resolve(); }
    });

    const reviewRoster = (reviewer) => [{ id: 'a', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'running', sessionId: 't1', pid: 42, swarmScopeId: 'sc', scheduling: 'admitted' },
      { id: 'r', workspaceId: 'w', label: 'Reviewer 1', role: 'reviewer', agentType: 'claude', swarmScopeId: 'sc', scheduling: 'admitted', ...reviewer }];
    const twoTerminals = (f) => { f.deps.useTerminalStore = { getState: () => ({ sessions: [{ id: 't1', runtimeProcessId: 'rt' }, { id: 't2', runtimeProcessId: 'rt2' }], removeSession: noop }) }; };
    const holdOnce = (f, pred) => { const h = deferred(), rel = deferred(); let hold = true; f.intercept = async (op, args, call) => { const r = await call(); if (hold && pred(op, args)) { hold = false; h.resolve(); await rel.promise; } return r; }; return { h, rel }; };

    await check('G1 review cancelled during the reviewer Query: no review nudge', async () => {
      const n = fixture('g1', false, reviewRoster({ status: 'idle', sessionId: 't2', pid: 7 })); twoTerminals(n); await n.budget.start('w', 'sc');
      const { h, rel } = holdOnce(n, (op, a) => op === 'Query' && a.label === 'reviewer 1');
      const ev = { id: 'g1', type: 'task_updated', actorLabel: 'Coordinator', task: { id: 'rv', title: 'rv', ownerAgentLabel: 'Builder 1', status: 'review', updatedAt: 200 } };
      const p = n.ctl.onPlanEvents('w', [ev]); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, status: 'cancelled', updatedAt: 201 })); rel.resolve(); await p; await settle(n);
      assert.deepEqual(n.pastes, [], 'a task no longer at review is not nudged');
      assert.equal((await n.budget.view('w', 'sc', 'Reviewer 1')).wake, 0, 'nothing charged');
    });

    await check('G2 standby stale assignment cancelled+reassigned during Query: no mark, no launch', async () => {
      const n = fixture('g2'); n.agent.status = 'standby'; n.agent.sessionId = undefined; delete n.ctl.resumeStaleAssignments;
      n.record.tasks = [event('standby-task').task]; await n.budget.start('w', 'sc');
      const { h, rel } = holdOnce(n, (op) => op === 'Query');
      const p = n.ctl.resumeStaleAssignments('w'); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, status: 'cancelled', ownerAgentLabel: 'Other builder', updatedAt: 201 })); rel.resolve(); await p; await settle(n);
      assert.equal(n.launches.length, 0, 'no standby launch for a cancelled/reassigned task');
      assert.equal(n.ctl.policyFor('w').respawnedForTask.has('standby-task'), false, 'the task is not marked');
    });

    await check('G3 reviewer role changed to builder during the respawn Charge: no review launch', async () => {
      const n = fixture('g3', false, reviewRoster({ status: 'done', sessionId: undefined })); await n.budget.start('w', 'sc');
      const { h, rel } = holdOnce(n, (op, a) => op === 'Charge' && a.label === 'reviewer 1');
      const ev = { id: 'g3', type: 'task_updated', actorLabel: 'Coordinator', task: { id: 'rv-role', title: 'rv-role', ownerAgentLabel: 'Builder 1', status: 'review', updatedAt: 200 } };
      const p = n.ctl.onPlanEvents('w', [ev]); await h.promise;
      n.record.agents = n.record.agents.map((a) => (a.id === 'r' ? { ...a, role: 'builder' } : a)); rel.resolve(); await p; await settle(n);
      assert.equal(n.launches.length, 0, 'a former reviewer is not respawned for review');
    });

    await check('G4 obsolete catch-up Query after Drop+restart: no suppression, nudge kept; the next report wakes once', async () => {
      const n = fixture('g4'); n.agent.currentTaskId = 'ct'; n.deps.hasNudge = async () => true; n.deps.clearNudge = async () => { n.cleared++; };
      await n.budget.start('w', 'sc'); for (let i = 0; i < 3; i++) await n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake');
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).canWake, false, 'precondition: the old lifetime is at its cap');
      const { h, rel } = holdOnce(n, (op) => op === 'Query');
      n.ctl.onMonitorStatus('w', 'a', 'idle'); await h.promise;
      await n.budget.drop('w', 'sc'); await n.budget.start('w', 'sc'); rel.resolve(); await settle(n);
      assert.equal(n.cleared, 0, 'the nudge is not cleared on a stale answer');
      assert.doesNotMatch(String(n.agent.activityText ?? ''), /suppressed/i, 'the new lifetime agent is not suppressed');
      assert.equal(n.pastes.length, 0, 'nothing written on the stale answer');
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).canWake, true, 'the fresh lifetime can wake');
      n.ctl.onMonitorStatus('w', 'a', 'idle'); await settle(n);
      assert.equal(n.pastes.length, 1, 'the next idle report wakes once on the live lifetime'); assert.equal(n.cleared, 1, 'and clears the nudge after the confirmed wake');
    });

    await check('G5 task revised during Query: the nudge uses the CURRENT revision; unchanged == pinned', async () => {
      const titled = (f) => { f.ctl.taskWakeText = (_a, id, title) => 'task ' + id + ' TITLE ' + title; };
      const n = fixture('g5'); titled(n); await n.budget.start('w', 'sc');
      const { h, rel } = holdOnce(n, (op) => op === 'Query');
      const ev = { ...event('same'), task: { ...event('same').task, title: 'OLD' } };
      const p = n.ctl.onPlanEvents('w', [ev]); await h.promise;
      n.record.tasks = n.record.tasks.map((t) => ({ ...t, title: 'NEW', updatedAt: 201 })); rel.resolve(); await p; await settle(n);
      assert.deepEqual(n.pastes, ['task same TITLE NEW'], 'the current revision is sent, never the stale one');
      const o = fixture('g5o', true), c = fixture('g5c'); titled(o); titled(c); await c.budget.start('w', 'sc');
      await o.ctl.onPlanEvents('w', [ev]); await settle(o); await c.ctl.onPlanEvents('w', [ev]); await settle(c);
      assert.deepEqual(c.pastes, o.pastes, 'unchanged revision: identical to pinned'); assert.deepEqual(o.pastes, ['task same TITLE OLD']);
    });

    await check('L1 detach -> reengage while the Drop receipt is pending: New waits for it, presents its revision, lifetime live', async () => {
      const n = fixture('l1'); n.agent.sessionId = undefined; await n.budget.start('w', 'sc');
      n.record.historyCold = true; n.deps.useTerminalStore = { getState: () => ({ sessions: [], removeSession: noop, removeStoppedSessions: noop }) };
      const { h, rel } = holdOnce(n, (op) => op === 'Drop');
      try {
        await n.ctl.stopAll('w', { mode: 'hard', reason: 'suspend', preserveProgress: true }); await h.promise;
        const before = n.nativeCalls.length;
        n.record.historyCold = false; n.record.status = 'idle';
        await n.ctl.reengage('w', ['a'], { newWork: true });
        await n.budget.drop('w', 'sc');
        await n.ctl.reengage('w', ['a'], { newWork: true });
        for (let i = 0; i < 5; i++) await tick();
        assert.equal(n.nativeCalls.slice(before).filter((c) => c.op === 'New').length, 0, 'no New is sent while the Drop receipt is pending');
      } finally { rel.resolve(); }
      const live = await n.budget.view('w', 'sc', 'Builder 1');
      const drop = n.nativeCalls.find((c) => c.op === 'Drop'), news = n.nativeCalls.filter((c) => c.op === 'New').slice(1);
      assert.equal(news.length, 1, 'exactly one restart New (the superseded one sent nothing): ' + JSON.stringify(news.map((x) => x.result)));
      assert.equal(news[0].args.generation, drop.result.revision, 'the New presents the Drop receipt revision');
      assert.equal(news[0].result.ok, true, 'the restart New is accepted (no stale_generation)');
      assert.equal(live.canWake, true, 'the restarted lifetime is live'); assert.equal(n.budget.lifetimeLive('w', live.witness), true);
      assert.equal(n.launches.length, 2, 'both reengages launched (launch is not budget-gated)');
    });

    await check('L2 restart while the previous New is in flight: no race, presents the orphan receipt revision, lifetime live', async () => {
      const n = fixture('l2'); const h = deferred(), rel = deferred(); let first = true;
      n.intercept = async (op, args, call) => { const r = await call(); if (op === 'New' && first) { first = false; h.resolve(); await rel.promise; } return r; };
      let s1, s2;
      try {
        s1 = n.budget.start('w', 'sc'); await h.promise;
        s2 = n.budget.start('w', 'sc');
        for (let i = 0; i < 5; i++) await tick();
        assert.equal(n.nativeCalls.filter((c) => c.op === 'New').length, 1, 'the restart does not race the in-flight New');
      } finally { rel.resolve(); }
      assert.equal(await s1, false, 'the superseded start is discarded'); assert.equal(await s2, true, 'the restart becomes live');
      const news = n.nativeCalls.filter((c) => c.op === 'New'), drop = n.nativeCalls.find((c) => c.op === 'Drop');
      assert.ok(drop && drop.args.generation === news[0].result.generation, 'the superseded New\'s orphan handle is reconcile-dropped');
      assert.equal(news[1].args.generation, drop.result.revision, 'the restart presents the orphan Drop receipt revision');
      assert.equal(news[1].result.ok, true, 'no stale_generation');
      const v = await n.budget.view('w', 'sc', 'Builder 1'); assert.equal(v.canWake, true); assert.equal(n.budget.lifetimeLive('w', v.witness), true);

      const m = fixture('l2c'); m.agent.sessionId = undefined; m.record.status = 'idle';
      m.deps.useTerminalStore = { getState: () => ({ sessions: [], removeSession: noop, removeStoppedSessions: noop }) };
      const hm = deferred(), rm = deferred(); let firstM = true;
      m.intercept = async (op, args, call) => { const r = await call(); if (op === 'New' && firstM) { firstM = false; hm.resolve(); await rm.promise; } return r; };
      try {
        await m.ctl.reengage('w', ['a'], { newWork: true }); await hm.promise;
        await m.ctl.reengage('w', ['a'], { newWork: true });
      } finally { rm.resolve(); }
      await settle(m);
      assert.ok(m.nativeCalls.filter((c) => c.op === 'New').slice(1).every((c) => c.result?.ok === true), 'the second reengage\'s New is accepted');
      assert.equal((await m.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake')).allowed, true, 'two back-to-back reengages leave a live lifetime');
    });

    await check('MT task respawn: REAL respawnForTask — charge precedes launch, target/why correct, NOT refunded on a failed spawn', async () => {
      const o = fixture('mto', true), n = fixture('mtn');
      for (const f of [o, n]) { Object.assign(f.deps, realPrompts); f.agent.status = 'done'; f.agent.sessionId = undefined; f.ctl.launchAgents = async (...a) => { f.launches.push(a); f.effects.push('launch'); throw new Error(EXPECTED_SPAWN_FAILURE + f.name); }; }
      await n.budget.start('w', 'sc');
      await o.ctl.onPlanEvents('w', [event('tr')]); await settle(o);
      await n.ctl.onPlanEvents('w', [event('tr')]); await settle(n);
      assert.equal(o.launches.length, 1); assert.equal(n.launches.length, o.launches.length, 'current launches once like pinned');
      assert.deepEqual(Array.from(n.launches[0][1]), ['a'], 'the launch targets exactly the task owner');
      assert.equal(n.launches[0][2]?.automaticWhy, 'task', 'the launch is a task respawn');
      const [nOpts, oOpts] = [n.launches[0][2], o.launches[0][2]];
      assert.equal(typeof nOpts.catchUp, 'string'); assert.ok(nOpts.catchUp.includes('tr') && nOpts.catchUp.length > 100, 'a real catch-up nudge for task tr');
      assert.equal(nOpts.catchUp, oOpts.catchUp, 'catch-up payload equals pinned'); assert.equal(nOpts.spawningText, oOpts.spawningText, 'spawning text equals pinned');
      const nPrompt = nOpts.promptFor({ ...n.agent }), oPrompt = oOpts.promptFor({ ...o.agent });
      assert.ok(typeof nPrompt === 'string' && nPrompt.includes('Builder 1') && nPrompt.includes('tr'), 'promptFor builds the task brief');
      assert.equal(nPrompt, oPrompt, 'executed promptFor payload equals pinned');
      const ci = n.effects.indexOf('native:Charge'), li = n.effects.indexOf('launch');
      assert.ok(ci >= 0 && li >= 0 && ci < li, 'the native Charge is dispatched BEFORE the launch: ' + n.effects.join(','));
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1, 'pre-charge NOT refunded on the failed spawn');
      assert.equal(o.ctl.policyFor('w').wakeCountByLabel.get('builder 1'), 1, 'pinned countWake also not refunded');
    });

    await check('MH held flush (success): current effects equal pinned; current charges one wake', async () => {
      const o = fixture('mho', true), n = fixture('mhn'); await n.budget.start('w', 'sc');
      for (const f of [o, n]) { f.deps.createTerminalExecutionIntent = (k, t, op2) => ({ requestId: 'r', kind: k, text: t, operatorPrefix: op2 }); f.deps.cancelTerminalExecutionIntent = async () => {}; f.deps.tryTerminalExecutionIntent = async () => ({ ok: true, lease: 'L' }); f.ctl.monitor.reportStatusBySession = noop; }
      o.ctl.queueHeldPaste('w', 'a', 'held line', undefined, false, undefined, 'task'); await o.ctl.flushHeldPastes(); await settle(o);
      n.ctl.queueHeldPaste('w', 'a', 'held line', undefined, false, undefined, 'task'); await n.ctl.flushHeldPastes(); await settle(n);
      assert.deepEqual(n.pastes, o.pastes); assert.equal(o.pastes.length, 1);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1);
    });

    await check('MS resumeStaleAssignments (REAL, not noop): current matches pinned', async () => {
      const o = fixture('mso', true), n = fixture('msn');
      for (const f of [o, n]) { f.agent.status = 'done'; f.agent.sessionId = undefined; delete f.ctl.resumeStaleAssignments; f.record.tasks = [{ id: 'st', title: 'st', ownerAgentLabel: 'Builder 1', status: 'assigned', updatedAt: 1 }]; }
      await n.budget.start('w', 'sc');
      await o.ctl.resumeStaleAssignments('w'); await settle(o);
      await n.ctl.resumeStaleAssignments('w'); await settle(n);
      assert.equal(o.launches.length, 1); assert.equal(n.launches.length, o.launches.length);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1);
    });

    await check('MR reviewer nudge (2-agent): current matches pinned; current charges one wake', async () => {
      const roster = () => [{ id: 'a', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'done', sessionId: undefined, swarmScopeId: 'sc' }, { id: 'r', workspaceId: 'w', label: 'Reviewer 1', role: 'reviewer', agentType: 'claude', status: 'idle', sessionId: 't2', pid: 7, swarmScopeId: 'sc', scheduling: 'admitted' }];
      const o = fixture('mro', true, roster()), n = fixture('mrn', false, roster());
      for (const f of [o, n]) f.deps.useTerminalStore = { getState: () => ({ sessions: [{ id: 't1', runtimeProcessId: 'rt' }, { id: 't2', runtimeProcessId: 'rt2' }], removeSession: noop }) };
      await n.budget.start('w', 'sc');
      const rev = { id: 'e-rv', type: 'task_updated', actorLabel: 'Coordinator', task: { id: 'rv', title: 'rv', ownerAgentLabel: 'Builder 1', status: 'review', updatedAt: 200 } };
      await o.ctl.onPlanEvents('w', [rev]); await settle(o);
      await n.ctl.onPlanEvents('w', [rev]); await settle(n);
      assert.equal(o.pastes.length, 1, 'pinned nudges the reviewer once'); assert.deepEqual(n.pastes, o.pastes);
      assert.equal((await n.budget.view('w', 'sc', 'Reviewer 1')).wake, 1);
    });

    await check('MK catch-up (onMonitorStatus): current matches pinned; charges one wake AND clears the nudge', async () => {
      const o = fixture('mko', true), n = fixture('mkn'); await n.budget.start('w', 'sc');
      for (const f of [o, n]) { f.agent.currentTaskId = 'ct'; f.deps.hasNudge = async () => true; f.deps.clearNudge = async () => { f.cleared++; }; }
      o.ctl.onMonitorStatus('w', 'a', 'idle'); await settle(o);
      n.ctl.onMonitorStatus('w', 'a', 'idle'); await settle(n);
      assert.equal(o.pastes.length, 1, 'pinned catch-up nudges once'); assert.deepEqual(n.pastes, o.pastes);
      assert.equal((await n.budget.view('w', 'sc', 'Builder 1')).wake, 1);
      assert.equal(n.cleared, 1, 'current clears the nudge after the confirmed catch-up wake'); assert.equal(n.cleared, o.cleared, 'nudge clearing matches pinned');
    });

    await check('MRR reviewer respawn (done, no session): REAL respawnReviewer launches once; matches pinned; charges one wake', async () => {
      const roster = () => [{ id: 'a', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'running', sessionId: 't1', pid: 5, swarmScopeId: 'sc' }, { id: 'r', workspaceId: 'w', label: 'Reviewer 1', role: 'reviewer', agentType: 'claude', status: 'done', sessionId: undefined, swarmScopeId: 'sc' }];
      const o = fixture('mrro', true, roster()), n = fixture('mrrn', false, roster());
      for (const f of [o, n]) Object.assign(f.deps, realPrompts);
      await n.budget.start('w', 'sc');
      const rev = { id: 'e-rvr', type: 'task_updated', actorLabel: 'Coordinator', task: { id: 'rvr', title: 'rvr', ownerAgentLabel: 'Builder 1', status: 'review', updatedAt: 200 } };
      await o.ctl.onPlanEvents('w', [rev]); await settle(o);
      await n.ctl.onPlanEvents('w', [rev]); await settle(n);
      assert.equal(o.launches.length, 1, 'pinned respawns the reviewer once'); assert.equal(n.launches.length, o.launches.length);
      assert.deepEqual(Array.from(n.launches[0][1]), ['r'], 'the launch targets the reviewer');
      assert.equal(n.launches[0][2]?.automaticWhy, 'review', 'the launch is a review respawn');
      const [nOpts, oOpts] = [n.launches[0][2], o.launches[0][2]];
      assert.ok(typeof nOpts.catchUp === 'string' && nOpts.catchUp.includes('rvr') && nOpts.catchUp.includes('waiting for review'), 'a real review catch-up for task rvr');
      const pinnedSentence = /your session was reopened because task (.+?) reached review\. Run `sp-swarm task list` to see every task in review, review each against its acceptance criteria, and follow your review workflow\. Do not redo completed reviews\./;
      const reworded = oOpts.catchUp.replace(pinnedSentence, 'you are back because task $1 is waiting for review. `sp-swarm task list` shows what is waiting. Check each one against its acceptance criteria the way your role says to, and skip whatever you have already reviewed.');
      assert.notEqual(reworded, oOpts.catchUp, 'the pinned payload carries the sentence that was reworded');
      assert.equal(nOpts.catchUp, reworded, 'review catch-up payload equals pinned apart from the reworded sentence');
      const reviewer = (f) => ({ ...f.record.agents.find((a) => a.id === 'r') });
      const nPrompt = nOpts.promptFor(reviewer(n)), oPrompt = oOpts.promptFor(reviewer(o));
      assert.ok(typeof nPrompt === 'string' && nPrompt.includes('Reviewer 1'), 'promptFor builds the reviewer brief');
      const hole = nPrompt.indexOf('undefined');
      assert.equal(hole, -1, 'the executed brief has no undefined hole: …' + nPrompt.slice(Math.max(0, hole - 120), hole + 40) + '…');
      assert.equal(nPrompt, oPrompt, 'executed promptFor payload equals pinned');
      const ci = n.effects.indexOf('native:Charge'), li = n.effects.indexOf('launch');
      assert.ok(ci >= 0 && li >= 0 && ci < li, 'the native Charge precedes the reviewer launch: ' + n.effects.join(','));
      assert.equal((await n.budget.view('w', 'sc', 'Reviewer 1')).wake, 1, 'the reviewer respawn charged one native wake');
    });

    await check('MC coordinator return (REAL retireDeadCli): current matches pinned; current charges one wake', async () => {
      const coord = () => [{ id: 'a', workspaceId: 'w', label: 'Coordinator 1', role: 'coordinator', agentType: 'claude', status: 'idle', sessionId: undefined, swarmScopeId: 'sc' }];
      const o = fixture('mco', true, coord()), n = fixture('mcn', false, coord());
      for (const f of [o, n]) { f.deps.useTerminalStore = { getState: () => ({ sessions: [], removeSession: noop, removeStoppedSessions: noop }) }; delete f.ctl.resumeStaleAssignments; }
      await n.budget.start('w', 'sc');
      await o.ctl.retireDeadCli('w', o.record.agents[0]); await settle(o);
      await n.ctl.retireDeadCli('w', n.record.agents[0]); await settle(n);
      assert.equal(o.launches.length, 1, 'pinned brings the coordinator back once'); assert.equal(n.launches.length, o.launches.length, 'current matches pinned');
      assert.deepEqual(Array.from(n.launches[0][1]), ['a'], 'the relaunch targets the coordinator');
      assert.equal((await n.budget.view('w', 'sc', 'Coordinator 1')).wake, 1, 'the coordinator return charged one native wake');
    });

    await check('ML lifecycle via REAL controller paths: launch, detach, immediate reengage (no sleep), halt, replace+destroy, reload', async () => {
      const n = fixture('mln'), st = n.store;
      st.swarms = {};
      const patchAgent = (id, p) => { const s = st.swarms.w; if (s) st.swarms.w = { ...s, agents: s.agents.map((a) => (a.id === id ? { ...a, ...p } : a)) }; };
      Object.assign(st, {
        upsertSwarm: (r) => { st.swarms[r.workspaceId] = { ...(st.swarms[r.workspaceId] ?? {}), ...r }; },
        updateAgent: (_w, id, p) => patchAgent(id, p), setAgentStatus: (_w, id, s) => patchAgent(id, { status: s }),
        openSaved: noop, destroySwarm: async (w) => { delete st.swarms[w]; }, ensureHistoryLoaded: async () => true,
      });
      Object.assign(n.deps, { newAgentId: () => 'a', newPaneId: () => 'p1', basename: () => 'scratch', newMailSecret: () => 'secret', initialWorkers: (x) => x, recordBoardUse: async () => {}, teardownSwarmMailbox: async () => {}, saveSwarm: async () => {},
        useTerminalStore: { getState: () => ({ sessions: [], removeSession: noop, removeStoppedSessions: noop }) } });
      n.ctl.ensureBoard = async () => undefined; n.ctl.keepMemoryNow = async () => {}; n.ctl.ensurePlanWatcher = noop; n.ctl.ensureWatchers = noop;
      const req = { name: 'S', rootPath: 'D:/scratch', goal: 'g', agents: [{ role: 'builder', label: 'Builder 1', agentType: 'claude' }] };
      const charge = async () => (await n.budget.charge('w', 'sc', 'Builder 1', 'respawn-wake')).allowed;
      await n.ctl.createSwarm('w', req);
      assert.ok(st.swarms.w && n.launches.length === 1, 'createSwarm created the record and launched');
      assert.equal(await charge(), true, 'the launched lifetime admits a charge');
      st.swarms.w = { ...st.swarms.w, historyCold: true };
      await n.ctl.stopAll('w', { mode: 'hard', reason: 'suspend', preserveProgress: true });
      assert.equal(await charge(), false, 'the detached lifetime denies (no auto-revive)');
      st.swarms.w = { ...st.swarms.w, historyCold: false, status: 'idle' };
      await n.ctl.reengage('w', ['a'], { newWork: true });
      assert.equal(await charge(), true, 'the restarted lifetime admits again');
      assert.ok(n.nativeCalls.filter((c) => c.op === 'New').every((c) => c.result?.ok === true), 'no New was refused as stale');
      await n.ctl.stopAll('w', { mode: 'hard', reason: 'stop', haltWorkspace: true });
      assert.equal(n.ctl.halted.has('w'), true, 'the workspace is halted');
      assert.equal(await charge(), false, 'the halted lifetime denies');
      await n.ctl.createSwarm('w', req);
      assert.equal(n.ctl.halted.has('w'), false, 'the new swarm is not halted');
      assert.equal(await charge(), true, 'the replacement swarm\'s lifetime admits');
      await n.ctl.destroySwarm('w');
      assert.equal(st.swarms.w, undefined, 'destroySwarm removed the swarm');
      assert.equal(await charge(), false, 'the destroyed swarm\'s lifetime denies');
      assert.ok(n.nativeCalls.filter((c) => c.op === 'New').every((c) => c.result?.ok === true), 'every New across the matrix was accepted');
      await raw('mln', 'ResetWindow', {});
      const a2 = {}; vm.runInContext(adapterCode, vm.createContext({ exports: a2, window: { spalestudio: { swarmWakeBudget: n.invoke } }, Promise, Object, Math, Date, Map, Symbol }));
      const budget2 = a2.wakeBudget;
      assert.equal(await budget2.start('w', 'sc'), true, 'the reloaded module starts a fresh lifetime over the reset window');
      assert.equal((await budget2.view('w', 'sc', 'Builder 1')).wake, 0, 'the reloaded lifetime starts fresh');
    });

    await new Promise((r) => setTimeout(r, 25));
    await check('Z unhandled rejections are EXACTLY MT\'s two tagged spawn failures (pinned + current); nothing else, even with the same text', async () => {
      const expected = [EXPECTED_SPAWN_FAILURE + 'mto', EXPECTED_SPAWN_FAILURE + 'mtn'];
      const seen = rejections.map(rejText);
      assert.deepEqual([...seen].sort(), [...expected].sort(), 'unhandled rejections: ' + JSON.stringify(seen));
    });
  } finally {
    process.off('unhandledRejection', onRejection);
    child.stdin.end(); const timer = setTimeout(() => child.kill(), 1000); await closed; clearTimeout(timer); rl.close(); cleanup();
  }
  console.log(`\n${passed} passed; ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { cleanup(); console.error(e.stack || e); process.exitCode = 1; });
