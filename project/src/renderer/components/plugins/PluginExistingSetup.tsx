import React, { useEffect, useRef } from 'react';
import type { Plugin } from './catalogue';

export interface ExistingSetupEntry {
  client: string;
  server: string;
  enabled: boolean;
  bridge: boolean;
  command: string | null;
  script: string | null;
  moreArgs: boolean;
  url: string | null;
}

export const PluginExistingSetup: React.FC<{
  plugin: Plugin;
  entries: readonly ExistingSetupEntry[];
  onDone: () => void;
  onOpenSettings: () => void;
}> = ({ plugin, entries, onDone, onOpenSettings }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    doneRef.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onDone();
      } else if (event.key === 'Tab') {
        const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button');
        if (!buttons?.length) return;
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onDone]);

  return (
    <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onDone(); }}>
      <div ref={dialogRef} className="modal plg-sheet plg-existing-sheet" role="dialog" aria-modal="true" aria-label={`Manage ${plugin.name}`} data-testid="plugin-existing-setup">
        <div className="modal-header"><div className="modal-title">Manage {plugin.name}</div></div>
        <div className="modal-body plg-sheet-body">
          <p className="plg-connect">Your existing MCP entries are listed below. Manage their configuration in MCP Servers.</p>
          {entries.map((entry, index) => (
            <section className="plg-block" data-testid="plugin-existing-entry" key={`${entry.client}:${entry.server}:${index}`}>
              <p className="plg-block-head">{entry.client} &middot; {entry.server}</p>
              <p className="plg-block-sub">{entry.bridge ? 'Existing Unreal bridge' : 'Official Unreal MCP'} &middot; {entry.enabled ? 'Enabled' : 'Turned off'}</p>
              <pre className="plg-code">{entry.bridge
                ? [entry.command, entry.script].filter(Boolean).join('\n')
                : entry.url}</pre>
              {entry.moreArgs && <p className="plg-block-note">Additional command arguments are hidden here.</p>}
            </section>
          ))}
          <p className="plg-block-note">Configured does not mean connected. This view does not start or change a server.</p>
        </div>
        <div className="modal-footer plg-sheet-foot">
          <button type="button" className="plg-text plg-foot-start" onClick={onOpenSettings}>Open MCP Servers</button>
          <button ref={doneRef} type="button" className="plg-do" onClick={onDone}>Done</button>
        </div>
      </div>
    </div>
  );
};
