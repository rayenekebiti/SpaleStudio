import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { CliOptionCapability } from '../../../shared/types';
import { useCliCaps } from '../../stores/cli-caps-store';
import { Popover } from '../common/Popover';

interface Props {
  cliId: string;
  kind: 'model' | 'effort';
  value: string | undefined;
  model?: string;
  disabled?: boolean;
  onChange: (value: string | undefined) => void;
  variant?: 'select' | 'picker' | 'compact';
  mixed?: boolean;
}

const OTHER = ' other';

function useChoice(cliId: string, kind: 'model' | 'effort', model?: string) {
  const caps = useCliCaps(cliId);
  const cap: CliOptionCapability | null | undefined = caps?.[kind];
  const label = kind === 'model' ? 'Model' : 'Effort';
  const chosen = (model ?? '').trim();
  const perModel = kind === 'effort' && cap?.perModel && chosen ? cap.perModel[chosen] : undefined;
  const options = useMemo(() => {
    if (!cap) return [] as string[];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of perModel ?? [...cap.choices, ...cap.suggestions]) {
      const k = v.trim();
      if (k && !seen.has(k)) { seen.add(k); out.push(k); }
    }
    return out;
  }, [cap, perModel]);
  const unavailable = !caps
    ? 'Asking the CLI…'
    : caps.pending
      ? 'Reading the CLI…'
      : !caps.installed
        ? 'Install the CLI to see what it offers'
        : !cap
          ? (kind === 'effort' && caps.partial ? 'Reading the CLI…' : `No ${label.toLowerCase()} option`)
          : cap.via === 'env-config' && !chosen
            ? 'Pick a model first'
            : perModel && perModel.length === 0
              ? 'This model takes no effort setting'
              : null;
  const title = cap
    ? `${cap.flag}${cap.configKey ? ` ${cap.configKey}=…` : ''}${caps?.version ? ` · ${caps.version}` : ''}${cap.help ? `\n${cap.help}` : ''}`
    : undefined;
  return { cap, label, options, unavailable, title };
}

const SelectField: React.FC<Props> = ({ cliId, kind, value, disabled, onChange, model }) => {
  const { label, options, unavailable, title } = useChoice(cliId, kind, model);
  const current = (value ?? '').trim();
  const custom = current !== '' && !options.includes(current);
  const [typing, setTyping] = useState(false);
  useEffect(() => { if (!custom) setTyping(false); }, [custom]);

  if (unavailable) {
    return <label title={unavailable}>{label}<select disabled aria-label={`${label}: ${unavailable}`}><option>{unavailable}</option></select></label>;
  }
  if (typing || custom) {
    return (
      <label title={title}>
        {label}
        <input
          type="text"
          value={current}
          placeholder={`As ${cliId} spells it`}
          disabled={disabled}
          spellCheck={false}
          autoFocus={typing}
          onChange={(e) => onChange(e.target.value.trim() || undefined)}
          onKeyDown={(e) => { if (e.key === 'Escape') { onChange(undefined); setTyping(false); } }}
          onBlur={() => { if (current === '') setTyping(false); }}
        />
      </label>
    );
  }
  return (
    <label title={title}>
      {label}
      <select
        value={current}
        disabled={disabled}
        onChange={(e) => { const v = e.target.value; if (v === OTHER) { setTyping(true); return; } onChange(v || undefined); }}
      >
        <option value="">Default</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
        <option value={OTHER}>Other…</option>
      </select>
    </label>
  );
};

const ChoiceMenu: React.FC<{
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  cliId: string;
  label: string;
  options: string[];
  current: string | null;
  matchWidth?: boolean;
  onPick: (value: string | undefined) => void;
  onClose: () => void;
}> = ({ anchorRef, cliId, label, options, current, matchWidth, onPick, onClose }) => {
  const [q, setQ] = useState('');
  const search = useRef<HTMLInputElement>(null);
  // The list is hidden until it has been placed, and a hidden box cannot take the focus: ask a frame later.
  useEffect(() => {
    const frame = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const needle = q.trim().toLowerCase();
  const list = needle ? options.filter((o) => o.toLowerCase().includes(needle)) : options;
  const typedIsNew = needle !== '' && !options.some((o) => o.toLowerCase() === needle);
  return (
    <Popover anchorRef={anchorRef} matchWidth={matchWidth} gap={6} className={`ssw-menu ssw-menu-float${matchWidth ? '' : ' ssw-compact-menu'}`} role="listbox" aria-label={`Choose ${label.toLowerCase()}`} onClose={onClose}>
      <div className="ssw-menu-head">Choose {label.toLowerCase()}</div>
      <div className="ssw-menu-search">
        <Search size={12} />
        <input
          ref={search}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search or type as ${cliId} spells it…`}
          aria-label={`Search ${label.toLowerCase()}s`}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); onPick(list[0] ?? (typedIsNew ? q.trim() : undefined)); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
          }}
        />
      </div>
      <div className="ssw-menu-list">
        {!needle && (
          <button type="button" role="option" aria-selected={current === ''} className={`ssw-menu-row${current === '' ? ' is-on' : ''}`} onClick={() => onPick(undefined)}>
            <span className="ssw-menu-row-mark">D</span>
            <span className="ssw-menu-row-text"><b>Default</b><span>What {cliId} would use on its own</span></span>
            {current === '' && <Check size={13} />}
          </button>
        )}
        {list.map((o) => (
          <button key={o} type="button" role="option" aria-selected={o === current} className={`ssw-menu-row${o === current ? ' is-on' : ''}`} onClick={() => onPick(o)}>
            <span className="ssw-menu-row-mark">{o.slice(0, 1).toUpperCase()}</span>
            <span className="ssw-menu-row-text"><b>{o}</b></span>
            {o === current && <Check size={13} />}
          </button>
        ))}
        {typedIsNew && (
          <button type="button" role="option" className="ssw-menu-row" onClick={() => onPick(q.trim())}>
            <span className="ssw-menu-row-mark">+</span>
            <span className="ssw-menu-row-text"><b>{q.trim()}</b><span>Use it as typed</span></span>
          </button>
        )}
        {list.length === 0 && !typedIsNew && <div className="ssw-menu-empty">Nothing matches “{q.trim()}”</div>}
      </div>
    </Popover>
  );
};

const PickerField: React.FC<Props> = ({ cliId, kind, value, disabled, onChange, model, mixed }) => {
  const { label, options, unavailable, title } = useChoice(cliId, kind, model);
  const current = (value ?? '').trim();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const hint = unavailable ?? (mixed ? 'pick one for everyone' : current ? `${label.toLowerCase()} for this launch` : 'the CLI decides');

  return (
    <div className="ssw-picker">
      <label>{label}</label>
      <button ref={button} type="button" className="ssw-picker-btn" aria-expanded={open} disabled={disabled || !!unavailable} title={title} onClick={() => setOpen((o) => !o)}>
        <span className="ssw-menu-row-mark">{mixed ? '·' : (current || 'D').slice(0, 1).toUpperCase()}</span>
        <span className="ssw-picker-text"><b>{mixed ? 'Mixed' : current || 'Default'}</b><span>{hint}</span></span>
        {!unavailable && <ChevronDown size={13} />}
      </button>
      {open && <ChoiceMenu anchorRef={button} cliId={cliId} label={label} options={options} current={mixed ? null : current} matchWidth onPick={(v) => { onChange(v); setOpen(false); }} onClose={close} />}
    </div>
  );
};

const CompactField: React.FC<Props> = ({ cliId, kind, value, disabled, onChange, model }) => {
  const { label, options, unavailable, title } = useChoice(cliId, kind, model);
  const current = (value ?? '').trim();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => { setOpen(false); }, [cliId]);
  return (
    <>
      <button ref={button} type="button" className={`ssw-compact${unavailable ? ' is-off' : ''}`} data-kind={kind} aria-haspopup="listbox" aria-expanded={open} disabled={disabled || !!unavailable}
        title={unavailable ?? `${label}: ${current || 'Default'}${title ? `\n${title}` : ''}`} onClick={() => setOpen((o) => !o)}>
        <span>{label}</span><b>{unavailable ?? (current || 'Default')}</b>{!unavailable && <ChevronDown size={12} />}
      </button>
      {open && !unavailable && <ChoiceMenu anchorRef={button} cliId={cliId} label={label} options={options} current={current} onPick={(v) => { onChange(v); setOpen(false); }} onClose={close} />}
    </>
  );
};

export const CliChoiceField: React.FC<Props> = (props) => (
  props.variant === 'picker' ? <PickerField {...props} /> : props.variant === 'compact' ? <CompactField {...props} /> : <SelectField {...props} />
);
