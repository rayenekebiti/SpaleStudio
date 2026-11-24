import React, { useState } from 'react';
import { Shield } from 'lucide-react';
import type { ChatApproval, ChatItem } from '../../../shared/chat-types';


const KIND_LABEL: Record<ChatApproval['kind'], string> = {
  tool: 'Tool',
  command: 'Command',
  fileChange: 'File change',
  permission: 'Permission',
  question: 'Question',
};

export function chatApprovalOutcome(approval: ChatApproval, decision: string): string {
  if (decision === 'unanswered') return 'Not answered before the turn ended';
  const option = approval.options.find(o => o.id === decision);
  if (option) return option.label;
  return decision;
}

export const ChatApprovalCard: React.FC<{ item: ChatItem; onApprove: (requestId: string, decision: string) => void }> = ({ item, onApprove }) => {
  const [chosen, setChosen] = useState<string | null>(null);
  const approval = item.approval;
  if (!approval) return null;
  const decision = approval.decision ?? chosen;
  return (
    <div className={`chat-approval-card${decision ? ' chat-approval-card--decided' : ''}`} role="group" aria-label={`${KIND_LABEL[approval.kind] ?? 'Approval'} request`}>
      <div className="chat-approval-card__head">
        <Shield size={13} aria-hidden="true" />
        <span className="chat-approval-card__kind">{KIND_LABEL[approval.kind] ?? 'Approval'}</span>
        <strong>{approval.summary}</strong>
      </div>
      {approval.detail && <pre className="chat-approval-card__detail">{approval.detail}</pre>}
      <div className="chat-approval-card__actions">
        {decision
          ? <span className="chat-approval-card__outcome">{chatApprovalOutcome(approval, decision)}</span>
          : approval.options.map(option => (
            <button key={option.id} type="button" title={option.detail} className={option.destructive ? 'chat-approval-card__destructive' : undefined}
              onClick={() => { setChosen(option.id); onApprove(approval.requestId, option.id); }}>
              {option.label}
            </button>
          ))}
      </div>
    </div>
  );
};
