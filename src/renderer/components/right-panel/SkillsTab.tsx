import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, BookOpen, Brain, Check, Copy, GitBranch, GripVertical, LoaderCircle, Pencil, Plus, Radio, Search, Shield, Sparkles, Trash2, TrendingUp, User, Wrench,
} from 'lucide-react';
import { useSnippetsStore } from '../../stores/snippets-store';
import { useToastStore } from '../../stores/toast-store';
import { installSkillDropHooks, registerSkills, forgetSkills } from '../skills/skill-drag';
import {
  BUILTIN_SKILLS, SKILL_DRAG_MIME, matchesSkillQuery, skillCategoryTone, skillFromSnippet, type Skill,
} from './skills-data';




function SkillIcon({ skill, size = 13 }: { skill: Skill; size?: number }) {
  switch (skill.icon) {
    case 'shield': return <Shield size={size} />;
    case 'trending': return <TrendingUp size={size} />;
    case 'git-branch': return <GitBranch size={size} />;
    case 'brain': return <Brain size={size} />;
    case 'book': return <BookOpen size={size} />;
    case 'radio': return <Radio size={size} />;
    default: return <Wrench size={size} />;
  }
}

const SkillCard: React.FC<{ skill: Skill; onOpen: () => void }> = ({ skill, onOpen }) => {
  const tone = skillCategoryTone(String(skill.category));
  return (
    <button
      type="button"
      className="rps-card"
      style={{ ['--rps-tone' as string]: tone }}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SKILL_DRAG_MIME, skill.id);
        e.dataTransfer.setData('text/plain', skill.content);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={onOpen}
      title={`${skill.title} — drag onto a terminal to paste`}
    >
      <span className="rps-card-icon"><SkillIcon skill={skill} /></span>
      <span className="rps-card-main">
        <span className="rps-card-title">
          <span>{skill.title}</span>
          {skill.category && <span className="rps-cat">{skill.category}</span>}
        </span>
        {skill.description && <span className="rps-card-desc">{skill.description}</span>}
      </span>
      <GripVertical size={13} className="rps-grip" aria-hidden />
    </button>
  );
};

interface SkillFormProps {
  initial?: { title: string; category: string; content: string };
  onSubmit: (v: { title: string; category: string; content: string }) => void;
  onCancel: () => void;
}

const SkillForm: React.FC<SkillFormProps> = ({ initial, onSubmit, onCancel }) => {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [category, setCategory] = useState(initial?.category ?? 'Custom');
  const [content, setContent] = useState(initial?.content ?? '');
  const valid = title.trim().length > 0 && content.trim().length > 0;
  return (
    <form
      className="rps-form"
      onSubmit={(e) => { e.preventDefault(); if (valid) onSubmit({ title: title.trim(), category: category.trim() || 'Custom', content }); }}
    >
      <div className="rps-form-row">
        <input className="rp-input" placeholder="Skill name" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        <input className="rp-input" placeholder="Category" value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: 120, flexShrink: 0 }} />
      </div>
      <textarea className="rp-input" rows={10} placeholder="The prompt or method to paste…" value={content} onChange={(e) => setContent(e.target.value)} />
      <div className="rps-form-actions">
        <button type="button" className="rp-btn rp-btn-ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" className="rp-btn rp-btn-primary" disabled={!valid}>
          <Check size={12} /> {initial ? 'Save' : 'Create skill'}
        </button>
      </div>
    </form>
  );
};


export const SkillsTab: React.FC<{ workspaceKey?: string }> = ({ workspaceKey = 'global' }) => {
  const snippets = useSnippetsStore((s) => s.snippets);
  const isLoading = useSnippetsStore((s) => s.isLoading);
  const addToast = useToastStore((s) => s.addToast);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'list' | 'new' | 'edit'>('list');
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current !== null) clearTimeout(copyTimer.current); }, []);

  useEffect(() => {
    installSkillDropHooks();
    void useSnippetsStore.getState().load().finally(() => setLoadedOnce(true));
  }, []);

  const userSkills = useMemo(() => snippets.map(skillFromSnippet), [snippets]);
  const all = useMemo(() => [...BUILTIN_SKILLS, ...userSkills], [userSkills]);
  useEffect(() => {
    const scope = `right-panel:${workspaceKey}`;
    registerSkills(scope, all);
    return () => forgetSkills(scope);
  }, [all, workspaceKey]);

  const builtins = useMemo(() => BUILTIN_SKILLS.filter((s) => matchesSkillQuery(s, query)), [query]);
  const custom = useMemo(() => userSkills.filter((s) => matchesSkillQuery(s, query)), [userSkills, query]);
  const selected = selectedId ? all.find((s) => s.id === selectedId) ?? null : null;

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      window.spalestudio.clipboardWriteText(text);
    }
    setCopied(true);
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
  }, []);

  const create = useCallback(async (v: { title: string; category: string; content: string }) => {
    const created = await useSnippetsStore.getState().addSnippet({ name: v.title, command: v.content, tags: [], folder: v.category, createdAt: Date.now() });
    if (created) { addToast('success', `Skill "${v.title}" created`); setMode('list'); setSelectedId(`snippet:${created.id}`); }
    else addToast('error', 'Could not create the skill.');
  }, [addToast]);

  const update = useCallback(async (skill: Skill, v: { title: string; category: string; content: string }) => {
    if (skill.snippetId === undefined) return;
    await useSnippetsStore.getState().updateSnippet(skill.snippetId, { name: v.title, command: v.content, folder: v.category });
    setMode('list');
  }, []);

  const remove = useCallback(async (skill: Skill) => {
    if (skill.snippetId === undefined) return;
    await useSnippetsStore.getState().deleteSnippet(skill.snippetId);
    setSelectedId(null);
    addToast('info', `Skill "${skill.title}" deleted`);
  }, [addToast]);

  const loading = isLoading && !loadedOnce;

  if (mode === 'new' || (mode === 'edit' && selected)) {
    const editing = mode === 'edit' ? selected : null;
    return (
      <div className="rps-root">
        <div className="rps-head">
          <button type="button" className="rp-icon-btn" onClick={() => setMode('list')} title="Back" aria-label="Back"><ArrowLeft size={14} /></button>
          <span className="rps-head-title"><Wrench size={12} /> {editing ? 'Edit skill' : 'New skill'}</span>
        </div>
        <div className="rp-scroll" style={{ flex: 1 }}>
          <SkillForm
            initial={editing ? { title: editing.title, category: String(editing.category), content: editing.content } : undefined}
            onSubmit={(v) => (editing ? void update(editing, v) : void create(v))}
            onCancel={() => setMode('list')}
          />
        </div>
      </div>
    );
  }

  if (selected) {
    const tone = skillCategoryTone(String(selected.category));
    return (
      <div className="rps-root rps-detail">
        <div className="rps-detail-head" style={{ ['--rps-tone' as string]: tone }}>
          <div className="rps-detail-row">
            <button type="button" className="rp-icon-btn" onClick={() => setSelectedId(null)} title="Back to skills" aria-label="Back to skills"><ArrowLeft size={14} /></button>
            <span className="rps-card-icon"><SkillIcon skill={selected} /></span>
            <span className="rps-detail-title">{selected.title}</span>
            {selected.category && <span className="rps-cat">{selected.category}</span>}
          </div>
          <div className="rps-detail-row" style={{ marginTop: 8 }}>
            <button type="button" className="rp-btn rp-btn-secondary rp-btn-sm" onClick={() => void copy(selected.content)}>
              {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? 'Copied' : 'Copy to clipboard'}
            </button>
            {selected.source === 'user' && (
              <>
                <button type="button" className="rp-btn rp-btn-ghost rp-btn-sm" onClick={() => setMode('edit')}><Pencil size={11} /> Edit</button>
                <button type="button" className="rp-btn rp-btn-ghost rp-btn-sm" onClick={() => void remove(selected)} title="Delete this skill"><Trash2 size={11} /> Delete</button>
              </>
            )}
            <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-quaternary)' }}>Drag the card onto a terminal to paste</span>
          </div>
          {selected.description && <div className="rps-detail-desc">{selected.description}</div>}
        </div>
        <div className="rps-detail-body rp-scroll">
          <pre>{selected.content}</pre>
        </div>
      </div>
    );
  }

  const nothingAtAll = !loading && all.length === 0;
  const noMatch = !loading && all.length > 0 && builtins.length === 0 && custom.length === 0;

  return (
    <div className="rps-root">
      <div className="rps-head">
        <span className="rps-head-title"><Wrench size={12} /> Skills <span className="rps-pill">{all.length}</span></span>
        <span className="rp-strip-spacer" />
        <button type="button" className="rp-btn rp-btn-secondary rp-btn-sm" onClick={() => setMode('new')} title="Create a skill">
          <Plus size={11} /> New
        </button>
      </div>
      <label className="rps-search">
        <Search size={13} aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search skills · drag onto a terminal to paste"
          aria-label="Search skills"
        />
      </label>
      <div className="rps-list rp-scroll">
        {loading && <div className="rp-center"><LoaderCircle size={14} className="rp-spin" /> Loading skills…</div>}
        {noMatch && <div className="rp-center">No skills match your search.</div>}
        {nothingAtAll && (
          <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--success)' }}>
            <div className="rp-empty-inner">
              <div className="rp-empty-icon"><Wrench size={18} /></div>
              <div className="rp-empty-title">No skills yet</div>
              <div className="rp-empty-body">Author a skill — a prompt or a method — and drag it onto any terminal to paste.</div>
              <div className="rp-empty-actions">
                <button type="button" className="rp-btn rp-btn-primary" style={{ ['--rp-btn-tone' as string]: 'var(--success)' }} onClick={() => setMode('new')}>Create skill</button>
              </div>
            </div>
          </div>
        )}
        {builtins.length > 0 && (
          <>
            <div className="rps-group"><Sparkles size={11} aria-hidden /> SpaleStudio <small>Built-in</small></div>
            {builtins.map((s) => <SkillCard key={s.id} skill={s} onOpen={() => setSelectedId(s.id)} />)}
          </>
        )}
        {custom.length > 0 && (
          <>
            <div className="rps-group"><User size={11} aria-hidden /> Your Skills <small>Custom</small></div>
            {custom.map((s) => <SkillCard key={s.id} skill={s} onOpen={() => setSelectedId(s.id)} />)}
          </>
        )}
      </div>
    </div>
  );
};
