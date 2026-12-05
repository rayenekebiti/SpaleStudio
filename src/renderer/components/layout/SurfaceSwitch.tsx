import React, { useLayoutEffect, useRef } from 'react';
import { KindMark } from './home-marks';
import { SURFACES, openSurface } from '../../lib/surfaces';
import { observeResizeFrame } from '../../lib/observe-resize-frame';


const FIT_GAP = 12;

function fitToBar(bar: HTMLElement, sw: HTMLElement): void {
  const left = bar.querySelector<HTMLElement>('.topbar-project');
  const right = bar.querySelector<HTMLElement>('.topbar-actions');
  const barRect = bar.getBoundingClientRect();
  for (const fit of ['labels', 'marks'] as const) {
    bar.dataset.fit = fit;
    const w = sw.getBoundingClientRect().width;
    const leftEnd = left ? left.getBoundingClientRect().right - barRect.left : 0;
    const rightStart = right ? right.getBoundingClientRect().left - barRect.left : barRect.width;
    const mid = barRect.width / 2;
    if (mid - w / 2 >= leftEnd + FIT_GAP && mid + w / 2 <= rightStart - FIT_GAP) return;
  }
  bar.dataset.fit = 'flow';
}

export const SurfaceSwitch: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const sw = ref.current;
    const bar = sw?.closest<HTMLElement>('.topbar');
    if (!sw || !bar) return undefined;
    const measure = () => fitToBar(bar, sw);
    measure();
    const disposers = [observeResizeFrame(bar, measure)];
    const chip = bar.querySelector('.topbar-project');
    if (chip) disposers.push(observeResizeFrame(chip, measure));
    const actions = bar.querySelector('.topbar-actions');
    if (actions) disposers.push(observeResizeFrame(actions, measure));
    return () => {
      for (const dispose of disposers) dispose();
      delete bar.dataset.fit;
    };
  }, []);
  return (
    <div ref={ref} className="topbar-switch no-drag" role="group" aria-label="Create">
      {SURFACES.map((s) => (
        <button
          key={s.id}
          type="button"
          className="topbar-switch-btn"
          aria-label={`New ${s.label}`}
          title={`New ${s.label}`}
          onClick={() => openSurface(s.id)}
        >
          <KindMark kind={s.mark} size={16} className="topbar-switch-mark" />
          <span className="topbar-switch-label">{s.label}</span>
        </button>
      ))}
    </div>
  );
};
