import React, { useEffect, useState, useCallback } from 'react';
import {
  GitBranch, ArrowUp, ArrowDown, RefreshCw, Archive,
  Plus, Minus, Undo2, Check, AlertCircle, ChevronDown,
  ChevronRight, Loader, FolderGit2, Edit3, ArrowRight,
  HelpCircle, AlertTriangle, File,
} from 'lucide-react';
import { useGitStore } from '../../stores/git-store';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';


const statusConfig: Record<string, { icon: React.ReactNode; color: string; label: string; bg: string }> = {
  modified:   { icon: <Edit3 size={13} />,          color: 'var(--warning)',        label: 'Modified',   bg: 'var(--warning-subtle)' },
  added:      { icon: <Plus size={13} />,           color: 'var(--success)',        label: 'Added',      bg: 'var(--success-subtle)' },
  deleted:    { icon: <Minus size={13} />,          color: 'var(--danger)',         label: 'Deleted',    bg: 'var(--danger-subtle)' },
  renamed:    { icon: <ArrowRight size={13} />,     color: 'var(--info)',           label: 'Renamed',    bg: 'var(--info-subtle)' },
  untracked:  { icon: <HelpCircle size={13} />,     color: 'var(--text-tertiary)',  label: 'Untracked',  bg: 'var(--bg-hover)' },
  conflicted: { icon: <AlertTriangle size={13} />,  color: 'var(--danger)',         label: 'Conflicted', bg: 'var(--danger-subtle)' },
};

const SECTION_ACCENT = {
  alert:   { color: 'var(--danger)',  background: 'var(--danger-subtle)' },
  staged:  { color: 'var(--success)', background: 'var(--success-subtle)' },
  changed: { color: 'var(--warning)', background: 'var(--warning-subtle)' },
} as const;

const FileStatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const cfg = statusConfig[status] || statusConfig.modified;
  return (
    <span className="gp2-status-badge" style={{ color: cfg.color, background: cfg.bg }} title={cfg.label}>
      {cfg.icon}
    </span>
  );
};


const Section: React.FC<{
  title: string;
  count: number;
  defaultOpen?: boolean;
  accent?: React.CSSProperties;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, count, defaultOpen = true, accent, actions, children }) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="gp2-section">
      <button className="gp2-section-header" onClick={() => setOpen(v => !v)}>
        <span className="gp2-section-chevron" data-open={open}>
          <ChevronRight size={13} />
        </span>
        <span className="gp2-section-title">{title}</span>
        <span className="gp2-section-count" style={accent}>
          {count}
        </span>
        {actions && <span className="gp2-section-actions" onClick={e => e.stopPropagation()}>{actions}</span>}
      </button>
      <div className="gp2-section-body" data-open={open}>
        {open && children}
      </div>
    </div>
  );
};


interface FileRowProps {
  file: { path: string; name: string; status: string; area: string };
  staged: boolean;
  onSelect: (path: string, staged: boolean) => void;
  onStage?: (path: string) => void;
  onUnstage?: (path: string) => void;
  onDiscard?: (path: string) => void;
}

const FileRow: React.FC<FileRowProps> = ({ file, staged, onSelect, onStage, onUnstage, onDiscard }) => {
  const dir = file.path.replace(/[/\\][^/\\]*$/, '');
  const showDir = dir !== file.name && dir.length > 0;

  return (
    <div className="gp2-file" onClick={() => onSelect(file.path, staged)}>
      <FileStatusBadge status={file.status} />
      <div className="gp2-file-info">
        <span className="gp2-file-name">{file.name}</span>
        {showDir && <span className="gp2-file-dir">{dir}</span>}
      </div>
      <div className="gp2-file-actions" onClick={e => e.stopPropagation()}>
        {onDiscard && (
          <button className="gp2-file-btn gp2-file-btn--danger" onClick={() => onDiscard(file.path)} title="Discard changes">
            <Undo2 size={13} />
          </button>
        )}
        {onUnstage && (
          <button className="gp2-file-btn" onClick={() => onUnstage(file.path)} title="Unstage">
            <Minus size={13} />
          </button>
        )}
        {onStage && (
          <button className="gp2-file-btn gp2-file-btn--accent" onClick={() => onStage(file.path)} title="Stage">
            <Plus size={13} />
          </button>
        )}
      </div>
    </div>
  );
};


export const GitPanel: React.FC = () => {
  const {
    repoPath, repoStatus, commitMessage, isLoading, lastError, lastAction,
    stageFiles, stageAll, unstageFiles, discardFiles,
    setCommitMessage, doCommit, commitAndPush,
    doPush, doPull, doFetch,
    refreshAll, selectFile,
    stagedFiles, unstagedFiles, untrackedFiles, conflictedFiles,
  } = useGitStore();

  const [commitWarning, setCommitWarning] = useState('');
  usePanelLifecycleBlocker(isLoading?'Wait for this Git operation to finish.':null);

  useEffect(() => { refreshAll(); }, []);

  const staged     = stagedFiles();
  const unstaged   = unstagedFiles();
  const untracked  = untrackedFiles();
  const conflicted = conflictedFiles();

  const hasRepo      = !!repoPath && !!repoStatus;
  const isClean      = repoStatus?.isClean ?? true;
  const hasConflicts = repoStatus?.hasConflicts ?? false;

  const handleSelect  = useCallback((path: string, isStaged: boolean) => selectFile(path, isStaged), [selectFile]);
  const handleStage   = useCallback((p: string) => stageFiles([p]), [stageFiles]);
  const handleUnstage = useCallback((p: string) => unstageFiles([p]), [unstageFiles]);
  const handleDiscard = useCallback((p: string) => {
    if (confirm(`Discard changes to "${p}"?`)) discardFiles([p]);
  }, [discardFiles]);

  const handleCommit = useCallback(() => {
    if (!commitMessage.trim()) { setCommitWarning('Please enter a commit message'); return; }
    if (staged.length === 0) { setCommitWarning('No staged files to commit'); return; }
    setCommitWarning('');
    doCommit();
  }, [commitMessage, staged, doCommit]);

  const handleCommitAndPush = useCallback(() => {
    if (!commitMessage.trim()) { setCommitWarning('Please enter a commit message'); return; }
    if (staged.length === 0) { setCommitWarning('No staged files to commit'); return; }
    setCommitWarning('');
    commitAndPush();
  }, [commitMessage, staged, commitAndPush]);

  if (!hasRepo) {
    return (
      <div className="gp2-root">
        <div className="gp2-empty-canvas">
          <div className="gp2-empty-dots" />
          <div className="empty gp2-empty-card">
            <div className="empty-icon">
              <FolderGit2 size={24} strokeWidth={1.8} />
            </div>
            <h2 className="empty-title">Open a repository</h2>
            <p className="empty-desc">Point SpaleStudio at a folder containing a Git repository and every change starts tracking itself.</p>
          </div>
        </div>
        <style>{gp2Styles}</style>
      </div>
    );
  }

  const statusColor = hasConflicts ? 'var(--danger)' : isClean ? 'var(--success)' : 'var(--warning)';

  return (
    <div className="gp2-root">

      <div className="gp2-commit-card">
        <div className="gp2-commit-card-inner">
          <div className="gp2-quick-actions">
            <div className="gp2-quick-actions-left">
              <span className="gp2-status-dot" style={{ background: statusColor, color: statusColor }} />
              <span className="gp2-quick-label">{isClean ? 'Clean' : hasConflicts ? 'Conflicts' : 'Changes'}</span>
            </div>
            <div className="gp2-quick-actions-right">
              <button className="gp2-quick-btn" onClick={() => doPush()} disabled={isLoading} title="Push">
                <ArrowUp size={14} />
              </button>
              <button className="gp2-quick-btn" onClick={() => doPull()} disabled={isLoading} title="Pull">
                <ArrowDown size={14} />
              </button>
              <button className="gp2-quick-btn" onClick={() => doFetch()} disabled={isLoading} title="Fetch">
                <RefreshCw size={14} />
              </button>
              <button className="gp2-quick-btn" onClick={() => refreshAll()} disabled={isLoading} title="Refresh">
                {isLoading ? <Loader size={14} className="gp2-spin" /> : <Archive size={14} />}
              </button>
            </div>
            {lastAction && <span className="gp2-last-action">{lastAction}</span>}
          </div>

          <div className="gp2-commit-input-wrap">
            <textarea
              className="gp2-commit-input"
              placeholder="Commit message..."
              value={commitMessage}
              onChange={e => { setCommitMessage(e.target.value); if (commitWarning) setCommitWarning(''); }}
              rows={3}
            />
          </div>

          {commitWarning && (
            <div className="gp2-commit-warning">
              <AlertCircle size={12} />
              <span>{commitWarning}</span>
            </div>
          )}

          {lastError && (
            <div className="gp2-error-banner">
              <AlertCircle size={13} />
              <span>{lastError}</span>
            </div>
          )}

          <div className="gp2-commit-buttons">
            <button
              className="gp2-btn gp2-btn--primary"
              onClick={handleCommit}
              disabled={isLoading || !commitMessage.trim() || staged.length === 0}
            >
              <Check size={14} />
              <span>Commit</span>
              {staged.length > 0 && <span className="gp2-btn-badge">{staged.length}</span>}
            </button>
            <button
              className="gp2-btn gp2-btn--secondary"
              onClick={handleCommitAndPush}
              disabled={isLoading || !commitMessage.trim() || staged.length === 0}
            >
              <ArrowUp size={14} />
              <span>Commit & Push</span>
            </button>
          </div>
        </div>
      </div>

      <div className="gp2-files-scroll">
        {conflicted.length > 0 && (
          <Section title="Conflicts" count={conflicted.length} accent={SECTION_ACCENT.alert}>
            {conflicted.map(f => (
              <FileRow key={f.path} file={f} staged={false} onSelect={handleSelect} onStage={handleStage} />
            ))}
          </Section>
        )}

        {staged.length > 0 && (
          <Section title="Staged Changes" count={staged.length} accent={SECTION_ACCENT.staged}>
            {staged.map(f => (
              <FileRow key={f.path} file={f} staged onSelect={handleSelect} onUnstage={handleUnstage} />
            ))}
          </Section>
        )}

        {unstaged.length > 0 && (
          <Section
            title="Changes"
            count={unstaged.length}
            accent={SECTION_ACCENT.changed}
            actions={
              <button className="gp2-section-action-btn" onClick={() => stageAll()} title="Stage all">
                <Plus size={12} />
              </button>
            }
          >
            {unstaged.map(f => (
              <FileRow key={f.path} file={f} staged={false} onSelect={handleSelect} onStage={handleStage} onDiscard={handleDiscard} />
            ))}
          </Section>
        )}

        {untracked.length > 0 && (
          <Section title="Untracked" count={untracked.length}>
            {untracked.map(f => (
              <FileRow key={f.path} file={f} staged={false} onSelect={handleSelect} onStage={handleStage} />
            ))}
          </Section>
        )}

        {staged.length === 0 && unstaged.length === 0 && untracked.length === 0 && conflicted.length === 0 && (
          <div className="gp2-clean">
            <div className="gp2-clean-icon">
              <Check size={18} />
            </div>
            <span>Working tree clean</span>
          </div>
        )}
      </div>

      <style>{gp2Styles}</style>
    </div>
  );
};


const gp2Styles = `


.gp2-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
}


.gp2-empty-canvas {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
  padding: 32px 24px;
}
.gp2-empty-dots {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(var(--border-secondary) 1px, transparent 1px);
  background-size: 20px 20px;
  pointer-events: none;
}
.gp2-empty-card {
  position: relative;
  padding: 32px;
  border-radius: var(--radius-lg);
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  box-shadow: var(--shadow-lg);
  max-width: 320px;
}
.gp2-empty-card .empty-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  color: var(--text-primary);
  margin: 4px 0 0;
}
.gp2-empty-card .empty-desc {
  margin: 0;
}


.gp2-commit-card {
  flex-shrink: 0;
  padding: 12px;
}

.gp2-commit-card-inner {
  border-radius: var(--radius-lg);
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  box-shadow: var(--shadow-md);
  overflow: hidden;
}


.gp2-quick-actions {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-secondary);
  background: var(--bg-hover);
  gap: 8px;
}

.gp2-quick-actions-left {
  display: flex;
  align-items: center;
  gap: 6px;
}

.gp2-status-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  flex-shrink: 0;
  box-shadow: 0 0 7px -1px currentColor;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.gp2-quick-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--text-tertiary);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
}

.gp2-quick-actions-right {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.gp2-quick-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.gp2-quick-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gp2-quick-btn:active:not(:disabled) {
  transform: scale(0.92);
  transition-duration: var(--dur-instant);
}
.gp2-quick-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.gp2-last-action {
  font-size: var(--text-2xs);
  color: var(--text-tertiary);
  white-space: nowrap;
  opacity: 0.7;
}


.gp2-commit-input-wrap {
  padding: 10px 12px 0;
}

.gp2-commit-input {
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-input);
  border: 1px solid var(--input-border);
  border-radius: 10px;
  color: var(--input-text);
  font-size: var(--text-base);
  font-family: var(--font-sans);
  resize: vertical;
  min-height: 58px;
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}
.gp2-commit-input:hover {
  border-color: var(--border-strong);
}
.gp2-commit-input:focus {
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px rgba(var(--brass-rgb), 0.16);
}
.gp2-commit-input::placeholder {
  color: var(--input-placeholder);
}


.gp2-commit-warning {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  margin: 6px 12px 0;
  font-size: var(--text-xs);
  color: var(--warning);
  background: var(--warning-subtle);
  border-radius: 8px;
  animation: spv-rise var(--dur-quick) var(--ease-out) both;
}


.gp2-error-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  margin: 6px 12px 0;
  font-size: var(--text-sm);
  color: var(--danger);
  background: var(--danger-subtle);
  border: 1px solid var(--border-danger);
  border-radius: 8px;
  animation: spv-rise var(--dur-quick) var(--ease-out) both;
}


.gp2-commit-buttons {
  display: flex;
  gap: 6px;
  padding: 10px 12px 12px;
}

.gp2-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 16px;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  font-family: var(--font-sans);
  border: none;
  border-radius: 9px;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
  white-space: nowrap;
}
.gp2-btn:active:not(:disabled) {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}
.gp2-btn:disabled { opacity: 0.4; cursor: not-allowed; }

.gp2-btn--primary {
  flex: 1;
  color: var(--btn-primary-text);
  background: var(--btn-primary-bg);
  box-shadow:
    var(--shadow-sm),
    0 0 0 1px rgba(var(--brass-rgb), 0.25);
}
.gp2-btn--primary:hover:not(:disabled) {
  background: var(--btn-primary-hover);
  box-shadow:
    0 4px 12px -2px rgba(var(--brass-rgb), 0.35),
    0 0 0 1px rgba(var(--brass-rgb), 0.4);
  transform: translate3d(0, -1px, 0);
}

.gp2-btn--secondary {
  color: var(--text-secondary);
  background: var(--btn-secondary-bg);
  border: 1px solid var(--border-secondary);
}
.gp2-btn--secondary:hover:not(:disabled) {
  background: var(--btn-secondary-hover);
  border-color: var(--border-primary);
  color: var(--text-primary);
  transform: translate3d(0, -1px, 0);
}

.gp2-btn-badge {
  font-size: var(--text-2xs);
  font-weight: var(--weight-bold);
  min-width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: var(--radius-full);
  background: rgba(0, 0, 0, 0.18);
  line-height: 1;
}


.gp2-files-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.gp2-files-scroll::-webkit-scrollbar { width: 5px; }
.gp2-files-scroll::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: var(--radius-full);
}
.gp2-files-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}


.gp2-section {
  margin: 0;
}

.gp2-section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 7px 14px;
  background: none;
  border: none;
  color: var(--text-secondary);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  cursor: pointer;
  font-family: var(--font-sans);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}
.gp2-section-header:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.gp2-section-chevron {
  display: flex;
  align-items: center;
  color: var(--text-quaternary);
  transition: transform var(--dur-quick) var(--ease-out);
}
.gp2-section-chevron[data-open="true"] {
  transform: rotate(90deg);
}

.gp2-section-title {
  flex: 1;
  text-align: left;
}

.gp2-section-count {
  font-size: var(--text-2xs);
  font-weight: var(--weight-bold);
  min-width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  border-radius: var(--radius-full);
  background: var(--bg-hover);
  color: var(--text-tertiary);
  line-height: 1;
}

.gp2-section-actions {
  display: flex;
  align-items: center;
}

.gp2-section-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.gp2-section-action-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gp2-section-action-btn:active {
  transform: scale(0.9);
  transition-duration: var(--dur-instant);
}

.gp2-section-body {
  overflow: hidden;
}
.gp2-section-body[data-open="true"] {
  animation: spv-drop var(--dur-quick) var(--ease-out) both;
}


.gp2-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 14px 5px 28px;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out);
  min-height: 32px;
}
.gp2-file:hover {
  background: var(--bg-hover);
}

.gp2-status-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
  transition: transform var(--dur-fast) var(--ease-out);
}
.gp2-file:hover .gp2-status-badge {
  transform: scale(1.08);
}

.gp2-file-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.gp2-file-name {
  font-size: 12.5px;
  font-weight: var(--weight-medium);
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gp2-file-dir {
  font-size: 10.5px;
  color: var(--text-quaternary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gp2-file-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out);
}
.gp2-file:hover .gp2-file-actions {
  opacity: 1;
}

.gp2-file-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.gp2-file-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gp2-file-btn:active {
  transform: scale(0.9);
  transition-duration: var(--dur-instant);
}
.gp2-file-btn--accent:hover {
  background: var(--accent-muted);
  color: var(--text-accent);
}
.gp2-file-btn--danger:hover {
  background: var(--danger-subtle);
  color: var(--danger);
}


.gp2-clean {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 20px;
  color: var(--text-tertiary);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  animation: spv-rise var(--dur-slow) var(--ease-out) both;
}
.gp2-clean-icon {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  background: var(--success-subtle);
  color: var(--success);
}


.gp2-spin {
  animation: spv-spin 900ms linear infinite;
}
`;
