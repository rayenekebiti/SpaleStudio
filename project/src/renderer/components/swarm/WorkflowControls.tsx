import { Popover } from '../common/Popover';
import { Workflow } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowRequest, WorkflowResult } from '../../../shared/types';
import type { SwarmRecord, SwarmRole } from '../../lib/swarm/types';
import { SWARM_ROLES } from '../../lib/swarm/types';
import type { WorkflowProposal } from '../../lib/swarm/recovery-proposal';
import { acquireWorkflowRuntime, reconcileWorkflowRequest } from '../../lib/swarm/workflow-runtime';
import { workflowCapabilities, listWorkflowRequests, approveWorkflowPlan, denyWorkflowRequest, applyAuthorizedWorkflowRequest } from '../../lib/swarm/role-requests';
import { WORKFLOW_REVIEW_EVENT, workflowReviewState, operatorWorkflowProposal, requestedWorkflowProposal } from '../../lib/swarm/workflow-review';
import { useTerminalStore } from '../../stores/terminal-store';
import { WorkflowRecoveryDialog } from './WorkflowRecoveryDialog';

export const WorkflowControls: React.FC<{ swarm: SwarmRecord; onInspectAgent: (id: string) => void }> = ({ swarm, onInspectAgent }) => {
  const sessions = useTerminalStore(state => state.sessions);
  const root = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [supported, setSupported] = useState(false);
  const [requests, setRequests] = useState<WorkflowRequest[]>([]);
  const [proposal, setProposal] = useState<{ value: WorkflowProposal; native: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const review = useMemo(() => { try { return workflowReviewState(swarm, sessions); } catch { return null; } }, [swarm, sessions]);
  useEffect(() => acquireWorkflowRuntime(), []);
  useEffect(() => { let live = true; void workflowCapabilities().then(c => { if (live) setSupported(c.roles && c.taskOwnerBundles); }); return () => { live = false; }; }, []);
  useEffect(() => {
    if (!supported || !review) return;
    let live = true;
    const update = () => { void listWorkflowRequests(swarm.workspaceId, review.snapshot.scopeId).then(rows => {
      if (live) setRequests(rows.filter(r => ['pending', 'authorized', 'applying'].includes(r.state)));
    }).catch(() => { if (live) setRequests([]); }); };
    update();
    const unsubscribe = window.spalestudio.onSwarmWorkflowChanged?.(update);
    return () => { live = false; unsubscribe?.(); };
  }, [supported, swarm.workspaceId, review?.snapshot.rosterRevision, review?.snapshot.taskRevision, refresh]);
  useEffect(() => {
    const requested = (event: Event) => {
      const value = (event as CustomEvent<{ workspaceId: string; agentId: string; role: SwarmRole }>).detail;
      if (!review || value?.workspaceId !== swarm.workspaceId || !SWARM_ROLES.includes(value.role)) return;
      if (!review.snapshot.agents.some(a => a.id === value.agentId)) { setNotice('That agent is no longer in this swarm.'); return; }
      setProposal({ native: false, value: operatorWorkflowProposal(review.snapshot, [], value) });
    };
    window.addEventListener(WORKFLOW_REVIEW_EVENT, requested);
    return () => window.removeEventListener(WORKFLOW_REVIEW_EVENT, requested);
  }, [review, swarm.workspaceId]);
  const finished = (_state: string, result: WorkflowResult) => {
    setMenu(false); setProposal(null); setRefresh(n => n + 1);
    setPending(result.requestId && (result.ok ? result.state === 'applied_sync_pending' : result.state !== 'denied') ? result.requestId : null);
    setNotice(result.ok ? result.state === 'applied_sync_pending' ? 'Saved. The table is waiting to finish synchronizing.' : 'Workflow changes saved.' : result.state === 'denied' ? 'Proposal rejected.' : 'The change is not confirmed. Check its status before trying another plan.');
  };
  const hasMenu = requests.length > 0 || pending !== null;
  const openReview = () => {
    if (!review) return;
    setMenu(false);
    setProposal({ native: false, value: operatorWorkflowProposal(review.snapshot, review.evidence) });
  };
  return <>
    <div ref={root} className="ssv-workflow" style={{ position: 'relative', flexShrink: 0 }} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setMenu(false); } }}>
      <button type="button" className="ssv-icon-btn" aria-label="Change roles and assignments" aria-haspopup={hasMenu ? 'menu' : 'dialog'} aria-expanded={hasMenu ? menu : undefined}
        disabled={!supported || !review} title={notice || (requests.length ? `${requests.length} workflow requests` : 'Change roles and assignments')}
        onClick={() => { if (hasMenu) setMenu(value => !value); else openReview(); }}><Workflow size={14} />{requests.length > 0 && <span>{requests.length}</span>}</button>
      {notice && <span role="status" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{notice}</span>}
      {menu && <Popover anchorRef={root} align="right" className="ssv-pop ssv-pop-menu ssv-workflow-menu" aria-label="Workflow changes" onClose={() => setMenu(false)}>
        <button type="button" role="menuitem" data-workflow-open className="ssv-pop-row" onClick={openReview}>Review roles and assignments</button>
        {requests.map(request => <button type="button" role="menuitem" className="ssv-pop-row" key={request.requestId} onClick={() => {
          setMenu(false);
          if (request.state === 'authorized') void applyAuthorizedWorkflowRequest(request.requestId).then(result => finished(result.state, result));
          else if (request.state === 'applying') void reconcileWorkflowRequest(request.requestId).then(result => finished(result.state, result));
          else if (review) setProposal({ native: true, value: requestedWorkflowProposal(request, review.snapshot) });
        }}>
          {request.state === 'authorized' ? 'Apply approved request' : request.state === 'applying' ? 'Check saved change' : `Review ${request.actor.kind === 'agent' ? swarm.agents.find(a => a.id === (request.actor as { agentId: string }).agentId)?.label ?? 'agent' : 'saved'} request`}
        </button>)}
        {pending && <button type="button" role="menuitem" className="ssv-pop-row" onClick={() => { void reconcileWorkflowRequest(pending).then(result => finished(result.state, result)); }}>Retry synchronization</button>}
      </Popover>}
    </div>
    {proposal && review && <WorkflowRecoveryDialog proposal={proposal.value} snapshot={review.snapshot} supported={supported}
      onApprove={(plan, id) => approveWorkflowPlan(plan, proposal.native ? id : undefined)}
      onReject={id => proposal.native ? denyWorkflowRequest(id) : Promise.resolve({ ok: false, state: 'denied', requestId: id, code: 'operator_denied' })}
      onFinished={finished} onInspectAgent={onInspectAgent} onDismiss={() => setProposal(null)} />}
  </>;
};
