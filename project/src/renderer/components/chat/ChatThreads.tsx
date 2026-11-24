import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Clock3, FolderClosed, MailOpen, PanelLeft, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, Trash2, X } from 'lucide-react';
import { ContextMenu, type ContextMenuItem } from '../common/ContextMenu';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import {
  adjacentThreadId, filterThreadRows, folderName, groupThreadRows, threadAge, threadAttention, visibleThreadIds,
  type ThreadGroup, type ThreadGrouping, type ThreadRow,
} from './chat-threads-model';
import './chat-threads.css';


const TITLE_MAX = 160;
const MOVE_MS = 240;
const MOVE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

const stillMotion = (): boolean => document.documentElement.hasAttribute('data-low-cpu')
  || (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

export interface ThreadsPanelProps {
  label: string;
  rows: readonly ThreadRow[];
  selectedId: string | null;
  grouping: ThreadGrouping;
  collapsed: Readonly<Record<string, true>>;
  providerLabel: (provider: string) => string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  more?: boolean;
  onMore?: () => void;
  emptyText: string;
  note?: string;
  showFolder?: boolean;
  creating?: boolean;
  onOpen: (id: string) => void;
  onGrouping?: (grouping: ThreadGrouping) => void;
  onToggleGroup: (key: string) => void;
  onClose: () => void;
  onNew?: (cwd?: string) => void;
  onRename?: (id: string, title: string) => void;
  onDelete?: (id: string) => void;
  onPin?: (id: string) => void;
  onMarkUnread?: (id: string) => void;
}

export const ThreadsPanel: React.FC<ThreadsPanelProps> = ({
  label, rows, selectedId, grouping, collapsed, providerLabel, loading = false, error = '', onRetry, more = false, onMore,
  emptyText, note, showFolder = true, creating = false, onOpen, onGrouping, onToggleGroup, onClose, onNew, onRename, onDelete, onPin, onMarkUnread,
}) => {
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const searching = query.trim().length > 0;
  const shown = useMemo(() => filterThreadRows(rows, query, providerLabel), [rows, query, providerLabel]);
  const groups = useMemo(() => groupThreadRows(shown, grouping, now), [shown, grouping, now]);
  const folded = searching ? NOTHING_FOLDED : collapsed;
  const byId = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows]);

  const list = useRef<HTMLElement>(null);
  const glider = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const places = useRef<{ order: string; tops: Map<string, number> } | null>(null);

  useLayoutEffect(() => {
    const host = list.current, mark = glider.current;
    if (!host || !mark) return;
    const entries = [...host.querySelectorAll<HTMLElement>('[data-thread]')];
    const selected = entries.find(entry => entry.dataset.thread === selectedId);
    if (selected) {
      mark.style.transform = `translateY(${selected.offsetTop}px)`;
      mark.style.height = `${selected.offsetHeight}px`;
      mark.dataset.on = 'true';
    } else delete mark.dataset.on;
    const order = entries.map(entry => entry.dataset.thread).join('\n');
    const tops = new Map(entries.map(entry => [entry.dataset.thread!, entry.offsetTop]));
    const before = places.current;
    places.current = { order, tops };
    if (!before || before.order === order || stillMotion() || typeof host.animate !== 'function') return;
    for (const entry of entries) {
      const id = entry.dataset.thread!;
      const from = before.tops.get(id);
      if (from === undefined) entry.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: MOVE_MS, easing: MOVE_EASE });
      else if (from !== tops.get(id)) entry.animate([{ transform: `translateY(${from - tops.get(id)!}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: MOVE_EASE });
    }
  });
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => { if (glider.current) glider.current.dataset.ready = 'true'; });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const beginRename = useCallback((row: ThreadRow) => { if (onRename) setRenaming({ id: row.id, value: row.title }); }, [onRename]);
  const commitRename = useCallback(() => {
    if (!renaming) return;
    const { id, value } = renaming;
    setRenaming(null);
    const title = value.trim().slice(0, TITLE_MAX);
    if (title && title !== byId.get(id)?.title) onRename?.(id, title);
  }, [renaming, byId, onRename]);

  const rowButtons = (): HTMLButtonElement[] => [...(list.current?.querySelectorAll<HTMLButtonElement>('button.cth-row') ?? [])];
  const focusRow = (index: number) => {
    const buttons = rowButtons();
    const target = buttons[Math.max(0, Math.min(buttons.length - 1, index))];
    if (target) { target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'nearest' }); }
  };
  const onListKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = rowButtons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); focusRow(at + 1); }
    else if (event.key === 'ArrowUp') {
      event.preventDefault(); event.stopPropagation();
      if (at <= 0) search.current?.focus(); else focusRow(at - 1);
    } else if (event.key === 'Home' && at >= 0) { event.preventDefault(); event.stopPropagation(); focusRow(0); }
    else if (event.key === 'End' && at >= 0) { event.preventDefault(); event.stopPropagation(); focusRow(buttons.length - 1); }
  };

  const menuRow = menu ? byId.get(menu.id) : undefined;
  const menuItems: ContextMenuItem[] = menuRow ? [
    ...(onRename ? [{ label: 'Rename…', icon: <Pencil size={13} />, shortcut: 'F2', onClick: () => beginRename(menuRow) }] : []),
    ...(onPin ? [{ label: menuRow.pinned ? 'Unpin' : 'Pin to top', icon: menuRow.pinned ? <PinOff size={13} /> : <Pin size={13} />, onClick: () => onPin(menuRow.id) }] : []),
    ...(onMarkUnread && !menuRow.unread && menuRow.id !== selectedId ? [{ label: 'Mark as unread', icon: <MailOpen size={13} />, onClick: () => onMarkUnread(menuRow.id) }] : []),
    ...(onDelete ? [{ divider: true }, { label: 'Delete', icon: <Trash2 size={13} />, shortcut: 'Del', onClick: () => onDelete(menuRow.id) }] : []),
  ] : [];

  const total = rows.length;
  const row = (thread: ThreadRow, group: ThreadGroup) => {
    if (renaming?.id === thread.id) {
      return (
        <form key={thread.id} className="cth-rename" data-thread={thread.id} aria-label={`Rename ${thread.title}`} onSubmit={event => { event.preventDefault(); commitRename(); }}>
          <input aria-label="Thread title" value={renaming.value} maxLength={TITLE_MAX} autoFocus spellCheck={false}
            onChange={event => setRenaming({ id: thread.id, value: event.target.value })}
            onFocus={event => event.currentTarget.select()} onBlur={commitRename}
            onKeyDown={event => {
              event.stopPropagation();
              if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); }
              else if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
            }} />
        </form>
      );
    }
    const selected = thread.id === selectedId;
    const agent = providerLabel(thread.provider);
    const pill = thread.pill;
    const age = threadAge(thread.updatedAt, now);
    const where = !showFolder || group.kind === 'project' ? '' : thread.cwd ? folderName(thread.cwd) : '';
    const acts = !!(onPin || onDelete);
    return (
      <div key={thread.id} className={`cth-entry${selected ? ' is-selected' : ''}${thread.unread ? ' is-unread' : ''}${menu?.id === thread.id ? ' has-menu' : ''}`} data-thread={thread.id}>
        <button type="button" className="cth-row" aria-current={selected ? 'true' : undefined}
          aria-label={`${thread.title}, ${agent}${where ? `, ${where}` : ''}, ${pill ? pill.label : age}`}
          title={thread.cwd ? `${thread.title}\n${thread.cwd}` : thread.title}
          onClick={() => onOpen(thread.id)}
          onDoubleClick={onRename ? event => { event.preventDefault(); beginRename(thread); } : undefined}
          onContextMenu={menuItemsPossible(onRename, onPin, onDelete, onMarkUnread) ? event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, id: thread.id }); } : undefined}
          onKeyDown={event => {
            if (event.key === 'F2' && onRename) { event.preventDefault(); event.stopPropagation(); beginRename(thread); }
            else if (event.key === 'Delete' && onDelete) { event.preventDefault(); event.stopPropagation(); onDelete(thread.id); }
            else if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && menuItemsPossible(onRename, onPin, onDelete, onMarkUnread)) {
              event.preventDefault(); event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left + 24, y: rect.bottom - 4, id: thread.id });
            }
          }}>
          <span className="cth-mark" aria-hidden="true"><OpenMark kind={openMarkKind(thread.provider)} size={14} /></span>
          <span className="cth-text">
            <span className="cth-title" key={thread.title}>{thread.title}</span>
            {where && <span className="cth-where">{where}</span>}
          </span>
          <span className={`cth-trail${pill ? ` cth-pill cth-pill--${pill.kind}` : ''}`}>
            {pill ? <><i aria-hidden="true" />{pill.label}</> : age}
          </span>
        </button>
        {acts && <span className="cth-acts">
          {onPin && <button type="button" aria-label={`${thread.pinned ? 'Unpin' : 'Pin'} ${thread.title}`} title={thread.pinned ? 'Unpin' : 'Pin to top'} aria-pressed={thread.pinned}
            onClick={() => onPin(thread.id)}>{thread.pinned ? <PinOff size={12} aria-hidden="true" /> : <Pin size={12} aria-hidden="true" />}</button>}
          {onDelete && <button type="button" className="cth-act--danger" aria-label={`Delete ${thread.title}`} title="Delete thread"
            onClick={() => onDelete(thread.id)}><Trash2 size={12} aria-hidden="true" /></button>}
        </span>}
      </div>
    );
  };

  return (
    <div className="cth-panel" role="region" aria-label={label}>
      <header className="cth-head">
        <h2 className="cth-heading">{label}<span className="cth-count" aria-label={`${total} in all`}>{total}</span></h2>
        <div className="cth-tools">
          {onGrouping && <span className="cth-seg" role="group" aria-label="Group threads">
            <button type="button" aria-pressed={grouping === 'project'} aria-label="Group by project" title="Group by project" onClick={() => onGrouping('project')}><FolderClosed size={13} aria-hidden="true" /></button>
            <button type="button" aria-pressed={grouping === 'recent'} aria-label="Group by time" title="Group by time" onClick={() => onGrouping('recent')}><Clock3 size={13} aria-hidden="true" /></button>
          </span>}
          {onNew && <button type="button" className="cth-tool" aria-label="New thread" title="New thread (Ctrl+Shift+O)" disabled={creating} onClick={() => onNew()}><Plus size={15} aria-hidden="true" /></button>}
          <button type="button" className="cth-tool" aria-label={`Hide ${label.toLowerCase()}`} title={`Hide ${label.toLowerCase()} (Ctrl+Shift+H)`} onClick={onClose}><PanelLeftClose size={15} aria-hidden="true" /></button>
        </div>
      </header>
      <label className="cth-search">
        <Search size={13} aria-hidden="true" />
        <input ref={search} type="search" value={query} placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label.toLowerCase()}`} spellCheck={false} maxLength={200}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); }
            else if (event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); focusRow(0); }
            else if (event.key === 'Enter') {
              const first = visibleThreadIds(groups, folded)[0];
              if (first) { event.preventDefault(); event.stopPropagation(); onOpen(first); }
            }
          }} />
        {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); search.current?.focus(); }}><X size={12} aria-hidden="true" /></button>}
      </label>
      <nav ref={list} className="cth-list" aria-label={label} aria-busy={loading} onKeyDown={onListKey}>
        <span ref={glider} className="cth-glider" aria-hidden="true" />
        {loading && total === 0 && <div className="cth-skeleton" role="status" aria-label={`Loading ${label.toLowerCase()}`}><i /><i /><i /><i /></div>}
        {error && <div className="cth-note cth-note--error" role="alert"><span>{error}</span>{onRetry && <button type="button" onClick={onRetry}>Try again</button>}</div>}
        {!loading && !error && total === 0 && <div className="cth-empty">
          <p>{emptyText}</p>
          {onNew && <button type="button" disabled={creating} onClick={() => onNew()}><Plus size={13} aria-hidden="true" />New thread</button>}
        </div>}
        {total > 0 && shown.length === 0 && <div className="cth-empty"><p>Nothing matches &ldquo;{query.trim()}&rdquo;.</p></div>}
        {groups.map(group => {
          const isFolded = !!folded[group.key];
          const busy = group.rows.filter(thread => thread.pill?.kind === 'working' || thread.pill?.kind === 'approval').length;
          const unread = group.rows.filter(thread => thread.unread).length;
          return (
            <section key={group.key} className={`cth-group cth-group--${group.kind}${isFolded ? ' is-folded' : ''}`} aria-label={group.label}>
              <div className="cth-group-head">
                <button type="button" className="cth-fold" aria-expanded={!isFolded} title={group.detail ?? group.label} disabled={searching}
                  onClick={() => onToggleGroup(group.key)}>
                  <ChevronRight size={12} aria-hidden="true" />
                  {group.kind === 'pinned' && <Pin size={11} aria-hidden="true" />}
                  <span>{group.label}</span>
                  {isFolded && busy > 0 && <i className="cth-dot cth-dot--working" aria-label={`${busy} working`} />}
                  {isFolded && busy === 0 && unread > 0 && <i className="cth-dot cth-dot--done" aria-label={`${unread} unread`} />}
                  <em>{group.rows.length}</em>
                </button>
                {onNew && group.cwd && <button type="button" className="cth-group-new" aria-label={`New thread in ${group.label}`} title={`New thread in ${group.label}`} disabled={creating}
                  onClick={() => onNew(group.cwd)}><Plus size={13} aria-hidden="true" /></button>}
              </div>
              {!isFolded && group.rows.map(thread => row(thread, group))}
            </section>
          );
        })}
        {more && onMore && <button type="button" className="cth-more" onClick={onMore}>Show more</button>}
      </nav>
      {note && <p className="cth-foot">{note}</p>}
      {menu && menuRow && menuItems.length > 0 && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
};

const NOTHING_FOLDED: Readonly<Record<string, true>> = Object.freeze({});
const menuItemsPossible = (...actions: unknown[]): boolean => actions.some(Boolean);

export function threadWalkOrder(rows: readonly ThreadRow[], grouping: ThreadGrouping, collapsed: Readonly<Record<string, true>>): string[] {
  return visibleThreadIds(groupThreadRows(rows, grouping, Date.now()), collapsed);
}
export { adjacentThreadId };

export type ThreadsMode = 'dock' | 'drawer';
const DOCK_MIN_WIDTH = 760;
const CLOSE_MS = 320;

export interface ThreadsShellProps {
  layout: 'auto' | 'drawer';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onModeChange?: (mode: ThreadsMode) => void;
  panel: React.ReactNode;
  label: string;
  rows: readonly ThreadRow[];
  onStep?: (direction: 'previous' | 'next') => void;
  onNew?: () => void;
  hidden?: boolean;
  className?: string;
  children: React.ReactNode;
}

export const ThreadsShell: React.FC<ThreadsShellProps> = ({ layout, open, onOpenChange, onModeChange, panel, label, rows, onStep, onNew, hidden, className, children }) => {
  const shell = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<ThreadsMode>('drawer');
  const measured = useRef<ThreadsMode>('drawer');
  const [ready, setReady] = useState(false);
  const [mounted, setMounted] = useState(open);
  const wantsFocus = useRef(false);
  const report = useRef(onModeChange);
  report.current = onModeChange;

  useLayoutEffect(() => {
    const node = shell.current;
    if (!node) return undefined;
    const measure = () => {
      const next: ThreadsMode = layout === 'auto' && node.clientWidth >= DOCK_MIN_WIDTH ? 'dock' : 'drawer';
      if (measured.current === next) return;
      measured.current = next;
      setMode(next);
      report.current?.(next);
    };
    measure();
    if (layout !== 'auto' || typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [layout]);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setReady(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (open) { setMounted(true); return undefined; }
    const timer = window.setTimeout(() => setMounted(false), CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    if (!open || !mounted || !wantsFocus.current) return;
    wantsFocus.current = false;
    rail.current?.querySelector<HTMLInputElement>('.cth-search input')?.focus({ preventScroll: true });
  }, [open, mounted]);

  const wasOpen = useRef(open);
  useEffect(() => {
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closing) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || rail.current?.contains(focused)) toggle.current?.focus({ preventScroll: true });
  }, [open]);

  const show = useCallback(() => { wantsFocus.current = true; onOpenChange(true); }, [onOpenChange]);
  const hide = useCallback(() => onOpenChange(false), [onOpenChange]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && open && mode === 'drawer' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !document.querySelector('.zenith-ctx-overlay')) {
      event.preventDefault(); event.stopPropagation(); hide();
      return;
    }
    if (event.repeat || event.metaKey) return;
    if (event.ctrlKey && event.shiftKey && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'h') { event.preventDefault(); event.stopPropagation(); if (open) hide(); else show(); }
      else if (key === 'o' && onNew) { event.preventDefault(); event.stopPropagation(); onNew(); }
      return;
    }
    if (event.altKey && !event.ctrlKey && !event.shiftKey && onStep && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault(); event.stopPropagation();
      onStep(event.key === 'ArrowUp' ? 'previous' : 'next');
    }
  };

  const attention = threadAttention(rows);
  const state = attention.waiting ? 'approval' : attention.working ? 'working' : attention.unread ? 'done' : '';
  const said = attention.waiting ? `, ${attention.waiting} waiting for approval` : attention.working ? `, ${attention.working} working` : attention.unread ? `, ${attention.unread} unread` : '';
  const closed = !open;
  return (
    <div ref={shell} className={`cth-shell${className ? ` ${className}` : ''}`} data-mode={mode} data-open={open || undefined} data-ready={ready || undefined} hidden={hidden} onKeyDown={onKeyDown}>
      <div ref={rail} className="cth-rail" aria-hidden={closed || undefined} {...(closed ? { inert: '' } as object : {})}>
        {(open || mounted) && panel}
      </div>
      {mode === 'drawer' && <div className="cth-scrim" aria-hidden="true" onClick={hide} />}
      <div className="cth-main" {...(open && mode === 'drawer' ? { inert: '' } as object : {})}>
        <button ref={toggle} type="button" className="cth-toggle" aria-label={`Show ${label.toLowerCase()}${said}`} aria-expanded={open} title={`${label} (Ctrl+Shift+H)`}
          tabIndex={open ? -1 : 0} onClick={show}>
          <PanelLeft size={15} aria-hidden="true" />
          {state && <i className={`cth-dot cth-dot--${state}`} aria-hidden="true" />}
        </button>
        {children}
      </div>
    </div>
  );
};
