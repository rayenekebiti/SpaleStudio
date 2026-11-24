import { awaitResourceAdmission, cancelResourceRequests } from './resource-client';
import { prepareGovernedCommand, registerTerminalAdmission } from './resource-command';
import { freezeQueuedLaunch } from './resource-launch-witness';
import { prepareAgentCli, buildResourceProfile, resolvedShellCommand, resolvedTerminalLaunch } from './resource-provider';
import { traceTerminalLaunch } from './terminal-launch-trace';
import { useEnhancedWorkspaceStore, captureWorkspaceProjectContext, isWorkspaceOpenInFlight } from '../stores/enhanced-workspace-store';
import { useToastStore } from '../stores/toast-store';
import type { TerminalCreateOptions, TerminalSession, SplitDirection, CliResolution, CliPreparationProgress } from '../../shared/types';
import { AGENT_CLIS, AGENT_CLI_BY_ID, agentSessionTitle, agentDisplayName } from '../../shared/agent-clis';
import { pickTerminalName } from '../../shared/constants';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useSettingsStore } from '../stores/settings-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useCliInstallStore } from '../stores/cli-install-store';
import { beginTerminalIO } from './terminal-io';
import { captureMemory, ensureMemoryMcp } from './memory/capture';

function normalizeCliId(cli: string): string {
  if (AGENT_CLI_BY_ID[cli]) return cli;
  return AGENT_CLIS.find((a) => a.bin === cli)?.id ?? cli;
}

const LEGACY_NAME = /^(?:[A-Za-z]+ )?(?:agent|terminal|claude|codex|cursor|opencode|droid|copilot|grok|kimi|antigravity)(?:\s+agent)?\s*\d*$/i;

export function properName(name: string | undefined | null): string {
  const n = (name ?? '').trim();
  if (n && !LEGACY_NAME.test(n)) return n;
  return pickTerminalName(useTerminalStore.getState().sessions.map((x) => x.name || ''));
}

function nextAgentName(_cliId: string): string {
  return pickTerminalName(useTerminalStore.getState().sessions.map((s) => s.name || ''));
}

export async function resolveTerminalCwd(requested?: string): Promise<string> {
  const explicit = requested?.trim();
  if (explicit) return explicit;

  const settings = useSettingsStore.getState().settings;
  const configured = settings.terminal.defaultCwd?.trim();
  if (configured) return configured;

  const rootPath = useFileExplorerStore.getState().rootPath?.trim();
  if (rootPath) return rootPath;

  return '';
}

export function isTrustRefusal(err: unknown): boolean {
  return /not one you have trusted/i.test(String((err as Error)?.message ?? err));
}

export async function requestTerminalExecutionTrust(folder: string, signal?: AbortSignal): Promise<void> {
  const { useTrustStore } = await import('../stores/trust-store');
  if (signal?.aborted) throw new DOMException('Terminal launch cancelled', 'AbortError');
  let names: string[] = [];
  try { names = window.spalestudio.fsListNames ? await window.spalestudio.fsListNames(folder) : []; }
  catch { }
  const indicators = useTrustStore.getState().checkFolderIndicators(names);
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    let off = () => {};
    const finish = (error?: unknown) => {
      if (finished) return;
      finished = true; off(); signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(new DOMException('Terminal launch cancelled', 'AbortError'));
    useTrustStore.getState().requestTrustPrompt(folder, indicators, () => {
      if (signal?.aborted) abort(); else finish();
    });
    off = useTrustStore.subscribe(state => {
      if (state.promptAnswer && state.promptAnswer !== 'trust') abort();
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

async function terminalCreateAsking(
  payload: TerminalCreateOptions,
  signal?: AbortSignal,
): Promise<TerminalSession> {
  if (signal?.aborted) throw new DOMException('Terminal launch cancelled', 'AbortError');
  try {
    const session = await window.spalestudio.terminalCreate(payload);
    if (signal?.aborted) {
      if (session?.id) await Promise.resolve(window.spalestudio.terminalClose(session.id));
      throw new DOMException('Terminal launch cancelled', 'AbortError');
    }
    return session;
  } catch (err) {
    const folder = payload.cwd?.trim();
    if (!isTrustRefusal(err) || !folder) throw err;
    await requestTerminalExecutionTrust(folder, signal);
    if (signal?.aborted) throw new DOMException('Terminal launch cancelled', 'AbortError');
    const session = await window.spalestudio.terminalCreate(payload);
    if (signal?.aborted) {
      await Promise.resolve(window.spalestudio.terminalClose(session.id));
      throw new DOMException('Terminal launch cancelled', 'AbortError');
    }
    return session;
  }
}

function foregroundSpaceLaunch(parent: AbortSignal, enabled: boolean) {
  if (!enabled) return { signal: parent, isCurrent: () => true, dispose: () => {} };
  const workspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const current = () => !controller.signal.aborted && !isWorkspaceOpenInFlight()
    && useEnhancedWorkspaceStore.getState().currentWorkspaceId === workspaceId;
  parent.addEventListener('abort', abort, { once: true });
  const off = useEnhancedWorkspaceStore.subscribe(() => { if (!current()) abort(); });
  if (parent.aborted || !current()) abort();
  return { signal: controller.signal, isCurrent: current,
    dispose: () => { off(); parent.removeEventListener('abort', abort); } };
}

export async function createQueuedTerminal(
  payload: TerminalCreateOptions,
  options: {signal?:AbortSignal;onQueued?:(reason:string)=>void;priority?:'interactive'|'background';guardWorkspace?:boolean} = {},
): Promise<TerminalSession> {
  const project = captureWorkspaceProjectContext(!!options.signal);
  const signal = options.signal ?? project.signal;
  const assertCurrent = () => {
    if (!project.isCurrent() || signal.aborted) throw new DOMException('Terminal launch cancelled: project changed', 'AbortError');
  };
  assertCurrent();
  if (!payload.launch && !payload.resourceProvider) {
    const session = await terminalCreateAsking(payload, signal);
    if (!project.isCurrent()) {
      if (session?.id) await Promise.resolve(window.spalestudio.terminalClose(session.id));
      assertCurrent();
    }
    return session;
  }
  const controller = new AbortController();
  const workspace = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  const abort = () => controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const offWorkspace = options.guardWorkspace === false ? () => {} : useEnhancedWorkspaceStore.subscribe(state=>{
    if(state.currentWorkspaceId!==workspace)abort();
  });
  const cleanup = () => {offWorkspace();signal?.removeEventListener('abort',abort);};
  payload = freezeQueuedLaunch({...payload,
    resourceOwner: payload.resourceOwner ?? 'workspace:'+(workspace??payload.cwd??'default'),
    resourceProvider: payload.resourceProvider ?? payload.cliId ?? 'unknown',
  });
  const request = {
    id:'terminal:'+Date.now()+':'+Math.random().toString(36).slice(2),
    owner:payload.resourceOwner ?? 'workspace:'+(workspace??payload.cwd??'default'),
    provider:payload.resourceProvider ?? payload.cliId ?? 'unknown',
    priority:options.priority ?? 'interactive' as const,
    profile:payload.resourceProfile,
    launchWitness:payload,
  };
  let ticket = payload.resourceTicket;
  let session:TerminalSession|undefined;
  let registered = false;
  let notified = false;
  const onQueued = (reason:string) => {
    options.onQueued?.(reason);
    if(!notified){notified=true;useToastStore.getState().addToast('info','Agent queued: '+reason);}
  };
  try {
    ticket ??= await awaitResourceAdmission(request,controller.signal,onQueued);
    assertCurrent();
    if(controller.signal.aborted)throw new DOMException('Agent launch cancelled','AbortError');
    session = await terminalCreateAsking({...payload,resourceTicket:ticket,resourceProvider:request.provider,resourceOwner:request.owner},controller.signal);
    if(controller.signal.aborted)throw new DOMException('Agent launch cancelled','AbortError');
    assertCurrent();
    offWorkspace();
    beginTerminalIO(session.id);
    registerTerminalAdmission(session.id,{request,ticket,signal:controller.signal,onQueued},cleanup);
    registered=true;
    return session;
  } catch(error) {
    if(session)await Promise.resolve(window.spalestudio.terminalClose(session.id)).catch(()=>{});
    await cancelResourceRequests({id:request.id}).catch(()=>{});
    throw error;
  } finally {if(!registered)cleanup();}
}

export async function createTerminalSession(
  options: Partial<TerminalCreateOptions> & {
    keepName?: boolean;
    workspaceScope?: 'project';
    ownerWorkspaceId?: string;
    signal?: AbortSignal;
    historyArchiveIds?: string[];
    nativePayload?: TerminalCreateOptions;
    reviewedAutomation?: boolean;
  } = {},
  background = false,
): Promise<TerminalSession> {
  const project = captureWorkspaceProjectContext(!!options.signal);
  const manualGrid = !background && !options.signal;
  const space = foregroundSpaceLaunch(options.signal ?? project.signal, manualGrid);
  const signal = space.signal;
  const trace = traceTerminalLaunch('terminal', options.cliId ?? undefined, false);
  try {
    const assertCurrent = () => {
      if (!project.isCurrent() || !space.isCurrent() || signal.aborted) throw new DOMException('Terminal launch cancelled: project or Space changed', 'AbortError');
    };
    assertCurrent();
    const ownerWorkspaceId = options.ownerWorkspaceId ?? (background && options.workspaceScope === 'project'
      ? null : useEnhancedWorkspaceStore.getState().currentWorkspaceId);
    const settings = useSettingsStore.getState().settings;
    const cwd = options.nativePayload ? options.nativePayload.cwd : await resolveTerminalCwd(options.cwd);
    assertCurrent();
    if (signal?.aborted) throw new DOMException('Terminal launch cancelled', 'AbortError');
    const wantedName = options.name && !options.keepName && LEGACY_NAME.test(options.name.trim())
      ? pickTerminalName(useTerminalStore.getState().sessions.map((x) => x.name || ''))
      : options.name;
    const session = await terminalCreateAsking(options.nativePayload
      ? { ...options.nativePayload, resourceTicket: options.resourceTicket }
      : {
      cwd,
      name: wantedName,
      historyKey: options.historyKey,
      historyArchiveId: options.historyArchiveId,
      resumeNativeSessionId: options.resumeNativeSessionId,
      requireExistingCwd: options.requireExistingCwd,
      cliId: options.cliId,
      resourceTicket: options.resourceTicket,
      resourceProvider: options.resourceProvider,
      resourceProfile: options.resourceProfile,
      resourceOwner: options.resourceOwner,
      shellArgs: options.shellArgs,
      shell: options.shell || settings.terminal.defaultShell || undefined,
      background: background || undefined,
    }, signal);

    if (!project.isCurrent() || !space.isCurrent() || signal.aborted) {
      if (session?.id) await Promise.resolve(window.spalestudio.terminalClose(session.id));
      assertCurrent();
    }
    if (!session?.id) {
      throw new Error('Terminal creation did not return a session');
    }

    beginTerminalIO(session.id);
    if (ownerWorkspaceId) session.workspaceId = ownerWorkspaceId;
    if (options.historyArchiveIds) session.historyArchiveIds = [...options.historyArchiveIds];
    useTerminalStore.getState().addSession(session, background);
    if (!options.reviewedAutomation) captureMemory('tile-open', { cwd, agent: 'terminal', session: session.id, text: session.name ?? '' });
    trace.ready(session);
    return session;
  } catch (error) { trace.failed(error); throw error; } finally { space.dispose(); }
}

export interface CreateAgentSessionOptions extends Partial<TerminalCreateOptions> {
  onPreparationProgress?: (progress: CliPreparationProgress) => void;
  historyArchiveIds?: string[];
  placement?: 'grid' | 'standalone';
  signal?: AbortSignal;
  onQueued?: (reason: string) => void;
  agentId?: number;
  agentAvatar?: string;
  launchArgs?: string[];
  priority?: 'interactive' | 'background';
  conversationId?: number;
  cli?: string;
}

export class CliNotFoundError extends Error {
  constructor(public cli: string, public detail: string) {
    super(`CLI not found: ${cli} (${detail})`);
    this.name = 'CliNotFoundError';
  }
}

export class CliPreparationError extends Error {
  constructor(public cli: string, public detail: string) {
    super(`${agentDisplayName(cli)} could not be prepared. ${detail}`);
    this.name = 'CliPreparationError';
  }
}

export class CliInstallingError extends Error {
  constructor(public cli: string) {
    super(`CLI install in progress: ${cli}`);
    this.name = 'CliInstallingError';
  }
}

export async function createSplitSession(
  targetId: string,
  direction: SplitDirection,
  options: Partial<TerminalCreateOptions> = {},
): Promise<TerminalSession> {
  const trace = traceTerminalLaunch('split');
  try {
    const session = await splitSessionUntraced(targetId, direction, options);
    trace.ready(session);
    return session;
  } catch (error) { trace.failed(error); throw error; }
}

async function splitSessionUntraced(
  targetId: string,
  direction: SplitDirection,
  options: Partial<TerminalCreateOptions>,
): Promise<TerminalSession> {
  const project = captureWorkspaceProjectContext();
  const sourceWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  const from = useTerminalStore.getState().sessions.find((s) => s.id === targetId);
  const current = () => project.isCurrent() && !project.signal.aborted
    && useEnhancedWorkspaceStore.getState().currentWorkspaceId === sourceWorkspaceId
    && useTerminalStore.getState().sessions.some((s) => s.id === targetId);
  const assertCurrent = () => {
    if (!current()) throw new DOMException('Terminal split cancelled: its workspace or target changed', 'AbortError');
  };
  assertCurrent();
  const settings = useSettingsStore.getState().settings;
  const cwd = await resolveTerminalCwd(options.cwd ?? from?.cwd);
  assertCurrent();
  const session = await terminalCreateAsking({
    cwd,
    name: options.name,
    shell: options.shell || settings.terminal.defaultShell || undefined,
  }, project.signal);

  if (!current()) {
    if (session?.id) await Promise.resolve(window.spalestudio.terminalClose(session.id));
    assertCurrent();
  }
  if (!session?.id) {
    throw new Error('Terminal creation did not return a session');
  }

  const ownerWorkspaceId = from?.workspaceId ?? sourceWorkspaceId;
  if (ownerWorkspaceId) session.workspaceId = ownerWorkspaceId;
  beginTerminalIO(session.id);
  useTerminalStore.getState().splitPanel(targetId, direction, session);
  captureMemory('tile-open', { cwd, agent: 'terminal', session: session.id, text: session.name ?? '' });
  return session;
}

export async function createAgentSession(
  options: CreateAgentSessionOptions = {},
  background = false,
): Promise<TerminalSession> {
  const project = captureWorkspaceProjectContext(!!options.signal);
  const manualGrid = !background && !options.signal && options.placement !== 'standalone';
  const space = foregroundSpaceLaunch(options.signal ?? project.signal, manualGrid);
  const signal = space.signal;
  const trace = traceTerminalLaunch('agent', options.cli ? normalizeCliId(options.cli) : undefined);
  try {
    const assertCurrent = () => {
      if (!project.isCurrent() || !space.isCurrent() || signal.aborted) throw new DOMException('Terminal launch cancelled: project or Space changed', 'AbortError');
    };
    assertCurrent();
    const ownerWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
    const settings = useSettingsStore.getState().settings;
    const cwd = await resolveTerminalCwd(options.cwd);
    assertCurrent();
    const cliId = options.cli ? normalizeCliId(options.cli) : undefined;

    let launch: { file: string; args: string[] } | undefined;
    let profile = options.resourceProfile;
    if (cliId) {
      if (useCliInstallStore.getState().isInstalling(cliId)) throw new CliInstallingError(cliId);
      await ensureMemoryMcp(cwd, cliId);
      assertCurrent();
      const res = await prepareAgentCli(cliId, progress => { if (!signal.aborted && project.isCurrent() && space.isCurrent()) options.onPreparationProgress?.(progress); });
      assertCurrent();
      if ('error' in res) throw res.error === 'not-found' ? new CliNotFoundError(cliId, res.error) : new CliPreparationError(cliId, res.error);
      trace.cli(res);
      launch = resolvedTerminalLaunch(cliId, res, options.launchArgs);
      profile ??= buildResourceProfile(cliId, res, cwd, 'interactive');
    }

    const logInput = settings.agentLog?.enabled !== false;
    const agentLabel = options.name || (cliId ? agentSessionTitle(cliId) : 'Agent');
    const legacyName = LEGACY_NAME;
    const typed = !!options.name && !legacyName.test(options.name.trim());
    const displayName = typed
      ? options.name
      : (cliId || options.name)
        ? pickTerminalName(useTerminalStore.getState().sessions.map((s) => s.name || ''))
        : undefined;

    const session = await createQueuedTerminal({
      cwd, name: displayName,
      historyKey: options.historyKey, historyArchiveId: options.historyArchiveId,
      resumeNativeSessionId: options.resumeNativeSessionId,
      requireExistingCwd: options.requireExistingCwd,
      shell: options.shell || settings.terminal.defaultShell || undefined,
      launch, env: options.env, logInput: launch ? logInput : false, agentLabel, cliId,
      autoConfirmTrust: !!launch, background: background || undefined,
      resourceTicket: options.resourceTicket,
      resourceProvider: options.resourceProvider ?? cliId,
      resourceProfile: profile, resourceOwner: options.resourceOwner,
    }, {signal: signal, onQueued: options.onQueued, priority: options.priority, guardWorkspace: manualGrid});

    if (!project.isCurrent() || !space.isCurrent() || signal.aborted) {
      if (session?.id) await Promise.resolve(window.spalestudio.terminalClose(session.id));
      assertCurrent();
    }
    if (!session?.id) {
      throw new Error('Terminal creation did not return a session');
    }

    beginTerminalIO(session.id);
    session.type = 'agent';
    if (cliId) session.cliId = cliId;
    if (options.agentId !== undefined) session.agentId = options.agentId;
    if (options.agentAvatar) session.agentAvatar = options.agentAvatar;
    if (options.conversationId !== undefined) session.conversationId = options.conversationId;

    if (ownerWorkspaceId && options.placement !== 'standalone') session.workspaceId = ownerWorkspaceId;
    if (options.placement === 'standalone') { session.chatOwned = true; }
    if (options.historyArchiveIds) session.historyArchiveIds = [...options.historyArchiveIds];
    useTerminalStore.getState().addSession(session, background || options.placement === 'standalone');
    captureMemory('tile-open', {
      cwd,
      agent: cliId || 'terminal',
      session: session.id,
      text: session.name ?? agentLabel,
    });

    trace.ready(session);
    return session;
  } catch (error) { trace.failed(error); throw error; } finally { space.dispose(); }
}

export async function createCommandSession(
  options: Partial<TerminalCreateOptions> & {
    command?: string | ((session: Pick<TerminalSession,'shell'>, resolution?: CliResolution) => string);
    cliArgs?: string[];
    cli?: string;
    resourceVariant?: string;
    onPreparationProgress?: (progress: CliPreparationProgress) => void;
    onSessionCreated?: (session: TerminalSession) => void;
    signal?: AbortSignal;
    onQueued?: (reason: string) => void;
  },
  background = false,
): Promise<TerminalSession> {
  const trace = traceTerminalLaunch('command', options.cli ? normalizeCliId(options.cli) : undefined);
  try {
    const session = await commandSessionUntraced(options, background, trace);
    trace.ready(session);
    return session;
  } catch (error) { trace.failed(error); throw error; }
}

async function commandSessionUntraced(
  options: Parameters<typeof createCommandSession>[0],
  background: boolean,
  trace: ReturnType<typeof traceTerminalLaunch>,
): Promise<TerminalSession> {
  const project = captureWorkspaceProjectContext(!!options.signal);
  const signal = options.signal ?? project.signal;
  const assertCurrent = () => {
    if (!project.isCurrent() || signal.aborted) throw new DOMException('Terminal launch cancelled: project changed', 'AbortError');
  };
  assertCurrent();
  const cwd = await resolveTerminalCwd(options.cwd);
  assertCurrent();
  const shell = options.shell || useSettingsStore.getState().settings.terminal.defaultShell
    || (await window.spalestudio.terminalDetectShells()).find(candidate=>candidate.isDefault)?.path || 'cmd.exe';
  assertCurrent();
  const provider = options.resourceProvider ?? (options.cli ? normalizeCliId(options.cli) : 'unknown');
  let profile = options.resourceProfile;
  let resolution: CliResolution | undefined;
  if (options.cli) {
    if (useCliInstallStore.getState().isInstalling(provider)) throw new CliInstallingError(provider);
    await ensureMemoryMcp(cwd, provider);
    assertCurrent();
    const resolved = await prepareAgentCli(options.cli, progress => { if (!signal.aborted && project.isCurrent()) options.onPreparationProgress?.(progress); });
    assertCurrent();
    if ('error' in resolved) throw resolved.error === 'not-found' ? new CliNotFoundError(provider, resolved.error) : new CliPreparationError(provider, resolved.error);
    resolution = resolved;
    trace.cli(resolved);
    profile ??= buildResourceProfile(provider, resolution, cwd, options.resourceVariant ?? (options.cliArgs?.includes('--resume') ? 'resume' : options.cliArgs?.includes('--teleport') ? 'teleport' : 'generated-interactive'));
  } else {
    profile ??= { executable: shell, cwd, variant: typeof options.command === 'string' ? options.command : 'generated-command' };
  }
  const command=options.cliArgs&&resolution
    ? resolvedShellCommand(resolution,shell,options.cliArgs)
    : typeof options.command==='function'?options.command({shell},resolution):options.command;
  if(!command)throw new Error('No agent command was supplied.');
  assertCurrent();
  const controller = new AbortController();
  const workspace = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const offWorkspace = useEnhancedWorkspaceStore.subscribe(state => {
    if (state.currentWorkspaceId !== workspace) abort();
  });
  let session: TerminalSession | undefined;
  let queued = false;
  try {
    const prepared = await prepareGovernedCommand({
      command,
      terminal: { cwd, shell, shellArgs: options.shellArgs, name: options.name,
        historyKey: options.historyKey, historyArchiveId: options.historyArchiveId,
        resumeNativeSessionId: options.resumeNativeSessionId,
        requireExistingCwd: options.requireExistingCwd,
        cliId: options.cli ? provider : options.cliId,
        background: background || undefined, resourceProfile: profile },
      provider, owner: options.resourceOwner ?? 'workspace:' + (workspace ?? cwd ?? 'default'),
      priority: background ? 'background' : 'interactive', signal: controller.signal,
      onQueued: reason => {
        options.onQueued?.(reason);
        if (!queued) { queued = true; useToastStore.getState().addToast('info', 'Agent queued: ' + reason); }
      },
    }, async (payload, inputSignal) => { assertCurrent(); return terminalCreateAsking(payload, inputSignal); });
    session = prepared.session;
    try {
      assertCurrent();
      if (options.cli) { session.cliId = provider; session.type = 'agent'; }
      if (workspace) session.workspaceId = workspace;
      options.onSessionCreated?.(session);
      beginTerminalIO(session.id);
      useTerminalStore.getState().addSession(session, background);
      assertCurrent();
      await prepared.start(command);
      assertCurrent();
    } catch (error) {
      await prepared.close();
      useTerminalStore.getState().removeSession(session.id);
      throw error;
    }
    captureMemory('tile-open', { cwd, agent: provider, session: session.id, text: session.name ?? '' });
    return session;
  } finally {
    offWorkspace();
    signal?.removeEventListener('abort', abort);
  }
}
