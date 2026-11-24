import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { WorkflowResult } from '../../../shared/types';
import { ROLE_LABEL, SWARM_ROLES, type SwarmRole } from '../../lib/swarm/types';
import {
  cloneWorkflowDraft, reviewedWorkflowPlan, setWorkflowRole, setWorkflowTaskOwner,
  validateWorkflowDraft, workflowAdvice, WORKFLOW_PROBLEM_LABELS,
  type ReviewedWorkflowPlan, type WorkflowProposal, type WorkflowSnapshot,
} from '../../lib/swarm/recovery-proposal';
import { useOwnerDocument } from '../../lib/owner-document';

export type WorkflowRecoveryResult = WorkflowResult;
export interface WorkflowRecoveryDialogProps {
  proposal: WorkflowProposal;
  snapshot: WorkflowSnapshot;
  supported: boolean;
  onApprove: (plan: Readonly<ReviewedWorkflowPlan>, requestId: string) => Promise<WorkflowRecoveryResult>;
  onReject: (requestId: string) => Promise<WorkflowRecoveryResult>;
  onFinished: (state: 'applied' | 'applied_sync_pending' | 'denied', result: WorkflowResult) => void;
  onInspectAgent?: (agentId: string) => void;
  onDismiss?: () => void;
}

const styles = `
.sw-workflow-veil{position:fixed;inset:0;z-index:var(--z-modal,1000);display:grid;place-items:center;background:#000b;padding:16px;box-sizing:border-box}
.sw-workflow-dialog{width:min(760px,100%);max-height:calc(100dvh - 32px);display:flex;flex-direction:column;overflow:hidden;color:var(--text-primary,#eee);background:var(--bg-secondary,#19191b);border:1px solid var(--border-primary,#555);border-radius:16px;box-shadow:0 24px 90px #0009;font:14px/1.45 var(--font-ui,system-ui);box-sizing:border-box}
.sw-workflow-dialog h2{font-size:20px;line-height:1.25;margin:0 0 8px}.sw-workflow-dialog h3{font-size:15px;margin:22px 0 8px}.sw-workflow-dialog p{margin:6px 0;color:var(--text-secondary,#aaa)}
.sw-workflow-header{position:relative;padding:22px 56px 16px 24px;border-bottom:1px solid var(--border-primary,#444)}
.sw-workflow-dialog .sw-workflow-close{position:absolute;top:16px;right:16px;display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;background:none;color:var(--text-secondary,#aaa);border-radius:7px}
.sw-workflow-dialog .sw-workflow-close:hover:not(:disabled){color:var(--text-primary,#eee);background:#ffffff12}
.sw-workflow-body{padding:0 24px 16px;overflow:auto;min-height:0;overscroll-behavior:contain}
.sw-workflow-evidence{padding:12px 14px;margin-top:12px;border:1px solid var(--border-primary,#444);border-radius:9px;background:var(--bg-primary,#111)}
.sw-workflow-evidence strong{display:block}.sw-workflow-evidence small{color:var(--text-secondary,#aaa)}
.sw-workflow-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(150px,240px);gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--border-primary,#333)}
.sw-workflow-row span{overflow-wrap:anywhere}.sw-workflow-row small{display:block;color:var(--text-secondary,#aaa);font-size:12px}
.sw-workflow-dialog select,.sw-workflow-dialog button{font:inherit;color:inherit;background:var(--bg-primary,#111);border:1px solid var(--border-primary,#555);border-radius:7px;padding:9px 12px;min-width:0}
.sw-workflow-dialog select{width:100%}.sw-workflow-dialog button{cursor:pointer}.sw-workflow-dialog :disabled{opacity:.55;cursor:default}
.sw-workflow-dialog :focus-visible{outline:2px solid var(--accent,#e88a59);outline-offset:2px}
.sw-workflow-footer{padding:14px 24px 20px;border-top:1px solid var(--border-primary,#444);background:var(--bg-secondary,#19191b)}
.sw-workflow-actions{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;margin-top:12px}
.sw-workflow-approve{background:var(--accent,#e88a59)!important;color:#111!important;border-color:transparent!important;font-weight:650!important}
.sw-workflow-errors{color:#ffb6aa;margin:0;padding-left:18px}.sw-workflow-inspect{margin-top:8px;padding:5px 9px!important;font-size:12px!important}
@media(max-width:480px){.sw-workflow-header,.sw-workflow-footer{padding:16px}.sw-workflow-header{padding-right:52px}.sw-workflow-body{padding:0 16px 12px}.sw-workflow-row{grid-template-columns:1fr;gap:6px}.sw-workflow-actions{justify-content:stretch}.sw-workflow-actions button{flex:1}.sw-workflow-dialog h2{font-size:18px}}
`;

export const WorkflowRecoveryDialog: React.FC<WorkflowRecoveryDialogProps> = props => <WorkflowRecoveryCard key={props.proposal.id} {...props} />;

const WorkflowRecoveryCard: React.FC<WorkflowRecoveryDialogProps> = ({ proposal, snapshot, supported, onApprove, onReject, onFinished, onInspectAgent, onDismiss }) => {
  const ownerDocument = useOwnerDocument();
  const card = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  const [draft, setDraft] = useState(() => cloneWorkflowDraft(proposal.draft));
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const validation = validateWorkflowDraft(snapshot, proposal, draft, now);
  const roles = new Map(snapshot.agents.map(agent => [agent.id, draft.roles.find(row => row.agentId === agent.id)?.newRole ?? agent.role]));
  const transferableTasks = snapshot.tasks.filter(task => ['open', 'assigned', 'planning', 'building'].includes(task.status));
  const changes = draft.roles.filter(row => row.expectedRole !== row.newRole).length + draft.taskOwners.filter(row => row.expectedOwnerAgentId !== row.newOwnerAgentId).length;

  useEffect(() => {
    mounted.current = true;
    const previous = ownerDocument.activeElement as HTMLElement | null;
    card.current?.focus({ preventScroll: true });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { mounted.current = false; clearInterval(timer); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);

  const decide = async (approve: boolean) => {
    if (lock.current) return;
    if (approve && (!supported || validation.length || error)) return;
    lock.current = true; setBusy(approve ? 'approve' : 'reject'); setError('');
    try {
      const result = approve ? await onApprove(reviewedWorkflowPlan(snapshot, proposal, draft, Date.now()), proposal.id) : await onReject(proposal.id);
      if (!mounted.current) return;
      if (approve && result.ok && (result.state === 'applied' || result.state === 'applied_sync_pending') && result.commitId) onFinished(result.state, result);
      else if (!approve && !result.ok && result.state === 'denied') onFinished('denied', result);
      else setError(result.state === 'stale' || result.state === 'revoked' || result.state === 'expired'
        ? 'The proposal changed, expired or was withdrawn. Review a fresh proposal.'
        : result.state === 'unavailable' ? 'Workflow changes are unavailable in this version. Your edited proposal is still here.'
        : 'The change was not confirmed. Your edited proposal is still here.');
    } catch {
      if (mounted.current) setError('The decision could not be confirmed. Your edited proposal is still here.');
    } finally {
      lock.current = false; if (mounted.current) setBusy(null);
    }
  };

  const onKey = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); if (!busy) void decide(false); return; }
    if (event.key !== 'Tab') return;
    const elements = Array.from(card.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []);
    if (!elements.length) { event.preventDefault(); return; }
    const first = elements[0], last = elements.at(-1)!;
    if (event.shiftKey && (event.target === first || event.target === card.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (event.target === last || event.target === card.current)) { event.preventDefault(); first.focus(); }
  };

  return createPortal(<div className="sw-workflow-veil" onClick={event => event.stopPropagation()}>
    <style>{styles}</style>
    <div ref={card} role="dialog" aria-modal="true" aria-labelledby="sw-workflow-title" aria-describedby="sw-workflow-description" tabIndex={-1} className="sw-workflow-dialog" onKeyDown={onKey}>
      <header className="sw-workflow-header">
        <h2 id="sw-workflow-title">Review workflow changes</h2>
        {onDismiss && <button type="button" className="sw-workflow-close" aria-label="Close without deciding" title="Close without deciding" disabled={!!busy} onClick={onDismiss}><X size={18} /></button>}
        <p id="sw-workflow-description">Edit the team and pending assignments below. Nothing changes until you approve this plan.</p>
      </header>
      <div className="sw-workflow-body">
        <h3>Why this was proposed</h3>
        {proposal.evidence.length ? proposal.evidence.map((item, index) => <section className="sw-workflow-evidence" key={`${item.agentId}:${index}`}>
          <strong>{snapshot.agents.find(agent => agent.id === item.agentId)?.label ?? 'Agent no longer in this workspace'}</strong>
          <p>{WORKFLOW_PROBLEM_LABELS[item.kind] ?? WORKFLOW_PROBLEM_LABELS.unknown}</p>
          <small>{item.confidence === 'observed' ? 'Observed' : 'Agent report'}{Number.isFinite(item.observedAt) ? ` · ${new Date(item.observedAt).toLocaleTimeString()}` : ''}
            {item.kind === 'delivery-stalled' && Number.isInteger(item.unreadCount) && item.unreadCount! > 0 ? ` · ${item.unreadCount} unread messages` : ''}</small>
          <p>{workflowAdvice(item)}</p>
          {onInspectAgent && snapshot.agents.some(agent => agent.id === item.agentId) && <button type="button" className="sw-workflow-inspect" disabled={!!busy} onClick={() => onInspectAgent(item.agentId)}>Open agent</button>}
        </section>) : <p>No confirmed reason was provided. Inspect the agent before changing its work.</p>}

        <h3>Roles</h3>
        {snapshot.agents.map(agent => <label className="sw-workflow-row" key={agent.id}>
          <span>{agent.label}<small>{ROLE_LABEL[agent.role]}{agent.available ? '' : ' · availability not confirmed'}</small></span>
          <select aria-label={`Role for ${agent.label}`} value={roles.get(agent.id)} disabled={!!busy} onChange={event => { setError(''); setDraft(current => setWorkflowRole(snapshot, current, agent.id, event.target.value as SwarmRole)); }}>
            {SWARM_ROLES.map(role => <option key={role} value={role} disabled={!agent.available && role !== agent.role && role !== 'custom'}>{ROLE_LABEL[role]}{role === agent.role ? ' (current)' : ''}</option>)}
          </select>
        </label>)}

        <h3>Pending assignments</h3>
        <p>Transferred tasks return to Assigned. A reassignment does not mean the agent has started working.</p>
        {transferableTasks.length ? transferableTasks.map(task => {
          const selected = draft.taskOwners.find(row => row.taskId === task.id)?.newOwnerAgentId ?? task.ownerAgentId ?? '';
          return <label className="sw-workflow-row" key={task.id}>
            <span>{task.title}<small>{draft.taskOwners.some(row => row.taskId === task.id) ? `${task.status} → assigned` : task.status}</small></span>
            <select aria-label={`Owner for ${task.title}`} value={selected} disabled={!!busy} onChange={event => { setError(''); setDraft(current => setWorkflowTaskOwner(snapshot, current, task.id, event.target.value || null)); }}>
              {!task.ownerAgentId && <option value="">Keep unassigned</option>}
              {snapshot.agents.map(agent => <option key={agent.id} value={agent.id} disabled={agent.id !== task.ownerAgentId && (!agent.available || roles.get(agent.id) === 'reviewer' || task.reviewerAgentId === agent.id)}>{agent.label}{agent.id === task.ownerAgentId ? ' (current)' : ''}</option>)}
            </select>
          </label>;
        }) : <p>No pending assignment can be transferred in this proposal.</p>}
      </div>
      <footer className="sw-workflow-footer">
        {!supported && <p role="status">This version cannot apply workflow proposals yet.</p>}
        {(validation.length > 0 || error) && <ul className="sw-workflow-errors" role="alert">{[...validation, ...(error ? [error] : [])].map(message => <li key={message}>{message}</li>)}</ul>}
        <p>{changes} proposed {changes === 1 ? 'change' : 'changes'}. Existing permissions and provider settings stay the same.</p>
        <div className="sw-workflow-actions">
          <button type="button" disabled={!!busy} onClick={() => { setError(''); setDraft(cloneWorkflowDraft(proposal.draft)); }}>Reset edits</button>
          <button type="button" className="sw-workflow-reject" disabled={!!busy} onClick={() => void decide(false)}>{busy === 'reject' ? 'Rejecting…' : 'Reject'}</button>
          <button type="button" className="sw-workflow-approve" disabled={!!busy || !supported || !!validation.length || !!error} onClick={event => { if (event.isTrusted) void decide(true); }}>{busy === 'approve' ? 'Applying…' : 'Approve this plan'}</button>
        </div>
      </footer>
    </div>
  </div>, ownerDocument.body);
};
