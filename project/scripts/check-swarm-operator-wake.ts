import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { assignmentReaction } from '../src/renderer/lib/swarm/lifecycle';
import { canRetireCheckpoint, parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';
import { terminalComposerHasDraft } from '../src/renderer/lib/agent-session-input';

const source = readFileSync(process.env.SWARM_WAKE_CONTROLLER_SOURCE || new URL('../src/renderer/lib/swarm/controller.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source.slice(0, source.indexOf('export const swarmController ='))
  .replace('class SwarmController {', 'export class SwarmController {'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const noop = () => undefined;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function makeBudgetStub() {
  const MAXW = 3, MAXR = 2, th = { maxWakes: MAXW, maxRespawns: MAXR };
  const wake = new Map<string, number>(), respawn = new Map<string, number>(), pend = new Map<string, number>();
  const resv = new Map<string, string>();
  let seq = 0;
  const K = (ws: string, l: string) => ws + '|' + l.trim().toLocaleLowerCase();
  const W = { generation: 1, intent: 1 };
  return {
    start: async () => true, drop: async () => {}, forget: () => {},
    lifetimeLive: (_ws: string, w: { generation: number; intent: number } | undefined) => !!w && w.generation === W.generation && w.intent === W.intent,
    reserveWake: async (ws: string, _s: string, l: string) => {
      const k = K(ws, l); if ((wake.get(k) ?? 0) + (pend.get(k) ?? 0) >= MAXW) return { allowed: false, phase: 'denied', thresholds: th, witness: W };
      pend.set(k, (pend.get(k) ?? 0) + 1); const t = 't' + (++seq); resv.set(t, k); return { allowed: true, phase: 'pending', token: t, thresholds: th, witness: W };
    },
    commit: async (t: string) => { const k = resv.get(t); if (!k) return; resv.delete(t); pend.set(k, Math.max(0, (pend.get(k) ?? 0) - 1)); wake.set(k, (wake.get(k) ?? 0) + 1); },
    cancel: async (t: string) => { const k = resv.get(t); if (!k) return; resv.delete(t); pend.set(k, Math.max(0, (pend.get(k) ?? 0) - 1)); },
    charge: async (ws: string, _s: string, l: string, reason: string) => {
      const k = K(ws, l), w = (wake.get(k) ?? 0) + (pend.get(k) ?? 0);
      if (reason === 'respawn-mail') { if ((respawn.get(k) ?? 0) >= MAXR || w >= MAXW) return { allowed: false, thresholds: th, witness: W }; respawn.set(k, (respawn.get(k) ?? 0) + 1); wake.set(k, (wake.get(k) ?? 0) + 1); return { allowed: true, thresholds: th, witness: W }; }
      if (w >= MAXW) return { allowed: false, thresholds: th, witness: W }; wake.set(k, (wake.get(k) ?? 0) + 1); return { allowed: true, thresholds: th, witness: W };
    },
    progress: async (ws: string, _s: string, l: string) => { const k = K(ws, l); wake.set(k, 0); respawn.set(k, 0); },
    view: async (ws: string, _s: string, l: string) => { const k = K(ws, l), w = wake.get(k) ?? 0, r = respawn.get(k) ?? 0; return { wake: w, respawn: r, canWake: w < MAXW, canRespawnMail: r < MAXR && w < MAXW, witness: W }; },
    snapshot: async () => ({ thresholds: th, byLabel: {} }),
    suppressedText: async (_ws: string, _s: string, kind: string) => kind === 'respawn' ? `Studio stopped restarting it: ${MAXR} restarts, no progress` : `Studio stopped waking it: ${MAXW} nudges, no progress`,
    tokenLive: (t: string | undefined) => !!t && resv.has(t),
    __wake: (ws: string, l: string) => wake.get(K(ws, l)) ?? 0,
    __set: (ws: string, l: string, n: number) => { wake.set(K(ws, l), n); },
  };
}

function fixture(role = 'builder') {
  let record: any = {
    workspaceId: 'w', projectId: 'p', rootPath: 'D:/scratch', status: 'active', messages: [], tasks: [], goals: [],
    agents: [{ id: 'a', workspaceId: 'w', label: 'Builder 1', role, agentType: 'codex', status: 'idle',
      sessionId: 't1', pid: 42, scheduling: 'parked', resourceNonce: 'abcdefghijklmnop', cooperativeHandoff: true }],
  };
  let suspended = true, slot = true, menu = false, runtime = 'original', probes = 0, acquisitions = 0, hidden = false;
  let onAcquire: (() => void) | undefined;
  let parkGate: (() => Promise<void>) | undefined;
  const pastes: string[] = [], launches: any[] = [], lines: string[] = [], delivery: any[] = [], mails: any[] = [];
  const terminalInstances = new Map();
  const update = (_w: string, id: string, patch: object) => {
    record = { ...record, agents: record.agents.map((a: any) => a.id === id ? { ...a, ...patch } : a) };
  };
  const state = {
    get swarms() { return { w: record }; }, updateAgent: update,
    setAgentStatus: (w: string, id: string, status: string) => update(w, id, { status }),
    addMessage: async () => true, setMessageDelivery: (_w: string, _id: string, value: any) => delivery.push(value),
    applyPlanEvents: (_w: string, events: any[]) => {
      for (const e of events) if (e.task) record.tasks = [...record.tasks.filter((t: any) => t.id !== e.task.id), e.task];
      return events;
    },
  };
  const budget = makeBudgetStub();
  const deps: Record<string, any> = {
    wakeBudget: budget,
    useSwarmStore: { getState: () => state },
    useTerminalStore: { getState: () => ({ sessions: [{ id: 't1', runtimeProcessId: runtime }] }) },
    useSubagentStore: { getState: () => ({ byParent: {} }) },
    useToastStore: { getState: () => ({ addToast: noop }) },
    ownsSwarmTerminal: () => true,
    resolveOperatorAddress: () => ({ kind: 'roster', labels: ['Builder 1'] }),
    terminalInstances, terminalComposerHasDraft, hookInjectsInbox: (type: string) => type === 'claude', createMenuTailKeeper: () => ({ tail: noop }),
    automaticSwarmDeliveryAllowed: () => true, automaticSwarmProgressAllowed: () => true, loadSwarmPermissions: async () => {},
    createWitnessProbe: () => ({ probe: async () => { probes++; return suspended || hidden ? 'silent' : 'active'; } }),
    awaitingPermissionMenu: () => menu, assignmentReaction, canRetireCheckpoint, parseYieldBody,
    isPairRoster: () => false, OPERATOR_LABEL: '@operator', SYSTEM_LABEL: 'SYSTEM',
    sendSwarmMail: async (mail: any) => { mails.push(mail); return 'message'; }, saveSwarm: async () => {},
    createTerminalExecutionIntent:(kind,text,operatorPrefix)=>({requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},
    tryTerminalExecutionIntent: async () => {
      acquisitions++;
      onAcquire?.();
      if (!slot) return { ok: false, queued: true, reason: 'Another agent owns the execution slot' };
      suspended = false;
      return { ok: true };
    },
    parkTerminalExecution: async () => { await parkGate?.(); suspended = true; return { ok: true }; },
    pasteInstruction: async (_sid: string, _pid: number, text: string, opts: any) => {
      if (opts?.canWrite?.() === false || menu) return 'skipped';
      assert.equal(slot, true, 'native capacity is respected');
      suspended = false; pastes.push(text); return 'written';
    },
  };
  (globalThis as any).window = { spalestudio: {} };
  (globalThis as any).document = { activeElement: {} };
  const exports: any = {};
  new Function('require', 'exports', compiled)(() => new Proxy({}, { get: (_t, name) => deps[String(name)] ?? noop }), exports);
  const controller: any = new exports.SwarmController();
  controller.continueMission = noop; controller.recordPlanInMemory = noop; controller.syncBoard = noop;
  controller.resumeStaleAssignments = noop; controller.cliGone = async () => false;
  controller.postLifecycleLine = (_w: string, _type: string, text: string) => lines.push(text);
  controller.launchAgents = async (...args: any[]) => { launches.push(args); };
  controller.taskWakeText = (_a: any, id: string) => 'Read task ' + id;
  controller.reviewWakeText = (_a: any, id: string) => 'Review task ' + id;
  const event = (id: string, review = false) => controller.onPlanEvents('w', [{
    id: 'event-' + id, type: review ? 'task_updated' : 'task_created', actorLabel: 'Coordinator',
    task: { id, title: id, ownerAgentLabel: review ? 'Other builder' : 'Builder 1', status: review ? 'review' : 'assigned', updatedAt: 200 },
  }]);
  return { controller, pastes, launches, lines, delivery, event, mails, terminalInstances, budget,
    agent: () => record.agents[0], update: (p: object) => update('w', 'a', p),
    setSlot: (v: boolean) => { slot = v; }, setMenu: (v: boolean) => { menu = v; },
    setRuntime: (v: string) => { runtime = v; }, setSuspended: (v: boolean) => { suspended = v; },
    setHidden: (v: boolean) => { hidden = v; }, onAcquire: (fn: () => void) => { onAcquire = fn; },
    acquisitions: () => acquisitions, probes: () => probes,
    beginPark: async () => {
      let release!: () => void;
      parkGate = () => new Promise<void>(resolve => { release = resolve; });
      update('w', 'a', { scheduling: 'admitted' }); suspended = false;
      controller.stoppedTurns.set('t1', 110);
      controller.yieldCheckpoints.set('a', { nonce: 'abcdefghijklmnop', sessionId: 't1', at: 100, body: 'Saved', messageId: 'yield' });
      const pending = controller.tryYield('w', 'a');
      await tick(); assert.equal(typeof release, 'function', 'test reached the native park boundary');
      return { release, pending };
    },
  };
}

async function main() {
  let passed = 0, failed = 0;
  const check = async (name: string, run: () => Promise<void>) => {
    try { await run(); passed++; console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name, error); }
  };
  await check('busy Claude gets the inbox copy and the line typed once, and the delivery says busy', async () => {
    const f = fixture(); f.update({ agentType: 'claude', status: 'running', scheduling: 'admitted' });
    const result = await f.controller.sendOperatorMessage('w', 'Builder 1', 'Private Operator body'); await tick();
    assert.equal(f.mails.length, 1); assert.equal(f.mails[0].body, 'Private Operator body');
    assert.deepEqual(result, [{ label: 'Builder 1', state: 'busy' }]); assert.equal(f.pastes.length, 1); assert.equal(f.pastes[0], '[Operator -> Builder 1]: Private Operator body');
  });
  await check('idle Claude receives the Operator line typed once with its prefix, never a second body', async () => {
    const f = fixture(); f.update({ agentType: 'claude' });
    await f.controller.sendOperatorMessage('w', 'Builder 1', 'Unique mail body'); await tick();
    assert.equal(f.mails.length, 1); assert.equal(f.pastes.length, 1);
    assert.equal(f.pastes[0], '[Operator -> Builder 1]: Unique mail body');
  });
  await check('an existing CLI image and text draft holds both mail wakes and typed delivery', async () => {
    const f = fixture(); f.update({ agentType: 'claude' });
    f.terminalInstances.set('t1', { buffer: { active: { baseY: 0, cursorY: 0, cursorX: 23, getLine: () => ({ isWrapped: false, translateToString: () => '❯ existing [Image #1]' }) } } });
    await f.controller.sendOperatorMessage('w', 'Builder 1', 'Inbox is still delivered'); await tick();
    assert.equal(f.mails.length, 1); assert.equal(f.pastes.length, 0);
    assert.equal(await f.controller.typeAtAgent(f.agent(), 'Do not append', true), 'held'); assert.equal(f.pastes.length, 0);
  });
  await check('operator mail survives queued admission and is delivered once when capacity returns', async () => {
    const f = fixture(); f.setSlot(false); f.setHidden(true);
    assert.equal((await f.controller.sendOperatorMessage('w', 'Builder 1', 'Continue please'))[0].state, 'held');
    assert.equal(f.agent().scheduling, 'queued'); assert.equal(f.pastes.length, 0);
    f.setSlot(true); await f.controller.flushHeldPastes(); await f.controller.flushHeldPastes();
    assert.deepEqual(f.pastes, ['[Operator -> Builder 1]: Continue please']);
    assert.equal(f.agent().scheduling, 'admitted');
  });
  await check('an unwitnessed hidden active terminal still holds mail without typing', async () => {
    const f = fixture(); f.update({ scheduling: 'admitted' }); f.setHidden(true);
    assert.equal(await f.controller.typeAtAgent(f.agent(), 'Must remain held', true), 'held');
    assert.equal(f.pastes.length, 0); assert.equal(f.probes(), 1);
  });
  await check('held operator mail never enters the terminal while native parking is in flight', async () => {
    const f = fixture(), parking = await f.beginPark();
    await f.controller.sendOperatorMessage('w', 'Builder 1', 'New instruction');
    await f.controller.flushHeldPastes();
    const beforePark = f.pastes.length;
    parking.release(); await parking.pending;
    assert.equal(beforePark, 0);
    await f.controller.flushHeldPastes(); assert.equal(f.pastes.length, 1);
  });
  await check('mail invalidating a checkpoint during native park preserves the actual parked state', async () => {
    const f = fixture(), parking = await f.beginPark();
    await f.controller.sendOperatorMessage('w', 'Builder 1', 'Talk to me');
    parking.release(); await parking.pending;
    assert.equal(f.agent().scheduling, 'parked');
    await f.controller.flushHeldPastes(); assert.equal(f.pastes.length, 1);
  });
  await check('task_created wakes the existing parked CLI instead of requesting a duplicate launch', async () => {
    const f = fixture(); f.event('assigned'); await tick();
    assert.deepEqual(f.pastes, ['Read task assigned']); assert.equal(f.launches.length, 0);
  });
  await check('task_created during yield is held until parking finishes', async () => {
    const f = fixture(), parking = await f.beginPark();
    f.event('during-park'); await tick(); const early = f.pastes.length;
    parking.release(); await parking.pending;
    assert.equal(early, 0);
    await f.controller.flushHeldPastes(); assert.deepEqual(f.pastes, ['Read task during-park']);
    assert.equal(f.budget.__wake('w', 'Builder 1'), 1);
  });
  await check('review event wakes the existing parked reviewer', async () => {
    const f = fixture('reviewer'); f.event('review-ready', true); await tick();
    assert.deepEqual(f.pastes, ['Review task review-ready']); assert.equal(f.launches.length, 0);
  });
  await check('review arriving during yield waits for parking and preserves its wake budget', async () => {
    const f = fixture('reviewer'), parking = await f.beginPark();
    f.event('review-during-park', true); await tick(); await f.controller.flushHeldPastes();
    const early = f.pastes.length; parking.release(); await parking.pending;
    assert.equal(early, 0);
    await f.controller.flushHeldPastes(); await f.controller.flushHeldPastes();
    assert.deepEqual(f.pastes, ['Review task review-during-park']);
    assert.equal(f.budget.__wake('w', 'Builder 1'), 1);
  });
  await check('deferred tasks respect a wake budget exhausted before retry', async () => {
    const f = fixture(), parking = await f.beginPark(); f.event('deferred-limit');
    f.budget.__set('w', 'Builder 1', 3);
    parking.release(); await parking.pending;
    await f.controller.flushHeldPastes(); await f.controller.flushHeldPastes();
    assert.equal(f.pastes.length, 0); assert.equal(f.lines.length, 1);
    assert.match(f.lines[0], /wake limit/);
  });
  await check('exhausted task wake budget is visible once and never starts a new process', async () => {
    const f = fixture(); f.update({ scheduling: 'admitted' }); f.setSuspended(false);
    f.budget.__set('w', 'Builder 1', 3);
    f.event('limit-1'); f.event('limit-2'); await tick();
    assert.equal(f.pastes.length, 0); assert.equal(f.launches.length, 0);
    assert.equal(f.lines.length, 1); assert.match(f.lines[0], /Builder 1.*wake limit/i);
  });
  await check('a permission menu still holds operator mail after native admission', async () => {
    const f = fixture(); f.setMenu(true);
    assert.equal((await f.controller.sendOperatorMessage('w', 'Builder 1', 'Do work'))[0].state, 'held');
    assert.equal(f.pastes.length, 0);
    f.setMenu(false); await f.controller.flushHeldPastes(); assert.equal(f.pastes.length, 1);
  });
  await check('a replacement runtime during admission receives no old operator mail', async () => {
    const f = fixture(); f.onAcquire(() => f.setRuntime('replacement'));
    assert.equal(await f.controller.typeAtAgent(f.agent(), 'Old mail', true), 'held');
    assert.equal(f.pastes.length, 0);
  });
  await check('a replacement runtime cannot inherit a queued parked witness', async () => {
    const f = fixture(); f.setSlot(false); f.setHidden(true);
    await f.controller.sendOperatorMessage('w', 'Builder 1', 'Old queued instruction');
    f.setSlot(true); f.setRuntime('replacement');
    await f.controller.flushHeldPastes();
    assert.equal(f.pastes.length, 0); assert.equal(f.probes(), 1);
  });
  await check('a replacement session during park is never marked parked', async () => {
    const f = fixture(), parking = await f.beginPark();
    f.update({ sessionId: 'replacement', resourceNonce: 'new-nonce', scheduling: 'admitted' });
    parking.release(); await parking.pending;
    assert.equal(f.agent().sessionId, 'replacement'); assert.equal(f.agent().scheduling, 'admitted');
  });
  await check('a newer checkpoint and Stop arriving during park are preserved', async () => {
    const f = fixture(), parking = await f.beginPark();
    const next = { nonce: 'abcdefghijklmnop', sessionId: 't1', at: 200, body: 'Newer saved work', messageId: 'new-yield' };
    f.controller.yieldCheckpoints.set('a', next); f.controller.stoppedTurns.set('t1', 210);
    parking.release(); await parking.pending;
    assert.equal(f.controller.yieldCheckpoints.get('a'), next);
    assert.equal(f.controller.stoppedTurns.get('t1'), 210);
  });
  await check('task wake ownership, provider, stop and observation gates identify the reason', async () => {
    for (const gate of ['ownership', 'provider', 'stop', 'observation', 'parking', 'waking', 'dead-cli']) {
      const f = fixture();
      if (gate === 'ownership') f.update({ sessionId: 'unowned' });
      if (gate === 'provider') f.update({ providerState: 'rate-limited' });
      if (gate === 'stop') f.controller.halted.add('w');
      if (gate === 'observation') f.controller.watchOnly.add('w');
      if (gate === 'parking') f.controller.yieldBusy.add('a');
      if (gate === 'waking') f.controller.waking.add('a');
      if (gate === 'dead-cli') { f.controller.cliGone = async () => true; f.controller.retireDeadCli = async () => {}; }
      assert.equal(await f.controller.wakeAgent('w', f.agent(), 'Read assigned task', true, 'task'), false, gate);
      assert.equal(f.pastes.length, 0, gate); assert.equal(f.lines.length, 1, gate);
      assert.match(f.lines[0], /Builder 1 not woken/);
    }
  });
  await check('sessionless parked task owner still requests a saved-conversation resume', async () => {
    const f = fixture(); f.update({ sessionId: undefined }); f.event('sessionless'); await tick();
    assert.equal(f.launches.length, 1); assert.equal(f.launches[0][2].resumeSessions, true);
    assert.equal(f.pastes.length, 0);
  });
  console.log(`Operator wake: ${passed} passed, ${failed} failed (production controller; simulated native and PTY boundaries).`);
  if (failed) process.exitCode = 1;
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
