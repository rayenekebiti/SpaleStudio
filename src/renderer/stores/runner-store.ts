import { create } from 'zustand';
import type { ToolchainInfo, LaunchConfig, RunTask, Problem, ProblemSeverity, TerminalSession } from '../../shared/types';
import { useTerminalStore } from './terminal-store';
import { useTrustStore } from './trust-store';
import { useEditorDiagnosticsStore } from './editor-diagnostics-store';
import { useEditorTerminalStore } from './editor-terminal-store';
import { useFileExplorerStore } from './file-explorer-store';
import { useToastStore } from './toast-store';
import { captureRunSource } from '../lib/runner-source';
import { writeTerminal } from '../lib/terminal-input';

async function saveBeforeRun(paths: string[]): Promise<boolean> {
  for (const path of new Set(paths)) {
    const explorer = useFileExplorerStore.getState();
    const file = explorer.openFiles.find((f) => f.path === path);
    if (!file?.isDirty) continue;
    if (!(await explorer.saveFile(path))) return false;
  }
  return true;
}

export async function saveAllBeforeRun(): Promise<boolean> {
  const dirty = useFileExplorerStore.getState().openFiles.filter((f) => f.isDirty);
  if (!dirty.length) return true;
  if (!(await saveBeforeRun(dirty.map((f) => f.path)))) return false;

  useToastStore.getState().addToast(
    'info',
    dirty.length === 1 ? `Saved ${dirty[0].name}` : `Saved ${dirty.length} files before running`,
  );
  return true;
}


const PROBLEM_PATTERNS: Array<{
  regex: RegExp;
  severity: ProblemSeverity;
  groups: { file: number; line: number; col?: number; msg: number };
  source: string;
}> = [
  { regex: /^(.+?):(\d+):(\d+):\s*(error|warning|note):\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 5 }, source: 'gcc' },
  { regex: /File "(.+?)", line (\d+)/m, severity: 'error', groups: { file: 1, line: 2, msg: 0 }, source: 'python' },
  { regex: /^(.+?\.[jt]sx?):(\d+):?(\d+)?/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 0 }, source: 'node' },
  { regex: /^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+TS\d+:\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 5 }, source: 'typescript' },
  { regex: /^(.+?\.java):(\d+):\s*(error|warning):\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, msg: 4 }, source: 'java' },
  { regex: /-->\s*(.+?):(\d+):(\d+)/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 0 }, source: 'rust' },
  { regex: /^(.+?\.go):(\d+):(\d+):\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 4 }, source: 'go' },
  { regex: /^e:\s*(.+?\.kt):(\d+):(\d+)\s+(.+)$/m, severity: 'error', groups: { file: 1, line: 2, col: 3, msg: 4 }, source: 'kotlin' },
  { regex: /^(.+?\.(?:kt|java|xml)):(\d+):?\s*(error|warning)?:?\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, msg: 4 }, source: 'gradle' },
  { regex: /^(.+?\.xml):(\d+):\s*(error|warning):\s*(.+)$/m, severity: 'error', groups: { file: 1, line: 2, msg: 4 }, source: 'aapt2' },
];

function parseProblems(output: string, taskId: string): Problem[] {
  const problems: Problem[] = [];
  const lines = output.split('\n');

  for (const line of lines) {
    const stripped = line.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '').trim();
    if (!stripped) continue;

    for (const pattern of PROBLEM_PATTERNS) {
      const match = stripped.match(pattern.regex);
      if (match) {
        const severity: ProblemSeverity =
          stripped.includes('warning') ? 'warning' :
          stripped.includes('note') || stripped.includes('info') ? 'info' : 'error';

        problems.push({
          id: `prob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          taskId,
          severity,
          message: match[pattern.groups.msg] || stripped,
          file: match[pattern.groups.file] || undefined,
          line: match[pattern.groups.line] ? parseInt(match[pattern.groups.line]) : undefined,
          column: pattern.groups.col && match[pattern.groups.col] ? parseInt(match[pattern.groups.col]) : undefined,
          source: pattern.source,
        });
        break;
      }
    }
  }

  return problems;
}


interface RunnerStore {
  toolchains: ToolchainInfo[];
  isDetecting: boolean;
  detectToolchains: () => Promise<void>;

  launchConfigs: LaunchConfig[];
  activeConfigId: string | null;
  addConfig: (config: LaunchConfig) => void;
  removeConfig: (id: string) => void;
  updateConfig: (id: string, updates: Partial<LaunchConfig>) => void;
  setActiveConfig: (id: string | null) => void;
  loadProjectConfigs: (projectRoot: string) => Promise<void>;

  tasks: RunTask[];
  activeTaskId: string | null;

  runMode: 'project' | 'single-file' | null;
  runningFileName: string | null;

  runTerminals: Record<string, string>;
  runTerminalCwd: string | null;

  problemsSeenAt: number;
  markProblemsSeen: () => void;
  unseenErrorCount: () => number;

  runActiveFile: (filePath: string, cwd: string) => Promise<void>;
  runConfig: (configId: string) => Promise<void>;
  runCommand: (name: string, command: string, cwd: string, ownerPath?: string) => Promise<string>;
  adoptApprovedRun: (plan:{name:string;command:string;cwd:string;ownerPath:string|null;target?:Record<string,unknown>},session:TerminalSession) => string;
  buildActiveFile: (filePath: string, cwd: string) => Promise<void>;
  stopTask: (taskId: string) => void;
  restartTask: (taskId: string) => Promise<void>;
  markTaskDone: (terminalId: string, exitCode: number) => void;
  clearTasks: () => void;

  problems: Problem[];
  clearProblems: (taskId?: string) => void;

  runHistory: Array<{ command: string; name: string; cwd: string; timestamp: number }>;

  feedTerminalOutput: (terminalId: string, data: string) => void;
}

export const useRunnerStore = create<RunnerStore>((set, get) => ({
  toolchains: [],
  isDetecting: false,
  launchConfigs: [],
  activeConfigId: null,
  tasks: [],
  activeTaskId: null,
  runMode: null,
  runningFileName: null,
  runTerminals: {},
  runTerminalCwd: null,
  problemsSeenAt: 0,

  markProblemsSeen: () => set({ problemsSeenAt: Date.now() }),

  unseenErrorCount: () => {
    const since = get().problemsSeenAt;
    return get().problems.reduce((n, p) => {
      if (p.severity !== 'error') return n;
      const at = Number(/^prob_(\d+)_/.exec(p.id)?.[1]);
      return (!Number.isFinite(at) || at > since) ? n + 1 : n;
    }, 0);
  },
  problems: [],
  runHistory: [],

  detectToolchains: async () => {
    set({ isDetecting: true });
    try {
      const toolchains = await window.spalestudio.toolchainDetectAll();
      set({ toolchains, isDetecting: false });
    } catch {
      set({ isDetecting: false });
    }
  },

  addConfig: (config) => {
    if (!config || typeof config.id !== 'string' || !config.id) return;
    set((s) => ({
      launchConfigs: s.launchConfigs.some((c) => c.id === config.id)
        ? s.launchConfigs.map((c) => (c.id === config.id ? config : c))
        : [...s.launchConfigs, config],
    }));
  },

  removeConfig: (id) => {
    set((s) => ({
      launchConfigs: s.launchConfigs.filter((c) => c.id !== id),
      activeConfigId: s.activeConfigId === id ? null : s.activeConfigId,
    }));
  },

  updateConfig: (id, updates) => {
    set((s) => ({
      launchConfigs: s.launchConfigs.map((c) => (c.id === id ? { ...c, ...updates } : c)),
    }));
  },

  setActiveConfig: (id) => set({ activeConfigId: id }),

  loadProjectConfigs: async (projectRoot) => {
    try {
      const configs = await window.spalestudio.runnerDetectConfigs(projectRoot);
      set((s) => {
        const kept = s.launchConfigs.filter(
          (c) => c.id.startsWith('custom_')
            || c.id.startsWith('target_')
            || c.id.startsWith('file_'),
        );
        const fresh = configs.filter((c) => !kept.some((k) => k.id === c.id));
        return { launchConfigs: [...fresh, ...kept] };
      });
    } catch { }
  },

  runActiveFile: async (filePath, cwd) => {
    if (useTrustStore.getState().isReadOnly(cwd)) {
      console.warn('[Runner] Blocked run: folder is read-only');
      return;
    }
    if (!(await saveAllBeforeRun())) return;
    const resolved = await window.spalestudio.runnerResolveRun(filePath, cwd);
    if (!resolved) return;
    const name = filePath.split(/[/\\]/).pop() || 'file';
    const hasProjectConfigs = (await window.spalestudio.runnerDetectConfigs(cwd)).length > 0;
    set({ runMode: hasProjectConfigs ? 'project' : 'single-file', runningFileName: name });
    const taskId=await get().runCommand(`Run: ${name}`, resolved.command, resolved.cwd, filePath);
    set(s=>({tasks:s.tasks.map(t=>t.id===taskId?{...t,sourceTarget:captureRunSource(resolved.cwd,{kind:'file',filePath,action:'run'})}:t)}));
  },

  buildActiveFile: async (filePath, cwd) => {
    if (useTrustStore.getState().isReadOnly(cwd)) {
      console.warn('[Runner] Blocked build: folder is read-only');
      return;
    }
    if (!(await saveAllBeforeRun())) return;
    const resolved = await window.spalestudio.runnerResolveBuild(filePath, cwd);
    if (!resolved) return;
    const name = filePath.split(/[/\\]/).pop() || 'file';
    const hasProjectConfigs = (await window.spalestudio.runnerDetectConfigs(cwd)).length > 0;
    set({ runMode: hasProjectConfigs ? 'project' : 'single-file', runningFileName: name });
    const taskId=await get().runCommand(`Build: ${name}`, resolved.command, resolved.cwd, filePath);
    set(s=>({tasks:s.tasks.map(t=>t.id===taskId?{...t,sourceTarget:captureRunSource(resolved.cwd,{kind:'file',filePath,action:'build'})}:t)}));
  },

  runConfig: async (configId) => {
    const config = get().launchConfigs.find((c) => c.id === configId);
    if (!config) return;

    if (!(await saveAllBeforeRun())) return;

    if (config.preBuildCommand) {
      await get().runCommand(`Pre-build: ${config.name}`, config.preBuildCommand, config.cwd || '.');
    }

    const taskId=await get().runCommand(config.name, config.command, config.cwd || '.');
    if(config.type==='run'&&config.filePath&&config.cwd&&!config.preBuildCommand&&!config.env) {
      set(s=>({tasks:s.tasks.map(t=>t.id===taskId?{...t,sourceTarget:captureRunSource(config.cwd!,{kind:'file',filePath:config.filePath,action:'run'})}:t)}));
    }
  },

  runCommand: async (name, command, cwd, ownerPath) => {
    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const owner = ownerPath ?? useFileExplorerStore.getState().activeFilePath ?? null;
    const previousId = owner ? get().runTerminals[owner] ?? null : null;
    const launch = await window.spalestudio.runnerPrepareLaunch(command, cwd);
    const session = await window.spalestudio.terminalCreate({
      cwd, name: `▶ ${name}`, launch, oneShot: true,
    });
    useTerminalStore.getState().addSession(session, true);

    if (previousId) {
      useEditorTerminalStore.getState().replace(previousId, session.id);
      useTerminalStore.getState().removeSession(previousId);
    } else if (owner) {
      useEditorTerminalStore.getState().attach(owner, session.id);
    }
    set({
      runTerminals: owner ? { ...get().runTerminals, [owner]: session.id } : get().runTerminals,
      runTerminalCwd: cwd,
    });

    const stale = get().tasks
      .filter((t) => t.terminalId === previousId || t.terminalId === session.id)
      .map((t) => t.id);
    if (stale.length) {
      set((s) => ({ problems: s.problems.filter((p) => !stale.includes(p.taskId)) }));
      useEditorDiagnosticsStore.getState().clearAll();
    }

    const task: RunTask = {
      id: taskId,
      name,
      command,
      cwd,
      status: 'running',
      terminalId: session.id,
      startedAt: Date.now(),
    };

    set((s) => ({
      tasks: [...s.tasks, task],
      activeTaskId: taskId,
      runHistory: [
        { command, name, cwd, timestamp: Date.now() },
        ...s.runHistory.slice(0, 49),
      ],
    }));

    return taskId;
  },

  adoptApprovedRun: (plan,session) => {
    const taskId=`task_${Date.now()}_${crypto.randomUUID()}`;
    useTerminalStore.getState().addSession(session,!!plan.ownerPath);
    if(plan.ownerPath)useEditorTerminalStore.getState().attach(plan.ownerPath,session.id);
    const task:RunTask={id:taskId,name:plan.name,command:plan.command,cwd:plan.cwd,status:'running',terminalId:session.id,startedAt:Date.now(),
      ...(plan.target?{sourceTarget:captureRunSource(plan.cwd,plan.target)}:{})};
    set(s=>({tasks:[...s.tasks,task],activeTaskId:taskId,runHistory:[{command:plan.command,name:plan.name,cwd:plan.cwd,timestamp:task.startedAt},...s.runHistory.slice(0,49)]}));
    return taskId;
  },

  stopTask: (taskId) => {
    const task = get().tasks.find((t) => t.id === taskId);
    if (!task || !task.terminalId || task.status !== 'running') return;

    writeTerminal(task.terminalId, '\x03');
    const doomed = task.terminalId;
    setTimeout(() => { window.spalestudio.terminalClose(doomed); }, 400);

    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.id === taskId ? { ...t, status: 'stopped' as const, endedAt: Date.now() } : t
      ),
    }));
  },

  restartTask: async (taskId) => {
    const task = get().tasks.find((t) => t.id === taskId);
    if (!task) return;

    if (task.status === 'running' && task.terminalId) {
      writeTerminal(task.terminalId, '\x03');
      setTimeout(() => {
        if (task.terminalId) window.spalestudio.terminalClose(task.terminalId);
      }, 500);
    }

    set((s) => ({ tasks: s.tasks.filter((t) => t.id !== taskId) }));

    if (!(await saveAllBeforeRun())) return;

    await get().runCommand(task.name, task.command, task.cwd);
  },

  markTaskDone: (terminalId, exitCode) => {
    const finished = get().tasks.find((t) => t.terminalId === terminalId && t.status === 'running');

    set((s) => ({
      tasks: s.tasks.map((t) =>
        t.terminalId === terminalId && t.status === 'running'
          ? { ...t, status: exitCode === 0 ? 'success' as const : 'failed' as const, endedAt: Date.now(), exitCode }
          : t
      ),
    }));

    if (!finished) return;
    if (!useEditorTerminalStore.getState().isHidden(terminalId)) return;
    const failed = exitCode !== 0;
    try {
      window.spalestudio.nativeNotify?.(
        failed ? `${finished.name} failed` : `${finished.name} finished`,
        failed
          ? `It stopped with ${exitCode}. The errors are in Problems.`
          : 'It ran to the end with no errors.',
      );
    } catch { }
  },

  clearTasks: () => {
    set({ tasks: [], activeTaskId: null });
  },

  clearProblems: (taskId) => {
    if (taskId) {
      set((s) => ({ problems: s.problems.filter((p) => p.taskId !== taskId) }));
    } else {
      set({ problems: [] });
    }
  },

  feedTerminalOutput: (terminalId, data) => {
    const task = get().tasks.find((t) => t.terminalId === terminalId && t.status === 'running');
    if (!task) return;

    const parsed = parseProblems(data, task.id);
    if (parsed.length > 0) {
      set((s) => ({
        problems: [...s.problems, ...parsed].slice(-500),
      }));

      const diagStore = useEditorDiagnosticsStore.getState();
      for (const p of parsed) {
        if (p.file) {
          const existing = diagStore.diagnostics[p.file] || [];
          diagStore.setDiagnostics(p.file, [...existing, {
            id: p.id,
            filePath: p.file,
            severity: p.severity,
            message: p.message,
            line: p.line || 1,
            column: p.column || 1,
            source: p.source || 'runner',
          }]);
        }
      }
    }
  },
}));
