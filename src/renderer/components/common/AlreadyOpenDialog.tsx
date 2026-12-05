import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../lib/i18n-runtime';
import { Files } from 'lucide-react';


export type AlreadyOpenChoice = 'switch' | 'window' | 'cancel';

interface DialogProps {
  fileName: string;
  onChoose: (choice: AlreadyOpenChoice, remember: boolean) => void;
}

const AlreadyOpenDialog: React.FC<DialogProps> = ({ fileName, onChoose }) => {
  useSuppressNativeOverlay(true);
  const goRef = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    goRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onChoose('cancel', false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onChoose]);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onChoose('cancel', false); }}
    >
      <div className="modal" style={{ maxWidth: 440 }} role="alertdialog" aria-modal="true">
        <div className="modal-header">
          <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Files size={16} style={{ color: 'var(--text-accent)' }} />
            {fileName} is already open
          </div>
        </div>

        <div className="modal-body">
          <p style={{ fontSize: 13, lineHeight: 1.5 }}>
            Go to the copy you already have, or open a second view of it in its own window.
          </p>
          <label className="ao-remember">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>Remember this and stop asking</span>
          </label>
        </div>

        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={() => onChoose('cancel', false)}>Cancel</button>
          <button className="btn btn-secondary" onClick={() => onChoose('window', remember)}>
            Open a second view
          </button>
          <button ref={goRef} className="btn btn-primary" onClick={() => onChoose('switch', remember)}>
            Go to it
          </button>
        </div>
      </div>
    </div>
  );
};

export function askAlreadyOpen(fileName: string): Promise<{ choice: AlreadyOpenChoice; remember: boolean }> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.className = 'already-open-dialog-host';
    document.body.appendChild(host);
    const root = createRoot(host);

    let settled = false;
    const finish = (choice: AlreadyOpenChoice, remember: boolean) => {
      if (settled) return;
      settled = true;
      setTimeout(() => { root.unmount(); host.remove(); }, 0);
      resolve({ choice, remember });
    };

    root.render(<LanguageProvider><AlreadyOpenDialog fileName={fileName} onChoose={finish} /></LanguageProvider>);
  });
}
