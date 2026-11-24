import React, { useLayoutEffect, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useActiveSurface } from '../../lib/surfaces';
import { observeResizeFrame } from '../../lib/observe-resize-frame';
import { useSpaceStageStore } from '../../stores/space-stage-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { EDIT_WORKSPACE_EVENT, currentWorkspaceName } from '../workspace/WorkspaceActions';

const LABEL_MIN_BAR = 1100;

export const SpaceEditButton: React.FC = () => {
  const surface = useActiveSurface();
  const settingUp = useSpaceStageStore((s) => s.stage !== null);
  const hasShells = useTerminalStore((s) => s.sessions.some((x) => !x.background));
  const shown = surface === 'space' && !settingUp && hasShells;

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
  const name = currentWorkspaceName();
  return (
    <button
      ref={ref}
      type="button"
      className={`topbar-space-btn no-drag${compact ? ' is-compact' : ''}`}
      onClick={() => window.dispatchEvent(new CustomEvent(EDIT_WORKSPACE_EVENT))}
      title={name ? `Edit ${name}: its shells, agents and computers` : 'Edit this SpaleSpace: its shells, agents and computers'}
      aria-label="Edit SpaleSpace"
    >
      <SlidersHorizontal size={15} strokeWidth={1.9} aria-hidden="true" />
      {!compact && <span>Edit SpaleSpace</span>}
    </button>
  );
};
