import assert from 'node:assert/strict';
import { makeWakeBudgetStub } from './wake-budget-stub.cjs';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as lifecycle from '../src/renderer/lib/swarm/lifecycle';
import * as scheduling from '../src/renderer/lib/swarm/resource-scheduling';
import { isPairRoster, OPERATOR_LABEL, SYSTEM_LABEL } from '../src/renderer/lib/swarm/types';
import { buildSwarmStandbyStartNote } from '../src/renderer/lib/swarm/prompts';

const source = readFileSync(process.env.SWARM_STANDBY_CONTROLLER_SOURCE || new URL('../src/renderer/lib/swarm/controller.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source.slice(0, source.indexOf('export const swarmController ='))
  .replace('class SwarmController {', 'export class SwarmController {'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const noop = () => undefined;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(warmCount = 0) {
  const roles = ['coordinator', 'scout', 'builder', 'reviewer', 'verifier', 'custom'];
  let record: any = { workspaceId: 'w', rootPath: 'D:/scratch', status: 'active', messages: [], tasks: [], goals: [],
    agents: roles.map(role => ({ id: role, label: role + ' 1', role, workspaceId: 'w', status: role === 'coordinator' ? 'idle' : 'standby', agentType: 'codex' })) };
  const lines: string[] = [], starts: Array<{ id: string; prompt: string }> = [];
  const seen = new Set<string>();
  const updateAgent = (_w: string, id: string, patch: object) => {
    record = { ...record, agents: record.agents.map((a: any) => a.id === id ? { ...a, ...patch } : a) };
  };
  const state = { get swarms() { return { w: record }; }, updateAgent,
    applyPlanEvents: (_w: string, events: any[]) => events.filter(e => {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      if (e.task) record.tasks = [...record.tasks.filter((t: any) => t.id !== e.task.id), e.task];
      return true;
    }),
  };
  const deps: Record<string, any> = { wakeBudget: makeWakeBudgetStub(), ...lifecycle, ...scheduling, isPairRoster, OPERATOR_LABEL, SYSTEM_LABEL,
    buildSwarmStandbyStartNote, useSwarmStore: { getState: () => state },
    automaticSwarmDeliveryAllowed: () => true, permissionSubscribe: () => noop,
    useResourceStore: { getState: () => ({ snapshot: { settings: { standbyWorkers: 'custom', standbyCount: warmCount } } }) },
    useTerminalStore: { getState: () => ({ sessions: [] }) },
    createMenuTailKeeper: () => ({ tail: noop }), createWitnessProbe: () => ({ probe: async () => 'active' }),
  };
  (globalThis as any).window = { spalestudio: {} };
  const exports: any = {};
  new Function('require', 'exports', compiled)(() => new Proxy({}, { get: (_t, name) => deps[String(name)] ?? noop }), exports);
  const controller: any = new exports.SwarmController();
  controller.continueMission = noop; controller.recordPlanInMemory = noop; controller.syncBoard = noop;
  controller.resumeStaleAssignments = noop; controller.buildPrompt = () => 'Mission';
  controller.postLifecycleLine = (_w: string, _type: string, text: string) => lines.push(text);
  controller.launchClaimed = async (_w: string, _s: any, _scope: string, targets: any[], standby: Set<string>, _epoch: number, _claims: any, opts: any) => {
    for (const a of targets) {
      if (standby.has(a.id)) { updateAgent('w', a.id, { status: 'standby' }); continue; }
      starts.push({ id: a.id, prompt: opts?.promptFor?.(a) ?? 'Mission' });
      updateAgent('w', a.id, { status: 'running', sessionId: 't-' + a.id });
    }
  };
  let sequence = 0;
  const event = async (role: string, status = 'assigned', taskId = 'work') => {
    controller.onPlanEvents('w', [{ id: 'e-' + (++sequence), type: status === 'review' ? 'task_updated' : 'task_created', actorLabel: 'coordinator 1',
      task: { id: taskId, title: 'Work to inspect', ownerAgentLabel: role + ' 1', status } }]);
    await tick();
  };
  const mail = async (from: string, to: string) => {
    controller.wakePolicy('w', { id: 'm-' + (++sequence), fromAgentLabel: from, toAgentLabel: to, type: 'message', content: 'Assigned area' });
    await tick();
  };
  return { controller, starts, lines, event, mail, record: () => record,
    agent: (role: string) => record.agents.find((a: any) => a.id === role),
    update: (role: string, patch: object) => updateAgent('w', role, patch) };
}

async function main() {
  let passed = 0;
  const check = async (name: string, run: () => Promise<void>) => {
    await run(); passed++; console.log('PASS ' + name);
  };
  await check('fresh lazy launch starts only the coordinator, including a scout-only worker roster', async () => {
    for (const onlyScout of [false, true]) {
      const f = fixture();
      if (onlyScout) f.record().agents = f.record().agents.filter((a: any) => a.role === 'coordinator' || a.role === 'scout');
      for (const a of f.record().agents) f.update(a.role, { status: 'idle' });
      await f.controller.launchAgents('w', f.record().agents.map((a: any) => a.id), { fresh: true, lazy: true });
      assert.deepEqual(f.starts.map(a => a.id), ['coordinator']);
      assert.equal(f.agent('scout').status, 'standby');
    }
  });
  await check('configured warm workers preserve Builder starts but never preload specialists', async () => {
    const f = fixture(10);
    for (const a of f.record().agents) f.update(a.role, { status: 'idle' });
    await f.controller.launchAgents('w', f.record().agents.map((a: any) => a.id), { fresh: true, lazy: true });
    assert.deepEqual(f.starts.map(a => a.id), ['coordinator', 'builder', 'custom']);
  });
  for (const role of ['scout', 'builder', 'reviewer', 'verifier', 'custom']) {
    await check(role + ' starts once for its assigned task and records why', async () => {
      const f = fixture(); await f.event(role); await f.event(role);
      assert.deepEqual(f.starts.map(a => a.id), [role]);
      assert.equal(f.lines.length, 1); assert.ok(f.lines[0].includes(role + ' 1 started'));
      assert.ok(f.starts[0].prompt.includes('REASON FOR THIS START'));
      assert.ok(f.starts[0].prompt.includes('work'));
    });
  }
  await check('only Coordinator or operator by-name mail starts a standby Scout', async () => {
    for (const from of ['coordinator 1', '@operator', 'builder 1', 'SYSTEM']) {
      for (const to of ['scout 1', ' SCOUT 1 ', '@all', 'reviewer 1', 'sub:scout']) {
        const f = fixture(); await f.mail(from, to);
        const expected = (from === 'coordinator 1' || from === '@operator') && to.trim().toLowerCase() === 'scout 1';
        assert.equal(f.starts.some(a => a.id === 'scout'), expected, from + ' -> ' + to);
        if (expected) assert.ok(f.lines[0].includes('message from ' + from));
      }
    }
  });
  for (const role of ['reviewer', 'verifier']) {
    await check(role + ' ignores ordinary mail, broadcasts, bulk Launch and bulk Resume', async () => {
      const f = fixture();
      for (const from of ['coordinator 1', 'builder 1', 'SYSTEM']) await f.mail(from, role + ' 1');
      await f.mail('@operator', '@all');
      await f.controller.launchAgents('w', [role]);
      await f.controller.launchAgents('w', [role], { resumeSessions: true, fresh: true });
      assert.equal(f.starts.length, 0); assert.equal(f.lines.length, 0);
      assert.equal(f.agent(role).status, 'standby');
      await f.mail('@operator', role + ' 1');
      assert.deepEqual(f.starts.map(a => a.id), [role]);
      assert.equal(f.lines.length, 1);
    });
  }
  await check('a task reaching review starts both specialists once, never on a done or assigned task', async () => {
    const f = fixture();
    await f.event('builder', 'done');
    assert.equal(f.starts.length, 0);
    await f.event('builder', 'assigned');
    assert.deepEqual(f.starts.map(a => a.id), ['builder']);
    await f.event('builder', 'review'); await f.event('builder', 'review');
    assert.deepEqual(f.starts.map(a => a.id), ['builder', 'reviewer', 'verifier']);
    assert.equal(f.lines.length, 3);
    assert.ok(f.lines[1].includes('to review'));
  });
  await check('reopen with a durable assignment or review routes through the recorded start reason', async () => {
    for (const role of ['scout', 'reviewer', 'verifier']) {
      const f = fixture();
      f.record().tasks = [{ id: 'saved', title: 'Saved work', status: role === 'scout' ? 'assigned' : 'review',
        ownerAgentLabel: role === 'scout' ? 'scout 1' : 'builder 1' }];
      await Promise.all([f.controller.launchAgents('w', [role], { resumeSessions: true }), f.controller.launchAgents('w', [role])]);
      assert.deepEqual(f.starts.map(a => a.id), [role]);
      assert.equal(f.lines.length, 1); assert.ok(f.lines[0].includes('Saved work'));
    }
  });
  console.log(`Standby startup: ${passed} scenario groups passed.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
