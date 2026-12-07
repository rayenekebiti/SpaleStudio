import React, { useEffect, useMemo, useState } from 'react';
import { CornerUpLeft } from 'lucide-react';
import { ChatTranscript } from '../chat/ChatTranscript';
import { ResumeAgentHistoryButton } from './ResumeAgentHistoryButton';
import { tileChatItems, type HistoryMessage } from './tile-chat-items';


const KEEP_MESSAGES = 600;
const MAX_PAGES = 60;
const noApproval = () => {};

export interface TileThreadViewProps {
  provider: string;
  providerName: string;
  id: string;
  title: string;
  cwd: string;
  onBack: () => void;
}

export const TileThreadView: React.FC<TileThreadViewProps> = ({ provider, providerName, id, title, cwd, onBack }) => {
  const [messages, setMessages] = useState<HistoryMessage[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setMessages(null); setError('');
    void (async () => {
      const all: HistoryMessage[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          const result = await window.spalestudio.providerHistoryRead({ provider, id, ...(cursor ? { cursor } : {}) });
          if (cancelled) return;
          all.push(...(result.messages ?? []));
          if (!result.more || !result.nextCursor) break;
          cursor = result.nextCursor;
        }
        const known = new Set<string>();
        const unique = all.filter(message => (known.has(message.id) ? false : (known.add(message.id), true)));
        setMessages(unique.slice(-KEEP_MESSAGES));
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
    return () => { cancelled = true; };
  }, [provider, id, attempt]);
  const items = useMemo(() => tileChatItems(messages ?? [], cwd, { agent: providerName }), [messages, cwd, providerName]);

  return (
    <div className="cth-view" role="region" aria-label={`Earlier conversation: ${title}`}>
      <div className="cth-view-bar">
        <div className="cth-view-name"><strong title={title}>{title}</strong><span>Earlier {providerName} conversation · read-only</span></div>
        <ResumeAgentHistoryButton history={{ provider, nativeSessionId: id, cwd, title }} />
        <button type="button" className="cth-view-back" onClick={onBack}><CornerUpLeft size={13} aria-hidden="true" />Back to live</button>
      </div>
      <div className="cth-view-body">
        {error
          ? <div className="cth-view-state cth-view-state--error" role="alert"><p>This conversation could not be read: {error}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>Try again</button></div>
          : messages === null
            ? <div className="cth-view-state" role="status"><p>Loading the conversation…</p></div>
            : items.length
              ? <ChatTranscript items={items} status="idle" onApprove={noApproval} bottomInset={12} />
              : <div className="cth-view-state"><p>Nothing was said in this conversation.</p></div>}
      </div>
    </div>
  );
};
