import type { BoardStatus, BoardTask } from '../../../shared/types';
import type { SwarmGoal, SwarmPlanEvent, SwarmTask, SwarmTaskStatus } from './types';
import { OPERATOR_LABEL, SYSTEM_LABEL } from './types';
import { BOARD_STATUS } from './board-mirror';


export type PlanChangeKind = 'added' | 'moved' | 'done' | 'removed' | 'blocked' | 'note';

export type PlanEntity = 'goal' | 'task';

export interface PlanChangeItem {
  kind: PlanChangeKind;
  entity: PlanEntity;
  id: string;
  title: string;
  detail?: string;
  at: number;
}

export interface PlanChangeGroup {
  actor: string;
  items: PlanChangeItem[];
  at: number;
}

export interface PlanCardItem extends PlanChangeItem {
  seq: number;
}

export interface PlanCard {
  id: string;
  actor: string;
  items: PlanCardItem[];
  createdAt: number;
  updatedAt: number;
  dropped: number;
}


export const PLAN_CARD_MIN_MS = 6_000;

export const PLAN_CARD_MAX_MS = 14_000;

export const PLAN_CARD_PER_ITEM_MS = 1_400;

export const PLAN_CARD_MAX_ITEMS = 10;

export const PLAN_CARD_MAX_STACK = 4;

export function planCardDuration(itemCount: number): number {
  const lines = Math.max(1, itemCount);
  return Math.min(PLAN_CARD_MAX_MS, PLAN_CARD_MIN_MS + (lines - 1) * PLAN_CARD_PER_ITEM_MS);
}


export interface PlanSnapshot {
  goals: readonly SwarmGoal[];
  tasks: readonly SwarmTask[];
}

export interface TaskHistoryEntry {
  id: string;
  at: number;
  kind: 'created' | 'lane' | 'status' | 'title' | 'owner' | 'note' | 'details';
  text: string;
}

export function taskChangeHistory(task: SwarmTask, events: readonly SwarmPlanEvent[]): {
  createdAt?: number; lastChangedAt?: number; lastChange: string;
  entries: TaskHistoryEntry[]; hasCreation: boolean;
} {
  const validTime = (at: number | undefined): at is number => typeof at === 'number'
    && Number.isFinite(at) && at >= 0 && at <= 8.64e15;
  const labels: Record<BoardStatus, string> = { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Complete', cancelled: 'Cancelled' };
  const lane = (status: SwarmTaskStatus) => labels[BOARD_STATUS[status]];
  const entries: TaskHistoryEntry[] = [];
  const seen = new Set<string>();
  const notes = new Set<string>();
  let previous: Partial<SwarmTask> = {};
  let hasCreation = false;
  let createdAt = validTime(task.createdAt) ? task.createdAt : undefined;
  const ordered = events.filter(event => event.workspaceId === task.workspaceId && validTime(event.timestamp)
    && (event.task?.id === task.id || event.taskId === task.id))
    .slice().sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const event of ordered) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const add = (kind: TaskHistoryEntry['kind'], text: string, at = event.timestamp) => {
      entries.push({ id: `${event.id}:${kind}`, at, kind, text });
    };
    if (event.type === 'task_note_added' && event.note) {
      if (!notes.has(event.note.id)) {
        notes.add(event.note.id);
        const at = validTime(event.note.timestamp) ? Math.max(event.timestamp, event.note.timestamp) : event.timestamp;
        add('note', `Note added by ${event.note.agentLabel}`, at);
      }
      continue;
    }
    if (!event.task || (event.type !== 'task_created' && event.type !== 'task_updated')) continue;
    const patch = Object.fromEntries(Object.entries(event.task).filter(([, value]) => value !== undefined)) as Partial<SwarmTask>;
    if (event.type === 'task_created' && patch.status === undefined) patch.status = patch.ownerAgentLabel ? 'assigned' : 'open';
    if (event.type === 'task_created' && !hasCreation) {
      hasCreation = true;
      createdAt = validTime(patch.createdAt) ? patch.createdAt : event.timestamp;
      add('created', 'Task created', createdAt);
    } else {
      if (patch.status !== undefined && patch.status !== previous.status) {
        const from = previous.status && lane(previous.status);
        const to = lane(patch.status);
        if (from !== to) add('lane', from ? `Lane: ${from} → ${to}` : `Lane changed to ${to} (earlier lane unavailable)`);
        else add('status', `Status: ${previous.status} → ${patch.status}`);
      }
      if (patch.title !== undefined && patch.title !== previous.title) {
        add('title', previous.title !== undefined ? `Renamed: “${previous.title}” → “${patch.title}”` : `Title changed to “${patch.title}” (earlier title unavailable)`);
      }
      if (patch.ownerAgentLabel !== undefined && patch.ownerAgentLabel !== previous.ownerAgentLabel) {
        add('owner', `Owner: ${previous.ownerAgentLabel || (hasCreation ? 'Unassigned' : 'Earlier owner unavailable')} → ${patch.ownerAgentLabel || 'Unassigned'}`);
      }
      const fields = ['description', 'goalId', 'ownedFiles', 'acceptanceCriteria', 'dependsOn', 'blockedReason'] as const;
      const changed = fields.filter(field => patch[field] !== undefined && JSON.stringify(patch[field]) !== JSON.stringify(previous[field]));
      if (changed.length) add('details', `Details changed: ${changed.map(field => ({ description: 'description', goalId: 'goal', ownedFiles: 'files', acceptanceCriteria: 'acceptance criteria', dependsOn: 'dependencies', blockedReason: 'blocking reason' })[field]).join(', ')}`);
    }
    previous = { ...previous, ...patch };
  }
  for (const note of notesOf(task)) {
    if (notes.has(note.id) || !validTime(note.timestamp)) continue;
    notes.add(note.id);
    entries.push({ id: `note:${note.id}`, at: note.timestamp, kind: 'note', text: `Note added by ${note.agentLabel}` });
  }
  entries.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const times = [createdAt, task.updatedAt, task.completedAt, ...entries.map(entry => entry.at)].filter(validTime);
  const lastChangedAt = times.length ? times.reduce((latest, at) => Math.max(latest, at)) : undefined;
  const latest = entries.filter(entry => entry.at === lastChangedAt);
  return {
    createdAt, lastChangedAt, entries, hasCreation,
    lastChange: latest.length ? latest.map(entry => entry.text).join('; ')
      : lastChangedAt === createdAt ? 'Task created' : 'Task updated (change details unavailable)',
  };
}

const NOT_AN_AGENT: ReadonlySet<string> = new Set([SYSTEM_LABEL, OPERATOR_LABEL]);

export const PLAN_SECTION_ORDER: readonly PlanChangeKind[] = ['added', 'moved', 'done', 'removed', 'blocked', 'note'];

function sectionRank(kind: PlanChangeKind): number {
  const i = PLAN_SECTION_ORDER.indexOf(kind);
  return i === -1 ? PLAN_SECTION_ORDER.length : i;
}

function actorOf(created: string | undefined, updated: string | undefined): string {
  return updated ?? created ?? 'unknown';
}

function taskStatusChange(task: SwarmTask): PlanChangeKind | null {
  switch (task.status) {
    case 'done': return 'done';
    case 'cancelled': return 'removed';
    case 'blocked': return 'blocked';
    default: return null;
  }
}

function goalStatusChange(goal: SwarmGoal): PlanChangeKind | null {
  switch (goal.status) {
    case 'completed': return 'done';
    case 'cancelled': return 'removed';
    case 'blocked': return 'blocked';
    default: return null;
  }
}

function notesOf(task: { notes?: SwarmTask['notes'] | null }): SwarmTask['notes'] {
  return Array.isArray(task.notes) ? task.notes : [];
}

function listed<T>(value: readonly T[] | null | undefined): readonly T[] {
  return Array.isArray(value) ? value : [];
}

export function diffPlan(before: PlanSnapshot, after: PlanSnapshot): PlanChangeGroup[] {
  const items: PlanChangeItem[] = [];
  const byActor = new Map<string, PlanChangeItem[]>();
  const actorOfItem = new Map<PlanChangeItem, string>();
  const goalsBeforeList = listed(before.goals);
  const goalsAfter = listed(after.goals);
  const tasksBeforeList = listed(before.tasks);
  const tasksAfter = listed(after.tasks);

  const emit = (actor: string, item: PlanChangeItem): void => {
    if (NOT_AN_AGENT.has(actor)) return;
    items.push(item);
    actorOfItem.set(item, actor);
  };

  const goalsBefore = new Map(goalsBeforeList.map((g) => [g.id, g]));
  for (const goal of goalsAfter) {
    const prev = goalsBefore.get(goal.id);
    if (!prev) {
      emit(actorOf(goal.createdBy, goal.updatedBy), {
        kind: 'added', entity: 'goal', id: goal.id, title: goal.title, at: goal.updatedAt,
      });
      continue;
    }
    if (prev.status === goal.status) continue;
    const kind = goalStatusChange(goal);
    if (!kind) continue;
    emit(actorOf(goal.createdBy, goal.updatedBy), {
      kind, entity: 'goal', id: goal.id, title: goal.title, at: goal.updatedAt,
    });
  }

  const tasksBefore = new Map(tasksBeforeList.map((t) => [t.id, t]));
  for (const task of tasksAfter) {
    const prev = tasksBefore.get(task.id);

    if (!prev) {
      const author = actorOf(task.createdBy, task.updatedBy);
      emit(author, {
        kind: 'added', entity: 'task', id: task.id, title: task.title,
        detail: task.ownerAgentLabel === author ? undefined : task.ownerAgentLabel,
        at: task.updatedAt,
      });
      continue;
    }

    if (prev.status !== task.status) {
      const kind = taskStatusChange(task);
      if (kind) {
        emit(actorOf(task.createdBy, task.updatedBy), {
          kind, entity: 'task', id: task.id, title: task.title,
          detail: kind === 'blocked' ? task.blockedReason : undefined,
          at: task.completedAt ?? task.updatedAt,
        });
      }
    }

    const notes = notesOf(task);
    if (notes.length > 0) {
      const known = new Set(notesOf(prev).map((n) => n.id));
      for (const note of notes) {
        if (known.has(note.id)) continue;
        emit(note.agentLabel, {
          kind: 'note', entity: 'task', id: task.id, title: task.title,
          detail: note.text, at: note.timestamp,
        });
      }
    }
  }

  const tasksStillThere = new Set(tasksAfter.map((t) => t.id));
  for (const task of tasksBeforeList) {
    if (tasksStillThere.has(task.id)) continue;
    emit(actorOf(task.createdBy, task.updatedBy), {
      kind: 'removed', entity: 'task', id: task.id, title: task.title, at: task.updatedAt,
    });
  }

  for (const item of items) {
    const actor = actorOfItem.get(item)!;
    const bucket = byActor.get(actor);
    if (bucket) bucket.push(item);
    else byActor.set(actor, [item]);
  }

  return finishGroups(byActor);
}

function finishGroups(byActor: Map<string, PlanChangeItem[]>): PlanChangeGroup[] {
  const groups: PlanChangeGroup[] = [];
  for (const [actor, bucket] of byActor) {
    const sorted = bucket
      .map((item, i) => ({ item, i }))
      .sort((a, b) => sectionRank(a.item.kind) - sectionRank(b.item.kind) || a.i - b.i)
      .map((x) => x.item);
    groups.push({ actor, items: sorted, at: Math.max(...sorted.map((x) => x.at)) });
  }
  return groups;
}


export interface BoardSnapshotEntry {
  title: string;
  status: BoardStatus;
}

export type BoardSnapshot = ReadonlyMap<string, BoardSnapshotEntry>;

export function boardSnapshot(tasks: readonly BoardTask[]): Map<string, BoardSnapshotEntry> {
  return new Map(tasks.map((t) => [t.id, { title: t.title, status: t.status }]));
}

export interface BoardDiffOptions {
  isOwn: (taskId: string) => boolean;
  columnLabel: (status: BoardStatus) => string;
  actor: string;
}

export function diffBoard(
  before: BoardSnapshot,
  after: readonly BoardTask[],
  opts: BoardDiffOptions,
  now: number,
): PlanChangeGroup[] {
  const items: PlanChangeItem[] = [];

  for (const task of after) {
    if (opts.isOwn(task.id)) continue;
    const prev = before.get(task.id);

    if (!prev) {
      items.push({
        kind: 'added', entity: 'task', id: task.id, title: task.title,
        detail: opts.columnLabel(task.status), at: now,
      });
      continue;
    }
    if (prev.status === task.status) continue;
    items.push({
      kind: task.status === 'done' ? 'done' : task.status === 'cancelled' ? 'removed' : 'moved',
      entity: 'task', id: task.id, title: task.title,
      detail: task.status === 'done' || task.status === 'cancelled' ? undefined : opts.columnLabel(task.status),
      at: now,
    });
  }

  const present = new Set(after.map((t) => t.id));
  for (const [id, prev] of before) {
    if (present.has(id) || opts.isOwn(id)) continue;
    items.push({ kind: 'removed', entity: 'task', id, title: prev.title, at: now });
  }

  if (items.length === 0) return [];
  return finishGroups(new Map([[opts.actor, items]]));
}


export function mergePlanCards(
  open: readonly PlanCard[],
  groups: readonly PlanChangeGroup[],
  now: number,
  mint: () => string,
): PlanCard[] {
  if (groups.length === 0) return open as PlanCard[];

  let changed = false;
  let next = open as PlanCard[];
  for (const group of groups) {
    if (group.items.length === 0) continue;
    const at = next.findIndex((c) => c.actor === group.actor);

    if (at === -1) {
      const { items, dropped } = trim(stamp(group.items, 0), 0);
      next = [{ id: mint(), actor: group.actor, items, createdAt: now, updatedAt: now, dropped }, ...next];
      changed = true;
      continue;
    }

    const card = next[at];
    const seen = new Set(card.items.map(itemKey));
    const fresh = group.items.filter((item) => !seen.has(itemKey(item)));
    if (fresh.length === 0) continue;

    const { items, dropped } = trim([...card.items, ...stamp(fresh, 0)], card.dropped);
    next = next.slice();
    next[at] = { ...card, items, updatedAt: now, dropped };
    changed = true;
  }
  if (!changed) return open as PlanCard[];
  return next.length > PLAN_CARD_MAX_STACK ? next.slice(0, PLAN_CARD_MAX_STACK) : next;
}

function itemKey(item: PlanChangeItem): string {
  return `${item.kind}:${item.entity}:${item.id}:${item.detail ?? ''}`;
}

function stamp(items: readonly PlanChangeItem[], from: number): PlanCardItem[] {
  return items.map((item, i) => ({ ...item, seq: from + i }));
}

function trim(items: readonly PlanCardItem[], dropped: number): { items: PlanCardItem[]; dropped: number } {
  if (items.length <= PLAN_CARD_MAX_ITEMS) return { items: items.slice(), dropped };
  const cut = items.length - PLAN_CARD_MAX_ITEMS;
  return { items: items.slice(cut), dropped: dropped + cut };
}

export function planCardSections(card: PlanCard): Array<{ kind: PlanChangeKind; items: PlanCardItem[] }> {
  const out: Array<{ kind: PlanChangeKind; items: PlanCardItem[] }> = [];
  for (const kind of PLAN_SECTION_ORDER) {
    const items = card.items.filter((i) => i.kind === kind);
    if (items.length > 0) out.push({ kind, items });
  }
  return out;
}

export const PLAN_SECTION_LABEL: Record<PlanChangeKind, string> = {
  added: 'Added',
  moved: 'Moved',
  done: 'Done',
  removed: 'Removed',
  blocked: 'Blocked',
  note: 'Notes',
};
