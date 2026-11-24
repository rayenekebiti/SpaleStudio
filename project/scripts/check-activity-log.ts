#!/usr/bin/env tsx

import {
  GROUP_WINDOW_MS, MAX_ACTIVITY_ENTRIES, WORKING_QUIET_MS,
  UNSIGNED_LABEL,
  channelOf, collapsedLabel, dayLabel, filterActivity, groupActivity, mergeActivity,
  readActivity, readSubagents, spanText, terminalExit,
} from '../src/renderer/lib/swarm/activity-log';
import type { ActivityEntry, ActivitySnapshot, SubagentLike } from '../src/renderer/lib/swarm/activity-log';
import type { SwarmAgent, SwarmGoal, SwarmMessage, SwarmRecord, SwarmTask } from '../src/renderer/lib/swarm/types';

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
}

const WS = 'ws-1';
const T0 = Date.UTC(2026, 7, 20, 9, 0, 0);
const min = (n: number) => T0 + n * 60_000;

function agent(over: Partial<SwarmAgent> & { id: string; label: string }): SwarmAgent {
  return {
    workspaceId: WS,
    role: 'builder',
    agentType: 'claude',
    autoApprove: false,
    launchMode: 'normal',
    status: 'idle',
    paneId: `pane-${over.id}`,
    createdAt: T0,
    lastActivityAt: T0,
    ...over,
  };
}

function task(over: Partial<SwarmTask> & { id: string; title: string }): SwarmTask {
  return {
    workspaceId: WS,
    goalId: 'goal-primary',
    status: 'open',
    ownedFiles: [],
    acceptanceCriteria: [],
    dependsOn: [],
    notes: [],
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

function goal(over: Partial<SwarmGoal> & { id: string; title: string }): SwarmGoal {
  return { workspaceId: WS, status: 'active', createdAt: T0, updatedAt: T0, ...over };
}

function mail(over: Partial<SwarmMessage> & { id: string; fromAgentLabel: string }): SwarmMessage {
  return {
    workspaceId: WS,
    fromAgentId: 'a1',
    content: 'hello',
    timestamp: T0,
    type: 'message',
    read: false,
    ...over,
  };
}

function record(over: Partial<SwarmRecord> = {}): SwarmRecord {
  return {
    workspaceId: WS,
    name: 'test',
    rootPath: 'D:/proj',
    goal: 'Ship it',
    supportingKnowledge: [],
    selectedSkills: [],
    status: 'active',
    createdAt: T0,
    agents: [],
    messages: [],
    goals: [],
    tasks: [],
    planEventIds: [],
    ...over,
  };
}

const say = (e: ActivityEntry) => `${e.actorLabel} ${e.predicate}${e.object ? ` ${e.object}` : ''}`;
const ids = (list: ActivityEntry[]) => list.map((e) => e.id);

{
  const base = record({
    agents: [
      agent({ id: 'a1', label: 'Coordinator 1', role: 'coordinator', status: 'done', startedAt: min(0), finishedAt: min(6) }),
      agent({ id: 'a2', label: 'Builder 1', status: 'error', startedAt: min(1), finishedAt: min(4), errorMessage: 'tsc exploded' }),
    ],
    messages: [mail({ id: 'm1', fromAgentLabel: 'Builder 1', toAgentLabel: 'Coordinator 1', timestamp: min(3) })],
    goals: [goal({ id: 'goal-primary', title: 'Ship it', createdBy: 'SpaleStudio' })],
    tasks: [task({
      id: 't1', title: 'Wire the roster', createdBy: 'Coordinator 1', ownerAgentLabel: 'Builder 1',
      status: 'done', createdAt: min(1), updatedAt: min(5), completedAt: min(5), updatedBy: 'Builder 1',
      notes: [{ id: 'n1', agentLabel: 'Builder 1', text: 'tests pass', timestamp: min(5) }],
    })],
  });

  const first = readActivity(null, base, min(10));
  const words = first.entries.map(say);
  check('the backfill reads the whole record', first.entries.length >= 7, String(first.entries.length));
  check('an agent that started says so', words.includes('Coordinator 1 started'), words.join(' | '));
  check('an agent that finished releases its terminal', words.some((w) => w.startsWith('Coordinator 1 finished and released')), words.join(' | '));
  check('an agent that died says what killed it', first.entries.some((e) => e.kind === 'error' && e.actorLabel === 'Builder 1' && e.detail === 'tsc exploded'));
  check('mail names its recipient', words.includes('Builder 1 sent mail to Coordinator 1'), words.join(' | '));
  const broadcast = readActivity(null, record({
    messages: [mail({ id: 'b1', fromAgentLabel: '@operator', toAgentLabel: '@all' }), mail({ id: 'b2', fromAgentLabel: '@operator', toAgentLabel: null })],
  }), min(9)).entries;
  check('a broadcast is addressed to everyone, never to "@all"', broadcast.length === 2 && broadcast.every((e) => e.predicate === 'sent mail to everyone'), broadcast.map(say).join(' | '));
  check('and the operator is named as you', readActivity(null, record({ messages: [mail({ id: 'b3', fromAgentLabel: 'Scout 1', toAgentLabel: '@operator' })] }), min(9)).entries[0]?.predicate === 'sent mail to you');
  check('the goal is credited to the swarm itself', first.entries.some((e) => e.kind === 'goal' && e.actor === 'system' && e.object === 'Ship it'));
  check('a task is created and finished by name', words.includes('Coordinator 1 created task Wire the roster') && words.includes('Builder 1 finished Wire the roster'), words.join(' | '));
  check('a note carries its text', first.entries.some((e) => e.kind === 'note' && e.detail === 'tests pass'));
  check('nothing is dated to the moment it was opened', first.entries.every((e) => e.at <= min(6)));

  const again = readActivity(first.snapshot, base, min(10));
  check('re-reading an unchanged record says nothing', again.entries.length === 0, String(again.entries.length));

  const merged = mergeActivity(mergeActivity([], first.entries), first.entries);
  check('the log is ascending', merged.every((e, i) => i === 0 || merged[i - 1].at <= e.at));
  check('merging the same entries twice does not double them', merged.length === first.entries.length, `${merged.length} vs ${first.entries.length}`);

  const reseed = readActivity(null, base, min(30));
  check('a re-seed produces the same ids', JSON.stringify(ids(reseed.entries).sort()) === JSON.stringify(ids(first.entries).sort()));
}

{
  let snap: ActivitySnapshot | null = null;
  const a = agent({ id: 'a1', label: 'Scout 1', role: 'scout', status: 'spawning', sessionId: 's1', startedAt: min(0), lastActivityAt: min(0) });
  let rec = record({ agents: [a] });

  const seeded = readActivity(snap, rec, min(0));
  snap = seeded.snapshot;

  rec = record({ agents: [{ ...a, status: 'running', lastActivityAt: min(1) }] });
  const run = readActivity(snap, rec, min(1));
  snap = run.snapshot;
  check('spawning to running is not a second beginning', run.entries.length === 0, run.entries.map(say).join(' | '));

  rec = record({ agents: [{ ...a, status: 'error', sessionId: undefined, lastActivityAt: min(2), finishedAt: min(2), errorMessage: 'no such file' }] });
  const bad = readActivity(snap, rec, min(2));
  snap = bad.snapshot;
  check('an error is one entry that says what happened', bad.entries.length === 1 && bad.entries[0]?.kind === 'error' && bad.entries[0]?.detail === 'no such file');
  check('an error entry is toned bad, so Errors catches it', channelOf(bad.entries[0]) === 'error');

  rec = record({ agents: [{ ...a, status: 'error', sessionId: undefined, finishedAt: min(2) }, agent({ id: 'a2', label: 'Reviewer 1', role: 'reviewer', createdAt: min(3) })] });
  const joined = readActivity(snap, rec, min(3));
  check('a new roster member is announced once', joined.entries.length === 1 && joined.entries[0]?.predicate === 'joined the roster', joined.entries.map(say).join(' | '));
}

{
  const live = (text: string, at: number): SwarmRecord => record({
    agents: [agent({ id: 'a1', label: 'Builder 1', status: 'running', sessionId: 's1', startedAt: min(0), activityText: text, lastActivityAt: at })],
  });

  let snap: ActivitySnapshot | null = readActivity(null, live('reading files', min(0)), min(0)).snapshot;
  const soon = readActivity(snap, live('writing files', min(0) + 5_000), min(0) + 5_000);
  snap = soon.snapshot;
  check('a second progress line five seconds later is dropped', soon.entries.length === 0, soon.entries.map(say).join(' | '));

  const later = readActivity(snap, live('running tests', min(0) + WORKING_QUIET_MS + 1_000), min(0) + WORKING_QUIET_MS + 1_000);
  check('once the quiet period is over it speaks again', later.entries.length === 1 && later.entries[0]?.detail === 'running tests', later.entries.map(say).join(' | '));
  check('a progress line reads as work in progress', later.entries[0]?.predicate === 'is working');
}

{
  const ref = { id: 'a1', label: 'Builder 1', role: 'builder' as const };
  const exited = terminalExit(ref, 0, min(2));
  const finished: ActivityEntry = {
    id: 'ae:a1:x', at: min(2) + 900, kind: 'finished', tone: 'info', agentId: 'a1',
    actorLabel: 'Builder 1', role: 'builder', actor: 'agent', predicate: 'finished and released its terminal',
  };
  const one = mergeActivity(mergeActivity([], [exited]), [finished]);
  check('a clean exit and the status that follows it are one line', one.length === 1, String(one.length));
  check('the better wording wins', one[0]?.kind === 'finished', one[0]?.predicate);

  const crashed = terminalExit(ref, 137, min(2));
  const errored: ActivityEntry = { ...finished, id: 'ae:a1:y', kind: 'error', tone: 'bad', predicate: 'hit an error', detail: 'killed' };
  const two = mergeActivity(mergeActivity([], [crashed]), [errored]);
  check('a crash and its error are also one line', two.length === 1, String(two.length));
  check('the exit code survives', two[0]?.predicate === 'exited with code 137', two[0]?.predicate);
  check('and it borrows the message the code did not carry', two[0]?.detail === 'killed', String(two[0]?.detail));

  const far = mergeActivity(mergeActivity([], [exited]), [{ ...finished, id: 'ae:a1:z', at: min(9) }]);
  check('endings a minute apart are two endings', far.length === 2, String(far.length));

  const capped = mergeActivity([], Array.from({ length: MAX_ACTIVITY_ENTRIES + 40 }, (_, i) => ({
    ...finished, id: `x${i}`, at: min(0) + i * 1000, agentId: undefined, kind: 'working' as const,
  })));
  check('the log is capped from the front', capped.length === MAX_ACTIVITY_ENTRIES && capped[0]?.id === 'x40', `${capped.length} ${capped[0]?.id}`);
}

{
  const agents = [{ id: 'a1', label: 'Builder 1', role: 'builder' as const }];
  const running: SubagentLike = { id: 'a1:s1', parentAgentId: 'a1', label: 'code-review', startedAt: min(1) };
  const start = readSubagents(null, { a1: [running] }, agents);
  check('a spawned sub-agent is named', start.entries.length === 1 && say(start.entries[0]) === 'Builder 1 spawned sub-agent code-review', start.entries.map(say).join(' | '));

  const same = readSubagents(start.seen, { a1: [running] }, agents);
  check('the same sub-agent is not spawned twice', same.entries.length === 0);

  const done = readSubagents(start.seen, { a1: [{ ...running, endedAt: min(1) + 72_000 }] }, agents);
  check('and it is seen finishing, with how long it took', done.entries.length === 1 && done.entries[0]?.detail === 'ran for 1m 12s', String(done.entries[0]?.detail));

  const gone = readSubagents(done.seen, {}, agents);
  check('a sub-agent dropped from the store raises nothing further', gone.entries.length === 0);

  const orphan = readSubagents(null, { 'a-gone': [{ ...running, id: 'x', parentAgentId: 'a-gone' }] }, agents);
  check('a sub-agent whose tile has left the roster is skipped', orphan.entries.length === 0);
  check('spanText writes the ladder the swarm uses elsewhere', spanText(48_000) === '48s' && spanText(72_000) === '1m 12s' && spanText(7_500_000) === '2h 5m');
}

{
  const line = (id: string, at: number, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
    id, at, kind: 'task', tone: 'role', agentId: 'a1', actorLabel: 'Coordinator 1', role: 'coordinator', actor: 'agent',
    predicate: 'created task', object: `Task ${id}`, collapse: { key: 'task-created', label: '{n} tasks created' }, ...over,
  });
  const burst = [line('t1', min(0)), line('t2', min(0) + 2_000), line('t3', min(0) + 4_000)];
  const days = groupActivity(burst, min(20));
  check('one actor inside a minute is one group', days.length === 1 && days[0]?.groups.length === 1, JSON.stringify(days.map((d) => d.groups.length)));
  check('the group counts what it folded', days[0]?.groups[0]?.count === 3);
  check('a burst of one predicate is one line', days[0]?.groups[0]?.items.length === 1 && days[0]?.groups[0]?.items[0]?.count === 3);
  check('and it says how many', collapsedLabel(days[0]?.groups[0]?.items[0]) === '3 tasks created', String(collapsedLabel(days[0]?.groups[0]?.items[0])));
  check('a collapsed line drops the one title it cannot speak for', days[0]?.groups[0]?.items[0]?.object === undefined);

  const mixed = groupActivity([
    line('t1', min(0)),
    line('m1', min(0) + 1_000, { kind: 'mail', predicate: 'sent mail to Builder 1', object: undefined, collapse: { key: 'mail:Builder 1', label: '{n} messages to Builder 1' } }),
    line('t2', min(0) + 2_000),
  ], min(20));
  check('a different predicate breaks the collapse', mixed[0]?.groups[0]?.items.length === 3, String(mixed[0]?.groups[0]?.items.length));

  const spread = groupActivity([line('t1', min(0)), line('t2', min(0) + GROUP_WINDOW_MS + 1_000)], min(20));
  check('a gap longer than the window starts a new group', spread[0]?.groups.length === 2, String(spread[0]?.groups.length));

  const twoActors = groupActivity([line('t1', min(0)), line('t2', min(0) + 1_000, { agentId: 'a2', actorLabel: 'Builder 1', role: 'builder' })], min(20));
  check('a different actor starts a new group', twoActors[0]?.groups.length === 2);

  const overnight = groupActivity([line('t1', T0 - 86_400_000), line('t2', T0)], T0);
  check('a day boundary always splits, however close the entries', overnight.length === 2, String(overnight.length));
  check('the newest day is last, because the timeline reads downwards', overnight[1]?.label === 'Today' && overnight[0]?.label === 'Yesterday', `${overnight[0]?.label} / ${overnight[1]?.label}`);
  check('dayLabel names today and yesterday', dayLabel(T0, T0) === 'Today' && dayLabel(T0 - 86_400_000, T0) === 'Yesterday');
}

{
  const base = record({
    agents: [agent({ id: 'a1', label: 'Coordinator 1', role: 'coordinator', startedAt: min(0) }), agent({ id: 'a2', label: 'Builder 1', startedAt: min(0) })],
    messages: [
      mail({ id: 'm1', fromAgentLabel: 'Coordinator 1', toAgentLabel: 'Builder 1', timestamp: min(1) }),
      mail({ id: 'm2', fromAgentLabel: 'Builder 1', toAgentLabel: '@operator', type: 'escalation', content: 'need a decision', timestamp: min(2) }),
    ],
    goals: [goal({ id: 'g1', title: 'Ship it', createdBy: 'Coordinator 1' })],
    tasks: [
      task({ id: 't1', title: 'A', createdBy: 'Coordinator 1', createdAt: min(1) }),
      task({ id: 't2', title: 'B', createdBy: 'Coordinator 1', createdAt: min(1), updatedAt: min(3), status: 'blocked', blockedReason: 'waiting on the frame', updatedBy: 'Builder 1' }),
    ],
  });
  const all = readActivity(null, base, min(9)).entries;
  const channels = all.map(channelOf);
  check('every entry answers to exactly one chip', channels.every((c) => c === 'agent' || c === 'task' || c === 'mail' || c === 'error'));
  check('an escalation is filed under Errors, not Mail', all.some((e) => e.kind === 'mail' && channelOf(e) === 'error'));
  check('a blocked task is filed under Errors, not Tasks', all.some((e) => e.kind === 'task' && e.object === 'B' && channelOf(e) === 'error'));
  check('a plain message stays under Mail', all.some((e) => e.kind === 'mail' && channelOf(e) === 'mail'));
  check('an agent starting stays under the agent chip', all.some((e) => e.kind === 'started' && channelOf(e) === 'agent'));

  check('All keeps everything', filterActivity(all, { kind: 'all' }).length === all.length);
  const mine = filterActivity(all, { kind: 'agent', agentId: 'a2' });
  check('one agent keeps only its own lines', mine.length > 0 && mine.every((e) => e.agentId === 'a2'), String(mine.length));
  const errs = filterActivity(all, { kind: 'channel', channel: 'error' });
  check('Errors gathers the escalation and the blocked task', errs.length === 2, String(errs.length));
  check('the filters partition the log', filterActivity(all, { kind: 'channel', channel: 'task' }).length
    + filterActivity(all, { kind: 'channel', channel: 'mail' }).length
    + filterActivity(all, { kind: 'channel', channel: 'error' }).length
    + filterActivity(all, { kind: 'channel', channel: 'agent' }).length === all.length);
}

{
  const unsigned = record({
    agents: [agent({ id: 'a1', label: 'Builder 1', startedAt: min(0) })],
    messages: [mail({ id: 'm1', fromAgentLabel: UNSIGNED_LABEL, toAgentLabel: 'Builder 1', timestamp: min(1) })],
    goals: [goal({ id: 'g1', title: 'Ship it', createdBy: UNSIGNED_LABEL })],
    tasks: [task({
      id: 't1', title: 'Lifecycle check', createdBy: UNSIGNED_LABEL, ownerAgentLabel: 'Builder 1',
      createdAt: min(1), updatedAt: min(1),
      notes: [{ id: 'n1', agentLabel: UNSIGNED_LABEL, text: 'ran it', timestamp: min(2) }],
    })],
  });
  const rows = readActivity(null, unsigned, min(9)).entries;
  check('an unsigned event is never signed with the sentinel', rows.every((e) => e.actorLabel.toLowerCase() !== UNSIGNED_LABEL), rows.map((e) => e.actorLabel).join(' | '));
  const said = rows.filter((e) => e.kind === 'task' || e.kind === 'goal' || e.kind === 'note' || e.kind === 'mail');
  check('an unsigned task, goal, note and message all speak as the swarm', said.length === 4 && said.every((e) => e.actor === 'system' && e.actorLabel === 'SpaleStudio'), said.map((e) => `${e.actor}:${e.actorLabel}`).join(' | '));
  check('the entry itself is kept, because the work behind it is real', said.some((e) => e.object === 'Lifecycle check'));
  check('an unsigned row offers no tile to select, so it is not a dead link', said.every((e) => e.agentId === undefined));

  const named = record({
    agents: [agent({ id: 'a9', label: 'unknown', role: 'scout', startedAt: min(0) })],
    tasks: [task({ id: 't9', title: 'Real work', createdBy: 'unknown', createdAt: min(1) })],
  });
  const real = readActivity(null, named, min(9)).entries.find((e) => e.kind === 'task');
  check('an agent genuinely called that keeps its name, colour and tile', !!real && real.actor === 'agent' && real.actorLabel === 'unknown' && real.agentId === 'a9' && real.role === 'scout', JSON.stringify(real && { actor: real.actor, label: real.actorLabel, id: real.agentId }));

  const orphanSub = readSubagents(null, { 'a-gone': [{ id: 'a-gone:s1', parentAgentId: 'a-gone', label: 'Explore', startedAt: min(1) }] }, [{ id: 'a1', label: 'Builder 1', role: 'builder' }]);
  check('a sub-agent whose parent has left the roster raises nothing at all', orphanSub.entries.length === 0);
  const exit = terminalExit({ id: 'a1', label: 'Builder 1', role: 'builder' }, 0, min(3));
  check('a terminal exit is signed from the roster, never by a session id', exit.actorLabel === 'Builder 1' && exit.agentId === 'a1');

  const everything = [
    ...rows,
    ...readSubagents(null, { a1: [{ id: 'a1:s1', parentAgentId: 'a1', label: 'Explore', startedAt: min(1), endedAt: min(2) }] }, [{ id: 'a1', label: 'Builder 1', role: 'builder' }]).entries,
    exit,
  ].sort((a, b) => a.at - b.at);
  const signed = (label: string) => label.trim().length > 0 && label.toLowerCase() !== UNSIGNED_LABEL;
  check('no source anywhere can put the sentinel on a row', everything.every((e) => signed(e.actorLabel)), everything.map((e) => e.actorLabel).join(' | '));
  check('and every group the pane draws is signed by somebody', groupActivity(everything, min(9)).every((d) => d.groups.every((g) => signed(g.actorLabel))));
}


console.log(failed === 0 ? '\nAll activity-log checks passed.' : `\n${failed} activity-log check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
