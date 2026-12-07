import React from 'react';
import { SquareTerminal } from 'lucide-react';
import { useNotificationStore } from '../../stores/notification-store';
import { PromptAnswers } from '../notifications/PromptAnswers';

export const TileAsk: React.FC<{ sessionId: string; who: string; onShowTerminal: () => void }> = ({ sessionId, who, onShowTerminal }) => {
  const notification = useNotificationStore(state => state.notifications.find(n => n.sessionId === sessionId && !!n.prompt));
  const prompt = notification?.prompt;
  const permission = prompt?.kind === 'permission';
  return <div className={`tile-ask${permission ? ' tile-ask--permission' : ''}`} role="group" aria-label={`${who} asks`}>
    <div className="tile-ask-head">
      <span className="tile-ask-pulse" aria-hidden="true" />
      <span className="tile-ask-who">{who} {permission ? 'asks for permission' : 'asks you'}</span>
      <button type="button" className="tile-ask-terminal" onClick={onShowTerminal} title="Open the terminal">
        <SquareTerminal size={12} aria-hidden="true" /> Terminal
      </button>
    </div>
    {notification && prompt
      ? <PromptAnswers notification={notification} className="tile-ask-answers" />
      : <>
        <p className="tile-ask-question">{who} is waiting for your answer.</p>
        <div className="tile-ask-actions"><button type="button" className="tile-ask-primary" onClick={onShowTerminal}>Answer in terminal</button></div>
      </>}
  </div>;
};
