import { registerRightPanelCloseGuard } from '../../lib/right-panel-owners';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useToastStore } from '../../stores/toast-store';
import { createPortal } from 'react-dom';
import {
  GitBranch, RefreshCw, Shield, ShieldAlert, ChevronRight, ChevronDown, Check, X, Maximize2,
  ArrowUp, ArrowDown, FileCode2, Plus, Minus, TriangleAlert, CircleAlert, LoaderCircle,
} from 'lucide-react';
import { discoverRepositories, discoverRepository, getStatus, getDiff, stagePaths, unstagePaths, commit as gitCommit, getRecentLog, getHistoryComparison, reviewDiffs, diffStat, errorMessage, relativeTime, relativeTo, basename, dirname, joinPath, GitRefreshGate, gitWatchDirs, hookTouchedPath, pathUnderRepo, type DiscoverResult, type GitStatusResult, type GitStatusFile, type GitDiffResult, type GitLogEntry, type GitHistoryComparison, type GitMutationResult } from './git-bridge';
import { buildDiffReviewPrompt, hasSafeDiffContent, launchDiffReview } from './diff-review';
import { openFileInRightPanel } from './right-panel-store';

const GIT_SLOW_MS = 12_000;


type Kind = 'added' | 'deleted' | 'renamed' | 'conflict' | 'blocked' | 'modified';

function kindOf(f: GitStatusFile): Kind {
  if (f.conflicted) return 'conflict';
  if (f.isSensitive) return 'blocked';
  if (f.changeType === 'added' || f.untracked) return 'added';
  if (f.changeType === 'deleted') return 'deleted';
  if (f.changeType === 'renamed') return 'renamed';
  return 'modified';
}

function glyphOf(f: GitStatusFile): { char: string; label: string } {
  switch (kindOf(f)) {
    case 'added': return { char: 'A', label: f.untracked ? 'Untracked (new file)' : 'Added' };
    case 'deleted': return { char: 'D', label: 'Deleted' };
    case 'renamed': return { char: 'R', label: 'Renamed' };
    case 'conflict': return { char: '!', label: 'Merge conflict' };
    case 'blocked': return { char: '•', label: f.risk ?? 'Blocked — sensitive path' };
    default: return { char: 'M', label: 'Modified' };
  }
}

interface Selection { path: string; staged: boolean }

function firstSelectable(files: GitStatusFile[]): Selection | null {
  const wt = files.find((f) => f.unstaged && !f.untracked && !f.isSensitive);
  if (wt) return { path: wt.path, staged: false };
  const st = files.find((f) => f.staged && !f.isSensitive);
  if (st) return { path: st.path, staged: true };
  const any = files.find((f) => !f.isSensitive);
  return any ? { path: any.path, staged: any.staged && !any.unstaged } : null;
}

function navigable(f: GitStatusFile, staged: boolean): boolean {
  if (f.isSensitive) return false;
  return staged ? f.staged : f.unstaged && !f.untracked;
}

function lineKind(line: string): 'hunk' | 'meta' | 'add' | 'del' | 'ctx' {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')
    || line.startsWith('new file') || line.startsWith('deleted file') || line.startsWith('rename ')
    || line.startsWith('similarity ') || line.startsWith('\\ No newline')) return 'meta';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'ctx';
}

export const DiffBody: React.FC<{ diff: string }> = ({ diff }) => {
  const lines = useMemo(() => diff.split('\n'), [diff]);
  if (lines.length > 4000) return <pre className="rpg-diff-plain">{diff}</pre>;
  return (
    <div className="rpg-diff-code" role="presentation">
      {lines.map((l, i) => {
        const k = lineKind(l);
        return (
          <div className="rpg-diff-line" data-kind={k} key={i}>
            <span className="rpg-diff-gutter" aria-hidden>{k === 'add' ? '+' : k === 'del' ? '−' : ''}</span>
            <span>{k === 'add' || k === 'del' ? l.slice(1) : l}</span>
          </div>
        );
      })}
    </div>
  );
};


interface FileRowProps {
  file: GitStatusFile;
  staged: boolean;
  active: boolean;
  busy: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
}

const FileRow: React.FC<FileRowProps> = ({ file, staged, active, busy, onSelect, onOpen, onStage, onUnstage }) => {
  const g = glyphOf(file);
  const kind = kindOf(file);
  const dir = dirname(file.path);
  return (
    <div
      className="rpg-file"
      data-active={active}
      data-blocked={file.isSensitive || undefined}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
      title={`${file.path} — ${g.label}${staged ? ' (staged)' : ''}`}
    >
      <span className="rpg-glyph" data-kind={kind} title={g.label} aria-label={g.label}>
        {file.isSensitive ? <Shield size={11} strokeWidth={2.2} /> : g.char}
      </span>
      <span className="rpg-file-name">{basename(file.path)}</span>
      <span className="rpg-file-dir">{dir}</span>
      <span className="rpg-file-actions">
        <button
          type="button"
          className="rp-icon-btn"
          disabled={file.isSensitive}
          onClick={(e) => { e.stopPropagation(); onOpen(); }}
          title={file.isSensitive ? 'Blocked path' : 'Open in editor'}
          aria-label={file.isSensitive ? 'Blocked path' : 'Open in editor'}
        >
          <FileCode2 size={12} />
        </button>
        {onStage && (
          <button type="button" className="rp-icon-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); onStage(); }} title="Stage file" aria-label="Stage file">
            <Plus size={12} />
          </button>
        )}
        {onUnstage && (
          <button type="button" className="rp-icon-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); onUnstage(); }} title="Unstage file" aria-label="Unstage file">
            <Minus size={12} />
          </button>
        )}
      </span>
    </div>
  );
};


const RepoPicker: React.FC<{
  repos: DiscoverResult[];
  current: string | null;
  workspaceRoot: string;
  onPick: (root: string) => void;
}> = ({ repos, current, workspaceRoot, onPick }) => {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const label = current ? relativeTo(current, workspaceRoot) : 'Select repository';

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (btnRef.current?.contains(t) || t.closest('.rpg-repo-list')) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [open]);

  return (
    <div className="rpg-repo">
      <button
        type="button"
        ref={btnRef}
        className="rpg-repo-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current ?? 'Select repository'}
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect();
          if (r) setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 220)) });
          setOpen((v) => !v);
        }}
      >
        <span>{label}</span>
        <ChevronDown size={11} aria-hidden />
      </button>
      {open && createPortal(
        <div className="rpg-repo-list" role="listbox" aria-label="Repositories" style={{ top: pos.top, left: pos.left }}>
          {repos.map((r) => (
            <button
              type="button"
              key={r.repoRoot ?? ''}
              role="option"
              aria-selected={r.repoRoot === current}
              className="rpg-repo-item"
              title={r.repoRoot ?? ''}
              onClick={() => { if (r.repoRoot) onPick(r.repoRoot); setOpen(false); }}
            >
              {r.repoRoot ? relativeTo(r.repoRoot, workspaceRoot) : '?'}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
};


interface GitTabProps {
  workspaceRootPath: string | null;
  workspaceKey: string;
  active: boolean;
  watch?: number;
}

type HistoryMode = 'all' | 'compare';

async function untrackedAsDiff(repoRoot: string, path: string): Promise<GitDiffResult> {
  const abs = joinPath(repoRoot, path);
  const res = await window.spalestudio.fsReadFile(abs).catch(() => null);
  const base = { repoRoot, staged: false, paths: [path], truncated: false, blockedPaths: [] as string[], warnings: [] as string[] };
  if (!res) return { ...base, diff: '', warnings: ['This file could not be read.'] };
  if (res.isBinary) return { ...base, diff: '', warnings: ['Binary file — no text to show.'] };
  const text = res.content ?? '';
  const lines = text.length === 0 ? [] : text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const cap = 4000;
  const shown = lines.slice(0, cap);
  const body = shown.map((l) => `+${l}`).join('\n');
  const diff = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${shown.length} @@\n${body}${shown.length ? '\n' : ''}`;
  return { ...base, diff, truncated: lines.length > cap, warnings: lines.length > cap ? [`Showing the first ${cap} of ${lines.length} lines.`] : [] };
}

export const GitTab: React.FC<GitTabProps> = ({ workspaceRootPath, workspaceKey, active, watch }) => {
  const [repositories, setRepositories] = useState<DiscoverResult[]>([]);
  const [discover, setDiscover] = useState<DiscoverResult | null>(null);
  const [repoRoot, setRepoRoot] = useState<string | null>(null);
  const [status, setStatus] = useState<GitStatusResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return undefined; }
    const t = setTimeout(() => setSlow(true), GIT_SLOW_MS);
    return () => clearTimeout(t);
  }, [loading]);
  const [error, setError] = useState<string | null>(null);
  const [initBusy, setInitBusy] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const initRepository = useCallback(async () => {
    const root = workspaceRootPath;
    if (!root || initBusy) return;
    setInitBusy(true);
    setInitError(null);
    try {
      const r = await window.spalestudio.gitInit(root);
      if (!r?.success) { setInitError(r?.error || 'git init did not succeed.'); return; }
      useToastStore.getState().addToast('success', `Git repository started in ${basename(root)}.`);
      await runDiscover(null);
    } catch (err) {
      setInitError(errorMessage(err));
    } finally {
      setInitBusy(false);
    }
  }, [workspaceRootPath, initBusy]);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => registerRightPanelCloseGuard(workspaceKey, async () => !busy && !initBusy, () => busy || initBusy), [workspaceKey, busy, initBusy]);
  const [tab, setTab] = useState<'changes' | 'history'>('changes');
  const [collapsed, setCollapsed] = useState<{ staged: boolean; changes: boolean }>({ staged: false, changes: false });

  const [selection, setSelection] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<GitDiffResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const [message, setMessage] = useState('');
  const [armed, setArmed] = useState(false);

  const [historyMode, setHistoryMode] = useState<HistoryMode>('all');
  const [log, setLog] = useState<GitLogEntry[] | null>(null);
  const [comparison, setComparison] = useState<GitHistoryComparison | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [compareRan, setCompareRan] = useState(false);

  const gen = useRef(0);
  const rootRef = useRef<string | null>(null);
  const lastRepoRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const files = status?.files ?? [];
  const stagedFiles = useMemo(() => files.filter((f) => f.staged), [files]);
  const changedFiles = useMemo(() => files.filter((f) => f.unstaged), [files]);
  const hasConflicts = files.some((f) => f.conflicted);
  const branch = status?.branch ?? discover?.branch ?? 'HEAD';

  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current += 1; }; }, []);
  const stillCurrent = useCallback((g: number, root: string | null) => mounted.current && g === gen.current && root === rootRef.current, []);

  const loadStatus = useCallback(async (root: string, g: number, keepSelection = true) => {
    const s = await getStatus(root);
    if (!stillCurrent(g, workspaceRootPath)) return;
    setStatus(s);
    setSelection((prev) => {
      const ok = keepSelection && prev && s.files.some((f) => f.path === prev.path && (prev.staged ? f.staged : f.unstaged));
      return ok ? prev : firstSelectable(s.files);
    });
  }, [stillCurrent, workspaceRootPath]);

  const runDiscover = useCallback(async (preferred?: string | null) => {
    const root = workspaceRootPath;
    const g = ++gen.current;
    if (!root) return;
    setLoading(true);
    setError(null);
    try {
      const repos = await discoverRepositories(root, 3);
      if (!stillCurrent(g, root)) return;
      setRepositories(repos);
      const wanted = preferred === undefined ? lastRepoRef.current : preferred;
      const pick = wanted && repos.some((r) => r.repoRoot === wanted) ? wanted : (repos[0]?.repoRoot ?? null);
      if (!pick) {
        const d = await discoverRepository(root);
        if (!stillCurrent(g, root)) return;
        setDiscover({ ...d, isRepository: false });
        setRepoRoot(null);
        setStatus(null);
        return;
      }
      lastRepoRef.current = pick;
      setRepoRoot(pick);
      setDiscover(repos.find((r) => r.repoRoot === pick) ?? { isRepository: true, repoRoot: pick, branch: null, head: null });
      await loadStatus(pick, g, true);
    } catch (err) {
      if (!stillCurrent(g, root)) return;
      setError(errorMessage(err));
    } finally {
      if (stillCurrent(g, root)) setLoading(false);
    }
  }, [workspaceRootPath, stillCurrent, loadStatus]);

  useLayoutEffect(() => {
    rootRef.current = workspaceRootPath;
    gen.current += 1;
    lastRepoRef.current = null;
    setRepositories([]); setDiscover(null); setRepoRoot(null); setStatus(null);
    setError(null); setLastAction(null); setSelection(null); setDiff(null); setDiffError(null);
    setMessage(''); setArmed(false); setLog(null); setComparison(null); setHistoryError(null); setCompareRan(false);
    setTab('changes'); setExpanded(false);
    if (workspaceRootPath) void runDiscover(null);
  }, [workspaceKey, workspaceRootPath]);

  const runHistory = useCallback(async (mode: HistoryMode) => {
    if (!repoRoot) return;
    const g = gen.current;
    const root = workspaceRootPath;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      if (mode === 'all') {
        const entries = await getRecentLog(repoRoot, 30);
        if (!stillCurrent(g, root)) return;
        setLog(entries);
      } else {
        const c = await getHistoryComparison(repoRoot, 30);
        if (!stillCurrent(g, root)) return;
        setComparison(c);
        setCompareRan(true);
      }
    } catch (err) {
      if (!stillCurrent(g, root)) return;
      setHistoryError(errorMessage(err));
      if (mode === 'compare') setCompareRan(true);
    } finally {
      if (stillCurrent(g, root)) setHistoryLoading(false);
    }
  }, [repoRoot, workspaceRootPath, stillCurrent]);

  useEffect(() => {
    if (tab !== 'history' || !repoRoot) return;
    if (historyMode === 'all' && log === null) void runHistory('all');
    if (historyMode === 'compare' && !compareRan) void runHistory('compare');
  }, [tab, historyMode, repoRoot, log, compareRan, runHistory]);

  const shownDiffKeyRef = useRef('');
  useEffect(() => {
    const key = selection ? `${selection.staged ? 'staged' : 'work'}:${selection.path}` : '';
    const changedSelection = shownDiffKeyRef.current !== key;
    shownDiffKeyRef.current = key;
    if (changedSelection) { setDiff(null); setDiffError(null); }
    if (!repoRoot || !selection) return;
    const file = files.find((f) => f.path === selection.path);
    if (!file || file.isSensitive) { if (!changedSelection) { setDiff(null); setDiffError(null); } return; }
    const g = gen.current;
    const root = workspaceRootPath;
    let cancelled = false;
    if (changedSelection) setDiffLoading(true);
    const load = file.untracked && !selection.staged
      ? untrackedAsDiff(repoRoot, selection.path)
      : getDiff(repoRoot, { paths: [selection.path], staged: selection.staged });
    load
      .then((d) => { if (!cancelled && stillCurrent(g, root)) setDiff(d); })
      .catch((err) => { if (!cancelled && stillCurrent(g, root)) setDiffError(errorMessage(err)); })
      .finally(() => { if (!cancelled && stillCurrent(g, root)) setDiffLoading(false); });
    return () => { cancelled = true; };
  }, [repoRoot, selection?.path, selection?.staged, status]);

  const refresh = useCallback(async () => {
    if (!repoRoot) { await runDiscover(null); return; }
    const g = gen.current;
    setLoading(true);
    setError(null);
    try {
      await loadStatus(repoRoot, g, true);
      if (tab === 'history') await runHistory(historyMode);
    } catch (err) {
      if (stillCurrent(g, workspaceRootPath)) setError(errorMessage(err));
    } finally {
      if (stillCurrent(g, workspaceRootPath)) setLoading(false);
    }
  }, [repoRoot, runDiscover, loadStatus, tab, runHistory, historyMode, stillCurrent, workspaceRootPath]);

  const watched = useRef(false);
  useEffect(() => {
    if (watch === undefined) return;
    if (!watched.current) { watched.current = true; return; }
    if (!active || !repoRoot || busy) return;
    void refresh();
  }, [watch]);

  const latest = useRef({ repoRoot, loadStatus, runHistory, tab, historyMode, hasStatus: !!status, files: files.map((f) => f.path) });
  latest.current = { repoRoot, loadStatus, runHistory, tab, historyMode, hasStatus: !!status, files: files.map((f) => f.path) };
  const gateRef = useRef<GitRefreshGate | null>(null);
  const metaRef = useRef(false);
  const retriesRef = useRef(0);
  const quietRefresh = useCallback(async () => {
    const { repoRoot: root, loadStatus: load, runHistory: history, tab: shown, historyMode: mode, hasStatus } = latest.current;
    if (!root) return;
    const g = gen.current;
    const meta = metaRef.current;
    metaRef.current = false;
    try {
      await load(root, g, true);
      retriesRef.current = 0;
      if (!stillCurrent(g, rootRef.current) || !meta) return;
      if (shown === 'history') await history(mode);
      else { setLog(null); setCompareRan(false); }
    } catch (err) {
      if (!stillCurrent(g, rootRef.current)) return;
      if (meta) metaRef.current = true;
      if (retriesRef.current < 3) { retriesRef.current += 1; gateRef.current?.signal(); }
      else if (!hasStatus) setError(errorMessage(err));
    }
  }, [stillCurrent]);

  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
    const gate = gateRef.current;
    if (!gate) return;
    if (busy) gate.suspend(); else gate.resume();
  }, [busy]);

  const watchIdRef = useRef<string | null>(null);
  const registeredDirsRef = useRef('');
  useEffect(() => {
    if (!active || !repoRoot) return undefined;
    const api = window.spalestudio;
    const gate = new GitRefreshGate(() => { void quietRefresh(); });
    gateRef.current = gate;
    retriesRef.current = 0;
    if (busyRef.current) gate.suspend();
    const gitDir = joinPath(repoRoot, '.git');
    const touched = (path: string | null | undefined) => {
      if (!path || !pathUnderRepo(repoRoot, path)) return;
      if (pathUnderRepo(gitDir, path)) metaRef.current = true;
      gate.signal();
    };
    const offs: Array<() => void> = [];
    if (typeof api?.onFsTreeChange === 'function') offs.push(api.onFsTreeChange((change) => touched(change?.dir)));
    if (typeof api?.onFsTreeFile === 'function') offs.push(api.onFsTreeFile((event) => touched(event?.path)));
    if (typeof api?.onClaudeHookEvent === 'function') offs.push(api.onClaudeHookEvent(({ event }) => touched(hookTouchedPath(event))));
    let cancelled = false;
    let watchId: string | null = null;
    void (async () => {
      if (typeof api?.fsWatchTree !== 'function') return;
      try {
        const res = await api.fsWatchTree(repoRoot);
        if (!res?.watchId) return;
        if (cancelled) { void api.fsUnwatchTree?.(res.watchId).catch(() => { }); return; }
        watchId = res.watchId;
        watchIdRef.current = res.watchId;
        const dirs = gitWatchDirs(repoRoot, latest.current.files);
        registeredDirsRef.current = dirs.join('|');
        if (typeof api.fsWatchTreeDirs === 'function') await api.fsWatchTreeDirs(res.watchId, dirs);
      } catch {
      }
    })();
    return () => {
      cancelled = true;
      for (const off of offs) off();
      gate.dispose();
      if (gateRef.current === gate) gateRef.current = null;
      watchIdRef.current = null;
      registeredDirsRef.current = '';
      if (watchId) void api?.fsUnwatchTree?.(watchId).catch(() => { });
    };
  }, [active, repoRoot, quietRefresh]);

  useEffect(() => {
    const id = watchIdRef.current;
    if (!id || !repoRoot) return;
    const dirs = gitWatchDirs(repoRoot, files.map((f) => f.path));
    const key = dirs.join('|');
    if (key === registeredDirsRef.current) return;
    registeredDirsRef.current = key;
    const register = window.spalestudio?.fsWatchTreeDirs;
    if (typeof register !== 'function') return;
    void register(id, dirs).catch(() => { registeredDirsRef.current = ''; });
  }, [repoRoot, status]);

  const wasActiveRef = useRef(active);
  useEffect(() => {
    const was = wasActiveRef.current;
    wasActiveRef.current = active;
    if (active && !was && repoRoot) gateRef.current?.signal();
  }, [active, repoRoot]);

  const runAction = useCallback(async (fn: () => Promise<GitMutationResult>) => {
    if (!repoRoot) return;
    setBusy(true);
    setError(null);
    setLastAction(null);
    try {
      const res = await fn();
      const note = res.warnings?.[0] || res.stdout.trim() || res.stderr.trim() || 'Done';
      setLastAction(note);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      try { await loadStatus(repoRoot, gen.current, true); } catch (err) { setError(errorMessage(err)); }
      setBusy(false);
    }
  }, [repoRoot, loadStatus]);

  const stage = useCallback((paths: string[]) => runAction(() => stagePaths(repoRoot!, paths)), [runAction, repoRoot]);
  const unstage = useCallback((paths: string[]) => runAction(() => unstagePaths(repoRoot!, paths)), [runAction, repoRoot]);

  const commitable = useMemo(() => files.filter((f) => f.unstaged && !f.isSensitive && !f.conflicted), [files]);
  const willStageAll = stagedFiles.length === 0 && commitable.length > 0;
  const canCommit = (stagedFiles.length > 0 || commitable.length > 0) && !hasConflicts && message.trim().length > 0 && !busy;

  const doCommit = useCallback(async () => {
    if (!repoRoot || !canCommit) return;
    const msg = message.trim();
    setArmed(false);
    setBusy(true);
    setError(null);
    setLastAction(null);
    try {
      if (willStageAll) await stagePaths(repoRoot, commitable.map((f) => f.path));
      const res = await gitCommit(repoRoot, msg);
      setLastAction(res.commit ? `Committed ${res.commit.slice(0, 7)}` : 'Commit created');
      setMessage('');
      setLog(null);
      setCompareRan(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      try { await loadStatus(repoRoot, gen.current, true); } catch (err) { setError(errorMessage(err)); }
      setBusy(false);
    }
  }, [repoRoot, canCommit, message, loadStatus]);

  const onCommitClick = useCallback(() => {
    if (!canCommit) return;
    if (!armed) { setArmed(true); return; }
    void doCommit();
  }, [armed, canCommit, doCommit]);

  const [reviewing, setReviewing] = useState(false);
  const review = useCallback(async () => {
    if (!repoRoot || reviewing) return;
    setReviewing(true);
    setError(null);
    setLastAction(null);
    try {
      const packet = await reviewDiffs(repoRoot, { includeUntracked: true });
      if (!hasSafeDiffContent(packet)) { setError('No safe diff content is available for review.'); return; }
      const prompt = buildDiffReviewPrompt(packet);
      const res = await launchDiffReview({ repoRoot, label: 'Diff review', prompt });
      const who = res.cliId === 'codex' ? 'Codex' : res.cliName;
      setLastAction(packet.truncated ? `${who} review started. Review packet was capped.` : `${who} review started.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setReviewing(false);
    }
  }, [repoRoot, reviewing]);

  const openInEditor = useCallback((f: GitStatusFile) => {
    if (!repoRoot || f.isSensitive) return;
    openFileInRightPanel(joinPath(repoRoot, f.path), repoRoot);
  }, [repoRoot]);

  const navSet = useMemo(() => {
    if (!selection) return [] as Selection[];
    return files.filter((f) => navigable(f, selection.staged)).map((f) => ({ path: f.path, staged: selection.staged }));
  }, [files, selection]);
  const navIndex = selection ? navSet.findIndex((s) => s.path === selection.path) : -1;
  const goTo = useCallback((delta: number) => {
    if (navSet.length === 0) return;
    const i = navIndex < 0 ? 0 : (navIndex + delta + navSet.length) % navSet.length;
    setSelection(navSet[i]);
  }, [navSet, navIndex]);

  useEffect(() => {
    if (!expanded) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    overlayRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setExpanded(false); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); goTo(1); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); goTo(-1); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); prevFocus?.focus?.(); };
  }, [expanded, goTo]);

  useEffect(() => { if (!active) setExpanded(false); }, [active]);

  if (!workspaceRootPath) {
    return (
      <div className="rpg-root">
        <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--success)' }}>
          <div className="rp-empty-inner">
            <div className="rp-empty-icon"><GitBranch size={22} strokeWidth={1.6} /></div>
            <div className="rp-empty-title">No workspace open</div>
            <div className="rp-empty-body">Open a folder to manage source control.</div>
          </div>
        </div>
      </div>
    );
  }
  if (loading && !discover && !status) {
    return (
      <div className="rpg-root">
        <div className="rp-empty" style={slow ? { ['--rp-empty-tone' as string]: 'var(--warning)' } : undefined}>
          <div className="rp-empty-inner">
            {slow ? <div className="rp-empty-icon"><CircleAlert size={18} /></div> : <LoaderCircle size={22} strokeWidth={1.7} className="rp-spin" />}
            <div className="rp-empty-title">{slow ? 'Git is not answering' : 'Loading Git…'}</div>
            {slow && <div className="rp-empty-body">Nothing came back from git in {Math.round(GIT_SLOW_MS / 1000)} seconds. If the whole app has gone quiet, the shell may have stopped answering; otherwise try again.</div>}
            {slow && (
              <div className="rp-empty-actions">
                <button type="button" className="rp-btn rp-btn-secondary" onClick={() => { setSlow(false); void runDiscover(null); }}>
                  <RefreshCw size={13} strokeWidth={1.9} /> Retry
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (error && !status) {
    return (
      <div className="rpg-root">
        <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--danger)' }}>
          <div className="rp-empty-inner">
            <div className="rp-empty-icon"><CircleAlert size={18} /></div>
            <div className="rp-empty-title">Git status unavailable</div>
            <div className="rp-empty-body">{error}</div>
            <div className="rp-empty-actions">
              <button type="button" className="rp-btn rp-btn-secondary" disabled={loading} onClick={() => void runDiscover(null)}>
                <RefreshCw size={13} strokeWidth={1.9} /> Retry
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (discover && !discover.isRepository) {
    return (
      <div className="rpg-root">
        <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--success)' }}>
          <div className="rp-empty-inner">
            <div className="rp-empty-icon"><GitBranch size={22} strokeWidth={1.6} /></div>
            <div className="rp-empty-title">Not a Git repository</div>
            <div className="rp-empty-body">{initError ?? 'This workspace has no Git repository yet. Start one here and this tab becomes its status, diff and history.'}</div>
            <div className="rp-empty-actions">
              <button type="button" className="rp-btn rp-btn-primary" disabled={loading || initBusy || !workspaceRootPath} onClick={() => void initRepository()}>
                <Plus size={13} strokeWidth={1.9} /> {initBusy ? 'Initializing…' : 'Initialize repository'}
              </button>
              <button type="button" className="rp-btn rp-btn-secondary" disabled={loading} onClick={() => void runDiscover(null)}>
                <RefreshCw size={13} strokeWidth={1.9} /> Refresh
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const clean = !loading && !!status && files.length === 0;
  const selectedFile = selection ? files.find((f) => f.path === selection.path) ?? null : null;
  const stat = diff ? diffStat(diff.diff) : null;
  const scopeWord = selection?.staged ? 'staged' : 'working tree';

  const header = (
    <div className="rpg-header">
      <span className="rpg-branch" title={branch}><GitBranch size={13} strokeWidth={2} aria-hidden /><span>{branch}</span></span>
      {typeof status?.ahead === 'number' && (status.ahead > 0 || status.behind > 0) && (
        <span className="rpg-sync">
          {status.ahead > 0 && (
            <button type="button" className="rpg-sync-pill" title={`${status.ahead} ahead of upstream - compare history`} onClick={() => { setTab('history'); setHistoryMode('compare'); }}>↑{status.ahead}</button>
          )}
          {status.behind > 0 && (
            <button type="button" className="rpg-sync-pill" title={`${status.behind} behind upstream - compare history`} onClick={() => { setTab('history'); setHistoryMode('compare'); }}>↓{status.behind}</button>
          )}
        </span>
      )}
      <span className="rp-strip-spacer" />
      {tab === 'changes' && files.length > 0 && (
        <button type="button" className="rpg-review" disabled={reviewing || busy} onClick={() => void review()} title="Review all safe diffs with Codex">
          {reviewing ? <LoaderCircle size={12} className="rp-spin" /> : <Shield size={12} strokeWidth={2} />} Review
        </button>
      )}
      {repositories.length > 1 && repoRoot !== null && (
        <RepoPicker
          repos={repositories}
          current={repoRoot}
          workspaceRoot={workspaceRootPath}
          onPick={(root) => { lastRepoRef.current = root; setSelection(null); setLog(null); setCompareRan(false); void runDiscover(root); }}
        />
      )}
      <button type="button" className="rp-icon-btn" data-spin={loading} onClick={() => void refresh()} title="Refresh Git status" aria-label="Refresh Git status" disabled={busy}>
        <RefreshCw size={14} strokeWidth={1.9} />
      </button>
    </div>
  );

  const alerts = (
    <>
      {error && <div className="rpg-alert" data-tone="error" role="alert"><CircleAlert size={13} /><span className="rpg-alert-text">{error}</span></div>}
      {lastAction && <div className="rpg-alert" data-tone="success" role="status"><Check size={13} /><span className="rpg-alert-text">{lastAction}</span></div>}
      {(status?.warnings ?? []).map((w, i) => (
        <div className="rpg-alert" data-tone="warning" role="status" key={i}><TriangleAlert size={13} /><span className="rpg-alert-text">{w}</span></div>
      ))}
    </>
  );

  const tabs = (
    <div className="rpg-tabs" role="tablist" aria-label="Git views">
      <button type="button" role="tab" className="rpg-tab" aria-selected={tab === 'changes'} onClick={() => setTab('changes')}>
        Changes <span className="rpg-count">{files.length}</span>
      </button>
      <button type="button" role="tab" className="rpg-tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>History</button>
    </div>
  );

  const renderSection = (label: string, tone: 'staged' | 'changes', list: GitStatusFile[], bulkLabel: string, emptyLabel: string, onBulk: () => void, bulkDisabled: boolean) => {
    const key = tone;
    const open = !collapsed[key];
    return (
      <div className="rpg-section" data-tone={tone}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <button type="button" className="rpg-section-toggle" aria-expanded={open} onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}>
            <ChevronRight size={12} className="rpg-chev" />
            {label}
            <span className="rpg-section-count">{list.length}</span>
            <span className="rp-strip-spacer" />
          </button>
          <button type="button" className="rpg-section-bulk" onClick={onBulk} disabled={bulkDisabled || busy}>{bulkLabel}</button>
        </div>
        {open && (list.length === 0
          ? <div className="rpg-section-empty">{emptyLabel}</div>
          : list.map((f) => (
            <FileRow
              key={`${tone}:${f.path}`}
              file={f}
              staged={tone === 'staged'}
              active={selection?.path === f.path && selection.staged === (tone === 'staged')}
              busy={busy}
              onSelect={() => setSelection({ path: f.path, staged: tone === 'staged' })}
              onOpen={() => openInEditor(f)}
              onStage={tone === 'changes' && !f.isSensitive ? () => void stage([f.path]) : undefined}
              onUnstage={tone === 'staged' ? () => void unstage([f.path]) : undefined}
            />
          )))}
      </div>
    );
  };

  const diffPanel = (
    <section className="rpg-diff" aria-label="Git diff">
      <div className="rpg-diff-head">
        <span className="rpg-diff-title">{selectedFile ? basename(selectedFile.path) : 'Diff'}</span>
        <span className="rpg-diff-meta">
          {stat && <><span className="rpg-plus">+{stat.added}</span><span className="rpg-minus">−{stat.removed}</span></>}
          {selection && <span>{scopeWord}</span>}
        </span>
        <button type="button" className="rp-icon-btn" onClick={() => setExpanded(true)} disabled={!diff} title="Expand diff (⏎)" aria-label="Expand diff">
          <Maximize2 size={13} />
        </button>
      </div>
      {(diff?.warnings ?? []).map((w, i) => <div className="rpg-diff-warning" key={i}><TriangleAlert size={12} /> {w}</div>)}
      <div
        className="rpg-diff-scroll rp-scroll"
        role="button"
        tabIndex={0}
        aria-label="Expand diff"
        onDoubleClick={() => { if (diff) setExpanded(true); }}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && diff) { e.preventDefault(); setExpanded(true); } }}
      >
        {selectedFile?.isSensitive
          ? <div className="rpg-diff-note" data-tone="blocked"><ShieldAlert size={14} /> Diff hidden for a blocked path</div>
          : diffLoading
              ? <div className="rpg-diff-note"><LoaderCircle size={13} className="rp-spin" /> Loading diff…</div>
              : diffError
                ? <div className="rpg-diff-note" data-tone="blocked"><CircleAlert size={13} /> {diffError}</div>
                : diff
                  ? <DiffBody diff={diff.diff} />
                  : <div className="rpg-diff-note">Select a file to view changes</div>}
      </div>
    </section>
  );

  const placeholder = hasConflicts ? 'Resolve conflicts before committing' : stagedFiles.length > 0 ? 'Message (what & why)' : commitable.length > 0 ? 'Message (what & why) — commits every change listed' : 'Nothing to commit';
  const commitPanel = (
    <div className="rpg-commit">
      <textarea
        ref={textareaRef}
        className="rp-input"
        rows={2}
        value={message}
        placeholder={placeholder}
        disabled={busy}
        onChange={(e) => { setMessage(e.target.value); if (armed) setArmed(false); }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); onCommitClick(); }
          if (e.key === 'Escape' && armed) { e.preventDefault(); setArmed(false); }
        }}
        aria-label="Commit message"
      />
      <div className="rpg-commit-row">
        <span className="rpg-commit-hint" data-tone={hasConflicts ? 'warning' : undefined}>
          {hasConflicts ? 'Resolve conflicts before committing.' : armed ? 'Local Git hooks may run on commit.' : 'Ctrl+Enter to commit'}
        </span>
        {armed && <button type="button" className="rp-btn rp-btn-ghost rp-btn-sm" onClick={() => setArmed(false)}>Cancel</button>}
        <button type="button" className="rp-btn rp-btn-primary rp-btn-sm rpg-commit-btn" data-armed={armed} disabled={!canCommit} onClick={onCommitClick}>
          {busy ? <LoaderCircle size={11} className="rp-spin" /> : <Check size={11} />}
          {armed ? 'Confirm commit' : 'Commit'}
          <span className="rpg-commit-count">{stagedFiles.length || commitable.length}</span>
        </button>
      </div>
    </div>
  );

  const historyList = (entries: GitLogEntry[]) => entries.map((c) => (
    <div className="rpg-commit-row-item" key={c.oid}>
      <span className="rpg-commit-dot" aria-hidden />
      <span className="rpg-commit-summary" title={c.summary}>{c.summary}</span>
      <code>{c.shortOid}</code>
      <span className="rpg-commit-author">{c.authorName}</span>
      <span className="rpg-commit-when">{relativeTime(c.timestamp)}</span>
    </div>
  ));

  const historyPanel = (
    <div className="rpg-history">
      <div className="rpg-history-modes" role="tablist" aria-label="History mode">
        <button type="button" role="tab" className="rpg-tab" aria-selected={historyMode === 'all'} onClick={() => setHistoryMode('all')}>All</button>
        <button type="button" role="tab" className="rpg-tab" aria-selected={historyMode === 'compare'} onClick={() => setHistoryMode('compare')}>Compare</button>
        {historyMode === 'compare' && (
          <span className="rpg-history-upstream" title={comparison?.upstream ?? status?.upstream ?? 'No upstream'}>
            {comparison?.upstream ?? status?.upstream ?? 'No upstream'}
          </span>
        )}
      </div>
      <div className="rpg-history-list rp-scroll">
        {historyMode === 'all' ? (
          historyLoading && log === null
            ? <div className="rp-center"><LoaderCircle size={13} className="rp-spin" /> Loading history…</div>
            : historyError
              ? <div className="rpg-diff-note" data-tone="blocked"><CircleAlert size={13} /> {historyError}</div>
              : log && log.length > 0
                ? historyList(log)
                : <div className="rp-center">No commits yet</div>
        ) : (
          historyLoading
            ? <div className="rp-center"><LoaderCircle size={13} className="rp-spin" /> Comparing history…</div>
            : historyError
              ? <div className="rpg-diff-note" data-tone="blocked"><CircleAlert size={13} /> {historyError}</div>
              : !compareRan || !comparison
                ? <div className="rp-center">Select Compare to review local vs remote history</div>
                : comparison.upstream && comparison.ahead === 0 && comparison.behind === 0
                  ? (
                    <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--success)' }}>
                      <div className="rp-empty-inner">
                        <div className="rp-empty-icon"><Check size={18} /></div>
                        <div className="rp-empty-title">Local and upstream match</div>
                        <div className="rp-empty-body">No unique commits on either side.</div>
                      </div>
                    </div>
                  )
                  : (
                    <>
                      <div className="rpg-history-section" data-tone="local">
                        <div className="rpg-section-toggle" style={{ cursor: 'default' }}><ArrowUp size={11} /> Local only <span className="rpg-section-count">{comparison.ahead}</span></div>
                        {comparison.localOnly.length > 0 ? historyList(comparison.localOnly) : <div className="rpg-section-empty">No local-only commits</div>}
                      </div>
                      <div className="rpg-history-section" data-tone="remote">
                        <div className="rpg-section-toggle" style={{ cursor: 'default' }}><ArrowDown size={11} /> Remote only <span className="rpg-section-count">{comparison.behind}</span></div>
                        {comparison.remoteOnly.length > 0 ? historyList(comparison.remoteOnly) : <div className="rpg-section-empty">No remote-only commits</div>}
                      </div>
                      {comparison.warnings.map((w, i) => <div className="rpg-diff-warning" key={i}><TriangleAlert size={12} /> {w}</div>)}
                    </>
                  )
        )}
      </div>
    </div>
  );

  const overlay = expanded && selectedFile && createPortal(
    <div
      className="rpg-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Diff: ${basename(selectedFile.path)}`}
      ref={overlayRef}
      tabIndex={-1}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setExpanded(false); }}
    >
      <div className="rpg-overlay-head">
        <div className="rpg-overlay-title">
          <b>{basename(selectedFile.path)}</b>
          <small>{dirname(selectedFile.path) || repoRoot} · {scopeWord}</small>
        </div>
        <span className="rpg-diff-meta">
          {stat && <><span className="rpg-plus">+{stat.added}</span><span className="rpg-minus">−{stat.removed}</span></>}
        </span>
        <div className="rpg-overlay-nav">
          <span className="rpg-overlay-pos">{navIndex + 1} / {navSet.length}</span>
          <button type="button" className="rp-icon-btn" onClick={() => goTo(-1)} disabled={navSet.length < 2} title="Previous file (↑)" aria-label="Previous file"><ArrowUp size={14} /></button>
          <button type="button" className="rp-icon-btn" onClick={() => goTo(1)} disabled={navSet.length < 2} title="Next file (↓)" aria-label="Next file"><ArrowDown size={14} /></button>
          <button type="button" className="rp-icon-btn" onClick={() => { openInEditor(selectedFile); setExpanded(false); }} disabled={selectedFile.isSensitive} title="Open in editor" aria-label="Open in editor"><FileCode2 size={14} /></button>
          <button type="button" className="rp-icon-btn" onClick={() => setExpanded(false)} title="Close (Esc)" aria-label="Close"><X size={15} /></button>
        </div>
      </div>
      <div className="rpg-overlay-body rp-scroll">
        {diffLoading ? <div className="rpg-diff-note"><LoaderCircle size={13} className="rp-spin" /> Loading diff…</div>
          : diff ? <DiffBody diff={diff.diff} /> : <div className="rpg-diff-note">Select a file to view changes</div>}
      </div>
    </div>,
    document.body,
  );

  return (
    <div className="rpg-root">
      {header}
      {tabs}
      {alerts}
      {tab === 'history' ? historyPanel : clean ? (
        <div className="rp-empty" style={{ ['--rp-empty-tone' as string]: 'var(--success)' }}>
          <div className="rp-empty-inner">
            <div className="rp-empty-icon"><Check size={18} strokeWidth={2.2} /></div>
            <div className="rp-empty-title">Nothing to commit</div>
            <div className="rp-empty-body">Your working tree is clean.</div>
          </div>
        </div>
      ) : (
        <div className="rpg-changes">
          <div className="rpg-files rp-scroll">
            {renderSection('Staged', 'staged', stagedFiles, 'Unstage all', 'No staged changes', () => void unstage(stagedFiles.map((f) => f.path)), stagedFiles.length === 0)}
            {renderSection('Changes', 'changes', changedFiles, 'Stage all', 'No unstaged changes', () => void stage(changedFiles.filter((f) => !f.isSensitive).map((f) => f.path)), changedFiles.filter((f) => !f.isSensitive).length === 0)}
          </div>
          {diffPanel}
          {commitPanel}
        </div>
      )}
      {overlay}
    </div>
  );
};
