import React, { useEffect, useState, useCallback, useRef } from 'react';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import {
  History, Copy, GitCommit, Tag, RefreshCw, GitBranch,
  FolderGit2, Plus, Loader, Check, ArrowRight,
  FileText, ChevronRight,
} from 'lucide-react';
import { useGitStore } from '../../stores/git-store';


function relativeTime(dateStr: string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diff = Math.max(0, now - then);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}


interface GitHistoryPanelProps {
  onSwitchTab?: (tab: string) => void;
}


export const GitHistoryPanel: React.FC<GitHistoryPanelProps> = ({ onSwitchTab }) => {
  const {
    commitLog, repoStatus, repoState, workspacePath,
    refreshLog, initRepo, stageAll, doCommit, setCommitMessage,
    stagedFiles, unstagedFiles, untrackedFiles,
  } = useGitStore();

  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [commitSuccess, setCommitSuccess] = useState(false);
  usePanelLifecycleBlocker(isInitializing||isCommitting?'Wait for this Git action to finish.':null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const successTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    refreshLog();
    return () => { if (successTimer.current) clearTimeout(successTimer.current); };
  }, [refreshLog]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await refreshLog();
    setIsRefreshing(false);
  }, [refreshLog]);

  const handleCopyHash = useCallback((hash: string) => {
    navigator.clipboard.writeText(hash);
    setCopiedHash(hash);
    setTimeout(() => setCopiedHash(null), 1500);
  }, []);

  const handleInitRepo = useCallback(async () => {
    if (!workspacePath) return;
    setIsInitializing(true);
    await initRepo(workspacePath);
    setIsInitializing(false);
  }, [workspacePath, initRepo]);

  const handleViewChanges = useCallback(() => {
    if (onSwitchTab) onSwitchTab('changes');
  }, [onSwitchTab]);

  const handleCommitAll = useCallback(async () => {
    setIsCommitting(true);
    setCommitError(null);
    setCommitSuccess(false);
    try {
      await stageAll();
      setCommitMessage('Initial commit');
      await new Promise(r => setTimeout(r, 50));
      const result = await doCommit();
      if (result.success) {
        setCommitSuccess(true);
        successTimer.current = setTimeout(() => setCommitSuccess(false), 3000);
        await refreshLog();
      } else {
        setCommitError(result.error || 'Commit failed');
      }
    } catch (e: any) {
      setCommitError(e.message || 'Unexpected error');
    } finally {
      setIsCommitting(false);
    }
  }, [stageAll, setCommitMessage, doCommit, refreshLog]);


  if (repoState === 'no-repo' || (!repoStatus && repoState !== 'empty')) {
    const folderName = workspacePath ? workspacePath.split(/[/\\]/).pop() : null;

    return (
      <div className="ghl-panel">
        <div className="ghl-canvas">
          <div className="ghl-canvas-dots" />

          <div className="ghl-card ghl-card--init">
            <div className="ghl-card-header">
              <div className="ghl-card-header-icon">
                <FolderGit2 size={16} strokeWidth={2} />
              </div>
              <span className="ghl-card-header-label">
                {folderName || 'Project'}
              </span>
            </div>

            <div className="ghl-card-body">
              <div className="ghl-card-icon-wrap">
                <div className="ghl-card-icon-glow" />
                <div className="ghl-card-icon">
                  <GitCommit size={24} strokeWidth={1.8} />
                </div>
              </div>

              <h2 className="ghl-card-title">Initialize Repository</h2>
              <p className="ghl-card-desc">
                Set up version control to track changes, collaborate, and manage your project history.
              </p>

              {workspacePath && (
                <div className="ghl-card-path">
                  <FolderGit2 size={12} />
                  <span>{workspacePath}</span>
                </div>
              )}

              <div className="ghl-card-actions">
                <button
                  className="ghl-btn ghl-btn--primary"
                  onClick={handleInitRepo}
                  disabled={isInitializing}
                >
                  {isInitializing ? (
                    <Loader size={15} className="ghl-spin" />
                  ) : (
                    <Plus size={15} />
                  )}
                  <span>{isInitializing ? 'Initializing...' : 'Initialize Repository'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
        <style>{styles}</style>
      </div>
    );
  }


  if (repoState === 'empty' || commitLog.length === 0) {
    const changeCount = repoStatus?.files.length ?? 0;
    const staged = stagedFiles();
    const unstaged = unstagedFiles();
    const untracked = untrackedFiles();
    const repoName = repoStatus?.name || workspacePath?.split(/[/\\]/).pop() || 'Repository';
    const branch = repoStatus?.currentBranch || 'master';
    const hasChanges = changeCount > 0;

    return (
      <div className="ghl-panel">
        <div className="ghl-canvas">
          <div className="ghl-canvas-dots" />

          <div className="ghl-card">
            <div className="ghl-card-header">
              <div className="ghl-card-header-icon">
                <FolderGit2 size={14} strokeWidth={2} />
              </div>
              <span className="ghl-card-header-label">{repoName}</span>
              <span className="ghl-card-branch">
                <GitBranch size={12} />
                {branch}
              </span>
              <button
                className="ghl-card-refresh"
                onClick={handleRefresh}
                title="Refresh"
              >
                <RefreshCw size={13} className={isRefreshing ? 'ghl-spin' : ''} />
              </button>
            </div>

            <div className="ghl-card-body">
              <div className="ghl-card-icon-wrap">
                <div className="ghl-card-icon-glow ghl-card-icon-glow--accent" />
                <div className="ghl-card-icon ghl-card-icon--accent">
                  <History size={24} strokeWidth={1.8} />
                </div>
              </div>

              <h2 className="ghl-card-title">No commits yet</h2>
              <p className="ghl-card-desc">
                Start tracking your project history by creating your first commit.
              </p>

              {hasChanges ? (
                <div className="ghl-card-status">
                  <div className="ghl-card-status-dot ghl-card-status-dot--warning" />
                  <span className="ghl-card-status-text">
                    <strong>{changeCount}</strong> file{changeCount !== 1 ? 's' : ''} changed
                  </span>
                  {staged.length > 0 && (
                    <span className="ghl-card-status-detail">
                      {staged.length} staged
                    </span>
                  )}
                  {unstaged.length > 0 && (
                    <span className="ghl-card-status-detail">
                      {unstaged.length} modified
                    </span>
                  )}
                  {untracked.length > 0 && (
                    <span className="ghl-card-status-detail">
                      {untracked.length} untracked
                    </span>
                  )}
                </div>
              ) : (
                <div className="ghl-card-status">
                  <div className="ghl-card-status-dot ghl-card-status-dot--muted" />
                  <span className="ghl-card-status-text ghl-card-status-text--muted">
                    No changes detected
                  </span>
                </div>
              )}

              {commitError && (
                <div className="ghl-card-feedback ghl-card-feedback--error">
                  {commitError}
                </div>
              )}
              {commitSuccess && (
                <div className="ghl-card-feedback ghl-card-feedback--success">
                  <Check size={14} />
                  Commit created successfully
                </div>
              )}

              <div className="ghl-card-actions">
                {hasChanges ? (
                  <>
                    <button
                      className="ghl-btn ghl-btn--primary"
                      onClick={handleCommitAll}
                      disabled={isCommitting}
                    >
                      {isCommitting ? (
                        <Loader size={15} className="ghl-spin" />
                      ) : (
                        <Check size={15} />
                      )}
                      <span>{isCommitting ? 'Committing...' : 'Commit All'}</span>
                      <span className="ghl-btn-badge">{changeCount}</span>
                    </button>
                    <button
                      className="ghl-btn ghl-btn--secondary"
                      onClick={handleViewChanges}
                    >
                      <FileText size={15} />
                      <span>View Changes</span>
                      <ChevronRight size={14} className="ghl-btn-arrow" />
                    </button>
                  </>
                ) : (
                  <div className="ghl-card-empty-hint">
                    <FileText size={14} />
                    <span>Add files to your project to get started</span>
                  </div>
                )}
              </div>

              {hasChanges && (
                <p className="ghl-card-hint">
                  Commit your changes before pushing
                </p>
              )}
            </div>
          </div>
        </div>
        <style>{styles}</style>
      </div>
    );
  }


  return (
    <div className="ghl-panel">
      <div className="ghl-header">
        <div className="ghl-header-left">
          <History size={15} />
          <span className="ghl-header-title">History</span>
          <span className="ghl-count">{commitLog.length}</span>
        </div>
        <button
          className="btn-icon btn-icon-xs"
          onClick={handleRefresh}
          title="Refresh history"
        >
          <RefreshCw size={14} className={isRefreshing ? 'ghl-spin' : ''} />
        </button>
      </div>

      <div className="ghl-list">
        {commitLog.map((commit, idx) => {
          const isHead = idx === 0;
          const branchRefs = commit.refs
            ? commit.refs.split(',').map(r => r.trim()).filter(Boolean)
            : [];

          return (
            <div
              key={commit.hash}
              className={`ghl-item rail ${isHead ? 'ghl-item-head is-active' : ''}`}
            >
              <div className="ghl-item-top">
                <button
                  className={`ghl-hash ${copiedHash === commit.hash ? 'ghl-hash-copied' : ''}`}
                  onClick={() => handleCopyHash(commit.hash)}
                  title="Copy full hash"
                >
                  <GitCommit size={12} />
                  <span>{commit.shortHash}</span>
                  <Copy size={10} className="ghl-hash-copy-icon" />
                </button>
                <span className="ghl-date">{relativeTime(commit.date)}</span>
              </div>
              <div className="ghl-message" title={commit.message}>
                {commit.message}
              </div>
              <div className="ghl-item-bottom">
                <span className="ghl-author">{commit.author}</span>
                {branchRefs.length > 0 && (
                  <div className="ghl-refs">
                    {branchRefs.map((ref, ri) => {
                      const isTag = ref.startsWith('tag:');
                      return (
                        <span
                          key={ri}
                          className={`ghl-ref ${isTag ? 'ghl-ref-tag' : 'ghl-ref-branch'}`}
                        >
                          {isTag ? <Tag size={10} /> : <GitBranch size={10} />}
                          <span>{isTag ? ref.replace('tag:', '').trim() : ref}</span>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <style>{styles}</style>
    </div>
  );
};


const styles = `


.ghl-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
}


.ghl-canvas {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
  padding: 32px 24px;
}

.ghl-canvas-dots {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(var(--border-secondary) 1px, transparent 1px);
  background-size: 20px 20px;
  pointer-events: none;
}


.ghl-card {
  position: relative;
  width: 100%;
  max-width: 380px;
  border-radius: var(--radius-lg);
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  animation: spv-modal-in var(--dur-normal) var(--ease-out) both;
}

.ghl-card--init {
  max-width: 360px;
}


.ghl-card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  background: var(--bg-hover);
  border-bottom: 1px solid var(--border-secondary);
}

.ghl-card-header-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--bg-press);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.ghl-card-header-label {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.ghl-card-branch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--text-accent);
  background: var(--accent-muted);
  padding: 3px 10px;
  border-radius: var(--radius-full);
  white-space: nowrap;
  flex-shrink: 0;
}

.ghl-card-refresh {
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
  flex-shrink: 0;
}
.ghl-card-refresh:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.ghl-card-refresh:active {
  transform: scale(0.92);
  transition-duration: var(--dur-instant);
}


.ghl-card-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 28px 24px 24px;
  gap: 4px;
}


.ghl-card-icon-wrap {
  position: relative;
  margin-bottom: 12px;
}

.ghl-card-icon-glow {
  position: absolute;
  inset: -8px;
  border-radius: var(--radius-full);
  background: var(--bg-press);
  filter: blur(8px);
}
.ghl-card-icon-glow--accent {
  background: var(--accent-muted);
}

.ghl-card-icon {
  position: relative;
  width: 52px;
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-lg);
  background: var(--bg-press);
  border: 1px solid var(--border-secondary);
  color: var(--text-tertiary);
}
.ghl-card-icon--accent {
  background: var(--accent-muted);
  border-color: rgba(var(--brass-rgb), 0.28);
  color: var(--text-accent);
}


.ghl-card-title {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: var(--weight-bold);
  color: var(--text-primary);
  letter-spacing: var(--track-snug);
  margin: 8px 0 0;
  text-align: center;
  line-height: var(--leading-tight);
}

.ghl-card-desc {
  font-size: var(--text-base);
  color: var(--text-tertiary);
  text-align: center;
  line-height: var(--leading-relaxed);
  max-width: 300px;
  margin: 4px 0 0;
}

.ghl-card-path {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 12px;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  color: var(--text-tertiary);
  max-width: 100%;
  overflow: hidden;
}
.ghl-card-path span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}


.ghl-card-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  width: 100%;
}

.ghl-card-status-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  flex-shrink: 0;
  color: var(--text-quaternary);
  box-shadow: 0 0 7px -1px currentColor;
}
.ghl-card-status-dot--warning {
  background: var(--warning);
  color: var(--warning);
}
.ghl-card-status-dot--muted {
  background: var(--text-quaternary);
  box-shadow: none;
}

.ghl-card-status-text {
  font-size: var(--text-base);
  color: var(--text-secondary);
}
.ghl-card-status-text strong {
  color: var(--text-primary);
  font-weight: var(--weight-bold);
}
.ghl-card-status-text--muted {
  color: var(--text-tertiary);
}

.ghl-card-status-detail {
  font-size: var(--text-xs);
  color: var(--text-tertiary);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--bg-press);
}


.ghl-card-feedback {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  animation: spv-drop var(--dur-quick) var(--ease-out) both;
}

.ghl-card-feedback--error {
  background: var(--danger-subtle);
  border: 1px solid var(--border-danger);
  color: var(--danger);
}

.ghl-card-feedback--success {
  background: var(--success-subtle);
  border: 1px solid var(--success);
  color: var(--success);
}


.ghl-card-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  margin-top: 20px;
}

.ghl-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 20px;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  font-family: var(--font-sans);
  border: none;
  border-radius: 10px;
  cursor: pointer;
  position: relative;
  overflow: hidden;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.ghl-btn:active:not(:disabled) {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}

.ghl-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.ghl-btn--primary {
  color: var(--btn-primary-text);
  background: var(--btn-primary-bg);
  box-shadow:
    var(--shadow-sm),
    0 0 0 1px rgba(var(--brass-rgb), 0.3);
}
.ghl-btn--primary:hover:not(:disabled) {
  background: var(--btn-primary-hover);
  box-shadow:
    0 2px 8px -1px rgba(var(--brass-rgb), 0.35),
    0 0 0 1px rgba(var(--brass-rgb), 0.4);
  transform: translate3d(0, -1px, 0);
}
.ghl-btn--primary:active:not(:disabled) {
  transform: translate3d(0, 0, 0) scale(0.97);
  box-shadow: 0 0 0 1px rgba(var(--brass-rgb), 0.3);
}

.ghl-btn--secondary {
  color: var(--text-secondary);
  background: var(--btn-secondary-bg);
  border: 1px solid var(--border-secondary);
}
.ghl-btn--secondary:hover:not(:disabled) {
  background: var(--btn-secondary-hover);
  border-color: var(--border-primary);
  color: var(--text-primary);
  transform: translate3d(0, -1px, 0);
}
.ghl-btn--secondary:active:not(:disabled) {
  transform: translate3d(0, 0, 0) scale(0.97);
  background: var(--bg-press);
}

.ghl-btn-badge {
  font-size: var(--text-xs);
  font-weight: var(--weight-bold);
  min-width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  border-radius: var(--radius-full);
  background: rgba(0, 0, 0, 0.18);
  line-height: 1;
}

.ghl-btn-arrow {
  margin-left: auto;
  opacity: 0.5;
  transition:
    transform var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out);
}
.ghl-btn--secondary:hover .ghl-btn-arrow {
  transform: translateX(2px);
  opacity: 0.8;
}


.ghl-card-empty-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 12px 16px;
  border-radius: 10px;
  background: var(--bg-hover);
  border: 1px dashed var(--border-primary);
  font-size: var(--text-sm);
  color: var(--text-tertiary);
}


.ghl-card-hint {
  font-size: var(--text-xs);
  color: var(--text-quaternary);
  text-align: center;
  margin-top: 12px;
}


.ghl-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-secondary);
  flex-shrink: 0;
}
.ghl-header-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-secondary);
}
.ghl-header-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--text-primary);
  letter-spacing: var(--track-snug);
}
.ghl-count {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--text-tertiary);
  background: var(--bg-hover);
  padding: 1px 7px;
  border-radius: var(--radius-full);
}

.ghl-list {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-2);
}
.ghl-list::-webkit-scrollbar { width: 6px; }
.ghl-list::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: var(--radius-full);
}
.ghl-list::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}

.ghl-item {
  position: relative;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  margin-bottom: 2px;
  transition: background-color var(--dur-fast) var(--ease-out);
}
.ghl-item:hover { background: var(--bg-hover); }
.ghl-item-head {
  background: var(--bg-active);
}
.ghl-item-head:hover { background: var(--bg-active); }

.ghl-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-1);
}

.ghl-hash {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--text-accent);
  background: none;
  border: none;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.ghl-hash:hover { background: var(--bg-press); color: var(--text-accent); }
.ghl-hash:active {
  transform: scale(0.96);
  transition-duration: var(--dur-instant);
}
.ghl-hash-copy-icon {
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-out);
}
.ghl-hash:hover .ghl-hash-copy-icon { opacity: 0.6; }
.ghl-hash-copied { color: var(--success); }
.ghl-hash-copied svg { animation: spv-check-pop var(--dur-normal) var(--ease-spring) both; }

.ghl-date {
  font-size: var(--text-xs);
  color: var(--text-tertiary);
  flex-shrink: 0;
}

.ghl-message {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--text-primary);
  line-height: var(--leading-snug);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-bottom: var(--space-1);
}

.ghl-item-bottom {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.ghl-author {
  font-size: var(--text-xs);
  color: var(--text-tertiary);
}

.ghl-refs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.ghl-ref {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  padding: 1px 6px;
  border-radius: var(--radius-full);
  line-height: 1.6;
}
.ghl-ref-branch {
  color: var(--text-accent);
  background: var(--accent-muted);
}
.ghl-ref-tag {
  color: var(--warning);
  background: var(--warning-subtle);
}


.ghl-spin {
  animation: spv-spin 900ms linear infinite;
}
`;
