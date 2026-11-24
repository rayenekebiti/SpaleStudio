import React, { useEffect } from 'react';
import {
  TerminalSquare,
  Columns2,
  Maximize2,
  Settings,
  X,
} from 'lucide-react';


export type TerminalStatus = 'running' | 'idle' | 'exited';

export interface TerminalCardProps {
  agentName: string;
  cwd: string;
  status?: TerminalStatus;
  active?: boolean;
  onSplit?: () => void;
  onMaximize?: () => void;
  onClose?: () => void;
  onSettings?: () => void;
  children?: React.ReactNode;
}


const STATUS_META: Record<TerminalStatus, { label: string; dotClass: string }> = {
  running: { label: 'Running', dotClass: 'tcard-dot--running' },
  idle: { label: 'Idle', dotClass: 'tcard-dot--idle' },
  exited: { label: 'Exited', dotClass: 'tcard-dot--exited' },
};


const STYLE_ID = 'tcard-styles';

const stylesheet = `
  .tcard-root {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    height: 100%;
    width: 100%;
    box-sizing: border-box;
    background: var(--bg-secondary);
    border: 1px solid var(--border-primary, var(--border));
    border-radius: var(--radius-lg);
    overflow: hidden;
    transition: border-color 0.15s ease;
  }
  .tcard-root.tcard-root--active {
    border-color: var(--accent);
  }

  .tcard-header {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
    padding: 7px 8px 7px 11px;
    min-height: 36px;
    box-sizing: border-box;
    background: var(--bg-tertiary);
    border-bottom: 1px solid var(--border-primary, var(--border));
    user-select: none;
  }

  .tcard-ident {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }
  .tcard-glyph {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--text-secondary);
  }
  .tcard-root--active .tcard-glyph { color: var(--text-accent); }

  .tcard-name {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
    max-width: 45%;
  }
  .tcard-cwd {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-tertiary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
    flex: 1;
    direction: rtl;
    text-align: left;
  }

  .tcard-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    padding: 3px 8px;
    border-radius: 999px;
    background: var(--bg-secondary);
    border: 1px solid var(--border-primary, var(--border));
    font-size: 10.5px;
    font-weight: 500;
    color: var(--text-secondary);
    line-height: 1;
  }
  .tcard-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--text-tertiary);
  }
  .tcard-dot--running { background: var(--success); }
  .tcard-dot--idle { background: var(--text-tertiary); }
  .tcard-dot--exited { background: var(--danger); }

  .tcard-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }
  .tcard-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-tertiary);
    cursor: pointer;
    outline: none;
    transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }
  .tcard-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .tcard-btn:active { background: var(--bg-active); }
  .tcard-btn:focus-visible {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--bg-active);
  }
  .tcard-btn--danger:hover { color: var(--danger); }
  .tcard-btn:disabled {
    opacity: 0.4;
    cursor: default;
    background: transparent;
    color: var(--text-tertiary);
  }

  .tcard-body {
    position: relative;
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    background: var(--bg-terminal, var(--bg-primary));
  }
  .tcard-body > * {
    width: 100%;
    height: 100%;
  }

  .tcard-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 100%;
    width: 100%;
    box-sizing: border-box;
    padding: 24px;
    text-align: center;
    color: var(--text-tertiary);
  }
  .tcard-empty-icon { color: var(--text-tertiary); opacity: 0.7; }
  .tcard-empty-text { font-size: 12px; color: var(--text-tertiary); }

  @media (max-width: 420px) {
    .tcard-name { max-width: none; }
    .tcard-cwd { display: none; }
  }
`;


export const TerminalCard: React.FC<TerminalCardProps> = ({
  agentName,
  cwd,
  status = 'idle',
  active = false,
  onSplit,
  onMaximize,
  onClose,
  onSettings,
  children,
}) => {
  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  const meta = STATUS_META[status] ?? STATUS_META.idle;

  return (
    <div className={`tcard-root${active ? ' tcard-root--active' : ''}`}>
      <div className="tcard-header">
        <div className="tcard-ident">
          <span className="tcard-glyph">
            <TerminalSquare size={15} strokeWidth={1.9} />
          </span>
          <span className="tcard-name" title={agentName}>{agentName}</span>
          <span className="tcard-cwd" title={cwd}><bdi>{cwd}</bdi></span>
        </div>

        <span className="tcard-pill" title={meta.label}>
          <span className={`tcard-dot ${meta.dotClass}`} />
          {meta.label}
        </span>

        <div className="tcard-actions">
          <button
            type="button"
            className="tcard-btn"
            onClick={onSplit}
            disabled={!onSplit}
            title="Split"
            aria-label="Split terminal"
          >
            <Columns2 size={14} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="tcard-btn"
            onClick={onMaximize}
            disabled={!onMaximize}
            title="Maximize"
            aria-label="Maximize terminal"
          >
            <Maximize2 size={14} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="tcard-btn"
            onClick={onSettings}
            disabled={!onSettings}
            title="Settings"
            aria-label="Terminal settings"
          >
            <Settings size={14} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="tcard-btn tcard-btn--danger"
            onClick={onClose}
            disabled={!onClose}
            title="Close"
            aria-label="Close terminal"
          >
            <X size={15} strokeWidth={1.9} />
          </button>
        </div>
      </div>

      <div className="tcard-body">
        {children ?? (
          <div className="tcard-empty">
            <TerminalSquare className="tcard-empty-icon" size={22} strokeWidth={1.6} />
            <span className="tcard-empty-text">No terminal session</span>
          </div>
        )}
      </div>
    </div>
  );
};
