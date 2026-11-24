import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useState, useEffect } from 'react';
import {
  X, FolderOpen, Plus, Star, Trash2, Clock, FileText, Search,
} from 'lucide-react';
import { useProjectStore } from '../../stores/project-store';
import { useToastStore } from '../../stores/toast-store';
import { pickFolder } from '../common/FolderPicker';

interface ProjectManagerProps {
  onProjectLoaded?: (restore: ReturnType<ReturnType<typeof useProjectStore.getState>['applyProject']>) => void;
}

export const ProjectManager: React.FC<ProjectManagerProps> = () => {
  const {
    showProjectManager, closeProjectManager,
    recentProjects, loadRecent, removeFromRecent, togglePinRecent,
    requestOpenProject, requestOpenProjectFromPath, requestNewProject,
  } = useProjectStore();
  const { addToast } = useToastStore();

  const [view, setView] = useState<'recent' | 'new'>('recent');
  const [searchQuery, setSearchQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCwd, setNewCwd] = useState('');

  useEffect(() => {
    if (showProjectManager) {
      loadRecent();
      setView('recent');
      setSearchQuery('');
    }
  }, [showProjectManager]);

  useSuppressNativeOverlay(!!showProjectManager);
  if (!showProjectManager) return null;

  const filtered = recentProjects
    .filter((p) => !searchQuery || p.name.toLowerCase().includes(searchQuery.toLowerCase()) || p.filePath.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime();
    });

  const handleOpen = async () => {
    if (await requestOpenProject()) closeProjectManager();
  };

  const handleOpenRecent = async (filePath: string) => {
    if (await requestOpenProjectFromPath(filePath)) closeProjectManager();
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    if (await requestNewProject(name, newDesc.trim(), newCwd.trim())) {
      closeProjectManager();
      addToast('success', `Created "${name}"`);
    }
  };

  const handleBrowse = async () => {
    const dir = await pickFolder({ title: 'Where the project lives', key: 'projectDir' });
    if (dir) setNewCwd(dir);
  };

  const formatDate = (iso: string) => {
    const d = new Date(iso);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
    return d.toLocaleDateString();
  };

  return (
    <div className="modal-overlay" onClick={closeProjectManager}>
      <div className="modal modal-lg animate-scale-in" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">
            {view === 'recent' ? 'Projects' : 'New Project'}
          </h3>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            {view === 'recent' ? (
              <>
                <button className="btn btn-secondary btn-sm" onClick={() => setView('new')}>
                  <Plus size={14} /> New Project
                </button>
                <button className="btn btn-secondary btn-sm" onClick={handleOpen}>
                  <FolderOpen size={14} /> Open .spv
                </button>
              </>
            ) : (
              <button className="btn btn-ghost btn-sm" onClick={() => setView('recent')}>
                Back
              </button>
            )}
            <button className="btn-icon" onClick={closeProjectManager}>
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ minHeight: 400 }}>
          {view === 'recent' ? (
            <>
              <div style={{ marginBottom: 'var(--space-4)' }}>
                <div style={{ position: 'relative' }}>
                  <Search size={14} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
                  <input
                    className="input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search projects..."
                    style={{ paddingLeft: 36 }}
                  />
                </div>
              </div>

              {filtered.length === 0 ? (
                <div className="empty-state" style={{ paddingTop: 'var(--space-12)' }}>
                  <FileText size={40} className="empty-state-icon" />
                  <h3 className="empty-state-title">No recent projects</h3>
                  <p className="empty-state-desc">
                    Create a new project or open an existing .spv file to get started.
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {filtered.map((project) => (
                    <div
                      key={project.filePath}
                      className="new-terminal-path-item"
                      onClick={() => handleOpenRecent(project.filePath)}
                      style={{ padding: 'var(--space-3) var(--space-4)', alignItems: 'flex-start', flexDirection: 'column', gap: 'var(--space-1)' }}
                    >
                      <div style={{ display: 'flex', width: '100%', alignItems: 'center', gap: 'var(--space-2)' }}>
                        <FileText size={16} style={{ flexShrink: 0, opacity: 0.6 }} />
                        <span style={{ fontFamily: 'var(--font-sans)', fontWeight: 600, fontSize: 13, color: 'var(--text-primary)' }}>
                          {project.name}
                        </span>
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 'var(--space-1)' }}>
                          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', display: 'flex', alignItems: 'center', gap: 2 }}>
                            <Clock size={11} /> {formatDate(project.lastOpened)}
                          </span>
                          <button
                            className="btn-icon"
                            onClick={(e) => { e.stopPropagation(); togglePinRecent(project.filePath); }}
                            style={{ width: 22, height: 22 }}
                            title={project.pinned ? 'Unpin' : 'Pin'}
                          >
                            <Star size={12} fill={project.pinned ? 'currentColor' : 'none'} style={{ color: project.pinned ? 'var(--warning)' : 'var(--text-tertiary)' }} />
                          </button>
                          <button
                            className="btn-icon"
                            onClick={(e) => { e.stopPropagation(); removeFromRecent(project.filePath); }}
                            style={{ width: 22, height: 22 }}
                            title="Remove"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', paddingLeft: 24 }}>
                        {project.filePath}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="auth-form">
              <div className="input-group">
                <label className="input-label">Project Name *</label>
                <input
                  className="input"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="My Workspace"
                  autoFocus
                />
              </div>

              <div className="input-group">
                <label className="input-label">Description (optional)</label>
                <input
                  className="input"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Project description..."
                />
              </div>

              <div className="input-group">
                <label className="input-label">Default Working Directory (optional)</label>
                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                  <input
                    className="input"
                    value={newCwd}
                    onChange={(e) => setNewCwd(e.target.value)}
                    placeholder="Select a directory..."
                    style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
                  />
                  <button className="btn btn-secondary" onClick={handleBrowse}>
                    <FolderOpen size={14} /> Browse
                  </button>
                </div>
              </div>

              <button
                className="btn btn-primary btn-lg"
                onClick={handleCreate}
                disabled={!newName.trim()}
                style={{ width: '100%', marginTop: 'var(--space-4)' }}
              >
                Create Project
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
