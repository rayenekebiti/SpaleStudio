import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { useSettingsStore } from '../../stores/settings-store';

const keptFor = (names: string[]) => (names.length === 1 ? `Kept for ${names[0]}.` : `Kept for ${names.length} computers: ${names.join(', ')}.`);

/**
 * Passwords typed at ssh's own question in a terminal: whether they are kept after SpaleStudio is closed, who they
 * are kept for, and forgetting them. Only names come here; the passwords never leave the native side.
 */
export const TypedPasswordsSection: React.FC = () => {
  const on = useSettingsStore((s) => !!s.settings.sshKeepTyped);
  const [names, setNames] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => {
    void Promise.resolve(window.spalestudio.sshTypedKept?.()).then((kept) => setNames(Array.isArray(kept) ? kept : [])).catch(() => setNames([]));
  }, []);
  useEffect(() => { read(); }, [read, on]);
  // A password is kept a little after its ssh took it, from outside this screen.
  useEffect(() => {
    if (!on) return undefined;
    const timer = setInterval(read, 5000);
    return () => clearInterval(timer);
  }, [on, read]);
  const forget = async () => {
    if (busy) return;
    setBusy(true);
    try { await window.spalestudio.sshTypedForget?.(); } catch { /* read below shows what is still kept */ }
    setBusy(false);
    read();
  };
  const set = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await useSettingsStore.getState().updateSettings({ sshKeepTyped: next });
      // Turned off: what was kept goes at once, not at some later start.
      if (!next) await window.spalestudio.sshTypedForget?.();
    } catch { /* the switch shows what was saved */ }
    setBusy(false);
    read();
  };
  return (
    <section className="sss-sec">
      <header className="sss-sec-hd"><h3>Passwords typed in a terminal</h3></header>
      <div className="sss-list">
        <label className="sss-line is-toggle">
          <span className="sss-glyph" aria-hidden="true"><KeyRound size={14} strokeWidth={1.8} /></span>
          <span className="sss-id">
            <b>Keep them after SpaleStudio is closed</b>
            <span className="sss-hint">
              {on
                ? 'A password you type when ssh asks for it is kept for that computer, protected for your Windows account like a saved computer’s password. A terminal that was inside that ssh comes back into it by itself.'
                : 'A password you type when ssh asks for it is forgotten when that ssh ends. After a restart the terminal goes back into its ssh and waits at the question for you.'}
            </span>
          </span>
          <input type="checkbox" className="sss-switch" checked={on} disabled={busy} aria-label="Keep passwords typed in a terminal after SpaleStudio is closed"
            onChange={(e) => { void set(e.target.checked); }} />
        </label>
        {names.length > 0 && (
          <div className="sss-line">
            <span className="sss-glyph" aria-hidden="true"><KeyRound size={14} strokeWidth={1.8} /></span>
            <span className="sss-id">
              <b>{keptFor(names)}</b>
              <span className="sss-hint">Passphrases, a jump host’s password and one-time codes are never kept.</span>
            </span>
            <button type="button" className="sss-btn is-ghost" disabled={busy} onClick={() => void forget()}><Trash2 size={13} />Forget</button>
          </div>
        )}
      </div>
    </section>
  );
};
