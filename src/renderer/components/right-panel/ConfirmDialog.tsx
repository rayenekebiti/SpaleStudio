import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';


export type ConfirmAnswer = 'save' | 'discard' | 'cancel';

export interface ConfirmRequest {
  title: string;
  body: string;
  saveLabel?: string;
  discardLabel?: string;
  cancelLabel?: string;
}

interface Pending extends ConfirmRequest {
  resolve: (a: ConfirmAnswer) => void;
}

export function useConfirm(): [React.ReactNode, (req: ConfirmRequest) => Promise<ConfirmAnswer>] {
  const [pending, setPending] = useState<Pending | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);

  const ask = useCallback((req: ConfirmRequest) => new Promise<ConfirmAnswer>((resolve) => {
    setPending({ ...req, resolve });
  }), []);

  const answer = useCallback((a: ConfirmAnswer) => {
    setPending((p) => { p?.resolve(a); return null; });
  }, []);

  useEffect(() => {
    if (!pending) return;
    saveRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answer('cancel'); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [pending, answer]);

  const node = pending ? createPortal(
    <div className="rp-dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) answer('cancel'); }}>
      <div className="rp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="rp-dialog-title" aria-describedby="rp-dialog-body">
        <div className="rp-dialog-title" id="rp-dialog-title">{pending.title}</div>
        <div className="rp-dialog-body" id="rp-dialog-body">{pending.body}</div>
        <div className="rp-dialog-actions">
          <button type="button" className="rp-btn rp-btn-ghost" onClick={() => answer('cancel')}>{pending.cancelLabel ?? 'Cancel'}</button>
          <button type="button" className="rp-btn rp-btn-secondary" onClick={() => answer('discard')}>{pending.discardLabel ?? 'Discard'}</button>
          <button type="button" className="rp-btn rp-btn-primary" ref={saveRef} onClick={() => answer('save')}>{pending.saveLabel ?? 'Save'}</button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null;

  return [node, ask];
}
