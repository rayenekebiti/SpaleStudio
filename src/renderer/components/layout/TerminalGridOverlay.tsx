import React, { useEffect, useState } from 'react';
import { TerminalGrid } from '../workspace/TerminalGrid';
import { TerminalCard } from '../workspace/TerminalCard';
import { useTerminalStore } from '../../stores/terminal-store';
import { useDockStore } from '../../stores/dock-store';

export const TerminalGridOverlay: React.FC = () => {
  const [open, setOpen] = useState(false);
  const sessions = useTerminalStore((s) => s.sessions);
  const activeId = useTerminalStore((s) => s.activeId);
  const minimizedIds = useTerminalStore((s) => s.minimizedIds);

  useEffect(() => {
    const toggle = () => setOpen((o) => !o);
    window.addEventListener('spalestudio:terminal-grid', toggle);
    return () => window.removeEventListener('spalestudio:terminal-grid', toggle);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const visible = sessions.filter((s) => !s.background);
  const focus = (id: string) => {
    const st = useTerminalStore.getState();
    const s = st.sessions.find((x) => x.id === id);
    if (minimizedIds.has(id)) st.restoreSession(id); else st.setActive(id);
    if (s) useDockStore.getState().addTerminalTab(s.id, s.name, s.type === 'agent', s.agentAvatar);
    setOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Terminals overview"
      style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'var(--bg-primary)', display: 'flex', flexDirection: 'column' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--border-primary)' }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Terminals · {visible.length}</span>
        <button className="btn-icon no-drag" onClick={() => setOpen(false)} aria-label="Close overview">✕</button>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <TerminalGrid count={visible.length}>
          {visible.map((s) => (
            <TerminalCard
              key={s.id}
              agentName={s.name}
              cwd={s.cwd}
              status={s.isActive ? 'running' : 'idle'}
              active={s.id === activeId}
              onMaximize={() => focus(s.id)}
              onClose={() => useTerminalStore.getState().removeSession(s.id)}
              onSettings={() => focus(s.id)}
            >
              <button
                type="button"
                onClick={() => focus(s.id)}
                style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--text-tertiary)', fontSize: 12, fontFamily: 'var(--font-mono)', background: 'transparent', border: 'none' }}
              >
                Click to focus this terminal
              </button>
            </TerminalCard>
          ))}
        </TerminalGrid>
      </div>
    </div>
  );
};
