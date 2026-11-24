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
  children: React.ReactNode;
}

const MARGIN = 8;

const usableItems = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])'));

export const Popover: React.FC<PopoverProps> = ({
  anchorRef, align = 'left', gap = 8, className, role = 'menu', onClose, matchWidth = false, children, ...rest
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width?: number } | null>(null);
  const ownerDocument = anchorRef.current?.ownerDocument ?? document;
  const view = ownerDocument.defaultView ?? window;

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const a = anchor.getBoundingClientRect();
    const w = matchWidth ? a.width : menu.offsetWidth;
    const h = menu.offsetHeight;
    let left = align === 'right' ? a.right - w : a.left;
    left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, view.innerWidth - w - MARGIN));
    let top = a.bottom + gap;
    if (top + h > view.innerHeight - MARGIN && a.top - gap - h > MARGIN) top = a.top - gap - h;
    setPos({ top, left, width: matchWidth ? w : undefined });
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
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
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
  }, [anchorRef, onClose, place, ownerDocument, view]);

  return ReactDOM.createPortal(
    <div
      ref={menuRef}
      className={className}
      role={role}
      aria-label={rest['aria-label']}
      onKeyDown={onMenuKey}
      style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, width: pos?.width, visibility: pos ? 'visible' : 'hidden' }}
    >
      {children}
    </div>,
    ownerDocument.body,
  );
};
