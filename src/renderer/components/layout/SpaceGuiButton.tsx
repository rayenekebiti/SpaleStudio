import React, { useLayoutEffect, useRef, useState } from 'react';
import { MessageSquareText, SquareTerminal } from 'lucide-react';
import { useActiveSurface } from '../../lib/surfaces';
import { observeResizeFrame } from '../../lib/observe-resize-frame';
import { useSpaceStageStore } from '../../stores/space-stage-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useSshLaunchStore } from '../../lib/ssh-launch';
import { faceCandidates } from '../../lib/chat-deck-model';
import { allToGui, allToTerminalFaces } from '../../lib/chat-deck';

const LABEL_MIN_BAR = 1100;

/** One click for the whole SpaleSpace: every agent shows its GUI, and once they all do, every agent goes back to its terminal. */
export const SpaceGuiButton: React.FC = () => {
  const surface = useActiveSurface();
  const settingUp = useSpaceStageStore((s) => s.stage !== null);
  const remote = useSshLaunchStore((s) => s.cliBySession);
  const count = useTerminalStore((s) => { const agents = faceCandidates(s.sessions, remote); return `${agents.length}:${agents.filter((agent) => agent.guiMode).length}`; });
  const [agents, inGui] = count.split(':').map(Number);
  const shown = surface === 'space' && !settingUp && agents > 0;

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
  const allGui = inGui === agents;
  const label = allGui ? 'All in terminals' : 'All in GUI';
  return (
    <button
      ref={ref}
      type="button"
      className={`topbar-gui-btn no-drag${compact ? ' is-compact' : ''}`}
      aria-pressed={allGui}
      aria-label={label}
      title={allGui ? 'Every agent in this SpaleSpace back to its terminal' : 'Every agent in this SpaleSpace as a GUI, with one click'}
      onClick={() => { if (allGui) allToTerminalFaces(); else allToGui(); }}
    >
      {allGui ? <SquareTerminal size={15} strokeWidth={1.9} aria-hidden="true" /> : <MessageSquareText size={15} strokeWidth={1.9} aria-hidden="true" />}
      {!compact && <span>{label}</span>}
    </button>
  );
};
