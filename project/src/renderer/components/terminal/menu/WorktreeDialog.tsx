import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitBranch, FolderOpen, Check, AlertTriangle } from 'lucide-react';
import {
  validateBranchName, validateFolderName, slugFromBranch, defaultBranchName,
  defaultWorktreeLocation, basenameOf, joinPath, samePath,
} from './worktree-validate';

import type { GitDiscoverResult } from '../../../../shared/types';
import { pickFolder } from '../../common/FolderPicker';

export type RepoDiscovery = Pick<GitDiscoverResult, 'isRepository'>
  & Partial<Pick<GitDiscoverResult, 'repoRoot' | 'branch' | 'head'>>;

export async function discoverRepository(cwd: string): Promise<RepoDiscovery> {
  try {
    const r = await window.spalestudio.gitDiscoverRepository(cwd);
    if (r && typeof r === 'object' && r.isRepository && r.repoRoot) return r;
  } catch { }
  return { isRepository: false };
}

export interface WorktreeDialogProps {
  cwd: string;
  repo: RepoDiscovery;
  onClose: () => void;
  onCreated: (result: { worktreePath: string; branch: string; warnings: string[] }) => Promise<string | null>;
}

export const WorktreeDialog: React.FC<WorktreeDialogProps> = ({ cwd, repo, onClose, onCreated }) => {
  const repoRoot = repo.repoRoot ?? '';
  const repoName = basenameOf(repoRoot) || 'repository';
  const [branch, setBranch] = useState(() => defaultBranchName(repoName));
  const [location, setLocation] = useState(() => defaultWorktreeLocation(repoRoot));
  const [folder, setFolder] = useState(() => slugFromBranch(defaultBranchName(repoName)));
  const [folderTouched, setFolderTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<{ path: string; branch: string; warnings: string[]; note: string | null } | null>(null);
  const branchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { branchRef.current?.focus(); branchRef.current?.select(); }, []);

  useEffect(() => {
    if (!folderTouched) setFolder(slugFromBranch(branch));
  }, [branch, folderTouched]);

  const branchError = validateBranchName(branch);
  const folderError = validateFolderName(folder);
  const locationError = location.trim() ? null : 'Location is required';
  const target = useMemo(() => joinPath(location.trim() || '.', folder.trim()), [location, folder]);
  const canSubmit = !branchError && !folderError && !locationError && !busy;

  const browse = async () => {
    const picked = await pickFolder({ title: 'Where the worktree goes', startIn: location.trim() || null, key: 'worktreeLocation' });
    if (picked) setLocation(picked);
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSubmitted(true);
    if (!canSubmit) return;
    setBusy(true);
    setFailure(null);
    try {
      const r = await window.spalestudio.gitCreateWorktree(repoRoot, {
        targetPath: target,
        branchName: branch.trim(),
        baseRef: 'HEAD',
        createBranch: true,
      });
      if (!r) throw new Error('Creating worktrees is not available in this build.');
      if (!r.ok) throw new Error(r.error || r.stderr?.trim() || 'Git could not create the worktree.');
      const worktreePath = r.worktreePath || target;
      const warnings = (r.warnings ?? []).filter(Boolean);
      const note = await onCreated({ worktreePath, branch: r.branch || branch.trim(), warnings });
      setDone({ path: worktreePath, branch: r.branch || branch.trim(), warnings, note });
    } catch (err) {
      setFailure((err as Error).message || String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const showTerminalFolder = repo.isRepository && cwd && !samePath(cwd, repoRoot);

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal wt-modal" role="dialog" aria-modal="true" aria-labelledby="wt-title" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title" id="wt-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <GitBranch size={15} />
              Create Git worktree
            </div>
            {repo.isRepository && (
              <div className="wt-subtitle">{repoName} · {repo.branch || 'detached'}</div>
            )}
          </div>
        </div>

        {!repo.isRepository ? (
          <>
            <div className="modal-body">
              <div className="wt-none">This folder is not inside a Git repository</div>
              {cwd && <div className="wt-preview">{cwd}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
            </div>
          </>
        ) : done ? (
          <>
            <div className="modal-body wt-done">
              <div className="wt-done-title"><Check size={15} /> Worktree created</div>
              <div className="wt-field">
                <span className="wt-label">Path</span>
                <div className="wt-preview">{done.path}</div>
              </div>
              <div className="wt-field">
                <span className="wt-label">Branch</span>
                <div className="wt-preview">{done.branch}</div>
              </div>
              {done.note && (
                <div className="wt-warnings">
                  <div className="wt-warnings-title"><AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} />Heads up</div>
                  {done.note}
                </div>
              )}
              {done.warnings.length > 0 && (
                <div className="wt-warnings">
                  <div className="wt-warnings-title">Heads up</div>
                  <ul>{done.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <div className="modal-body wt-form">
              <div className="wt-field">
                <label className="wt-label" htmlFor="wt-repo">Source repository</label>
                <input id="wt-repo" className="wt-input mono" readOnly value={repoRoot} />
              </div>
              {showTerminalFolder && (
                <div className="wt-field">
                  <label className="wt-label" htmlFor="wt-cwd">Terminal folder</label>
                  <input id="wt-cwd" className="wt-input mono" readOnly value={cwd} />
                </div>
              )}
              <div className="wt-field">
                <label className="wt-label" htmlFor="wt-branch">New branch</label>
                <input
                  id="wt-branch"
                  ref={branchRef}
                  className={`wt-input mono${submitted && branchError ? ' invalid' : ''}`}
                  placeholder="worktree/feature-name"
                  value={branch}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setBranch(e.target.value)}
                />
                {submitted && branchError && <span className="wt-error">{branchError}</span>}
              </div>
              <div className="wt-field">
                <label className="wt-label" htmlFor="wt-location">Location</label>
                <div className="wt-row">
                  <input
                    id="wt-location"
                    className={`wt-input mono${submitted && locationError ? ' invalid' : ''}`}
                    value={location}
                    spellCheck={false}
                    onChange={(e) => setLocation(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={browse} title="Choose a folder">
                    <FolderOpen size={13} /> Browse
                  </button>
                </div>
                {submitted && locationError && <span className="wt-error">{locationError}</span>}
              </div>
              <div className="wt-field">
                <label className="wt-label" htmlFor="wt-folder">Folder name</label>
                <input
                  id="wt-folder"
                  className={`wt-input mono${submitted && folderError ? ' invalid' : ''}`}
                  value={folder}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => { setFolderTouched(true); setFolder(e.target.value); }}
                />
                {submitted && folderError && <span className="wt-error">{folderError}</span>}
              </div>
              <div className="wt-field">
                <span className="wt-label">Creates worktree at</span>
                <div className="wt-preview">{target}</div>
              </div>
              <div className="wt-note">
                Git may run local hooks or repo configuration while creating the worktree.
                This terminal changes to the new worktree after creation.
              </div>
              {failure && <div className="wt-error">{failure}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create worktree'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
};
