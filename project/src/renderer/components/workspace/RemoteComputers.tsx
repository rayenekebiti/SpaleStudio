import React, { useEffect, useState } from 'react';
import { ExternalLink, Folder, Globe, Monitor, Users, X } from 'lucide-react';
import { useRemoteStudio } from './RemoteStudio';
import { useSshComputers } from '../../stores/ssh-computers-store';
import type { SshComputer } from '../../lib/ssh-computers';
import { closeRemotePage, openRemotePage, refreshRemotePages, useRemotePagesStore } from '../../lib/ssh-remote';
import { RemoteExplorer } from './RemoteExplorer';
import { openInAppBrowser } from '../../lib/browser/open-url';
import { useDestinationStore } from '../../stores/destination-store';
import './ssh-sessions.css';

const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');

export const RemoteComputers: React.FC = () => {
  const computers = useSshComputers();
  const pages = useRemotePagesStore((state) => state.pages);
  useEffect(() => { void refreshRemotePages(); }, []);
  if (!computers.length) return <p className="sshs-empty">No computer saved yet. Save one from a new Space, under On another computer.</p>;
  return (
    <div className="rmc">
      {pages.length > 0 && (
        <ul className="sshs-list">
          {pages.map((page) => (
            <li key={page.localPort} className="sshs-row">
              <span className="sshs-box"><Globe size={14} /></span>
              <span className="sshs-who">
                <b>{page.computer} · localhost:{page.remotePort}</b>
                <span className="sshs-meta"><span>Here as 127.0.0.1:{page.localPort}</span></span>
              </span>
              <span className="sshs-actions">
                <button type="button" className="sshs-btn is-ghost" onClick={() => { useDestinationStore.getState().close(); openInAppBrowser(`http://127.0.0.1:${page.localPort}/`); }}>
                  <ExternalLink size={13} aria-hidden="true" />Open
                </button>
                <button type="button" className="sshs-btn is-ghost" onClick={() => void closeRemotePage(page.localPort)}>
                  <X size={13} aria-hidden="true" />Stop
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {computers.map((computer) => <ComputerRow key={computer.id} computer={computer} />)}
    </div>
  );
};

const ComputerRow: React.FC<{ computer: SshComputer }> = ({ computer }) => {
  const [port, setPort] = useState('3000');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState(false);
  const open = async () => {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) { setError('Write the port the page is served on there, such as 3000.'); return; }
    setBusy(true); setError('');
    try { await openRemotePage(computer, n); } catch (failure) { setError(reason(failure)); } finally { setBusy(false); }
  };
  return (
    <div className="rmc-computer">
      <div className="sshs-row">
        <span className="sshs-box"><Monitor size={14} /></span>
        <span className="sshs-who"><b>{computer.name}</b></span>
        <span className="sshs-actions">
          <label className="rmc-port" title="A page that computer serves on its own localhost">
            <span>Page on port</span>
            <input value={port} inputMode="numeric" maxLength={5} onChange={(e) => { setPort(e.target.value.replace(/\D/g, '')); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') void open(); }} aria-label={`Port of a page on ${computer.name}`} />
          </label>
          <button type="button" className="sshs-btn" disabled={busy} onClick={() => void open()}>
            <Globe size={13} aria-hidden="true" />{busy ? 'Opening' : 'Open page'}
          </button>
          <button type="button" className="sshs-btn" onClick={() => { useDestinationStore.getState().close(); useRemoteStudio.getState().open(computer); }}
            title={`Its Swarms, Buds and Chats, run on ${computer.name} and shown here, and that computer’s programs and screen`}>
            <Users size={13} aria-hidden="true" />SpaleStudio there
          </button>
          <button type="button" className={`sshs-btn${files ? '' : ' is-ghost'}`} onClick={() => setFiles((v) => !v)} aria-expanded={files}>
            <Folder size={13} aria-hidden="true" />Files
          </button>
        </span>
      </div>
      {error && <p className="sshs-error" role="alert">{error}</p>}
      {files && <RemoteFiles computer={computer} />}
    </div>
  );
};

export const RemoteFiles: React.FC<{ computer: SshComputer }> = ({ computer }) => <RemoteExplorer computer={computer} />;
