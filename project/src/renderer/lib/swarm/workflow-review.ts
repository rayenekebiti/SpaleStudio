import type { WorkflowRequest } from '../../../shared/types';
import type { SwarmRecord, SwarmRole } from './types';
import { workflowContext } from './role-changes';
import { setWorkflowRole, suggestWorkflowRecovery, type WorkflowEvidence, type WorkflowProposal, type WorkflowSnapshot } from './recovery-proposal';
import type {} from '../resource-provider';
export const WORKFLOW_REVIEW_EVENT = 'spalestudio:workflow-review-role';
export function requestWorkflowRoleReview(workspaceId: string, agentId: string, role: SwarmRole): void {
  window.dispatchEvent(new CustomEvent(WORKFLOW_REVIEW_EVENT, { detail: { workspaceId, agentId, role } }));
}
export function workflowReviewState(swarm: SwarmRecord, sessions: readonly { id: string }[], now = Date.now()) {
  const result = workflowContext(swarm);
  if (!result.ok) throw new Error(result.code);
  const context = result.value;
  const evidence: WorkflowEvidence[] = [];
  for (const agent of swarm.agents) {
    const at = agent.lastActivityAt || now;
    if (agent.providerState === 'rate-limited') evidence.push({ agentId: agent.id, kind: 'usage-limit', confidence: 'observed', observedAt: at });
    else if (agent.providerState === 'awaiting-input') {
      const access = /^(?:(?:api\s+)?error\s*:\s*)?(?:authentication required|(?:you are |you're )?not logged in|please (?:log in|sign in|authenticate)|login required)\b/i.test(agent.providerReason ?? '');
      evidence.push({ agentId: agent.id, kind: access ? 'access-denied' : 'awaiting-input', confidence: 'observed', observedAt: at });
    } else {
      const waiting = swarm.messages.filter(message => now - message.timestamp > 30000 && message.delivery?.some(d => d.label === agent.label && d.state === 'held')).length;
      if (waiting) evidence.push({ agentId: agent.id, kind: 'delivery-stalled', confidence: 'observed', observedAt: now, unreadCount: waiting });
      else if (agent.status === 'error') evidence.push({ agentId: agent.id, kind: 'unknown', confidence: 'observed', observedAt: at });
    }
  }
  const unavailable = new Set(evidence.filter(e => ['usage-limit', 'access-denied', 'awaiting-input'].includes(e.kind)).map(e => e.agentId));
  const snapshot: WorkflowSnapshot = { workspaceId: context.workspaceId, scopeId: context.scopeId,
    rosterRevision: context.rosterRevision, taskRevision: context.taskRevision, coordinatorAgentId: context.coordinatorAgentId,
    agents: context.agents.map(agent => {
      const runtime = swarm.agents.find(a => a.id === agent.id)!;
      return { id: agent.id, label: agent.label, role: agent.role, available: !unavailable.has(agent.id) && !runtime.sessionSuspended
        && runtime.status !== 'error' && runtime.status !== 'done' && (!agent.sessionId || sessions.some(s => s.id === agent.sessionId)) };
    }),
    tasks: context.tasks.map(task => ({ id: task.id, title: swarm.tasks.find(t => t.id === task.id)?.title ?? task.id,
      ownerAgentId: task.ownerAgentId, reviewerAgentId: task.reviewerAgentId, status: task.status,
      authorAgentIds: task.authorAgentIds, authorHistoryComplete: task.authorHistoryComplete })),
  };
  return { snapshot, evidence };
}
export function operatorWorkflowProposal(snapshot: WorkflowSnapshot, evidence: WorkflowEvidence[], change?: { agentId: string; role: SwarmRole }): WorkflowProposal {
  let draft = suggestWorkflowRecovery(snapshot, evidence);
  if (change) draft = setWorkflowRole(snapshot, { roles: [], taskOwners: [] }, change.agentId, change.role);
  return { id: 'operator-' + crypto.randomUUID(), workspaceId: snapshot.workspaceId, scopeId: snapshot.scopeId,
    rosterRevision: snapshot.rosterRevision, taskRevision: snapshot.taskRevision, expiresAt: Date.now() + 15 * 60 * 1000, evidence, draft };
}
export function requestedWorkflowProposal(request: WorkflowRequest, snapshot: WorkflowSnapshot): WorkflowProposal {
  return { id: request.requestId, workspaceId: request.plan.workspaceId, scopeId: request.plan.scopeId,
    rosterRevision: request.plan.rosterRevision, taskRevision: request.plan.taskRevision, expiresAt: request.expiresAt,
    evidence: request.actor.kind === 'agent' ? [{ agentId: request.actor.agentId, kind: 'unknown', confidence: 'reported', observedAt: request.createdAt }] : [],
    draft: { roles: request.plan.roles.map(role => ({ ...role })), taskOwners: request.plan.taskOwners.map(owner => ({ ...owner,
      newOwnerAgentId: owner.newOwnerAgentId!, expectedStatus: snapshot.tasks.find(t => t.id === owner.taskId)?.status ?? 'open', newStatus: 'assigned' })) },
  };
}
