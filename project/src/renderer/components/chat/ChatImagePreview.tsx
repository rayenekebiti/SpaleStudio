import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';

export function ChatImagePreview({ name, src, text, onClose, onSave }: {
  name: string; src?: string; text?: string; onClose: () => void; onSave?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closingRef = useRef(false);
  const [closing, setClosing] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    timer.current = setTimeout(onClose, reduced ? 0 : 160);
  }, [onClose]);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { clearTimeout(timer.current); node?.close(); if (returnFocus.current?.isConnected) returnFocus.current.focus({preventScroll: true}); };
  }, []);
  return <dialog ref={dialog} className={`chat-preview-dialog${closing ? ' is-closing' : ''}`}
    aria-label={`${src ? 'Image' : 'File'} preview: ${name}`} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="chat-preview-header">
      <span title={name}>{name}</span>
      {onSave && <button type="button" onClick={onSave} aria-label={`Save ${name}`} title="Save attachment"><Download size={16} /></button>}
      <button type="button" onClick={close} aria-label="Close preview" title="Close (Esc)" autoFocus><X size={18} /></button>
    </div>
    {src ? <div className="chat-preview-stage">
      {failed ? <p role="status">This image could not be loaded.</p>
        : <img src={src} alt={name} draggable={false} onError={() => setFailed(true)} />}
    </div> : <pre>{text}</pre>}
  </dialog>;
}
