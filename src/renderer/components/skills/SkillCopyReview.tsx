import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useSuppressNativeOverlay } from '../browser/browser-store';

export interface SkillCopyReviewProps {
  path: string;
  scope?: string;
  current: string;
  replacement: string;
  onApply: () => void;
  onClose: () => void;
  busy: boolean;
  error?: string;
}

const styles = `
.skr-overlay { position:fixed; inset:0; z-index:10000; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.62); }
.skr-dialog { width:100%; max-width:1000px; max-height:calc(100dvh - 32px); min-width:0; display:flex; flex-direction:column; overflow:hidden; border:1px solid var(--border-primary); border-radius:12px; background:var(--bg-primary); color:var(--text-primary); box-shadow:0 24px 80px rgba(0,0,0,.45); }
.skr-header { padding:20px 22px 14px; border-bottom:1px solid var(--border-secondary); }
.skr-title { margin:0 0 8px; font-size:18px; font-weight:650; }
.skr-description { margin:0; font-size:13px; line-height:1.5; color:var(--text-secondary); }
.skr-scope { margin:12px 0 4px; font-size:12px; font-weight:600; }
.skr-path { display:block; margin-top:8px; overflow-wrap:anywhere; font-size:12px; line-height:1.5; color:var(--text-secondary); user-select:text; }
.skr-content { overflow:auto; padding:18px 22px; min-height:0; }
.skr-panes { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; }
.skr-pane { min-width:0; }
.skr-pane h3 { margin:0 0 8px; font-size:12px; font-weight:600; }
.skr-pane pre { margin:0; padding:12px; height:clamp(140px,38vh,400px); overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; font-family:var(--font-mono); font-size:12px; line-height:1.6; border:1px solid var(--border-secondary); border-radius:6px; background:var(--bg-secondary); }
.skr-error { margin:14px 0 0; color:var(--danger, #f87171); font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
.skr-footer { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:10px; padding:14px 22px; border-top:1px solid var(--border-secondary); }
.skr-progress { margin-right:auto; font-size:13px; color:var(--text-secondary); }
.skr-dialog :focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
@media (max-width:680px) { .skr-overlay { padding:10px; } .skr-dialog { max-height:calc(100dvh - 20px); } .skr-header,.skr-content,.skr-footer { padding:14px; } .skr-panes { grid-template-columns:minmax(0,1fr); } .skr-pane pre { height:160px; } }
`;

export function SkillCopyReview({ path, scope, current, replacement, onApply, onClose, busy, error }: SkillCopyReviewProps) {
  useSuppressNativeOverlay(true);
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const latest = useRef({ busy, onClose });
  latest.current = { busy, onClose };

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (cancel.current?.disabled ? dialog.current : cancel.current)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!latest.current.busy) latest.current.onClose();
      } else if (event.key === 'Tab') {
        const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? []);
        const first = items[0], last = items[items.length - 1];
        if (!first) { event.preventDefault(); dialog.current?.focus(); return; }
        if (event.shiftKey && (document.activeElement === first || !items.includes(document.activeElement as HTMLElement))) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !items.includes(document.activeElement as HTMLElement))) {
          event.preventDefault(); first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return createPortal(
    <div className="skr-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <style>{styles}</style>
      <div ref={dialog} className="skr-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} aria-busy={busy} tabIndex={-1}>
        <header className="skr-header">
          <h2 className="skr-title" id={`${id}-title`}>Review this skill copy</h2>
          <p className="skr-description" id={`${id}-description`}>Compare the saved content with the replacement before applying it to the selected copy.</p>
          {scope && <p className="skr-scope">Selected scope: {scope}</p>}
          <code className="skr-path">{path}</code>
        </header>
        <div className="skr-content">
          <div className="skr-panes">
            <section className="skr-pane" aria-labelledby={`${id}-current`}>
              <h3 id={`${id}-current`}>Current content</h3>
              <pre tabIndex={0} aria-labelledby={`${id}-current`}>{current}</pre>
            </section>
            <section className="skr-pane" aria-labelledby={`${id}-replacement`}>
              <h3 id={`${id}-replacement`}>Replacement content</h3>
              <pre tabIndex={0} aria-labelledby={`${id}-replacement`}>{replacement}</pre>
            </section>
          </div>
          {error && <p className="skr-error" role="alert">{error}</p>}
        </div>
        <footer className="skr-footer">
          {busy && <span className="skr-progress" role="status">Replacing this copy…</span>}
          <button ref={cancel} type="button" className="btn btn-ghost" disabled={busy} onClick={() => { if (!busy) onClose(); }}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || !!error} onClick={() => { if (!busy && !error) onApply(); }}>{busy ? 'Replacing…' : 'Replace this copy'}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
