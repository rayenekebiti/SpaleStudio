import type { WorkflowChangePlanV1 } from '../../../shared/types';
import { SWARM_ROLES, type SwarmRole, type SwarmTaskStatus } from './types';

export type WorkflowProblem = 'usage-limit' | 'access-denied' | 'delivery-stalled' | 'connection' | 'awaiting-input' | 'unknown';
export interface WorkflowEvidence {
  agentId: string;
  kind: WorkflowProblem;
  confidence: 'observed' | 'reported';
  observedAt: number;
  unreadCount?: number;
}
export interface WorkflowAgent {
  id: string;
  label: string;
  role: SwarmRole;
  available: boolean;
}
export interface WorkflowTask {
  id: string;
  title: string;
  ownerAgentId: string | null;
  status: SwarmTaskStatus;
  authorAgentIds: readonly string[];
  authorHistoryComplete: boolean;
  reviewerAgentId: string | null;
}
export interface WorkflowSnapshot {
  workspaceId: string;
  scopeId: string;
  rosterRevision: string;
  taskRevision: string;
  coordinatorAgentId: string | null;
  agents: readonly WorkflowAgent[];
  tasks: readonly WorkflowTask[];
}
export interface WorkflowRoleChange {
  agentId: string;
  expectedRole: SwarmRole;
  newRole: SwarmRole;
}
export interface WorkflowTaskTransfer {
  taskId: string;
  expectedOwnerAgentId: string | null;
  newOwnerAgentId: string;
  expectedStatus: SwarmTaskStatus;
  newStatus: 'assigned';
}
export interface WorkflowDraft {
  roles: WorkflowRoleChange[];
  taskOwners: WorkflowTaskTransfer[];
}
export interface WorkflowProposal {
  id: string;
  workspaceId: string;
  scopeId: string;
  rosterRevision: string;
  taskRevision: string;
  expiresAt: number;
  evidence: readonly WorkflowEvidence[];
  draft: WorkflowDraft;
}
export type ReviewedWorkflowPlan = WorkflowChangePlanV1;

export const WORKFLOW_PROBLEM_LABELS: Record<WorkflowProblem, string> = {
  'usage-limit': 'Provider usage limit reached',
  'access-denied': 'Provider access is unavailable',
  'delivery-stalled': 'Messages are waiting without confirmed delivery',
  connection: 'Connection needs checking',
  'awaiting-input': 'Agent is waiting for input or approval',
  unknown: 'Availability has not been confirmed',
};

export function workflowAdvice(evidence: WorkflowEvidence): string {
  if (evidence.confidence === 'reported') return 'This is an agent report. Check the evidence before changing the team.';
  switch (evidence.kind) {
    case 'usage-limit': return 'Review a replacement for pending work. No reset time or token balance is assumed.';
    case 'access-denied': return 'Check the provider login or account access. A team change does not repair that access.';
    case 'delivery-stalled': return 'Check inbox delivery and the terminal status first. Waiting mail is not evidence of exhausted tokens.';
    case 'connection': return 'Check the connection first. A temporary interruption does not require a role change.';
    case 'awaiting-input': return 'Open the terminal and inspect what the agent needs.';
    default: return 'Inspect the agent before choosing a replacement.';
  }
}

export function cloneWorkflowDraft(draft: WorkflowDraft): WorkflowDraft {
  return { roles: draft.roles.map(row => ({ ...row })), taskOwners: draft.taskOwners.map(row => ({ ...row })) };
}

export function suggestWorkflowRecovery(snapshot: WorkflowSnapshot, evidence: readonly WorkflowEvidence[]): WorkflowDraft {
  if (snapshot.agents.filter(a => a.role === 'coordinator').length > 1) return { roles: [], taskOwners: [] };
  const blocked = new Set(evidence.filter(e => e.confidence === 'observed' && snapshot.agents.some(a => a.id === e.agentId && !a.available)
    && (e.kind === 'usage-limit' || e.kind === 'access-denied')).map(e => e.agentId));
  const roles = new Map(snapshot.agents.map(a => [a.id, a.role]));
  const load = new Map(snapshot.agents.map(a => [a.id, snapshot.tasks.filter(t => t.ownerAgentId === a.id && t.status !== 'done' && t.status !== 'cancelled').length]));
  const available = () => snapshot.agents.filter(a => a.available && !blocked.has(a.id));
  const reviewAuthors = new Set(snapshot.tasks.filter(t => t.status === 'review').flatMap(t => [...t.authorAgentIds, ...(t.ownerAgentId ? [t.ownerAgentId] : [])]));
  const chosen = new Set<string>();
  for (const role of ['coordinator', 'reviewer'] as const) {
    if (role === 'reviewer' && snapshot.tasks.some(t => t.status === 'review' && t.authorHistoryComplete !== true)) continue;
    const missing = snapshot.agents.find(a => a.role === role && blocked.has(a.id));
    if (!missing) continue;
    const existing = available().find(a => roles.get(a.id) === role && (role !== 'reviewer' || !reviewAuthors.has(a.id)));
    if (existing) { roles.set(missing.id, 'custom'); chosen.add(existing.id); continue; }
    const candidates = available().filter(a => !chosen.has(a.id) && roles.get(a.id) !== 'coordinator'
      && (role !== 'reviewer' || !reviewAuthors.has(a.id)));
    const preference: SwarmRole[] = role === 'coordinator'
      ? ['builder', 'scout', 'custom', 'verifier', 'reviewer', 'coordinator']
      : ['verifier', 'scout', 'custom', 'builder', 'reviewer', 'coordinator'];
    candidates.sort((a, b) => preference.indexOf(roles.get(a.id)!) - preference.indexOf(roles.get(b.id)!)
      || (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id));
    const replacement = candidates[0];
    if (!replacement) continue;
    roles.set(missing.id, 'custom'); roles.set(replacement.id, role); chosen.add(replacement.id);
  }
  const taskOwners: WorkflowTaskTransfer[] = [];
  for (const task of [...snapshot.tasks].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!task.ownerAgentId || !blocked.has(task.ownerAgentId) || !['open', 'assigned', 'planning', 'building'].includes(task.status)) continue;
    const candidates = available().filter(a => roles.get(a.id) !== 'reviewer' && roles.get(a.id) !== 'coordinator' && a.id !== task.reviewerAgentId);
    candidates.sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id));
    const replacement = candidates[0];
    if (!replacement) continue;
    taskOwners.push({ taskId: task.id, expectedOwnerAgentId: task.ownerAgentId, newOwnerAgentId: replacement.id, expectedStatus: task.status, newStatus: 'assigned' });
    load.set(replacement.id, (load.get(replacement.id) ?? 0) + 1);
  }
  return {
    roles: snapshot.agents.filter(a => roles.get(a.id) !== a.role).map(a => ({ agentId: a.id, expectedRole: a.role, newRole: roles.get(a.id)! })),
    taskOwners,
  };
}

export function setWorkflowRole(snapshot: WorkflowSnapshot, draft: WorkflowDraft, agentId: string, newRole: SwarmRole): WorkflowDraft {
  const agent = snapshot.agents.find(a => a.id === agentId);
  if (!agent) return cloneWorkflowDraft(draft);
  return { roles: [...draft.roles.filter(row => row.agentId !== agentId), ...(agent.role === newRole ? [] : [{ agentId, expectedRole: agent.role, newRole }])], taskOwners: draft.taskOwners.map(row => ({ ...row })) };
}

export function setWorkflowTaskOwner(snapshot: WorkflowSnapshot, draft: WorkflowDraft, taskId: string, newOwnerAgentId: string | null): WorkflowDraft {
  const task = snapshot.tasks.find(t => t.id === taskId);
  if (!task) return cloneWorkflowDraft(draft);
  return {
    roles: draft.roles.map(row => ({ ...row })),
    taskOwners: [...draft.taskOwners.filter(row => row.taskId !== taskId), ...(newOwnerAgentId && newOwnerAgentId !== task.ownerAgentId
      ? [{ taskId, expectedOwnerAgentId: task.ownerAgentId, newOwnerAgentId, expectedStatus: task.status, newStatus: 'assigned' as const }] : [])],
  };
}

export function validateWorkflowDraft(snapshot: WorkflowSnapshot, proposal: WorkflowProposal, draft: WorkflowDraft, now = Date.now()): string[] {
  const errors: string[] = [];
  if (!draft || typeof draft !== 'object') return ['The proposal contains invalid changes.'];
  if (!proposal.id || !snapshot.workspaceId || !snapshot.scopeId || !snapshot.rosterRevision || !snapshot.taskRevision
    || proposal.workspaceId !== snapshot.workspaceId || proposal.scopeId !== snapshot.scopeId
    || proposal.rosterRevision !== snapshot.rosterRevision || proposal.taskRevision !== snapshot.taskRevision) errors.push('The team or task list changed. Request a fresh proposal.');
  if (!Number.isFinite(proposal.expiresAt) || proposal.expiresAt <= now) errors.push('This proposal has expired. Request a fresh proposal.');
  if (!Array.isArray(draft.roles) || !Array.isArray(draft.taskOwners)
    || draft.roles.length > snapshot.agents.length || draft.taskOwners.length > snapshot.tasks.length) return [...errors, 'The proposal contains invalid changes.'];
  if (Object.keys(draft).some(k => k !== 'roles' && k !== 'taskOwners')) errors.push('The proposal includes unsupported changes.');
  const agents = new Map(snapshot.agents.map(a => [a.id, a]));
  const tasks = new Map(snapshot.tasks.map(t => [t.id, t]));
  if (agents.size !== snapshot.agents.length || tasks.size !== snapshot.tasks.length) errors.push('The team or task identities are ambiguous.');
  const currentCoordinators = snapshot.agents.filter(a => a.role === 'coordinator');
  if (currentCoordinators.length > 1 || (currentCoordinators[0]?.id ?? null) !== snapshot.coordinatorAgentId) errors.push('The current coordinator identity is ambiguous. Request a fresh proposal.');
  const finalRoles = new Map(snapshot.agents.map(a => [a.id, a.role]));
  const seenRoles = new Set<string>(), seenTasks = new Set<string>();
  for (const row of draft.roles) {
    const agent = agents.get(row?.agentId);
    if (!agent || seenRoles.has(row.agentId) || !SWARM_ROLES.includes(row.newRole) || row.expectedRole !== agent.role
      || Object.keys(row).some(k => !['agentId', 'expectedRole', 'newRole'].includes(k))) { errors.push('A role change is invalid or out of date.'); continue; }
    if (row.newRole === row.expectedRole) errors.push('The proposal contains an unchanged role. Refresh the proposal.');
    seenRoles.add(row.agentId); finalRoles.set(row.agentId, row.newRole);
    if (row.newRole !== agent.role && row.newRole !== 'custom' && !agent.available) errors.push(`${agent.label} is not confirmed available for a new role.`);
    if (row.newRole === 'reviewer' && row.newRole !== agent.role
      && snapshot.tasks.some(t => t.status === 'review' && (t.ownerAgentId === agent.id || t.authorAgentIds.includes(agent.id)))) errors.push(`${agent.label} cannot take over review of their own pending work.`);
    if (row.newRole === 'reviewer' && row.newRole !== agent.role
      && snapshot.tasks.some(t => t.status === 'review' && t.authorHistoryComplete !== true)) errors.push('Author history is incomplete for work awaiting review. Confirm its history before choosing a new reviewer.');
  }
  if ([...finalRoles.values()].filter(role => role === 'coordinator').length > 1) errors.push('Choose one coordinator; explicitly change the previous coordinator in this proposal.');
  for (const row of draft.taskOwners) {
    const task = tasks.get(row?.taskId), target = agents.get(row?.newOwnerAgentId);
    if (!task || !target || seenTasks.has(row.taskId) || row.expectedOwnerAgentId !== task.ownerAgentId || row.expectedStatus !== task.status
      || row.newStatus !== 'assigned' || !['open', 'assigned', 'planning', 'building'].includes(task.status)
      || Object.keys(row).some(k => !['taskId', 'expectedOwnerAgentId', 'newOwnerAgentId', 'expectedStatus', 'newStatus'].includes(k))) { errors.push('A task transfer is invalid or out of date.'); continue; }
    if (row.expectedOwnerAgentId === row.newOwnerAgentId) errors.push('The proposal contains an unchanged owner. Refresh the proposal.');
    if (task.reviewerAgentId === target.id) errors.push(`${target.label} is the recorded reviewer and cannot take ownership of this task.`);
    seenTasks.add(row.taskId);
    if (!target.available) errors.push(`${target.label} is not confirmed available for the task.`);
    if (finalRoles.get(target.id) === 'reviewer') errors.push(`${target.label} cannot receive implementation work while taking the reviewer role.`);
  }
  if (!draft.roles.some(row => row && row.newRole !== row.expectedRole) && !draft.taskOwners.some(row => row && row.newOwnerAgentId !== row.expectedOwnerAgentId)) errors.push('Choose at least one change, or reject the proposal.');
  return [...new Set(errors)];
}

export function reviewedWorkflowPlan(snapshot: WorkflowSnapshot, proposal: WorkflowProposal, draft: WorkflowDraft, now = Date.now()): Readonly<ReviewedWorkflowPlan> {
  const errors = validateWorkflowDraft(snapshot, proposal, draft, now);
  if (errors.length) throw new Error(errors[0]);
  const roles = draft.roles.filter(row => row.expectedRole !== row.newRole).map(row => Object.freeze({ ...row })).sort((a, b) => (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0));
  const taskOwners = draft.taskOwners.filter(row => row.expectedOwnerAgentId !== row.newOwnerAgentId).map(row => Object.freeze({ taskId: row.taskId, expectedOwnerAgentId: row.expectedOwnerAgentId, newOwnerAgentId: row.newOwnerAgentId })).sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0));
  Object.freeze(roles); Object.freeze(taskOwners);
  const selectedCoordinator = snapshot.agents.find(agent => (roles.find(row => row.agentId === agent.id)?.newRole ?? agent.role) === 'coordinator')?.id ?? null;
  const coordinator = Object.freeze({ expectedAgentId: snapshot.coordinatorAgentId, newAgentId: selectedCoordinator });
  return Object.freeze({ schema: 1 as const, workspaceId: snapshot.workspaceId, scopeId: snapshot.scopeId,
    rosterRevision: snapshot.rosterRevision, taskRevision: snapshot.taskRevision, roles, taskOwners, coordinator });
}
