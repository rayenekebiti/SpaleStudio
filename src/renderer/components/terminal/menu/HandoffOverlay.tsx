import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Check, X } from 'lucide-react';
import { renderMarkdown } from '../../../lib/sanitize-html';

export type HandoffPhase = 'generating' | 'complete' | 'error';

export interface HandoffOverlayProps {
  agentName: string;
  phase: HandoffPhase;
  status: string;
  content: string;
  error?: string | null;
  onClose: () => void;
}

export const HandoffOverlay: React.FC<HandoffOverlayProps> = ({
  agentName, phase, status, content, error, onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  const html = useMemo(() => (content ? renderMarkdown(content) : ''), [content]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || phase !== 'generating' || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [html, phase]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = () => {
    if (!content) return;
    window.spalestudio.clipboardWriteText(content);
    setCopied(true);
  };

  const pillLabel = phase === 'generating' ? 'Generating' : phase === 'complete' ? 'Complete' : 'Error';

  return (
    <div
      className="handoff-overlay"
      role="dialog"
      aria-label={`Handoff via ${agentName}`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
    >
      <div className="handoff-head">
        <span className="handoff-title">Handoff via {agentName}</span>
        <span className={`handoff-pill ${phase}`}>
          <span className="handoff-pill-dot" aria-hidden="true" />
          {pillLabel}
        </span>
        {phase === 'generating' && status && <span className="handoff-status">{status}</span>}
        <div className="handoff-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={copy}
            disabled={!content}
            title="Copy the handoff Markdown"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? 'Copied' : 'Copy to clipboard'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose} title="Close">
            <X size={13} />
            Close
          </button>
        </div>
      </div>
      <div
        ref={bodyRef}
        className="handoff-body"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {phase === 'error' && error && <div className="handoff-error">{error}</div>}
        {html
          ? <div dangerouslySetInnerHTML={{ __html: html }} />
          : phase === 'generating' && <div className="handoff-empty">{status || 'Waiting for the first line…'}</div>}
        {phase === 'generating' && <span className="handoff-cursor" aria-hidden="true">▌</span>}
      </div>
    </div>
  );
};
