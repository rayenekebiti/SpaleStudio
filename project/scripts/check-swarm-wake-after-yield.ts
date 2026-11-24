import assert from 'node:assert/strict';
import { makeWakeBudgetStub } from './wake-budget-stub.cjs';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { canRetireCheckpoint, initialWorkers, parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';
import { assignmentReaction } from '../src/renderer/lib/swarm/lifecycle';

async function main() {
  let record: any = { workspaceId: 'w', projectId: 'p', rootPath: 'D:/scratch', mailSecret: 'secret', status: 'active', goal: 'Test', messages: [], tasks: [], goals: [], supportingKnowledge: [], selectedSkills: [], createdAt: Date.now(),
    agents: [
      { id: 'c', workspaceId: 'w', label: 'Coordinator', role: 'coordinator', agentType: 'codex', cooperativeHandoff: true, status: 'idle', createdAt: Date.now(), lastActivityAt: Date.now(), sessionId: 't-c', pid: 1, scheduling: 'parked' },
      { id: 'b', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'codex', cooperativeHandoff: true, status: 'idle', createdAt: Date.now(), lastActivityAt: Date.now(), sessionId: 't-b', pid: 2, scheduling: 'admitted' },
    ] };
  const noop = () => undefined;
  const pastes: Array<{ sessionId: string; text: string }> = [];
  const lines: string[] = [];
  const silentLive = new Set<string>();
  const store = { getState: () => ({ swarms: { w: record }, addMessage: async () => true,
    updateAgent: (_w: string, id: string, p: object) => { record = { ...record, agents: record.agents.map((a: any) => a.id === id ? { ...a, ...p } : a) }; },
    setAgentStatus: (_w: string, id: string, status: string) => { record = { ...record, agents: record.agents.map((a: any) => a.id === id ? { ...a, status } : a) }; },
    setSwarmStatus: noop, upsertSwarm: (r: any) => { record = r; }, setMessageDelivery: noop }) };
  const deps: any = { wakeBudget: makeWakeBudgetStub(), useSwarmStore: store, useResourceStore: { getState: () => ({ snapshot: { settings: { standbyWorkers: 'auto', standbyCount: 0 } } }) },
    useTerminalStore: { getState: () => ({ sessions: record.agents.map((a: any) => ({ id: a.sessionId })), removeSession: noop }) },
    prepareSwarmHistory: async () => ({}), ownsSwarmTerminal: () => true,
    useToastStore: { getState: () => ({ addToast: (t: string, m: string) => console.error('toast', t, m) }) },
    useSubagentStore: { getState: () => ({ clearForWorkspace: noop }) }, terminalInstances: new Map(),
    createMenuTailKeeper: () => ({ tail: noop, retire: noop, witnessed: () => true }),
    automaticSwarmDeliveryAllowed: () => true, automaticSwarmProgressAllowed: () => true, loadSwarmPermissions: async () => {},
    hasOperatorPermissionPending: () => false,
    parkTerminalExecution: async () => ({ ok: true }),
    createWitnessProbe: () => ({ probe: async (sessionId: string) => { const a = record.agents.find((x: any) => x.sessionId === sessionId); return a?.scheduling === 'parked' || silentLive.has(sessionId) ? 'silent' : 'active'; } }),
    canRetireCheckpoint, parseYieldBody, initialWorkers,
    awaitingPermissionMenu: () => false, OPERATOR_LABEL: '@operator', SYSTEM_LABEL: 'SYSTEM', STANDBY_TEXT: 'Waiting for assigned work',
    saveSwarm: async () => {}, mailToken: async () => 'signed', newBudgetClock: () => ({}), getBudgetMinutes: () => 120,
    getAgentCli: () => ({ resumeStrategy: 'native-id', resumeTemplate: 'resume' }),
    sendSwarmMail: async (m: any) => { lines.push(String(m.body)); return 'id-' + lines.length; },
    createTerminalExecutionIntent:(kind,text,operatorPrefix)=>({requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},
    tryTerminalExecutionIntent: async () => ({ ok: true }),
    pasteInstruction: async (sessionId: string, _pid: number, text: string) => { pastes.push({ sessionId, text }); return 'written'; },
    SwarmSpawnError: class SwarmSpawnError extends Error { constructor(message: string, public readonly trust = false, public readonly retryable = true) { super(message); this.name = 'SwarmSpawnError'; } },
    emitSwarmEvent: noop, isRespawnOnMailEnabled: () => false,
  };
  (globalThis as any).window = { spalestudio: { onResourceUpdate: () => () => {}, resourceSnapshot: async () => ({ queue: [], pressure: 'green' }) } };
  (globalThis as any).document = { activeElement: {} };
  let source = readFileSync(new URL('../src/renderer/lib/swarm/controller.ts', import.meta.url), 'utf8');
  source = source.slice(0, source.indexOf('export const swarmController =')).replace('class SwarmController {', 'export class SwarmController {');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: any = {};
  new Function('require', 'exports', compiled)(() => new Proxy({}, { get: (_t, k) => deps[String(k)] ?? noop }), exports);
  const controller: any = new exports.SwarmController();
  controller.notifyOnMail = noop; controller.scheduleMemoryKeep = noop; controller.cliGone = async () => false; controller.ensureWatchers = noop;
  controller.mailWakeText = () => 'Read your inbox'; controller.taskWakeText = () => 'Read your task';
  const agent = (id: string) => record.agents.find((a: any) => a.id === id);

  assert.equal(await controller.wakeAgent('w', agent('c'), 'Read your task', true, 'task'), true, 'a parked agent is woken through the execution door');
  assert.equal(pastes.length, 1); assert.equal(pastes[0].sessionId, 't-c');
  assert.equal(lines.length, 0, 'a wake that lands says nothing');

  silentLive.add('t-b');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), false);
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), false);
  assert.equal(lines.filter((l) => l.includes('Builder 1 not woken')).length, 1, 'the skipped task wake is on the record exactly once');
  assert.ok(lines[0].includes('did not repaint'), lines[0]);
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), false);
  assert.equal(lines.length, 1, 'a skipped mail wake is not a feed line');
  silentLive.delete('t-b');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), true);
  silentLive.add('t-b');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), false);
  assert.equal(lines.filter((l) => l.includes('Builder 1 not woken')).length, 2, 'after a wake lands, the next skip is heard again');
  silentLive.delete('t-b');

  controller.yieldBusy.add('b');
  const before = pastes.length;
  await controller.handleMail('w', { id: 'm1', type: 'message', fromAgentLabel: 'Coordinator', toAgentLabel: 'Builder 1', content: 'Your queue', timestamp: Date.now() });
  assert.equal(pastes.length, before, 'nothing is typed into a yielding session');
  controller.yieldBusy.delete('b');
  store.getState().updateAgent('w', 'b', { scheduling: 'parked' });
  await controller.flushHeldPastes();
  assert.equal(pastes.length, before + 1, 'the held line is delivered to the parked agent');
  assert.equal(pastes[pastes.length - 1].sessionId, 't-b');

  const at = Date.now();
  store.getState().updateAgent('w', 'b', { scheduling: 'admitted', resourceNonce: 'nonce-b-0123456789abcdef', signedMail: true, startedAt: at - 1000, status: 'running' });
  await controller.acceptYield('w', { id: 'y1', type: 'resource_yield', fromAgentLabel: 'Builder 1', toAgentLabel: '@operator', timestamp: at, content: JSON.stringify({ nonce: 'nonce-b-0123456789abcdef', at, checkpoint: 'Chat handed to review; nothing in flight' }) });
  assert.equal(agent('b').scheduling, 'admitted', 'a yield alone does not park: the turn has not stopped yet');
  controller.onStatusFile('w', 'Builder 1', 'idle', 'Turn complete', '', at + 5);
  for (let i = 0; i < 20 && agent('b').scheduling !== 'parked'; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(agent('b').scheduling, 'parked', 'the Codex notify idle is the turn boundary that lets the yield park');
  assert.equal(agent('b').status, 'idle');
  assert.equal(controller.stoppedTurns.has('t-b'), false, 'the stop is consumed by the park');
  controller.onStatusFile('w', 'Builder 1', 'running', 'Session started', '', at + 10);
  assert.equal(controller.stoppedTurns.has('t-b'), false, 'a running status clears any stop on record');

  assert.equal(assignmentReaction({ owner: { status: 'standby', hasSession: false, busy: false }, alreadyRespawnedForTask: false, canWake: false }), 'start', 'a standby worker starts for its first task, budget or not');
  assert.equal(assignmentReaction({ owner: { status: 'standby', hasSession: false, busy: false }, alreadyRespawnedForTask: true, canWake: false }), 'skip');
  assert.equal(assignmentReaction({ owner: { status: 'standby', hasSession: false, busy: true }, alreadyRespawnedForTask: false, canWake: true }), 'skip');
  assert.equal(assignmentReaction({ owner: { status: 'done', hasSession: false, busy: false }, alreadyRespawnedForTask: false, canWake: false }), 'skip', 'a finished worker over budget waits for progress');
  assert.equal(assignmentReaction({ owner: { status: 'done', hasSession: false, busy: false }, alreadyRespawnedForTask: false, canWake: true }), 'respawn');
  assert.equal(assignmentReaction({ owner: { status: 'idle', hasSession: true, busy: false }, alreadyRespawnedForTask: false, canWake: false }), 'skip');
  let nudge = true; let cleared = 0; let entries: Array<{ name: string; isDirectory: boolean }> = [];
  deps.hasNudge = async () => nudge; deps.clearNudge = async () => { cleared++; nudge = false; };
  deps.listDir = async () => entries; deps.mayNudgeUnprompted = () => true;
  deps.swarmPaths = () => ({ inbox: 'inbox' }); deps.joinPath = (...parts: string[]) => parts.join('/');
  controller.catchUpWakeText = () => 'Catch up'; controller.resetPolicyFor('w', 'Builder 1');
  store.getState().updateAgent('w', 'b', { scheduling: 'admitted', status: 'running', currentTaskId: 'task-1' });
  const pastesBefore = pastes.length;
  controller.onMonitorStatus('w', 'b', 'idle');
  for (let i = 0; i < 30 && cleared === 0; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(pastes.length, pastesBefore, 'a nudge over an empty inbox types nothing');
  assert.equal(cleared, 1, 'and the stale nudge is cleared');
  entries = [{ name: 'm1.json', isDirectory: false }, { name: 'overflow', isDirectory: true }];
  store.getState().updateAgent('w', 'b', { status: 'running' });
  controller.onMonitorStatus('w', 'b', 'idle');
  for (let i = 0; i < 30 && pastes.length === pastesBefore; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(pastes.length, pastesBefore + 1, 'unread mail on disk wakes the agent even without a nudge');
  assert.equal(pastes[pastes.length - 1].text, 'Catch up');
  controller.resetPolicyFor('w', 'Builder 1');
  record = { ...record, tasks: [{ id: 'task-r', goalId: 'primary', title: 'In review', status: 'review', ownerAgentLabel: 'Builder 1', updatedAt: Date.now(), createdAt: Date.now(), notes: [] }] };
  store.getState().updateAgent('w', 'b', { scheduling: 'admitted', status: 'idle', currentTaskId: 'task-r' });
  const stallBefore = pastes.length;
  await controller.onHeartbeatStale('w', 'b');
  assert.equal(pastes.length, stallBefore, 'a task in review draws no stall nudge');
  assert.equal(controller.policyFor('w').stuckStrikes.get('builder 1') ?? 0, 0, 'and no strike');
  record = { ...record, tasks: [{ ...record.tasks[0], status: 'assigned' }] };
  await controller.onHeartbeatStale('w', 'b');
  assert.equal(pastes.length, stallBefore + 1, 'an assigned task idle for minutes is nudged');
  assert.ok(pastes[pastes.length - 1].text.includes('Task task-r has not moved'), pastes[pastes.length - 1].text);
  controller.resetPolicyFor('w', 'Builder 1');
  record = { ...record, tasks: [{ ...record.tasks[0], status: 'blocked' }] };
  const blockedBefore = pastes.length;
  await controller.onHeartbeatStale('w', 'b');
  assert.equal(pastes.length, blockedBefore, 'a blocked task draws no stall nudge');
  record = { ...record, tasks: [{ ...record.tasks[0], status: 'review' }, { id: 'task-a', goalId: 'primary', title: 'Assigned', status: 'assigned', ownerAgentLabel: 'Builder 1', updatedAt: Date.now(), createdAt: Date.now(), notes: [] }] };
  store.getState().updateAgent('w', 'b', { currentTaskId: 'task-r' });
  await controller.onHeartbeatStale('w', 'b');
  assert.equal(pastes.length, blockedBefore + 1, 'a mixed owner is still nudged');
  assert.ok(pastes[pastes.length - 1].text.includes('Task task-a has not moved'), 'and about the task it can move: ' + pastes[pastes.length - 1].text);
  controller.resetPolicyFor('w', 'Builder 1');
  store.getState().updateAgent('w', 'b', { scheduling: 'admitted', status: 'idle', currentTaskId: 'task-a' });
  record = { ...record, tasks: [{ id: 'task-a', goalId: 'primary', title: 'Assigned', status: 'assigned', ownerAgentLabel: 'Builder 1', updatedAt: Date.now(), createdAt: Date.now(), notes: [] }] };
  deps.listDir = async () => [{ name: 'm1.json', isDirectory: false }];
  deps.automaticSwarmDeliveryAllowed = () => false; deps.automaticSwarmProgressAllowed = () => false;
  const manualBefore = pastes.length, linesBefore = lines.length;
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), false, 'manual: no automatic mail wake');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), false, 'manual: no automatic task wake');
  assert.equal(pastes.length, manualBefore, 'nothing typed under manual');
  assert.ok(lines.slice(linesBefore).some((l) => l.includes('Swarm permissions')), 'the task wake skip names the permission once');
  await controller.onHeartbeatStale('w', 'b');
  assert.equal(pastes.length, manualBefore, 'no stall reminder unless swarm.progressNudges is on');
  assert.equal(await controller.wakeAgent('w', agent('b'), '[Operator -> Builder 1]: hello', false, 'mail', true), true, 'the Operator\u0027s own mail lands in every mode');
  assert.equal(pastes.length, manualBefore + 1);
  deps.automaticSwarmDeliveryAllowed = (kind: string) => kind !== 'mail';
  deps.listDir = async () => [{ name: 'm2.json', isDirectory: false }];
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), false, 'tasks-only: no mail wake');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your task', true, 'task'), true, 'tasks-only: task wakes land');
  deps.automaticSwarmDeliveryAllowed = () => true;
  controller.resetPolicyFor('w', 'Builder 1');
  const dedupBefore = pastes.length;
  deps.listDir = async () => [{ name: 'm3.json', isDirectory: false }];
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), true, 'a fresh batch wakes');
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), false, 'the same batch is not typed twice');
  assert.equal(pastes.length, dedupBefore + 1);
  deps.listDir = async () => [{ name: 'm3.json', isDirectory: false }, { name: 'm4.json', isDirectory: false }];
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), true, 'a new file is a new batch');
  deps.listDir = async () => [];
  assert.equal(await controller.wakeAgent('w', agent('b'), 'Read your inbox', true, 'mail'), false, 'nothing unread on disk is no wake at all');
  assert.equal(pastes.length, dedupBefore + 2);
  console.log('Wake after yield: a parked agent is woken through the execution door, held mail is delivered after the park, and a skipped task wake is on the record once.');
}
main().catch((error) => { console.error(error); process.exit(1); });
