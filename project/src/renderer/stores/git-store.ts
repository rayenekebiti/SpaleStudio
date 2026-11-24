import { create } from 'zustand';
import type {
  GitChangedFile,
  GitBranch,
  GitCommitInfo,
  GitStashEntry,
  GitFileDiff,
  GitRepoStatus,
  GitActionResult,
} from '../../shared/types';

type RepoState = 'unknown' | 'no-repo' | 'empty' | 'active' | 'error';

interface GitStore {
  repoPath: string | null;
  workspacePath: string | null;
  repoState: RepoState;
  repoStatus: GitRepoStatus | null;
  branches: GitBranch[];
  commitLog: GitCommitInfo[];
  stashEntries: GitStashEntry[];
  selectedDiff: GitFileDiff | null;
  selectedFilePath: string | null;
  commitMessage: string;
  isLoading: boolean;
  pendingActions: number;
  lastError: string | null;
  lastAction: string | null;

  setRepoPath: (path: string | null) => Promise<void>;
  detectRepo: (dirPath: string) => Promise<boolean>;
  refreshStatus: () => Promise<void>;
  refreshBranches: () => Promise<void>;
  refreshLog: () => Promise<void>;
  refreshAll: () => Promise<void>;

  stageFiles: (files: string[]) => Promise<void>;
  stageAll: () => Promise<void>;
  unstageFiles: (files: string[]) => Promise<void>;
  discardFiles: (files: string[]) => Promise<void>;

  setCommitMessage: (msg: string) => void;
  doCommit: () => Promise<GitActionResult>;
  commitAndPush: () => Promise<GitActionResult>;

  doPush: (force?: boolean) => Promise<GitActionResult>;
  doPull: () => Promise<GitActionResult>;
  doFetch: () => Promise<GitActionResult>;

  switchBranch: (name: string) => Promise<GitActionResult>;
  createBranch: (name: string, checkout?: boolean) => Promise<GitActionResult>;
  deleteBranch: (name: string, force?: boolean) => Promise<GitActionResult>;

  selectFile: (path: string | null, staged?: boolean) => Promise<void>;

  doStash: (message?: string) => Promise<GitActionResult>;
  doStashPop: () => Promise<GitActionResult>;
  refreshStash: () => Promise<void>;

  cloneRepo: (url: string, destPath: string) => Promise<GitActionResult>;
  initRepo: (dirPath: string) => Promise<GitActionResult>;

  stagedFiles: () => GitChangedFile[];
  unstagedFiles: () => GitChangedFile[];
  untrackedFiles: () => GitChangedFile[];
  conflictedFiles: () => GitChangedFile[];
  clearError: () => void;
}

let repoEpoch = 0;
let diffRequest = 0;

export const clearProjectGitResources = (): Promise<void> => useGitStore.getState().setRepoPath(null);

const FAIL: GitActionResult = { success: false, error: 'No repository open' };

export const useGitStore = create<GitStore>((set, get) => ({
  repoPath: null,
  workspacePath: null,
  repoState: 'unknown',
  repoStatus: null,
  branches: [],
  commitLog: [],
  stashEntries: [],
  selectedDiff: null,
  selectedFilePath: null,
  commitMessage: '',
  isLoading: false,
  pendingActions: 0,
  lastError: null,
  lastAction: null,


  setRepoPath: async (path: string | null) => {
    const epoch = ++repoEpoch;
    const current = () => epoch === repoEpoch;
    if (!path) {
      set({
        repoPath: null,
        workspacePath: null,
        repoState: 'unknown',
        repoStatus: null,
        branches: [],
        commitLog: [],
        stashEntries: [],
        selectedDiff: null,
        selectedFilePath: null,
        commitMessage: '',
        lastError: null,
        lastAction: null,
        isLoading: false,
      });
      return;
    }

    set({ workspacePath: path });

    try {
      const isRepo = await window.spalestudio.gitIsRepo(path);
      if (!current()) return;
      if (!isRepo) {
        set({ repoPath: null, repoState: 'no-repo', repoStatus: null, commitLog: [], branches: [] });
        return;
      }
      set({ repoPath: path, lastError: null });
      await get().refreshAll();
      if (!current()) return;
      const { commitLog } = get();
      set({ repoState: commitLog.length === 0 ? 'empty' : 'active' });
    } catch (err) {
      if (!current()) return;
      set({ lastError: String(err), repoState: 'error' });
    }
  },

  detectRepo: async (dirPath: string) => {
    try {
      return await window.spalestudio.gitIsRepo(dirPath);
    } catch {
      return false;
    }
  },

  refreshStatus: async () => {
    const epoch = repoEpoch;
    const current = () => epoch === repoEpoch;
    const { repoPath } = get();
    if (!repoPath) return;

    try {
      const status = await window.spalestudio.gitGetStatus(repoPath);
      if (!current()) return;
      set({ repoStatus: status });
    } catch (err) {
      if (!current()) return;
      console.error('[Git] refreshStatus error:', err);
    }
  },

  refreshBranches: async () => {
    const epoch = repoEpoch;
    const current = () => epoch === repoEpoch;
    const { repoPath } = get();
    if (!repoPath) return;

    try {
      const branches = await window.spalestudio.gitGetBranches(repoPath);
      if (!current()) return;
      set({ branches });
    } catch (err) {
      if (!current()) return;
      console.error('[Git] refreshBranches error:', err);
    }
  },

  refreshLog: async () => {
    const epoch = repoEpoch;
    const current = () => epoch === repoEpoch;
    const { repoPath } = get();
    if (!repoPath) return;

    try {
      const log = await window.spalestudio.gitGetLog(repoPath);
      if (!current()) return;
      set({ commitLog: log, repoState: log.length === 0 ? 'empty' : 'active' });
    } catch (err) {
      if (!current()) return;
      console.error('[Git] refreshLog error:', err);
    }
  },

  refreshAll: async () => {
    const { refreshStatus, refreshBranches, refreshLog, refreshStash } = get();
    await Promise.all([
      refreshStatus(),
      refreshBranches(),
      refreshLog(),
      refreshStash(),
    ]);
  },


  stageFiles: async (files: string[]) => {
    const { repoPath, refreshStatus } = get();
    if (!repoPath) return;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitAdd(repoPath, files);
      if (!result.success) set({ lastError: result.error ?? 'Stage failed' });
      await refreshStatus();
    } catch (err) {
      set({ lastError: String(err) });
    }
  },

  stageAll: async () => {
    const { repoPath, refreshStatus } = get();
    if (!repoPath) return;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitAddAll(repoPath);
      if (!result.success) set({ lastError: result.error ?? 'Stage all failed' });
      await refreshStatus();
    } catch (err) {
      set({ lastError: String(err) });
    }
  },

  unstageFiles: async (files: string[]) => {
    const { repoPath, refreshStatus } = get();
    if (!repoPath) return;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitUnstage(repoPath, files);
      if (!result.success) set({ lastError: result.error ?? 'Unstage failed' });
      await refreshStatus();
    } catch (err) {
      set({ lastError: String(err) });
    }
  },

  discardFiles: async (files: string[]) => {
    const { repoPath, refreshStatus } = get();
    if (!repoPath) return;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitDiscard(repoPath, files);
      if (!result.success) set({ lastError: result.error ?? 'Discard failed' });
      await refreshStatus();
    } catch (err) {
      set({ lastError: String(err) });
    }
  },


  setCommitMessage: (msg: string) => {
    set({ commitMessage: msg });
  },

  doCommit: async () => {
    const { repoPath, commitMessage, refreshStatus, refreshLog } = get();
    if (!repoPath) return FAIL;

    const message = commitMessage.trim();
    if (!message) {
      const err = 'Commit message cannot be empty';
      set({ lastError: err });
      return { success: false, error: err };
    }

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitCommit(repoPath, message);
      if (result.success) {
        set({ commitMessage: '', lastAction: 'committed' });
        await Promise.all([refreshStatus(), refreshLog()]);
      } else {
        set({ lastError: result.error ?? 'Commit failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },

  commitAndPush: async () => {
    const commitResult = await get().doCommit();
    if (!commitResult.success) return commitResult;
    return get().doPush();
  },


  doPush: async (force?: boolean) => {
    const { repoPath, refreshStatus } = get();
    if (!repoPath) return FAIL;

    set({ isLoading: true, lastError: null });
    try {
      const result = await window.spalestudio.gitPush(repoPath, force);
      if (result.success) {
        set({ lastAction: 'pushed' });
      } else {
        set({ lastError: result.error ?? 'Push failed' });
      }
      await refreshStatus();
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    } finally {
      set({ isLoading: false });
    }
  },

  doPull: async () => {
    const { repoPath, refreshAll } = get();
    if (!repoPath) return FAIL;

    set({ isLoading: true, lastError: null });
    try {
      const result = await window.spalestudio.gitPull(repoPath);
      if (result.success) {
        set({ lastAction: 'pulled' });
      } else {
        set({ lastError: result.error ?? 'Pull failed' });
      }
      await refreshAll();
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    } finally {
      set({ isLoading: false });
    }
  },

  doFetch: async () => {
    const { repoPath, refreshStatus, refreshBranches } = get();
    if (!repoPath) return FAIL;

    set({ isLoading: true, lastError: null });
    try {
      const result = await window.spalestudio.gitFetch(repoPath);
      if (result.success) {
        set({ lastAction: 'fetched' });
      } else {
        set({ lastError: result.error ?? 'Fetch failed' });
      }
      await Promise.all([refreshStatus(), refreshBranches()]);
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    } finally {
      set({ isLoading: false });
    }
  },


  switchBranch: async (name: string) => {
    const { repoPath, refreshAll } = get();
    if (!repoPath) return FAIL;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitSwitchBranch(repoPath, name);
      if (result.success) {
        set({ lastAction: 'switched branch' });
        await refreshAll();
      } else {
        set({ lastError: result.error ?? 'Switch branch failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },

  createBranch: async (name: string, checkout?: boolean) => {
    const { repoPath, refreshBranches, refreshStatus } = get();
    if (!repoPath) return FAIL;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitCreateBranch(repoPath, name, checkout);
      if (result.success) {
        set({ lastAction: 'created branch' });
        await Promise.all([refreshBranches(), refreshStatus()]);
      } else {
        set({ lastError: result.error ?? 'Create branch failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },

  deleteBranch: async (name: string, force?: boolean) => {
    const { repoPath, refreshBranches } = get();
    if (!repoPath) return FAIL;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitDeleteBranch(repoPath, name, force);
      if (result.success) {
        set({ lastAction: 'deleted branch' });
        await refreshBranches();
      } else {
        set({ lastError: result.error ?? 'Delete branch failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },


  selectFile: async (path: string | null, staged?: boolean) => {
    const epoch = repoEpoch, request = ++diffRequest;
    const current = () => epoch === repoEpoch && request === diffRequest;
    const { repoPath } = get();

    if (!path || !repoPath) {
      set({ selectedFilePath: null, selectedDiff: null });
      return;
    }

    set({ selectedFilePath: path });
    try {
      const diff = await window.spalestudio.gitGetDiff(repoPath, path, staged);
      if (!current()) return;
      set({ selectedDiff: diff });
    } catch (err) {
      if (!current()) return;
      console.error('[Git] selectFile diff error:', err);
      set({ selectedDiff: null });
    }
  },


  doStash: async (message?: string) => {
    const { repoPath, refreshStatus, refreshStash } = get();
    if (!repoPath) return FAIL;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitStash(repoPath, message);
      if (result.success) {
        set({ lastAction: 'stashed' });
        await Promise.all([refreshStatus(), refreshStash()]);
      } else {
        set({ lastError: result.error ?? 'Stash failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },

  doStashPop: async () => {
    const { repoPath, refreshStatus, refreshStash } = get();
    if (!repoPath) return FAIL;

    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitStashPop(repoPath);
      if (result.success) {
        set({ lastAction: 'stash popped' });
        await Promise.all([refreshStatus(), refreshStash()]);
      } else {
        set({ lastError: result.error ?? 'Stash pop failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },

  refreshStash: async () => {
    const epoch = repoEpoch;
    const current = () => epoch === repoEpoch;
    const { repoPath } = get();
    if (!repoPath) return;

    try {
      const entries = await window.spalestudio.gitStashList(repoPath);
      if (!current()) return;
      set({ stashEntries: entries });
    } catch (err) {
      if (!current()) return;
      console.error('[Git] refreshStash error:', err);
    }
  },


  cloneRepo: async (url: string, destPath: string) => {
    set({ isLoading: true, lastError: null });
    try {
      const result = await window.spalestudio.gitClone(url, destPath);
      if (result.success) {
        set({ lastAction: 'cloned' });
      } else {
        set({ lastError: result.error ?? 'Clone failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    } finally {
      set({ isLoading: false });
    }
  },

  initRepo: async (dirPath: string) => {
    set({ lastError: null });
    try {
      const result = await window.spalestudio.gitInit(dirPath);
      if (result.success) {
        set({ lastAction: 'initialized' });
        await get().setRepoPath(dirPath);
      } else {
        set({ lastError: result.error ?? 'Init failed' });
      }
      return result;
    } catch (err) {
      const error = String(err);
      set({ lastError: error });
      return { success: false, error };
    }
  },


  stagedFiles: () => {
    const { repoStatus } = get();
    return repoStatus?.files.filter(f => f.area === 'staged') ?? [];
  },

  unstagedFiles: () => {
    const { repoStatus } = get();
    return repoStatus?.files.filter(f => f.area === 'unstaged') ?? [];
  },

  untrackedFiles: () => {
    const { repoStatus } = get();
    return repoStatus?.files.filter(f => f.area === 'untracked') ?? [];
  },

  conflictedFiles: () => {
    const { repoStatus } = get();
    return repoStatus?.files.filter(f => f.area === 'conflicted') ?? [];
  },

  clearError: () => {
    set({ lastError: null });
  },
}));

for(const key of ['stageFiles','stageAll','unstageFiles','discardFiles','doCommit','commitAndPush','doPush','doPull','doFetch','switchBranch','createBranch','deleteBranch','doStash','doStashPop','cloneRepo','initRepo'] as const){
  const action=useGitStore.getState()[key] as (...args:any[])=>Promise<any>;
  useGitStore.setState({[key]:async(...args:any[])=>{
    useGitStore.setState(state=>({pendingActions:state.pendingActions+1}));
    try{return await action(...args);}
    finally{useGitStore.setState(state=>({pendingActions:Math.max(0,state.pendingActions-1)}));}
  }} as Partial<GitStore>);
}
