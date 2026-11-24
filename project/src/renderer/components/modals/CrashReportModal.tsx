import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useState } from 'react';
import { X, AlertTriangle, FolderOpen, Save } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import type { PendingCrash } from '../../../shared/types';

interface CrashReportModalProps {
  pending: PendingCrash;
  onClose: () => void;
}

export const CrashReportModal: React.FC<CrashReportModalProps> = ({ pending, onClose }) => {
  useSuppressNativeOverlay(!!pending);
  const { addToast } = useToastStore();
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') void handleDismiss(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const handleDismiss = async () => {
    try { await window.spalestudio.crashDismiss?.(); } catch { }
    onClose();
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await window.spalestudio.crashSaveReport({ message });
      if (res?.ok) {
        addToast('success', 'The report was saved on this computer.');
        await handleDismiss();
      } else {
        addToast('error', res?.error || 'Could not write the report');
      }
    } catch (err) {
      addToast('error', (err as Error)?.message || 'Could not write the report');
    } finally {
      setSaving(false);
    }
  };

  const lastLine = [...(pending.lines ?? [])].reverse().find((l) => /gone|crash/i.test(l));

  return (
    <div className="modal-overlay" onClick={handleDismiss}>
      <div className="crash-modal animate-scale-in" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <button className="about-close" onClick={handleDismiss} aria-label="Close">
          <X size={18} />
        </button>

        <div className="crash-modal-head">
          <span className="crash-modal-icon"><AlertTriangle size={20} /></span>
          <div>
            <div className="crash-modal-title">SpaleStudio closed unexpectedly</div>
            <div className="crash-modal-sub">
              {pending.startedAt
                ? `That run started ${new Date(pending.startedAt).toLocaleString()}.`
                : 'The last run did not shut down cleanly.'}
              {pending.dumps > 0
                && ` ${pending.dumps} crash dump${pending.dumps === 1 ? '' : 's'} kept.`}
            </div>
          </div>
        </div>

        {lastLine && <div className="crash-modal-evidence">{lastLine}</div>}

        <label className="crash-modal-label" htmlFor="crash-message">
          What were you doing when it happened?
        </label>
        <textarea
          id="crash-message"
          className="crash-modal-textarea"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Six agents open, dragged a terminal onto another one, everything vanished…"
          rows={5}
          autoFocus
        />

        <p className="crash-modal-note">
          The report is a file in the Reports folder of this computer: what you write here, the version you run and your operating system. Nothing is sent.
        </p>

        <div className="crash-modal-actions">
          <button className="btn btn-secondary" onClick={() => void window.spalestudio.crashOpenFolder?.()}>
            <FolderOpen size={14} /> Open folder
          </button>
          <div className="crash-modal-actions-right">
            <button className="btn btn-secondary" onClick={handleDismiss}>Not now</button>
            <button
              className="btn btn-primary"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              <Save size={14} /> {saving ? 'Saving…' : 'Save report'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CrashReportModal;
