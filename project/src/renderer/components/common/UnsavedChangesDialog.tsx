import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../lib/i18n-runtime';
import { AlertTriangle } from 'lucide-react';


export type UnsavedChoice = 'save' | 'discard' | 'cancel';

interface DialogProps {
  title: string;
  message: string;
  detail?: string;
  saveLabel: string;
  discardLabel: string;
  onChoose: (choice: UnsavedChoice) => void;
}

const UnsavedChangesDialog: React.FC<DialogProps> = ({
  title, message, detail, saveLabel, discardLabel, onChoose,
}) => {
  useSuppressNativeOverlay(true);
  const saveRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    saveRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onChoose('cancel');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onChoose]);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onChoose('cancel'); }}
    >
      <div className="modal" style={{ maxWidth: 460 }} role="alertdialog" aria-modal="true">
        <div className="modal-header">
          <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} style={{ color: 'var(--warning)' }} />
            {title}
          </div>
        </div>
        <div className="modal-body">
          <p style={{ fontSize: 13, lineHeight: 1.5 }}>{message}</p>
          {detail && (
            <p style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--text-tertiary)', marginTop: 8 }}>
              {detail}
            </p>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={() => onChoose('cancel')}>Cancel</button>
          <button className="btn btn-secondary" onClick={() => onChoose('discard')}>{discardLabel}</button>
          <button ref={saveRef} className="btn btn-primary" onClick={() => onChoose('save')}>{saveLabel}</button>
        </div>
      </div>
    </div>
  );
};

export function confirmUnsavedChanges(opts: {
  title?: string;
  message: string;
  detail?: string;
  saveLabel?: string;
  discardLabel?: string;
}): Promise<UnsavedChoice> {
  return new Promise<UnsavedChoice>((resolve) => {
    const host = document.createElement('div');
    host.className = 'unsaved-changes-dialog-host';
    document.body.appendChild(host);
    const root = createRoot(host);

    let settled = false;
    const finish = (choice: UnsavedChoice) => {
      if (settled) return;
      settled = true;
      setTimeout(() => {
        root.unmount();
        host.remove();
      }, 0);
      resolve(choice);
    };

    root.render(
      <LanguageProvider>
        <UnsavedChangesDialog
          title={opts.title ?? 'Unsaved changes'}
          message={opts.message}
          detail={opts.detail}
          saveLabel={opts.saveLabel ?? 'Save'}
          discardLabel={opts.discardLabel ?? "Don't Save"}
          onChoose={finish}
        />
      </LanguageProvider>
    );
  });
}
