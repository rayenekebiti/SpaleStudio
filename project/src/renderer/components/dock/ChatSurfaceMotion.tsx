import { TabNode } from 'flexlayout-react';
import React, { useLayoutEffect, useRef } from 'react';
import { useDockStore } from '../../stores/dock-store';
import { useDestinationStore } from '../../stores/destination-store';
import { useSpaceStageStore } from '../../stores/space-stage-store';
import { motionIsReduced } from '../../lib/workspace-close-motion';

export const ChatSurfaceMotion: React.FC<{ tabId: string; children: React.ReactNode }> = ({ tabId, children }) => {
  const host = useRef<HTMLDivElement>(null);
  const previous = useRef<boolean | null>(null);
  const animation = useRef<Animation | null>(null);
  const destination = useDestinationStore(s => s.open);
  const version = useDockStore(s => s._version);
  const stage = useSpaceStageStore(s => s.stage);
  const node = useDockStore.getState().model.getNodeById(tabId);
  const visible = !destination && !stage && (node instanceof TabNode && node.isVisible());

  useLayoutEffect(() => {
    const el = host.current;
    if (!el || previous.current === visible) return;
    const first = previous.current === null;
    previous.current = visible;
    const opacity = animation.current ? getComputedStyle(el).opacity : '1';
    animation.current?.cancel();
    animation.current = null;
    if (motionIsReduced() || typeof el.animate !== 'function' || (first && !visible)) return;
    animation.current = el.animate(visible
      ? [{ opacity: first ? 0 : Math.min(Number(opacity), .55), transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }]
      : [{ opacity, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-2px)' }],
    { duration: visible ? 180 : 120, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, [visible, version]);
  useLayoutEffect(() => () => { animation.current?.cancel(); previous.current = null; }, []);

  return <div ref={host} className="spale-chat-surface" style={{ width: '100%', height: '100%', minHeight: 0 }}>{children}</div>;
};
