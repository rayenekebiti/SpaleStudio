import React, { useLayoutEffect, useRef, useState } from 'react';
import { LayoutGrid, MessagesSquare } from 'lucide-react';
import { useActiveSurface } from '../../lib/surfaces';
import { observeResizeFrame } from '../../lib/observe-resize-frame';
import { useSpaceStageStore } from '../../stores/space-stage-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { deckCandidates, deckMembers } from '../../lib/chat-deck-model';
import { toggleChatTabs } from '../../lib/chat-deck';

const LABEL_MIN_BAR = 1100;

/**
 * One click for the whole SpaleSpace: every agent leaves its tile and they become one chat that fills the Space,
 * a tab each. The same button brings the grid back. It is the action a double press on a tile's Chat icon does
 * (Ctrl+Alt+C), put where it can be seen.
 */
export const SpaceChatButton: React.FC = () => {
  const surface = useActiveSurface();
  const settingUp = useSpaceStageStore((s) => s.stage !== null);
  const able = useTerminalStore((s) => deckCandidates(s.sessions).length > 0);
  const inChat = useTerminalStore((s) => deckMembers(s.sessions).length > 0);
  const shown = surface === 'space' && !settingUp && (able || inChat);

  const ref = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const bar = shown ? ref.current?.closest<HTMLElement>('.topbar') : null;
    if (!bar) return undefined;
    const measure = () => setCompact(bar.getBoundingClientRect().width < LABEL_MIN_BAR);
    measure();
    return observeResizeFrame(bar, measure);
  }, [shown]);

  if (!shown) return null;
  const label = inChat ? 'Back to grid' : 'All in chat';
  return (
    <button
      ref={ref}
      type="button"
      className={`topbar-chat-btn no-drag${compact ? ' is-compact' : ''}`}
      aria-pressed={inChat}
      aria-label={label}
      title={inChat
        ? 'Back to grid: every agent in a tile of its own again (Ctrl+Alt+C)'
        : 'All in chat: every agent of this SpaleSpace in one chat that fills it, a tab each (Ctrl+Alt+C)'}
      onClick={() => { toggleChatTabs(); }}
    >
      {inChat ? <LayoutGrid size={15} strokeWidth={1.9} aria-hidden="true" /> : <MessagesSquare size={15} strokeWidth={1.9} aria-hidden="true" />}
      {!compact && <span>{label}</span>}
    </button>
  );
};
