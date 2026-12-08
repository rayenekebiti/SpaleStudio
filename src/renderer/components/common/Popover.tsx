import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

export interface PopoverProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  align?: 'left' | 'right';
  gap?: number;
  className?: string;
  role?: string;
  'aria-label'?: string;
  onClose: () => void;
  matchWidth?: boolean;
  /**
   * For a list that is not a menu: the rows the Up and Down arrows walk, as a selector. A `listbox` walks its
   * options without being told. The arrows work from the button that opened the list and from inside it: from a
   * one-line search box they step into the rows, and Up on the first row steps back into it. `false` is for a
   * list that marks its rows itself.
   */
  arrowItems?: string | false;
  children: React.ReactNode;
}

const MARGIN = 8;

const usableItems = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])'));

export const Popover: React.FC<PopoverProps> = ({
  anchorRef, align = 'left', gap = 8, className, role = 'menu', onClose, matchWidth = false, arrowItems, children, ...rest
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width?: number; maxHeight?: number } | null>(null);
  const ownerDocument = anchorRef.current?.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const a = anchor.getBoundingClientRect();
    const w = matchWidth ? a.width : menu.offsetWidth;
    const limit = menu.style.maxHeight;
    menu.style.maxHeight = '';
    const h = menu.offsetHeight;
    menu.style.maxHeight = limit;
    let left = align === 'right' ? a.right - w : a.left;
    left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, view.innerWidth - w - MARGIN));
    const below = Math.max(0, view.innerHeight - MARGIN - (a.bottom + gap));
    const above = Math.max(0, a.top - gap - MARGIN);
    let top = a.bottom + gap;
    let maxHeight: number | undefined;
    if (h > below) {
      if (h <= above) top = a.top - gap - h;
      else if (above > below) { maxHeight = above; top = MARGIN; }
      else maxHeight = below;
    }
    setPos({ top, left, width: matchWidth ? w : undefined, maxHeight });
  }, [anchorRef, align, gap, matchWidth, view]);

  useLayoutEffect(place, [place, children]);

  const placed = pos !== null;
  useEffect(() => {
    const menu = menuRef.current;
    if (!placed || role !== 'menu' || !menu) return undefined;
    const opener = ownerDocument.activeElement as HTMLElement | null;
    const first = usableItems(menu)[0];
    if (!first) return undefined;
    first.focus({ preventScroll: true });
    return () => {
      const now = ownerDocument.activeElement;
      if (now === ownerDocument.body || menu.contains(now)) opener?.focus({ preventScroll: true });
    };
  }, [placed, role, ownerDocument]);

  const onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (role !== 'menu' || !menu) return;
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return; }
    if (e.key === 'Tab') { onClose(); return; }
    const items = usableItems(menu);
    if (items.length === 0) return;
    const at = items.indexOf(ownerDocument.activeElement as HTMLElement);
    const target = e.key === 'ArrowDown' ? items[(at + 1) % items.length]
      : e.key === 'ArrowUp' ? items[(at - 1 + items.length) % items.length]
        : e.key === 'Home' ? items[0]
          : e.key === 'End' ? items[items.length - 1]
            : null;
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    target.focus();
  };

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      if (anchorRef.current?.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const menu = menuRef.current;
      const rows = arrowItems ?? (role === 'listbox' ? '[role="option"]' : '');
      if (!rows || !menu || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
      const focused = ownerDocument.activeElement as HTMLElement | null;
      const inside = !!focused && menu.contains(focused);
      if (!inside && focused !== anchorRef.current && focused !== ownerDocument.body) return;
      // A field that uses the arrows itself keeps them; a one-line text box does not, so they leave it for the rows.
      const box = 'input:not([type]), input[type="text"], input[type="search"]';
      if (inside && focused!.matches('input, textarea, select, [contenteditable="true"], [role="slider"], [role="radio"]') && !focused!.matches(box)) return;
      const items = Array.from(menu.querySelectorAll<HTMLElement>(rows)).filter(item => !item.matches(':disabled, [aria-disabled="true"]'));
      if (!items.length) return;
      const at = inside ? items.indexOf(focused!) : -1;
      const search = menu.querySelector<HTMLElement>(box);
      const next = e.key === 'ArrowDown' ? items[(at + 1) % items.length]
        : at === 0 && search && !search.matches(':disabled') ? search
        : items[at <= 0 ? items.length - 1 : at - 1];
      e.preventDefault();
      e.stopPropagation();
      next.focus();
      next.scrollIntoView?.({ block: 'nearest' });
    };
    const onScroll = () => place();
    ownerDocument.addEventListener('mousedown', onDown);
    ownerDocument.addEventListener('keydown', onKey);
    view.addEventListener('resize', onScroll);
    view.addEventListener('scroll', onScroll, true);
    return () => {
      ownerDocument.removeEventListener('mousedown', onDown);
      ownerDocument.removeEventListener('keydown', onKey);
      view.removeEventListener('resize', onScroll);
      view.removeEventListener('scroll', onScroll, true);
    };
  }, [anchorRef, onClose, place, ownerDocument, view, arrowItems, role]);

  return ReactDOM.createPortal(
    <div
      ref={menuRef}
      className={className}
      role={role}
      aria-label={rest['aria-label']}
      onKeyDown={onMenuKey}
      style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: pos?.width, visibility: pos ? 'visible' : 'hidden',
        ...(pos?.maxHeight !== undefined ? { maxHeight: pos.maxHeight, overflowY: 'auto' as const, boxSizing: 'border-box' as const } : {}) }}
    >
      {children}
    </div>,
    ownerDocument.body,
  );
};
