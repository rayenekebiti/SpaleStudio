import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, FileDiff, GitBranch, GitMerge, LoaderCircle, RefreshCw, Undo2, X } from 'lucide-react';
import type { SwarmBranchChanges, SwarmBranchOutcome, SwarmBranchRow, SwarmBranchStatus } from '../../../shared/types';
import type { SwarmMerge, SwarmRecord } from '../../lib/swarm/types';
import { swarmController } from '../../lib/swarm/controller';
import { INTEGRATION_BRANCH } from '../../lib/swarm/branches';
import { useToastStore } from '../../stores/toast-store';
import { DiffBody } from '../right-panel/GitTab';

interface Shown {
  title: string;
  sub: string;
  data: SwarmBranchChanges | null;
  takeOver?: boolean;
}

const MERGES_SHOWN = 8;

const say = (kind: 'info' | 'success' | 'error', text: string) => useToastStore.getState().addToast(kind, text);

function outcomeToast(out: SwarmBranchOutcome | null, done: string): void {
  if (!out) return;
  if (!out.ok) say('error', out.error ?? 'It did not work.');
  else if (out.state === 'merged' || out.state === 'taken' || out.state === 'undone') say('success', done);
  else say('info', out.message ?? 'Nothing was changed.');
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const MERGE_WORD: Record<SwarmMerge['state'], string> = {
  merged: 'Merged',
  undone: 'Undone',
  conflict: 'Conflict',
  checks_failed: 'Checks failed',
  nothing: 'Nothing new',
  missing: 'Branch gone',
  error: 'Failed',
};

const ChangesOverlay: React.FC<{ shown: Shown; busy: boolean; userBranch: string; onClose: () => void; onTakeOver: () => void }> = ({ shown, busy, userBranch, onClose, onTakeOver }) => {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const files = shown.data?.files ?? [];
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed ?? 0), 0);
  return createPortal(
    <div className="rpg-overlay" role="dialog" aria-modal="true" aria-label={shown.title} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="rpg-overlay-head">
        <div className="rpg-overlay-title">
          <b>{shown.title}</b>
          <small>{shown.sub}</small>
        </div>
        <span className="rpg-diff-meta">
          {shown.data && <><span className="rpg-plus">+{added}</span><span className="rpg-minus">−{removed}</span></>}
        </span>
        <div className="rpg-overlay-nav">
          {shown.takeOver && (
            <button type="button" className="rp-btn rp-btn-primary" disabled={busy || !files.length} onClick={onTakeOver}>
              {busy ? <LoaderCircle size={13} className="rp-spin" /> : <GitMerge size={13} />} Take over onto {userBranch}
            </button>
          )}
          <button type="button" className="rp-icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={15} /></button>
        </div>
      </div>
      <div className="rpg-overlay-body rp-scroll">
        {!shown.data ? <div className="rpg-diff-note"><LoaderCircle size={13} className="rp-spin" /> Loading changes…</div>
          : !shown.data.ok ? <div className="rpg-diff-note">{shown.data.error ?? 'The changes could not be read.'}</div>
          : <>
            {!!shown.data.uncommitted?.length && (
              <div className="ssbr-note" data-tone="warn">Not committed yet, so not part of this branch: {shown.data.uncommitted.slice(0, 12).join(', ')}{shown.data.uncommitted.length > 12 ? ' …' : ''}</div>
            )}
            <div className="ssbr-files">
              {files.map((f) => (
                <div className="ssbr-file" key={f.path}>
                  <span className="ssbr-file-path">{f.path}</span>
                  <span className="rpg-plus">{f.added === null ? 'bin' : `+${f.added}`}</span>
                  <span className="rpg-minus">{f.removed === null ? '' : `−${f.removed}`}</span>
                </div>
              ))}
              {!files.length && <div className="rpg-diff-note">No changes.</div>}
            </div>
            {shown.data.diff ? <DiffBody diff={shown.data.diff} /> : null}
            {shown.data.truncated && <div className="rpg-diff-note">The diff is longer than 200 KB; read the rest with git.</div>}
          </>}
      </div>
    </div>,
    document.body,
  );
};

export const SwarmBranches: React.FC<{ swarm: SwarmRecord; beat: number }> = ({ swarm, beat }) => {
  const root = swarm.rootPath;
  const ws = swarm.workspaceId;
  const [open, setOpen] = useState(true);
  const [status, setStatus] = useState<SwarmBranchStatus | null>(null);
  const [rows, setRows] = useState<Record<string, SwarmBranchRow>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [check, setCheck] = useState(swarm.checkCommand ?? '');
  const copies = useMemo(() => swarm.agents.filter((a) => a.branch), [swarm.agents]);
  const branchKey = copies.map((a) => a.branch!.name).join('\n');
  const merges = useMemo(() => [...(swarm.merges ?? [])].reverse().slice(0, MERGES_SHOWN), [swarm.merges]);

  useEffect(() => { setCheck(swarm.checkCommand ?? ''); }, [swarm.checkCommand]);

  const refresh = useCallback(async () => {
    const api = window.spalestudio;
    if (!root || !api.swarmBranchStatus) return;
    const next = await api.swarmBranchStatus(root).catch(() => null);
    setStatus(next);
    const names = branchKey ? branchKey.split('\n') : [];
    if (!names.length || !next?.repo) { setRows({}); return; }
    const listed = await api.swarmBranchList?.(root, names.map((branch) => ({ branch }))).catch(() => null);
    setRows(Object.fromEntries((listed?.branches ?? []).map((r) => [r.branch, r])));
  }, [root, branchKey]);

  useEffect(() => { void refresh(); }, [refresh, beat, swarm.merges?.length]);

  const run = useCallback(async (key: string, job: () => Promise<void>) => {
    setBusy(key);
    try { await job(); } finally { setBusy(null); void refresh(); }
  }, [refresh]);

  const showChanges = useCallback(async (title: string, sub: string, branch: string, commit: string, takeOver = false) => {
    setShown({ title, sub, data: null, takeOver });
    const data = await window.spalestudio.swarmBranchChanges?.(root, branch, commit).catch((e: unknown) => ({ ok: false, error: String(e) }));
    setShown((cur) => (cur && cur.title === title ? { ...cur, data: data ?? { ok: false, error: 'This SpaleStudio cannot read branches.' } } : cur));
  }, [root]);

  const saveCheck = () => swarmController.setCheckCommand(ws, check);
  const userBranch = status?.userBranch ?? 'your branch';
  const waiting = status?.waiting ?? 0;
  const waitingFiles = status?.files?.length ?? 0;
  const notRepo = status && !status.repo;

  return (
    <div className="ssbr" data-open={open || undefined}>
      <div className="ssbr-head">
        <button type="button" className="rpg-section-toggle ssbr-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <ChevronRight size={12} className="rpg-chev" />
          <GitBranch size={12} />
          <span>Branches</span>
          {waitingFiles > 0 && <span className="ssbr-pill" title={`${waiting} commit(s) on ${INTEGRATION_BRANCH} that ${userBranch} does not have`}>{waitingFiles} file(s) waiting</span>}
        </button>
        <label className="ssbr-switch" title="Each Builder works in its own copy of the project, on its own branch">
          <span>Own branch per builder</span>
          <button type="button" role="switch" aria-checked={!!swarm.ownBranches} aria-label="Own branch per builder"
            className="ssbr-switch-track" data-on={swarm.ownBranches || undefined} disabled={!!notRepo && !swarm.ownBranches}
            onClick={() => swarmController.setOwnBranches(ws, !swarm.ownBranches)} />
        </label>
        <button type="button" className="rp-icon-btn" title="Refresh" aria-label="Refresh branches" onClick={() => void refresh()}><RefreshCw size={12} /></button>
      </div>
      {open && (
        <div className="ssbr-body">
          {notRepo && <div className="ssbr-note">{status?.reason ?? 'Not a git repository.'} Agents share the project folder.</div>}
          {waitingFiles > 0 && (
            <div className="ssbr-wait">
              <span><b>{waitingFiles}</b> file(s) merged and checked on <code>{INTEGRATION_BRANCH}</code></span>
              <button type="button" className="rp-btn rp-btn-primary" disabled={!!busy}
                onClick={() => void showChanges(`Take over onto ${userBranch}`, `Moves ${userBranch} forward to ${INTEGRATION_BRANCH}`, INTEGRATION_BRANCH, '', true)}>
                <GitMerge size={13} /> Review and take over
              </button>
            </div>
          )}
          {copies.length > 0 && (
            <div className="ssbr-list">
              {copies.map((a) => {
                const b = a.branch!;
                const row = rows[b.name];
                const gone = row && !row.exists;
                const facts = gone ? 'branch removed'
                  : !row ? '…' : row.ahead ? `${row.ahead} new commit(s) · ${row.files ?? 0} file(s)` : 'nothing committed yet';
                return (
                  <div className="ssbr-row" key={a.id}>
                    <div className="ssbr-row-main">
                      <span className="ssbr-row-label">{a.label}</span>
                      <code className="ssbr-row-branch" title={b.path}>{b.name}</code>
                    </div>
                    <div className="ssbr-row-facts">
                      <span>{facts}</span>
                      {!!row?.uncommitted && <span className="ssbr-warn" title="Changed files in its copy that are not committed">{row.uncommitted} not committed</span>}
                    </div>
                    <div className="ssbr-row-actions">
                      <button type="button" className="rp-icon-btn" title="Changes" aria-label={`Changes on ${b.name}`} disabled={gone}
                        onClick={() => void showChanges(a.label, `${b.name} · ${b.path}`, b.name, '')}><FileDiff size={13} /></button>
                      <button type="button" className="rp-btn rp-btn-secondary" disabled={!!busy || gone || !row?.ahead}
                        title={row?.ahead ? `Merge into ${INTEGRATION_BRANCH} and run the checks` : 'Nothing committed to merge'}
                        onClick={() => void run(`merge:${a.id}`, async () => outcomeToast(await swarmController.mergeAgentBranch(ws, a.id), `${a.label}'s work is merged.`))}>
                        {busy === `merge:${a.id}` ? <LoaderCircle size={12} className="rp-spin" /> : <GitMerge size={12} />} Merge
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {!notRepo && !copies.length && swarm.ownBranches && <div className="ssbr-note">Builders get their own branch when they start.</div>}
          <label className="ssbr-check">
            <span>Checks after each merge</span>
            <input value={check} placeholder="e.g. npm ci && npm test" spellCheck={false}
              onChange={(e) => setCheck(e.target.value)} onBlur={saveCheck}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); } }} />
            <small>Runs in a fresh copy, so it must install what it needs. Empty: merges are not checked.</small>
          </label>
          {merges.length > 0 && (
            <div className="ssbr-merges">
              {merges.map((m) => (
                <div className="ssbr-merge" key={m.id} data-state={m.state}>
                  <span className="ssbr-merge-state">{MERGE_WORD[m.state]}</span>
                  <span className="ssbr-merge-who" title={m.message ?? m.branch}>{m.agentLabel}</span>
                  <span className="ssbr-merge-at">{clock(m.at)}</span>
                  <span className="ssbr-merge-actions">
                  {m.commit && (
                    <button type="button" className="rp-icon-btn" title="What this merge brought in" aria-label={`Changes merged from ${m.branch}`}
                      onClick={() => void showChanges(`${m.agentLabel} · ${MERGE_WORD[m.state]}`, `${m.branch} · ${m.commit!.slice(0, 8)}`, '', m.commit!)}><FileDiff size={13} /></button>
                  )}
                  {m.state === 'merged' && (
                    <button type="button" className="rp-icon-btn" title="Undo: take this merge out of the integration branch" aria-label={`Undo the merge of ${m.branch}`} disabled={!!busy}
                      onClick={() => void run(`undo:${m.id}`, async () => outcomeToast(await swarmController.undoMerge(ws, m.id), `${m.agentLabel}'s merge was taken out.`))}>
                      {busy === `undo:${m.id}` ? <LoaderCircle size={12} className="rp-spin" /> : <Undo2 size={13} />}
                    </button>
                  )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {shown && (
        <ChangesOverlay shown={shown} busy={busy === 'take'} userBranch={userBranch} onClose={() => setShown(null)}
          onTakeOver={() => void run('take', async () => {
            const out = await swarmController.takeOverMergedWork(ws);
            outcomeToast(out, `The merged work is now on ${out?.branch ?? userBranch}.`);
            if (out?.ok && out.state === 'taken') setShown(null);
          })} />
      )}
    </div>
  );
};
