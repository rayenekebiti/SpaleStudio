import type { WorkflowBinding, WorkflowReceipt } from '../../../shared/types';
import type { SwarmRecord } from './types';
import { compareTaskVersions, taskFieldVersions } from './plan-fold';
import { swarmScopeId } from './scope';

export function workflowBinding(record: SwarmRecord): WorkflowBinding {
  return { workspaceId: record.workspaceId, scopeId: record.agents.find(a => a.swarmScopeId)?.swarmScopeId ?? swarmScopeId(record.workspaceId),
    swarmCreatedAt: record.createdAt, rootPath: record.rootPath, projectId: record.projectId ?? null };
}
export function sameWorkflowBinding(a: WorkflowBinding, b: WorkflowBinding): boolean {
  return a.workspaceId === b.workspaceId && a.scopeId === b.scopeId && a.swarmCreatedAt === b.swarmCreatedAt
    && a.rootPath === b.rootPath && a.projectId === b.projectId;
}
export function mergeWorkflowReceipts(record: SwarmRecord, receipts: readonly WorkflowReceipt[]): SwarmRecord {
  if (record.historyCold || record.historyFallback) throw new Error('incomplete_history');
  const binding = workflowBinding(record);
  const ordered = [...receipts].sort((a, b) => a.committedAt - b.committedAt || (a.requestId < b.requestId ? -1 : a.requestId > b.requestId ? 1 : 0));
  if (ordered.some(r => r.schema !== 1 || !sameWorkflowBinding(r.binding, binding) || r.commitId !== r.record.workflowRevision
    || r.requestId !== r.request.requestId || !Array.isArray(r.record.agents) || !Array.isArray(r.record.tasks))) throw new Error('receipt_binding_mismatch');
  const prior = record.workflowRevision ? ordered.findIndex(r => r.commitId === record.workflowRevision) : -1;
  if (record.workflowRevision && prior === -1) throw new Error('receipt_chain_unavailable');
  let next = record;
  for (const receipt of ordered.slice(prior + 1)) {
    const agents = next.agents.map(agent => {
      const change = receipt.record.agents.find(a => a.id === agent.id && a.createdAt === agent.createdAt);
      return change && change.role !== agent.role ? { ...agent, role: change.role } : agent;
    });
    const tasks = next.tasks.map(task => {
      const change = receipt.record.tasks.find(t => t.id === task.id && t.createdAt === task.createdAt);
      if (!change || next.removedTaskIds?.includes(task.id)) return task;
      const updated = { ...task }, versions = taskFieldVersions(task);
      for (const field of ['ownerAgentLabel', 'status', 'blockedReason', 'completedAt'] as const) {
        const stamp = change.fieldVersions[field];
        if (!stamp || compareTaskVersions(stamp, versions[field]) <= 0) continue;
        if (field === 'ownerAgentLabel') updated.ownerAgentLabel = change.ownerAgentLabel;
        else if (field === 'status') updated.status = 'assigned';
        else delete updated[field];
        versions[field] = stamp;
      }
      updated.fieldVersions = versions;
      updated.updatedAt = Math.max(task.updatedAt, change.updatedAt);
      if (change.updatedAt >= task.updatedAt) updated.updatedBy = change.updatedBy;
      updated.authorAgentIds = [...new Set([...(task.authorAgentIds ?? []), ...change.authorAgentIds])].sort();
      updated.authorHistoryComplete = task.authorHistoryComplete === true && change.authorHistoryComplete;
      return updated;
    });
    next = { ...next, agents, tasks, workflowRevision: receipt.commitId };
  }
  return next;
}
