import type { TrustedWorkflowContext, WorkflowChangePlanV1, WorkflowRole } from '../../../shared/types';
import { SCOPE_ID_RE, swarmScopeId } from './scope';
import { SWARM_ROLES, type SwarmRecord } from './types';

export type WorkflowChecked<T> = { ok: true; value: T } | { ok: false; code: string };
type AuthorHistory = { authorAgentIds: string[]; authorHistoryComplete: boolean };
export type WorkflowContextV1 = Omit<TrustedWorkflowContext, 'tasks'> & {
  tasks: Array<TrustedWorkflowContext['tasks'][number] & AuthorHistory>;
};
const statuses = new Set(['open', 'assigned', 'planning', 'building', 'review', 'done', 'blocked', 'cancelled']);
const transferStatuses = new Set(['open', 'assigned', 'planning', 'building']);
const reviewStates = new Set(['queued', 'active', 'returned', 'approved', 'unavailable']);
const roles = new Set<string>(SWARM_ROLES);
const validRole = (v: unknown): v is WorkflowRole => typeof v === 'string' && roles.has(v);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512
  && v.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(v);
const nullableId = (v: unknown) => v === null || id(v);
const timestamp = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).length === expected.length
  && expected.every(k => Object.prototype.hasOwnProperty.call(v, k));
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byId = <T extends { id: string }>(a: T, b: T) => ordinal(a.id, b.id);
const fail = (code: string): { ok: false; code: string } => ({ ok: false, code });
function stringSet(value: unknown): string[] | null {
  return Array.isArray(value) && Array.from(value).every(id) ? [...new Set<string>(value)].sort(ordinal) : null;
}

export function workflowContext(swarm: SwarmRecord): WorkflowChecked<WorkflowContextV1> {
  if (!object(swarm) || !id(swarm.workspaceId) || !timestamp(swarm.createdAt)
    || !Array.isArray(swarm.agents) || !Array.isArray(swarm.tasks)) return fail('invalid_context');
  if (swarm.historyCold || swarm.historyFallback || swarm.historyError
    || swarm.historyTaskCount !== undefined && (!timestamp(swarm.historyTaskCount) || swarm.historyTaskCount > swarm.tasks.length)) {
    return fail('incomplete_history');
  }
  const agents: WorkflowContextV1['agents'] = [];
  const agentIds = new Set<string>(), labels = new Map<string, string>(), sessions = new Set<string>(), scopes = new Set<string>();
  for (const agent of swarm.agents) {
    if (!object(agent) || !id(agent.id) || agent.workspaceId !== swarm.workspaceId || !id(agent.label)
      || !timestamp(agent.createdAt) || !validRole(agent.role)) return fail('invalid_agent');
    if (agentIds.has(agent.id) || labels.has(agent.label)) return fail('ambiguous_agent');
    if (agent.swarmScopeId !== undefined) {
      if (typeof agent.swarmScopeId !== 'string' || !SCOPE_ID_RE.test(agent.swarmScopeId)) return fail('invalid_scope');
      scopes.add(agent.swarmScopeId);
    }
    const sessionId = agent.sessionId ?? null;
    if (!nullableId(sessionId)) return fail('invalid_session');
    if (sessionId && sessions.has(sessionId)) return fail('ambiguous_session');
    if (sessionId) sessions.add(sessionId);
    agentIds.add(agent.id); labels.set(agent.label, agent.id);
    agents.push({ id: agent.id, workspaceId: agent.workspaceId, createdAt: agent.createdAt,
      label: agent.label, role: agent.role, sessionId });
  }
  if (scopes.size > 1) return fail('ambiguous_scope');
  const scopeId = scopes.values().next().value ?? swarmScopeId(swarm.workspaceId);
  const coordinators = agents.filter(agent => agent.role === 'coordinator');
  if (coordinators.length > 1) return fail('ambiguous_coordinator');
  const coordinatorAgentId = coordinators[0]?.id ?? null;
  const removedTaskIds = stringSet(swarm.removedTaskIds === undefined ? [] : swarm.removedTaskIds);
  if (!removedTaskIds) return fail('invalid_removed_tasks');
  const removed = new Set(removedTaskIds), taskIds = new Set<string>();
  const tasks: WorkflowContextV1['tasks'] = [];
  for (const task of swarm.tasks) {
    if (!object(task) || !id(task.id) || task.workspaceId !== swarm.workspaceId || !timestamp(task.createdAt)
      || !timestamp(task.updatedAt) || !id(task.goalId) || !statuses.has(task.status)) return fail('invalid_task');
    if (taskIds.has(task.id) || removed.has(task.id)) return fail('ambiguous_task');
    taskIds.add(task.id);
    const dependsOn = stringSet(task.dependsOn);
    if (!dependsOn) return fail('invalid_dependencies');
    const ownerLabel = task.ownerAgentLabel;
    if (ownerLabel !== undefined && (!id(ownerLabel) || !labels.has(ownerLabel))) return fail('unknown_owner');
    const ownerAgentId = ownerLabel === undefined ? null : labels.get(ownerLabel)!;
    let reviewerAgentId: string | null = null, reviewState: string | null = null;
    if (task.review !== undefined && task.review !== null) {
      if (!object(task.review) || !id(task.review.reviewerAgentLabel) || !labels.has(task.review.reviewerAgentLabel)
        || !reviewStates.has(task.review.state)) return fail('unknown_reviewer');
      reviewerAgentId = labels.get(task.review.reviewerAgentLabel)!; reviewState = task.review.state;
    }
    const history = task as typeof task & { authorAgentIds?: unknown; authorHistoryComplete?: unknown };
    const retainedAuthors = stringSet(history.authorAgentIds === undefined ? [] : history.authorAgentIds);
    if (!retainedAuthors || history.authorHistoryComplete !== undefined && typeof history.authorHistoryComplete !== 'boolean'
      || history.authorHistoryComplete === true && history.authorAgentIds === undefined) return fail('invalid_author_history');
    const authorAgentIds = [...new Set([...retainedAuthors, ...(ownerAgentId ? [ownerAgentId] : [])])].sort(ordinal);
    tasks.push({ id: task.id, workspaceId: task.workspaceId, createdAt: task.createdAt, ownerAgentId, reviewerAgentId,
      reviewState, status: task.status, goalId: task.goalId, dependsOn, updatedAt: task.updatedAt,
      authorAgentIds, authorHistoryComplete: history.authorHistoryComplete === true });
  }
  agents.sort(byId); tasks.sort(byId);
  const binding = { workspaceId: swarm.workspaceId, scopeId, swarmCreatedAt: swarm.createdAt };
  const rosterRevision = 'roster-v1:' + JSON.stringify({ ...binding,
    agents: agents.map(({ id, workspaceId, createdAt, label, role }) => ({ id, workspaceId, createdAt, label, role })), coordinatorAgentId });
  const taskRevision = 'tasks-v1:' + JSON.stringify({ ...binding, tasks, removedTaskIds });
  if (rosterRevision.length > 4 * 1024 * 1024 || taskRevision.length > 4 * 1024 * 1024) return fail('context_too_large');
  return { ok: true, value: { schema: 1, ...binding, rosterRevision, taskRevision, coordinatorAgentId, agents, tasks, removedTaskIds } };
}

function validateAgainst(context: WorkflowContextV1, plan: WorkflowChangePlanV1): WorkflowChecked<WorkflowChangePlanV1> {
  if (!object(plan) || !keys(plan, ['schema', 'workspaceId', 'scopeId', 'rosterRevision', 'taskRevision', 'roles', 'taskOwners', 'coordinator'])
    || plan.schema !== 1 || !Array.isArray(plan.roles) || !Array.isArray(plan.taskOwners)
    || plan.roles.length > 128 || plan.taskOwners.length > 1024
    || !object(plan.coordinator) || !keys(plan.coordinator, ['expectedAgentId', 'newAgentId'])
    || !nullableId(plan.coordinator.expectedAgentId) || !nullableId(plan.coordinator.newAgentId)) return fail('invalid_plan');
  if (plan.workspaceId !== context.workspaceId || plan.scopeId !== context.scopeId) return fail('stale_binding');
  if (plan.rosterRevision !== context.rosterRevision || plan.taskRevision !== context.taskRevision) return fail('stale_revision');
  if (!plan.roles.length && !plan.taskOwners.length) return fail('empty_plan');
  if (plan.coordinator.expectedAgentId !== context.coordinatorAgentId) return fail('stale_coordinator');
  const agents = new Map(context.agents.map(agent => [agent.id, agent]));
  const tasks = new Map(context.tasks.map(task => [task.id, task]));
  const finalRoles = new Map(context.agents.map(agent => [agent.id, agent.role]));
  let previous = '';
  for (const change of plan.roles) {
    if (!object(change) || !keys(change, ['agentId', 'expectedRole', 'newRole']) || !id(change.agentId)
      || change.agentId <= previous || !validRole(change.expectedRole) || !validRole(change.newRole)) return fail('invalid_role_change');
    previous = change.agentId;
    const agent = agents.get(change.agentId);
    if (!agent) return fail('removed_agent');
    if (agent.role !== change.expectedRole) return fail('stale_role');
    if (change.expectedRole === change.newRole) return fail('unchanged_role');
    finalRoles.set(agent.id, change.newRole);
    if (change.newRole === 'reviewer') {
      const pending = context.tasks.filter(task => task.status === 'review');
      if (pending.some(task => task.authorAgentIds.includes(agent.id))) return fail('self_review');
      if (pending.some(task => !task.authorHistoryComplete)) return fail('author_history_unknown');
    }
  }
  const finalCoordinators = [...finalRoles].filter(([, role]) => role === 'coordinator').map(([agentId]) => agentId);
  if (finalCoordinators.length > 1 || (finalCoordinators[0] ?? null) !== plan.coordinator.newAgentId) return fail('invalid_coordinator');
  previous = '';
  for (const change of plan.taskOwners) {
    if (!object(change) || !keys(change, ['taskId', 'expectedOwnerAgentId', 'newOwnerAgentId']) || !id(change.taskId)
      || change.taskId <= previous || !nullableId(change.expectedOwnerAgentId) || !nullableId(change.newOwnerAgentId)) return fail('invalid_owner_change');
    previous = change.taskId;
    const task = tasks.get(change.taskId);
    if (!task) return fail('removed_task');
    if (task.ownerAgentId !== change.expectedOwnerAgentId) return fail('stale_owner');
    if (!change.newOwnerAgentId) return fail('unsupported_owner_clear');
    if (change.expectedOwnerAgentId === change.newOwnerAgentId) return fail('unchanged_owner');
    if (!agents.has(change.newOwnerAgentId)) return fail('removed_agent');
    if (!transferStatuses.has(task.status)) return fail('task_not_transferable');
    if (task.reviewerAgentId === change.newOwnerAgentId || finalRoles.get(change.newOwnerAgentId) === 'reviewer') return fail('self_review');
  }
  return { ok: true, value: plan };
}

export function validateWorkflowPlan(swarm: SwarmRecord, plan: WorkflowChangePlanV1): WorkflowChecked<WorkflowChangePlanV1> {
  const context = workflowContext(swarm);
  return context.ok ? validateAgainst(context.value, plan) : context;
}

export interface WorkflowChangeEffects {
  roles: Array<{ agentId: string; expectedRole: WorkflowRole; newRole: WorkflowRole }>;
  taskOwners: Array<AuthorHistory & { taskId: string; ownerAgentId: string; ownerAgentLabel: string; status: 'assigned' }>;
}
export function workflowChangeEffects(swarm: SwarmRecord, plan: WorkflowChangePlanV1): WorkflowChecked<WorkflowChangeEffects> {
  const context = workflowContext(swarm);
  if (!context.ok) return context;
  const checked = validateAgainst(context.value, plan);
  if (!checked.ok) return checked;
  const agents = new Map(context.value.agents.map(agent => [agent.id, agent]));
  const tasks = new Map(context.value.tasks.map(task => [task.id, task]));
  return { ok: true, value: {
    roles: plan.roles.map(change => ({ ...change })),
    taskOwners: plan.taskOwners.map(change => {
      const task = tasks.get(change.taskId)!, owner = agents.get(change.newOwnerAgentId!)!;
      return { taskId: task.id, ownerAgentId: owner.id, ownerAgentLabel: owner.label, status: 'assigned',
        authorAgentIds: [...new Set([...task.authorAgentIds, owner.id])].sort(ordinal),
        authorHistoryComplete: task.authorHistoryComplete };
    }),
  } };
}
