import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, GitBranch as BranchIcon, GitCommitHorizontal, Minus, Plus, RefreshCw, RotateCcw, X } from 'lucide-react';
import type { GitActionResult, GitBranch, GitChangedFile, GitCommitDetail, GitCommitInfo, GitFileDiff, GitRepoStatus } from '../shared/types';
import { changeKind, gitGroups, leaf, type GitGroup } from './model';
import { reason } from './link';
import { webCall } from './store';
import { Confirm } from './Confirm';

// Git for an agent's project (Contract 1). Every call names the agent's own folder, the one the other side accepts
// as part of a project; the repository's root may lie above it. Paths go back exactly as git.status gave them.

const STATUS_LETTER: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: 'C', copied: 'C' };
const LOG_LIMIT = 30;

interface Shown { path: string; staged: boolean }
const samePlace = (path: string): string => path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

export const GitView: React.FC<{ folder: string; computer: string }> = ({ folder, computer }) => {
  const [repo, setRepo] = useState<string | null | undefined>(undefined);
  const [status, setStatus] = useState<GitRepoStatus | null>(null);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [discard, setDiscard] = useState<string[] | null>(null);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [commits, setCommits] = useState<GitCommitInfo[] | null>(null);
  const [newBranch, setNewBranch] = useState('');
  const root = folder;

  // `after` an action its own words stay on show: what Git said when it refused is not wiped by the reading that follows.
  const readAll = useCallback(async (after = false) => {
    try {
      const answer = await webCall<{ repo: string | null; status: GitRepoStatus | null }>('git.status', { folder });
      setRepo(answer?.repo ?? null);
      setStatus(answer?.status ?? null);
      // A diff open for a file that is no longer changed (committed, discarded) would show what is gone.
      setShown((now) => (now && answer?.status?.files.some((file) => file.path === now.path && (file.area === 'staged') === now.staged) ? now : null));
      if (!after) setProblem('');
      if (!answer?.repo) return;
      const [listed, log] = await Promise.all([
        webCall<{ branches: GitBranch[] }>('git.branches', { folder }),
        webCall<{ commits: GitCommitInfo[] }>('git.log', { folder, limit: LOG_LIMIT }),
      ]);
      setBranches(listed?.branches ?? []);
      setCommits(log?.commits ?? []);
    } catch (failure) {
      setProblem(reason(failure));
    }
  }, [folder]);
  useEffect(() => { void readAll(); }, [readAll]);

  /** Runs one Git action; what it says when it fails is shown as it is, and the state is read again either way. */
  const act = async (what: string, method: string, params: Record<string, unknown>, done?: string): Promise<boolean> => {
    setBusy(what); setProblem(''); setNote(''); setOutput('');
    try {
      const result = await webCall<GitActionResult>(method, { folder: root, ...params });
      setOutput(result?.output?.trim() ?? '');
      if (result && result.success === false) { setProblem(result.error || 'Git did not do it.'); return false; }
      if (done) setNote(done);
      return true;
    } catch (failure) {
      setProblem(reason(failure));
      return false;
    } finally {
      setBusy('');
      void readAll(true);
    }
  };

  const commit = async () => {
    if (!message.trim()) { setNote(''); setProblem('Write a message for the commit.'); return; }
    if (await act('commit', 'git.commit', { message: message.trim() }, 'The commit is made.')) setMessage('');
  };
  const fetchNow = () => act('fetch', 'git.fetch', {}, 'Fetched from the remote.');
  const pullNow = () => act('pull', 'git.pull', {}, 'Pulled from the remote.');
  const pushNow = () => act('push', 'git.push', {}, 'Pushed to the remote.');
  const discardNow = (paths: string[]) => act('discard', 'git.discard', { paths }, 'The changes are discarded.');
  const switchTo = (branch: string) => act('switch', 'git.switch', { branch }, `Switched to the branch ${branch}.`);
  const makeBranch = async () => {
    const name = newBranch.trim();
    if (!name) { setProblem('Type a name for the branch.'); return; }
    if (await act('branch', 'git.createBranch', { name, checkout: true }, `Switched to the new branch ${name}.`)) setNewBranch('');
  };

  if (repo === undefined && !problem) return <p className="web-quiet web-pad">Reading Git…</p>;
  if (repo === null) return <p className="web-quiet web-pad">{`${leaf(folder)} is not in a Git repository.`}</p>;
  const groups = status ? gitGroups(status) : [];
  // From a folder below the repository's root, "all" stages that folder's changes only.
  const below = !!repo && samePlace(repo) !== samePlace(folder);
  const staged = status?.files.some((file) => file.area === 'staged') ?? false;
  const local = (branches ?? []).filter((branch) => !branch.isRemote);

  return (
    <div className="web-git">
      <div className="web-toolbar">
        <span className="web-git-branch" title={repo ?? root}><BranchIcon size={13} aria-hidden="true" />{status?.currentBranch || 'No branch'}</span>
        {!!status && (status.ahead > 0 || status.behind > 0) && <span className="web-quiet">{`${status.ahead} to push · ${status.behind} to pull`}</span>}
        <span className="web-grow" />
        <button type="button" className="web-button" disabled={!!busy} onClick={() => void fetchNow()}><RefreshCw size={13} aria-hidden="true" />Fetch</button>
        <button type="button" className="web-button" disabled={!!busy} onClick={() => void pullNow()}><ArrowDownToLine size={13} aria-hidden="true" />Pull</button>
        <button type="button" className="web-button" disabled={!!busy} onClick={() => void pushNow()}><ArrowUpFromLine size={13} aria-hidden="true" />Push</button>
      </div>
      {busy && <p className="web-quiet web-pad" role="status">{`Asking Git on ${computer || 'that computer'}…`}</p>}
      {problem && <p className="web-problem" role="alert">{problem}</p>}
      {note && !problem && <p className="web-note" role="status">{note}</p>}
      {output && <pre className="web-output">{output}</pre>}
      {status?.warnings?.map((warning) => <p key={warning} className="web-note">{warning}</p>)}

      <section className="web-section" aria-label="Changed files">
        <h3>Changed files</h3>
        {status?.isClean && <p className="web-quiet">Nothing has changed since the last commit.</p>}
        {groups.map((group) => (
          <ChangeGroup key={group.area} group={group} busy={!!busy} shown={shown}
            onShow={(file) => setShown({ path: file.path, staged: file.area === 'staged' })}
            onStage={(paths) => void act('stage', 'git.stage', { paths })}
            onUnstage={(paths) => void act('unstage', 'git.unstage', { paths })}
            onDiscard={(paths) => setDiscard(paths)} />
        ))}
        {groups.some((group) => group.area !== 'staged') && (
          <button type="button" className="web-button" disabled={!!busy} onClick={() => void act('stage', 'git.stage', { paths: 'all' })}><Plus size={13} aria-hidden="true" />{below ? `Stage everything in ${leaf(folder)}` : 'Stage everything'}</button>
        )}
      </section>

      {shown && <DiffPanel folder={root} shown={shown} onClose={() => setShown(null)} />}

      <section className="web-section" aria-label="Commit">
        <h3>Commit</h3>
        <textarea className="web-input web-commit-message" rows={3} value={message} onChange={(event) => setMessage(event.target.value)}
          placeholder={staged ? 'What this commit changes' : 'Stage changes first, then say what they change'} aria-label="Commit message" />
        <div className="web-row">
          <button type="button" className="web-button is-primary" disabled={!!busy} onClick={() => void commit()}><GitCommitHorizontal size={13} aria-hidden="true" />Commit</button>
          {!staged && <span className="web-quiet">Nothing is staged.</span>}
        </div>
      </section>

      <section className="web-section" aria-label="Branches">
        <h3>Branches</h3>
        <ul className="web-list">
          {local.map((branch) => (
            <li key={branch.name} className="web-list-row">
              <span className={branch.isCurrent ? 'web-strong' : ''}>{branch.name}</span>
              {branch.isCurrent ? <span className="web-quiet">current</span> : (
                <button type="button" className="web-button" disabled={!!busy} onClick={() => void switchTo(branch.name)}>Switch</button>
              )}
            </li>
          ))}
          {branches && !local.length && <li className="web-quiet">No local branch.</li>}
        </ul>
        <form className="web-row" onSubmit={(event) => { event.preventDefault(); void makeBranch(); }}>
          <input className="web-input" value={newBranch} onChange={(event) => setNewBranch(event.target.value)} placeholder="New branch name" aria-label="New branch name" spellCheck={false} autoCapitalize="off" />
          <button type="submit" className="web-button" disabled={!!busy}><Plus size={13} aria-hidden="true" />Create and switch</button>
        </form>
      </section>

      <section className="web-section" aria-label="Recent commits">
        <h3>Recent commits</h3>
        {commits && !commits.length && <p className="web-quiet">No commits yet.</p>}
        <ul className="web-list">
          {(commits ?? []).map((commit) => <CommitRow key={commit.hash} folder={root} commit={commit} />)}
        </ul>
      </section>

      {discard && (
        <Confirm title="Discard these changes?" busy={busy === 'discard'}
          body={discard.length === 1 ? `The changes to ${discard[0]} are lost for good.` : `The changes to ${discard.length} files are lost for good.`}
          confirmLabel="Discard" onCancel={() => setDiscard(null)}
          onConfirm={() => { const paths = discard; setDiscard(null); void discardNow(paths); }} />
      )}
    </div>
  );
};

const ChangeGroup: React.FC<{
  group: GitGroup; busy: boolean; shown: Shown | null;
  onShow: (file: GitChangedFile) => void; onStage: (paths: string[]) => void; onUnstage: (paths: string[]) => void; onDiscard: (paths: string[]) => void;
}> = ({ group, busy, shown, onShow, onStage, onUnstage, onDiscard }) => {
  const staged = group.area === 'staged';
  const paths = group.files.map((file) => file.path);
  return (
    <div className="web-change-group">
      <div className="web-change-head">
        <span>{group.title}</span><span className="web-quiet">{group.files.length}</span>
        <span className="web-grow" />
        {staged
          ? <button type="button" className="web-link" disabled={busy} onClick={() => onUnstage(paths)}>Unstage all</button>
          : <button type="button" className="web-link" disabled={busy} onClick={() => onStage(paths)}>Stage all</button>}
      </div>
      <ul className="web-list">
        {group.files.map((file) => {
          const on = shown?.path === file.path && shown.staged === staged;
          return (
            <li key={`${group.area}:${file.path}`} className={`web-change${on ? ' is-on' : ''}`}>
              <span className={`web-change-letter is-${changeKind(file)}`} title={changeKind(file)}>{STATUS_LETTER[changeKind(file)]}</span>
              <button type="button" className="web-change-path" onClick={() => onShow(file)} title={`Show the changes to ${file.path}`}>{file.path}</button>
              {staged
                ? <button type="button" className="web-icon" disabled={busy} aria-label={`Unstage ${file.path}`} title="Unstage" onClick={() => onUnstage([file.path])}><Minus size={14} aria-hidden="true" /></button>
                : <>
                  {group.area !== 'conflicted' && <button type="button" className="web-icon" disabled={busy} aria-label={`Discard the changes to ${file.path}`} title="Discard" onClick={() => onDiscard([file.path])}><RotateCcw size={13} aria-hidden="true" /></button>}
                  <button type="button" className="web-icon" disabled={busy} aria-label={`Stage ${file.path}`} title="Stage" onClick={() => onStage([file.path])}><Plus size={14} aria-hidden="true" /></button>
                </>}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

const DiffPanel: React.FC<{ folder: string; shown: Shown; onClose: () => void }> = ({ folder, shown, onClose }) => {
  const [diff, setDiff] = useState<GitFileDiff | null | undefined>(undefined);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    setDiff(undefined); setProblem('');
    webCall<{ diff: GitFileDiff | null }>('git.diff', { folder, path: shown.path, staged: shown.staged })
      .then((answer) => { if (live) setDiff(answer?.diff ?? null); }, (failure) => { if (live) setProblem(reason(failure)); });
    return () => { live = false; };
  }, [folder, shown.path, shown.staged]);
  return (
    <section className="web-section web-diff" aria-label={`Changes to ${shown.path}`}>
      <div className="web-change-head">
        <strong className="web-diff-path">{shown.path}</strong>
        {diff && <span className="web-quiet">{`+${diff.additions} −${diff.deletions}`}</span>}
        <span className="web-grow" />
        <button type="button" className="web-icon" aria-label="Close the changes" onClick={onClose}><X size={14} aria-hidden="true" /></button>
      </div>
      {problem && <p className="web-problem" role="alert">{problem}</p>}
      {diff === undefined && !problem && <p className="web-quiet">Reading the changes…</p>}
      {diff === null && <p className="web-quiet">Git shows no line changes for this file.</p>}
      {diff?.blocked && <p className="web-note">This file is kept out of view because it may hold secrets.</p>}
      {diff?.warnings?.map((warning) => <p key={warning} className="web-note">{warning}</p>)}
      {diff && !diff.blocked && (
        <div className="web-diff-lines" role="table" aria-label="Changed lines">
          {diff.hunks.map((hunk, index) => (
            <div key={index} role="rowgroup">
              <div className="web-diff-hunk" role="row">{`@@ −${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`}</div>
              {hunk.lines.map((line, at) => (
                <div key={at} role="row" className={`web-diff-line is-${line.type}`}>
                  <span className="web-diff-number" aria-hidden="true">{line.oldLineNumber ?? ''}</span>
                  <span className="web-diff-number" aria-hidden="true">{line.newLineNumber ?? ''}</span>
                  <span className="web-diff-mark" aria-hidden="true">{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
                  <code>{line.content}</code>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

const CommitRow: React.FC<{ folder: string; commit: GitCommitInfo }> = ({ folder, commit }) => {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [problem, setProblem] = useState('');
  const toggle = () => {
    setOpen((now) => !now);
    if (detail || open) return;
    webCall<GitCommitDetail>('git.commitDetail', { folder, oid: commit.hash }).then(setDetail, (failure) => setProblem(reason(failure)));
  };
  const when = commit.date ? new Date(commit.date) : null;
  return (
    <li className="web-commit">
      <button type="button" className="web-commit-head" aria-expanded={open} onClick={toggle}>
        <code className="web-quiet">{commit.shortHash}</code>
        <span className="web-commit-subject">{commit.message.split('\n')[0]}</span>
        <span className="web-quiet web-commit-by">{[commit.author, when && !Number.isNaN(when.getTime()) ? when.toLocaleDateString() : ''].filter(Boolean).join(' · ')}</span>
      </button>
      {open && (
        <div className="web-commit-detail">
          {problem && <p className="web-problem" role="alert">{problem}</p>}
          {!detail && !problem && <p className="web-quiet">Reading the commit…</p>}
          {detail?.body?.trim() && <p className="web-commit-body">{detail.body.trim()}</p>}
          {detail && (
            <ul className="web-list">
              {detail.files.map((file) => <li key={file.path} className="web-list-row"><span className="web-quiet">{file.changeType}</span><span>{file.path}</span></li>)}
            </ul>
          )}
        </div>
      )}
    </li>
  );
};
