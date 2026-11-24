import React, { useState } from 'react';
import { useSettingsStore } from '../../stores/settings-store';
import { clearLocalTechnicalHistory, configureLocalTechnicalHistory, readLocalTechnicalHistory } from '../../lib/local-technical-history';

export const LocalDiagnosticsSection: React.FC = () => {
  const loaded = useSettingsStore(s => s.loaded);
  const enabled = useSettingsStore(s => s.loaded && s.settings.privacy?.localDiagnostics === true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const change = async () => {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const saved: unknown = await window.spalestudio.saveSettings({ privacy: { localDiagnostics: !enabled } });
      if (saved !== true) throw new Error('The local recording preference could not be saved.');
      useSettingsStore.setState(s => ({ settings: { ...s.settings, privacy: { ...s.settings.privacy, localDiagnostics: !enabled } } }));
      configureLocalTechnicalHistory(!enabled);
    } catch { setMessage('The preference could not be saved. Try again.'); }
    finally { setBusy(false); }
  };
  const exportHistory = () => {
    const snapshot = readLocalTechnicalHistory();
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'spalestudio-technical-history.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(`Exported ${snapshot.events.length} local technical events.`);
  };
  return <>
    <div className="settings-group-label">On this computer</div>
    <div className="settings-row privacy-row">
      <div>
        <div className="settings-row-label">Technical history</div>
        <div className="settings-row-desc">
          Keeps the last 24 hours of technical events, such as workspace changes and terminal starts, to help find a problem. Nothing is sent.
        </div>
        <div className="settings-promise">Never a prompt, terminal text, a name, a path or an account ID.</div>
        <div className="privacy-actions">
          <button type="button" className="btn btn-secondary btn-sm" disabled={!enabled || busy} onClick={exportHistory}>Export history</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { clearLocalTechnicalHistory(); setMessage('Local history cleared.'); }}>Clear history</button>
          <span className="privacy-fine">Up to 10,000 events, stored unencrypted. Turning it off clears it.</span>
        </div>
        {message && <div className="privacy-status" role="status">{message}</div>}
      </div>
      <button type="button" role="switch" aria-label="Record local technical history" aria-checked={enabled} className={`toggle ${enabled ? 'active' : ''}`} disabled={busy || !loaded} onClick={() => void change()}><div className="toggle-thumb" /></button>
    </div>
  </>;
};
