import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold, BookOpen, Calendar, Check, ChevronDown, Code, Code2, Columns2, Copy,
  Eye, Heading1, Heading2, Heading3, Italic, Keyboard, Link2, List, ListOrdered,
  Maximize2, Minimize2, Minus, Pencil, Pin, Plus, Quote, Sparkles, CheckSquare,
  Strikethrough, Table, Tag, Trash2, X,
} from 'lucide-react';
import { TemplateMark } from './TemplateMark';
import { useNotesStore, NOTE_CATEGORIES, NOTE_TEMPLATES } from '../../stores/notes-store';
import { useDockStore } from '../../stores/dock-store';
import { renderMarkdown } from '../../lib/sanitize-html';
import { registerAutomationNote, noteWrap, noteLinePrefix, noteInsert, type NoteEditorController, type NotePersist } from '../../lib/automation-note-controller';

interface NoteEditorPanelProps {
  noteId?: number;
}

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
type Mode = 'edit' | 'preview' | 'split';

import { draftDelay } from '../../../shared/draft-timing';

const AUTOSAVE_MS = 900;
const retainedAutomationNotes = new Map<number, {draft:{title:string;content:string;tags:string[];category:string;notebookId:number|null};baseline:unknown}>();

function parseTags(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}


export const NoteEditorPanel: React.FC<NoteEditorPanelProps> = ({ noteId }) => {
  const {
    notes, notebooks, activeNoteId, isLoaded, loadAll,
    updateNote, setActiveNote, createNote, deleteNote, duplicateNote, togglePin,
  } = useNotesStore();
  const resolvedId = noteId ?? activeNoteId ?? null;
  const note = useMemo(() => notes.find(n => n.id === resolvedId) || null, [notes, resolvedId]);
  const noteKey = note?.id ?? null;

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [category, setCategory] = useState('General');
  const [notebookId, setNotebookId] = useState<number | null>(null);

  const [status, setStatus] = useState<SaveStatus>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('edit');
  const [zen, setZen] = useState(false);
  const [menu, setMenu] = useState<'category' | 'notebook' | 'more' | 'template' | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [tagDraft, setTagDraft] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dirtyRef = useRef(false);
  const idRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const automationHolds = useRef(0);
  const automationPending = useRef(false);
  const [automationEpoch, setAutomationEpoch] = useState(0);
  const viewStateRef = useRef({ mode, zen });
  viewStateRef.current = { mode, zen };

  const draftRef = useRef({ title, content, tags, category, notebookId });
  const storedBaselineRef = useRef<unknown>(null);
  draftRef.current = { title, content, tags, category, notebookId };

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  useEffect(() => {
    const prevId = idRef.current;
    if (prevId != null && prevId !== noteKey && dirtyRef.current) {
      if(automationHolds.current||automationPending.current)retainedAutomationNotes.set(prevId,{draft:{...draftRef.current,tags:[...draftRef.current.tags]},baseline:storedBaselineRef.current});
      else void useNotesStore.getState().updateNote(prevId, draftRef.current);
    }
    idRef.current = noteKey;
    dirtyRef.current = false;

    const fresh = noteKey != null
      ? useNotesStore.getState().notes.find(n => n.id === noteKey) || null
      : null;
    storedBaselineRef.current=fresh?{...fresh}:null;
    draftRef.current = { title: fresh?.title ?? '', content: fresh?.content ?? '', tags: parseTags(fresh?.tags),
      category: fresh?.category ?? 'General', notebookId: fresh?.notebookId ?? null };
    setTitle(fresh?.title ?? '');
    setContent(fresh?.content ?? '');
    setTags(parseTags(fresh?.tags));
    setCategory(fresh?.category ?? 'General');
    setNotebookId(fresh?.notebookId ?? null);
    setStatus('idle');
    setLastSavedAt(null);
    setTagDraft(null);
    const retained=noteKey==null?undefined:retainedAutomationNotes.get(noteKey);
    automationPending.current=!!retained;
    if(retained){const saved=retained.draft;storedBaselineRef.current=retained.baseline;draftRef.current={...saved,tags:[...saved.tags]};setTitle(saved.title);setContent(saved.content);setTags([...saved.tags]);setCategory(saved.category);setNotebookId(saved.notebookId);dirtyRef.current=true;setStatus('dirty');}
  }, [noteKey]);

  useEffect(() => { if (!isLoaded) void loadAll(); }, [isLoaded, loadAll]);

  useEffect(() => () => {
    if (dirtyRef.current && idRef.current != null) {
      if(automationHolds.current||automationPending.current)retainedAutomationNotes.set(idRef.current,{draft:{...draftRef.current,tags:[...draftRef.current.tags]},baseline:storedBaselineRef.current});
      else void useNotesStore.getState().updateNote(idRef.current, draftRef.current);
    }
  }, []);

  useEffect(() => {
    if (resolvedId != null && resolvedId !== activeNoteId) setActiveNote(resolvedId);
  }, [resolvedId, activeNoteId, setActiveNote]);

  const commit = useCallback((reviewed = false,persist?:NotePersist): Promise<boolean> => {
    if((automationHolds.current||automationPending.current)&&!reviewed)return Promise.resolve(false);
    if (savePromiseRef.current) return savePromiseRef.current;
    if (idRef.current == null) return Promise.resolve(false);
    const savingId = idRef.current;
    const savedDraft = { ...draftRef.current, tags: [...draftRef.current.tags] };
    savingRef.current = true;
    setStatus('saving');
    const pending = (async () => {
    const ok = await (persist?persist(savingId,savedDraft,storedBaselineRef.current):updateNote(savingId, savedDraft));
    if (idRef.current !== savingId) return false;
    if (!ok) { setStatus('error'); return false; }
    storedBaselineRef.current=useNotesStore.getState().notes.find(note=>note.id===savingId)??storedBaselineRef.current;
    if (JSON.stringify(draftRef.current) !== JSON.stringify(savedDraft)) {
      dirtyRef.current = true; setStatus('dirty'); return false;
    }
    dirtyRef.current = false;
    automationPending.current = false;
    retainedAutomationNotes.delete(savingId);
    firstDirtyAtRef.current = 0;
    setLastSavedAt(Date.now());
    setStatus(s => (s === 'saving' ? 'saved' : s));
    return true;
    })().catch(() => { if (idRef.current === savingId) setStatus('error'); return false; })
      .finally(() => { savingRef.current = false; savePromiseRef.current = null; });
    savePromiseRef.current = pending;
    return pending;
  }, [updateNote]);

  const firstDirtyAtRef = useRef(0);

  const markDirty = useCallback(() => {
    if(!automationHolds.current)automationPending.current=false;
    if (!dirtyRef.current) firstDirtyAtRef.current = Date.now();
    dirtyRef.current = true;
    setStatus('dirty');
  }, []);

  useEffect(() => {
    if (status !== 'dirty' || idRef.current == null) return;
    const elapsed = firstDirtyAtRef.current ? Date.now() - firstDirtyAtRef.current : 0;
    const t = setTimeout(() => { if(!automationHolds.current&&!automationPending.current)void commit(); }, draftDelay(elapsed, AUTOSAVE_MS));
    return () => clearTimeout(t);
  }, [status, title, content, tags, category, notebookId, commit, automationEpoch]);


  const setContentValue = useCallback((next: string) => { draftRef.current.content = next; setContent(next); markDirty(); }, [markDirty]);
  const setTitleValue = useCallback((next: string) => { draftRef.current.title = next; setTitle(next); markDirty(); }, [markDirty]);

  const setTagsValue = useCallback((next: string[]) => { draftRef.current.tags = next; setTags(next); markDirty(); }, [markDirty]);
  const setCategoryValue = useCallback((next: string) => { draftRef.current.category = next; setCategory(next); markDirty(); setMenu(null); }, [markDirty]);
  const setNotebookValue = useCallback((next: number | null) => { draftRef.current.notebookId = next; setNotebookId(next); markDirty(); setMenu(null); }, [markDirty]);

  const addTag = useCallback(() => {
    const t = (tagDraft || '').trim().replace(/^#/, '');
    if (t && !tags.includes(t)) setTagsValue([...tags, t]);
    setTagDraft(null);
  }, [tagDraft, tags, setTagsValue]);


  const applyEdit = useCallback((next: string, selStart: number, selEnd = selStart) => {
    setContentValue(next);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(selStart, selEnd);
    });
  }, [setContentValue]);

  const wrap = useCallback((prefix: string, suffix = '', placeholder = '') => {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const next = noteWrap(ta.value, s, e, prefix, suffix, placeholder);
    applyEdit(next.content, next.start, next.end);
  }, [applyEdit]);

  const linePrefix = useCallback((marker: string, placeholder = '') => {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const next = noteLinePrefix(ta.value, s, e, marker, placeholder);
    applyEdit(next.content, next.start, next.end);
  }, [applyEdit]);

  const insertBlock = useCallback((text: string) => {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const next = noteInsert(ta.value, s, e, text);
    applyEdit(next.content, next.start, next.end);
  }, [applyEdit]);

  const automationControllerRef = useRef<NoteEditorController | null>(null);
  automationControllerRef.current = {
    read: () => {
      if (idRef.current == null) throw Error('The note editor is changing notes.');
      const ta = textareaRef.current;
      return { ...draftRef.current, id: idRef.current, dirty: dirtyRef.current, saving: savingRef.current,
        ...viewStateRef.current, start: ta?.selectionStart ?? 0, end: ta?.selectionEnd ?? 0 };
    },
    replace: (draft, start, end) => {
      if(automationHolds.current)automationPending.current=true;
      if (draft.title !== undefined) setTitleValue(draft.title);
      if (draft.tags !== undefined) setTagsValue([...draft.tags]);
      if (draft.category !== undefined) setCategoryValue(draft.category);
      if (draft.notebookId !== undefined) setNotebookValue(draft.notebookId);
      if (draft.content !== undefined) {
        setContentValue(draft.content);
        const ta = textareaRef.current;
        if (ta) {
          ta.value = draft.content;
          const from = Math.min(start ?? ta.selectionStart, draft.content.length);
          ta.setSelectionRange(from, Math.min(end ?? from, draft.content.length));
        }
      }
    },
    select: (start, end) => {
      const ta = textareaRef.current;
      if (!ta) throw Error('Selection requires edit or split view.');
      ta.setSelectionRange(start, end);
    },
    view: (nextMode, nextZen) => { viewStateRef.current = { mode: nextMode, zen: nextZen }; setMode(nextMode); setZen(nextZen); },
    save: persist => commit(true,persist),
    hold: () => {automationHolds.current++;let released=false;return()=>{if(released)return;released=true;automationHolds.current--;setAutomationEpoch(n=>n+1);};},
    stored:()=>storedBaselineRef.current,
  };
  useEffect(() => {
    if (noteKey == null) return;
    return registerAutomationNote(noteKey, {
      read: () => automationControllerRef.current!.read(),
      replace: (...args) => automationControllerRef.current!.replace(...args),
      select: (...args) => automationControllerRef.current!.select(...args),
      view: (...args) => automationControllerRef.current!.view(...args),
      save: persist => automationControllerRef.current!.save(persist),
      hold: () => automationControllerRef.current!.hold!(),
      stored:()=>automationControllerRef.current!.stored!(),
    });
  }, [noteKey]);

  const onEditorKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    const mod = e.ctrlKey || e.metaKey;

    if (mod && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') { e.preventDefault(); wrap('**', '**', 'bold'); return; }
      if (k === 'i') { e.preventDefault(); wrap('*', '*', 'italic'); return; }
      if (k === 'k') { e.preventDefault(); wrap('[', '](url)', 'link text'); return; }
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = ta;
      const value = ta.value;
      if (s === en && !e.shiftKey) { insertBlock('  '); return; }
      const from = value.lastIndexOf('\n', s - 1) + 1;
      const to = value.indexOf('\n', en) === -1 ? value.length : value.indexOf('\n', en);
      const block = value.slice(from, to);
      const shifted = e.shiftKey
        ? block.split('\n').map(l => l.replace(/^ {1,2}/, '')).join('\n')
        : block.split('\n').map(l => '  ' + l).join('\n');
      applyEdit(value.slice(0, from) + shifted + value.slice(to), from, from + shifted.length);
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey && !mod && ta.selectionStart === ta.selectionEnd) {
      const pos = ta.selectionStart;
      const lineStart = ta.value.lastIndexOf('\n', pos - 1) + 1;
      const line = ta.value.slice(lineStart, pos);
      const m = line.match(/^(\s*)((?:[-+*]\s\[[ xX]\]\s)|(?:[-+*]\s)|(?:(\d+)\.\s))/);
      if (!m) return;
      if (line.length === m[0].length) {
        e.preventDefault();
        applyEdit(ta.value.slice(0, lineStart) + m[1] + ta.value.slice(pos), lineStart + m[1].length);
        return;
      }
      e.preventDefault();
      let marker = m[2];
      if (m[3]) marker = `${Number(m[3]) + 1}. `;
      else marker = marker.replace(/\[[xX]\]/, '[ ]');
      insertBlock('\n' + m[1] + marker);
    }
  }, [wrap, insertBlock, applyEdit]);


  const doDelete = useCallback(async () => {
    if (!note) return;
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete note',
      `"${note.title || 'Untitled Note'}" will be permanently deleted. This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    dirtyRef.current = false;
    await deleteNote(note.id);
  }, [note, deleteNote]);

  const doDuplicate = useCallback(async () => {
    if (!note) return;
    if (dirtyRef.current) await commit();
    const copy = await duplicateNote(note.id);
    if (copy) useDockStore.getState().openNoteEditor(copy.id, copy.title);
  }, [note, commit, duplicateNote]);

  const copyMarkdown = useCallback(async () => {
    try { await navigator.clipboard.writeText(`# ${title}\n\n${content}`); } catch { }
    setMenu(null);
  }, [title, content]);

  const applyTemplate = useCallback((templateId: string) => {
    const tpl = NOTE_TEMPLATES.find(t => t.id === templateId);
    if (!tpl) return;
    const body = content.trim() ? `${content.replace(/\s+$/, '')}\n\n${tpl.content}` : tpl.content;
    setContentValue(body);
    if (!content.trim()) { setCategory(tpl.category); }
    setMenu(null);
  }, [content, setContentValue]);


  const onRootKeyDown = useCallback((e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (menu) { setMenu(null); return; }
      if (showKeys) { setShowKeys(false); return; }
      if (zen) { setZen(false); return; }
      return;
    }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void commit(true); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); setZen(v => !v); return; }
    if (mod && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      setMode(m => (m === 'edit' ? 'preview' : m === 'preview' ? 'split' : 'edit'));
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); if (note) void togglePin(note.id); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); void doDuplicate(); }
  }, [menu, showKeys, zen, commit, note, togglePin, doDuplicate]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);


  const previewHtml = useMemo(() => renderMarkdown(content), [content]);

  const stats = useMemo(() => {
    const words = countWords(content);
    return {
      words,
      chars: content.length,
      lines: content ? content.split('\n').length : 0,
      minutes: Math.max(1, Math.round(words / 220)),
    };
  }, [content]);

  const notebookName = notebookId == null
    ? 'Unfiled'
    : notebooks.find(nb => nb.id === notebookId)?.name || 'Unfiled';


  if (!note) {
    return (
      <div className="ned-root">
        <div className="ned-blank">
          <div className="ned-blank-mark"><BookOpen size={20} /></div>
          <h3>Nothing open yet</h3>
          <p>Pick a note from the browser, or start a new one right here.</p>
          <div className="ned-blank-actions">
            <button
              className="ned-btn ned-btn--primary"
              onClick={async () => {
                const created = await createNote({ title: 'Untitled Note', content: '' });
                if (created) useDockStore.getState().openNoteEditor(created.id, created.title);
              }}
            >
              <Plus size={14} /> New note
            </button>
            <button className="ned-btn" onClick={() => useDockStore.getState().toggleNotesBrowser()}>
              <BookOpen size={14} /> Browse notes
            </button>
          </div>
        </div>
      </div>
    );
  }

  const showChrome = !zen;

  return (
    <div className={`ned-root${zen ? ' is-zen' : ''}`} onKeyDown={onRootKeyDown}>
      {showChrome && (
        <header className="ned-top">
          <div className="ned-save" title={lastSavedAt ? `Last saved ${clockTime(lastSavedAt)}` : 'Autosaves as you type'}>
            <span className={`ned-save-dot ned-save-dot--${status}`} />
            <span className="ned-save-text">
              {status === 'error' ? (automationPending.current?'Not saved — draft kept':'Not saved — retrying')
                : status === 'saving' ? 'Saving…'
                  : status === 'dirty' ? (automationPending.current?'Unsaved · save required':'Unsaved')
                    : lastSavedAt ? `Saved ${clockTime(lastSavedAt)}`
                      : 'Autosave on'}
            </span>
          </div>

          <div className="ned-top-actions" onMouseDown={e => e.stopPropagation()}>
            <button
              className={`ned-icon${note.isPinned ? ' is-on' : ''}`}
              onClick={() => void togglePin(note.id)}
              title={note.isPinned ? 'Unpin (Ctrl+Shift+P)' : 'Pin (Ctrl+Shift+P)'}
              aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
            >
              <Pin size={14} />
            </button>
            <button className="ned-icon" onClick={() => void doDuplicate()} title="Duplicate (Ctrl+Shift+D)" aria-label="Duplicate note">
              <Copy size={14} />
            </button>

            <div className="ned-seg" role="group" aria-label="View mode">
              <button className={`ned-seg-btn${mode === 'edit' ? ' is-on' : ''}`} onClick={() => setMode('edit')} title="Write (Ctrl+E cycles)">
                <Pencil size={13} />
              </button>
              <button className={`ned-seg-btn${mode === 'split' ? ' is-on' : ''}`} onClick={() => setMode('split')} title="Split">
                <Columns2 size={13} />
              </button>
              <button className={`ned-seg-btn${mode === 'preview' ? ' is-on' : ''}`} onClick={() => setMode('preview')} title="Preview">
                <Eye size={13} />
              </button>
            </div>

            <button className="ned-icon" onClick={() => setZen(true)} title="Distraction-free (Ctrl+Shift+F)" aria-label="Distraction-free mode">
              <Maximize2 size={14} />
            </button>
            <button className="ned-icon" onClick={() => setShowKeys(true)} title="Keyboard shortcuts" aria-label="Keyboard shortcuts">
              <Keyboard size={14} />
            </button>

            <div className="ned-pop-host">
              <button className="ned-icon" onClick={() => setMenu(menu === 'more' ? null : 'more')} title="More" aria-label="More actions">
                <ChevronDown size={14} />
              </button>
              {menu === 'more' && (
                <div className="ned-pop ned-pop--right">
                  <button className="ned-pop-item" onClick={() => void copyMarkdown()}>
                    <Copy size={13} /> Copy as Markdown
                  </button>
                  <button className="ned-pop-item" onClick={() => setMenu('template')}>
                    <Sparkles size={13} /> Insert template…
                  </button>
                  <button className="ned-pop-item" onClick={() => { setMenu(null); useDockStore.getState().toggleNotesBrowser(); }}>
                    <BookOpen size={13} /> Open notes browser
                  </button>
                  <div className="ned-pop-sep" />
                  <button className="ned-pop-item ned-pop-item--danger" onClick={() => { setMenu(null); void doDelete(); }}>
                    <Trash2 size={13} /> Delete note
                  </button>
                </div>
              )}
              {menu === 'template' && (
                <div className="ned-pop ned-pop--right">
                  <div className="ned-pop-label">Insert template</div>
                  {NOTE_TEMPLATES.map(t => (
                    <button key={t.id} className="ned-pop-item" onClick={() => applyTemplate(t.id)}>
                      <TemplateMark mark={t.icon} className="ned-tplmark" /> {t.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </header>
      )}

      {showChrome && (
        <div className="ned-headblock">
          <input
            className="ned-title"
            value={title}
            onChange={e => setTitleValue(e.target.value)}
            placeholder="Untitled note"
            aria-label="Note title"
            spellCheck={false}
          />

          <div className="ned-meta" onMouseDown={e => e.stopPropagation()}>
            <div className="ned-pop-host">
              <button className="ned-chip" onClick={() => setMenu(menu === 'notebook' ? null : 'notebook')} title="Notebook">
                <BookOpen size={11} /> {notebookName} <ChevronDown size={10} />
              </button>
              {menu === 'notebook' && (
                <div className="ned-pop">
                  <button className="ned-pop-item" onClick={() => setNotebookValue(null)}>
                    <span className="ned-pop-check">{notebookId == null ? <Check size={12} /> : null}</span> Unfiled
                  </button>
                  {notebooks.map(nb => (
                    <button key={nb.id} className="ned-pop-item" onClick={() => setNotebookValue(nb.id)}>
                      <span className="ned-pop-check">{notebookId === nb.id ? <Check size={12} /> : null}</span>
                      <TemplateMark mark={nb.icon || 'notebook'} className="ned-tplmark" /> {nb.name}
                    </button>
                  ))}
                  {notebooks.length === 0 && <div className="ned-pop-note">No notebooks yet — create one in the Notes browser.</div>}
                </div>
              )}
            </div>

            <div className="ned-pop-host">
              <button className="ned-chip" onClick={() => setMenu(menu === 'category' ? null : 'category')} title="Category">
                {category} <ChevronDown size={10} />
              </button>
              {menu === 'category' && (
                <div className="ned-pop">
                  {NOTE_CATEGORIES.map(c => (
                    <button key={c} className="ned-pop-item" onClick={() => setCategoryValue(c)}>
                      <span className="ned-pop-check">{category === c ? <Check size={12} /> : null}</span> {c}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="ned-tags">
              {tags.map(t => (
                <span key={t} className="ned-tag">
                  #{t}
                  <button className="ned-tag-x" onClick={() => setTagsValue(tags.filter(x => x !== t))} aria-label={`Remove tag ${t}`}>
                    <X size={9} />
                  </button>
                </span>
              ))}
              {tagDraft === null ? (
                <button className="ned-tag-add" onClick={() => setTagDraft('')}>
                  <Tag size={10} /> Add tag
                </button>
              ) : (
                <input
                  className="ned-tag-input"
                  value={tagDraft}
                  autoFocus
                  placeholder="tag"
                  onChange={e => setTagDraft(e.target.value)}
                  onBlur={addTag}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); addTag(); }
                    if (e.key === 'Escape') { e.preventDefault(); setTagDraft(null); }
                  }}
                />
              )}
            </div>

            {note.isJournal && note.journalDate && (
              <span className="ned-journal"><Calendar size={10} /> {note.journalDate}</span>
            )}
          </div>
        </div>
      )}

      {showChrome && mode !== 'preview' && (
        <div className="ned-tools" role="toolbar" aria-label="Formatting">
          <button className="ned-tool" onClick={() => wrap('**', '**', 'bold')} title="Bold (Ctrl+B)"><Bold size={13} /></button>
          <button className="ned-tool" onClick={() => wrap('*', '*', 'italic')} title="Italic (Ctrl+I)"><Italic size={13} /></button>
          <button className="ned-tool" onClick={() => wrap('~~', '~~', 'strike')} title="Strikethrough"><Strikethrough size={13} /></button>
          <span className="ned-tool-sep" />
          <button className="ned-tool" onClick={() => linePrefix('# ', 'Heading')} title="Heading 1"><Heading1 size={13} /></button>
          <button className="ned-tool" onClick={() => linePrefix('## ', 'Heading')} title="Heading 2"><Heading2 size={13} /></button>
          <button className="ned-tool" onClick={() => linePrefix('### ', 'Heading')} title="Heading 3"><Heading3 size={13} /></button>
          <span className="ned-tool-sep" />
          <button className="ned-tool" onClick={() => linePrefix('- ', 'item')} title="Bullet list"><List size={13} /></button>
          <button className="ned-tool" onClick={() => linePrefix('1. ', 'item')} title="Numbered list"><ListOrdered size={13} /></button>
          <button className="ned-tool" onClick={() => linePrefix('- [ ] ', 'task')} title="Task list"><CheckSquare size={13} /></button>
          <span className="ned-tool-sep" />
          <button className="ned-tool" onClick={() => wrap('`', '`', 'code')} title="Inline code"><Code size={13} /></button>
          <button className="ned-tool" onClick={() => insertBlock('\n```\n\n```\n')} title="Code block"><Code2 size={13} /></button>
          <button className="ned-tool" onClick={() => wrap('[', '](url)', 'link text')} title="Link (Ctrl+K)"><Link2 size={13} /></button>
          <button className="ned-tool" onClick={() => linePrefix('> ', 'quote')} title="Quote"><Quote size={13} /></button>
          <button className="ned-tool" onClick={() => insertBlock('\n| Column | Column |\n| --- | --- |\n| Cell | Cell |\n')} title="Table"><Table size={13} /></button>
          <button className="ned-tool" onClick={() => insertBlock('\n\n---\n\n')} title="Divider"><Minus size={13} /></button>
        </div>
      )}

      <div className={`ned-body ned-body--${mode}`}>
        {mode !== 'preview' && (
          <div className="ned-pane">
            <textarea
              ref={textareaRef}
              className="ned-editor"
              value={content}
              onChange={e => setContentValue(e.target.value)}
              onKeyDown={onEditorKeyDown}
              onBlur={() => { if (dirtyRef.current) void commit(); }}
              placeholder="Start writing. Markdown works — # heading, - list, - [ ] task."
              spellCheck
              aria-label="Note body"
            />
            {!content.trim() && showChrome && (
              <div className="ned-seed">
                <span className="ned-seed-label">Start from</span>
                {NOTE_TEMPLATES.slice(0, 4).map(t => (
                  <button key={t.id} className="ned-seed-btn" onClick={() => applyTemplate(t.id)}>
                    <TemplateMark mark={t.icon} className="ned-tplmark" /> {t.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {mode !== 'edit' && (
          <div className="ned-pane ned-pane--preview">
            <div className="ned-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </div>
        )}
      </div>

      {showChrome && (
        <footer className="ned-foot">
          <span className="ned-stat"><b>{stats.words}</b> words</span>
          <span className="ned-stat"><b>{stats.chars}</b> chars</span>
          <span className="ned-stat"><b>{stats.lines}</b> lines</span>
          <span className="ned-stat ned-stat--soft">~{stats.minutes} min read</span>
          <span className="ned-foot-spacer" />
          <span className="ned-stat ned-stat--soft">Ctrl+S saves · Ctrl+Shift+F focus</span>
        </footer>
      )}

      {zen && (
        <button className="ned-zen-exit" onClick={() => setZen(false)} title="Leave distraction-free mode (Esc)">
          <Minimize2 size={13} /> {stats.words} words
        </button>
      )}

      {showKeys && (
        <div className="ned-scrim" onMouseDown={() => setShowKeys(false)}>
          <div className="ned-sheet" onMouseDown={e => e.stopPropagation()}>
            <div className="ned-sheet-head">
              <Keyboard size={14} /> <strong>Keyboard</strong>
              <button className="ned-icon" onClick={() => setShowKeys(false)} aria-label="Close"><X size={14} /></button>
            </div>
            <div className="ned-sheet-list">
              {([
                ['Ctrl S', 'Save now'],
                ['Ctrl E', 'Cycle write / split / preview'],
                ['Ctrl ⇧ F', 'Distraction-free mode'],
                ['Ctrl B', 'Bold'],
                ['Ctrl I', 'Italic'],
                ['Ctrl K', 'Insert link'],
                ['Ctrl ⇧ P', 'Pin or unpin'],
                ['Ctrl ⇧ D', 'Duplicate note'],
                ['Tab / ⇧ Tab', 'Indent / outdent'],
                ['Enter', 'Continue the current list'],
                ['Esc', 'Leave focus mode / close'],
              ] as const).map(([k, label]) => (
                <div key={k} className="ned-sheet-row">
                  <kbd className="ned-kbd">{k}</kbd>
                  <span>{label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};


const STYLE_ID = 'spale-note-editor-styles';

const stylesheet = `
.ned-root {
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
.ned-root :focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
  box-shadow: 0 0 0 2px var(--bg-active);
}
.ned-root ::-webkit-scrollbar { width: 9px; height: 9px; }
.ned-root ::-webkit-scrollbar-track { background: var(--scrollbar-track); }
.ned-root ::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: var(--radius-full); }
.ned-root ::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }

.ned-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
  min-width: 0;
  padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
}
.ned-save { display: flex; align-items: center; gap: var(--space-2); margin-right: auto; min-width: 0; }
.ned-save-dot { width: 6px; height: 6px; border-radius: var(--radius-full); background: var(--text-disabled); flex-shrink: 0; }
.ned-save-dot--dirty { background: var(--warning); }
.ned-save-dot--saving { background: var(--text-tertiary); }
.ned-save-dot--saved { background: var(--text-quaternary); }
.ned-save-dot--error { background: var(--danger); }
.ned-save-text {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ned-top-actions { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }

.ned-icon {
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
.ned-icon:hover { background: var(--bg-hover); color: var(--text-primary); }
.ned-icon.is-on { color: var(--text-accent); }

.ned-seg {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-sm);
  background: var(--bg-tertiary);
}
.ned-seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 20px;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-seg-btn:hover { color: var(--text-primary); }
.ned-seg-btn.is-on { background: var(--bg-active); color: var(--text-primary); }

.ned-pop-host { position: relative; }
.ned-pop {
  position: absolute;
  top: calc(100% + var(--space-1));
  left: 0;
  min-width: 190px;
  max-height: min(52vh, 300px);
  overflow-y: auto;
  padding: var(--space-1);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  background: var(--bg-raised);
  box-shadow: var(--shadow-lg);
  z-index: var(--z-dropdown);
  animation: ned-pop-in var(--dur-quick) var(--ease-out);
}
.ned-pop--right { left: auto; right: 0; }
@keyframes ned-pop-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
.ned-pop-item {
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
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-pop-item:hover { background: var(--bg-hover); color: var(--text-primary); }
.ned-pop-item--danger { color: var(--danger); }
.ned-pop-item--danger:hover { background: var(--danger-subtle); }
.ned-pop-check { display: inline-flex; width: 13px; flex-shrink: 0; color: var(--text-accent); }
.ned-pop-sep { height: 1px; margin: var(--space-1) var(--space-2); background: var(--border-secondary); }
.ned-pop-label {
  padding: var(--space-1) var(--space-2);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
}
.ned-pop-note { padding: var(--space-2); font-size: var(--text-2xs); color: var(--text-quaternary); max-width: 200px; }
.ned-emoji { font-size: var(--text-sm); line-height: 1; }
.ned-tplmark { flex-shrink: 0; color: var(--text-tertiary); }

.ned-headblock { flex-shrink: 0; padding: var(--space-3) var(--space-5) 0; min-width: 0; }
.ned-title {
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: var(--text-2xl);
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  line-height: var(--leading-tight);
  outline: 2px solid transparent;
}
.ned-title::placeholder { color: var(--text-disabled); }
.ned-title:focus-visible { box-shadow: none; }

.ned-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
  min-width: 0;
}
.ned-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  max-width: 180px;
  padding: 2px var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  cursor: pointer;
  overflow: hidden;
  white-space: nowrap;
  transition: background-color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-chip:hover { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-primary); }

.ned-tags { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-1); min-width: 0; }
.ned-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-tertiary);
  font-size: var(--text-2xs);
}
.ned-tag-x {
  display: inline-flex;
  align-items: center;
  border: none;
  padding: 0;
  background: none;
  color: var(--text-quaternary);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-soft);
}
.ned-tag-x:hover { color: var(--danger); }
.ned-tag-add {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px var(--space-1);
  border: 1px dashed var(--border-primary);
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-quaternary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-tag-add:hover { border-color: var(--border-strong); color: var(--text-secondary); }
.ned-tag-input {
  width: 84px;
  padding: 2px var(--space-1);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-xs);
  background: var(--bg-input);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  outline: 2px solid transparent;
}
.ned-tag-input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.ned-journal {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
}

.ned-tools {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-wrap: wrap;
  flex-shrink: 0;
  margin: var(--space-3) var(--space-5) 0;
  padding: var(--space-1);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
}
.ned-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 22px;
  border: none;
  border-radius: var(--radius-xs);
  background: none;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-tool:hover { background: var(--bg-hover); color: var(--text-primary); }
.ned-tool-sep { width: 1px; height: 14px; margin: 0 var(--space-1); background: var(--border-secondary); }

.ned-body { display: flex; flex: 1; min-height: 0; min-width: 0; }
.ned-pane { position: relative; display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.ned-body--split .ned-pane--preview { border-left: 1px solid var(--border-secondary); }

.ned-editor {
  flex: 1;
  width: 100%;
  min-height: 0;
  padding: var(--space-3) var(--space-5) var(--space-6);
  border: none;
  background: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--text-md);
  line-height: var(--leading-relaxed);
  resize: none;
  tab-size: 2;
  overflow-y: auto;
  outline: 2px solid transparent;
}
.ned-editor::placeholder { color: var(--text-disabled); }
.ned-editor:focus-visible { box-shadow: none; }

.ned-seed {
  position: absolute;
  left: var(--space-5);
  right: var(--space-5);
  bottom: var(--space-3);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
}
.ned-seed-label {
  font-size: var(--text-2xs);
  letter-spacing: var(--track-caps);
  text-transform: uppercase;
  color: var(--text-quaternary);
  margin-right: var(--space-1);
}
.ned-seed-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  background: var(--bg-surface);
  color: var(--text-tertiary);
  font-family: var(--font-sans);
  font-size: var(--text-2xs);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.ned-seed-btn:hover { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-primary); }

.ned-pane--preview { overflow: hidden; }
.ned-preview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: var(--space-3) var(--space-5) var(--space-8);
  font-size: var(--text-md);
  line-height: var(--leading-relaxed);
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.ned-preview h1, .ned-preview h2, .ned-preview h3, .ned-preview h4 {
  color: var(--text-primary);
  font-family: var(--font-display);
  letter-spacing: var(--track-snug);
  line-height: var(--leading-snug);
}
.ned-preview h1 { font-size: var(--text-2xl); margin: var(--space-5) 0 var(--space-2); padding-bottom: var(--space-1); border-bottom: 1px solid var(--border-secondary); }
.ned-preview h2 { font-size: var(--text-xl); margin: var(--space-4) 0 var(--space-2); }
.ned-preview h3 { font-size: var(--text-lg); margin: var(--space-3) 0 var(--space-1); }
.ned-preview h4 { font-size: var(--text-md); margin: var(--space-3) 0 var(--space-1); }
.ned-preview p { margin: 0 0 var(--space-3); }
.ned-preview strong { color: var(--text-primary); font-weight: var(--weight-semibold); }
.ned-preview a { color: var(--text-accent); text-decoration: underline; }
.ned-preview code {
  padding: 1px var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  color: var(--text-primary);
}
.ned-preview pre {
  margin: var(--space-2) 0 var(--space-3);
  padding: var(--space-3);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-secondary);
  overflow-x: auto;
}
.ned-preview pre code { background: none; padding: 0; }
.ned-preview blockquote {
  margin: var(--space-2) 0 var(--space-3);
  padding: var(--space-1) 0 var(--space-1) var(--space-3);
  border-left: 2px solid var(--accent-muted);
  color: var(--text-tertiary);
}
.ned-preview hr { margin: var(--space-4) 0; border: none; border-top: 1px solid var(--border-secondary); }
.ned-preview ul, .ned-preview ol { margin: 0 0 var(--space-3); padding-left: var(--space-5); }
.ned-preview li { margin-bottom: var(--space-1); }
.ned-preview img, .ned-preview .md-image { max-width: 100%; height: auto; border-radius: var(--radius-md); margin: var(--space-2) 0; }
.ned-preview .md-table-wrap { overflow-x: auto; margin: var(--space-3) 0; }
.ned-preview .md-table { width: 100%; border-collapse: collapse; font-size: var(--text-base); }
.ned-preview .md-table th, .ned-preview .md-table td {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-secondary);
  text-align: left;
}
.ned-preview .md-table th { background: var(--bg-tertiary); color: var(--text-primary); font-weight: var(--weight-semibold); }
.ned-preview li:has(input[type="checkbox"]) { list-style: none; margin-left: calc(-1 * var(--space-5)); }
.ned-preview li:has(input[type="checkbox"]:checked) { color: var(--text-quaternary); text-decoration: line-through; }
.ned-preview input[type="checkbox"] { accent-color: var(--accent); margin-right: var(--space-1); vertical-align: middle; }

.ned-foot {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;
  padding: var(--space-1) var(--space-5);
  border-top: 1px solid var(--border-secondary);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  overflow: hidden;
}
.ned-stat { white-space: nowrap; font-family: var(--font-mono); }
.ned-stat b { color: var(--text-tertiary); font-weight: var(--weight-semibold); }
.ned-stat--soft { color: var(--text-disabled); }
.ned-foot-spacer { flex: 1; }

.ned-root.is-zen .ned-body { justify-content: center; }
.ned-root.is-zen .ned-pane { max-width: 76ch; }
.ned-root.is-zen .ned-editor { padding: var(--space-10) var(--space-6) var(--space-12); font-size: var(--text-lg); line-height: 1.85; }
.ned-root.is-zen .ned-preview { padding: var(--space-10) var(--space-6) var(--space-12); font-size: var(--text-lg); }
.ned-zen-exit {
  position: absolute;
  right: var(--space-3);
  bottom: var(--space-3);
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  background: var(--bg-surface);
  color: var(--text-quaternary);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  cursor: pointer;
  opacity: 0.4;
  transition: opacity var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.ned-zen-exit:hover { opacity: 1; color: var(--text-primary); }

.ned-blank {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  height: 100%;
  padding: var(--space-6);
  text-align: center;
}
.ned-blank-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  color: var(--text-tertiary);
}
.ned-blank h3 {
  margin: var(--space-1) 0 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  color: var(--text-primary);
}
.ned-blank p { margin: 0; max-width: 34ch; font-size: var(--text-sm); line-height: var(--leading-normal); color: var(--text-tertiary); }
.ned-blank-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); margin-top: var(--space-2); }
.ned-btn {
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
.ned-btn:hover { background: var(--bg-hover); color: var(--text-primary); border-color: var(--border-strong); }
.ned-btn--primary { background: var(--accent); border-color: var(--accent); color: var(--text-on-accent); font-weight: var(--weight-semibold); }
.ned-btn--primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--text-on-accent); }

.ned-scrim {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  background: var(--bg-overlay);
  z-index: var(--z-modal);
  animation: ned-fade-in var(--dur-quick) var(--ease-out);
}
@keyframes ned-fade-in { from { opacity: 0; } to { opacity: 1; } }
.ned-sheet {
  width: 100%;
  max-width: 340px;
  max-height: 100%;
  overflow-y: auto;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg);
  background: var(--bg-raised);
  box-shadow: var(--shadow-xl);
}
.ned-sheet-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
  color: var(--text-secondary);
  font-size: var(--text-sm);
}
.ned-sheet-head strong { margin-right: auto; color: var(--text-primary); font-weight: var(--weight-semibold); }
.ned-sheet-list { padding: var(--space-2); }
.ned-sheet-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-1); font-size: var(--text-sm); color: var(--text-secondary); }
.ned-kbd {
  flex-shrink: 0;
  min-width: 92px;
  padding: 1px var(--space-1);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-xs);
  background: var(--bg-tertiary);
  color: var(--text-quaternary);
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  text-align: center;
}
`;
