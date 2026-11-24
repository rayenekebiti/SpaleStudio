import React, { useEffect } from 'react';
import { KeyRound, Server, X } from 'lucide-react';
import { useSshPanelStore, type SshPanel } from '../../stores/ssh-panel-store';
import { SshKeyPanel } from './SshKeyPanel';
import { SshHostPanel } from './SshHostPanel';
import './ssh-panels.css';

const TITLE: Record<SshPanel, { icon: React.ReactNode; title: string; line: string }> = {
  key: { icon: <KeyRound size={18} />, title: 'Make an SSH key', line: 'Get into your other computers without typing a password.' },
  host: { icon: <Server size={18} />, title: 'Let your other computers reach this one', line: 'Your other computers open this one over SSH, through Tailscale, Oray or StarVPN, and nothing else can.' },
};

export const SshSidePanel: React.FC<{ panel: SshPanel }> = ({ panel }) => {
  const close = useSshPanelStore((s) => s.close);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [close]);
  const head = TITLE[panel];
  return (
    <section className="sshp" aria-label={head.title}>
      <header className="sshp-hd">
        <span className="sshp-hd-mark" aria-hidden="true">{head.icon}</span>
        <span className="sshp-hd-txt">
          <h3>{head.title}</h3>
          <span>{head.line}</span>
        </span>
        <button type="button" className="sshp-x" onClick={close} title="Back to the preview" aria-label="Close">
          <X size={16} />
        </button>
      </header>
      {panel === 'key' ? <SshKeyPanel onClose={close} /> : <SshHostPanel onClose={close} />}
    </section>
  );
};
