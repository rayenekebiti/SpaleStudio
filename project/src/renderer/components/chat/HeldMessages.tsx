import React from 'react';
import { ArrowUp, Clock3, Undo2 } from 'lucide-react';
import type { HeldQueue } from '../../lib/held-messages';
import './held-messages.css';

export const HeldMessages: React.FC<{ queue: HeldQueue; canSendNow?: boolean }> = ({ queue, canSendNow }) => {
  if (!queue.messages.length) return null;
  return <div className="held-list" role="list" aria-label="Messages waiting for the agent">
    {queue.messages.map(message => <div key={message.id} className="held-row" role="listitem">
      <Clock3 size={12} aria-hidden="true" />
      <span className="held-text" title={message.text}>{message.text}</span>
      {canSendNow && <button type="button" className="held-action" aria-label="Send now" title="Send now" onClick={() => queue.sendNow(message.id)}>
        <ArrowUp size={12} aria-hidden="true" />
      </button>}
      <button type="button" className="held-action" aria-label="Undo" title="Undo: back to the message box" onClick={() => queue.undo(message.id)}>
        <Undo2 size={12} aria-hidden="true" />
      </button>
    </div>)}
  </div>;
};
