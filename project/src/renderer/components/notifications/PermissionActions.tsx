import React, { useState } from 'react';
import { isNegativeOption } from '../../../shared/agent-prompt';
import { answerPermission, showPermissionTerminal, type PermissionNotification } from '../../lib/permission-consent';
export const PermissionActions: React.FC<{ notification: PermissionNotification }> = ({ notification: n }) => {
  const [changed, setChanged] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const decline = n.prompt?.options.find(isNegativeOption);
  const answer = async (action: 'decline') => {
    if (pending || changed || failed || n.promptError) return;
    setPending(true);
    try {
      const result = await answerPermission(n, action);
      if (result === 'stale') setChanged(true);
      if (result === 'failed') setFailed(true);
    } finally { setPending(false); }
  };
  const disabled = pending || changed || failed || !!n.promptError;
  return <div className="permission-consent" onClick={e => e.stopPropagation()}>
    <p className="permission-consent-question">Review this agent tool operation</p>
    <p className="permission-consent-detail">Open the agent terminal to inspect and approve the operation. This summary does not show its command.</p>
    {(failed || n.promptError) && <p role="status">{n.promptError || 'The response could not be confirmed. Open the terminal to check its current request.'}</p>}
    {pending && <p role="status">Sending your response...</p>}
    {changed && <p role="status">This prompt changed. Open the terminal to review its current request.</p>}
    <div className="permission-consent-actions">
      {decline && <button type="button" disabled={disabled} title="Decline this operation" onClick={() => void answer('decline')}>Decline</button>}
    </div>
    <button type="button" className="permission-consent-open" onClick={() => showPermissionTerminal(n)}>Show terminal</button>
  </div>;
};
