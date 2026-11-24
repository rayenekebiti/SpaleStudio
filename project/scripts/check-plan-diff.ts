#!/usr/bin/env tsx

import type { BoardStatus, BoardTask } from '../src/shared/types';
import type { SwarmGoal, SwarmTask } from '../src/renderer/lib/swarm/types';
import {
  PLAN_CARD_MAX_ITEMS, PLAN_CARD_MAX_MS, PLAN_CARD_MAX_STACK, PLAN_CARD_MIN_MS,
  boardSnapshot, diffBoard, diffPlan, mergePlanCards, planCardDuration, planCardSections, taskChangeHistory,
  type PlanCard, type PlanChangeGroup, type PlanSnapshot,
} from '../src/renderer/lib/swarm/plan-diff';

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
}

const WS = 'ws';

function task(over: Partial<SwarmTask> & { id: string }): SwarmTask {
  return {
    workspaceId: WS, goalId: 'goal-primary', title: `Task ${over.id}`, status: 'open',
    ownedFiles: [], acceptanceCriteria: [], dependsOn: [], notes: [],
    createdAt: 1, updatedAt: 1, ...over,
  };
}

function goal(over: Partial<SwarmGoal> & { id: string }): SwarmGoal {
  return { workspaceId: WS, title: `Goal ${over.id}`, status: 'active', createdAt: 1, updatedAt: 1, ...over };
}

const empty: PlanSnapshot = { goals: [], tasks: [] };

function group(groups: PlanChangeGroup[], actor: string): PlanChangeGroup | undefined {
  return groups.find((g) => g.actor === actor);
}


{
  const before: PlanSnapshot = { goals: [goal({ id: 'g1' })], tasks: [] };
  const after: PlanSnapshot = {
    goals: before.goals,
    tasks: [task({ id: 't1', title: 'Wire the diff', createdBy: 'Builder 1', updatedBy: 'Builder 1', ownerAgentLabel: 'Builder 2', updatedAt: 5 })],
  };
  const g = group(diffPlan(before, after), 'Builder 1');
  check('added: a new task is one ADDED line, credited to whoever created it',
    !!g && g.items.length === 1 && g.items[0].kind === 'added' && g.items[0].title === 'Wire the diff');
  check('added: the owner rides along as the line\'s detail', g?.items[0].detail === 'Builder 2');
}

{
  const before: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'building', createdBy: 'Coordinator 1', updatedBy: 'Coordinator 1' })] };
  const done: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'done', createdBy: 'Coordinator 1', updatedBy: 'Builder 1', completedAt: 9 })] };
  const g = group(diffPlan(before, done), 'Builder 1');
  check('done: a completed task is credited to the agent that completed it, not the one that wrote it',
    !!g && g.items.length === 1 && g.items[0].kind === 'done' && g.items[0].at === 9,
    JSON.stringify(diffPlan(before, done)));

  const cancelled: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'cancelled', updatedBy: 'Coordinator 1' })] };
  check('removed: cancelling a task is a REMOVED line',
    group(diffPlan(before, cancelled), 'Coordinator 1')?.items[0].kind === 'removed');

  const blocked: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'blocked', blockedReason: 'needs the API key', updatedBy: 'Builder 2' })] };
  const b = group(diffPlan(before, blocked), 'Builder 2');
  check('blocked: the line carries the reason', b?.items[0].kind === 'blocked' && b?.items[0].detail === 'needs the API key');

  const working: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'review', updatedBy: 'Builder 1' })] };
  check('a working status is not a plan change and says nothing', diffPlan(before, working).length === 0);

  check('nothing changed, nothing to say', diffPlan(before, before).length === 0);
}

{
  const base = task({ id: 't1', title: 'Ship it', notes: [{ id: 'n1', agentLabel: 'Builder 1', text: 'first', timestamp: 2 }] });
  const before: PlanSnapshot = { goals: [], tasks: [base] };
  const after: PlanSnapshot = {
    goals: [],
    tasks: [{ ...base, notes: [...base.notes, { id: 'n2', agentLabel: 'Scout 1', text: 'the parser is in lib', timestamp: 7 }] }],
  };
  const g = group(diffPlan(before, after), 'Scout 1');
  check('note: a new note is credited to whoever wrote the note, not the task',
    !!g && g.items.length === 1 && g.items[0].kind === 'note' && g.items[0].detail === 'the parser is in lib');
  check('note: the line keeps the task title so the quote has something to hang on', g?.items[0].title === 'Ship it');

  const many = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, agentLabel: 'Builder 1', text: `note ${i}`, timestamp: i }));
  const full: PlanSnapshot = { goals: [], tasks: [task({ id: 't2', notes: many })] };
  const rolled: PlanSnapshot = { goals: [], tasks: [task({ id: 't2', notes: [...many.slice(1), { id: 'n20', agentLabel: 'Builder 1', text: 'the newest', timestamp: 21 }] })] };
  const r = group(diffPlan(full, rolled), 'Builder 1');
  check('note: a rolled note list of the same length still reports the one new note',
    !!r && r.items.length === 1 && r.items[0].detail === 'the newest');
}

{
  const after: PlanSnapshot = { goals: [goal({ id: 'g1', title: 'Ship the card', createdBy: 'Coordinator 1' })], tasks: [] };
  check('goals count too: a new goal is an ADDED line',
    group(diffPlan(empty, after), 'Coordinator 1')?.items[0].entity === 'goal');

  const seeded: PlanSnapshot = { goals: [goal({ id: 'goal-primary', createdBy: 'SpaleStudio', updatedBy: 'SpaleStudio' })], tasks: [] };
  check('the swarm setting its own primary goal is not an agent changing the plan',
    diffPlan(empty, seeded).length === 0);
}

{
  const before: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'building', updatedBy: 'Builder 1' })] };
  const after: PlanSnapshot = {
    goals: [],
    tasks: [
      task({ id: 't1', status: 'done', updatedBy: 'Builder 1', updatedAt: 10 }),
      task({ id: 't2', title: 'New work', createdBy: 'Coordinator 1', updatedBy: 'Coordinator 1', updatedAt: 11 }),
    ],
  };
  const groups = diffPlan(before, after);
  check('two agents changing the plan in one read produce one group each',
    groups.length === 2 && !!group(groups, 'Builder 1') && !!group(groups, 'Coordinator 1'));
}

{
  const before: PlanSnapshot = { goals: [], tasks: [task({ id: 't1', status: 'building' }), task({ id: 't2', status: 'building' })] };
  const after: PlanSnapshot = {
    goals: [],
    tasks: [
      task({ id: 't1', status: 'done', updatedBy: 'Builder 1' }),
      task({ id: 't2', status: 'blocked', blockedReason: 'waiting', updatedBy: 'Builder 1' }),
      task({ id: 't3', title: 'Third', createdBy: 'Builder 1', updatedBy: 'Builder 1' }),
    ],
  };
  const g = group(diffPlan(before, after), 'Builder 1')!;
  check('one actor, one group, sections in reading order',
    g.items.map((i) => i.kind).join(',') === 'added,done,blocked', g.items.map((i) => i.kind).join(','));
}

{
  const own: PlanSnapshot = { goals: [], tasks: [task({ id: 't9', createdBy: 'Builder 1', updatedBy: 'Builder 1', ownerAgentLabel: 'Builder 1' })] };
  check('added: an owner who is the author is not said twice',
    group(diffPlan(empty, own), 'Builder 1')?.items[0].detail === undefined);
}


const COLUMN_LABEL: Record<BoardStatus, string> = {
  todo: 'To do', doing: 'In progress', review: 'In review', done: 'Complete', cancelled: 'Cancelled',
};

function boardTask(id: string, status: BoardStatus, title = `Task ${id}`): BoardTask {
  return { id, projectId: 'p1', title, status, sortOrder: 0, createdAt: '', updatedAt: '' };
}

const boardOpts = {
  isOwn: () => false,
  columnLabel: (s: BoardStatus) => COLUMN_LABEL[s],
  actor: 'Demo board',
};

{
  const before = boardSnapshot([boardTask('a', 'todo'), boardTask('b', 'doing')]);
  const after = [boardTask('a', 'review'), boardTask('b', 'done'), boardTask('c', 'todo', 'Brand new')];
  const g = diffBoard(before, after, boardOpts, 100)[0];
  check('board: the card is headed by whatever the caller calls the board', g?.actor === 'Demo board');
  const kinds = g.items.map((i) => `${i.kind}:${i.title}:${i.detail ?? ''}`);
  check('board: a move names the column it landed in, by the board\'s own label',
    kinds.includes('moved:Task a:In review'), kinds.join(' | '));
  check('board: reaching Complete is DONE, and says nothing more than that', kinds.includes('done:Task b:'));
  check('board: a task that appeared says which column it appeared in', kinds.includes('added:Brand new:To do'));

  const gone = diffBoard(before, [boardTask('a', 'todo')], boardOpts, 100)[0];
  check('board: a deleted task is a REMOVED line', gone.items.length === 1 && gone.items[0].kind === 'removed' && gone.items[0].id === 'b');

  const cancelled = diffBoard(before, [boardTask('a', 'cancelled'), boardTask('b', 'doing')], boardOpts, 100)[0];
  check('board: cancelling is REMOVED, not a move', cancelled.items[0].kind === 'removed');

  check('board: nothing moved, nothing said', diffBoard(before, [boardTask('a', 'todo'), boardTask('b', 'doing')], boardOpts, 100).length === 0);
}

{
  const mine = new Set(['a']);
  const before = boardSnapshot([boardTask('a', 'todo'), boardTask('b', 'todo')]);
  const after = [boardTask('a', 'done'), boardTask('b', 'done')];
  const g = diffBoard(before, after, { ...boardOpts, isOwn: (id) => mine.has(id) }, 100)[0];
  check('board: what the person did with their own hands is not announced back at them',
    g.items.length === 1 && g.items[0].id === 'b', g.items.map((i) => i.id).join(','));

  const onlyMine = diffBoard(before, [boardTask('a', 'done'), boardTask('b', 'todo')], { ...boardOpts, isOwn: (id) => mine.has(id) }, 100);
  check('board: a read that only contains your own edits raises no card at all', onlyMine.length === 0);
}


let minted = 0;
const mint = () => `card-${++minted}`;

function line(actor: string, id: string, title = id): PlanChangeGroup {
  return { actor, at: 1, items: [{ kind: 'added', entity: 'task', id, title, at: 1 }] };
}

{
  minted = 0;
  const first = mergePlanCards([], [line('Builder 1', 't1')], 1_000, mint);
  check('a change with no card up mints one', first.length === 1 && first[0].actor === 'Builder 1');

  const grown = mergePlanCards(first, [line('Builder 1', 't2')], 4_000, mint);
  check('same actor while their card is still up: one card, two lines',
    grown.length === 1 && grown[0].items.length === 2, `${grown.length} cards`);
  check('same actor: the card keeps its identity, so nothing re-animates from scratch',
    grown[0].id === first[0].id && grown[0].createdAt === first[0].createdAt);
  check('same actor: the clock restarts from the newest line', grown[0].updatedAt === 4_000);
  check('the new line starts its own stagger at zero rather than continuing the batch before it',
    grown[0].items[0].seq === 0 && grown[0].items[1].seq === 0);

  const two = mergePlanCards(grown, [line('Scout 1', 't3')], 5_000, mint);
  check('a different actor gets a card of their own', two.length === 2);
  check('the newest card is first, so the stack grows upward', two[0].actor === 'Scout 1');

  const crowd = ['A', 'B', 'C', 'D', 'E'].reduce(
    (open, actor, i) => mergePlanCards(open, [line(actor, `x${i}`)], 6_000 + i, mint),
    [] as PlanCard[],
  );
  check('the stack is capped, and it is the oldest card that goes',
    crowd.length === PLAN_CARD_MAX_STACK && crowd[0].actor === 'E' && !crowd.some((c) => c.actor === 'A'),
    crowd.map((c) => c.actor).join(','));

  const afterExpiry = mergePlanCards([], [line('Builder 1', 't4')], 30_000, mint);
  check('once a card has left, the same actor starts a fresh one',
    afterExpiry.length === 1 && afterExpiry[0].id !== first[0].id);
}

{
  minted = 0;
  const one = mergePlanCards([], [line('Builder 1', 't1')], 1_000, mint);
  const again = mergePlanCards(one, [line('Builder 1', 't1')], 1_100, mint);
  check('the same line seen twice is still one line', again[0].items.length === 1);
  check('a read that adds nothing new does not restart the clock', again[0].updatedAt === 1_000);
  check('a read that adds nothing new hands back the very same stack', again === one);
  check('an empty read leaves the stack exactly as it was', mergePlanCards(one, [], 2_000, mint) === one);
}

{
  minted = 0;
  const many: PlanChangeGroup = {
    actor: 'Coordinator 1', at: 1,
    items: Array.from({ length: PLAN_CARD_MAX_ITEMS + 3 }, (_, i) => ({
      kind: 'added' as const, entity: 'task' as const, id: `t${i}`, title: `Task ${i}`, at: 1,
    })),
  };
  const card = mergePlanCards([], [many], 1_000, mint)[0];
  check('a card that overflows keeps the newest lines and counts the rest',
    card.items.length === PLAN_CARD_MAX_ITEMS && card.dropped === 3 && card.items[0].title === 'Task 3',
    `${card.items.length} items, ${card.dropped} dropped`);
}


check('one line gets the floor', planCardDuration(1) === PLAN_CARD_MIN_MS);
check('more lines get more time', planCardDuration(4) > planCardDuration(2));
check('a full card is capped', planCardDuration(40) === PLAN_CARD_MAX_MS);
check('an empty card still gets the floor rather than no time at all', planCardDuration(0) === PLAN_CARD_MIN_MS);

{
  const card: PlanCard = {
    id: 'c', actor: 'Builder 1', createdAt: 0, updatedAt: 0, dropped: 0,
    items: [
      { kind: 'note', entity: 'task', id: 't1', title: 'A', detail: 'x', at: 1, seq: 0 },
      { kind: 'added', entity: 'task', id: 't2', title: 'B', at: 1, seq: 1 },
      { kind: 'done', entity: 'task', id: 't3', title: 'C', at: 1, seq: 2 },
    ],
  };
  const sections = planCardSections(card);
  check('only the sections that have something are drawn, in reading order',
    sections.map((s) => s.kind).join(',') === 'added,done,note', sections.map((s) => s.kind).join(','));
}

{
  const legacy = task({ id: 'old', status: 'building', createdBy: 'Builder 1', updatedBy: 'Builder 1' });
  delete (legacy as { notes?: unknown }).notes;
  const next = task({ id: 'old', status: 'done', createdBy: 'Builder 1', updatedBy: 'Builder 1', completedAt: 4 });
  delete (next as { notes?: unknown }).notes;
  let threw = false;
  let groups: ReturnType<typeof diffPlan> = [];
  try { groups = diffPlan({ goals: [], tasks: [legacy] }, { goals: [], tasks: [next] }); }
  catch { threw = true; }
  check('a saved task with no notes array is still a normal completion', !threw && groups[0]?.items[0]?.kind === 'done');
  const bare = task({ id: 'h', title: 'History' });
  delete (bare as { notes?: unknown }).notes;
  let historyThrew = false;
  let entries = 0;
  try { entries = taskChangeHistory(bare, []).entries.length; }
  catch { historyThrew = true; }
  check('history of a task with no notes is empty', !historyThrew && entries === 0);
  check('a plan with no goal or task list does not throw',
    diffPlan({ goals: undefined as unknown as PlanSnapshot['goals'], tasks: undefined as unknown as PlanSnapshot['tasks'] }, empty).length === 0);
}

console.log(failed === 0 ? '\nAll plan-diff checks passed.' : `\n${failed} plan-diff check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
