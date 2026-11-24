import React, { useEffect, useRef, useState } from 'react';
import { Check, Square } from 'lucide-react';
import type { TerminalSession } from '../../../shared/types';

interface EditorTerminalListProps {
  sessions: TerminalSession[];
  activeId: string | null;
  busyIds: Set<string>;
  onPick: (id: string) => void;
  onClose: (ids: string[]) => void;
  onDismiss: () => void;
}

export const EditorTerminalList: React.FC<EditorTerminalListProps> = ({
  sessions, activeId, busyIds, onPick, onClose, onDismiss,
}) => {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onDismiss(); }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onDismiss]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const allSelected = selected.size === sessions.length && sessions.length > 0;
  const count = selected.size;

  return (
    <div className="etl" ref={rootRef} role="dialog" aria-label="Terminals">
      <div className="etl-rows">
        {sessions.map((session) => {
          const isSelected = selected.has(session.id);
          const busy = busyIds.has(session.id);
          return (
            <div
              key={session.id}
              className={`etl-row${session.id === activeId ? ' etl-row--current' : ''}${isSelected ? ' etl-row--picked' : ''}`}
              onClick={() => onPick(session.id)}
            >
              <button
                className={`etl-box${isSelected ? ' etl-box--on' : ''}`}
                onClick={(e) => { e.stopPropagation(); toggle(session.id); }}
                aria-label={`Select ${session.name}`}
                aria-pressed={isSelected}
              >
                {isSelected ? <Check size={10} strokeWidth={3} /> : <Square size={10} />}
              </button>

              <div className="etl-text">
                <span className="etl-name">{session.name}</span>
                <span className="etl-path">{shortPath(session.cwd)}</span>
              </div>

              {busy && <span className="etl-busy" title="Still running" />}
            </div>
          );
        })}
      </div>

      <div className="etl-foot">
        <button
          className="etl-foot-btn"
          onClick={() => setSelected(allSelected ? new Set() : new Set(sessions.map((s) => s.id)))}
        >
          {allSelected ? 'Clear' : 'Select all'}
        </button>

        <button
          className="etl-foot-btn etl-foot-btn--close"
          onClick={() => onClose(count ? [...selected] : sessions.map((s) => s.id))}
        >
          {count ? `Close ${count}` : 'Close all'}
        </button>
      </div>
    </div>
  );
};

function shortPath(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || cwd;
}
