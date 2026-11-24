import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { FOLD_CODE_LINES, segmentMessage, type TranscriptSegment } from './transcript-blocks';
import { Ink, type StyledRun } from './transcript-replay';
import { ansiColor } from './terminal-palette';
import type { TerminalThemeColors } from '../../../shared/types';


export interface TranscriptMessageModel {
  key: number | string;
  kind: 'input' | 'output';
  text: string;
  lines?: StyledRun[][];
  cols?: number;
  screen?: boolean;
  label?: string;
}

const CopyBlock: React.FC<{ text: string }> = ({ text }) => {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setDone(false), 1600);
    } catch { }
  };
  return <button type="button" className="asg-block-copy" aria-label={done ? 'Copied' : 'Copy block'} onClick={event => { event.stopPropagation(); void copy(); }}>
    {done ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}<span>{done ? 'Copied' : 'Copy'}</span>
  </button>;
};

const blockLabel = (segment: TranscriptSegment): string =>
  segment.kind === 'screen' ? 'Terminal screen' : segment.language ? segment.language : 'Code';

const Painted: React.FC<{ lines: StyledRun[][]; palette: TerminalThemeColors; plain: string }> = ({ lines, palette, plain }) => {
  if (!lines.length) return <>{plain}</>;
  return <>{lines.map((runs, row) => <React.Fragment key={row}>
    {row > 0 && '\n'}
    {runs.map((run, index) => {
      const color = ansiColor(palette, run.f);
      const background = ansiColor(palette, run.b);
      const ink = run.m ?? 0;
      if (!color && !background && !ink) return run.t;
      const style: React.CSSProperties = {};
      if (color) style.color = color;
      if (background) style.background = background;
      if (ink & Ink.bold) style.fontWeight = 600;
      if (ink & Ink.dim) style.opacity = 0.65;
      if (ink & Ink.italic) style.fontStyle = 'italic';
      if (ink & Ink.underline) style.textDecoration = 'underline';
      return <span key={index} style={style}>{run.t}</span>;
    })}
  </React.Fragment>)}</>;
};

const TranscriptBlock: React.FC<{ segment: TranscriptSegment; current?: boolean; lines?: StyledRun[][]; palette: TerminalThemeColors }> = ({ segment, current, lines, palette }) => {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (segment.kind === 'screen' ? !!current : segment.lines <= FOLD_CODE_LINES);
  const setOpen = (next: (value: boolean) => boolean) => setChosen(next(open));
  return <div className={`asg-block asg-block--${segment.kind}`} data-open={open} style={{ ['--asg-cols' as string]: segment.cols }}>
    <div className="asg-block-head">
      <button type="button" className="asg-block-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <ChevronRight size={12} aria-hidden="true" />
        <span className="asg-block-name">{blockLabel(segment)}</span>
        <span className="asg-block-lines">{segment.lines} {segment.lines === 1 ? 'line' : 'lines'}</span>
      </button>
      <CopyBlock text={segment.text} />
    </div>
    <div className="asg-block-body">
      <div>
        <pre className="asg-fixed"><Painted lines={lines ?? []} palette={palette} plain={segment.text} /></pre>
      </div>
    </div>
  </div>;
};

export const TranscriptMessage = memo<{ message: TranscriptMessageModel; palette: TerminalThemeColors; current?: boolean; className?: string }>(({ message, palette, current, className }) => {
  const segments = useMemo(
    () => message.kind === 'output' ? segmentMessage(message.key, message.text, !!message.screen) : [],
    [message.key, message.text, message.screen, message.kind],
  );
  if (message.kind === 'input') return <article className={`asg-user-message${className ? ' ' + className : ''}`}>{message.label && <span className="asg-message-label">{message.label}</span>}<pre>{message.text}</pre></article>;
  const label = message.label ?? 'Terminal';
  const painted = (segment: TranscriptSegment) => message.lines?.slice(segment.from, segment.to);
  return <article className={`asg-output-message${className ? ' ' + className : ''}`}>
    {segments[0]?.kind === 'text' && <span className="asg-message-label">{label}</span>}
    {segments.map(segment => segment.kind === 'text'
      ? <pre key={segment.id} className="asg-flow"><Painted lines={painted(segment) ?? []} palette={palette} plain={segment.text} /></pre>
      : <TranscriptBlock key={segment.id} segment={segment} current={current} lines={painted(segment)} palette={palette} />)}
  </article>;
});
TranscriptMessage.displayName = 'TranscriptMessage';
