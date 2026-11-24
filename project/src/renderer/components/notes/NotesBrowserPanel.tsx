import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, BookMarked, BookOpen, Calendar, Check, ChevronDown, Copy,
  FileText, FolderPlus, Hash, Inbox, Keyboard, LayoutGrid, Lightbulb, MoreHorizontal,
  PanelLeft, PanelLeftClose, Pencil, Pin, PinOff, Plus, Rows3, Search, Sparkles,
  StickyNote, Trash2, X,
} from 'lucide-react';
import { TemplateMark } from './TemplateMark';
import { useNotesStore, NOTE_TEMPLATES, NOTE_CATEGORIES, type NoteSortBy } from '../../stores/notes-store';
import { useDockStore } from '../../stores/dock-store';
import type { Note } from '../../../shared/types';


const LS_RAIL = 'spale.notes.rail';
const LS_DENSITY = 'spale.notes.density';
const LS_DIR = 'spale.notes.sortdir';

type Density = 'cozy' | 'compact';
type SortDir = 'desc' | 'asc';

function readLS<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = window.localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeLS(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { }
}


function parseTags(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function previewOf(content: string): string {
  return (content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>~]/g, '')
    .replace(/^\s*[-+*]\s+\[[ xX]\]\s*/gm, '')
    .replace(/^\s*[-+*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  if (diff < 45_000) return 'just now';
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function dateBucket(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return 'Undated';
  const today = startOfDay(new Date());
  const day = 86_400_000;
  if (t >= today) return 'Today';
  if (t >= today - day) return 'Yesterday';
  if (t >= today - 7 * day) return 'Previous 7 days';
  if (t >= today - 30 * day) return 'Previous 30 days';
  return 'Older';
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const Highlight: React.FC<{ text: string; query: string }> = ({ text, query }) => {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegExp(q)})`, 'ig'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase()
          ? <mark key={i} className="ntb-mark">{part}</mark>
          : <React.Fragment key={i}>{part}</React.Fragment>,
      )}
    </>
  );
};

interface NoteGroup { key: string; label: string; notes: Note[] }

interface ContextTarget { note: Note; x: number; y: number }


export const NotesBrowserPanel: React.FC = () => {
  const {
    notes, notebooks, activeNoteId, isLoaded,
    searchQuery, searchResults, sortBy, filter, viewMode,
    loadAll, createNote, createFromTemplate, createJournalEntry,
    deleteNote, duplicateNote, togglePin, setActiveNote, updateNote,
    createNotebook, updateNotebook, deleteNotebook,
    clearSearch, setSortBy, setFilter, setViewMode,
  } = useNotesStore();

  const [query, setQuery] = useState('');
  const [railOpen, setRailOpen] = useState(() => readLS(LS_RAIL, 'open', ['open', 'closed'] as const) === 'open');
  const [density, setDensity] = useState<Density>(() => readLS<Density>(LS_DENSITY, 'cozy', ['cozy', 'compact']));
  const [sortDir, setSortDir] = useState<SortDir>(() => readLS<SortDir>(LS_DIR, 'desc', ['desc', 'asc']));
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [openMenu, setOpenMenu] = useState<'new' | 'sort' | null>(null);
  const [ctx, setCtx] = useState<ContextTarget | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [newNotebook, setNewNotebook] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  useEffect(() => { if (!isLoaded) void loadAll(); }, [isLoaded, loadAll]);

  useEffect(() => { writeLS(LS_RAIL, railOpen ? 'open' : 'closed'); }, [railOpen]);
  useEffect(() => { writeLS(LS_DENSITY, density); }, [density]);
  useEffect(() => { writeLS(LS_DIR, sortDir); }, [sortDir]);

  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(() => {
      const store = useNotesStore.getState();
      if (q) { if (store.searchQuery !== q) void store.searchNotes(q); }
      else if (store.searchQuery) store.clearSearch();
    }, 200);
    return () => clearTimeout(t);
  }, [query]);


  const tagIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) for (const t of parseTags(n.tags)) map.set(t, (map.get(t) || 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [notes]);

  const counts = useMemo(() => ({
    all: notes.length,
    pinned: notes.filter(n => n.isPinned).length,
    journal: notes.filter(n => n.isJournal).length,
    untagged: notes.filter(n => parseTags(n.tags).length === 0).length,
  }), [notes]);

  const notebookCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const n of notes) if (n.notebookId != null) map.set(n.notebookId, (map.get(n.notebookId) || 0) + 1);
    return map;
  }, [notes]);

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) map.set(n.category, (map.get(n.category) || 0) + 1);
    return map;
  }, [notes]);

  const scoped = useMemo(() => {
    if (filter === 'all') return notes;
    if (filter === 'pinned') return notes.filter(n => n.isPinned);
    if (filter === 'journal') return notes.filter(n => n.isJournal);
    if (filter === 'untagged') return notes.filter(n => parseTags(n.tags).length === 0);
    if (filter.startsWith('notebook:')) {
      const id = Number.parseInt(filter.slice(9), 10);
      return notes.filter(n => n.notebookId === id);
    }
    if (filter.startsWith('tag:')) {
      const tag = filter.slice(4);
      return notes.filter(n => parseTags(n.tags).includes(tag));
    }
    return notes.filter(n => n.category === filter);
  }, [notes, filter]);

  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scoped;
    const remoteHits = new Set(searchQuery.trim().toLowerCase() === q ? searchResults.map(n => n.id) : []);
    return scoped.filter(n =>
      remoteHits.has(n.id) ||
      n.title.toLowerCase().includes(q) ||
      (n.content || '').toLowerCase().includes(q) ||
      n.category.toLowerCase().includes(q) ||
      parseTags(n.tags).some(t => t.toLowerCase().includes(q)),
    );
  }, [scoped, query, searchQuery, searchResults]);

  const groups = useMemo<NoteGroup[]>(() => {
    const dateKey = (n: Note) => (sortBy === 'created' ? n.createdAt : n.updatedAt);
    const compare = (a: Note, b: Note) => {
      if (sortBy === 'alpha') return a.title.localeCompare(b.title);
      return new Date(dateKey(b)).getTime() - new Date(dateKey(a)).getTime();
    };
    const ordered = [...searched].sort(compare);
    if (sortDir === 'asc') ordered.reverse();

    const hoistPinned = filter !== 'pinned' && !query.trim();
    const pinned = hoistPinned ? ordered.filter(n => n.isPinned) : [];
    const rest = hoistPinned ? ordered.filter(n => !n.isPinned) : ordered;

    const out: NoteGroup[] = [];
    if (pinned.length) out.push({ key: 'pinned', label: 'Pinned', notes: pinned });

    if (sortBy === 'alpha') {
      const buckets = new Map<string, Note[]>();
      for (const n of rest) {
        const ch = (n.title.trim()[0] || '#').toUpperCase();
        const key = /[A-Z]/.test(ch) ? ch : '#';
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key)!.push(n);
      }
      for (const [key, list] of buckets) out.push({ key, label: key, notes: list });
    } else {
      const order = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older', 'Undated'];
      const buckets = new Map<string, Note[]>();
      for (const n of rest) {
        const key = dateBucket(dateKey(n));
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key)!.push(n);
      }
      for (const key of order) {
        const list = buckets.get(key);
        if (list?.length) out.push({ key, label: key, notes: list });
      }
    }
    return out;
  }, [searched, sortBy, sortDir, filter, query]);

  const flat = useMemo(() => groups.flatMap(g => g.notes), [groups]);

  useEffect(() => {
    if (selectedId != null && flat.some(n => n.id === selectedId)) return;
    setSelectedId(flat.length ? flat[0].id : null);
  }, [flat, selectedId]);


  const openNote = useCallback((note: Note) => {
    setActiveNote(note.id);
    setSelectedId(note.id);
    useDockStore.getState().openNoteEditor(note.id, note.title);
  }, [setActiveNote]);

  const newBlank = useCallback(async (title = 'Untitled Note') => {
    const note = await createNote({ title, content: '' });
    if (note) openNote(note);
    setOpenMenu(null);
  }, [createNote, openNote]);

  const newJournal = useCallback(async () => {
    const note = await createJournalEntry();
    if (note) openNote(note);
    setOpenMenu(null);
  }, [createJournalEntry, openNote]);

  const newFromTemplate = useCallback(async (templateId: string) => {
    const note = await createFromTemplate(templateId);
    if (note) openNote(note);
    setOpenMenu(null);
  }, [createFromTemplate, openNote]);

  const confirmDelete = useCallback(async (note: Note) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete note',
      `"${note.title || 'Untitled Note'}" will be permanently deleted. This cannot be undone.`,
      'Delete',
    );
    if (ok) await deleteNote(note.id);
  }, [deleteNote]);

  const renameNote = useCallback(async (note: Note) => {
    const next = await window.spalestudio.showInputDialog('Rename note', 'Enter a new title', note.title);
    if (next && next.trim() && next.trim() !== note.title) {
      await updateNote(note.id, { title: next.trim() });
    }
  }, [updateNote]);

  const duplicate = useCallback(async (note: Note) => {
    const copy = await duplicateNote(note.id);
    if (copy) setSelectedId(copy.id);
  }, [duplicateNote]);

  const moveToNotebook = useCallback(async (note: Note, notebookId: number | null) => {
    await updateNote(note.id, { notebookId });
  }, [updateNote]);

  const addNotebook = useCallback(async () => {
    const name = (newNotebook || '').trim();
    if (!name) { setNewNotebook(null); return; }
    await createNotebook(name);
    setNewNotebook(null);
  }, [newNotebook, createNotebook]);

  const renameNotebook = useCallback(async (id: number, current: string) => {
    const next = await window.spalestudio.showInputDialog('Rename notebook', 'Enter a new name', current);
    if (next && next.trim() && next.trim() !== current) await updateNotebook(id, next.trim());
  }, [updateNotebook]);

  const removeNotebook = useCallback(async (id: number, name: string) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete notebook',
      `Delete the notebook "${name}"? Notes inside it are kept and become unfiled.`,
      'Delete',
    );
    if (!ok) return;
    if (filter === `notebook:${id}`) setFilter('all');
    await deleteNotebook(id);
  }, [deleteNotebook, filter, setFilter]);

  const selectFilter = useCallback((next: string) => {
    setFilter(filter === next && next !== 'all' ? 'all' : next);
  }, [filter, setFilter]);


  const move = useCallback((delta: number) => {
    if (!flat.length) return;
    const idx = flat.findIndex(n => n.id === selectedId);
    const next = idx < 0 ? 0 : Math.min(flat.length - 1, Math.max(0, idx + delta));
    const target = flat[next];
    setSelectedId(target.id);
    rowRefs.current.get(target.id)?.scrollIntoView({ block: 'nearest' });
  }, [flat, selectedId]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
    const selected = flat.find(n => n.id === selectedId) || null;
    const mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Escape') {
      if (ctx) { setCtx(null); return; }
      if (openMenu) { setOpenMenu(null); return; }
      if (showKeys) { setShowKeys(false); return; }
      if (query) { setQuery(''); clearSearch(); return; }
      if (typing) { (target as HTMLInputElement).blur(); }
      return;
    }

    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      void (e.shiftKey ? newJournal() : newBlank());
      return;
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return; }
    if (e.key === 'Enter' && selected) {
      e.preventDefault();
      openNote(selected);
      return;
    }

    if (typing) return;

    if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); return; }
    if (e.key === '?') { e.preventDefault(); setShowKeys(v => !v); return; }
    if (!selected) return;
    if (e.key === 'Delete') { e.preventDefault(); void confirmDelete(selected); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); void duplicate(selected); return; }
    if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); void togglePin(selected.id); return; }
    if (e.key === 'F2') { e.preventDefault(); void renameNote(selected); }
  }, [flat, selectedId, ctx, openMenu, showKeys, query, clearSearch, newJournal, newBlank,
      move, openNote, confirmDelete, duplicate, togglePin, renameNote]);

  useEffect(() => {
    if (!openMenu && !ctx) return;
    const close = () => { setOpenMenu(null); setCtx(null); };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
    };
  }, [openMenu, ctx]);


  const filterLabel = useMemo(() => {
    if (filter === 'all') return 'All notes';
    if (filter === 'pinned') return 'Pinned';
    if (filter === 'journal') return 'Journal';
    if (filter === 'untagged') return 'Untagged';
    if (filter.startsWith('notebook:')) {
      const id = Number.parseInt(filter.slice(9), 10);
      return notebooks.find(nb => nb.id === id)?.name || 'Notebook';
    }
    if (filter.startsWith('tag:')) return `#${filter.slice(4)}`;
    return filter;
  }, [filter, notebooks]);

  const sortLabels: Record<NoteSortBy, string> = {
    pinned: 'Pinned first',
    updated: 'Last updated',
    created: 'Date created',
    alpha: 'Title',
  };

  const isFirstRun = isLoaded && notes.length === 0;

  return (
    <div className="ntb-root" ref={rootRef} onKeyDown={onKeyDown} tabIndex={-1}>
      <header className="ntb-head">
        <button
          className="ntb-icon"
          onClick={() => setRailOpen(v => !v)}
          title={railOpen ? 'Hide sidebar' : 'Show sidebar'}
          aria-label={railOpen ? 'Hide sidebar' : 'Show sidebar'}
        >
          {railOpen ? <PanelLeftClose size={15} /> : <PanelLeft size={15} />}
        </button>

        <div className="ntb-head-title">
          <h2>Notes</h2>
          <span className="ntb-count">{searched.length}{searched.length !== notes.length ? ` / ${notes.length}` : ''}</span>
        </div>

        <div className="ntb-head-actions" onMouseDown={e => e.stopPropagation()}>
          <button
            className="ntb-icon"
            onClick={() => setViewMode(viewMode === 'list' ? 'grid' : 'list')}
            title={viewMode === 'list' ? 'Grid view' : 'List view'}
            aria-label="Toggle view mode"
          >
            {viewMode === 'list' ? <LayoutGrid size={15} /> : <Rows3 size={15} />}
          </button>
          <button
            className="ntb-icon"
            onClick={() => setDensity(density === 'cozy' ? 'compact' : 'cozy')}
            title={density === 'cozy' ? 'Compact rows' : 'Cozy rows'}
            aria-label="Toggle density"
          >
            <Rows3 size={15} />
          </button>

          <div className="ntb-pop-host">
            <button
              className="ntb-icon"
              onClick={() => setOpenMenu(openMenu === 'sort' ? null : 'sort')}
              title="Sort"
              aria-label="Sort notes"
            >
              {sortDir === 'desc' ? <ArrowDown size={15} /> : <ArrowUp size={15} />}
            </button>
            {openMenu === 'sort' && (
              <div className="ntb-pop ntb-pop--right">
                <div className="ntb-pop-label">Sort by</div>
                {(['pinned', 'updated', 'created', 'alpha'] as const).map(s => (
                  <button key={s} className="ntb-pop-item" onClick={() => { setSortBy(s); setOpenMenu(null); }}>
                    <span className="ntb-pop-check">{sortBy === s ? <Check size={13} /> : null}</span>
                    {sortLabels[s]}
                  </button>
                ))}
                <div className="ntb-pop-sep" />
                <button className="ntb-pop-item" onClick={() => { setSortDir(sortDir === 'desc' ? 'asc' : 'desc'); setOpenMenu(null); }}>
                  <span className="ntb-pop-check">{sortDir === 'desc' ? <ArrowDown size={13} /> : <ArrowUp size={13} />}</span>
                  {sortBy === 'alpha'
                    ? (sortDir === 'desc' ? 'A → Z' : 'Z → A')
                    : (sortDir === 'desc' ? 'Newest first' : 'Oldest first')}
                </button>
              </div>
            )}
          </div>

          <button className="ntb-icon" onClick={() => setShowKeys(true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
            <Keyboard size={15} />
          </button>

          <div className="ntb-pop-host">
            <button className="ntb-new" onClick={() => setOpenMenu(openMenu === 'new' ? null : 'new')} title="New note (Ctrl+N)">
              <Plus size={14} /> New <ChevronDown size={12} />
            </button>
            {openMenu === 'new' && (
              <div className="ntb-pop ntb-pop--right">
                <button className="ntb-pop-item" onClick={() => void newBlank()}>
                  <StickyNote size={13} /> Blank note
                  <kbd className="ntb-kbd">Ctrl N</kbd>
                </button>
                <button className="ntb-pop-item" onClick={() => void newJournal()}>
                  <Calendar size={13} /> Today&apos;s journal
                  <kbd className="ntb-kbd">Ctrl ⇧ N</kbd>
                </button>
                <div className="ntb-pop-sep" />
                <div className="ntb-pop-label">From template</div>
                {NOTE_TEMPLATES.map(t => (
                  <button key={t.id} className="ntb-pop-item" onClick={() => void newFromTemplate(t.id)}>
                    <TemplateMark mark={t.icon} className="ntb-tplmark" /> {t.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="ntb-searchbar">
        <div className="ntb-search-field">
          <Search size={13} className="ntb-search-icon" />
          <input
            ref={searchRef}
            className="ntb-search-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search title, body and tags…"
            aria-label="Search notes"
            spellCheck={false}
          />
          {query
            ? (
              <button className="ntb-search-clear" onClick={() => { setQuery(''); clearSearch(); }} title="Clear (Esc)" aria-label="Clear search">
                <X size={12} />
              </button>
            )
            : <kbd className="ntb-kbd ntb-kbd--ghost">/</kbd>}
        </div>
      </div>

      <div className="ntb-body">
        {railOpen && (
          <nav className="ntb-rail" aria-label="Note filters">
            <div className="ntb-rail-group">
              <RailItem icon={<BookOpen size={13} />} label="All notes" count={counts.all} active={filter === 'all'} onClick={() => setFilter('all')} />
              <RailItem icon={<Pin size={13} />} label="Pinned" count={counts.pinned} active={filter === 'pinned'} onClick={() => selectFilter('pinned')} />
              <RailItem icon={<Calendar size={13} />} label="Journal" count={counts.journal} active={filter === 'journal'} onClick={() => selectFilter('journal')} />
              <RailItem icon={<Inbox size={13} />} label="Untagged" count={counts.untagged} active={filter === 'untagged'} onClick={() => selectFilter('untagged')} />
            </div>

            <div className="ntb-rail-group">
              <div className="ntb-rail-head">
                <span>Notebooks</span>
                <button className="ntb-rail-add" onClick={() => setNewNotebook('')} title="New notebook" aria-label="New notebook">
                  <FolderPlus size={12} />
                </button>
              </div>
              {notebooks.map(nb => (
                <div key={nb.id} className="ntb-rail-row">
                  <RailItem
                    icon={<TemplateMark mark={nb.icon || 'notebook'} className="ntb-tplmark" />}
                    label={nb.name}
                    count={notebookCounts.get(nb.id) || 0}
                    active={filter === `notebook:${nb.id}`}
                    onClick={() => selectFilter(`notebook:${nb.id}`)}
                  />
                  <div className="ntb-rail-row-actions">
                    <button className="ntb-mini" onClick={() => void renameNotebook(nb.id, nb.name)} title="Rename notebook" aria-label="Rename notebook">
                      <Pencil size={11} />
                    </button>
                    <button className="ntb-mini ntb-mini--danger" onClick={() => void removeNotebook(nb.id, nb.name)} title="Delete notebook" aria-label="Delete notebook">
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
              {newNotebook !== null && (
                <input
                  className="ntb-rail-input"
                  value={newNotebook}
                  autoFocus
                  placeholder="Notebook name…"
                  onChange={e => setNewNotebook(e.target.value)}
                  onBlur={() => void addNotebook()}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') { e.preventDefault(); void addNotebook(); }
                    if (e.key === 'Escape') { e.preventDefault(); setNewNotebook(null); }
                  }}
                />
              )}
              {notebooks.length === 0 && newNotebook === null && (
                <button className="ntb-rail-empty" onClick={() => setNewNotebook('')}>
                  <FolderPlus size={12} /> Create a notebook
                </button>
              )}
            </div>

            <div className="ntb-rail-group">
              <div className="ntb-rail-head"><span>Categories</span></div>
              {NOTE_CATEGORIES.filter(c => (categoryCounts.get(c) || 0) > 0).map(cat => (
                <RailItem
                  key={cat}
                  icon={<FileText size={13} />}
                  label={cat}
                  count={categoryCounts.get(cat) || 0}
                  active={filter === cat}
                  onClick={() => selectFilter(cat)}
                />
              ))}
            </div>

            {tagIndex.length > 0 && (
              <div className="ntb-rail-group">
                <div className="ntb-rail-head"><span>Tags</span></div>
                <div className="ntb-tagcloud">
                  {tagIndex.map(([tag, n]) => (
                    <button
                      key={tag}
                      className={`ntb-tagchip${filter === `tag:${tag}` ? ' is-active' : ''}`}
                      onClick={() => selectFilter(`tag:${tag}`)}
                      title={`${n} note${n === 1 ? '' : 's'} tagged ${tag}`}
                    >
                      <Hash size={10} />{tag}<span className="ntb-tagchip-n">{n}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </nav>
        )}

        <main className="ntb-main">
          {filter !== 'all' && (
            <div className="ntb-scope">
              <span className="ntb-scope-label">{filterLabel}</span>
              <button className="ntb-scope-clear" onClick={() => setFilter('all')} title="Clear filter">
                <X size={11} /> Clear
              </button>
            </div>
          )}

          <div className={`ntb-list ntb-list--${viewMode} ntb-list--${density}`} role="list">
            {isFirstRun && <FirstRun onBlank={() => void newBlank()} onJournal={() => void newJournal()} onTemplate={id => void newFromTemplate(id)} />}

            {!isFirstRun && flat.length === 0 && (
              <div className="ntb-empty">
                <Search size={22} className="ntb-empty-icon" />
                <p className="ntb-empty-title">
                  {query ? <>No notes match &ldquo;{query}&rdquo;</> : <>Nothing in {filterLabel}</>}
                </p>
                <div className="ntb-empty-actions">
                  {query && (
                    <button className="ntb-empty-btn ntb-empty-btn--primary" onClick={() => void newBlank(query.trim())}>
                      <Plus size={13} /> Create &ldquo;{query.trim()}&rdquo;
                    </button>
                  )}
                  {filter !== 'all' && (
                    <button className="ntb-empty-btn" onClick={() => setFilter('all')}>Show all notes</button>
                  )}
                  {query && (
                    <button className="ntb-empty-btn" onClick={() => { setQuery(''); clearSearch(); }}>Clear search</button>
                  )}
                </div>
              </div>
            )}

            {groups.map(group => (
              <section key={group.key} className="ntb-group">
                <div className="ntb-group-head">
                  {group.key === 'pinned' ? <Pin size={11} /> : null}
                  <span>{group.label}</span>
                  <span className="ntb-group-n">{group.notes.length}</span>
                </div>
                <div className={viewMode === 'grid' ? 'ntb-grid' : 'ntb-rows'}>
                  {group.notes.map(note => (
                    <NoteRow
                      key={note.id}
                      note={note}
                      query={query}
                      density={density}
                      viewMode={viewMode}
                      isOpen={note.id === activeNoteId}
                      isSelected={note.id === selectedId}
                      registerRef={el => {
                        if (el) rowRefs.current.set(note.id, el);
                        else rowRefs.current.delete(note.id);
                      }}
                      onOpen={() => openNote(note)}
                      onSelect={() => setSelectedId(note.id)}
                      onPin={() => void togglePin(note.id)}
                      onContext={(x, y) => { setSelectedId(note.id); setCtx({ note, x, y }); }}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </main>
      </div>

      {ctx && (
        <div
          className="ntb-ctx"
          style={{
            left: Math.min(ctx.x, Math.max(8, window.innerWidth - 226)),
            top: Math.min(ctx.y, Math.max(8, window.innerHeight - 340)),
          }}
          onMouseDown={e => e.stopPropagation()}
        >
          <button className="ntb-pop-item" onClick={() => { openNote(ctx.note); setCtx(null); }}>
            <BookOpen size={13} /> Open
          </button>
          <button className="ntb-pop-item" onClick={() => { void renameNote(ctx.note); setCtx(null); }}>
            <Pencil size={13} /> Rename<kbd className="ntb-kbd">F2</kbd>
          </button>
          <button className="ntb-pop-item" onClick={() => { void togglePin(ctx.note.id); setCtx(null); }}>
            {ctx.note.isPinned ? <PinOff size={13} /> : <Pin size={13} />} {ctx.note.isPinned ? 'Unpin' : 'Pin'}
            <kbd className="ntb-kbd">Ctrl P</kbd>
          </button>
          <button className="ntb-pop-item" onClick={() => { void duplicate(ctx.note); setCtx(null); }}>
            <Copy size={13} /> Duplicate<kbd className="ntb-kbd">Ctrl D</kbd>
          </button>
          <div className="ntb-pop-sep" />
          <div className="ntb-pop-label">Move to notebook</div>
          <button className="ntb-pop-item" onClick={() => { void moveToNotebook(ctx.note, null); setCtx(null); }}>
            <span className="ntb-pop-check">{ctx.note.notebookId == null ? <Check size={13} /> : null}</span> Unfiled
          </button>
          {notebooks.map(nb => (
            <button key={nb.id} className="ntb-pop-item" onClick={() => { void moveToNotebook(ctx.note, nb.id); setCtx(null); }}>
              <span className="ntb-pop-check">{ctx.note.notebookId === nb.id ? <Check size={13} /> : null}</span>
              <TemplateMark mark={nb.icon || 'notebook'} className="ntb-tplmark" /> {nb.name}
            </button>
          ))}
          <div className="ntb-pop-sep" />
          <button className="ntb-pop-item ntb-pop-item--danger" onClick={() => { void confirmDelete(ctx.note); setCtx(null); }}>
            <Trash2 size={13} /> Delete<kbd className="ntb-kbd">Del</kbd>
          </button>
        </div>
      )}

      {showKeys && (
        <div className="ntb-sheet-scrim" onMouseDown={() => setShowKeys(false)}>
          <div className="ntb-sheet" onMouseDown={e => e.stopPropagation()}>
            <div className="ntb-sheet-head">
              <Keyboard size={14} /> <strong>Keyboard</strong>
              <button className="ntb-icon" onClick={() => setShowKeys(false)} aria-label="Close"><X size={14} /></button>
            </div>
            <dl className="ntb-sheet-list">
              {([
                ['Ctrl N', 'New blank note'],
                ['Ctrl ⇧ N', 'Today’s journal entry'],
                ['Ctrl F  /  /', 'Focus search'],
                ['↑ ↓', 'Move through notes'],
                ['Enter', 'Open selected note'],
                ['F2', 'Rename selected note'],
                ['Ctrl P', 'Pin or unpin selected'],
                ['Ctrl D', 'Duplicate selected'],
                ['Del', 'Delete selected'],
                ['Esc', 'Clear search / close'],
                ['?', 'This sheet'],
              ] as const).map(([k, label]) => (
                <div key={k} className="ntb-sheet-row">
                  <dt><kbd className="ntb-kbd">{k}</kbd></dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
};


const RailItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}> = ({ icon, label, count, active, onClick }) => (
  <button className={`ntb-rail-item${active ? ' is-active' : ''}`} onClick={onClick} title={label}>
    <span className="ntb-rail-icon">{icon}</span>
    <span className="ntb-rail-label">{label}</span>
    <span className="ntb-rail-count">{count}</span>
  </button>
);


const NoteRow: React.FC<{
  note: Note;
  query: string;
  density: Density;
  viewMode: 'list' | 'grid';
  isOpen: boolean;
  isSelected: boolean;
  registerRef: (el: HTMLDivElement | null) => void;
  onOpen: () => void;
  onSelect: () => void;
  onPin: () => void;
  onContext: (x: number, y: number) => void;
}> = ({ note, query, density, viewMode, isOpen, isSelected, registerRef, onOpen, onSelect, onPin, onContext }) => {
  const tags = useMemo(() => parseTags(note.tags), [note.tags]);
  const preview = useMemo(() => previewOf(note.content), [note.content]);
  const showPreview = viewMode === 'grid' || density === 'cozy';

  return (
    <div
      ref={registerRef}
      role="listitem"
      tabIndex={0}
      className={[
        'ntb-card',
        `ntb-card--${viewMode}`,
        isOpen ? 'is-open' : '',
        isSelected ? 'is-selected' : '',
      ].filter(Boolean).join(' ')}
      onClick={onOpen}
      onFocus={onSelect}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
      }}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onContext(e.clientX, e.clientY); }}
    >
      <div className="ntb-card-top">
        {note.isJournal ? <Calendar size={11} className="ntb-card-kind" /> : null}
        <span className="ntb-card-title"><Highlight text={note.title || 'Untitled Note'} query={query} /></span>
        <button
          className={`ntb-pin${note.isPinned ? ' is-on' : ''}`}
          onClick={e => { e.stopPropagation(); onPin(); }}
          title={note.isPinned ? 'Unpin' : 'Pin'}
          aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
        >
          <Pin size={12} />
        </button>
        <button
          className="ntb-more"
          onClick={e => {
            e.stopPropagation();
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onContext(r.right - 4, r.bottom + 4);
          }}
          title="More actions"
          aria-label="More actions"
        >
          <MoreHorizontal size={13} />
        </button>
      </div>

      {showPreview && preview && <p className="ntb-card-preview"><Highlight text={preview.slice(0, 180)} query={query} /></p>}

      <div className="ntb-card-meta">
        <time className="ntb-card-time" dateTime={note.updatedAt}>{relativeTime(note.updatedAt)}</time>
        {note.category && note.category !== 'General' && <span className="ntb-card-cat">{note.category}</span>}
        {tags.slice(0, viewMode === 'grid' ? 2 : 3).map(t => (
          <span key={t} className="ntb-card-tag">#{t}</span>
        ))}
        {tags.length > (viewMode === 'grid' ? 2 : 3) && <span className="ntb-card-tag">+{tags.length - (viewMode === 'grid' ? 2 : 3)}</span>}
        <span className="ntb-card-words">{note.wordCount}w</span>
      </div>
    </div>
  );
};


const FirstRun: React.FC<{
  onBlank: () => void;
  onJournal: () => void;
  onTemplate: (id: string) => void;
}> = ({ onBlank, onJournal, onTemplate }) => (
  <div className="ntb-firstrun">
    <div className="ntb-firstrun-mark"><Sparkles size={20} /></div>
    <h3>Write your first note</h3>
    <p>Start blank, open today&apos;s journal, or begin from a template. Everything stays local.</p>
    <div className="ntb-firstrun-primary">
      <button className="ntb-empty-btn ntb-empty-btn--primary" onClick={onBlank}>
        <StickyNote size={14} /> Blank note
      </button>
      <button className="ntb-empty-btn" onClick={onJournal}>
        <Calendar size={14} /> Today&apos;s journal
      </button>
    </div>
    <div className="ntb-firstrun-label">Templates</div>
    <div className="ntb-firstrun-grid">
      {NOTE_TEMPLATES.map(t => (
        <button key={t.id} className="ntb-tmpl" onClick={() => onTemplate(t.id)}>
          <TemplateMark mark={t.icon} className="ntb-tplmark" />
          <span className="ntb-tmpl-name">{t.name}</span>
          <span className="ntb-tmpl-cat">{t.category}</span>
        </button>
      ))}
    </div>
    <div className="ntb-firstrun-hint">
      <BookMarked size={11} /> Press <kbd className="ntb-kbd">?</kbd> for keyboard shortcuts
      <Lightbulb size={11} />
    </div>
  </div>
);


const STYLE_ID = 'spale-notes-browser-styles';

const stylesheet = `
.ntb-root {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-base);
  overflow: hidden;
}
.ntb-root :focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
  box-shadow: 0 0 0 2px var(--bg-active);
}
.ntb-root ::-webkit-scrollbar { width: 9px; height: 9px; }
.ntb-root ::-webkit-scrollbar-track { background: var(--scrollbar-track); }
.ntb-root ::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: var(--radius-full); }
.ntb-root ::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }

.ntb-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
}
.ntb-head-title { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; margin-right: auto; }
.ntb-head-title h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  white-space: nowrap;
}
.ntb-count { font-family: var(--font-mono); font-size: var(--text-2xs); color: var(--text-quaternary); }
.ntb-head-actions { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }

.ntb-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-icon:hover { background: var(--bg-hover); color: var(--text-primary); }
.ntb-icon:active { background: var(--bg-press); }

.ntb-new {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 26px;
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: var(--text-on-accent);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease-soft);
}
.ntb-new:hover { background: var(--accent-hover); }

.ntb-pop-host { position: relative; }
.ntb-pop {
  position: absolute;
  top: calc(100% + var(--space-1));
  min-width: 208px;
  max-height: min(52vh, 300px);
  overflow-y: auto;
  padding: var(--space-1);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
  box-shadow: var(--shadow-lg);
  z-index: var(--z-dropdown);
  animation: ntb-pop-in var(--dur-quick) var(--ease-out);
}
.ntb-pop--right { right: 0; }
@keyframes ntb-pop-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }

.ntb-pop-label {
  padding: var(--space-1) var(--space-2);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
}
.ntb-pop-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-pop-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.ntb-pop-item--danger { color: var(--danger); }
.ntb-pop-item--danger:hover { background: var(--danger-subtle); color: var(--danger); }
.ntb-pop-check { display: inline-flex; width: 14px; flex-shrink: 0; color: var(--text-accent); }
.ntb-pop-sep { height: 1px; margin: var(--space-1) var(--space-2); background: var(--border-secondary); }
.ntb-emoji { font-size: var(--text-sm); line-height: 1; }
.ntb-tplmark { flex-shrink: 0; color: var(--text-tertiary); }

.ntb-kbd {
  margin-left: auto;
  padding: 1px var(--space-1);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-quaternary);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  white-space: nowrap;
}
.ntb-kbd--ghost { margin-left: 0; background: none; }

.ntb-searchbar { flex-shrink: 0; padding: var(--space-2) var(--space-3); }
.ntb-search-field {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: 0 var(--space-2);
  height: 30px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-input);
  transition: border-color var(--dur-fast) var(--ease-soft), box-shadow var(--dur-fast) var(--ease-soft);
}
.ntb-search-field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.ntb-search-icon { color: var(--text-quaternary); flex-shrink: 0; }
.ntb-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: none;
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  outline: 2px solid transparent;
}
.ntb-search-input::placeholder { color: var(--text-quaternary); }
.ntb-search-input:focus-visible { box-shadow: none; }
.ntb-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-search-clear:hover { background: var(--bg-hover); color: var(--text-primary); }

.ntb-body { display: flex; flex: 1; min-height: 0; min-width: 0; }

.ntb-rail {
  width: 178px;
  flex-shrink: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 var(--space-2) var(--space-4);
  border-right: 1px solid var(--border-secondary);
  background: var(--bg-secondary);
}
.ntb-rail-group { padding-top: var(--space-3); }
.ntb-rail-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2) var(--space-1);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
}
.ntb-rail-head span:first-child { margin-right: auto; }
.ntb-rail-add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-rail-add:hover { background: var(--bg-hover); color: var(--text-accent); }

.ntb-rail-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-rail-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.ntb-rail-item.is-active { background: var(--bg-active); color: var(--text-primary); }
.ntb-rail-icon { display: inline-flex; flex-shrink: 0; color: var(--text-quaternary); }
.ntb-rail-item.is-active .ntb-rail-icon { color: var(--text-accent); }
.ntb-rail-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ntb-rail-count { font-family: var(--font-mono); font-size: var(--text-2xs); color: var(--text-quaternary); flex-shrink: 0; }

.ntb-rail-row { position: relative; display: flex; align-items: center; }
.ntb-rail-row-actions {
  position: absolute;
  right: var(--space-1);
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-soft);
}
.ntb-rail-row:hover .ntb-rail-row-actions,
.ntb-rail-row:focus-within .ntb-rail-row-actions { opacity: 1; }
.ntb-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-mini:hover { background: var(--bg-press); color: var(--text-primary); }
.ntb-mini--danger:hover { background: var(--danger-subtle); color: var(--danger); }

.ntb-rail-input {
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  outline: 2px solid transparent;
}
.ntb-rail-input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.ntb-rail-empty {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px dashed var(--border-primary);
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-quaternary);
  font-family: var(--font-sans);
  font-size: var(--text-xs);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-rail-empty:hover { border-color: var(--border-strong); color: var(--text-secondary); }

.ntb-tagcloud { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: 0 var(--space-1); }
.ntb-tagchip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  padding: 1px var(--space-1);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  cursor: pointer;
  overflow: hidden;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.ntb-tagchip:hover { background: var(--bg-hover); color: var(--text-primary); }
.ntb-tagchip.is-active { background: var(--bg-active); border-color: var(--accent-muted); color: var(--text-primary); }
.ntb-tagchip-n { font-family: var(--font-mono); color: var(--text-quaternary); }

.ntb-main { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }

.ntb-scope {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  padding: var(--space-1) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
}
.ntb-scope-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  color: var(--text-secondary);
}
.ntb-scope-clear {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  padding: 1px var(--space-1);
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-scope-clear:hover { background: var(--bg-hover); color: var(--text-primary); }

.ntb-list {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 var(--space-2) var(--space-6);
}

.ntb-group { padding-top: var(--space-2); }
.ntb-group-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  padding: var(--space-1) var(--space-2);
  background: var(--bg-primary);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
}
.ntb-group-head svg { color: var(--text-accent); }
.ntb-group-n { font-family: var(--font-mono); letter-spacing: var(--track-normal); }

.ntb-rows { display: flex; flex-direction: column; gap: 1px; }
.ntb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: var(--space-2); padding: var(--space-1) var(--space-1) 0; }

.ntb-card {
  position: relative;
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.ntb-card:hover { background: var(--bg-hover); }
.ntb-card.is-selected { background: var(--bg-hover); border-color: var(--border-primary); }
.ntb-card.is-open { background: var(--bg-active); border-color: var(--accent-muted); }
.ntb-card--grid {
  border-color: var(--border-secondary);
  background: var(--bg-surface);
  min-height: 92px;
}
.ntb-list--compact .ntb-card { padding: var(--space-1) var(--space-2); }

.ntb-card-top { display: flex; align-items: center; gap: var(--space-1); min-width: 0; }
.ntb-card-kind { color: var(--text-quaternary); flex-shrink: 0; }
.ntb-card-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--text-primary);
  letter-spacing: var(--track-snug);
}
.ntb-mark { background: var(--bg-active); color: var(--text-primary); border-radius: var(--radius-xs); padding: 0 1px; }

.ntb-pin, .ntb-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-soft), background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ntb-card:hover .ntb-pin,
.ntb-card:hover .ntb-more,
.ntb-card:focus-within .ntb-pin,
.ntb-card:focus-within .ntb-more { opacity: 1; }
.ntb-pin.is-on { opacity: 1; color: var(--text-accent); }
.ntb-pin:hover, .ntb-more:hover { background: var(--bg-press); color: var(--text-primary); }
.ntb-pin.is-on:hover { color: var(--text-accent); }

.ntb-card-preview {
  margin: var(--space-1) 0 0;
  font-size: var(--text-xs);
  line-height: var(--leading-snug);
  color: var(--text-tertiary);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.ntb-card--grid .ntb-card-preview { -webkit-line-clamp: 3; }

.ntb-card-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  margin-top: var(--space-1);
  overflow: hidden;
}
.ntb-card-time { font-family: var(--font-mono); font-size: var(--text-2xs); color: var(--text-quaternary); flex-shrink: 0; }
.ntb-card-cat {
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  font-size: var(--text-2xs);
  white-space: nowrap;
}
.ntb-card-tag { font-size: var(--text-2xs); color: var(--text-quaternary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ntb-card-words { margin-left: auto; font-family: var(--font-mono); font-size: var(--text-2xs); color: var(--text-quaternary); flex-shrink: 0; }

.ntb-ctx {
  position: fixed;
  min-width: 210px;
  max-height: 70vh;
  overflow-y: auto;
  padding: var(--space-1);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
  box-shadow: var(--shadow-lg);
  z-index: var(--z-overlay);
  animation: ntb-pop-in var(--dur-quick) var(--ease-out);
}

.ntb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-10) var(--space-4);
  text-align: center;
}
.ntb-empty-icon { color: var(--text-disabled); }
.ntb-empty-title { margin: 0; font-size: var(--text-base); color: var(--text-secondary); }
.ntb-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); }
.ntb-empty-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.ntb-empty-btn:hover { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-strong); }
.ntb-empty-btn--primary { background: var(--accent); border-color: var(--accent); color: var(--text-on-accent); font-weight: var(--weight-semibold); }
.ntb-empty-btn--primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--text-on-accent); }

.ntb-firstrun {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-8) var(--space-4) var(--space-6);
  text-align: center;
}
.ntb-firstrun-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--accent-muted);
  border-radius: var(--radius-lg);
  background: var(--bg-active);
  color: var(--text-accent);
}
.ntb-firstrun h3 {
  margin: var(--space-1) 0 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  color: var(--text-primary);
}
.ntb-firstrun p { margin: 0; max-width: 38ch; font-size: var(--text-sm); line-height: var(--leading-normal); color: var(--text-tertiary); }
.ntb-firstrun-primary { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); margin-top: var(--space-2); }
.ntb-firstrun-label {
  margin-top: var(--space-4);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
}
.ntb-firstrun-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));
  gap: var(--space-2);
  width: 100%;
  max-width: 480px;
}
.ntb-tmpl {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.ntb-tmpl:hover { background: var(--bg-hover); border-color: var(--border-strong); }
.ntb-tmpl-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary); }
.ntb-tmpl-cat { font-size: var(--text-2xs); color: var(--text-quaternary); flex-shrink: 0; }
.ntb-firstrun-hint {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-4);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
}

.ntb-sheet-scrim {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  background: var(--bg-overlay);
  z-index: var(--z-modal);
  animation: ntb-fade-in var(--dur-quick) var(--ease-out);
}
@keyframes ntb-fade-in { from { opacity: 0; } to { opacity: 1; } }
.ntb-sheet {
  width: 100%;
  max-width: 340px;
  max-height: 100%;
  overflow-y: auto;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg);
  background: var(--bg-raised);
  box-shadow: var(--shadow-xl);
}
.ntb-sheet-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
  color: var(--text-secondary);
  font-size: var(--text-sm);
}
.ntb-sheet-head strong { margin-right: auto; color: var(--text-primary); font-weight: var(--weight-semibold); }
.ntb-sheet-list { margin: 0; padding: var(--space-2); }
.ntb-sheet-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-1) var(--space-1); }
.ntb-sheet-row dt { flex-shrink: 0; min-width: 88px; }
.ntb-sheet-row dt .ntb-kbd { margin-left: 0; }
.ntb-sheet-row dd { margin: 0; font-size: var(--text-sm); color: var(--text-secondary); }
`;
