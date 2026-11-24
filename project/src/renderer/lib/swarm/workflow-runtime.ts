import type { NativeWorkflowClaim, WorkflowCommitResult, WorkflowReceipt, WorkflowResult } from '../../../shared/types';
import { useSwarmStore, assignCurrentTasks } from '../../stores/swarm-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { swarmRowContext } from '../swarm-row-context';
import { saveSwarm } from './history';
import { workflowContext, validateWorkflowPlan } from './role-changes';
import { installWorkflowAuthorityPorts, acquireWorkflowAuthority, invalidateWorkflowAuthority } from './role-requests';
import { mergeWorkflowReceipts, sameWorkflowBinding, workflowBinding } from './workflow-receipts';
import type { SwarmRecord } from './types';

function open(workspaceId: string): boolean {
  const state = useEnhancedWorkspaceStore.getState();
  const swarm = useSwarmStore.getState();
  const rows = useOpenWorkspacesStore.getState().entries;
  return rows.some(row => swarmRowContext(row, state.currentWorkspaceId, swarm.openedWorkspaceId, rows) === workspaceId);
}
function current(workspaceId: string): SwarmRecord | undefined {
  const state = useSwarmStore.getState(), record = state.swarms[workspaceId];
  return state.hydrated && record && !record.historyCold && !record.historyFallback && open(workspaceId) ? record : undefined;
}
function merge(receipts: WorkflowReceipt[], expected: SwarmRecord): boolean {
  const binding = workflowBinding(expected);
  let merged = false;
  useSwarmStore.setState(state => {
    const record = current(binding.workspaceId);
    if (!record || !sameWorkflowBinding(binding, workflowBinding(record))) return state;
    const next = mergeWorkflowReceipts(record, receipts);
    merged = true;
    if (next === record) return state;
    return { ...state, rev: state.rev + 1, swarms: { ...state.swarms, [binding.workspaceId]: {
      ...next, agents: assignCurrentTasks(next.agents, next.tasks),
    } } };
  });
  return merged;
}
function pending(receipt: WorkflowReceipt, code: string): WorkflowCommitResult {
  return { ok: true, state: 'applied_sync_pending', requestId: receipt.requestId, commitId: receipt.commitId,
    rosterRevision: receipt.after.rosterRevision, taskRevision: receipt.after.taskRevision, code };
}
async function receiptsFor(record: SwarmRecord): Promise<WorkflowReceipt[]> {
  const receipts = await window.spalestudio.swarmWorkflowReceipts?.(workflowBinding(record));
  if (!Array.isArray(receipts)) throw new Error('receipts_unavailable');
  return receipts;
}
export async function reconcileWorkflowRequest(requestId: string): Promise<WorkflowResult> {
  let receipt: WorkflowReceipt | null | undefined;
  try { receipt = await window.spalestudio.swarmWorkflowReceipt?.(requestId); }
  catch { return { ok: false, state: 'unavailable', requestId, code: 'receipt_unavailable' }; }
  if (!receipt || receipt.schema !== 1 || receipt.requestId !== requestId || !receipt.commitId || !receipt.binding)
    return { ok: false, state: 'unavailable', requestId, code: 'receipt_unavailable' };
  const record = current(receipt.binding.workspaceId);
  if (!record || !sameWorkflowBinding(workflowBinding(record), receipt.binding)) return pending(receipt, 'workspace_no_longer_open');
  try {
    const receipts = await receiptsFor(record);
    if (!merge(receipts, record)) return pending(receipt, 'workspace_changed');
    const projected = await window.spalestudio.swarmWorkflowProject?.(requestId);
    if (!projected?.ok || projected.requestId !== requestId || projected.commitId !== receipt.commitId) return pending(receipt, 'projection_sync_pending');
    return projected;
  } catch { return pending(receipt, 'projection_sync_pending'); }
}
async function reconcileWorkflowContext(workspaceId: string, scopeId: string, swarmCreatedAt: number) {
  const record = current(workspaceId);
  if (!record || record.createdAt !== swarmCreatedAt || workflowBinding(record).scopeId !== scopeId) return { ok: false, code: 'workspace_changed' };
  try {
    const receipts = await receiptsFor(record);
    if (!merge(receipts, record)) return { ok: false, code: 'workspace_changed' };
    const latest = current(workspaceId);
    if (!latest || !sameWorkflowBinding(workflowBinding(record), workflowBinding(latest))) return { ok: false, code: 'workspace_changed' };
    await saveSwarm(latest);
    for (const receipt of receipts) await window.spalestudio.swarmWorkflowProject?.(receipt.requestId);
    return { ok: true };
  } catch { return { ok: false, code: 'recovery_unconfirmed' }; }
}
async function commitAuthorizedWorkflowChange(claim: NativeWorkflowClaim): Promise<WorkflowCommitResult> {
  await window.spalestudio.swarmWorkflowCommit?.(claim);
  const result = await reconcileWorkflowRequest(claim.requestId);
  return result.ok ? result : { ok: false, state: 'unavailable', requestId: claim.requestId, code: result.code };
}
const ports = {
  workflowContext: (swarm: SwarmRecord) => open(swarm.workspaceId) ? workflowContext(swarm) : { ok: false as const, code: 'workspace_closed' },
  validateWorkflowPlan, commitAuthorizedWorkflowChange, reconcileWorkflowContext, reconcileWorkflowRequest,
};
let references = 0;
let dispose: (() => void) | undefined;
export function acquireWorkflowRuntime(): () => void {
  references++;
  if (references === 1) {
    const uninstall = installWorkflowAuthorityPorts(ports);
    const release = acquireWorkflowAuthority();
    const unsubscribe = useOpenWorkspacesStore.subscribe((state, previous) => {
      if (state.entries !== previous.entries) invalidateWorkflowAuthority();
    });
    dispose = () => { unsubscribe(); release(); uninstall(); };
  }
  let released = false;
  return () => { if (released) return; released = true; if (--references === 0) { dispose?.(); dispose = undefined; } };
}
if (import.meta.hot) import.meta.hot.dispose(() => { dispose?.(); dispose = undefined; references = 0; });
