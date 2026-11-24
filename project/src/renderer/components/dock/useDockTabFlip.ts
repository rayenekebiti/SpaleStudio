import { useEffect } from 'react';
import { Actions, DockLocation, type Model } from 'flexlayout-react';

export function useDockTabFlip(root: React.RefObject<HTMLElement | null>, model: Model): void {
  useEffect(() => {
    const host = root.current;
    if (!host) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const EASE = 'cubic-bezier(.2,.8,.2,1)';
    const GAP = 0;

    interface Drag {
      strip: HTMLElement;
      tabs: HTMLElement[];
      from: number;
      to: number;
      startX: number;
      startY: number;
      widths: number[];
      live: boolean;
      handedOff: boolean;
    }
    let drag: Drag | null = null;

    const tabsOf = (strip: HTMLElement) =>
      Array.from(strip.querySelectorAll<HTMLElement>('.flexlayout__tab_button'));

    const layout = (d: Drag) => {
      d.tabs.forEach((el, i) => {
        if (i === d.from) return;
        let shift = 0;
        if (d.from < d.to && i > d.from && i <= d.to) shift = -d.widths[d.from];
        else if (d.from > d.to && i >= d.to && i < d.from) shift = d.widths[d.from];
        el.style.transition = reduce ? 'none' : `transform 220ms ${EASE}`;
        el.style.transform = shift ? `translateX(${shift}px)` : '';
      });
    };

    const clear = (d: Drag) => {
      d.tabs.forEach((el) => { el.style.transition = 'none'; el.style.transform = ''; el.classList.remove('is-lifting'); });
      void d.strip.offsetWidth;
      d.tabs.forEach((el) => { el.style.transition = ''; });
      d.strip.classList.remove('is-reordering');
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const tab = (e.target as HTMLElement).closest<HTMLElement>('.flexlayout__tab_button');
      if (!tab) return;
      if ((e.target as HTMLElement).closest('.flexlayout__tab_button_trailing, input, textarea')) return;
      const strip = tab.closest<HTMLElement>('.flexlayout__tabset_tabbar_inner_tab_container');
      if (!strip) return;
      const tabs = tabsOf(strip);
      const from = tabs.indexOf(tab);
      if (from < 0) return;
      drag = {
        strip, tabs, from, to: from,
        startX: e.clientX, startY: e.clientY,
        widths: tabs.map((t) => t.getBoundingClientRect().width + GAP),
        live: false, handedOff: false,
      };
    };

    const onMove = (e: PointerEvent) => {
      const d = drag;
      if (!d || d.handedOff) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;

      if (Math.abs(dy) > 28) {
        d.handedOff = true;
        clear(d);
        drag = null;
        return;
      }
      if (!d.live) {
        if (Math.abs(dx) < 4) return;
        d.live = true;
        d.tabs[d.from].draggable = false;
        d.tabs[d.from].classList.add('is-lifting');
        d.strip.classList.add('is-reordering');
        try { d.tabs[d.from].setPointerCapture(e.pointerId); } catch { }
      }
      e.preventDefault();
      const el = d.tabs[d.from];
      el.style.transition = 'none';
      el.style.transform = `translateX(${dx}px)`;

      let next = d.from, walked = 0;
      if (dx > 0) {
        for (let i = d.from + 1; i < d.tabs.length; i++) { walked += d.widths[i]; if (dx > walked - d.widths[i] / 2) next = i; else break; }
      } else {
        for (let j = d.from - 1; j >= 0; j--) { walked += d.widths[j]; if (-dx > walked - d.widths[j] / 2) next = j; else break; }
      }
      if (next !== d.to) { d.to = next; layout(d); }
    };

    const onUp = () => {
      const d = drag;
      drag = null;
      if (!d || d.handedOff) return;
      const el = d.tabs[d.from];
      el.draggable = true;
      if (!d.live) return;

      let rest = 0;
      if (d.to > d.from) for (let i = d.from + 1; i <= d.to; i++) rest += d.widths[i];
      else for (let j = d.from - 1; j >= d.to; j--) rest -= d.widths[j];

      const commit = () => {
        clear(d);
        if (d.to === d.from) return;
        const byPath = new Map<string, { id: string; parent: string }>();
        model.visitNodes((n) => {
          const parent = n.getParent();
          if (n.getType() === 'tab' && parent) byPath.set(n.getPath(), { id: n.getId(), parent: parent.getId() });
        });
        const from = byPath.get(d.tabs[d.from].dataset.layoutPath ?? '');
        const to = byPath.get(d.tabs[d.to].dataset.layoutPath ?? '');
        if (!from || !to || from.parent !== to.parent) return;
        const fromId = from.id;
        const parent = { getId: () => to.parent };
        const index = d.to > d.from ? d.to + 1 : d.to;
        try { model.doAction(Actions.moveNode(fromId, parent.getId(), DockLocation.CENTER, index, true)); } catch { }
      };

      if (reduce || rest === 0) { commit(); return; }
      el.style.transition = `transform 220ms ${EASE}`;
      el.style.transform = `translateX(${rest}px)`;
      el.addEventListener('transitionend', commit, { once: true });
    };

    host.addEventListener('pointerdown', onDown, true);
    host.addEventListener('pointermove', onMove, true);
    host.addEventListener('pointerup', onUp, true);
    host.addEventListener('pointercancel', onUp, true);
    return () => {
      host.removeEventListener('pointerdown', onDown, true);
      host.removeEventListener('pointermove', onMove, true);
      host.removeEventListener('pointerup', onUp, true);
      host.removeEventListener('pointercancel', onUp, true);
    };
  }, [root, model]);
}
