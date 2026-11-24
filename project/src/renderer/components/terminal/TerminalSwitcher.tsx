import React, { useState, useRef, useEffect } from 'react';
import {
  Terminal,
  Plus,
  X,
  Pencil,
  Check,
  FolderOpen,
  Minus,
} from 'lucide-react';
import { useTerminalStore } from '../../stores/terminal-store';

interface TerminalSwitcherProps {
  isOpen: boolean;
  onClose: () => void;
  onNewTerminal: () => void;
  onSelectTerminal: (id: string) => void;
}

export const TerminalSwitcher: React.FC<TerminalSwitcherProps> = ({
  isOpen,
  onClose,
  onNewTerminal,
  onSelectTerminal,
}) => {
  const { sessions: allSessions, activeId, minimizedIds, removeSession, renameSession } = useTerminalStore();
  const sessions = allSessions.filter(s => !s.background);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (!isOpen) {
      setRenamingId(null);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        if (renamingId) {
          setRenamingId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, renamingId, onClose]);

  if (!isOpen) return null;

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === overlayRef.current) {
      onClose();
    }
  };

  const startRename = (id: string, currentName: string) => {
    setRenamingId(id);
    setRenameValue(currentName);
  };

  const confirmRename = () => {
    if (renamingId && renameValue.trim()) {
      renameSession(renamingId, renameValue.trim());
    }
    setRenamingId(null);
  };

  const handleSelect = (id: string) => {
    onSelectTerminal(id);
    onClose();
  };

  const handleClose = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    removeSession(id);
  };

  const handleNewTerminal = () => {
    onNewTerminal();
    onClose();
  };

  return (
    <div
      className="terminal-switcher-overlay"
      ref={overlayRef}
      onClick={handleOverlayClick}
    >
      <div className="terminal-switcher">
        <div className="terminal-switcher-header">
          <Terminal size={16} />
          <span>Terminal Sessions</span>
          <span className="terminal-switcher-count">{sessions.length}</span>
          <button
            className="terminal-switcher-close"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        <div className="terminal-switcher-list">
          {sessions.length === 0 ? (
            <div className="terminal-switcher-empty">
              <Terminal size={24} style={{ opacity: 0.3 }} />
              <span>No active terminals</span>
            </div>
          ) : (
            sessions.map((session) => {
              const isMinimized = minimizedIds.has(session.id);
              const isActive = activeId === session.id;

              return (
                <div
                  key={session.id}
                  className={`terminal-switcher-item ${isActive ? 'active' : ''} ${isMinimized ? 'minimized' : ''}`}
                  onClick={() => handleSelect(session.id)}
                >
                  <div className="terminal-switcher-item-icon">
                    <Terminal size={15} />
                    <span
                      className={`terminal-switcher-status ${session.isActive ? 'alive' : 'dead'}`}
                    />
                  </div>

                  <div className="terminal-switcher-item-info">
                    {renamingId === session.id ? (
                      <input
                        ref={renameInputRef}
                        className="terminal-switcher-rename-input"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') confirmRename();
                          if (e.key === 'Escape') setRenamingId(null);
                          e.stopPropagation();
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <>
                        <span className="terminal-switcher-item-name">
                          {session.name}
                        </span>
                        <span className="terminal-switcher-item-path">
                          <FolderOpen size={11} />
                          {session.cwd}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="terminal-switcher-item-actions">
                    {isMinimized && (
                      <span className="terminal-switcher-badge-minimized">
                        <Minus size={10} />
                      </span>
                    )}
                    {renamingId === session.id ? (
                      <button
                        className="terminal-switcher-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          confirmRename();
                        }}
                        title="Confirm"
                      >
                        <Check size={13} />
                      </button>
                    ) : (
                      <button
                        className="terminal-switcher-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          startRename(session.id, session.name);
                        }}
                        title="Rename"
                      >
                        <Pencil size={13} />
                      </button>
                    )}
                    <button
                      className="terminal-switcher-action-btn close"
                      onClick={(e) => handleClose(e, session.id)}
                      title="Close terminal"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <button
          className="terminal-switcher-new"
          onClick={handleNewTerminal}
        >
          <Plus size={15} />
          <span>New Terminal</span>
        </button>
      </div>
    </div>
  );
};
