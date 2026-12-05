import type { BoardStatus, BoardTask } from '../../../shared/types';
import type { SwarmRecord, SwarmTask, SwarmTaskStatus } from './types';
import { swarmScopeOf } from './scope';
import { taskFieldVersions, type TaskFieldVersions } from './plan-fold';

export interface BoardDesiredTask {
  title: string;
  status: BoardStatus;
  updatedAt: number;
  planStatus: SwarmTaskStatus;
  planTitle: string;
  fieldVersions?: TaskFieldVersions;
  goalId: string;
  completedAt?: number;
  description?: string;
  ownerAgentLabel?: string;
  ownedFiles: string[];
  acceptanceCriteria: string[];
  dependsOn: string[];
  blockedReason?: string;
  notes: SwarmTask['notes'];
}

export interface BoardSyncResult {
  ok: boolean;
  task?: Pick<BoardTask, 'id' | 'projectId' | 'title' | 'status'>;
  changed?: boolean;
  deleted?: boolean;
  error?: string;
}

export interface BoardSyncApi {
  boardTaskSync?: (projectId: string, sourceKey: string, taskId: string, desired: BoardDesiredTask, legacyCardId?: string) => Promise<BoardSyncResult>;
  boardTaskRemoveSource?: (projectId: string, sourceKey: string, taskId: string, legacyCardId?: string) => Promise<BoardSyncResult>;
}

declare module '../../../shared/types' {
  interface IpcApi extends BoardSyncApi {}
  interface BoardTask {
    operatorStatus?: BoardStatus;
    operatorStatusAt?: string;
  }
}

export async function movePlanBoardCard(projectId: string, card: BoardTask, status: BoardStatus,
  api: Pick<import('../../../shared/types').IpcApi, 'boardTaskMove'>): Promise<{ card: BoardTask; changed: boolean }> {
  if (card.projectId !== projectId) throw new Error('That card belongs to a different project board.');
  if (!['todo', 'doing', 'review', 'done', 'cancelled'].includes(status)) throw new Error('Choose a valid board lane.');
  if (card.status === status && card.operatorStatus === status) return { card, changed: false };
  if (!api.boardTaskMove) throw new Error('This shell cannot move board cards.');
  const result = await api.boardTaskMove(card.id, status);
  if (!result?.ok) throw new Error(result?.error || 'The card could not be moved. Refresh the board and try again.');
  return { card: { ...card, status, operatorStatus: status }, changed: true };
}

export function boardPlacementNote(card: BoardTask, task?: SwarmTask): string | undefined {
  const conflict = task && card.status !== BOARD_STATUS[task.status];
  if (card.operatorStatus) {
    const placed = card.operatorStatus === 'done' ? 'Marked complete by Operator' : 'Operator placement';
    return conflict ? `${placed}; plan: ${task.status}` : placed;
  }
  return conflict ? `Board placement differs from plan: ${task.status}` : undefined;
}

export function boardDesiredFor(task: SwarmTask): BoardDesiredTask {
  if (!Number.isSafeInteger(task.updatedAt) || task.updatedAt < 0) throw new Error(`Task ${task.id} has no valid board revision.`);
  return {
    title: boardTitleFor(task), status: BOARD_STATUS[task.status], updatedAt: task.updatedAt, planStatus: task.status,
    planTitle: task.title, goalId: task.goalId, completedAt: task.completedAt,
    ...(task.fieldVersions ? { fieldVersions: taskFieldVersions(task) } : {}),
    description: task.description, ownerAgentLabel: task.ownerAgentLabel,
    ownedFiles: [...(task.ownedFiles ?? [])], acceptanceCriteria: [...(task.acceptanceCriteria ?? [])], dependsOn: [...(task.dependsOn ?? [])],
    blockedReason: task.blockedReason, notes: (task.notes ?? []).map(note => ({ ...note })),
  };
}

export type BoardSyncRecord = Pick<SwarmRecord, 'workspaceId' | 'agents' | 'tasks' | 'removedTaskIds' | 'boardTaskIds'>;

export function boardSourceKey(record: Pick<SwarmRecord, 'workspaceId' | 'agents'>): string {
  return `swarm:${swarmScopeOf(record)}`;
}

export async function syncPlanBoard(record: BoardSyncRecord, projectId: string, api: BoardSyncApi): Promise<{
  map: Record<string, string>; changed: boolean; changedCardIds: string[];
}> {
  if (!api.boardTaskSync || !api.boardTaskRemoveSource) throw new Error('This shell does not support durable plan-to-board synchronization.');
  const sourceKey = boardSourceKey(record);
  const map = { ...record.boardTaskIds };
  const changedCardIds = new Set<string>();
  let changed = false;
  const removed = new Set(record.removedTaskIds ?? []);
  for (const taskId of removed) {
    const result = await api.boardTaskRemoveSource(projectId, sourceKey, taskId, map[taskId]);
    if (!result?.ok) throw new Error(result?.error || `Could not remove board source for task ${taskId}.`);
    if (result.changed && map[taskId]) changedCardIds.add(map[taskId]);
    changed ||= !!result.changed;
    delete map[taskId];
  }
  const tasks = new Map<string, SwarmTask>();
  for (const task of record.tasks) {
    if (removed.has(task.id)) continue;
    const previous = tasks.get(task.id);
    if (!previous || task.updatedAt > previous.updatedAt) tasks.set(task.id, task);
  }
  for (const task of tasks.values()) {
    const result = await api.boardTaskSync(projectId, sourceKey, task.id, boardDesiredFor(task), map[task.id]);
    if (!result?.ok) throw new Error(result?.error || `Could not synchronize board task ${task.id}.`);
    if (result.deleted) delete map[task.id];
    else {
      if (!result.task?.id || result.task.projectId !== projectId) throw new Error(`Board sync returned an invalid card for task ${task.id}.`);
      map[task.id] = result.task.id;
      if (result.changed) changedCardIds.add(result.task.id);
    }
    changed ||= !!result.changed;
  }
  return { map, changed, changedCardIds: [...changedCardIds] };
}

export const BOARD_STATUS: Record<SwarmTaskStatus, BoardStatus> = {
  open: 'todo', assigned: 'todo', planning: 'doing', building: 'doing',
  review: 'review', done: 'done', blocked: 'doing', cancelled: 'cancelled',
};

export const BOARD_TITLE_MAX = 200;

export function boardTitleFor(t: Pick<SwarmTask, 'title' | 'status'>): string {
  const base = t.status === 'blocked' ? `${t.title} — blocked` : t.title;
  const s = base.trim();
  const chars = [...s];
  return chars.length <= BOARD_TITLE_MAX ? s : chars.slice(0, BOARD_TITLE_MAX).join('');
}
