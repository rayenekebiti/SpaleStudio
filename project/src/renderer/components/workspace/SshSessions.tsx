import React, { useState } from 'react';
import { Eye, PlugZap, X } from 'lucide-react';
import { OpenMark, SshMark, openMarkKind } from '../layout/open-marks';
import { useTerminalRemoteStore } from '../../stores/terminal-remote-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { forgetSshAdminChoice, useSshComputers } from '../../stores/ssh-computers-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useSshLaunchStore } from '../../lib/ssh-launch';
import { remoteFolderLeaf, remoteView } from '../../lib/terminal-remote';
import { getAgentCli } from '../../../shared/agent-clis';
import './ssh-sessions.css';

export const SshSessions: React.FC<{ onShow?: (sessionId: string) => void; title?: boolean }> = ({ onShow, title = true }) => {
  const remotes = useTerminalRemoteStore((state) => state.byId);
  const sessions = useTerminalStore((state) => state.sessions);
  const clis = useSshLaunchStore((state) => state.cliBySession);
  const computers = useSshComputers();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const rows = sessions.filter((session) => remotes[session.id]).map((session) => {
    const entry = remotes[session.id];
    const view = remoteView(entry.remote, entry.seen);
    const host = (entry.remote.host ?? '').toLowerCase();
    const saved = computers.find((c) => c.host.toLowerCase() === host && (!c.user || !entry.remote.user || c.user === entry.remote.user));
    const cli = clis[session.id];
    return {
      id: session.id,
      name: session.name || 'Terminal',
      computer: saved?.name ?? (entry.seen.host || entry.remote.host || 'another computer'),
      device: view.device,
      folder: remoteFolderLeaf(view.folder, entry.remote.user || entry.seen.user),
      cli,
      what: cli ? (getAgentCli(cli)?.name ?? cli) : 'Shell',
    };
  });

  const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');
  const disconnect = async (ids: string[]) => {
    if (busy) return;
    setBusy(ids.length === 1 ? ids[0] : 'all');
    setError('');
    try {
      for (const id of ids) {
        if (!window.spalestudio.terminalSshDisconnect) throw new Error('This build cannot end an ssh yet.');
        await window.spalestudio.terminalSshDisconnect(id);
      }
    } catch (failure) { setError(reason(failure)); } finally { setBusy(null); }
  };
  const close = async (id: string, name: string, cli?: string) => {
    if (busy) return;
    const ok = await window.spalestudio.showConfirmDialog(
      `Close ${name}?`,
      cli ? `${getAgentCli(cli)?.name ?? cli} is running on the other computer through it, and stops with the connection.` : 'Its ssh connection ends with it.',
      'Close',
    );
    if (ok) useTerminalStore.getState().removeSession(id);
  };

  return (
    <section className="sshs" aria-label="SSH sessions">
      {title && (
        <header className="sshs-hd">
          <span className="sshs-title"><SshMark size={15} />SSH sessions</span>
          <span className="sshs-count">{rows.length === 0 ? 'None open' : rows.length === 1 ? '1 open' : `${rows.length} open`}</span>
          {rows.length > 1 && (
            <button type="button" className="sshs-btn" disabled={!!busy} onClick={() => void disconnect(rows.map((row) => row.id))}>
              <PlugZap size={13} aria-hidden="true" />{busy === 'all' ? 'Disconnecting' : 'Disconnect all'}
            </button>
          )}
        </header>
      )}
      {rows.length === 0 ? (
        <p className="sshs-empty">No terminal is connected to another computer. Open one from a new Space, under On another computer.</p>
      ) : (
        <ul className="sshs-list">
          {rows.map((row) => (
            <li key={row.id} className="sshs-row">
              <span className="sshs-marks" aria-hidden="true">
                <span className="sshs-box"><OpenMark kind={row.cli ? openMarkKind(row.cli) : 'terminal'} size={14} /></span>
                <span className="sshs-box is-far"><SshMark size={14} /></span>
              </span>
              <span className="sshs-who">
                <b>{row.name}</b>
                <span className="sshs-meta">
                  <span>{row.what}</span>
                  <span>on {row.computer}</span>
                  {row.folder && <code title={row.device}>{row.folder}</code>}
                </span>
              </span>
              <span className="sshs-actions">
                {onShow && (
                  <button type="button" className="sshs-btn is-ghost" onClick={() => onShow(row.id)} title={`Go to ${row.name}`}>
                    <Eye size={13} aria-hidden="true" />Show
                  </button>
                )}
                <button type="button" className="sshs-btn" disabled={!!busy} onClick={() => void disconnect([row.id])}
                  title="End the ssh connection. The terminal stays, as a shell on this computer.">
                  <PlugZap size={13} aria-hidden="true" />{busy === row.id ? 'Disconnecting' : 'Disconnect'}
                </button>
                <button type="button" className="sshs-btn is-ghost" disabled={!!busy} onClick={() => void close(row.id, row.name, row.cli)}
                  title="Close the terminal and its connection" aria-label={`Close ${row.name}`}>
                  <X size={13} aria-hidden="true" />Close
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="sshs-error" role="alert">{error}</p>}
    </section>
  );
};

const NO_CHOICES: Record<string, 'allow' | 'deny'> = {};

export const AdminChoices: React.FC = () => {
  const choices = useSettingsStore((state) => state.settings.sshAdminChoices ?? NO_CHOICES);
  const computers = useSshComputers();
  const keys = Object.keys(choices);
  if (!keys.length) return <p className="sshs-empty">Nothing remembered. SpaleStudio asks every time an agent wants an administrator terminal.</p>;
  return (
    <ul className="sshs-list">
      {keys.map((key) => {
        const [computerId, cli] = key.split(':');
        const computer = computers.find((c) => c.id === computerId)?.name ?? computerId;
        const who = cli === 'shell' ? 'A shell' : (getAgentCli(cli)?.name ?? cli);
        return (
          <li key={key} className="sshs-row">
            <span className="sshs-who">
              <b>{who} on {computer}</b>
              <span className="sshs-meta"><span>{choices[key] === 'allow' ? 'Always allowed' : 'Always denied'}</span></span>
            </span>
            <span className="sshs-actions">
              <button type="button" className="sshs-btn is-ghost" onClick={() => void forgetSshAdminChoice(key)}>Forget</button>
            </span>
          </li>
        );
      })}
    </ul>
  );
};
