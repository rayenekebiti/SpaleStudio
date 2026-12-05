import type { SwarmAgent, SwarmAgentStatus, SwarmGoal, SwarmRecord, SwarmRole, SwarmStatus, SwarmTask, SwarmTaskStatus } from './types';
import { isPairRoster, OPERATOR_LABEL } from './types';
import { effectiveGoalStatus } from './plan-fold';

export const LIVE_TASK_STATUSES: ReadonlySet<SwarmTaskStatus> = new Set<SwarmTaskStatus>([
  'open', 'assigned', 'planning', 'building', 'review', 'blocked',
]);

export const IDLE_FINISH_TEXT = 'Waiting for the next task';

export const STANDBY_TEXT = 'Standby — starts with its first task';

export function missionAlreadyFinished(s: Pick<SwarmRecord, 'tasks' | 'goals' | 'messages' | 'agents' | 'completedAt'>): boolean {
  const completedAt = Math.max(0, ...s.messages.filter((m) => m.type === 'swarm_complete' && !m.unverified
    && mayCompleteSwarm(s.agents.find((a) => a.label === m.fromAgentLabel)?.role, s.agents)).map((m) => m.timestamp));
  const tasksDone = s.tasks.length > 0 && s.tasks.every((t) => t.status === 'done' || t.status === 'cancelled') && allGoalsSettled(s.goals, s.tasks);
  const finishedAt = Math.max(completedAt, s.completedAt ?? 0, ...(tasksDone ? s.tasks.map((t) => t.completedAt ?? t.updatedAt ?? t.createdAt) : [0]));
  if (s.messages.some((m) => m.fromAgentLabel === OPERATOR_LABEL && m.timestamp > finishedAt)) return false;
  if (tasksDone) return true;
  if (!completedAt) return false;
  return !s.tasks.some((t) => t.status !== 'done' && t.status !== 'cancelled' && (t.updatedAt ?? t.createdAt) > completedAt);
}

export function isStandbyRole(role: SwarmRole): boolean {
  return role === 'scout' || role === 'builder' || role === 'reviewer' || role === 'verifier' || role === 'custom';
}

export function lazyWorkerIds<A extends { id: string; role: SwarmRole }>(agents: A[]): string[] {
  if (!agents.some((a) => a.role === 'coordinator')) return [];
  return agents.filter((a) => isStandbyRole(a.role)).map((a) => a.id);
}

export function operatorStartsStandby(target: string | null | undefined, agentLabel: string,
  sender: 'operator' | SwarmRole = 'operator', role?: SwarmRole): boolean {
  if (sender !== 'operator' && !(sender === 'coordinator' && role === 'scout')) return false;
  if (!target || target === '@all') return false;
  return target.trim().toLocaleLowerCase() === agentLabel.trim().toLocaleLowerCase();
}

export function backForTaskText(taskTitle: string | undefined, taskId: string): string {
  const title = taskTitle?.trim();
  return title ? `Back for: ${title}` : `Back for task ${taskId}`;
}

export function backChatLine(label: string, taskTitle: string | undefined, taskId: string): string {
  const title = taskTitle?.trim();
  return title ? `${label} is back for: ${title}` : `${label} is back for task ${taskId}`;
}

export function mayNudgeUnprompted(a: { role: SwarmRole; hasLiveTask: boolean }): boolean {
  return a.role === 'coordinator' || a.hasLiveTask;
}

export interface NudgePlan {
  target: string;
  buttonLabel: string;
  message: string;
}

export function nudgePlan(
  agents: Array<{ label: string; role: SwarmRole }>,
  tasks: Array<{ status: SwarmTaskStatus; ownerAgentLabel?: string }>,
): NudgePlan {
  const flat = (t: string) => t.trim().toLocaleLowerCase();
  if (agents.some((a) => a.role === 'coordinator')) {
    const coords = agents.filter((a) => a.role === 'coordinator');
    return {
      target: coords.length === 1 ? coords[0].label : '@all',
      buttonLabel: 'Wake coordinator',
      message: 'Post a short progress note, then give every idle worker its next task.',
    };
  }
  if (isPairRoster(agents)) {
    const live = tasks.filter((t) => LIVE_TASK_STATUSES.has(t.status));
    const inReview = live.find((t) => t.status === 'review');
    const owned = live.find((t) => !!t.ownerAgentLabel);
    const member = (inReview
      ? agents.find((a) => a.role === 'reviewer')
        ?? agents.find((a) => !inReview.ownerAgentLabel || flat(a.label) !== flat(inReview.ownerAgentLabel))
      : undefined)
      ?? (owned?.ownerAgentLabel ? agents.find((a) => flat(a.label) === flat(owned.ownerAgentLabel as string)) : undefined)
      ?? agents.find((a) => a.role === 'builder')
      ?? agents[0];
    return {
      target: member.label,
      buttonLabel: `Wake ${member.label}`,
      message: 'Post a short progress note, then take your current work to its next step.',
    };
  }
  return {
    target: '@all',
    buttonLabel: 'Wake agents',
    message: 'Post a short progress note, then carry on with your assigned tasks.',
  };
}

export function mayCompleteSwarm(senderRole: SwarmRole | undefined, agents: Array<{ role: SwarmRole }>): boolean {
  if (senderRole === undefined) return false;
  return senderRole === 'coordinator' || isPairRoster(agents);
}

export type AssignmentReaction = 'skip' | 'nudge' | 'respawn' | 'start';

export function assignmentReaction(input: {
  owner: { status: SwarmAgentStatus; hasSession: boolean; busy: boolean };
  alreadyRespawnedForTask: boolean;
  canWake: boolean;
}): AssignmentReaction {
  const { owner, alreadyRespawnedForTask, canWake } = input;
  if (owner.busy) return 'skip';
  if (owner.status === 'standby' && !owner.hasSession) return alreadyRespawnedForTask ? 'skip' : 'start';
  if (!canWake) return 'skip';
  if (owner.hasSession) return owner.status === 'idle' ? 'nudge' : 'skip';
  if (owner.status !== 'done') return 'skip';
  return alreadyRespawnedForTask ? 'skip' : 'respawn';
}

export function allGoalsSettled(goals: SwarmGoal[], tasks: SwarmTask[]): boolean {
  return goals.every((g) => {
    const status = effectiveGoalStatus(g, tasks.filter((t) => t.goalId === g.id));
    return status === 'completed' || status === 'cancelled';
  });
}

export function swarmsToWatch(
  records: Array<{ workspaceId: string; status: SwarmStatus; agents: Array<{ sessionId?: string }> }>,
  aliveSessionIds: ReadonlySet<string>,
  alreadyWatched: ReadonlySet<string>,
): string[] {
  return records
    .filter((s) =>
      !alreadyWatched.has(s.workspaceId)
      && s.agents.some((a) => !!a.sessionId && aliveSessionIds.has(a.sessionId!)))
    .map((s) => s.workspaceId);
}

export function resumeHasNews(
  s: Pick<SwarmRecord, 'messages' | 'tasks' | 'goals'>,
  a: Pick<SwarmAgent, 'label' | 'role' | 'lastActivityAt' | 'createdAt'>,
): boolean {
  const since = a.lastActivityAt ?? a.createdAt ?? 0;
  const me = a.label.trim().toLocaleLowerCase();
  const forMe = (to: string | null | undefined) => to === '@all' || (to ?? '').trim().toLocaleLowerCase() === me;
  if (s.messages.some((m) => m.timestamp > since && !m.unverified && m.fromAgentLabel !== a.label && m.type !== 'resource_yield'
    && (forMe(m.toAgentLabel) || (m.fromAgentLabel === OPERATOR_LABEL && !m.toAgentLabel)))) return true;
  if (s.tasks.some((t) => (t.updatedAt ?? t.createdAt) > since && (a.role === 'coordinator' || (t.ownerAgentLabel ?? '').trim().toLocaleLowerCase() === me))) return true;
  return a.role === 'coordinator' && s.goals.some((g) => (g.updatedAt ?? g.createdAt) > since);
}
