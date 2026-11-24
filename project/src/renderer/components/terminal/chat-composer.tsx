import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, ChevronDown, Loader2, Lock, Square } from 'lucide-react';
import { Popover } from '../common/Popover';


export interface ChipRow { id: string; title: string; detail?: string; badge?: string; disabled?: boolean; ruleBefore?: boolean; }

export interface ChipSelectProps {
  label: string;
  value: string;
  rows: ChipRow[];
  onSelect: (id: string) => void;
  disabled?: boolean;
  locked?: boolean;
  icon?: React.ReactNode;
  triggerLabel?: string;
  panelTitle?: string;
  panelDetail?: string;
  help?: string;
}

const FILTER_FROM_ROWS = 8;

export const ChipSelect: React.FC<ChipSelectProps> = ({ label, value, rows, onSelect, disabled, locked, icon, triggerLabel, panelTitle, panelDetail, help }) => {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const filterBox = useRef<HTMLInputElement>(null);
  const close = useCallback(() => { setOpen(false); setFilter(''); }, []);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => filterBox.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const current = rows.find(row => row.id === value);
  const text = triggerLabel ?? current?.title ?? value;
  const wanted = filter.trim().toLowerCase();
  const shown = wanted ? rows.filter(row => `${row.title} ${row.detail ?? ''}`.toLowerCase().includes(wanted)) : rows;
  const pick = (id: string) => { onSelect(id); close(); };
  return <>
    <button ref={button} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-label={label} title={help ?? label}
      className={`asg-chip${open ? ' asg-chip--open' : ''}`} disabled={disabled || locked} onClick={() => { if (open) close(); else setOpen(true); }}>
      {icon && <span className="asg-chip-icon" aria-hidden="true">{icon}</span>}
      <span className="asg-chip-label">{text}</span>
      {locked ? <Lock size={9} className="asg-chip-lock" aria-hidden="true" /> : <ChevronDown size={10} className="asg-chip-chevron" aria-hidden="true" />}
    </button>
    {open && <Popover anchorRef={button} gap={6} className="asg-menu" role="listbox" aria-label={panelTitle ?? label} onClose={close}>
      {panelTitle && <div className="asg-menu-head"><span className="asg-menu-title">{panelTitle}</span>{panelDetail && <span className="asg-menu-detail">{panelDetail}</span>}</div>}
      {rows.length >= FILTER_FROM_ROWS && <input ref={filterBox} className="asg-menu-filter" value={filter} placeholder="Filter" aria-label={`Filter ${label}`} spellCheck={false}
        onChange={event => setFilter(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); const first = shown.find(row => !row.disabled); if (first) pick(first.id); } }} />}
      <div className="asg-menu-rows">
        {wanted && !shown.length && <p className="asg-menu-empty">No matches</p>}
        {shown.map(row => <React.Fragment key={row.id}>
          {row.ruleBefore && !wanted && <span className="asg-menu-rule" aria-hidden="true" />}
          <button type="button" role="option" aria-selected={row.id === value} aria-disabled={row.disabled || undefined} className="asg-menu-row" disabled={row.disabled}
            onClick={() => pick(row.id)}>
            <span className="asg-menu-row-text"><span className="asg-menu-row-title">{row.title}</span>{row.detail && <span className="asg-menu-row-detail">{row.detail}</span>}</span>
            {row.badge && <span className="asg-menu-row-badge">{row.badge}</span>}
            <span className="asg-menu-row-check">{row.id === value && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
          </button>
        </React.Fragment>)}
      </div>
    </Popover>}
  </>;
};

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  sendDisabled?: boolean;
  stopDisabled?: boolean;
  sending?: boolean;
  attachments?: React.ReactNode;
  onPaste?: React.ClipboardEventHandler<HTMLTextAreaElement>;
  controls?: React.ReactNode;
  status?: React.ReactNode;
  ariaLabel?: string;
  autoFocus?: boolean;
  className?: string;
  inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
  onInputKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onCaret?: (position: number) => void;
}

export const ChatComposer: React.FC<ChatComposerProps> = ({ value, onChange, onSend, onStop, placeholder = 'Ask anything…', disabled, readOnly, sendDisabled, stopDisabled, sending, attachments, onPaste, controls, status, ariaLabel = 'Message', autoFocus, className, inputRef, onInputKeyDown, onCaret }) => {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (inputRef) inputRef.current = area.current; });
  useEffect(() => {
    const node = area.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = Math.min(node.scrollHeight, 192) + 'px';
  }, [value]);
  useEffect(() => { if (autoFocus) area.current?.focus(); }, [autoFocus]);
  return <form className={`asg-composer${className ? ' ' + className : ''}`} onSubmit={event => { event.preventDefault(); if (!sendDisabled) onSend(); }}>
    {attachments}
    <label className="asg-sr-only" htmlFor="asg-composer-input">{ariaLabel}</label>
    <textarea ref={area} id="asg-composer-input" aria-label={ariaLabel} placeholder={placeholder} value={value} rows={1} disabled={disabled} readOnly={readOnly}
      onPaste={onPaste}
      onChange={event => { onChange(event.target.value); onCaret?.(event.target.selectionStart); }}
      onSelect={event => onCaret?.(event.currentTarget.selectionStart)}
      onKeyDown={event => {
        if (onInputKeyDown?.(event)) { event.preventDefault(); return; }
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!sendDisabled) onSend(); }
      }} />
    <div className="asg-composer-footer">
      <div className="asg-composer-controls">{controls}</div>
      <span className="asg-composer-spacer" />
      {status && <span className="asg-draft-status">{status}</span>}
      {onStop && <button type="button" className="asg-stop" aria-label="Stop the agent" title="Stop the agent (Ctrl+C)" disabled={stopDisabled} onClick={onStop}><Square size={10} fill="currentColor" aria-hidden="true" /></button>}
      <button type="submit" className="asg-send" aria-label="Send message" title="Send (Enter) — Shift+Enter for a new line" disabled={sendDisabled}>{sending ? <Loader2 size={16} className="asg-spin" aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}</button>
    </div>
  </form>;
};
