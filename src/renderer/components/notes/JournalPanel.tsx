import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen, ChevronLeft, ChevronRight, Clock, CornerDownLeft, Flame,
  PenLine, Pin, PinOff, Plus, Search, Trash2, Type, X,
} from 'lucide-react';
import { useNotesStore } from '../../stores/notes-store';
import { useDockStore } from '../../stores/dock-store';
import type { Note } from '../../../shared/types';


const pad = (n: number) => String(n).padStart(2, '0');
const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

const parseKey = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

const shiftDays = (key: string, delta: number): string => {
  const d = parseKey(key);
  d.setDate(d.getDate() + delta);
  return dateKey(d);
};

const shiftMonth = (mKey: string, delta: number): string => {
  const [y, m] = mKey.split('-').map(Number);
  return monthKeyOf(new Date(y, m - 1 + delta, 1));
};

const monthLabel = (mKey: string) => {
  const [y, m] = mKey.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
};

const dayLabel = (key: string, opts?: Intl.DateTimeFormatOptions) =>
  parseKey(key).toLocaleDateString('en-US', opts ?? { weekday: 'short', month: 'short', day: 'numeric' });

const relativeTime = (iso: string): string => {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(months / 12)}y ago`;
};

const stripMarkdown = (raw: string): string =>
  raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function computeStreaks(keys: Set<string>, today: string) {
  if (keys.size === 0) return { current: 0, longest: 0 };

  let anchor: string | null = null;
  if (keys.has(today)) anchor = today;
  else if (keys.has(shiftDays(today, -1))) anchor = shiftDays(today, -1);

  let current = 0;
  if (anchor) {
    let cursor = anchor;
    while (keys.has(cursor)) {
      current += 1;
      cursor = shiftDays(cursor, -1);
    }
  }

  const sorted = [...keys].sort();
  let longest = 0;
  let run = 0;
  let prev: string | null = null;
  for (const key of sorted) {
    run = prev && shiftDays(prev, 1) === key ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = key;
  }

  return { current, longest };
}

const heatTier = (words: number) => (words >= 300 ? 3 : words >= 90 ? 2 : 1);


type Scope = 'month' | 'year' | 'all';
type SortDir = 'desc' | 'asc';

const PREF_PREFIX = 'spale.journal.';
const readPref = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  try {
    const raw = window.localStorage.getItem(PREF_PREFIX + key);
    return allowed.includes(raw as T) ? (raw as T) : fallback;
  } catch {
    return fallback;
  }
};
const writePref = (key: string, value: string) => {
  try {
    window.localStorage.setItem(PREF_PREFIX + key, value);
  } catch {
  }
};

const SCOPES: ReadonlyArray<{ id: Scope; label: string }> = [
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
  { id: 'all', label: 'All' },
];

const WEEKDAYS_SUN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const WEEKDAYS_MON = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];


export const JournalPanel: React.FC = () => {
  const {
    notes, isLoaded, loadAll, createJournalEntry, setActiveNote,
    deleteNote, togglePin,
  } = useNotesStore();

  const [today, setToday] = useState(() => dateKey(new Date()));
  const [currentMonth, setCurrentMonth] = useState(() => monthKeyOf(new Date()));
  const [focusDate, setFocusDate] = useState(() => dateKey(new Date()));
  const [peekDate, setPeekDate] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<Scope>(() => readPref('scope', ['month', 'year', 'all'] as const, 'month'));
  const [sortDir, setSortDir] = useState<SortDir>(() => readPref('sort', ['desc', 'asc'] as const, 'desc'));
  const [weekStart, setWeekStart] = useState<'sun' | 'mon'>(() => readPref('weekStart', ['sun', 'mon'] as const, 'sun'));
  const [busyId, setBusyId] = useState<number | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);
  const dayRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const wantDayFocus = useRef(false);

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  useEffect(() => {
    if (!isLoaded) loadAll();
  }, [isLoaded, loadAll]);

  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    const timer = window.setTimeout(() => setToday(dateKey(new Date())), midnight.getTime() - now.getTime());
    return () => window.clearTimeout(timer);
  }, [today]);

  useEffect(() => { writePref('scope', scope); }, [scope]);
  useEffect(() => { writePref('sort', sortDir); }, [sortDir]);
  useEffect(() => { writePref('weekStart', weekStart); }, [weekStart]);


  const journalNotes = useMemo(
    () => notes.filter(n => n.isJournal && n.journalDate),
    [notes],
  );

  const byDate = useMemo(() => {
    const map = new Map<string, Note>();
    for (const note of journalNotes) {
      const key = note.journalDate as string;
      const existing = map.get(key);
      if (!existing || new Date(note.updatedAt).getTime() > new Date(existing.updatedAt).getTime()) {
        map.set(key, note);
      }
    }
    return map;
  }, [journalNotes]);

  const entryKeys = useMemo(() => new Set(byDate.keys()), [byDate]);
  const streaks = useMemo(() => computeStreaks(entryKeys, today), [entryKeys, today]);
  const todayEntry = byDate.get(today) ?? null;

  const allEntries = useMemo(
    () => [...byDate.values()].sort((a, b) => (b.journalDate || '').localeCompare(a.journalDate || '')),
    [byDate],
  );

  const inScope = useCallback((note: Note): boolean => {
    const key = note.journalDate || '';
    if (scope === 'month') return key.startsWith(currentMonth);
    if (scope === 'year') return key.startsWith(currentMonth.slice(0, 4));
    return true;
  }, [scope, currentMonth]);

  const matchesQuery = useCallback((note: Note): boolean => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      note.title.toLowerCase().includes(q) ||
      (note.content || '').toLowerCase().includes(q) ||
      (note.journalDate || '').includes(q)
    );
  }, [query]);

  const visibleEntries = useMemo(() => {
    const rows = allEntries.filter(n => inScope(n) && matchesQuery(n));
    return sortDir === 'asc' ? [...rows].reverse() : rows;
  }, [allEntries, inScope, matchesQuery, sortDir]);

  const matchesOutsideScope = useMemo(() => {
    if (!query.trim() || scope === 'all') return 0;
    return allEntries.filter(n => matchesQuery(n) && !inScope(n)).length;
  }, [allEntries, query, scope, matchesQuery, inScope]);

  const monthEntries = useMemo(
    () => allEntries.filter(n => (n.journalDate || '').startsWith(currentMonth)),
    [allEntries, currentMonth],
  );

  const stats = useMemo(() => {
    const words = monthEntries.reduce((sum, n) => sum + (n.wordCount || 0), 0);
    const totalWords = allEntries.reduce((sum, n) => sum + (n.wordCount || 0), 0);
    return {
      monthCount: monthEntries.length,
      monthWords: words,
      totalCount: allEntries.length,
      totalWords,
      avgWords: allEntries.length ? Math.round(totalWords / allEntries.length) : 0,
    };
  }, [monthEntries, allEntries]);


  const weekdays = weekStart === 'mon' ? WEEKDAYS_MON : WEEKDAYS_SUN;

  const grid = useMemo(() => {
    const [y, m] = currentMonth.split('-').map(Number);
    const firstWeekday = new Date(y, m - 1, 1).getDay();
    const lead = weekStart === 'mon' ? (firstWeekday + 6) % 7 : firstWeekday;
    const daysInMonth = new Date(y, m, 0).getDate();
    const cells: Array<{ key: string; day: number } | null> = [];
    for (let i = 0; i < lead; i += 1) cells.push(null);
    for (let day = 1; day <= daysInMonth; day += 1) {
      cells.push({ key: `${y}-${pad(m)}-${pad(day)}`, day });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [currentMonth, weekStart]);

  useEffect(() => {
    if (!focusDate.startsWith(currentMonth)) {
      setFocusDate(today.startsWith(currentMonth) ? today : `${currentMonth}-01`);
    }
  }, [currentMonth, focusDate, today]);

  useEffect(() => {
    if (!wantDayFocus.current) return;
    wantDayFocus.current = false;
    dayRefs.current.get(focusDate)?.focus();
  }, [focusDate]);


  const openEntry = useCallback((note: Note) => {
    setActiveNote(note.id);
    useDockStore.getState().openNoteEditor(note.id, note.title);
  }, [setActiveNote]);

  const openOrCreate = useCallback(async (key: string) => {
    const existing = byDate.get(key);
    if (existing) {
      openEntry(existing);
      return;
    }
    const note = await createJournalEntry(key);
    if (note) openEntry(note);
  }, [byDate, createJournalEntry, openEntry]);

  const goToday = useCallback(() => {
    setCurrentMonth(monthKeyOf(parseKey(today)));
    setFocusDate(today);
    setPeekDate(today);
  }, [today]);

  const handleDelete = useCallback(async (note: Note) => {
    const label = note.journalDate ? dayLabel(note.journalDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : note.title;
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete journal entry',
      `Delete the entry for ${label}? This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    setBusyId(note.id);
    try {
      await deleteNote(note.id);
    } finally {
      setBusyId(null);
    }
  }, [deleteNote]);


  const onGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
    };
    if (e.key in moves) {
      e.preventDefault();
      const next = shiftDays(focusDate, moves[e.key]);
      wantDayFocus.current = true;
      setFocusDate(next);
      setPeekDate(next);
      const nextMonth = next.slice(0, 7);
      if (nextMonth !== currentMonth) setCurrentMonth(nextMonth);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const [y, m] = currentMonth.split('-').map(Number);
      const day = e.key === 'Home' ? 1 : new Date(y, m, 0).getDate();
      const next = `${currentMonth}-${pad(day)}`;
      wantDayFocus.current = true;
      setFocusDate(next);
      setPeekDate(next);
      return;
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      const nextMonth = shiftMonth(currentMonth, e.key === 'PageUp' ? -1 : 1);
      wantDayFocus.current = true;
      setCurrentMonth(nextMonth);
      setFocusDate(`${nextMonth}-01`);
      setPeekDate(null);
    }
  };


  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-jrn-row]') ?? []);
    if (rows.length === 0) return;
    const index = rows.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    const next = e.key === 'ArrowDown'
      ? Math.min(index + 1, rows.length - 1)
      : Math.max(index - 1, 0);
    rows[index === -1 ? 0 : next]?.focus();
  };


  const onRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    if (typing) {
      if (e.key === 'Escape' && target === searchRef.current) {
        e.stopPropagation();
        setQuery('');
        searchRef.current?.blur();
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    if (e.key === '/') {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      void openOrCreate(today);
    } else if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      goToday();
    } else if (e.key === '[') {
      e.preventDefault();
      setCurrentMonth(m => shiftMonth(m, -1));
    } else if (e.key === ']') {
      e.preventDefault();
      setCurrentMonth(m => shiftMonth(m, 1));
    }
  };


  const peekKey = peekDate ?? focusDate;
  const peekNote = byDate.get(peekKey) ?? null;
  const isPeekFuture = peekKey > today;


  const scopeLabel = scope === 'month' ? monthLabel(currentMonth) : scope === 'year' ? currentMonth.slice(0, 4) : 'all time';
  const trimmedQuery = query.trim();

  return (
    <div className="jrn-root" ref={rootRef} tabIndex={-1} onKeyDown={onRootKeyDown}>
      <header className="jrn-head">
        <div className="jrn-head-id">
          <h2 className="jrn-title">Journal</h2>
          <span className="jrn-sub">
            <span className="jrn-num">{stats.totalCount}</span>
            {stats.totalCount === 1 ? ' entry' : ' entries'}
            <span className="jrn-dot-sep" />
            <span className="jrn-num">{stats.totalWords.toLocaleString('en-US')}</span> words
          </span>
        </div>

        <div
          className={`jrn-streak${streaks.current > 0 ? ' is-live' : ''}`}
          title={
            streaks.current > 0
              ? `${streaks.current}-day streak · longest ${streaks.longest} days`
              : 'No active streak — write today to start one'
          }
        >
          <Flame size={13} aria-hidden />
          <span className="jrn-streak-n">{streaks.current}</span>
          <span className="jrn-streak-label">day{streaks.current === 1 ? '' : 's'}</span>
        </div>

        <button
          type="button"
          className="jrn-primary"
          onClick={() => void openOrCreate(today)}
          title={todayEntry ? "Open today's entry  (N)" : "Write today's entry  (N)"}
        >
          {todayEntry ? <PenLine size={13} aria-hidden /> : <Plus size={13} aria-hidden />}
          {todayEntry ? 'Open today' : 'Write today'}
        </button>
      </header>

      <div className="jrn-toolbar">
        <div className="jrn-search">
          <Search size={13} className="jrn-search-icon" aria-hidden />
          <input
            ref={searchRef}
            type="text"
            className="jrn-search-input"
            placeholder="Search entries…"
            aria-label="Search journal entries"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="jrn-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={12} aria-hidden />
            </button>
          )}
        </div>

        <div className="jrn-chips" role="group" aria-label="Date range">
          {SCOPES.map(s => (
            <button
              key={s.id}
              type="button"
              className={`jrn-chip${scope === s.id ? ' is-on' : ''}`}
              aria-pressed={scope === s.id}
              onClick={() => setScope(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="jrn-chip jrn-sort"
          onClick={() => setSortDir(d => (d === 'desc' ? 'asc' : 'desc'))}
          title={sortDir === 'desc' ? 'Newest first — click for oldest first' : 'Oldest first — click for newest first'}
        >
          {sortDir === 'desc' ? 'Newest' : 'Oldest'}
        </button>
      </div>

      <div className="jrn-body">
        <section className="jrn-cal" aria-label="Journal calendar">
          <div className="jrn-cal-head">
            <button type="button" className="jrn-icon-btn" onClick={() => setCurrentMonth(m => shiftMonth(m, -1))} title="Previous month  ([)" aria-label="Previous month">
              <ChevronLeft size={14} aria-hidden />
            </button>
            <span className="jrn-cal-month">{monthLabel(currentMonth)}</span>
            <button type="button" className="jrn-icon-btn" onClick={() => setCurrentMonth(m => shiftMonth(m, 1))} title="Next month  (])" aria-label="Next month">
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>

          <div className="jrn-cal-tools">
            <button type="button" className="jrn-ghost" onClick={goToday} title="Jump to today  (T)">Today</button>
            <button
              type="button"
              className="jrn-ghost"
              onClick={() => setWeekStart(w => (w === 'sun' ? 'mon' : 'sun'))}
              title="Toggle the first day of the week"
            >
              Starts {weekStart === 'sun' ? 'Sun' : 'Mon'}
            </button>
          </div>

          <div className="jrn-cal-wd" aria-hidden>
            {weekdays.map(d => <span key={d}>{d}</span>)}
          </div>

          <div
            className="jrn-cal-grid"
            role="group"
            aria-label={`${monthLabel(currentMonth)} — days with entries are marked`}
            onKeyDown={onGridKeyDown}
            onMouseLeave={() => setPeekDate(null)}
          >
            {grid.map((cell, i) => {
              if (!cell) return <span key={`pad-${i}`} className="jrn-day is-pad" aria-hidden />;
              const note = byDate.get(cell.key);
              const isToday = cell.key === today;
              const isFuture = cell.key > today;
              const classes = [
                'jrn-day',
                note ? `has t${heatTier(note.wordCount || 0)}` : '',
                isToday ? 'is-today' : '',
                isFuture ? 'is-future' : '',
                peekKey === cell.key ? 'is-peek' : '',
              ].filter(Boolean).join(' ');
              return (
                <button
                  key={cell.key}
                  type="button"
                  ref={el => { if (el) dayRefs.current.set(cell.key, el); else dayRefs.current.delete(cell.key); }}
                  className={classes}
                  tabIndex={focusDate === cell.key ? 0 : -1}
                  aria-label={`${dayLabel(cell.key, { weekday: 'long', month: 'long', day: 'numeric' })} — ${note ? `${note.wordCount} words, open entry` : 'no entry, write one'}`}
                  onMouseEnter={() => setPeekDate(cell.key)}
                  onFocus={() => { setFocusDate(cell.key); setPeekDate(cell.key); }}
                  onClick={() => { setFocusDate(cell.key); void openOrCreate(cell.key); }}
                >
                  <span className="jrn-day-n">{cell.day}</span>
                </button>
              );
            })}
          </div>

          <div className={`jrn-peek${peekNote ? ' has-entry' : ''}`}>
            <div className="jrn-peek-date">{dayLabel(peekKey, { weekday: 'long', month: 'short', day: 'numeric' })}</div>
            {peekNote ? (
              <>
                <div className="jrn-peek-body">{stripMarkdown(peekNote.content || '') || 'Empty entry — open it and start writing.'}</div>
                <div className="jrn-peek-meta">
                  <Type size={10} aria-hidden /> {peekNote.wordCount} words
                  <span className="jrn-dot-sep" />
                  <Clock size={10} aria-hidden /> {relativeTime(peekNote.updatedAt)}
                </div>
              </>
            ) : (
              <div className="jrn-peek-empty">
                {isPeekFuture ? 'Nothing here yet — you can write ahead.' : 'No entry. Click the day to write it.'}
              </div>
            )}
          </div>

          <dl className="jrn-stats">
            <div><dt>Entries</dt><dd>{stats.monthCount}</dd></div>
            <div><dt>Words</dt><dd>{stats.monthWords.toLocaleString('en-US')}</dd></div>
            <div><dt>Best run</dt><dd>{streaks.longest}d</dd></div>
            <div><dt>Avg</dt><dd>{stats.avgWords}w</dd></div>
          </dl>
        </section>

        <section className="jrn-list-wrap" aria-label="Journal entries">
          <div className="jrn-list-head">
            <span className="jrn-list-label">
              {trimmedQuery ? 'Matches' : 'Entries'} · {scopeLabel}
            </span>
            <span className="jrn-count">{visibleEntries.length}</span>
          </div>

          <div className="jrn-list" ref={listRef} onKeyDown={onListKeyDown}>
            {visibleEntries.map(note => {
              const key = note.journalDate as string;
              const preview = stripMarkdown(note.content || '').slice(0, 200);
              return (
                <div
                  key={note.id}
                  data-jrn-row
                  role="button"
                  tabIndex={0}
                  className={`jrn-row${key === today ? ' is-today' : ''}${busyId === note.id ? ' is-busy' : ''}`}
                  onClick={() => openEntry(note)}
                  onKeyDown={e => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openEntry(note);
                    }
                  }}
                  onMouseEnter={() => {
                    setPeekDate(key);
                    if (!key.startsWith(currentMonth)) return;
                    setFocusDate(key);
                  }}
                >
                  <div className="jrn-row-rail" aria-hidden />
                  <div className="jrn-row-main">
                    <div className="jrn-row-top">
                      <span className="jrn-row-date">{dayLabel(key)}</span>
                      {key === today && <span className="jrn-badge">Today</span>}
                      {!!note.isPinned && <Pin size={10} className="jrn-row-pin" aria-label="Pinned" />}
                      <span className="jrn-row-spacer" />
                      <span className="jrn-row-words">{note.wordCount}w</span>
                    </div>
                    <div className="jrn-row-title">{note.title}</div>
                    {preview && <div className="jrn-row-preview">{preview}</div>}
                  </div>

                  <div className="jrn-row-actions">
                    <button
                      type="button"
                      className="jrn-icon-btn sm"
                      title={note.isPinned ? 'Unpin entry' : 'Pin entry'}
                      aria-label={note.isPinned ? 'Unpin entry' : 'Pin entry'}
                      onClick={e => { e.stopPropagation(); void togglePin(note.id); }}
                    >
                      {note.isPinned ? <PinOff size={12} aria-hidden /> : <Pin size={12} aria-hidden />}
                    </button>
                    <button
                      type="button"
                      className="jrn-icon-btn sm danger"
                      title="Delete entry"
                      aria-label="Delete entry"
                      onClick={e => { e.stopPropagation(); void handleDelete(note); }}
                    >
                      <Trash2 size={12} aria-hidden />
                    </button>
                  </div>
                </div>
              );
            })}

            {visibleEntries.length === 0 && (
              <div className="jrn-empty">
                <BookOpen size={26} aria-hidden />
                {stats.totalCount === 0 ? (
                  <>
                    <p className="jrn-empty-title">Your journal is empty</p>
                    <p className="jrn-empty-hint">A few lines about today is enough to start the habit.</p>
                    <button type="button" className="jrn-primary" onClick={() => void openOrCreate(today)}>
                      <Plus size={13} aria-hidden /> Write today&rsquo;s entry
                    </button>
                  </>
                ) : trimmedQuery ? (
                  <>
                    <p className="jrn-empty-title">No entry matches &ldquo;{trimmedQuery}&rdquo;</p>
                    <p className="jrn-empty-hint">
                      {matchesOutsideScope > 0
                        ? `${matchesOutsideScope} match${matchesOutsideScope === 1 ? '' : 'es'} outside ${scopeLabel}.`
                        : `Nothing in ${scopeLabel}.`}
                    </p>
                    {matchesOutsideScope > 0 ? (
                      <button type="button" className="jrn-ghost lg" onClick={() => setScope('all')}>
                        Search all entries
                      </button>
                    ) : (
                      <button type="button" className="jrn-ghost lg" onClick={() => setQuery('')}>
                        Clear search
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <p className="jrn-empty-title">Nothing written in {scopeLabel}</p>
                    <p className="jrn-empty-hint">Pick a day on the calendar, or start with today.</p>
                    <button type="button" className="jrn-primary" onClick={() => void openOrCreate(today)}>
                      <Plus size={13} aria-hidden /> Write today&rsquo;s entry
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="jrn-hints" aria-hidden>
            <kbd>N</kbd> write today
            <kbd>T</kbd> jump to today
            <kbd>/</kbd> search
            <kbd>[</kbd><kbd>]</kbd> month
            <span className="jrn-hint-enter"><CornerDownLeft size={10} aria-hidden /> open</span>
          </div>
        </section>
      </div>
    </div>
  );
};


const STYLE_ID = 'journal-panel-styles';

const stylesheet = `
.jrn-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
}
.jrn-root:focus { outline: none; }
.jrn-root:focus-visible { box-shadow: none; }
.jrn-root, .jrn-root *, .jrn-root *::before, .jrn-root *::after { box-sizing: border-box; }
.jrn-root :focus-visible { box-shadow: 0 0 0 2px var(--bg-active); }

.jrn-num { font-family: var(--font-mono); color: var(--text-secondary); }
.jrn-dot-sep {
  display: inline-block;
  width: 3px; height: 3px;
  margin: 0 var(--space-2);
  border-radius: var(--radius-full);
  background: var(--text-quaternary);
  vertical-align: middle;
}

.jrn-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-secondary);
  flex-shrink: 0;
}
.jrn-head-id { flex: 1 1 auto; min-width: 0; }
.jrn-title {
  margin: 0;
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  color: var(--text-primary);
}
.jrn-sub {
  display: block;
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--text-tertiary);
  white-space: nowrap;
}

.jrn-streak {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  color: var(--text-quaternary);
  font-size: var(--text-xs);
  flex-shrink: 0;
  transition: color var(--dur-fast) var(--ease-soft),
              border-color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft);
}
.jrn-streak.is-live {
  color: var(--warning);
  border-color: transparent;
  background: var(--warning-subtle);
}
.jrn-streak-n { font-family: var(--font-mono); font-weight: var(--weight-semibold); }
.jrn-streak-label { color: var(--text-quaternary); }
.jrn-streak.is-live .jrn-streak-label { color: var(--warning); opacity: 0.75; }

.jrn-primary {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--btn-primary-bg);
  border-radius: var(--radius-md);
  background: var(--btn-primary-bg);
  color: var(--btn-primary-text);
  font-family: inherit;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  box-shadow: var(--shadow-sm);
  transition: background-color var(--dur-fast) var(--ease-soft),
              border-color var(--dur-fast) var(--ease-soft),
              box-shadow var(--dur-fast) var(--ease-soft),
              transform var(--dur-fast) var(--ease-out);
}
.jrn-primary:hover {
  background: var(--btn-primary-hover);
  border-color: var(--btn-primary-hover);
  box-shadow: var(--shadow-md);
  transform: translate3d(0, -1px, 0);
}
.jrn-primary:active {
  transform: translate3d(0, 0, 0) scale(0.98);
  box-shadow: none;
  transition-duration: var(--dur-instant);
}

.jrn-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--border-secondary);
  flex-shrink: 0;
}
.jrn-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 160px;
  min-width: 0;
}
.jrn-search-icon {
  position: absolute;
  left: var(--space-2);
  color: var(--text-quaternary);
  pointer-events: none;
}
.jrn-search-input {
  width: 100%;
  min-width: 0;
  padding: var(--space-1) var(--space-6) var(--space-1) var(--space-7);
  height: 26px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  color: var(--text-primary);
  font-family: inherit;
  font-size: var(--text-sm);
  transition: border-color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft);
}
.jrn-search-input::placeholder { color: var(--text-quaternary); }
.jrn-search-input:focus-visible { border-color: var(--accent); }
.jrn-search-clear {
  position: absolute;
  right: var(--space-1);
  display: flex;
  padding: var(--space-1);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft);
}
.jrn-search-clear:hover { background: var(--bg-hover); color: var(--text-primary); }

.jrn-chips { display: flex; gap: 2px; flex-shrink: 0; }
.jrn-chip {
  padding: var(--space-1) var(--space-2);
  height: 26px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft),
              border-color var(--dur-fast) var(--ease-soft);
}
.jrn-chip:hover { background: var(--bg-hover); color: var(--text-primary); }
.jrn-chip.is-on {
  background: var(--bg-active);
  color: var(--text-primary);
}
.jrn-sort {
  border-color: var(--border-secondary);
  font-family: var(--font-mono);
  flex-shrink: 0;
}

.jrn-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overflow-x: hidden;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--space-4);
  padding: var(--space-4);
}
.jrn-body::-webkit-scrollbar { width: 10px; }
.jrn-body::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: var(--radius-full);
  border: 3px solid transparent;
  background-clip: content-box;
}
.jrn-body::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); background-clip: content-box; }

.jrn-cal {
  flex: 1 1 236px;
  max-width: 300px;
  min-width: 0;
  padding: var(--space-3);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
}
.jrn-cal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1);
  margin-bottom: var(--space-1);
}
.jrn-cal-month {
  flex: 1;
  text-align: center;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jrn-cal-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.jrn-icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  flex-shrink: 0;
  transition: color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft);
}
.jrn-icon-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.jrn-icon-btn.sm { width: 20px; height: 20px; }
.jrn-icon-btn.danger:hover { background: var(--danger-subtle); color: var(--danger); }

.jrn-ghost {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  font-family: inherit;
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-wide);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft),
              border-color var(--dur-fast) var(--ease-soft);
}
.jrn-ghost:hover { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-primary); }
.jrn-ghost.lg { padding: var(--space-2) var(--space-3); font-size: var(--text-sm); }

.jrn-cal-wd,
.jrn-cal-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}
.jrn-cal-wd { margin-bottom: 2px; }
.jrn-cal-wd span {
  text-align: center;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  color: var(--text-quaternary);
}

.jrn-day {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-soft),
              background-color var(--dur-fast) var(--ease-soft),
              box-shadow var(--dur-fast) var(--ease-soft);
}
.jrn-day.is-pad { cursor: default; pointer-events: none; }
.jrn-day-n { position: relative; z-index: 1; }

.jrn-day.has::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--accent);
  transition: opacity var(--dur-fast) var(--ease-soft);
}
.jrn-day.has.t1::before { opacity: 0.10; }
.jrn-day.has.t2::before { opacity: 0.18; }
.jrn-day.has.t3::before { opacity: 0.28; }
.jrn-day.has { color: var(--text-primary); font-weight: var(--weight-semibold); }

.jrn-day:not(.is-pad):hover { background: var(--bg-hover); color: var(--text-primary); }
.jrn-day.is-peek:not(.is-pad) { background: var(--bg-hover); }
.jrn-day.is-future { color: var(--text-quaternary); }
.jrn-day.is-today { box-shadow: inset 0 0 0 1px var(--accent); color: var(--text-primary); }
.jrn-day:focus-visible { outline-offset: -1px; }
.jrn-day.is-today:focus-visible { box-shadow: inset 0 0 0 1px var(--accent), 0 0 0 2px var(--bg-active); }

.jrn-peek {
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  min-height: 62px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-primary);
  transition: border-color var(--dur-fast) var(--ease-soft);
}
.jrn-peek.has-entry { border-color: var(--border-primary); }
.jrn-peek-date {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  letter-spacing: var(--track-wide);
  color: var(--text-tertiary);
  margin-bottom: var(--space-1);
}
.jrn-peek.has-entry .jrn-peek-date { color: var(--text-accent); }
.jrn-peek-body {
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.jrn-peek-meta {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-1);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
}
.jrn-peek-empty {
  font-size: var(--text-xs);
  color: var(--text-quaternary);
  line-height: var(--leading-snug);
}

.jrn-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--space-1);
  margin: var(--space-3) 0 0;
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-secondary);
}
.jrn-stats div { min-width: 0; text-align: center; }
.jrn-stats dt {
  font-size: var(--text-2xs);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jrn-stats dd {
  margin: 2px 0 0;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--text-secondary);
}

.jrn-list-wrap {
  flex: 1 1 300px;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.jrn-list-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.jrn-list-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-tertiary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jrn-count {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  padding: 1px var(--space-1);
  border-radius: var(--radius-sm);
  background: var(--bg-tertiary);
  flex-shrink: 0;
}

.jrn-list { display: flex; flex-direction: column; gap: 2px; }

.jrn-row {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) 0;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft);
}
.jrn-row:hover { background: var(--bg-hover); }
.jrn-row.is-busy { opacity: 0.5; pointer-events: none; }
.jrn-row-rail {
  width: 2px;
  flex-shrink: 0;
  border-radius: var(--radius-full);
  background: var(--border-primary);
  transition: background-color var(--dur-fast) var(--ease-soft);
}
.jrn-row:hover .jrn-row-rail { background: var(--border-strong); }
.jrn-row.is-today .jrn-row-rail { background: var(--accent); }

.jrn-row-main { flex: 1; min-width: 0; }
.jrn-row-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: 1px;
}
.jrn-row-date {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  letter-spacing: var(--track-wide);
  color: var(--text-tertiary);
  white-space: nowrap;
}
.jrn-row.is-today .jrn-row-date { color: var(--text-accent); }
.jrn-badge {
  padding: 0 var(--space-1);
  border-radius: var(--radius-sm);
  background: var(--bg-active);
  color: var(--text-primary);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  white-space: nowrap;
}
.jrn-row-pin { color: var(--text-quaternary); flex-shrink: 0; }
.jrn-row-spacer { flex: 1; }
.jrn-row-words {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  white-space: nowrap;
  flex-shrink: 0;
}
.jrn-row-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--text-primary);
  line-height: var(--leading-snug);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.jrn-row-preview {
  margin-top: 1px;
  font-size: var(--text-xs);
  color: var(--text-tertiary);
  line-height: var(--leading-snug);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.jrn-row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur-fast) var(--ease-soft);
}
.jrn-row:hover .jrn-row-actions,
.jrn-row:focus-within .jrn-row-actions { opacity: 1; pointer-events: auto; }

@media (hover: none) {
  .jrn-row-actions { opacity: 1; pointer-events: auto; }
}

.jrn-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-8) var(--space-4);
  text-align: center;
  color: var(--text-quaternary);
}
.jrn-empty-title {
  margin: var(--space-1) 0 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--text-secondary);
}
.jrn-empty-hint {
  margin: 0 0 var(--space-2);
  font-size: var(--text-xs);
  color: var(--text-quaternary);
  max-width: 30ch;
  line-height: var(--leading-snug);
}

.jrn-hints {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
  margin-top: var(--space-3);
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-secondary);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
}
.jrn-hints kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  padding: 0 var(--space-1);
  margin-left: var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  line-height: 1.5;
}
.jrn-hints kbd:first-child { margin-left: 0; }
.jrn-hint-enter {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: var(--space-2);
}
`;
