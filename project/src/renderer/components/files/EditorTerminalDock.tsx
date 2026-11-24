import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X, ChevronDown, List } from 'lucide-react';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { EditorTerminalList } from './EditorTerminalList';
import { useTerminalStore } from '../../stores/terminal-store';
import { useRunnerStore } from '../../stores/runner-store';
import {
  useEditorTerminalStore, DOCK_MIN_HEIGHT,
} from '../../stores/editor-terminal-store';
import { createTerminalSession } from '../../lib/create-terminal-session';
import { useToastStore } from '../../stores/toast-store';
import { isTrustRefusal } from '../../lib/create-terminal-session';

interface EditorTerminalDockProps {
  filePath?: string;
}

export const EditorTerminalDock: React.FC<EditorTerminalDockProps> = ({ filePath }) => {
  const pane = useEditorTerminalStore((s) => s.paneFor(filePath));
  const { ids, activeId, open } = pane;
  const height = useEditorTerminalStore((s) => s.height);
  const { setActive, close, setOpen, setHeight, attach } = useEditorTerminalStore.getState();
  const sessions = useTerminalStore((s) => s.sessions);
  const dockRef = useRef<HTMLDivElement>(null);
  const [listOpen, setListOpen] = useState(false);

  const crowded = ids.length >= 4;
  useEffect(() => { if (!crowded) setListOpen(false); }, [crowded]);

  const mine = ids
    .map((id) => sessions.find((s) => s.id === id))
    .filter((s): s is NonNullable<typeof s> => !!s);

  const tasks = useRunnerStore((s) => s.tasks);
  const busyIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) if (t.status === 'running' && t.terminalId) set.add(t.terminalId);
    return set;
  }, [tasks]);

  useEffect(() => {
    const gone = ids.filter((id) => !sessions.some((s) => s.id === id));
    if (gone.length) {
      const forget = useEditorTerminalStore.getState().forget;
      gone.forEach(forget);
    }
  }, [ids, sessions]);

  const addTerminal = useCallback(async () => {
    const folder = filePath ? filePath.replace(/[\\/][^\\/]*$/, '') : undefined;
    try {
      const session = await createTerminalSession({ cwd: folder, name: 'Terminal' }, true);
      if (filePath) attach(filePath, session.id);
    } catch (err) {
      if (!isTrustRefusal(err)) {
        useToastStore.getState().addToast('error', 'Could not open a terminal here');
      }
    }
  }, [filePath, attach]);

  const startResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = useEditorTerminalStore.getState().height;
    const maxHeight = Math.max(
      DOCK_MIN_HEIGHT,
      (dockRef.current?.parentElement?.clientHeight ?? 600) - 120,
    );

    const onMove = (ev: PointerEvent) => {
      setHeight(Math.min(maxHeight, startHeight + (startY - ev.clientY)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('is-resizing-ns');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    document.body.classList.add('is-resizing-ns');
  }, [setHeight]);

  if (!open || ids.length === 0) return null;

  return (
    <div className="etd" style={{ height }} ref={dockRef}>
      <div
        className="etd-resize"
        onPointerDown={startResize}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
      />

      <div className="etd-tabs">
        {ids.map((id) => {
          const session = sessions.find((s) => s.id === id);
          if (!session) return null;
          return (
            <div
              key={id}
              className={`etd-tab${id === activeId ? ' etd-tab--active' : ''}`}
              onClick={() => filePath && setActive(filePath, id)}
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); close(id); } }}
              title={session.cwd}
            >
              <span className="etd-tab-name">{session.name}</span>
              <button
                className="etd-tab-close"
                onClick={(e) => { e.stopPropagation(); close(id); }}
                title="Close terminal"
                aria-label={`Close ${session.name}`}
              >
                <X size={11} />
              </button>
            </div>
          );
        })}

        <button className="etd-tab-add" onClick={addTerminal} title="New terminal">
          <Plus size={13} />
        </button>

        <div className="etd-tabs-spacer" />

        {crowded && (
          <div className="etd-list-anchor">
            <button
              className={`etd-collapse${listOpen ? ' etd-collapse--on' : ''}`}
              onClick={() => setListOpen((v) => !v)}
              title="All terminals"
              aria-label="All terminals"
              aria-expanded={listOpen}
            >
              <List size={14} />
            </button>

            {listOpen && (
              <EditorTerminalList
                sessions={mine}
                activeId={activeId}
                busyIds={busyIds}
                onPick={(id) => { if (filePath) setActive(filePath, id); setListOpen(false); }}
                onClose={(picked) => {
                  picked.forEach(close);
                  setListOpen(false);
                }}
                onDismiss={() => setListOpen(false)}
              />
            )}
          </div>
        )}

        <button
          className="etd-collapse"
          onClick={() => filePath && setOpen(filePath, false)}
          title="Hide terminal"
          aria-label="Hide terminal"
        >
          <ChevronDown size={14} />
        </button>
      </div>

      <div className="etd-body">
        {ids.map((id) => {
          const session = sessions.find((s) => s.id === id);
          if (!session) return null;
          return (
            <div
              key={id}
              className={`etd-slot${id === activeId ? ' etd-slot--active' : ''}`}
              aria-hidden={id !== activeId}
            >
              <TerminalPanel
                session={session}
                onRequestNewTerminal={addTerminal}
                embedded
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
