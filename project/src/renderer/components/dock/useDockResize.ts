import { useEffect, type RefObject } from 'react';
import type { Layout, Model } from 'flexlayout-react';

export function useDockResize(
  hostRef: RefObject<HTMLDivElement>,
  layoutRef: RefObject<Layout>,
  model: Model,
): void {
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const doc = host.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    let frame = 0;
    let disposed = false;
    const observed = new Set<Element>();

    const syncTargets = () => {
      const targets = new Set<Element>([host, ...host.querySelectorAll(
        '.flexlayout__layout, .flexlayout__tabset_content, .flexlayout__border_tab_contents',
      )]);
      for (const element of observed) {
        if (!targets.has(element)) {
          observer.unobserve(element);
          observed.delete(element);
        }
      }
      for (const element of targets) {
        if (!observed.has(element)) {
          observed.add(element);
          observer.observe(element);
        }
      }
    };

    const schedule = () => {
      if (disposed || frame) return;
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        if (disposed) return;
        syncTargets();
        if (!host.isConnected || doc.visibilityState === 'hidden') return;
        const bounds = host.getBoundingClientRect();
        if (bounds.width <= 0 || bounds.height <= 0) return;
        layoutRef.current?.redraw();
      });
    };
    const observer = new ResizeObserver(schedule);
    syncTargets();
    schedule();
    model.addChangeListener(schedule);
    doc.addEventListener('visibilitychange', schedule);
    win.addEventListener('focus', schedule);
    win.addEventListener('pageshow', schedule);
    return () => {
      disposed = true;
      observer.disconnect();
      model.removeChangeListener(schedule);
      doc.removeEventListener('visibilitychange', schedule);
      win.removeEventListener('focus', schedule);
      win.removeEventListener('pageshow', schedule);
      if (frame) win.cancelAnimationFrame(frame);
    };
  }, [hostRef, layoutRef, model]);
}
