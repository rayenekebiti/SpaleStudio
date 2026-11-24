import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  Search, Pin, PinOff, Trash2, Copy, Clock, Terminal, X,
  Play, Send, Bookmark, Bot, ChevronDown, ChevronRight,
  TerminalSquare, AlertCircle,
} from 'lucide-react';
import { useHistoryStore, type HistoryFilter } from '../../stores/history-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useSnippetsStore } from '../../stores/snippets-store';
import { useToastStore } from '../../stores/toast-store';
import type { HistoryEntry } from '../../../shared/types';
import { writeTerminal } from '../../lib/terminal-input';

interface HistoryPanelProps {
  onClose?: () => void;
}


interface CtxMenuState {
  entry: HistoryEntry;
  x: number;
  y: number;
}

const ContextMenu: React.FC<{
  state: CtxMenuState;
  onAction: (action: string, entry: HistoryEntry) => void;
  onClose: () => void;
}> = ({ state, onAction, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [onClose]);

  const items = [
    { id: 'run', icon: <Play size={14} />, label: 'Run again' },
    { id: 'copy', icon: <Copy size={14} />, label: 'Copy' },
    { id: 'insert', icon: <TerminalSquare size={14} />, label: 'Insert into terminal' },
    { id: 'agent', icon: <Send size={14} />, label: 'Send to agent' },
    { id: 'divider' },
    { id: 'snippet', icon: <Bookmark size={14} />, label: 'Save as snippet' },
    { id: 'pin', icon: state.entry.pinned ? <PinOff size={14} /> : <Pin size={14} />, label: state.entry.pinned ? 'Unpin' : 'Pin' },
    { id: 'divider2' },
    { id: 'delete', icon: <Trash2 size={14} />, label: 'Delete', danger: true },
  ];

  return (
    <div
      ref={ref}
      className="history-context-menu"
      style={{ top: state.y, left: state.x }}
    >
      {items.map((item) =>
        item.id.startsWith('divider') ? (
          <div key={item.id} className="history-ctx-divider" />
        ) : (
          <button
            key={item.id}
            className={`history-ctx-item ${(item as any).danger ? 'danger' : ''}`}
            onClick={() => { onAction(item.id, state.entry); onClose(); }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        )
      )}
    </div>
  );
};


const ConfirmModal: React.FC<{
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ title, message, confirmLabel, onConfirm, onCancel }) => (
  <div className="history-modal-overlay" onClick={onCancel}>
    <div className="history-modal" onClick={(e) => e.stopPropagation()}>
      <div className="history-modal-icon">
        <AlertCircle size={24} />
      </div>
      <h4 className="history-modal-title">{title}</h4>
      <p className="history-modal-message">{message}</p>
      <div className="history-modal-actions">
        <button className="history-modal-btn cancel" onClick={onCancel}>Cancel</button>
        <button className="history-modal-btn confirm" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  </div>
);


const SnippetSaveModal: React.FC<{
  entry: HistoryEntry;
  onSave: (name: string, folder: string) => void;
  onCancel: () => void;
}> = ({ entry, onSave, onCancel }) => {
  const [name, setName] = useState(entry.command.slice(0, 40));
  const [folder, setFolder] = useState('General');

  return (
    <div className="history-modal-overlay" onClick={onCancel}>
      <div className="history-modal wide" onClick={(e) => e.stopPropagation()}>
        <h4 className="history-modal-title">Save as Snippet</h4>
        <div className="history-modal-form">
          <label className="history-modal-label">Name</label>
          <input
            className="history-modal-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
          <label className="history-modal-label">Command</label>
          <code className="history-modal-code">{entry.command}</code>
          <label className="history-modal-label">Folder</label>
          <input
            className="history-modal-input"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="General"
          />
        </div>
        <div className="history-modal-actions">
          <button className="history-modal-btn cancel" onClick={onCancel}>Cancel</button>
          <button
            className="history-modal-btn confirm"
            onClick={() => name.trim() && onSave(name.trim(), folder.trim() || 'General')}
          >
            Save Snippet
          </button>
        </div>
      </div>
    </div>
  );
};


const FILTERS: { id: HistoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'agent', label: 'Agent' },
];


export const HistoryPanel: React.FC<HistoryPanelProps> = ({ onClose }) => {
  const {
    entries, isLoading, searchQuery, filter,
    showClearConfirm, snippetSaveEntry,
    load, deleteEntry, togglePin, clearHistory,
    search, setSearchQuery, setFilter,
    setShowClearConfirm, setSnippetSaveEntry,
    getGrouped,
  } = useHistoryStore();

  const { activeId, sessions } = useTerminalStore();
  const { addSnippet } = useSnippetsStore();
  const { addToast } = useToastStore();
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  useEffect(() => {
    load();
  }, []);


  const handleSearch = useCallback((value: string) => {
    setSearchQuery(value);
    search(value);
  }, [search, setSearchQuery]);


  const handleAction = useCallback((action: string, entry: HistoryEntry) => {
    switch (action) {
      case 'run':
      case 'insert':
        if (activeId) {
          writeTerminal(activeId, entry.command + (action === 'run' ? '\r' : ''));
          addToast('success', action === 'run' ? 'Command sent to terminal' : 'Inserted into terminal');
        } else {
          navigator.clipboard.writeText(entry.command);
          addToast('info', 'No active terminal — copied to clipboard');
        }
        break;
      case 'copy':
        navigator.clipboard.writeText(entry.command);
        addToast('info', 'Copied to clipboard');
        break;
      case 'agent': {
        const agentSession = sessions.find((s) => s.type === 'agent' && s.isActive);
        if (agentSession) {
          writeTerminal(agentSession.id, entry.command);
          addToast('success', 'Sent to agent');
        } else {
          navigator.clipboard.writeText(entry.command);
          addToast('info', 'No active agent — copied to clipboard');
        }
        break;
      }
      case 'snippet':
        setSnippetSaveEntry(entry);
        break;
      case 'pin':
        togglePin(entry.id);
        break;
      case 'delete':
        deleteEntry(entry.id);
        break;
    }
  }, [activeId, sessions, addToast, togglePin, deleteEntry, setSnippetSaveEntry]);

  const handleSaveSnippet = useCallback(async (name: string, folder: string) => {
    if (!snippetSaveEntry) return;
    await addSnippet({
      name,
      command: snippetSaveEntry.command,
      tags: [],
      folder,
      createdAt: Date.now(),
    });
    addToast('success', 'Saved as snippet');
    setSnippetSaveEntry(null);
  }, [snippetSaveEntry, addSnippet, addToast, setSnippetSaveEntry]);

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: HistoryEntry) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ entry, x: e.clientX, y: e.clientY });
  }, []);

  const toggleGroup = useCallback((label: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      next.has(label) ? next.delete(label) : next.add(label);
      return next;
    });
  }, []);


  const groups = getGrouped();
  const totalCount = entries.length;
  const pinnedCount = entries.filter((e) => e.pinned).length;


  return (
    <div className="panel-container">
      <div className="panel-header">
        <h3 className="panel-title">
          <Clock size={16} />
          Command History
          {totalCount > 0 && <span className="history-count">{totalCount}</span>}
        </h3>
        <div className="panel-header-actions">
          <button
            className="btn-icon btn-sm"
            onClick={() => setShowClearConfirm(true)}
            title="Clear all history"
            disabled={totalCount === 0}
          >
            <Trash2 size={14} />
          </button>
          {onClose && (
            <button className="btn-icon btn-sm" onClick={onClose} title="Close panel">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="panel-search">
        <div className="search-input-wrapper">
          <Search size={14} className="search-icon" />
          <input
            type="text"
            className="search-input"
            placeholder="Search commands..."
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
          />
          {searchQuery && (
            <button className="btn-icon btn-xs" onClick={() => handleSearch('')}>
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="panel-filters">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            className={`filter-btn ${filter === f.id ? 'active' : ''}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
            {f.id === 'all' && ` (${totalCount})`}
            {f.id === 'pinned' && ` (${pinnedCount})`}
          </button>
        ))}
      </div>

      <div className="panel-list">
        {isLoading ? (
          <div className="panel-empty">
            <div className="history-loading-spinner" />
            <span>Loading history...</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="panel-empty history-empty-state">
            <div className="history-empty-icon">
              <Clock size={32} />
            </div>
            <p className="history-empty-title">
              {searchQuery
                ? 'No matching commands'
                : filter === 'pinned'
                ? 'No pinned commands'
                : 'No command history yet'}
            </p>
            <p className="history-empty-hint">
              {searchQuery
                ? 'Try a different search term'
                : filter !== 'all'
                ? 'Switch to "All" to see all commands'
                : 'Run commands in terminal or agents to see them here'}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.label} className="history-group">
              <button
                className="history-group-header"
                onClick={() => toggleGroup(group.label)}
              >
                {collapsedGroups.has(group.label)
                  ? <ChevronRight size={14} />
                  : <ChevronDown size={14} />}
                <span className="history-group-label">{group.label}</span>
                <span className="history-group-count">{group.entries.length}</span>
              </button>

              {!collapsedGroups.has(group.label) && group.entries.map((entry) => (
                <div
                  key={entry.id}
                  className={`history-item ${entry.pinned ? 'pinned' : ''}`}
                  onClick={() => handleAction('insert', entry)}
                  onContextMenu={(e) => handleContextMenu(e, entry)}
                  title="Click to insert · Right-click for options"
                >
                  <div className="history-item-main">
                    <div className="history-item-top">
                      <code className="history-command">{entry.command}</code>
                      {entry.pinned && <Pin size={11} className="history-pin-badge" />}
                    </div>
                    <div className="history-meta">
                      <span className="history-meta-item">
                        {entry.source === 'agent'
                          ? <Bot size={11} />
                          : <Terminal size={11} />}
                        {entry.source === 'agent' ? 'Agent' : 'Terminal'}
                      </span>
                      <span className="history-meta-item">
                        {new Date(entry.timestamp).toLocaleString(undefined, {
                          month: 'short', day: 'numeric',
                          hour: '2-digit', minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="history-item-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => handleAction('run', entry)}
                      title="Run again"
                    >
                      <Play size={13} />
                    </button>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => togglePin(entry.id)}
                      title={entry.pinned ? 'Unpin' : 'Pin'}
                    >
                      {entry.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                    </button>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => handleAction('copy', entry)}
                      title="Copy"
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => deleteEntry(entry.id)}
                      title="Delete"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      {ctxMenu && (
        <ContextMenu
          state={ctxMenu}
          onAction={handleAction}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {showClearConfirm && (
        <ConfirmModal
          title="Clear All History"
          message="Are you sure? This will permanently delete all command history. Pinned commands will also be removed."
          confirmLabel="Clear All"
          onConfirm={clearHistory}
          onCancel={() => setShowClearConfirm(false)}
        />
      )}

      {snippetSaveEntry && (
        <SnippetSaveModal
          entry={snippetSaveEntry}
          onSave={handleSaveSnippet}
          onCancel={() => setSnippetSaveEntry(null)}
        />
      )}
    </div>
  );
};
