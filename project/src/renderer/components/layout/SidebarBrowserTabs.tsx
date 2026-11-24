import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Globe } from 'lucide-react';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import type { OpenItem } from './open-items';
import './sidebar-browser-tabs.css';

export const SidebarBrowserTabs: React.FC<{ browser: NonNullable<OpenItem['browser']> }> = ({ browser }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const { tabs, activeTabId, pick } = browser;
  useSuppressNativeOverlay(open);
  const label = `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`;
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const box = menu.current.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(anchor.left, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(anchor.bottom + 5, window.innerHeight - box.height - 8)),
    });
  }, [open, tabs.length]);

  useEffect(() => {
    if (!open) return;
    const selected = menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?? menu.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
    selected?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); close(true);
    };
    const dismiss = () => setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="sb-browser-count" title={`Show ${label}`}
      aria-label={`Show ${label}`} aria-haspopup="menu" aria-expanded={open}
      onMouseDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); setOpen(value => !value); }}>
      {tabs.length}
    </button>
    {open && createPortal(
      <div ref={menu} className="sb-browser-menu" role="menu" aria-label="Browser tabs" style={position}
        onKeyDown={event => {
          if (event.key === 'Tab') { close(); return; }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
          if (!buttons.length) return;
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus();
        }}>
        <div className="sb-browser-menu-title">Browser <span>{label}</span></div>
        {tabs.length === 0 && <div className="sb-browser-menu-empty">No open tabs</div>}
        {tabs.map(tab => <button key={tab.id} type="button" role="menuitemradio" aria-checked={tab.id === activeTabId}
          className="sb-browser-menu-tab" title={tab.url}
          onClick={() => { close(true); pick(tab.id); }}>
          <Globe size={14} aria-hidden="true" />
          <span className="sb-browser-menu-text"><span>{tab.title?.trim() || (tab.url === 'about:blank' ? 'New tab' : tab.url)}</span>
            {tab.url !== 'about:blank' && <small>{tab.url}</small>}</span>
          {tab.id === activeTabId && <Check size={13} aria-hidden="true" />}
        </button>)}
      </div>, document.body)}
  </>;
};
