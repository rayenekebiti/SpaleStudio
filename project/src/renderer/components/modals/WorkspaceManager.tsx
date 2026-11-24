import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useState } from 'react';
import {
  X, Plus, Save, Trash2, Clock, Layers, Search, Pencil, Copy, FolderOpen, Check,
} from 'lucide-react';
import { freeSpaceName, useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { deleteSavedWorkspace } from '../../lib/delete-workspace';
import { useProjectStore } from '../../stores/project-store';
import { useToastStore } from '../../stores/toast-store';

export const WorkspaceManager: React.FC = () => {
  const open = useEnhancedWorkspaceStore((s) => s.openWorkspaceManager);
  const setOpen = useEnhancedWorkspaceStore((s) => s.setOpenWorkspaceManager);
  const workspaceList = useEnhancedWorkspaceStore((s) => s.workspaceList);
  const currentWorkspaceId = useEnhancedWorkspaceStore((s) => s.currentWorkspaceId);
  const currentProject = useProjectStore((s) => s.currentProject);
  const { addToast } = useToastStore();

  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) {
      setQuery('');
      void useEnhancedWorkspaceStore.getState().loadWorkspaceList();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  useSuppressNativeOverlay(!!open);
  if (!open) return null;

  const close = () => setOpen(false);

  const filtered = workspaceList.filter(
    (w) => !query || w.name.toLowerCase().includes(query.toLowerCase()),
  );

  const gather = () => useEnhancedWorkspaceStore.getState().gatherLiveState();

  const handleOpenWorkspace = async (id: string, name: string) => {
    if (id === currentWorkspaceId) { close(); return; }
    const ok = await useEnhancedWorkspaceStore.getState().openWorkspace(id);
    if (ok) {
      close();
      addToast('success', `Switched to workspace "${name}".`);
    }
  };

  const handleSaveCurrent = async () => {
    const suggested = freeSpaceName(currentProject?.workspaceName || 'New workspace');
    const name = await window.spalestudio.showInputDialog(
      'Save workspace',
      'Everything open right now — terminals, agents, layout and files — is saved under this name.',
      suggested,
    );
    if (!name || !name.trim()) return;
    if (await useEnhancedWorkspaceStore.getState().saveWorkspaceAs(name.trim(), gather)) {
      addToast('success', `Saved workspace "${name.trim()}".`);
    }
  };

  const handleRename = async (id: string, current: string) => {
    const name = await window.spalestudio.showInputDialog('Rename workspace', 'Enter a new name', current);
    if (!name || !name.trim() || name.trim() === current) return;
    await useEnhancedWorkspaceStore.getState().renameWorkspace(id, name.trim());
  };

  const handleDuplicate = async (id: string, name: string) => {
    if (id !== currentWorkspaceId) {
      addToast('info', `Open "${name}" first, then duplicate it.`);
      return;
    }
    if (await useEnhancedWorkspaceStore.getState().saveWorkspaceAs(freeSpaceName(`${name} (copy)`), gather)) {
      addToast('success', `Duplicated "${name}".`);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete workspace',
      `Delete the saved workspace "${name}"? Its layout, terminals and open files are removed. If it is open, it closes and its terminals end. The project and its other workspaces are not affected. This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    const result = await deleteSavedWorkspace(id);
    if (result === 'kept-open') return;
    addToast(result === 'deleted' ? 'info' : 'error', result === 'deleted' ? `Deleted "${name}".` : `Could not delete "${name}".`);
  };

  const formatDate = (iso: string) => {
    if (!iso) return 'Never opened';
    const diff = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(diff)) return 'Never opened';
    if (diff < 60_000) return 'Just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d ago`;
    return new Date(iso).toLocaleDateString();
  };

  return (
    <div className="modal-overlay" onClick={close}>
      <div className="modal modal-lg animate-scale-in" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3 className="modal-title">Workspaces</h3>
            {currentProject && (
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                in {currentProject.metadata.name}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-start' }}>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => { close(); window.dispatchEvent(new CustomEvent('spalestudio:new-workspace')); }}
            >
              <Plus size={14} /> New workspace
            </button>
            <button className="btn btn-secondary btn-sm" onClick={handleSaveCurrent}>
              <Save size={14} /> Save current
            </button>
            <button className="btn-icon" onClick={close} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ minHeight: 400 }}>
          {!currentProject ? (
            <div className="empty-state" style={{ paddingTop: 'var(--space-12)' }}>
              <FolderOpen size={40} className="empty-state-icon" />
              <h3 className="empty-state-title">No project open</h3>
              <p className="empty-state-desc">
                Workspaces belong to a project. Open one and its workspaces appear here.
              </p>
              <button
                className="btn btn-primary"
                style={{ marginTop: 'var(--space-4)' }}
                onClick={() => { close(); void useProjectStore.getState().requestOpenProject(); }}
              >
                <FolderOpen size={14} /> Open project
              </button>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: 'var(--space-4)', position: 'relative' }}>
                <Search
                  size={14}
                  style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }}
                />
                <input
                  className="input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search workspaces..."
                  style={{ paddingLeft: 36 }}
                />
              </div>

              {filtered.length === 0 ? (
                <div className="empty-state" style={{ paddingTop: 'var(--space-12)' }}>
                  <Layers size={40} className="empty-state-icon" />
                  <h3 className="empty-state-title">
                    {workspaceList.length === 0 ? 'No saved workspaces' : 'Nothing matches'}
                  </h3>
                  <p className="empty-state-desc">
                    {workspaceList.length === 0
                      ? 'Build one with New workspace — pick a folder, a grid, and which agents fill it. Or arrange things yourself and use Save current.'
                      : 'No workspace in this project matches that search.'}
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {filtered.map((w) => {
                    const isCurrent = w.id === currentWorkspaceId;
                    return (
                      <div
                        key={w.id}
                        className="new-terminal-path-item"
                        onClick={() => void handleOpenWorkspace(w.id, w.name)}
                        style={{ padding: 'var(--space-3) var(--space-4)', alignItems: 'center', gap: 'var(--space-2)' }}
                      >
                        <Layers size={16} style={{ flexShrink: 0, opacity: 0.6 }} />
                        <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>
                          {w.name}
                        </span>
                        {isCurrent && (
                          <span
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: 3,
                              fontSize: 10.5, fontWeight: 600, letterSpacing: 0.4,
                              textTransform: 'uppercase', color: 'var(--text-accent)',
                            }}
                          >
                            <Check size={11} strokeWidth={2.4} /> Open
                          </span>
                        )}
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 'var(--space-1)', alignItems: 'center' }}>
                          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', display: 'flex', alignItems: 'center', gap: 3 }}>
                            <Clock size={11} /> {formatDate(w.lastOpened)}
                          </span>
                          <button
                            className="btn-icon"
                            style={{ width: 22, height: 22 }}
                            title="Rename"
                            aria-label={`Rename ${w.name}`}
                            onClick={(e) => { e.stopPropagation(); void handleRename(w.id, w.name); }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            className="btn-icon"
                            style={{ width: 22, height: 22 }}
                            title="Duplicate"
                            aria-label={`Duplicate ${w.name}`}
                            onClick={(e) => { e.stopPropagation(); void handleDuplicate(w.id, w.name); }}
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            className="btn-icon"
                            style={{ width: 22, height: 22 }}
                            title="Delete"
                            aria-label={`Delete ${w.name}`}
                            onClick={(e) => { e.stopPropagation(); void handleDelete(w.id, w.name); }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
