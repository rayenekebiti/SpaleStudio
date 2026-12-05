import React, { useEffect, useState, useCallback } from 'react';
import { Search, Plus, Edit3, Trash2, Copy, Code2, Tag, FolderOpen, X, Check } from 'lucide-react';
import { useSnippetsStore } from '../../stores/snippets-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { writeTerminal } from '../../lib/terminal-input';

const SnippetForm: React.FC<{
  initial?: { name: string; command: string; tags: string; folder: string };
  onSubmit: (data: { name: string; command: string; tags: string[]; folder: string }) => void;
  onCancel: () => void;
}> = ({ initial, onSubmit, onCancel }) => {
  const [name, setName] = useState(initial?.name || '');
  const [command, setCommand] = useState(initial?.command || '');
  const [tags, setTags] = useState(initial?.tags || '');
  const [folder, setFolder] = useState(initial?.folder || 'General');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim()) return;
    onSubmit({
      name: name.trim(),
      command: command.trim(),
      tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
      folder: folder.trim() || 'General',
    });
  };

  return (
    <form className="snippet-form" onSubmit={handleSubmit}>
      <input
        className="input"
        placeholder="Snippet name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
      />
      <textarea
        className="input snippet-command-input"
        placeholder="Command or code..."
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        rows={3}
      />
      <div className="snippet-form-row">
        <input
          className="input"
          placeholder="Tags (comma separated)"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          style={{ flex: 1 }}
        />
        <input
          className="input"
          placeholder="Folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          style={{ width: 120 }}
        />
      </div>
      <div className="snippet-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!name.trim() || !command.trim()}>
          <Check size={14} />
          {initial ? 'Update' : 'Create'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
};

interface SnippetsPanelProps {
  onClose?: () => void;
}

export const SnippetsPanel: React.FC<SnippetsPanelProps> = ({ onClose }) => {
  const {
    snippets, isLoading, searchQuery, editingSnippet, showCreateForm,
    load, addSnippet, updateSnippet, deleteSnippet, search, setSearchQuery,
    setEditing, setShowCreateForm,
  } = useSnippetsStore();
  const { activeId } = useTerminalStore();
  const { addToast } = useToastStore();
  const [groupBy, setGroupBy] = useState<'none' | 'folder'>('folder');

  useEffect(() => {
    load();
  }, []);

  const handleSearch = useCallback((value: string) => {
    setSearchQuery(value);
    search(value);
  }, [search, setSearchQuery]);

  const handleInsert = useCallback((command: string) => {
    if (activeId) {
      writeTerminal(activeId, command);
      addToast('success', 'Snippet inserted');
    } else {
      navigator.clipboard.writeText(command);
      addToast('info', 'Copied to clipboard');
    }
  }, [activeId, addToast]);

  const handleCopy = useCallback((command: string) => {
    navigator.clipboard.writeText(command);
    addToast('info', 'Copied to clipboard');
  }, [addToast]);

  const handleCreate = useCallback(async (data: { name: string; command: string; tags: string[]; folder: string }) => {
    await addSnippet({ ...data, createdAt: Date.now() });
    addToast('success', `Snippet "${data.name}" created`);
  }, [addSnippet, addToast]);

  const handleUpdate = useCallback(async (data: { name: string; command: string; tags: string[]; folder: string }) => {
    if (!editingSnippet) return;
    await updateSnippet(editingSnippet.id, data);
    addToast('success', 'Snippet updated');
  }, [editingSnippet, updateSnippet, addToast]);

  const handleDelete = useCallback(async (id: number, name: string) => {
    if (confirm(`Delete snippet "${name}"?`)) {
      await deleteSnippet(id);
      addToast('success', 'Snippet deleted');
    }
  }, [deleteSnippet, addToast]);

  const grouped = groupBy === 'folder'
    ? snippets.reduce<Record<string, typeof snippets>>((acc, s) => {
        const f = s.folder || 'General';
        if (!acc[f]) acc[f] = [];
        acc[f].push(s);
        return acc;
      }, {})
    : { 'All': snippets };

  return (
    <div className="panel-container">
      <div className="panel-header">
        <h3 className="panel-title">
          <Code2 size={16} />
          Snippets
        </h3>
        <div className="panel-header-actions">
          <button
            className="btn-icon btn-sm"
            onClick={() => { setEditing(null); setShowCreateForm(true); }}
            title="New snippet"
          >
            <Plus size={14} />
          </button>
          {onClose && (
            <button
              className="btn-icon btn-sm"
              onClick={onClose}
              title="Close panel"
            >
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
            placeholder="Search snippets..."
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
        <button
          className={`filter-btn ${groupBy === 'none' ? 'active' : ''}`}
          onClick={() => setGroupBy('none')}
        >
          All ({snippets.length})
        </button>
        <button
          className={`filter-btn ${groupBy === 'folder' ? 'active' : ''}`}
          onClick={() => setGroupBy('folder')}
        >
          By Folder
        </button>
      </div>

      {(showCreateForm || editingSnippet) && (
        <div style={{ padding: 'var(--space-2) var(--space-3)' }}>
          <SnippetForm
            initial={editingSnippet ? {
              name: editingSnippet.name,
              command: editingSnippet.command,
              tags: editingSnippet.tags.join(', '),
              folder: editingSnippet.folder,
            } : undefined}
            onSubmit={editingSnippet ? handleUpdate : handleCreate}
            onCancel={() => { setShowCreateForm(false); setEditing(null); }}
          />
        </div>
      )}

      <div className="panel-list">
        {isLoading ? (
          <div className="panel-empty">Loading...</div>
        ) : snippets.length === 0 ? (
          <div className="panel-empty">
            {searchQuery ? 'No matching snippets' : 'No snippets yet. Click + to create one.'}
          </div>
        ) : (
          Object.entries(grouped).map(([folder, items]) => (
            <div key={folder} className="snippet-group">
              {groupBy === 'folder' && (
                <div className="snippet-group-header">
                  <FolderOpen size={13} />
                  {folder} ({items.length})
                </div>
              )}
              {items.map((snippet) => (
                <div
                  key={snippet.id}
                  className="snippet-item"
                  onClick={() => handleInsert(snippet.command)}
                  title="Click to insert into terminal"
                >
                  <div className="snippet-item-main">
                    <div className="snippet-name">{snippet.name}</div>
                    <code className="snippet-command">{snippet.command}</code>
                    {snippet.tags.length > 0 && (
                      <div className="snippet-tags">
                        {snippet.tags.map((tag) => (
                          <span key={tag} className="snippet-tag">
                            <Tag size={10} />
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="snippet-item-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => setEditing(snippet)}
                      title="Edit"
                    >
                      <Edit3 size={13} />
                    </button>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => handleCopy(snippet.command)}
                      title="Copy"
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="btn-icon btn-xs"
                      onClick={() => handleDelete(snippet.id, snippet.name)}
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
    </div>
  );
};
