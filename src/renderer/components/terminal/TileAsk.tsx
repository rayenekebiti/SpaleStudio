import React, { useEffect, useRef, useState } from 'react';
import { SquareTerminal } from 'lucide-react';
import { isNegativeOption } from '../../../shared/agent-prompt';
import { useNotificationStore } from '../../stores/notification-store';

const shortNo = (label: string) => (label.length <= 22 ? label : 'Decline');

export const TileAsk: React.FC<{ sessionId: string; who: string; onShowTerminal: () => void }> = ({ sessionId, who, onShowTerminal }) => {
  const notification = useNotificationStore(state => state.notifications.find(n => n.sessionId === sessionId && !!n.prompt));
  const [pending, setPending] = useState<number | null>(null);
  const [error, setError] = useState('');
  const card = useRef<HTMLDivElement>(null);
  const promptId = notification?.promptId;
  useEffect(() => { setPending(null); setError(''); }, [promptId]);

  const prompt = notification?.prompt;
  const permission = prompt?.kind === 'permission';
  const options = prompt?.options ?? [];
  const decline = permission ? options.findIndex(isNegativeOption) : -1;

  const answer = async (index: number) => {
    if (!notification || pending !== null) return;
    setPending(index); setError('');
    const { answerPromptOption } = await import('../../lib/permission-consent');
    const result = await answerPromptOption(notification, index).catch(() => 'failed' as const);
    setPending(null);
    if (result !== 'sent') setError(result === 'stale'
      ? 'The question changed. Open the terminal to see what it asks now.'
      : 'The answer was not confirmed. Open the terminal to check.');
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (permission || e.ctrlKey || e.altKey || e.metaKey || !/^[1-9]$/.test(e.key)) return;
    const index = Number(e.key) - 1;
    if (index < options.length) { e.preventDefault(); void answer(index); }
  };

  const question = !prompt ? `${who} is waiting for your answer.`
    : permission && !options.length ? `${who} is waiting on a permission menu.` : prompt.question;
  const failed = error || notification?.promptError;

  return <div ref={card} className={`tile-ask${permission ? ' tile-ask--permission' : ''}`} role="group" aria-label={`${who} asks`} onKeyDown={onKeyDown}>
    <div className="tile-ask-head">
      <span className="tile-ask-pulse" aria-hidden="true" />
      <span className="tile-ask-who">{who} {permission ? 'asks for permission' : 'asks you'}</span>
      <button type="button" className="tile-ask-terminal" onClick={onShowTerminal} title="Open the terminal">
        <SquareTerminal size={12} aria-hidden="true" /> Terminal
      </button>
    </div>
    <p className="tile-ask-question">{question}</p>
    {!permission && prompt?.detail && <pre className="tile-ask-detail">{prompt.detail}</pre>}
    {!permission && options.length > 0 && <div className="tile-ask-options" role="list">
      {options.map((option, i) => <button type="button" role="listitem" key={i} className="tile-ask-option" disabled={pending !== null || !!notification?.promptError}
        onClick={() => void answer(i)} aria-busy={pending === i || undefined}>
        <span className="tile-ask-key" aria-hidden="true">{i + 1}</span>
        <span className="tile-ask-label">{option.label}</span>
      </button>)}
    </div>}
    {permission && <>
      <p className="tile-ask-note">Look at what it wants to run in the terminal and approve it there.</p>
      <div className="tile-ask-actions">
        {decline >= 0 && <button type="button" className="tile-ask-secondary" disabled={pending !== null || !!notification?.promptError}
          onClick={() => void answer(decline)}>{pending === decline ? 'Sending…' : shortNo(options[decline].label)}</button>}
        <button type="button" className="tile-ask-primary" onClick={onShowTerminal}>Review in terminal</button>
      </div>
    </>}
    {!prompt && <div className="tile-ask-actions"><button type="button" className="tile-ask-primary" onClick={onShowTerminal}>Answer in terminal</button></div>}
    {failed && <p className="tile-ask-error" role="alert">{failed}</p>}
  </div>;
};
