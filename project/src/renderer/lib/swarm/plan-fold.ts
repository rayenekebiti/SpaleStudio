import type { SwarmGoal, SwarmGoalRevision, SwarmGoalStatus, SwarmPlanEvent, SwarmRecord, SwarmTask, SwarmTaskReview, SwarmTaskStatus } from './types';

function revisionsOf(goal: SwarmGoal): SwarmGoalRevision[] {
  return goal.revisions?.length ? goal.revisions : [{ eventId: `legacy-${goal.id}`, title: goal.title, description: goal.description, timestamp: goal.updatedAt || goal.createdAt, actorLabel: goal.updatedBy ?? goal.createdBy ?? 'unknown', created: true }];
}

export interface GoalHistoryEntry extends SwarmGoalRevision { goalId: string }

export function goalHistory(goals: readonly SwarmGoal[]): GoalHistoryEntry[] {
  const history: GoalHistoryEntry[] = [];
  for (const goal of goals) {
    let previous: string | undefined;
    for (const revision of [...revisionsOf(goal)].sort((a, b) => a.timestamp - b.timestamp || a.eventId.localeCompare(b.eventId))) {
      if (revision.created || previous !== revision.title) history.push({ ...revision, goalId: goal.id });
      previous = revision.title;
    }
  }
  return history.sort((a, b) => a.timestamp - b.timestamp || a.eventId.localeCompare(b.eventId));
}

export function latestGoalRevision(goals: readonly SwarmGoal[]): GoalHistoryEntry | undefined {
  const history = goalHistory(goals);
  return history[history.length - 1];
}

export function currentGoal(goals: readonly SwarmGoal[]): SwarmGoal | undefined {
  const latest = latestGoalRevision(goals);
  return goals.find(goal => goal.id === latest?.goalId);
}

export function goalPage(history: readonly GoalHistoryEntry[], eventId?: string): { index: number; entry?: GoalHistoryEntry } {
  const found = eventId === undefined ? -1 : history.findIndex(entry => entry.eventId === eventId);
  const index = found < 0 ? Math.max(0, history.length - 1) : found;
  return { index, entry: history[index] };
}

const EVENT_TYPES = new Set(['goal_created', 'goal_updated', 'task_created', 'task_updated', 'task_note_added', 'task_removed']);
const GOAL_STATUSES = new Set<string>(['active', 'completed', 'blocked', 'cancelled']);
const TASK_STATUSES = new Set<string>(['open', 'assigned', 'planning', 'building', 'review', 'done', 'blocked', 'cancelled']);

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max) : t;
}

function num(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function strList(v: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    const s = str(item, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function parseTaskReview(raw: unknown): SwarmTaskReview | null | undefined {
  if (raw === null) return null;
  if (!isObj(raw)) return undefined;
  const reviewerAgentLabel = str(raw.reviewerAgentLabel, 160);
  const updatedBy = str(raw.updatedBy, 160);
  const validTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15;
  if (!reviewerAgentLabel || !updatedBy || !validTime(raw.assignedAt) || !validTime(raw.updatedAt)
    || !['queued', 'active', 'returned', 'approved', 'unavailable'].includes(String(raw.state))) return undefined;
  if (raw.state === 'active' && !validTime(raw.startedAt)) return undefined;
  if ((raw.state === 'returned' || raw.state === 'approved') && !validTime(raw.completedAt)) return undefined;
  return { reviewerAgentLabel, state: raw.state as SwarmTaskReview['state'], assignedAt: raw.assignedAt,
    startedAt: validTime(raw.startedAt) ? raw.startedAt : undefined,
    completedAt: validTime(raw.completedAt) ? raw.completedAt : undefined,
    updatedAt: raw.updatedAt, updatedBy };
}

export function taskReviewSummary(task: SwarmTask, swarm: Pick<SwarmRecord, 'agents' | 'status'>) {
  const review = parseTaskReview(task.review);
  if (!review) return { state: 'unassigned' as const, label: 'Awaiting reviewer', reviewer: undefined, review: undefined };
  const reviewer = swarm.agents.find(agent => agent.label.toLowerCase() === review.reviewerAgentLabel.toLowerCase());
  if (review.state === 'approved' || review.state === 'returned') return {
    state: review.state, label: review.state === 'approved' ? 'Approved' : 'Changes requested', reviewer, review,
  };
  if (review.state === 'unavailable' || !reviewer || reviewer.status === 'error' || reviewer.status === 'done' || swarm.status === 'error') {
    return { state: 'unavailable' as const, label: 'Reviewer unavailable', reviewer, review };
  }
  const active = review.state === 'active' && task.status === 'review' && swarm.status === 'active'
    && reviewer.status === 'running' && !!reviewer.sessionId && reviewer.scheduling !== 'queued' && reviewer.scheduling !== 'parked';
  return { state: active ? 'active' as const : 'queued' as const,
    label: active ? 'Reviewing' : review.state === 'active' ? 'Waiting to resume' : 'Waiting for review', reviewer, review };
}

export function parsePlanEvent(raw: unknown, workspaceId: string): SwarmPlanEvent | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, 240);
  const type = typeof raw.type === 'string' && EVENT_TYPES.has(raw.type) ? raw.type as SwarmPlanEvent['type'] : null;
  if (!id || !type) return null;
  const timestamp = num(raw.timestamp, Date.now());
  const actorLabel = str(raw.actorLabel, 160) ?? 'unknown';
  const ev: SwarmPlanEvent = { id, type, timestamp, actorLabel, workspaceId };
  if ((type === 'goal_created' || type === 'goal_updated') && isObj(raw.goal)) {
    const gid = str(raw.goal.id, 240);
    if (!gid) return null;
    ev.goal = {
      id: gid,
      title: str(raw.goal.title, 240),
      description: str(raw.goal.description, 2000),
      status: GOAL_STATUSES.has(String(raw.goal.status)) ? raw.goal.status as SwarmGoalStatus : undefined,
      createdAt: raw.goal.createdAt === undefined ? undefined : num(raw.goal.createdAt, timestamp),
      updatedAt: raw.goal.updatedAt === undefined ? undefined : num(raw.goal.updatedAt, timestamp),
      createdBy: str(raw.goal.createdBy, 160),
      updatedBy: str(raw.goal.updatedBy, 160),
    };
    return ev;
  }
  if ((type === 'task_created' || type === 'task_updated') && isObj(raw.task)) {
    const tid = str(raw.task.id, 240);
    if (!tid) return null;
    ev.task = {
      id: tid,
      goalId: str(raw.task.goalId, 240),
      title: str(raw.task.title, 240),
      description: str(raw.task.description, 2000),
      status: TASK_STATUSES.has(String(raw.task.status)) ? raw.task.status as SwarmTaskStatus : undefined,
      ownerAgentLabel: str(raw.task.ownerAgentLabel, 160),
      review: parseTaskReview(raw.task.review),
      ownedFiles: strList(raw.task.ownedFiles, 40, 500),
      acceptanceCriteria: strList(raw.task.acceptanceCriteria, 20, 500),
      dependsOn: strList(raw.task.dependsOn, 50, 200),
      blockedReason: str(raw.task.blockedReason, 1000),
      createdAt: raw.task.createdAt === undefined ? undefined : num(raw.task.createdAt, timestamp),
      updatedAt: raw.task.updatedAt === undefined ? undefined : num(raw.task.updatedAt, timestamp),
      completedAt: raw.task.completedAt === undefined ? undefined : num(raw.task.completedAt, timestamp),
      createdBy: str(raw.task.createdBy, 160),
      updatedBy: str(raw.task.updatedBy, 160),
    };
    return ev;
  }
  if (type === 'task_note_added') {
    const taskId = str(raw.taskId, 240);
    if (!taskId || !isObj(raw.note)) return null;
    const text = str(raw.note.text, 1000);
    if (!text) return null;
    ev.taskId = taskId;
    ev.note = {
      id: str(raw.note.id, 240) ?? id,
      agentLabel: str(raw.note.agentLabel, 160) ?? actorLabel,
      text,
      timestamp: raw.note.timestamp === undefined ? timestamp : num(raw.note.timestamp, timestamp),
    };
    return ev;
  }
  if (type === 'task_removed') {
    const taskId = str(raw.taskId, 240);
    if (!taskId) return null;
    ev.taskId = taskId;
    return ev;
  }
  return null;
}

export interface PlanState {
  goals: SwarmGoal[];
  tasks: SwarmTask[];
  removed?: string[];
}

function isRemoved(state: PlanState, taskId: string | undefined): boolean {
  return !!taskId && !!state.removed && state.removed.includes(taskId);
}

export interface TaskFieldVersion { timestamp: number; eventId: string }
export const TASK_VERSION_FIELDS = ['goalId', 'title', 'description', 'status', 'ownerAgentLabel',
  'ownedFiles', 'acceptanceCriteria', 'dependsOn', 'blockedReason', 'completedAt', 'review'] as const;
export type TaskVersionField = typeof TASK_VERSION_FIELDS[number];
export type TaskFieldVersions = Record<TaskVersionField, TaskFieldVersion>;
declare module './types' {
  interface SwarmTask { fieldVersions?: TaskFieldVersions }
}

export function compareTaskVersions(a: TaskFieldVersion, b: TaskFieldVersion): number {
  return a.timestamp - b.timestamp || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);
}

export function taskFieldVersions(task: SwarmTask): TaskFieldVersions {
  const legacy = { timestamp: task.updatedAt, eventId: '' };
  return Object.fromEntries(TASK_VERSION_FIELDS.map(field => [field, task.fieldVersions?.[field] ?? legacy])) as TaskFieldVersions;
}

function taskPatch(ev: SwarmPlanEvent, existing?: SwarmTask): Partial<SwarmTask> {
  const patch: Partial<SwarmTask> = {};
  for (const field of TASK_VERSION_FIELDS) {
    if (ev.task?.[field] !== undefined) Object.assign(patch, { [field]: ev.task[field] });
  }
  if (ev.type === 'task_created' && patch.status === undefined) patch.status = ev.task?.ownerAgentLabel ? 'assigned' : 'open';
  if (patch.status !== undefined) {
    patch.completedAt = patch.status === 'done' ? ev.task?.completedAt ?? ev.timestamp : undefined;
    if (patch.status !== 'blocked' && patch.blockedReason === undefined) patch.blockedReason = undefined;
  }
  return patch;
}

function latestTaskVersion(task: SwarmTask): TaskFieldVersion {
  const notes = Array.isArray(task.notes) ? task.notes : [];
  return [...Object.values(taskFieldVersions(task)), ...notes.map(note => ({ timestamp: note.timestamp, eventId: note.id }))]
    .reduce((latest, stamp) => compareTaskVersions(stamp, latest) > 0 ? stamp : latest, { timestamp: 0, eventId: '' });
}

export function withTaskLists(task: SwarmTask): SwarmTask {
  const notes = Array.isArray(task.notes) ? task.notes : [];
  const ownedFiles = Array.isArray(task.ownedFiles) ? task.ownedFiles : [];
  const acceptanceCriteria = Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria : [];
  const dependsOn = Array.isArray(task.dependsOn) ? task.dependsOn : [];
  if (notes === task.notes && ownedFiles === task.ownedFiles && acceptanceCriteria === task.acceptanceCriteria && dependsOn === task.dependsOn) return task;
  return { ...task, notes, ownedFiles, acceptanceCriteria, dependsOn };
}

export function tasksWithLists(tasks: readonly SwarmTask[] | null | undefined): SwarmTask[] {
  if (!Array.isArray(tasks)) return [];
  let changed = false;
  const next = tasks.map((task) => {
    const fixed = withTaskLists(task);
    if (fixed !== task) changed = true;
    return fixed;
  });
  return changed ? next : tasks as SwarmTask[];
}

export function isSupersededPlanEvent(state: PlanState, ev: SwarmPlanEvent): boolean {
  if ((ev.type === 'goal_created' || ev.type === 'goal_updated') && ev.goal) {
    const goal = (state.goals ?? []).find(g => g.id === ev.goal!.id);
    if (ev.goal.title && !goal?.revisions?.some(r => r.eventId === ev.id)) return false;
    return (goal?.updatedAt ?? 0) > ev.timestamp;
  }
  if ((ev.type === 'task_created' || ev.type === 'task_updated') && ev.task) {
    const task = (state.tasks ?? []).find(t => t.id === ev.task!.id);
    if (!task) return false;
    if (ev.type === 'task_created' && ev.timestamp < task.createdAt) return false;
    const versions = taskFieldVersions(task);
    const stamp = { timestamp: ev.timestamp, eventId: ev.id };
    return Object.keys(taskPatch(ev, task)).every(field => compareTaskVersions(stamp, versions[field as TaskVersionField]) <= 0);
  }
  if (ev.type === 'task_note_added' && ev.taskId) {
    const task = (state.tasks ?? []).find(t => t.id === ev.taskId);
    if (!task || !ev.note) return false;
    const notes = Array.isArray(task.notes) ? task.notes : [];
    if (!task.fieldVersions && ev.timestamp < task.updatedAt) return true;
    if (notes.some(note => note.id === ev.note!.id)) return true;
    const oldest = notes[0];
    return notes.length >= 20 && !!oldest && compareTaskVersions(
      { timestamp: ev.note.timestamp, eventId: ev.note.id }, { timestamp: oldest.timestamp, eventId: oldest.id }) <= 0;
  }
  return false;
}

export function applyPlanEvent(state: PlanState, ev: SwarmPlanEvent): PlanState {
  const now = ev.timestamp;
  const actor = ev.actorLabel || 'unknown';
  if ((ev.type === 'goal_created' || ev.type === 'goal_updated') && ev.goal) {
    const existing = state.goals.find((g) => g.id === ev.goal!.id);
    const revisions = existing ? [...revisionsOf(existing)] : [];
    if ((ev.goal.title || !existing) && !revisions.some(r => r.eventId === ev.id)) revisions.push({
      eventId: ev.id, title: ev.goal.title ?? 'Untitled goal', description: ev.goal.description,
      timestamp: now, actorLabel: actor, created: ev.type === 'goal_created',
    });
    revisions.sort((a, b) => a.timestamp - b.timestamp || a.eventId.localeCompare(b.eventId));
    const actual = revisions.filter(r => !r.eventId.startsWith('legacy-'));
    const lastActual = actual[actual.length - 1];
    const legacyIndex = revisions.findIndex(r => r.eventId === `legacy-${ev.goal!.id}`);
    if (legacyIndex >= 0 && lastActual && lastActual.title === revisions[legacyIndex].title && lastActual.timestamp <= revisions[legacyIndex].timestamp) revisions.splice(legacyIndex, 1);
    const stale = !!existing && now < existing.updatedAt;
    const next: SwarmGoal = {
      id: ev.goal.id,
      workspaceId: ev.workspaceId,
      title: ev.goal.title ?? existing?.title ?? 'Untitled goal',
      description: ev.goal.description ?? existing?.description,
      status: ev.goal.status ?? existing?.status ?? 'active',
      createdAt: existing?.createdAt ?? ev.goal.createdAt ?? now,
      updatedAt: Math.max(existing?.updatedAt ?? 0, ev.goal.updatedAt ?? now),
      createdBy: existing?.createdBy ?? ev.goal.createdBy ?? actor,
      updatedBy: ev.goal.updatedBy ?? actor,
      ...(stale ? existing : {}),
      revisions,
    };
    return {
      goals: existing ? state.goals.map((g) => (g.id === next.id ? next : g)) : [...state.goals, next],
      tasks: state.tasks,
      ...(state.removed ? { removed: state.removed } : {}),
    };
  }
  if ((ev.type === 'task_created' || ev.type === 'task_updated') && ev.task) {
    if (isRemoved(state, ev.task.id)) return state;
    const existing = state.tasks.find((t) => t.id === ev.task!.id);
    const stamp = { timestamp: now, eventId: ev.id };
    const next: SwarmTask = existing ? withTaskLists({ ...existing }) : {
      id: ev.task.id,
      workspaceId: ev.workspaceId,
      goalId: ev.task.goalId ?? state.goals[0]?.id ?? 'goal-primary',
      title: ev.task.title ?? 'Untitled task',
      description: ev.task.description,
      status: ev.task.ownerAgentLabel ? 'assigned' : 'open',
      ownerAgentLabel: ev.task.ownerAgentLabel,
      ownedFiles: ev.task.ownedFiles ?? [],
      acceptanceCriteria: ev.task.acceptanceCriteria ?? [],
      dependsOn: ev.task.dependsOn ?? [],
      notes: [],
      blockedReason: undefined,
      createdAt: ev.task.createdAt ?? now,
      updatedAt: ev.task.updatedAt ?? now,
      completedAt: undefined,
      createdBy: ev.task.createdBy ?? actor,
      updatedBy: ev.task.updatedBy ?? actor,
    };
    const versions = existing ? taskFieldVersions(existing) : Object.fromEntries(TASK_VERSION_FIELDS.map(field => [field, { timestamp: 0, eventId: '' }])) as TaskFieldVersions;
    const patch = taskPatch(ev, existing);
    for (const field of Object.keys(patch) as TaskVersionField[]) {
      if (compareTaskVersions(stamp, versions[field]) <= 0) continue;
      Object.assign(next, { [field]: patch[field] });
      versions[field] = stamp;
    }
    next.fieldVersions = versions;
    next.updatedAt = Math.max(existing?.updatedAt ?? 0, ev.task.updatedAt ?? now);
    if (!existing || compareTaskVersions(stamp, latestTaskVersion(existing)) >= 0) next.updatedBy = ev.task.updatedBy ?? actor;
    if (ev.type === 'task_created' && (!existing || now <= existing.createdAt)) {
      next.createdAt = ev.task.createdAt ?? now; next.createdBy = ev.task.createdBy ?? actor;
    }
    return {
      goals: state.goals,
      tasks: existing ? state.tasks.map((t) => (t.id === next.id ? next : t)) : [...state.tasks, next],
      ...(state.removed ? { removed: state.removed } : {}),
    };
  }
  if (ev.type === 'task_note_added' && ev.taskId && ev.note) {
    if (isRemoved(state, ev.taskId)) return state;
    if (!state.tasks.some(task => task.id === ev.taskId)) {
      const provisional = applyPlanEvent(state, { ...ev, type: 'task_updated', task: { id: ev.taskId } });
      return applyPlanEvent(provisional, ev);
    }
    const note = ev.note;
    return {
      goals: state.goals,
      tasks: state.tasks.map((t) => {
        const notes = Array.isArray(t.notes) ? t.notes : [];
        if (t.id !== ev.taskId || notes.some((n) => n.id === note.id)) return withTaskLists(t);
        return withTaskLists({
          ...t,
          fieldVersions: taskFieldVersions(t),
          notes: [...notes, note].sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-20),
          updatedAt: Math.max(t.updatedAt, now),
          updatedBy: now >= t.updatedAt ? actor : t.updatedBy,
        });
      }),
      ...(state.removed ? { removed: state.removed } : {}),
    };
  }
  if (ev.type === 'task_removed' && ev.taskId) {
    const id = ev.taskId;
    const removed = state.removed?.includes(id) ? state.removed : [...(state.removed ?? []), id];
    return { goals: state.goals, tasks: state.tasks.filter((t) => t.id !== id), removed };
  }
  return state;
}

export function applyPlanEvents(state: PlanState, events: SwarmPlanEvent[]): PlanState {
  return events.reduce(applyPlanEvent, state);
}

export function effectiveGoalStatus(goal: SwarmGoal, tasks: SwarmTask[]): SwarmGoalStatus {
  if (goal.status !== 'active') return goal.status;
  const live = tasks.filter((t) => t.status !== 'cancelled');
  if (live.length === 0 || !live.every((t) => t.status === 'done')) return 'active';
  const lastTask = Math.max(...live.map((t) => t.updatedAt ?? 0));
  return (goal.updatedAt ?? 0) > lastTask ? 'active' : 'completed';
}
