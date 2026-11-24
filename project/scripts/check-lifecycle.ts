#!/usr/bin/env tsx

import './node-flexlayout.cjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as planFold from '../src/renderer/lib/swarm/plan-fold';
import * as lifecycle from '../src/renderer/lib/swarm/lifecycle';
import * as swarmTypes from '../src/renderer/lib/swarm/types';
import * as swarmPrompts from '../src/renderer/lib/swarm/prompts';
import * as swarmScope from '../src/renderer/lib/swarm/scope';
import {
  IDLE_FINISH_TEXT, lazyWorkerIds, operatorStartsStandby,
  allGoalsSettled, assignmentReaction, backChatLine, backForTaskText,
  mayCompleteSwarm, mayNudgeUnprompted, missionAlreadyFinished, swarmsToWatch,
} from '../src/renderer/lib/swarm/lifecycle';
import {
  newBudgetClock, settleAction,
} from '../src/renderer/lib/swarm/guardrails';
import { agentClock, agentWorkLine, isAgentLive, shownAgentStatus } from '../src/renderer/components/swarm/swarm-ui';
import { useSwarmStore, reconcileWithLiveTerminals, assignCurrentTasks } from '../src/renderer/stores/swarm-store';
import {
  SWARM_REPLY_STYLE_LINE, buildSwarmBoardPromptPrefix, buildSwarmResumePrompt, buildSwarmTaskPrompt,
  buildSwarmResumeCatchUpNudge, buildSwarmTaskCatchUpNudge,
} from '../src/renderer/lib/swarm/prompts';
import { SWARM_ROLES } from '../src/renderer/lib/swarm/types';
import type { SwarmAgent, SwarmGoal, SwarmRecord, SwarmTask, SwarmTaskStatus, SwarmPlanEvent } from '../src/renderer/lib/swarm/types';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed += 1;
}

function ensureStorage(): void {
  try {
    localStorage.setItem('spale.probe', '1');
    localStorage.removeItem('spale.probe');
    return;
  } catch {
    const mem = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      get length() { return mem.size; },
      clear: () => mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
    } as Storage;
  }
}
ensureStorage();

const NOW = 1_700_000_000_000;

{
  const coord = agent({ role: 'coordinator', label: 'Coordinator 1' });
  const snapshot = { tasks: [task({ status: 'done', completedAt: NOW })], goals: [goal()], messages: [], agents: [coord] };
  check('Resume stops when all existing tasks are finished', missionAlreadyFinished(snapshot));
  check('Resume may continue an interrupted assigned task', !missionAlreadyFinished({ ...snapshot, tasks: [task()] }));
  const completed = { id: 'complete', workspaceId: 'ws', fromAgentId: coord.id, fromAgentLabel: coord.label, content: 'Finished', type: 'swarm_complete' as const, timestamp: NOW, read: true };
  const declared = { ...snapshot, tasks: [task()], messages: [completed] };
  check('the coordinator declaring completion prevents rerunning old work', missionAlreadyFinished(declared));
  check('unverified completion cannot suppress Resume', !missionAlreadyFinished({ ...declared, messages: [{ ...completed, unverified: true }] }));
  check('a newly assigned task after completion can be resumed', !missionAlreadyFinished({ ...declared, tasks: [task({ updatedAt: NOW + 3000 })] }));
  check('a same-second Operator request can be resumed before its plan task arrives', !missionAlreadyFinished({ ...snapshot, completedAt: NOW + 100, messages: [{ ...completed, fromAgentLabel: '@operator', type: 'message', timestamp: NOW + 200 }] }));
}

for (const st of ['open', 'assigned', 'planning', 'building', 'review', 'blocked'] as SwarmTaskStatus[]) {
  const agents = assignCurrentTasks([agent({ label: 'Builder 1' })], [task({ status: st, ownerAgentLabel: 'Builder 1' })]);
  check(`a task in "${st}" remains assigned`, !!agents[0].currentTaskId);
}
for (const st of ['done', 'cancelled'] as SwarmTaskStatus[]) {
  const agents = assignCurrentTasks([agent({ label: 'Builder 1', sessionId: 'live-worker' })], [task({ status: st, ownerAgentLabel: 'Builder 1' })]);
  check(`a task in "${st}" leaves its terminal ready`, !agents[0].currentTaskId && agents[0].sessionId === 'live-worker');
}


const doneOwner = { status: 'done' as const, hasSession: false, busy: false };
check('a task assigned to a DONE builder asks for a respawn',
  assignmentReaction({ owner: doneOwner, alreadyRespawnedForTask: false, canWake: true }) === 'respawn');
check('a task assigned to a live idle builder is typed at it instead',
  assignmentReaction({ owner: { status: 'idle', hasSession: true, busy: false }, alreadyRespawnedForTask: false, canWake: true }) === 'nudge');
check('a builder that is already working is left to work',
  assignmentReaction({ owner: { status: 'running', hasSession: true, busy: false }, alreadyRespawnedForTask: false, canWake: true }) === 'skip');
check('a builder mid-spawn is not respawned on top of itself',
  assignmentReaction({ owner: { ...doneOwner, busy: true }, alreadyRespawnedForTask: false, canWake: true }) === 'skip');
check('THE SAME TASK NEVER RESPAWNS TWICE — no loop',
  assignmentReaction({ owner: doneOwner, alreadyRespawnedForTask: true, canWake: true }) === 'skip');
check('the shared wake ceiling still applies',
  assignmentReaction({ owner: doneOwner, alreadyRespawnedForTask: false, canWake: false }) === 'skip');
check('an agent that is merely sessionless after a restart is not respawned by a plan read',
  assignmentReaction({ owner: { status: 'idle', hasSession: false, busy: false }, alreadyRespawnedForTask: false, canWake: true }) === 'skip');


const standbyOwner = { status: 'standby' as const, hasSession: false, busy: false };
check('a task assigned to a STANDBY worker starts it',
  assignmentReaction({ owner: standbyOwner, alreadyRespawnedForTask: false, canWake: true }) === 'start');
check('a rewritten task does not start a second CLI on top of the first',
  assignmentReaction({ owner: standbyOwner, alreadyRespawnedForTask: true, canWake: true }) === 'skip');
check('a standby worker already being started is left alone',
  assignmentReaction({ owner: { ...standbyOwner, busy: true }, alreadyRespawnedForTask: false, canWake: true }) === 'skip');
check('a coordinated roster puts scouts, builders, reviewers, verifiers and custom workers on standby',
  JSON.stringify(lazyWorkerIds([{ id: 'c', role: 'coordinator' }, { id: 's', role: 'scout' }, { id: 'b', role: 'builder' }, { id: 'r', role: 'reviewer' }, { id: 'v', role: 'verifier' }, { id: 'x', role: 'custom' }])) === '["s","b","r","v","x"]');
check('a pair — no coordinator — has nobody on standby',
  lazyWorkerIds([{ id: 'b', role: 'builder' }, { id: 'r', role: 'reviewer' }]).length === 0);
check('a standby worker is drawn as standby, not as done',
  shownAgentStatus({ status: 'standby' }) === 'standby' && !isAgentLive({ status: 'standby' }));


check('the operator writing to a standby worker by name starts it', operatorStartsStandby('Builder 1', 'Builder 1'));
check('an @all from the operator — a plain chat line — never starts a standby worker', !operatorStartsStandby('@all', 'Builder 1'));
check('a message to the coordinator does not start a standby builder', !operatorStartsStandby('Coordinator 1', 'Builder 1'));
check('a word for a sub-agent does not start its standby parent', !operatorStartsStandby('sub:abc', 'Builder 1'));
check('no target at all starts nobody', !operatorStartsStandby(undefined, 'Builder 1') && !operatorStartsStandby('', 'Builder 1'));
check('the by-name match reads labels the way the controller does (trim, case)', operatorStartsStandby(' builder 1 ', 'Builder 1'));
const ctlSrc = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
check('both operator paths — the send and the wake policy — start a standby worker only through that rule',
  ctlSrc.includes("if (a.status === 'standby' && operatorStartsStandby(target, a.label)) { starts.push(a);")
  && ctlSrc.includes('operatorStartsStandby(m.toAgentLabel, a.label, sender, a.role)')
  && !ctlSrc.includes("if (a.status === 'standby') starts.push(a);"));

{
  const stale: SwarmTask[] = [
    task({ id: 't1', status: 'assigned', ownerAgentLabel: 'Builder 1' }),
    task({ id: 't2', status: 'building', ownerAgentLabel: 'Builder 1' }),
    task({ id: 't3', status: 'blocked', ownerAgentLabel: 'Builder 1' }),
  ];
  const respawnedForTask = new Set<string>();
  const markRespawned = (label: string, taskId: string) => {
    respawnedForTask.add(taskId);
    for (const t of stale) if (t.ownerAgentLabel === label && t.status !== 'done' && t.status !== 'cancelled' && t.status !== 'blocked') respawnedForTask.add(t.id);
  };
  const sweep = (owner: typeof doneOwner) => {
    const started: string[] = [];
    const handled = new Set<string>();
    for (const t of stale) {
      if (!t.ownerAgentLabel || t.status === 'done' || t.status === 'cancelled' || t.status === 'blocked') continue;
      if (handled.has(t.ownerAgentLabel)) continue;
      const r = assignmentReaction({ owner, alreadyRespawnedForTask: respawnedForTask.has(t.id), canWake: true });
      if (r !== 'respawn') continue;
      handled.add(t.ownerAgentLabel);
      markRespawned(t.ownerAgentLabel, t.id);
      started.push(t.id);
    }
    return started;
  };
  const first = sweep(doneOwner);
  const second = sweep(doneOwner);
  const third = sweep({ status: 'running', hasSession: true, busy: false });
  check('a stale assigned task asks for its owner ONCE', first.length === 1 && first[0] === 't1', first);
  check('a second sweep over the same plan starts nothing — no loop', second.length === 0, second);
  check('nor does a sweep once the agent is back up', third.length === 0, third);
  check('a blocked task never respawns its owner', !respawnedForTask.has('t3'));
  check('the other live task of the same owner is covered by the one respawn', respawnedForTask.has('t2'));
}


{
  const goals: SwarmGoal[] = [goal({ id: 'g1', status: 'active' })];
  const openTasks: SwarmTask[] = [task({ id: 't1', goalId: 'g1', status: 'assigned' })];
  const doneTasks: SwarmTask[] = [task({ id: 't1', goalId: 'g1', status: 'done', updatedAt: 20, completedAt: 20 })];
  check('a goal with an open task is not settled', !allGoalsSettled(goals, openTasks));
  check('a goal whose tasks are all done is settled', allGoalsSettled(goals, doneTasks));
  check('a goal the coordinator cancelled is settled', allGoalsSettled([goal({ id: 'g1', status: 'cancelled' })], openTasks));
  check('a swarm with no goals at all is vacuously settled', allGoalsSettled([], []));

  const clock = newBudgetClock(NOW, 0);
  const settle = (over: Partial<Parameters<typeof settleAction>[1]>, at: number) => settleAction(clock, {
    allTasksDone: true, allGoalsDone: true, allAgentsQuiet: true, allAgentsDone: false, taskCount: 1, now: at, ...over,
  });
  check('an open goal keeps the coordinator up even with every task done', settle({ allGoalsDone: false }, NOW) === null);
  check('and again a long time later — an open goal never auto-completes', settle({ allGoalsDone: false }, NOW + 60 * 60_000) === null);
  check('a still-running agent keeps the coordinator up', settle({ allAgentsQuiet: false }, NOW) === null);
  check('the first quiet tick only starts the clock', settle({}, NOW) === null);
  check('a settled swarm nudges the coordinator first', settle({}, NOW + 3 * 60_000) === 'mail-coordinator');
}
{
  const clock = newBudgetClock(NOW, 0);
  const all = (at: number) => settleAction(clock, {
    allTasksDone: true, allGoalsDone: true, allAgentsQuiet: true, allAgentsDone: true, taskCount: 2, now: at,
  });
  check('every agent finished, including the coordinator: first tick starts the clock', all(NOW) === null);
  check('and the swarm completes itself once it stays that way', all(NOW + 60_000) === 'auto-complete');
}


check('a broadcast is not typed at a builder with no task', !mayNudgeUnprompted({ role: 'builder', hasLiveTask: false }));
check('a builder holding a task still hears it', mayNudgeUnprompted({ role: 'builder', hasLiveTask: true }));
check('the coordinator always hears it', mayNudgeUnprompted({ role: 'coordinator', hasLiveTask: false }));


const pairRoster = [{ role: 'builder' as const }, { role: 'reviewer' as const }];
check('a pair agent without a task is not nudged unprompted — same rule as any worker',
  !mayNudgeUnprompted({ role: 'builder', hasLiveTask: false }) && !mayNudgeUnprompted({ role: 'reviewer', hasLiveTask: false })
  && mayNudgeUnprompted({ role: 'reviewer', hasLiveTask: true }));
check('a two-agent swarm without a coordinator can complete — either agent may say so',
  mayCompleteSwarm('reviewer', pairRoster) && mayCompleteSwarm('builder', pairRoster));
check('the coordinator still speaks for a coordinated swarm, and only it does',
  mayCompleteSwarm('coordinator', [{ role: 'coordinator' }, { role: 'builder' }])
  && !mayCompleteSwarm('builder', [{ role: 'coordinator' }, { role: 'builder' }]));
check('three coordinatorless agents are not a pair — nobody may close that swarm',
  !mayCompleteSwarm('builder', [{ role: 'builder' }, { role: 'builder' }, { role: 'reviewer' }]));
check('mail with no roster sender behind it never completes a swarm',
  !mayCompleteSwarm(undefined, pairRoster));


{
  const dead: SwarmAgent = agent({ status: 'running', sessionId: undefined, startedAt: NOW - 96 * 60_000, finishedAt: NOW - 96 * 60_000 });
  const live: SwarmAgent = agent({ status: 'running', sessionId: 't7', startedAt: NOW - 5 * 60_000 });
  check('an agent with no session is not live', !isAgentLive(dead) && isAgentLive(live));
  check('a session id with a done status is not live', !isAgentLive(agent({ status: 'done', sessionId: 't7' })));
  check('a record still claiming to run with no terminal is SHOWN as done', shownAgentStatus(dead) === 'done' && shownAgentStatus(live) === 'running');
  check('an errored agent still shows as an error', shownAgentStatus(agent({ status: 'error' })) === 'error');
  check('a dead agent holding a task says it is waiting, not working',
    agentWorkLine(dead, 'Smoke test: create plan/smoke-test.md') === 'Waiting to resume: Smoke test: create plan/smoke-test.md');
  check('a dead agent with no task says it is waiting for the next one', agentWorkLine(agent({ status: 'done' })) === IDLE_FINISH_TEXT);
  check('a live agent still shows its task as the work in hand', agentWorkLine(live, 'Ship it') === 'Ship it');
  check('a resuming agent shows why it came back', agentWorkLine(agent({ status: 'spawning', sessionId: 't9', activityText: backForTaskText('Ship it', 'task-4') }), 'Ship it') === 'Back for: Ship it');
  check('THE CLOCK STOPS AT THE MOMENT IT FINISHED', agentClock(dead, NOW) === 'done 1h 36m ago', agentClock(dead, NOW));
  check('a live agent still counts up from the start of THIS session', agentClock(live, NOW) === '5m 00s', agentClock(live, NOW));
  check('an agent that never started has no clock at all', agentClock(agent({ status: 'idle', sessionId: undefined, startedAt: undefined }), NOW) === null);
}

{
  const ws = 'lifecycle-check';
  const record: SwarmRecord = {
    workspaceId: ws, name: 'test', rootPath: 'D:\\proj', goal: 'Ship it',
    supportingKnowledge: [], selectedSkills: [], status: 'active', createdAt: NOW - 3 * 60 * 60_000,
    agents: [
      agent({ id: 'a1', label: 'Coordinator 1', role: 'coordinator', status: 'idle', sessionId: 't1', lastActivityAt: NOW - 96 * 60_000 }),
      agent({ id: 'a2', label: 'Builder 1', status: 'running', sessionId: 't2', lastActivityAt: NOW - 96 * 60_000, startedAt: NOW - 100 * 60_000 }),
      agent({ id: 'a3', label: 'Builder 2', status: 'running', sessionId: 't3', lastActivityAt: NOW - 60_000 }),
    ],
    messages: [], goals: [], tasks: [], planEventIds: [],
  };
  useSwarmStore.getState().upsertSwarm(record);
  reconcileWithLiveTerminals(new Set(['t3']), ws);
  const after = useSwarmStore.getState().swarms[ws];
  const [coord, b1, b2] = after.agents;
  check('reconcile: an agent whose terminal is gone becomes DONE', b1.status === 'done' && coord.status === 'done', [coord.status, b1.status]);
  check('reconcile: it says it is waiting for the next task', b1.activityText === IDLE_FINISH_TEXT, b1.activityText);
  check('reconcile: its session is released and remembered for a resume', b1.sessionId === undefined && b1.lastSessionId === 't2');
  check('reconcile: it is stamped as finished when it last spoke, not now', b1.finishedAt === NOW - 96 * 60_000, b1.finishedAt);
  check('reconcile: an agent whose terminal IS alive is untouched', b2.status === 'running' && b2.sessionId === 't3');
  check('reconcile: none of them is live any more except the one with a terminal',
    !isAgentLive(b1) && !isAgentLive(coord) && isAgentLive(b2));

  useSwarmStore.getState().updateAgent(ws, 'a2', { status: 'spawning', sessionId: 't9', finishedAt: undefined });
  reconcileWithLiveTerminals(new Set(['t3']), ws, new Set(['a2']));
  check('reconcile: an agent mid-spawn is skipped', useSwarmStore.getState().swarms[ws].agents[1].sessionId === 't9');

  useSwarmStore.getState().setAgentStatus(ws, 'a3', 'done');
  check('the store stamps the moment an agent finishes', typeof useSwarmStore.getState().swarms[ws].agents[2].finishedAt === 'number');
  useSwarmStore.getState().setAgentStatus(ws, 'a3', 'running');
  check('and clears it when the agent comes back', useSwarmStore.getState().swarms[ws].agents[2].finishedAt === undefined);
}

{
  const rec = (workspaceId: string, status: SwarmRecord['status'], sessionIds: Array<string | undefined>) => ({
    workspaceId, status, agents: sessionIds.map((sessionId) => ({ sessionId })),
  });
  const alive = new Set(['t2', 't5']);
  const records = [
    rec('ws-live', 'active', ['t1', 't2']),
    rec('ws-dead', 'active', ['t3', 't4']),
    rec('ws-done', 'completed', ['t5']),
    rec('ws-none', 'idle', [undefined]),
  ];
  const picked = swarmsToWatch(records, alive, new Set());
  check('adopt-to-watch: a swarm with a live terminal is picked', picked.includes('ws-live'), picked);
  check('adopt-to-watch: a swarm whose terminals all died is left as it was found', !picked.includes('ws-dead'), picked);
  check('adopt-to-watch: a completed mission retains watchers for its live terminals', picked.includes('ws-done'), picked);
  check('adopt-to-watch: an agent with no session cannot make its swarm live', !picked.includes('ws-none'), picked);
  check('adopt-to-watch: a swarm already watched or attached is not adopted twice',
    swarmsToWatch(records, alive, new Set(['ws-live', 'ws-done'])).length === 0,
    swarmsToWatch(records, alive, new Set(['ws-live', 'ws-done'])));
}


check('the coming-back chat line names the task', backChatLine('Builder 1', 'Ship it', 'task-4') === 'Builder 1 is back for: Ship it');
check('and falls back to the task id', backChatLine('Builder 1', undefined, 'task-4') === 'Builder 1 is back for task task-4');
check('the tile text for coming back matches', backForTaskText('Ship it', 'task-4') === 'Back for: Ship it' && backForTaskText(undefined, 'task-4') === 'Back for task task-4');

{
  const args = { rootPath: 'D:\\proj', agentLabel: 'Builder 1', swarmScopeId: 'abcdef12345678' };
  const briefs: Array<[string, string]> = [
    ...SWARM_ROLES.map((role) => [`${role} brief`, buildSwarmBoardPromptPrefix({
      ...args, role, goal: 'Ship it', allAgents: [{ label: 'Builder 1', role }, { label: 'Coordinator 1', role: 'coordinator' }],
    })] as [string, string]),
    ['resume brief', buildSwarmResumePrompt({ ...args, role: 'builder', fromLabel: 'Coordinator 1' })],
    ['task brief', buildSwarmTaskPrompt({ ...args, role: 'builder', taskId: 'task-4', taskTitle: 'Ship it' })],
    ['resume nudge', buildSwarmResumeCatchUpNudge({ ...args })],
    ['task nudge', buildSwarmTaskCatchUpNudge({ ...args, taskId: 'task-4', taskTitle: 'Ship it' })],
  ];
  for (const [name, text] of briefs) check(`${name} carries the shared reply-style rule`, text.includes(SWARM_REPLY_STYLE_LINE));
  check('the reply-style rule asks for two to five sentences, not one word and not an essay',
    SWARM_REPLY_STYLE_LINE.includes('between two and five sentences') && SWARM_REPLY_STYLE_LINE.includes('leave out emoji and exclamation marks'));
  const builder = buildSwarmBoardPromptPrefix({ ...args, role: 'builder', goal: 'Ship it', allAgents: [{ label: 'Builder 1', role: 'builder' }] });
  check('the brief asks for a headline, the task title and one sentence in worker_done',
    builder.includes('--type worker_done') && builder.includes("Its first line is bold and gives the task's title") && builder.includes('a real statement of the result'));
  check('the brief leaves the CLI ready in the same conversation',
    builder.includes('Leave the CLI running') && builder.includes('this very conversation'));
  check('no role brief tells an agent to exit after completion', briefs.every(([, text]) => !text.includes('exit/stop') && !text.includes('stop entirely') && !text.includes('ends your session')));
  const taskBrief = buildSwarmTaskPrompt({ ...args, role: 'builder', taskId: 'task-4', taskTitle: 'Ship it' });
  check('the task brief names the task and tells it to consume its inbox first',
    taskBrief.includes('task-4') && taskBrief.includes('Ship it') && taskBrief.includes('sp-mail check --consume'));

  const chosen = { selectedSkills: ['no-scope-creep'] };
  const wholeLife: Array<[string, string]> = [
    ['launch', buildSwarmBoardPromptPrefix({ ...args, role: 'builder', goal: 'Ship it', allAgents: [{ label: 'Builder 1', role: 'builder' }], ...chosen })],
    ['respawn for mail', buildSwarmResumePrompt({ ...args, role: 'builder', fromLabel: 'Coordinator 1', ...chosen })],
    ['back for a task', buildSwarmTaskPrompt({ ...args, role: 'builder', taskId: 'task-4', taskTitle: 'Ship it', ...chosen })],
  ];
  for (const [when, text] of wholeLife) {
    check(`the chosen skill is still in the brief at ${when}`, text.includes('**Only the assigned task:**') && text.includes('Edit only the files your task owns.'));
  }
}


function agent(over: Partial<SwarmAgent> = {}): SwarmAgent {
  return {
    id: 'a1', workspaceId: 'ws', label: 'Builder 1', role: 'builder', agentType: 'claude',
    autoApprove: false, launchMode: 'normal', status: 'idle', paneId: 'p1',
    createdAt: NOW - 60_000, lastActivityAt: NOW - 60_000, ...over,
  };
}

function task(over: Partial<SwarmTask> = {}): SwarmTask {
  return {
    id: 't1', workspaceId: 'ws', goalId: 'g1', title: 'A task', status: 'assigned',
    ownerAgentLabel: 'Builder 1', ownedFiles: [], acceptanceCriteria: [], dependsOn: [], notes: [],
    createdAt: 10, updatedAt: 10, ...over,
  };
}

function goal(over: Partial<SwarmGoal> = {}): SwarmGoal {
  return { id: 'g1', workspaceId: 'ws', title: 'A goal', status: 'active', createdAt: 1, updatedAt: 1, ...over };
}

async function checkGoalLifecycle() {
  const coordinator = agent({ id: 'coord', role: 'coordinator', label: 'Coordinator 1', sessionId: 'kept-live' });
  const completion = { id: 'completed', workspaceId: 'ws', fromAgentId: coordinator.id, fromAgentLabel: coordinator.label,
    content: 'Done', type: 'swarm_complete' as const, timestamp: NOW, read: true };
  const original: SwarmRecord = { workspaceId: 'ws', name: 'Test', rootPath: 'D:\\mock', goal: 'Original', createdAt: 1,
    status: 'completed', completedAt: NOW, agents: [coordinator], goals: [goal({ title: 'Original' })],
    tasks: [task({ status: 'done', completedAt: NOW, updatedAt: NOW })], messages: [completion], planEventIds: [] };
  let record = structuredClone(original);
  const seen = new Set<string>(); const mails: any[] = []; const wakes: any[] = []; const launches: any[] = []; const edits: any[] = []; const errors: string[] = [];
  let failSave = false;
  const store = { getState: () => ({ swarms: { ws: record },
    applyPlanEvents: (_ws: string, events: SwarmPlanEvent[]) => {
      const fresh = events.filter((e) => !seen.has(e.id)); fresh.forEach((e) => seen.add(e.id));
      const next = planFold.applyPlanEvents({ goals: record.goals, tasks: record.tasks }, fresh);
      record = { ...record, goals: next.goals, tasks: next.tasks }; return fresh;
    },
    upsertSwarm: (s: SwarmRecord) => { record = s; },
    setSwarmGoal: (_ws: string, text: string) => { record = { ...record, goal: text }; },
  }),
  subscribe: () => () => {} };
  let seq = 0;
  const event = (id: string, title: string, timestamp = NOW + 1000): SwarmPlanEvent => ({ id: `event-${++seq}`, workspaceId: 'ws',
    type: 'goal_created', timestamp, actorLabel: 'Coordinator 1', goal: { id, title, status: 'active' } });
  const imports: Record<string, unknown> = {
    '../../stores/swarm-store': { useSwarmStore: store },
    './prompts': swarmPrompts, './types': swarmTypes, './scope': swarmScope, './lifecycle': lifecycle, './plan-fold': planFold,
    './guardrails': { newBudgetClock, getBudgetMinutes: () => 30 },
    './mailbox': { sendSwarmMail: async (mail: unknown) => { mails.push(mail); return 'mail-id'; } },
    './goal-events': {
      writeGoalUpdatedEvent: async (_s: SwarmRecord, text: string, id: string) => {
        if (failSave) throw new Error('Mock disk failure'); edits.push({ id, text });
        return { ...event(id, text, NOW + 5000), type: 'goal_updated' };
      },
      writeGoalCreatedEvent: async (_s: SwarmRecord, text: string) => event('created', text),
    },
    '../../stores/toast-store': { useToastStore: { getState: () => ({ addToast: (_type: string, text: string) => errors.push(text) }) } },
    './menu-tail': { createMenuTailKeeper: () => ({}) }, '../witness-probe': { createWitnessProbe: () => ({}) },
    './agent-focus': { installAgentFocusRecorder: () => {} },
    '../browser/open-url': { registerAgentSessionSource: () => {}, installAgentUrlWatcher: () => {} },
  };
  const compiled = ts.transpileModule(readFileSync('src/renderer/lib/swarm/controller.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/import\.meta/g, '({})');
  const api: any = {};
  runInNewContext(compiled, { exports: api, require: (name: string) => imports[name] ?? {}, console, crypto });
  const ctl = api.swarmController;
  for (const name of ['resetPolicyFor', 'recordPlanInMemory', 'syncBoard', 'ensureWatchers', 'resumeStaleAssignments', 'scheduleMemoryKeep']) ctl[name] = () => {};
  ctl.wakeAgent = async (...args: unknown[]) => { wakes.push(args); return false; };
  ctl.launchAgents = async (...args: unknown[]) => { launches.push(args); };
  ctl.sendOperatorMessage = async (...args: unknown[]) => { mails.push(args); ctl.continueMission('ws'); };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const fresh = event('g2', 'New mission');
  ctl.onPlanEvents('ws', [fresh]); await tick();
  assert.equal(record.status, 'active'); assert.equal(record.completedAt, undefined);
  assert.equal(record.agents[0].sessionId, 'kept-live'); assert.equal(record.tasks[0].status, 'done');
  assert.equal(record.goal, 'New mission'); assert.equal(mails.length, 1); assert.equal(mails[0].targets[0], coordinator.label);
  assert.equal(mails[0].from, swarmTypes.SYSTEM_LABEL); assert.equal(mails[0].type, 'status');
  assert.equal(wakes.length, 1); assert.equal(launches.length, 0);
  assert(!api.isCurrentMissionFinished(record), 'Old completion cannot suppress Resume for a later goal before tasks arrive');
  ctl.onPlanEvents('ws', [fresh]); await tick(); assert.equal(mails.length, 1, 'A replay never wakes again');
  for (const ev of [event('old', 'Historical', NOW - 1000), { ...event('g1', 'Original'), type: 'goal_updated' as const, goal: { id: 'g1', status: 'completed' as const } }]) {
    record = structuredClone(original); seen.clear();
    ctl.onPlanEvents('ws', [ev]); await tick();
    assert.equal(record.status, 'completed', 'Old and status-only events cannot reopen the mission');
  }
  for (const guard of ['watchOnly', 'halted']) {
    record = structuredClone(original); seen.clear(); ctl[guard].add('ws');
    ctl.onPlanEvents('ws', [event('guarded', 'Guarded goal')]); await tick();
    assert.equal(record.status, 'completed'); assert.equal(mails.length, 1);
    ctl[guard].delete('ws');
  }
  record = structuredClone(original); record.agents[0].sessionId = undefined; record.agents[0].status = 'done'; seen.clear();
  ctl.onPlanEvents('ws', [event('restart', 'Resume coordinator')]); await tick();
  assert.equal(launches.length, 1); assert.equal(launches[0][1][0], coordinator.id); assert.equal(launches[0][2].resumeSessions, true);
  assert.equal(wakes.length, 1, 'An absent terminal is never typed into');
  await ctl.rebrief('ws', 'Updated latest goal');
  assert.equal(edits[0].id, 'restart', 'Re-brief updates the latest goal, never the seed goal');
  assert.equal(record.goals.find((g) => g.id === 'g1')!.title, 'Original');
  assert.equal(planFold.goalHistory(record.goals).filter((g) => g.goalId === 'restart').length, 2);
  const beforeFailure = record.goal; const mailCount = mails.length; failSave = true;
  await ctl.rebrief('ws', 'Must not appear');
  assert.equal(record.goal, beforeFailure); assert.equal(mails.length, mailCount); assert.equal(errors.length, 1);
  console.log('ok   actual goal lifecycle: new work reopens, preserves live sessions and history, sends one status mail and gated wake, resumes absent coordinator, skips old/replayed/status-only/guarded events, rebrief edits latest durably');
}

void checkGoalLifecycle().then(() => {
  if (failed > 0) { console.error(`\n${failed} lifecycle checks failed.`); process.exitCode = 1; }
  else console.log('\nAll lifecycle checks passed.');
}).catch((e) => { console.error(e); process.exitCode = 1; });
