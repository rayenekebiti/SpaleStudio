import React, { useEffect, useRef, useState } from 'react';
import { ComposerMenu } from './ComposerMenu';
import { detectComposerTrigger, replaceTrigger, type ComposerRow } from './chat-assist';

export interface SlashMenuOptions {
  text: string;
  onText: (value: string) => void;
  rows: ComposerRow[];
  disabled?: boolean;
  /** A row that is not a command of the agent's CLI was chosen. */
  onRun?: (row: ComposerRow) => void;
  /** The caret, for a composer that tracks its own. */
  caret?: number;
  /** Puts the caret back after a command is written in, for a composer that owns its textarea. */
  placeCaret?: (position: number) => void;
  className?: string;
}

export interface SlashMenu {
  menu: React.ReactNode;
  inputRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  onKey: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onCaret: (position: number) => void;
  open: boolean;
}

const noFile = () => { };

/** The "/" list of a message box: what is typed after the slash narrows it, and a chosen command is written into the message. */
export function useSlashMenu({ text, onText, rows, disabled, onRun, caret: givenCaret, placeCaret, className }: SlashMenuOptions): SlashMenu {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const keys = useRef<((event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean) | null>(null);
  const [ownCaret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState('');
  const typed = disabled || !rows.length ? null : detectComposerTrigger(text, givenCaret ?? ownCaret);
  const slash = typed?.kind === 'slash' ? typed : null;
  const key = slash ? `slash:${slash.start}` : '';
  const trigger = key && key === dismissed ? null : slash;
  useEffect(() => { if (!key) setDismissed(''); }, [key]);
  const choose = (row: ComposerRow) => {
    if (!trigger) return;
    const spaced = /^\s/.test(text.slice(trigger.end));
    const next = replaceTrigger(text, trigger, row.insert ? (spaced ? row.insert.trimEnd() : row.insert) : '');
    const at = next.cursor + (row.insert && spaced ? 1 : 0);
    onText(next.text);
    setCaret(at);
    if (placeCaret) placeCaret(at);
    else window.requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(at, at); });
    if (!row.insert) onRun?.(row);
  };
  if (!trigger) keys.current = null;
  const menu = <ComposerMenu trigger={trigger} commands={rows} root="" onCommand={choose} onFile={noFile} keys={keys} onDismiss={() => setDismissed(key)} className={className} />;
  return { menu, inputRef, onKey: event => keys.current?.(event) ?? false, onCaret: setCaret, open: !!trigger };
}
