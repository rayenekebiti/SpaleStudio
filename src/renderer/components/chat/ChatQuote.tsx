import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Quote } from 'lucide-react';

// Quote a selection into the next message: the action T3 Code offers on selected
// assistant text (apps/web/src/components/chat/AssistantSelectionToolbar.tsx),
// Copyright (c) 2026 T3 Tools Inc., MIT licence. See THIRD-PARTY-NOTICES.md.

const TOOLBAR_HEIGHT = 30;

function answerSelection(host: HTMLElement): { text: string; top: number; left: number } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const within = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest('.chat-markdown');
  const start = within(range.startContainer), end = within(range.endContainer);
  if (!start || start !== end || !host.contains(start)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const rect = range.getBoundingClientRect();
  return { text, top: Math.max(8, rect.top - TOOLBAR_HEIGHT - 6), left: Math.max(8, Math.min(rect.left + rect.width / 2 - 34, window.innerWidth - 84)) };
}

export const ChatQuote: React.FC<{ host: React.RefObject<HTMLDivElement>; onQuote: (text: string) => void }> = ({ host, onQuote }) => {
  const [found, setFound] = useState<{ text: string; top: number; left: number } | null>(null);
  const pressing = useRef(false);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const read = () => { if (!pressing.current) setFound(answerSelection(node)); };
    const press = () => { pressing.current = true; setFound(null); };
    const release = () => { pressing.current = false; window.setTimeout(read, 0); };
    const clear = () => setFound(null);
    node.addEventListener('pointerdown', press);
    document.addEventListener('pointerup', release);
    document.addEventListener('selectionchange', read);
    node.addEventListener('scroll', clear, { passive: true });
    return () => {
      node.removeEventListener('pointerdown', press);
      document.removeEventListener('pointerup', release);
      document.removeEventListener('selectionchange', read);
      node.removeEventListener('scroll', clear);
    };
  }, [host]);
  if (!found) return null;
  return createPortal(
    <button type="button" className="chat-quote" style={{ top: found.top, left: found.left }} aria-label="Quote in message"
      onPointerDown={event => event.preventDefault()}
      onClick={() => { onQuote(found.text); window.getSelection()?.removeAllRanges(); setFound(null); }}>
      <Quote size={12} aria-hidden="true" />Quote
    </button>, document.body);
};
