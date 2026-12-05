import { supportsNativeHistoryVerification } from './native-history-capabilities';
import { getAgentCli } from '../../shared/agent-clis';
import type { AgentCliCapabilities, CliResolution, TerminalContinuation, TerminalSession, CliPreparationProgress } from '../../shared/types';
import { buildResumeCommand, detectShellType, envPreamble } from './swarm/command';
import { resolvedShellCommand } from './resource-provider';
import type { createCommandSession } from './create-terminal-session';

export interface ResumableAgentHistory { provider: string; nativeSessionId?: string; archiveId?: string; resumeStatus?: TerminalContinuation['resumeStatus']; cwd: string; title?: string }
export interface ResumeAgentHistoryOptions {
  onPreparationProgress?: (progress: CliPreparationProgress) => void;
  signal?: AbortSignal; onQueued?: (reason: string) => void; onStarting?: () => void;
  historyKey?: string; historyArchiveId?: string; shell?: string;
  present?: boolean;
  onSessionCreated?: (session: TerminalSession) => void;
  autoApprove?: boolean;
  approvalMode?: 'edits' | 'auto';
}
interface ResumePorts {
  continuation?: (key: string, archive: string) => Promise<TerminalContinuation>;
  directory(path: string): Promise<boolean>;
  caps(provider: string): Promise<AgentCliCapabilities | null>;
  create: typeof createCommandSession;
  present(id: string): void;
}
const safeId = (id: string | undefined): id is string => !!id && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const absoluteCwd = (cwd: string): boolean => !!cwd && cwd.length <= 32768 && !/[\x00-\x1f]/.test(cwd)
  && (/^[A-Za-z]:[\\/]/.test(cwd) || /^\\\\[^\\]+[\\][^\\]+/.test(cwd) || cwd.startsWith('/'));

export function canResumeAgentHistory(input: ResumableAgentHistory): boolean {
  if (input.resumeStatus && input.resumeStatus !== 'verified' && input.resumeStatus !== 'unsupported') return false;
  const cli = getAgentCli(input.provider);
  return !!cli && cli.resumeStrategy === 'native-id' && !!cli.resumeTemplate
    && safeId(input.nativeSessionId) && absoluteCwd(input.cwd.trim());
}

export function agentHistoryResumeCommand(input: ResumableAgentHistory, shell: string | undefined,
  resolution: CliResolution, caps: AgentCliCapabilities | null,
  mode: { autoApprove: boolean; launchMode: 'normal' | 'plan'; approvalMode?: 'edits' | 'auto' } = { autoApprove: false, launchMode: 'normal' }): string {
  if (!canResumeAgentHistory(input)) throw new Error('This provider cannot continue that exact saved session.');
  const cli = getAgentCli(input.provider)!;
  const kind = detectShellType(shell);
  const command = buildResumeCommand({ agentType: cli.id, nativeId: input.nativeSessionId,
    requireNativeId: true, ...mode, shell: kind, choices: { caps },
    executablePath: kind === 'wsl' ? undefined : resolution.resolvedFrom || resolution.file,
    resolvedCommand: kind === 'wsl' ? undefined : resolvedShellCommand(resolution, shell),
  });
  if (!command) throw new Error('No exact resume command is available.');
  const env = mode.launchMode === 'plan' ? cli.planModeEnv : mode.autoApprove ? cli.autoApproveEnv : mode.approvalMode === 'edits' && cli.acceptEditsEnv ? cli.acceptEditsEnv : cli.manualApproveEnv;
  return (env && Object.keys(env).length ? envPreamble(env, '', kind) : '') + command;
}

export async function resumeAgentHistory(input: ResumableAgentHistory, options: ResumeAgentHistoryOptions = {}, injected?: ResumePorts): Promise<TerminalSession> {
  if (!canResumeAgentHistory(input)) throw new Error('This history has no supported exact session ID and working folder.');
  const check = () => { if (options.signal?.aborted) throw new DOMException('Session continuation cancelled', 'AbortError'); };
  check();
  const ports = injected ?? await (async (): Promise<ResumePorts> => {
    const [{ createCommandSession: create, requestTerminalExecutionTrust }, { useCliCapsStore }, { useTerminalStore }] = await Promise.all([
      import('./create-terminal-session'), import('../stores/cli-caps-store'), import('../stores/terminal-store'),
    ]);
    return {
      continuation: (key, archive) => window.spalestudio.terminalContinuation(key, archive),
      directory: async path => {
        let stat = await window.spalestudio.fsStat(path);
        if (!stat.exists && stat.isReadOnly) {
          await requestTerminalExecutionTrust(path, options.signal);
          stat = await window.spalestudio.fsStat(path);
        }
        return stat.exists && stat.isDirectory;
      },
      caps: provider => useCliCapsStore.getState().ensureLoaded(provider), create,
      present: id => { const store = useTerminalStore.getState(); store.restoreSession(id); store.setActive(id); },
    };
  })();
  check();
  let target = input;
  let history: TerminalContinuation | undefined;
  if (input.archiveId) {
    if (!ports.continuation) throw new Error('Saved session verification is unavailable. Its history has been kept.');
    history = await ports.continuation(`legacy-${input.archiveId}`, input.archiveId);
    check();
    if (history.historyBindingValid === false || !history.latestArchiveId || history.provider !== input.provider) throw new Error('The saved session identity could not be verified. Its history has been kept.');
    if (history.resumeStatus === 'unpersisted') throw new Error('No conversation was saved for this session. Its terminal history is still available; start a new agent session explicitly.');
    target = { ...input, nativeSessionId: history.nativeSessionId, resumeStatus: history.resumeStatus, cwd: history.cwd || input.cwd };
    if (!history.resumeStatus || !canResumeAgentHistory(target)) throw new Error('The saved conversation is unavailable or cannot be verified. Its terminal history has been kept.');
  }
  const cwd = target.cwd.trim();
  if (!await ports.directory(cwd)) throw new Error('The original working folder is unavailable. Open it before continuing this session.');
  check();
  const caps = await ports.caps(target.provider);
  check();
  const session = await ports.create({
    resumeNativeSessionId: supportsNativeHistoryVerification(target.provider) ? target.nativeSessionId : undefined,
    cli: target.provider, cwd, name: target.title?.slice(0, 100) || `${getAgentCli(target.provider)!.name} session`,
    shell: options.shell, historyKey: options.historyKey ?? history?.historyKey, historyArchiveId: options.historyArchiveId ?? history?.latestArchiveId ?? undefined,
    signal: options.signal, onQueued: options.onQueued, onPreparationProgress: options.onPreparationProgress, resourceVariant: 'resume', requireExistingCwd: true,
    onSessionCreated: created => {
      check();
      created.restoringConversation = true;
      if (history) created.historyArchiveIds = history.archiveIds.filter(id => id !== created.archiveId);
      options.onSessionCreated?.(created); options.onStarting?.();
    },
    command: (created, resolution) => {
      check();
      if (!resolution) throw new Error('The saved session CLI could not be resolved.');
      return agentHistoryResumeCommand(target, created.shell, resolution, caps, { autoApprove: options.autoApprove ?? false, launchMode: 'normal', approvalMode: options.autoApprove ? undefined : options.approvalMode });
    },
  });
  if (!options.signal?.aborted && options.present !== false) ports.present(session.id);
  return session;
}
