import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ImagePlus, Send, X } from 'lucide-react';
import type { SwarmAgent } from '../../lib/swarm/types';
import { BranchMark, RoleMark, SwarmMark, roleColor } from './SwarmMarks';
import { useSubagentStore, isSubagentTarget, subagentMentionOptions } from '../../stores/subagent-store';
import { draftChatImage, pickChatImage, validateChatImages, type ChatImageDraft } from '../../lib/swarm/chat-images';
import type { GoalCommandMode } from '../../lib/swarm/goal-events';
import { useSlashRows, type SlashAgent } from '../../lib/cli-slash-commands';
import { useSlashMenu } from '../chat/slash-menu';
import '../chat/chat-pane.css';


const QUICK = [
  { label: 'Status report', body: 'Post a brief status report: current task, progress, and any blockers.' },
  { label: 'Wrap up', body: 'Wrap up your current task and report completion.' },
  { label: 'Pause work', body: 'Pause after finishing your current step and wait for further instructions.' },
];
const MENTION_RE = /(^|\s)@([^@\r\n]*)$/;
type MentionOption = { value: string; label: string; role: SwarmAgent['role'] | undefined; sub?: string; parent?: string };
const HISTORY_MAX = 20;
const PROMPT_FULL = 'Direct the Swarm… (@ to target an agent)';
const PROMPT_SHORT = 'Direct the Swarm…';

function historyKey(ws: string): string { return `spale.swarm.cmd-history.${ws}`; }
function readHistory(ws: string): string[] {
  try { const raw = localStorage.getItem(historyKey(ws)); const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function pushHistory(ws: string, text: string): void {
  try { const h = readHistory(ws).filter((x) => x !== text); h.push(text); localStorage.setItem(historyKey(ws), JSON.stringify(h.slice(-HISTORY_MAX))); } catch { }
}

export interface SwarmCommandBarProps {
  workspaceId: string;
  agents: SwarmAgent[];
  rootPath?: string;
  target: string;
  onTarget: (t: string) => void;
  text: string;
  onText: (t: string) => void;
  sending: boolean;
  onSend: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement>;
  images: ChatImageDraft[];
  onImages: (images: ChatImageDraft[]) => void;
  mode: GoalCommandMode;
  onMode: (mode: GoalCommandMode) => void;
}

export const SwarmCommandBar: React.FC<SwarmCommandBarProps> = ({ workspaceId, agents, rootPath = '', target, onTarget, text, onText, sending, onSend, inputRef, images, onImages, mode, onMode }) => {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(0);
  const [histIdx, setHistIdx] = useState(-1);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissedMention, setDismissedMention] = useState<string | null>(null);
  const mentionId = useId();
  const restoreCaret = useRef<number | null>(null);
  const pendingSend = useRef<{ workspaceId: string; target: string; text: string } | null>(null);
  const draftBeforeHist = useRef('');
  const wrap = useRef<HTMLDivElement>(null);
  const area = inputRef;
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState('');
  const [dragging, setDragging] = useState(false);
  const importing = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const addImages = async (read: () => Promise<ChatImageDraft[]>) => {
    if (sending || importing.current) return;
    importing.current = true;
    setImageBusy(true); setImageError('');
    try {
      const added = await read();
      const next = [...images, ...added];
      validateChatImages(next);
      if (alive.current) onImages(next);
    } catch (err) { if (alive.current) setImageError(err instanceof Error ? err.message : String(err)); }
    finally { importing.current = false; if (alive.current) setImageBusy(false); }
  };
  const addFiles = (files: File[]) => addImages(async () => files.map(draftChatImage));
  const pickImages = () => addImages(async () => {
    const paths = await window.spalestudio.systemSelectFiles({ title: 'Attach images' });
    const picked: ChatImageDraft[] = [];
    for (const path of paths) picked.push(await pickChatImage(path));
    return picked;
  });

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const doc = wrap.current?.ownerDocument ?? document;
    doc.addEventListener('mousedown', down);
    return () => doc.removeEventListener('mousedown', down);
  }, [open]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = '0px';
    const h = Math.min(el.scrollHeight, 144);
    el.style.height = `${h}px`;
    el.style.overflowY = el.scrollHeight > 144 ? 'auto' : 'hidden';
  }, [text, area]);

  const [prompt, setPrompt] = useState(PROMPT_FULL);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let ruler: CanvasRenderingContext2D | null = null;
    const measure = () => {
      const cs = getComputedStyle(el);
      ruler = ruler ?? document.createElement('canvas').getContext('2d');
      if (!ruler) return;
      ruler.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
      setPrompt(ruler.measureText(PROMPT_FULL).width <= room ? PROMPT_FULL : PROMPT_SHORT);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [area]);

  const byParent = useSubagentStore((s) => s.byParent);
  const subs = useMemo(() => subagentMentionOptions(agents, byParent), [agents, byParent]);
  const roleOfParent = useCallback((parentId: string) => agents.find((a) => a.id === parentId)?.role, [agents]);

  const mentionEnd = caret ?? text.length;
  const mention = text.slice(0, mentionEnd).match(MENTION_RE);
  const mentionStart = mention ? mention.index! + mention[1].length : -1;
  const mentionKey = mention ? `${mentionStart}:${mentionEnd}:${mention[2]}` : null;
  const q = mention ? mention[2].toLowerCase() : null;
  const addresses = useMemo<MentionOption[]>(() => [
      { value: '@all', label: 'all', role: undefined },
      ...agents.map((a) => ({ value: a.label, label: a.label, role: a.role })),
      ...subs.map((o) => ({ value: o.value, label: o.subLabel, role: roleOfParent(o.parentId), sub: o.subLabel, parent: o.parentLabel })),
    ], [agents, subs, roleOfParent]);
  const options = useMemo(() => q === null ? [] : addresses.filter(o => o.label.toLowerCase().startsWith(q)), [addresses, q]);
  const showMentions = focused && q !== null && options.length > 0 && dismissedMention !== mentionKey;
  const highlighted = Math.min(hi, Math.max(0, options.length - 1));
  useEffect(() => { setHi(0); }, [q, agents, subs]);
  useEffect(() => {
    if (!showMentions) return;
    const row = document.getElementById(`${mentionId}-${highlighted}`);
    const menu = row?.parentElement;
    if (!row || !menu) return;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
  }, [showMentions, highlighted, mentionId]);
  useLayoutEffect(() => {
    if (restoreCaret.current === null) {
      setCaret(area.current?.selectionStart ?? null);
      return;
    }
    const at = restoreCaret.current;
    restoreCaret.current = null;
    area.current?.setSelectionRange(at, at);
    setCaret(at);
  }, [text, area]);
  useEffect(() => {
    pendingSend.current = null;
    setCaret(null); setDismissedMention(null);
  }, [workspaceId]);

  const pick = (o: MentionOption) => {
    if (!mention || sending) return;
    onTarget(o.value); onMode('message');
    restoreCaret.current = mentionStart;
    onText(text.slice(0, mentionStart) + text.slice(mentionEnd));
    setDismissedMention(null);
    area.current?.focus();
  };
  const send = useCallback(() => {
    const t = text.trim();
    if ((!t && (images.length === 0 || mode !== 'message')) || sending || imageBusy || pendingSend.current) return;
    const matches = addresses.filter(o => {
      const address = '@' + o.label;
      return t.slice(0, address.length).toLowerCase() === address.toLowerCase()
        && (t.length === address.length || /^[\s,:]/.test(t.slice(address.length)));
    }).sort((a, b) => b.label.length - a.label.length);
    const found = matches[0];
    const addressed = found && !matches.some(o => o.value !== found.value && o.label.toLowerCase() === found.label.toLowerCase()) ? found : null;
    if (t) pushHistory(workspaceId, t);
    setHistIdx(-1);
    if (addressed) {
      const body = t.slice(addressed.label.length + 1).replace(/^[,:]?\s*/, '');
      onTarget(addressed.value); onMode('message'); onText(body);
      if (!body && images.length === 0) { area.current?.focus(); return; }
      pendingSend.current = { workspaceId, target: addressed.value, text: body };
      return;
    }
    onSend();
  }, [text, images.length, mode, sending, imageBusy, workspaceId, addresses, onSend, onTarget, onText, onMode, area]);
  useEffect(() => {
    const pending = pendingSend.current;
    if (!pending || sending) return;
    pendingSend.current = null;
    if (pending.workspaceId !== workspaceId || pending.target !== target || pending.text !== text || mode !== 'message') return;
    onSend();
  }, [workspaceId, target, text, mode, sending, onSend]);

  const slashAgents = useMemo<SlashAgent[]>(() => (mode !== 'message' ? [] : agents.filter((a) => !!a.sessionId && (target === '@all' || a.label === target))
    .map((a) => ({ cli: a.agentType, cwd: rootPath, local: true }))), [mode, agents, target, rootPath]);
  const slashRows = useSlashRows(slashAgents, text.startsWith('/'));
  const slash = useSlashMenu({
    text, onText, rows: slashRows, caret: caret ?? text.length, disabled: sending || !focused, className: 'chat-command-anchor--bar',
    placeCaret: (at) => { restoreCaret.current = at; area.current?.focus(); },
  });
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (slash.onKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (showMentions) {
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setHi((h) => (h + 1) % options.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setHi((h) => (h - 1 + options.length) % options.length); return; }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); pick(options[highlighted]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDismissedMention(mentionKey); return; }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); return; }
    if (e.key === 'ArrowUp' && (text === '' || histIdx >= 0)) {
      const h = readHistory(workspaceId);
      if (h.length === 0) return;
      e.preventDefault();
      if (histIdx === -1) draftBeforeHist.current = text;
      const next = histIdx === -1 ? h.length - 1 : Math.max(0, histIdx - 1);
      setHistIdx(next); onText(h[next]);
      return;
    }
    if (e.key === 'ArrowDown' && histIdx >= 0) {
      const h = readHistory(workspaceId);
      e.preventDefault();
      if (histIdx >= h.length - 1) { setHistIdx(-1); onText(draftBeforeHist.current); } else { setHistIdx(histIdx + 1); onText(h[histIdx + 1]); }
    }
  };

  const targetAgent = target === '@all' ? null : agents.find((a) => a.label === target);
  const targetSub = isSubagentTarget(target) ? subs.find((o) => o.value === target) : undefined;
  const targetLost = isSubagentTarget(target) && !targetSub;
  const empty = !text.trim() && (images.length === 0 || mode !== 'message');
  return (
    <div className="ssk" data-swarm-pan-ignore="true"
      onPaste={(e) => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); void addFiles(files); } }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); e.stopPropagation(); setDragging(false); void addFiles(Array.from(e.dataTransfer.files)); }}
    >
      {dragging && <div className="ssb-sub-note">Drop images to attach</div>}
      {images.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '6px 10px', background: 'var(--bg-secondary)', borderRadius: 8 }}>
        {images.map(image => <span key={image.id} className="ssk-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} title={image.name}>
          <ImagePlus size={12} /><span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{image.name}</span>
          <button type="button" className="ssv-icon-btn" disabled={sending || imageBusy} aria-label={`Remove ${image.name}`} onClick={() => { onImages(images.filter(i => i.id !== image.id)); setImageError(''); }}><X size={12} /></button>
        </span>)}
      </div>}
      {imageError && <div className="ssb-sub-note" role="alert" style={{ color: 'var(--danger)' }}>{imageError}</div>}
      {imageBusy && <div className="ssb-sub-note" role="status">Adding images…</div>}
      <label style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '4px 10px', fontSize: 12, color: 'var(--text-secondary)' }}>
        Send as
        <select value={mode} disabled={sending} aria-label="Directive type" onChange={e => { onMode(e.target.value as GoalCommandMode); setOpen(false); }} style={{ font: 'inherit', color: 'var(--text-primary)', background: 'var(--bg-secondary)', border: '1px solid var(--border-primary)', borderRadius: 5, padding: '3px 6px' }}>
          <option value="message">Message</option><option value="create">New goal</option><option value="update">Edit goal</option>
        </select>
        {mode !== 'message' && <span>Sent to the coordinator</span>}
      </label>
      {(targetSub || targetLost) && (
        <div className="ssb-sub-note">
          {targetSub
            ? `A sub-agent has no inbox of its own. This goes to ${targetSub.parentLabel} to pass on to ${targetSub.subLabel}.`
            : 'That sub-agent has finished. Pick another target.'}
        </div>
      )}
      <div className="ssk-panel">
        <div className="ssk-target-wrap" ref={wrap}>
          <button type="button" className="ssk-target" disabled={mode !== 'message'} data-all={target === '@all' || undefined} onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
            <span className="ssk-mark" style={{ color: targetAgent ? roleColor(targetAgent.role) : targetSub ? roleColor(roleOfParent(targetSub.parentId) ?? 'custom') : 'var(--text-accent)' }}>
              {targetSub ? <BranchMark size={12} /> : targetAgent ? <RoleMark role={targetAgent.role} size={12} /> : <SwarmMark size={12} />}
            </span>
            <span>{target === '@all' ? target : `@${targetSub ? targetSub.subLabel : targetLost ? 'sub-agent' : target}`}</span>
            <ChevronDown size={11} className={open ? 'is-open' : undefined} />
          </button>
          {open && (
            <div className="ssk-menu" role="listbox">
              <button type="button" role="option" aria-selected={target === '@all'} className={`ssk-row${target === '@all' ? ' is-on' : ''}`} onClick={() => { onTarget('@all'); setOpen(false); }}><span className="ssk-mark" style={{ color: 'var(--text-accent)' }}><SwarmMark size={12} /></span><span>@all</span><em>every agent</em></button>
              {agents.map((a) => (
                <React.Fragment key={a.id}>
                  <button type="button" role="option" aria-selected={target === a.label} className={`ssk-row${target === a.label ? ' is-on' : ''}`} onClick={() => { onTarget(a.label); setOpen(false); }}>
                    <span className="ssk-mark" style={{ color: roleColor(a.role) }}><RoleMark role={a.role} size={12} /></span><span>@{a.label}</span><em>{a.role}</em>
                  </button>
                  {subs.filter((o) => o.parentId === a.id).map((o) => (
                    <button key={o.value} type="button" role="option" aria-selected={target === o.value} className={`ssk-row is-sub${target === o.value ? ' is-on' : ''}`} onClick={() => { onTarget(o.value); setOpen(false); }}>
                      <span className="ssk-mark" style={{ color: roleColor(a.role) }}><BranchMark size={12} /></span><span>@{o.subLabel}</span><em>sub-agent</em>
                    </button>
                  ))}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
        <span className="ssk-divider" />
        <div className="ssk-input-wrap">
          <textarea ref={area} value={text} onChange={(e) => { setCaret(e.target.selectionStart); setDismissedMention(null); onText(e.target.value); if (histIdx !== -1) setHistIdx(-1); }} onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey} onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 120)} rows={1} placeholder={prompt} aria-label="Direct the Swarm" aria-autocomplete="list" aria-controls={showMentions ? mentionId : undefined} aria-expanded={showMentions} aria-activedescendant={showMentions ? `${mentionId}-${highlighted}` : undefined} data-swarm-pan-ignore="true" />
          {slash.menu}
          {showMentions && (
            <div className="ssk-menu mentions" role="listbox" id={mentionId} aria-label="Message recipients">
              {options.map((o, i) => (
                <button key={o.value} id={`${mentionId}-${i}`} type="button" role="option" aria-selected={i === highlighted} className={`ssk-row${o.sub ? ' is-sub' : ''}${i === highlighted ? ' is-on' : ''}`} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
                  <span className="ssk-mark" style={{ color: o.role ? roleColor(o.role) : 'var(--text-accent)' }}>{o.sub ? <BranchMark size={12} /> : o.role ? <RoleMark role={o.role} size={12} /> : <SwarmMark size={12} />}</span><span>@{o.label}</span>
                  {o.sub ? <em>{o.parent}</em> : o.role && <em>{o.role}</em>}
                </button>
              ))}
            </div>
          )}
        </div>
        {!sending && (empty && mode === 'message'
          ? <div className="ssk-quick">{QUICK.map((qc) => <button key={qc.label} type="button" className="ssk-chip" onClick={() => { onText(qc.body); area.current?.focus(); }}>{qc.label}</button>)}</div>
          : focused ? <span className="ssk-hint">⏎ send · ⇧⏎ line</span> : null
        )}
        <button type="button" className="ssv-icon-btn ssk-attach" disabled={sending || imageBusy} onClick={() => { void pickImages(); }} title="Attach images (paste or drop also works)" aria-label="Attach images"><ImagePlus size={16} /></button>
        <button type="button" className="ssk-send" data-ready={!empty && !sending && !imageBusy ? '' : undefined} disabled={empty || sending || imageBusy} onClick={send} aria-label="Send directive">
          {sending ? <span className="ssk-spinner" /> : <Send size={14} />}
        </button>
      </div>
    </div>
  );
};
