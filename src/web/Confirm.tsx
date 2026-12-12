import React, { useEffect, useRef } from 'react';

/** Asks before something that cannot be taken back: discarding changes, deleting a file, closing an agent. */
export const Confirm: React.FC<{
  title: string;
  body: string;
  confirmLabel: string;
  busy?: boolean;
  problem?: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ title, body, confirmLabel, busy, problem, onConfirm, onCancel }) => {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <div className="web-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <div className="web-dialog" role="alertdialog" aria-modal="true" aria-labelledby="web-dialog-title" aria-describedby="web-dialog-body"
        onKeyDown={(event) => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onCancel(); } }}>
        <h2 id="web-dialog-title">{title}</h2>
        <p id="web-dialog-body">{body}</p>
        {problem && <p className="web-problem" role="alert">{problem}</p>}
        <div className="web-dialog-actions">
          <button ref={cancel} type="button" className="web-button" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="web-button is-danger" disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
};
