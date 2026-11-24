import { useEffect, useRef, type MouseEvent, type RefObject } from 'react';


interface Press {
  key: string;
  element: Element;
  row: number;
}

const canHold = (el: Element | null | undefined): el is HTMLElement => (
  !!el && el.isConnected && !el.matches(':disabled') && el.getClientRects().length > 0
);

const rowButtons = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('.rt-row-open')].filter(canHold);

function replacement(root: HTMLElement, press: Press): HTMLElement | null {
  const marked = (key: string) => root.querySelector<HTMLElement>(`[data-rt-keep="${CSS.escape(key)}"]`);
  const rows = rowButtons(root);
  const routine = press.key.includes(':') ? press.key.slice(press.key.indexOf(':') + 1) : null;
  const candidates = [
    marked(press.key),
    routine ? marked(`open:${routine}`) : null,
    press.key === 'back' ? root.querySelector('.rt-row-selected .rt-row-open') : null,
    root.querySelector('.rt-back'),
    rows[Math.min(press.row, rows.length - 1)],
    marked('new'),
  ];
  return candidates.find(canHold) ?? null;
}

export function useKeptFocus(settled: boolean, formOpen: boolean): {
  root: RefObject<HTMLElement>;
  onClickCapture: (e: MouseEvent<HTMLElement>) => void;
} {
  const root = useRef<HTMLElement>(null);
  const pressed = useRef<Press | null>(null);
  const opener = useRef<Press | null>(null);

  useEffect(() => {
    const letGo = () => { pressed.current = null; };
    document.addEventListener('pointerdown', letGo, true);
    return () => document.removeEventListener('pointerdown', letGo, true);
  }, []);

  useEffect(() => {
    if (formOpen) {
      opener.current = pressed.current;
    } else if (opener.current) {
      pressed.current = opener.current;
      opener.current = null;
    }
  }, [formOpen]);

  useEffect(() => {
    const press = pressed.current;
    if (!press || !settled || !root.current) return;
    const active = document.activeElement;
    if (active !== document.body && canHold(active)) {
      if (active !== press.element) pressed.current = null;
      return;
    }
    pressed.current = null;
    replacement(root.current, press)?.focus();
  });

  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    const element = (e.target as Element).closest<HTMLElement>('[data-rt-keep]');
    if (!element || !root.current) return;
    const own = element.closest('.rt-row')?.querySelector<HTMLElement>('.rt-row-open') ?? root.current.querySelector<HTMLElement>('.rt-row-selected .rt-row-open');
    pressed.current = { key: element.dataset.rtKeep ?? '', element, row: own ? rowButtons(root.current).indexOf(own) : 0 };
  };

  return { root, onClickCapture };
}
