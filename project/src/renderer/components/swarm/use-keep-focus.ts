import { useEffect } from 'react';
import type { RefObject } from 'react';

const cannotHold = (el: HTMLElement): boolean => !el.isConnected || el.matches(':disabled') || !!el.closest('[inert]');

export function useKeepFocus(root: RefObject<HTMLElement>, land: () => void): void {
  useEffect(() => {
    const area = root.current;
    if (!area) return undefined;
    const doc = area.ownerDocument;
    const owner = doc.defaultView;
    if (!owner) return undefined;
    let holder: HTMLElement | null = null;
    const onFocus = (e: FocusEvent) => { holder = e.target as HTMLElement; };
    const onPress = (e: PointerEvent) => { if (!holder?.contains(e.target as Node)) holder = null; };
    const watch = new owner.MutationObserver(() => {
      if (!holder || !cannotHold(holder)) return;
      const now = doc.activeElement;
      const lost = !now || now === doc.body || now === holder;
      holder = null;
      if (lost) land();
    });
    area.addEventListener('focusin', onFocus);
    doc.addEventListener('pointerdown', onPress, true);
    watch.observe(area, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'inert'] });
    return () => { area.removeEventListener('focusin', onFocus); doc.removeEventListener('pointerdown', onPress, true); watch.disconnect(); };
  }, [root, land]);
}
