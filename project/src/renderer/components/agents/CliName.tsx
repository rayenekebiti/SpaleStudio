import React, { useEffect, useRef, useState } from 'react';
import { CLI_NAME_MAX, cliDisplayName, isCliRenamed, renameCli, useCliNames } from '../../lib/cli-names';

export interface CliNameProps {
  id: string;
  fallback?: string;
  className?: string;
  inputClassName?: string;
  editable?: boolean;
  onRenamed?: (name: string) => void;
}

export const CliName: React.FC<CliNameProps> = ({
  id, fallback, className, inputClassName, editable = true, onRenamed,
}) => {
  const names = useCliNames();
  const shown = cliDisplayName(id, names, fallback);
  const renamed = isCliRenamed(id, names);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(shown);
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = useRef(false);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const begin = () => {
    if (!editable) return;
    settled.current = false;
    setDraft(renamed ? shown : '');
    setEditing(true);
  };

  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    void renameCli(id, draft).then(() => onRenamed?.(draft.trim()));
  };

  const cancel = () => {
    settled.current = true;
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        className={inputClassName ?? className}
        value={draft}
        maxLength={CLI_NAME_MAX}
        spellCheck={false}
        autoComplete="off"
        placeholder={shown}
        aria-label={`Name for ${shown}`}
        onChange={(e) => setDraft(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        }}
      />
    );
  }

  return (
    <>
      <span
        className={className}
        title={editable ? `${shown} — double-click to rename` : undefined}
        onDoubleClick={editable ? (e) => { e.preventDefault(); e.stopPropagation(); begin(); } : undefined}
      >
        {shown}
      </span>
      {editable && (
        <button
          type="button"
          className="cli-rename"
          aria-label={`Rename ${shown}`}
          title={renamed ? 'Rename — clear the field to put the original name back' : 'Rename'}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); begin(); }}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          Rename
        </button>
      )}
    </>
  );
};

export default CliName;
