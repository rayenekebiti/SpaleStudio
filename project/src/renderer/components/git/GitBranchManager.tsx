import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  GitBranch, Search, Check, Trash2, Plus, ChevronDown,
  ChevronRight, RefreshCw, Globe, Loader, ArrowUp, ArrowDown,
} from 'lucide-react';
import { useGitStore } from '../../stores/git-store';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';


export const GitBranchManager: React.FC = () => {
  const {
    branches, repoStatus, refreshBranches,
    switchBranch, createBranch, deleteBranch,
  } = useGitStore();

  const [search, setSearch] = useState('');
  const [remotesOpen, setRemotesOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [checkoutNew, setCheckoutNew] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  usePanelLifecycleBlocker(newBranchName.trim()||deleteConfirm||switching||isRefreshing
    ?'Finish or cancel the branch form/action before closing or moving this view.':null);

  const searchRef = useRef<HTMLInputElement>(null);
  const newBranchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { refreshBranches(); }, [refreshBranches]);
  useEffect(() => {
    if (createOpen && newBranchRef.current) newBranchRef.current.focus();
  }, [createOpen]);


  const localBranches = useMemo(() =>
    branches.filter(b => !b.isRemote).filter(b => b.name.toLowerCase().includes(search.toLowerCase())),
    [branches, search],
  );
  const remoteBranches = useMemo(() =>
    branches.filter(b => b.isRemote).filter(b => b.name.toLowerCase().includes(search.toLowerCase())),
    [branches, search],
  );


  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await refreshBranches();
    setIsRefreshing(false);
  }, [refreshBranches]);

  const handleSwitch = useCallback(async (name: string) => {
    setSwitching(name);
    setActionError(null);
    const result = await switchBranch(name);
    setSwitching(null);
    if (!result.success) setActionError(result.error ?? 'Failed to switch branch');
  }, [switchBranch]);

  const handleDelete = useCallback(async (name: string) => {
    setActionError(null);
    const result = await deleteBranch(name);
    setDeleteConfirm(null);
    if (!result.success) setActionError(result.error ?? 'Failed to delete branch');
  }, [deleteBranch]);

  const handleCreate = useCallback(async () => {
    const trimmed = newBranchName.trim();
    if (!trimmed) return;
    setActionError(null);
    const result = await createBranch(trimmed, checkoutNew);
    if (result.success) {
      setNewBranchName('');
      setCreateOpen(false);
    } else {
      setActionError(result.error ?? 'Failed to create branch');
    }
  }, [newBranchName, checkoutNew, createBranch]);

  const isValidBranchName = (name: string): boolean => {
    const trimmed = name.trim();
    return trimmed.length > 0 && !/\s/.test(trimmed);
  };


  if (!repoStatus) {
    return (
      <div className="gb2-root">
        <div className="gb2-empty-canvas">
          <div className="gb2-empty-dots" />
          <div className="empty gb2-empty-card">
            <div className="empty-icon">
              <GitBranch size={24} strokeWidth={1.8} />
            </div>
            <h2 className="empty-title">Open a repository</h2>
            <p className="empty-desc">Load a folder with a Git repository and you can switch, create and prune branches from here.</p>
          </div>
        </div>
        <style>{gb2Styles}</style>
      </div>
    );
  }


  return (
    <div className="gb2-root">

      <div className="gb2-hero">
        <div className="gb2-hero-inner">
          <div className="gb2-hero-left">
            <div className="gb2-hero-icon">
              <GitBranch size={15} />
            </div>
            <div className="gb2-hero-info">
              <span className="gb2-hero-label">Current Branch</span>
              <span className="gb2-hero-name">{repoStatus.currentBranch}</span>
            </div>
          </div>
          <div className="gb2-hero-right">
            {(repoStatus.ahead > 0) && (
              <span className="gb2-hero-sync gb2-hero-sync--up"><ArrowUp size={11} />{repoStatus.ahead}</span>
            )}
            {(repoStatus.behind > 0) && (
              <span className="gb2-hero-sync gb2-hero-sync--down"><ArrowDown size={11} />{repoStatus.behind}</span>
            )}
            <button className="gb2-hero-refresh" onClick={handleRefresh} title="Refresh">
              <RefreshCw size={13} className={isRefreshing ? 'gb2-spin' : ''} />
            </button>
          </div>
        </div>
      </div>

      {actionError && (
        <div className="gb2-error">
          <span>{actionError}</span>
          <button className="gb2-error-x" onClick={() => setActionError(null)}>&times;</button>
        </div>
      )}

      <div className="gb2-search-wrap">
        <Search size={13} className="gb2-search-icon" />
        <input
          ref={searchRef}
          type="text"
          className="gb2-search"
          placeholder="Filter branches..."
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
      </div>

      <div className="gb2-scroll">

        <div className="gb2-section">
          <div className="gb2-section-label">
            Local
            <span className="gb2-section-count">{localBranches.length}</span>
          </div>

          {localBranches.length === 0 && (
            <div className="gb2-none">No matching local branches</div>
          )}

          {localBranches.map(branch => (
            <div
              key={branch.name}
              className={`gb2-branch rail ${branch.isCurrent ? 'gb2-branch--current is-active' : ''} ${switching === branch.name ? 'gb2-branch--switching' : ''}`}
              onClick={() => !branch.isCurrent && handleSwitch(branch.name)}
              role="button"
              tabIndex={0}
            >
              <div className="gb2-branch-left">
                {branch.isCurrent && (
                  <span className="gb2-branch-check"><Check size={12} /></span>
                )}
                <span className="gb2-branch-name">{branch.name}</span>
              </div>
              <div className="gb2-branch-right">
                {(branch.ahead != null && branch.ahead > 0) && (
                  <span className="gb2-badge gb2-badge--ahead">+{branch.ahead}</span>
                )}
                {(branch.behind != null && branch.behind > 0) && (
                  <span className="gb2-badge gb2-badge--behind">-{branch.behind}</span>
                )}
                {switching === branch.name && (
                  <Loader size={12} className="gb2-spin" />
                )}
                {!branch.isCurrent && switching !== branch.name && (
                  <>
                    {deleteConfirm === branch.name ? (
                      <div className="gb2-delete-confirm" onClick={e => e.stopPropagation()}>
                        <button className="gb2-confirm-yes" onClick={() => handleDelete(branch.name)}>Delete</button>
                        <button className="gb2-confirm-no" onClick={() => setDeleteConfirm(null)}>Cancel</button>
                      </div>
                    ) : (
                      <button
                        className="gb2-delete-btn"
                        onClick={e => { e.stopPropagation(); setDeleteConfirm(branch.name); }}
                        title="Delete branch"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="gb2-section">
          <button className="gb2-section-toggle" onClick={() => setRemotesOpen(v => !v)}>
            <span className="gb2-toggle-chevron" data-open={remotesOpen}>
              <ChevronRight size={13} />
            </span>
            <Globe size={13} />
            <span>Remote</span>
            <span className="gb2-section-count">{remoteBranches.length}</span>
          </button>

          {remotesOpen && (
            <div className="gb2-remote-list">
              {remoteBranches.length === 0 && (
                <div className="gb2-none">No matching remote branches</div>
              )}
              {remoteBranches.map(branch => (
                <div
                  key={branch.name}
                  className={`gb2-branch gb2-branch--remote ${switching === branch.name ? 'gb2-branch--switching' : ''}`}
                  onClick={() => handleSwitch(branch.name)}
                  role="button"
                  tabIndex={0}
                  title="Checkout as local tracking branch"
                >
                  <div className="gb2-branch-left">
                    <Globe size={12} className="gb2-remote-icon" />
                    <span className="gb2-branch-name">{branch.name}</span>
                  </div>
                  {branch.tracking && <span className="gb2-tracking">{branch.tracking}</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="gb2-section gb2-section--create">
          <button className="gb2-section-toggle gb2-section-toggle--create" onClick={() => setCreateOpen(v => !v)}>
            <span className="gb2-toggle-chevron" data-open={createOpen}>
              <ChevronRight size={13} />
            </span>
            <Plus size={13} />
            <span>Create Branch</span>
          </button>

          {createOpen && (
            <div className="gb2-create-form">
              <div className="gb2-create-input-wrap">
                <GitBranch size={13} className="gb2-create-input-icon" />
                <input
                  ref={newBranchRef}
                  type="text"
                  className="gb2-create-input"
                  placeholder="new-branch-name"
                  value={newBranchName}
                  onChange={e => setNewBranchName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && isValidBranchName(newBranchName)) handleCreate(); }}
                />
              </div>

              <label className="gb2-checkbox-label">
                <input
                  type="checkbox"
                  className="gb2-checkbox"
                  checked={checkoutNew}
                  onChange={e => setCheckoutNew(e.target.checked)}
                />
                <span>Switch to new branch</span>
              </label>

              <button
                className="gb2-create-btn"
                disabled={!isValidBranchName(newBranchName)}
                onClick={handleCreate}
              >
                <Plus size={13} />
                <span>Create</span>
              </button>

              {newBranchName.trim().length > 0 && !isValidBranchName(newBranchName) && (
                <span className="gb2-validation">Branch name cannot contain spaces</span>
              )}
            </div>
          )}
        </div>
      </div>

      <style>{gb2Styles}</style>
    </div>
  );
};


const gb2Styles = `


.gb2-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
}


.gb2-empty-canvas {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
  padding: 32px 24px;
}
.gb2-empty-dots {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(var(--border-secondary) 1px, transparent 1px);
  background-size: 20px 20px;
  pointer-events: none;
}
.gb2-empty-card {
  position: relative;
  padding: 32px;
  border-radius: var(--radius-lg);
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  box-shadow: var(--shadow-lg);
  max-width: 320px;
}
.gb2-empty-card .empty-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  color: var(--text-primary);
  margin: 4px 0 0;
}
.gb2-empty-card .empty-desc {
  margin: 0;
}


.gb2-hero {
  flex-shrink: 0;
  padding: 12px 12px 0;
}

.gb2-hero-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-radius: var(--radius-lg);
  background: var(--accent-muted);
  border: 1px solid rgba(var(--brass-rgb), 0.24);
  box-shadow: var(--shadow-sm);
}

.gb2-hero-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.gb2-hero-icon {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: var(--accent-muted);
  color: var(--text-accent);
  flex-shrink: 0;
}

.gb2-hero-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.gb2-hero-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-tertiary);
}

.gb2-hero-name {
  font-size: var(--text-md);
  font-weight: var(--weight-bold);
  color: var(--text-accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gb2-hero-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.gb2-hero-sync {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  padding: 2px 7px;
  border-radius: var(--radius-full);
}
.gb2-hero-sync--up {
  color: var(--success);
  background: var(--success-subtle);
}
.gb2-hero-sync--down {
  color: var(--warning);
  background: var(--warning-subtle);
}

.gb2-hero-refresh {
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
.gb2-hero-refresh:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.gb2-hero-refresh:active {
  transform: scale(0.92);
  transition-duration: var(--dur-instant);
}


.gb2-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  margin: 8px 12px 0;
  background: var(--danger-subtle);
  border: 1px solid var(--border-danger);
  border-radius: 8px;
  font-size: var(--text-sm);
  color: var(--danger);
  animation: spv-rise var(--dur-quick) var(--ease-out) both;
}
.gb2-error-x {
  background: none;
  border: none;
  color: var(--danger);
  cursor: pointer;
  font-size: var(--text-lg);
  line-height: 1;
  padding: 0 2px;
  opacity: 0.6;
  transition:
    opacity var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.gb2-error-x:hover { opacity: 1; }
.gb2-error-x:active {
  transform: scale(0.9);
  transition-duration: var(--dur-instant);
}


.gb2-search-wrap {
  position: relative;
  padding: 10px 12px 6px;
  flex-shrink: 0;
}
.gb2-search-icon {
  position: absolute;
  left: 24px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-quaternary);
  pointer-events: none;
}
.gb2-search {
  width: 100%;
  padding: 8px 12px 8px 32px;
  font-size: var(--text-sm);
  font-family: var(--font-sans);
  background: var(--bg-input);
  border: 1px solid var(--input-border);
  border-radius: 9px;
  color: var(--input-text);
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}
.gb2-search::placeholder { color: var(--input-placeholder); }
.gb2-search:hover { border-color: var(--border-strong); }
.gb2-search:focus {
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px rgba(var(--brass-rgb), 0.16);
}


.gb2-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
}
.gb2-scroll::-webkit-scrollbar { width: 5px; }
.gb2-scroll::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: var(--radius-full);
}
.gb2-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}


.gb2-section {
  margin-bottom: 2px;
}
.gb2-section--create {
  border-top: 1px solid var(--border-secondary);
  margin-top: 4px;
  padding-top: 4px;
}

.gb2-section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-tertiary);
  padding: 8px 14px 4px;
}

.gb2-section-count {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  color: var(--text-tertiary);
  background: var(--bg-hover);
  padding: 0 6px;
  border-radius: var(--radius-full);
  line-height: 1.7;
}

.gb2-section-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 14px;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-tertiary);
  background: none;
  border: none;
  cursor: pointer;
  border-radius: 0;
  font-family: var(--font-sans);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}
.gb2-section-toggle:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.gb2-section-toggle--create {
  color: var(--text-accent);
}
.gb2-section-toggle--create:hover {
  color: var(--text-accent);
}

.gb2-toggle-chevron {
  display: flex;
  align-items: center;
  transition: transform var(--dur-quick) var(--ease-out);
}
.gb2-toggle-chevron[data-open="true"] {
  transform: rotate(90deg);
}


.gb2-branch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 14px 6px 20px;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out);
  gap: 8px;
  min-height: 32px;
}
.gb2-branch:hover {
  background: var(--bg-hover);
}
.gb2-branch--current {
  background: var(--bg-active);
  cursor: default;
}
.gb2-branch--current:hover {
  background: var(--bg-active);
}
.gb2-branch--switching {
  opacity: 0.45;
  pointer-events: none;
}

.gb2-branch-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.gb2-branch-check {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: var(--success-subtle);
  color: var(--success);
  flex-shrink: 0;
  animation: spv-check-pop var(--dur-normal) var(--ease-spring) both;
}

.gb2-branch-name {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb2-branch--current .gb2-branch-name {
  font-weight: var(--weight-semibold);
  color: var(--text-accent);
}
.gb2-branch--remote .gb2-branch-name {
  color: var(--text-secondary);
  font-weight: var(--weight-normal);
}

.gb2-remote-icon {
  color: var(--text-quaternary);
  flex-shrink: 0;
}
.gb2-tracking {
  font-size: var(--text-2xs);
  color: var(--text-tertiary);
  flex-shrink: 0;
}

.gb2-branch-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}


.gb2-badge {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  font-family: var(--font-mono);
  padding: 1px 6px;
  border-radius: var(--radius-full);
  line-height: 1.7;
}
.gb2-badge--ahead {
  color: var(--success);
  background: var(--success-subtle);
}
.gb2-badge--behind {
  color: var(--warning);
  background: var(--warning-subtle);
}


.gb2-delete-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--text-tertiary);
  cursor: pointer;
  padding: 4px;
  border-radius: 5px;
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.gb2-branch:hover .gb2-delete-btn { opacity: 1; }
.gb2-delete-btn:hover {
  color: var(--danger);
  background: var(--danger-subtle);
}
.gb2-delete-btn:active {
  transform: scale(0.9);
  transition-duration: var(--dur-instant);
}

.gb2-delete-confirm {
  display: flex;
  align-items: center;
  gap: 4px;
  animation: spv-slide-left var(--dur-quick) var(--ease-out) both;
}
.gb2-confirm-yes,
.gb2-confirm-no {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  padding: 3px 10px;
  border-radius: var(--radius-sm);
  border: none;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
  font-family: var(--font-sans);
}
.gb2-confirm-yes:active, .gb2-confirm-no:active {
  transform: scale(0.95);
  transition-duration: var(--dur-instant);
}
.gb2-confirm-yes {
  color: var(--btn-danger-text);
  background: var(--btn-danger-bg);
}
.gb2-confirm-yes:hover { background: var(--btn-danger-hover); }
.gb2-confirm-no {
  color: var(--text-secondary);
  background: var(--btn-secondary-bg);
}
.gb2-confirm-no:hover { background: var(--btn-secondary-hover); color: var(--text-primary); }


.gb2-remote-list {
  animation: spv-drop var(--dur-quick) var(--ease-out) both;
}


.gb2-create-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 14px 12px;
  animation: spv-drop var(--dur-quick) var(--ease-out) both;
}

.gb2-create-input-wrap {
  position: relative;
}
.gb2-create-input-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-quaternary);
  pointer-events: none;
}
.gb2-create-input {
  width: 100%;
  padding: 8px 12px 8px 32px;
  font-size: var(--text-sm);
  font-family: var(--font-mono);
  background: var(--bg-input);
  border: 1px solid var(--input-border);
  border-radius: 9px;
  color: var(--input-text);
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}
.gb2-create-input::placeholder { color: var(--input-placeholder); }
.gb2-create-input:hover { border-color: var(--border-strong); }
.gb2-create-input:focus {
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px rgba(var(--brass-rgb), 0.16);
}

.gb2-checkbox-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px 0;
  transition: color var(--dur-fast) var(--ease-out);
}
.gb2-checkbox-label:hover { color: var(--text-primary); }
.gb2-checkbox {
  accent-color: var(--accent-primary);
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.gb2-create-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 16px;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  font-family: var(--font-sans);
  color: var(--btn-primary-text);
  background: var(--btn-primary-bg);
  border: none;
  border-radius: 9px;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
  box-shadow:
    var(--shadow-sm),
    0 0 0 1px rgba(var(--brass-rgb), 0.25);
}
.gb2-create-btn:hover:not(:disabled) {
  background: var(--btn-primary-hover);
  box-shadow:
    0 4px 12px -2px rgba(var(--brass-rgb), 0.35),
    0 0 0 1px rgba(var(--brass-rgb), 0.4);
  transform: translate3d(0, -1px, 0);
}
.gb2-create-btn:active:not(:disabled) {
  transform: translate3d(0, 0, 0) scale(0.97);
  transition-duration: var(--dur-instant);
}
.gb2-create-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.gb2-validation {
  font-size: var(--text-xs);
  color: var(--danger);
  animation: spv-nudge 400ms var(--ease-io) both;
}


.gb2-none {
  font-size: var(--text-sm);
  color: var(--text-quaternary);
  padding: 8px 20px;
}


.gb2-spin {
  animation: spv-spin 900ms linear infinite;
}
`;
