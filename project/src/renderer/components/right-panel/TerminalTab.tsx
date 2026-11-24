import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { create } from 'zustand';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { createTerminalSession, isTrustRefusal } from '../../lib/create-terminal-session';
import { registerRightPanelCleanup } from '../../lib/right-panel-owners';


interface OwnedTerminals {
  ids: Record<string, string[]>;
  active: Record<string, string>;
  add: (scope: string, id: string) => void;
  drop: (id: string) => void;
  show: (scope: string, id: string) => void;
}

export const usePanelTerminals = create<OwnedTerminals>((set) => ({
  ids: {},
  active: {},
  add: (scope, id) => set((s) => ({ ids: { ...s.ids, [scope]: [...(s.ids[scope] ?? []), id] }, active: { ...s.active, [scope]: id } })),
  drop: (id) => set((s) => {
    const ids: Record<string, string[]> = {};
    const active = { ...s.active };
    for (const [scope, list] of Object.entries(s.ids)) {
      const at = list.indexOf(id);
      const next = at < 0 ? list : list.filter((x) => x !== id);
      if (next.length) ids[scope] = next;
      if (at >= 0 && active[scope] === id) {
        const neighbour = next[Math.min(at, next.length - 1)];
        if (neighbour) active[scope] = neighbour; else delete active[scope];
      }
    }
    return { ids, active };
  }),
  show: (scope, id) => set((s) => ({ active: { ...s.active, [scope]: id } })),
}));

function closePanelTerminal(id: string): void {
  usePanelTerminals.getState().drop(id);
  if (useTerminalStore.getState().sessions.some((session) => session.id === id)) useTerminalStore.getState().removeSession(id);
}

const NONE: string[] = [];

export const TerminalTab: React.FC<{
  scope: string;
  root: string | null;
  active: boolean;
}> = ({ scope, root, active }) => {
  const ids = usePanelTerminals((s) => s.ids[scope] ?? NONE);
  const shownId = usePanelTerminals((s) => s.active[scope]);
  const sessions = useTerminalStore((s) => s.sessions);
  const [opening, setOpening] = useState(false);
  const [refused, setRefused] = useState(false);
  const busy = useRef(false);

  const open = useCallback(async () => {
    if (busy.current) return;
    busy.current = true; setOpening(true); setRefused(false);
    try {
      const session = await createTerminalSession({ cwd: root ?? undefined, name: 'Terminal' }, true);
      usePanelTerminals.getState().add(scope, session.id);
    } catch (error) {
      if (isTrustRefusal(error)) setRefused(true);
      else useToastStore.getState().addToast('error', 'Could not open a terminal here');
    } finally { busy.current = false; setOpening(false); }
  }, [scope, root]);

  useEffect(() => {
    for (const id of ids) if (!sessions.some((session) => session.id === id)) usePanelTerminals.getState().drop(id);
  }, [ids, sessions]);

  const opened = useRef(false);
  useEffect(() => {
    if (!active || opened.current) return;
    opened.current = true;
    if (!usePanelTerminals.getState().ids[scope]?.length) void open();
  }, [active, scope, open]);

  useEffect(() => registerRightPanelCleanup(scope, async () => {
    for (const id of usePanelTerminals.getState().ids[scope] ?? []) closePanelTerminal(id);
    return true;
  }), [scope]);

  const mine = ids.map((id) => sessions.find((session) => session.id === id)).filter((session): session is NonNullable<typeof session> => !!session);
  const shown = mine.find((session) => session.id === shownId) ?? mine[0];

  return (
    <div className="rp-term" data-panel-terminals>
      <div className="rp-term-strip" role="tablist" aria-label="Terminals">
        {mine.map((session, index) => (
          <div key={session.id} className={`rp-term-tab${session === shown ? ' is-on' : ''}`}>
            <button type="button" role="tab" aria-selected={session === shown} className="rp-term-name" title={session.cwd}
              onClick={() => usePanelTerminals.getState().show(scope, session.id)}
              onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closePanelTerminal(session.id); } }}>
              {mine.length > 1 ? `${session.name || 'Terminal'} ${index + 1}` : session.name || 'Terminal'}
            </button>
            <button type="button" className="rp-term-close" aria-label="Close terminal" title="Close terminal" onClick={() => closePanelTerminal(session.id)}><X size={11} aria-hidden /></button>
          </div>
        ))}
        <button type="button" className="rp-term-add" aria-label="New terminal" title={root ? `New terminal in ${root}` : 'New terminal'} disabled={opening} onClick={() => { void open(); }}><Plus size={13} aria-hidden /></button>
      </div>
      <div className="rp-term-body">
        {mine.length === 0 && (
          <div className="rp-term-empty" role="status">
            {opening ? 'Opening a terminal…' : refused ? 'This folder was not trusted, so no terminal was opened in it.' : 'No terminal is open.'}
            {!opening && <button type="button" onClick={() => { void open(); }}>Open a terminal</button>}
          </div>
        )}
        {mine.map((session) => (
          <div key={session.id} className={`rp-term-slot${session === shown ? ' is-on' : ''}`} aria-hidden={session !== shown}>
            <TerminalPanel session={session} embedded visible={active && session === shown} onRequestNewTerminal={() => { void open(); }} />
          </div>
        ))}
      </div>
    </div>
  );
};
