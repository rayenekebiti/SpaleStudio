import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Popover } from '../common/Popover';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';

export interface EffortLevel { id: string; title?: string; detail?: string; isDefault?: boolean }

const RANK: Record<string, number> = { off: 0, none: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6, ultra: 7 };
const QUIET = new Set(['off', 'none']);
const HOT = new Set(['high', 'xhigh', 'max', 'ultra']);

export function effortTint(level: string): string {
  if (QUIET.has(level)) return '#9bdbf7';
  if (level === 'minimal' || level === 'low') return '#8de3ae';
  if (HOT.has(level)) return '#ffa48c';
  return '#fcd27e';
}

function effortFlow(level: string): [string, string, string] {
  if (QUIET.has(level)) return ['#2aa7e0', '#22d3ee', '#5b8cff'];
  if (level === 'minimal' || level === 'low') return ['#22b45a', '#14b8a6', '#84cc16'];
  if (HOT.has(level)) return ['#e8502e', '#f43f5e', '#f97316'];
  return ['#e59a0c', '#f97316', '#facc15'];
}

// How fast the colour runs along the fill: slower for a quiet level, faster for a hot one. It is a playback rate
// of one running animation and not its duration, because a duration changed mid-run throws the colours elsewhere.
function flowRate(level: string): number {
  if (QUIET.has(level)) return 0.5;
  if (level === 'minimal' || level === 'low') return 0.7;
  if (HOT.has(level)) return 1.4;
  return 1;
}

const HINT: Record<string, string> = {
  off: 'Answers right away, no thinking.',
  none: 'Answers right away, no thinking.',
  minimal: 'Barely thinks before answering.',
  low: 'Thinks briefly before answering.',
  medium: 'Thinks as needed, then answers.',
  high: 'Thinks long. For hard tasks.',
  xhigh: 'Thinks even longer. For the hardest tasks.',
  max: 'Thinks as long as it needs.',
  ultra: 'Thinks as long as it needs and hands work out.',
};

export const effortTitle = (level: EffortLevel | undefined, id: string): string =>
  CHAT_EFFORT_LABEL[id]?.title ?? level?.title ?? id;

function fraction(level: string, steps: string[]): number {
  if (steps.length < 2) return 1;
  const at = steps.indexOf(level);
  if (at >= 0) return at / (steps.length - 1);
  const want = RANK[level.toLowerCase()];
  if (want === undefined) return 0.5;
  let near = 0;
  steps.forEach((step, i) => { if (Math.abs((RANK[step] ?? 3) - want) < Math.abs((RANK[steps[near]] ?? 3) - want)) near = i; });
  return near / (steps.length - 1);
}

const quiet = (steps: string[]) => QUIET.has(steps[0] ?? '');
const segmentsOf = (steps: string[]) => Math.min(7, Math.max(1, quiet(steps) ? steps.length - 1 : steps.length));
function fillOf(level: string, steps: string[]): number {
  const at = fraction(level, steps);
  return quiet(steps) || steps.length < 2 ? at : (at * (steps.length - 1) + 1) / steps.length;
}

function hex(color: string): [number, number, number] {
  if (!color.startsWith('#')) {
    const parts = color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
    return [parts[0] ?? 138, parts[1] ?? 138, parts[2] ?? 138];
  }
  const n = parseInt(color.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(a: string, b: string, t: number): string {
  const x = hex(a), y = hex(b), k = Math.min(1, Math.max(0, t));
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(',')})`;
}

const backOut = (t: number, s = 1.6) => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function useNeedle(target: number, color: string): { needle: number; tint: string } {
  const [shown, setShown] = useState({ needle: target, tint: color });
  const from = useRef(shown);
  from.current = shown;
  useEffect(() => {
    if (reducedMotion()) { setShown({ needle: target, tint: color }); return undefined; }
    const start = performance.now();
    const n0 = from.current.needle;
    const c0 = from.current.tint;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 460);
      setShown({ needle: n0 + (target - n0) * backOut(t), tint: t >= 1 ? color : mix(c0, color, t) });
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, color]);
  return shown;
}

export const EffortGlyph: React.FC<{ level: string; steps: string[]; size?: number; known?: boolean }> = ({ level, steps, size = 18, known = true }) => {
  const color = known ? effortTint(level) : '#8a8a8a';
  const { needle, tint } = useNeedle(known ? fillOf(level, steps) : 0.5, color);
  const segs = segmentsOf(steps);
  const r = 8.8, cx = 11, cy = 14.1;
  const gap = segs >= 5 ? 10 : 14;
  const sweep = (180 - gap * (segs - 1)) / segs;
  const point = (deg: number, radius = r) => {
    const rad = deg * Math.PI / 180;
    return `${(cx + radius * Math.cos(rad)).toFixed(2)} ${(cy + radius * Math.sin(rad)).toFixed(2)}`;
  };
  const arc = (from: number, span: number) => `M ${point(from)} A ${r} ${r} 0 0 1 ${point(from + span)}`;
  const angle = 180 + 180 * Math.min(1.04, Math.max(-0.04, needle));
  return <svg className="effort-glyph" width={size} height={size} viewBox="0 0 22 22" aria-hidden="true">
    {Array.from({ length: segs }, (_, i) => {
      const start = 180 + i * (sweep + gap);
      const fill = Math.min(1, Math.max(0, needle * segs - i));
      return <g key={i}>
        <path d={arc(start, sweep)} className="effort-glyph-track" />
        {fill > 0.02 && <path d={arc(start, sweep * fill)} stroke={tint} className="effort-glyph-lit" />}
      </g>;
    })}
    <line x1={cx} y1={cy} x2={point(angle, r * 0.62).split(' ')[0]} y2={point(angle, r * 0.62).split(' ')[1]} className="effort-glyph-needle" />
    <circle cx={cx} cy={cy} r={2.2} className="effort-glyph-hub" />
  </svg>;
};

const EffortPanel: React.FC<{ levels: EffortLevel[]; value: string; onPick: (id: string) => void; onDone: () => void }> = ({ levels, value, onPick, onDone }) => {
  const steps = levels.map(level => level.id);
  const last = Math.max(1, steps.length - 1);
  // -1 while no level is known: nothing is lit and no level is named, so the dial never claims one the agent is not on.
  const start = steps.indexOf(value);
  const [shown, setShown] = useState(start);
  const [drag, setDrag] = useState<number | null>(null);
  const committed = useRef(start);
  const track = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  // Where the pointer went down, until it has moved far enough to be a drag: a plain click slides to its level.
  const press = useRef<number | null>(null);
  // The dial stays open after a pick, to be set again or read: it closes on Escape, Enter or a click elsewhere.
  useEffect(() => {
    const frame = requestAnimationFrame(() => track.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  // A level that changes while the dial is open (the agent answered, another face set it) moves the dial too.
  useEffect(() => {
    if (start === committed.current) return;
    committed.current = start;
    if (press.current === null) { setShown(start); setDrag(null); }
  }, [start]);
  const none = shown < 0;
  const id = none ? '' : steps[shown] ?? value;
  const level = none ? undefined : levels[shown];
  const [c0, c1, c2] = effortFlow(id);

  const geometry = () => {
    const box = track.current?.getBoundingClientRect();
    if (!box) return null;
    const d = box.height;
    return { box, d, span: Math.max(1, box.width - d) };
  };
  const nearest = (x: number) => {
    const g = geometry();
    if (!g) return shown;
    return Math.min(steps.length - 1, Math.max(0, Math.round((x - g.box.left - g.d / 2) / g.span * last)));
  };
  const settle = (i: number) => {
    press.current = null;
    setShown(i); setDrag(null);
    if (i !== committed.current) {
      committed.current = i;
      onPick(steps[i]);
    }
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press.current = e.clientX;
    setShown(nearest(e.clientX));
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (press.current === null) return;
    if (drag === null && Math.abs(e.clientX - press.current) < 3) return;
    const g = geometry();
    if (!g) return;
    setDrag(Math.min(g.box.width - g.d / 2, Math.max(g.d / 2, e.clientX - g.box.left)));
    setShown(nearest(e.clientX));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (press.current === null) return;
    settle(nearest(e.clientX));
  };
  const onPointerCancel = () => {
    if (press.current === null) return;
    press.current = null;
    setShown(committed.current); setDrag(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? shown + 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? (none ? steps.length - 1 : shown - 1)
        : e.key === 'Home' ? 0 : e.key === 'End' ? steps.length - 1 : null;
    if (next === null) { if (e.key === 'Enter') { e.preventDefault(); onDone(); } return; }
    e.preventDefault();
    settle(Math.min(steps.length - 1, Math.max(0, next)));
  };
  const at = (i: number) => `calc(var(--effort-d) / 2 + (100% - var(--effort-d)) * ${i / last})`;
  const thumb = drag !== null ? `${drag}px` : at(Math.max(0, shown));
  const empty = none && drag === null;
  const style = { '--effort-c0': c0, '--effort-c1': c1, '--effort-c2': c2 } as React.CSSProperties;
  const rate = flowRate(id);
  useEffect(() => {
    const animations = typeof fill.current?.getAnimations === 'function' ? fill.current.getAnimations({ subtree: true }) : [];
    for (const animation of animations) { try { animation.updatePlaybackRate(rate); } catch { /* an animation that has ended takes no rate */ } }
  }, [rate, empty]);
  return <div className="effort-panel" style={style}>
    {none
      ? <div className="effort-word">Effort</div>
      : <div className="effort-word"><span key={id} className="effort-word-level" style={{ color: effortTint(id) }}>{effortTitle(level, id)}</span> effort</div>}
    <p className="effort-hint" key={`hint-${id}`}>{none ? 'Not set from here yet. The agent is on its own default until you pick a level.' : HINT[id] ?? level?.detail ?? CHAT_EFFORT_LABEL[id]?.detail ?? ''}</p>
    <div ref={track} className={`effort-track${drag !== null ? ' effort-track--drag' : ''}`} role="slider" tabIndex={0}
      aria-label="Reasoning effort" aria-valuemin={0} aria-valuemax={steps.length - 1} aria-valuenow={Math.max(0, shown)} aria-valuetext={none ? 'Not set' : effortTitle(level, id)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onKeyDown={onKeyDown}>
      {!empty && <div ref={fill} className="effort-fill" style={{ width: `calc(${thumb} + var(--effort-d) / 2)` }} />}
      {steps.map((step, i) => <span key={step} className={`effort-dot${i <= shown ? ' effort-dot--lit' : ''}`} style={{ left: at(i) }} />)}
      {!empty && <span className="effort-thumb" style={{ left: thumb }} />}
    </div>
    <div className="effort-scale" aria-hidden="true">
      {levels.map((step, i) => <button type="button" tabIndex={-1} key={step.id} className={i === shown ? 'effort-scale--on' : ''} style={{ left: at(i) }}
        onClick={() => settle(i)}>{effortTitle(step, step.id)}</button>)}
    </div>
  </div>;
};

export const EffortChip: React.FC<{
  label?: string;
  value: string;
  levels: EffortLevel[];
  onSelect: (id: string) => void;
  disabled?: boolean;
  help?: string;
}> = ({ label = 'Reasoning effort', value, levels, onSelect, disabled, help }) => {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const steps = levels.map(level => level.id);
  const fallback = levels.find(level => level.isDefault)?.id ?? '';
  const current = value || fallback;
  const known = !!current && steps.includes(current);
  const text = current ? effortTitle(levels.find(level => level.id === current), current) : 'Effort';
  return <>
    <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={help ?? `${label}: ${text}`}
      className={`asg-chip asg-chip--effort${open ? ' asg-chip--open' : ''}`} disabled={disabled} onClick={() => setOpen(was => !was)}>
      <span className="asg-chip-icon asg-chip-icon--effort"><EffortGlyph level={current} steps={steps} known={known} /></span>
      <span className="asg-chip-label">{text}</span>
      <ChevronDown size={10} className="asg-chip-chevron" aria-hidden="true" />
    </button>
    {open && <Popover anchorRef={button} gap={6} className="effort-popover" role="dialog" aria-label={label} onClose={close}>
      <EffortPanel levels={levels} value={current} onPick={onSelect} onDone={close} />
    </Popover>}
  </>;
};
