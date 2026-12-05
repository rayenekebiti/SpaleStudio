import React from 'react';
import { MessageSquareText, SquareTerminal } from 'lucide-react';

export const AgentViewSwitch: React.FC<{ chat: boolean; onChange: (chat: boolean) => void; floating?: boolean }> = ({ chat, onChange, floating }) => (
  <div className={`terminal-view-switch${floating ? ' terminal-view-switch--floating' : ''}`} role="group" aria-label="Agent view" data-chat={chat ? 'true' : undefined}
    onClick={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
    <button type="button" aria-pressed={!chat} aria-label="Show as terminal" title="Terminal" onClick={() => onChange(false)}><SquareTerminal size={13} /></button>
    <button type="button" aria-pressed={chat} aria-label="Show as chat" title="Chat: the same agent, not saved as a chat" onClick={() => onChange(true)}><MessageSquareText size={13} /></button>
  </div>
);
