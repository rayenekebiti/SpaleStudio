import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Folder, FolderOpen, FolderPlus, Pin, Trash2 } from 'lucide-react';
import { useProjectStore } from '../../stores/project-store';
import { useToastStore } from '../../stores/toast-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useGitStore } from '../../stores/git-store';
import { SpaleAppIcon } from '../common/SpaleLogo';
import type { RecentProject } from '../../../shared/types';
import { pickFolder } from '../common/FolderPicker';


interface ProjectGateScreenProps {
  onProjectReady: () => void;
}


function formatRelativeTime(isoDate: string): string {
  const diff = Date.now() - new Date(isoDate).getTime();
  if (!Number.isFinite(diff)) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(isoDate).toLocaleDateString();
}

function shortenPath(dir: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  const parts = dir.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return dir;
  return [parts[0], '…', ...parts.slice(-2)].join(sep);
}

function folderLabel(filePath: string): string {
  return shortenPath(filePath.replace(/[\\/][^\\/]+$/, '') || filePath);
}

function walkRows(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT') return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-pg-nav]'))
    .filter(row => !(row as HTMLButtonElement).disabled);
  if (!rows.length) return;
  const at = rows.findIndex(row => row === target || row.contains(target));
  const next = at < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1)
    : Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)));
  e.preventDefault();
  rows[next].focus();
}


export const ProjectGateScreen: React.FC<ProjectGateScreenProps> = React.memo(({ onProjectReady }) => {
  const {
    loadRecent, newProject, openProject, openProjectFromPath,
    removeFromRecent, togglePinRecent,
  } = useProjectStore.getState();
  const recentProjects = useProjectStore(s => s.recentProjects);

  const [showNewForm, setShowNewForm] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectDir, setProjectDir] = useState('');
  const [loading, setLoading] = useState(false);
  const [openingPicker, setOpeningPicker] = useState(false);
  const actionPending = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    let wait = 220;
    try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) wait = 0; } catch { }
    window.setTimeout(onProjectReady, wait);
  };

  useEffect(() => {
    void loadRecent().catch(error => {
      useToastStore.getState().addToast('error', `Could not load recent projects: ${String(error)}`);
    });
  }, []);

  useEffect(() => {
    for (const id of LEGACY_STYLE_IDS) document.getElementById(id)?.remove();
    for (const el of Array.from(document.head.querySelectorAll('style'))) {
      if (el.id !== STYLE_ID && el.textContent?.includes(LEGACY_MARKER)) el.remove();
    }
    const existing = document.getElementById(STYLE_ID);
    if (existing) { existing.textContent = stylesheet; return; }
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);

  const [isMaximized, setIsMaximized] = useState(false);
  useEffect(() => {
    if (!window.spalestudio?.windowIsMaximized) return;
    void window.spalestudio.windowIsMaximized().then(setIsMaximized).catch(() => {});
    return window.spalestudio.onWindowMaximizedChange?.(setIsMaximized);
  }, []);


  const handleBrowseDir = async () => {
    const dir = await pickFolder({ title: 'Where the project lives', key: 'projectDir' });
    if (dir) {
      setProjectDir(dir);
      if (!projectName.trim()) {
        setProjectName(dir.split(/[\\/]/).pop() || '');
      }
    }
  };

  const runProjectAction = async (action: () => Promise<boolean>, failure: string) => {
    if (actionPending.current || leaving) return;
    actionPending.current = true;
    setLoading(true);
    let opened = false;
    try {
      opened = await action();
      if (opened) leave();
    } catch (error) {
      useToastStore.getState().addToast('error', `${failure}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoading(false);
      if (!opened) actionPending.current = false;
    }
  };

  const handleNewProject = () => runProjectAction(async () => {
    const name = projectName.trim() || 'Untitled Project';
    const cwd = projectDir.trim();
    const filePath = await newProject(name, '', cwd);
    if (!filePath) return false;
    if (cwd) {
      useFileExplorerStore.getState().setRootPath(cwd);
      useGitStore.getState().setRepoPath(cwd);
    }
    return true;
  }, 'Could not create project');

  const handleOpenProject = () => runProjectAction(async () => {
    setOpeningPicker(true);
    try { return await openProject(); }
    finally { setOpeningPicker(false); }
  }, 'Could not open project');

  const handleOpenRecent = (rp: RecentProject) => runProjectAction(async () => {
    if (rp.exists === false) {
      const remove = await window.spalestudio.showConfirmDialog(
        'Project file not found',
        `"${rp.name}" is not on disk right now. Remove it from your recent projects? Nothing is deleted - if it lives on a drive or share that is disconnected, keep it and reconnect.`,
        'Remove from list',
      );
      if (remove) await removeFromRecent(rp.filePath);
      return false;
    }
    return openProjectFromPath(rp.filePath);
  }, `Could not open "${rp.name}"`);

  const cancelNewForm = () => {
    setShowNewForm(false);
    setProjectName('');
    setProjectDir('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (actionPending.current || leaving) return;
    if (e.key === 'Enter') handleNewProject();
    if (e.key === 'Escape') cancelNewForm();
  };

  const sortedRecent = useMemo(() => {
    const pinned = recentProjects.filter((r) => r.pinned);
    const unpinned = recentProjects.filter((r) => !r.pinned);
    return [...pinned, ...unpinned];
  }, [recentProjects]);

  const hasRecent = sortedRecent.length > 0;

  const rootClass = ['pg-backdrop', leaving ? 'is-leaving' : ''].filter(Boolean).join(' ');

  return (
    <div className={rootClass}>

      <div className="topbar pg-bar">
        <div className="topbar-brand">
          <SpaleAppIcon size={18} className="topbar-brand-mark" />
          <span className="topbar-brand-name">SpaleStudio</span>
        </div>
        <div className={`topbar-window-controls pg-wc${isMaximized ? ' maximized' : ''}`}>
          <button className="topbar-wc-btn" onClick={() => window.spalestudio?.windowMinimize()} title="Minimize" aria-label="Minimize">
            <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M0 5 H10" /></svg>
          </button>
          <button className="topbar-wc-btn" onClick={() => window.spalestudio?.windowToggleMaximize()} title={isMaximized ? 'Restore' : 'Maximize'} aria-label={isMaximized ? 'Restore' : 'Maximize'}>
            {isMaximized ? (
              <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M2.5 2.5 V0.5 H9.5 V7.5 H7.5" /><rect x="0.5" y="2.5" width="7" height="7" /></svg>
            ) : (
              <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="9" height="9" /></svg>
            )}
          </button>
          <button className="topbar-wc-btn close" onClick={() => window.spalestudio?.windowClose()} title="Close" aria-label="Close">
            <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M0.5 0.5 L9.5 9.5 M9.5 0.5 L0.5 9.5" /></svg>
          </button>
        </div>
      </div>

      <div className="pg-field">
        <div className="pg-container" onKeyDown={walkRows}>

          <header className="pg-head">
            <SpaleAppIcon size={28} className="pg-mark" />
            <div className="pg-head-text">
              <h1 className="pg-title">Projects</h1>
              <p className="pg-phase">{hasRecent ? 'Open a recent project or start a new one.' : 'Start your first project.'}</p>
            </div>
          </header>

          <section className="pg-section" aria-label={showNewForm ? 'New project' : 'Start'}>
            <div className="pg-label">{showNewForm ? 'New project' : 'Start'}</div>
            {showNewForm ? (
              <div className="pg-form">
                <input
                  className="pg-name-input"
                  type="text"
                  placeholder="Project name"
                  aria-label="Project name"
                  value={projectName}
                  onChange={e => setProjectName(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={loading}
                  autoFocus
                />
                <button
                  className="pg-dir-btn"
                  disabled={loading}
                  onClick={handleBrowseDir}
                  title={projectDir || 'Choose the folder the project lives in'}
                >
                  <Folder size={15} />
                  {projectDir ? (
                    <span className="pg-dir-path">{shortenPath(projectDir)}</span>
                  ) : (
                    <span className="pg-dir-placeholder">Choose folder</span>
                  )}
                </button>
                <div className="pg-form-btns">
                  <button className="pg-btn pg-btn-ghost" disabled={loading} onClick={cancelNewForm}>
                    Cancel <span className="pg-kbd">Esc</span>
                  </button>
                  <button className="pg-btn pg-btn-primary" disabled={loading} onClick={handleNewProject}>
                    Create <span className="pg-kbd">Enter</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="pg-rows">
                <button className="pg-way" data-pg-nav disabled={loading} onClick={() => setShowNewForm(true)}>
                  <FolderPlus className="pg-ico" size={16} />
                  <span className="pg-name">New project</span>
                  <span className="pg-sub">Choose a folder</span>
                </button>
                <button className="pg-way" data-pg-nav disabled={loading} onClick={handleOpenProject}>
                  <FolderOpen className="pg-ico" size={16} />
                  <span className="pg-name">Open project</span>
                  <span className="pg-sub" role="status" aria-live="polite">{openingPicker ? 'Waiting for the file picker...' : 'Choose a .spv file'}</span>
                </button>
              </div>
            )}
          </section>

          {hasRecent && (
            <section className="pg-section" aria-label="Recent projects">
              <div className="pg-label">Recent <span className="pg-count">{sortedRecent.length}</span></div>
              <div className="pg-rows">
                {sortedRecent.map(rp => {
                  const missing = rp.exists === false;
                  return (
                    <div
                      key={rp.filePath}
                      className={`pg-row${missing ? ' is-missing' : ''}${loading ? ' is-busy' : ''}${rp.pinned ? ' is-pinned' : ''}`}
                      role="button"
                      tabIndex={0}
                      data-pg-nav
                      title={missing ? `${rp.filePath} — not on disk right now` : rp.filePath}
                      aria-label={`Open project ${rp.name}`}
                      aria-disabled={loading || undefined}
                      onClick={() => { if (!loading) handleOpenRecent(rp); }}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          if (!loading) handleOpenRecent(rp);
                        }
                      }}
                    >
                      <Folder className="pg-ico" size={16} aria-hidden="true" />
                      <span className="pg-name">{rp.name}</span>
                      <span className={missing ? 'pg-note' : 'pg-sub pg-path'}>
                        {missing ? 'Not on disk right now' : folderLabel(rp.filePath)}
                      </span>
                      <span className="pg-time">{formatRelativeTime(rp.lastOpened)}</span>
                      <button
                        type="button"
                        className={`pg-row-act${rp.pinned ? ' is-on' : ''}`}
                        title={rp.pinned ? 'Unpin' : 'Pin to the top'}
                        aria-label={rp.pinned ? `Unpin ${rp.name}` : `Pin ${rp.name} to the top`}
                        aria-pressed={rp.pinned}
                        onClick={(e) => { e.stopPropagation(); togglePinRecent(rp.filePath); }}
                        onKeyDown={(e) => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') e.stopPropagation(); }}
                      >
                        <Pin size={13} />
                      </button>
                      <button
                        type="button"
                        className="pg-row-act is-remove"
                        title="Remove from this list (does not delete the file)"
                        aria-label={`Remove ${rp.name} from recent projects`}
                        onClick={(e) => { e.stopPropagation(); removeFromRecent(rp.filePath); }}
                        onKeyDown={(e) => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') e.stopPropagation(); }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
});


const STYLE_ID = 'pg-gate-styles-v4';
const LEGACY_STYLE_IDS = ['pg-gate-styles', 'pg-gate-styles-v2', 'pg-gate-styles-v3'];
const LEGACY_MARKER = '.pg-action-card';

const stylesheet = `
  @keyframes pg-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

.pg-backdrop {
  position: fixed;
  inset: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bg-primary);
  z-index: var(--z-overlay);
  -webkit-app-region: drag;
}

.pg-backdrop button,
.pg-backdrop input,
.pg-backdrop textarea,
.pg-backdrop select,
.pg-backdrop a,
.pg-backdrop [role="button"],
.pg-container {
  -webkit-app-region: no-drag;
}

.pg-backdrop .pg-head,
.pg-backdrop .pg-label {
  -webkit-app-region: drag;
}

.pg-bar .pg-wc { margin-left: auto; }

.pg-field {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px 48px;
}
.pg-container {
  width: min(600px, 100%);
  max-height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 22px;
  box-sizing: border-box;
  animation: pg-in var(--dur-slow) var(--ease-out) both;
}
.pg-container::-webkit-scrollbar { width: 8px; }
.pg-container::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }

.pg-backdrop.is-leaving { animation: pg-leave 220ms var(--ease-in) both; pointer-events: none; }
@keyframes pg-leave { from { opacity: 1; } to { opacity: 0; } }

.pg-head { display: flex; align-items: center; gap: 12px; padding: 0 8px; user-select: none; min-width: 0; }
.pg-mark { display: block; flex-shrink: 0; }
.pg-head-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pg-title { margin: 0; font-size: 15px; line-height: 20px; font-weight: 600; letter-spacing: -0.01em; color: var(--text-primary); }
.pg-phase { margin: 0; font-size: 12px; line-height: 16px; color: var(--text-secondary); }

.pg-section { display: flex; flex-direction: column; min-width: 0; }
.pg-label {
  display: flex; align-items: center; gap: 6px;
  padding: 0 8px 6px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-tertiary);
  user-select: none;
}
.pg-count { font-family: var(--font-mono); font-weight: 500; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
.pg-rows { display: flex; flex-direction: column; border-top: 1px solid var(--border-secondary); }

.pg-way, .pg-row {
  display: flex; align-items: center; gap: 10px;
  min-height: 34px;
  padding: 0 8px;
  border: none;
  border-bottom: 1px solid var(--border-secondary);
  border-radius: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
  user-select: none;
  min-width: 0;
  outline: none;
  transition: background var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.pg-way:hover, .pg-row:hover { background: var(--bg-hover); color: var(--text-primary); }
.pg-way:focus-visible, .pg-row:focus-visible { background: var(--bg-hover); color: var(--text-primary); box-shadow: inset 2px 0 0 var(--accent); }
.pg-way:disabled { opacity: 0.55; cursor: not-allowed; }
.pg-row.is-busy { cursor: default; opacity: 0.55; }

.pg-ico { flex-shrink: 0; color: var(--text-tertiary); }
.pg-way:hover .pg-ico, .pg-row:hover .pg-ico, .pg-way:focus-visible .pg-ico, .pg-row:focus-visible .pg-ico { color: var(--text-secondary); }
.pg-name {
  flex: 0 1 auto; min-width: 0;
  font-weight: 500; color: var(--text-primary);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pg-sub {
  flex: 1 1 auto; min-width: 0;
  font-size: 12px; color: var(--text-tertiary);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pg-path { font-family: var(--font-mono); font-size: 11px; color: var(--text-quaternary); }
.pg-time {
  flex-shrink: 0;
  font-family: var(--font-mono); font-size: 11px;
  color: var(--text-quaternary); font-variant-numeric: tabular-nums;
}

.pg-row.is-missing .pg-name { color: var(--text-quaternary); text-decoration: line-through; text-decoration-thickness: 1px; }
.pg-row.is-missing .pg-ico { color: var(--warning); }
.pg-note { flex: 1 1 auto; min-width: 0; font-size: 11px; color: var(--warning); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.pg-row-act {
  display: inline-flex; align-items: center; justify-content: center;
  flex-shrink: 0;
  width: 22px; height: 22px; padding: 0;
  border: none; border-radius: var(--radius-sm);
  background: transparent; color: var(--text-quaternary);
  cursor: pointer; opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out);
}
.pg-row-act:first-of-type { margin-left: 2px; }
.pg-row:hover .pg-row-act, .pg-row:focus-within .pg-row-act, .pg-row-act:focus-visible { opacity: 1; }
.pg-row-act.is-on { opacity: 1; color: var(--text-accent); }
.pg-row-act:hover { background: var(--bg-tertiary); color: var(--text-primary); }
.pg-row-act.is-remove:hover { color: var(--danger); }
.pg-row-act:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }

.pg-form {
  display: flex; flex-direction: column; gap: 8px;
  padding: 10px 0 0;
  border-top: 1px solid var(--border-secondary);
}
.pg-name-input, .pg-dir-btn {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  outline: none;
  box-sizing: border-box;
  transition: border-color var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out);
}
.pg-name-input::placeholder { color: var(--text-quaternary); }
.pg-name-input:focus { border-color: var(--accent); }
.pg-dir-btn {
  display: flex; align-items: center; gap: 8px;
  cursor: pointer; text-align: left; min-width: 0;
}
.pg-dir-btn:hover, .pg-dir-btn:focus-visible { border-color: var(--accent); background: var(--bg-hover); }
.pg-dir-btn svg { flex-shrink: 0; color: var(--text-tertiary); }
.pg-dir-path {
  flex: 1; min-width: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font-family: var(--font-mono); font-size: 12px;
}
.pg-dir-placeholder { color: var(--text-quaternary); }
.pg-form-btns { display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }
.pg-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  font: inherit;
  font-size: 12.5px; font-weight: 500;
  cursor: pointer; outline: none;
  transition: background var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.pg-btn:focus-visible { box-shadow: 0 0 0 1px var(--accent); }
.pg-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.pg-btn-primary { background: var(--accent-muted); border-color: rgba(var(--accent-rgb), 0.34); color: var(--text-primary); }
.pg-btn-primary:hover { background: rgba(var(--accent-rgb), 0.24); border-color: var(--accent); }
.pg-btn-ghost { background: transparent; border-color: var(--border-primary); color: var(--text-secondary); }
.pg-btn-ghost:hover { background: var(--bg-hover); color: var(--text-primary); }
.pg-kbd {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0 4px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-primary);
  font-family: var(--font-mono); font-size: 10px; line-height: 14px; font-weight: 500; color: var(--text-tertiary);
}

@media (max-width: 520px) {
  .pg-path { display: none; }
  .pg-way .pg-sub { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .pg-container { animation: none; }
  .pg-way, .pg-row, .pg-row-act { transition: none; }
}
`;
