import { loadSwarmPermissions, effectiveSwarmMode } from './permission-policy';
import { supportsNativeHistoryVerification } from '../native-history-capabilities';

import { AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { swarmDebug } from './debug-log';
import { awaitResourceAdmission, awaitTerminalExecutionIntent, createTerminalExecutionIntent, cancelTerminalExecutionIntent, cancelResourceRequests, type TerminalExecutionIntent } from '../resource-client';
import { buildResourceProfile, prepareAgentCli, resolveAgentCli } from '../resource-provider';
import { startWithResourceAdmission } from '../resource-command';
import type { CliPreparationProgress, CliResolution, TerminalContinuation, TerminalCreateOptions, TerminalStopReport } from '../../../shared/types';
import { sessionHasOpenPrompt } from '../agent-gate';
import { createTerminalSession, isTrustRefusal } from '../create-terminal-session';
import { withMemoryHint } from './launch-memory';
import type { SwarmAgentConfig } from './types';
import { onSessionData, onTerminalExit, emitTerminalInput } from './terminal-feed';
import { recentTerminalLines } from './agent-focus';
import * as fsx from './fs';
import { writePromptFile } from './mailbox';
import { swarmPaths } from './scope';
import { accountEnv, agentEnv, buildAgentCommand, buildResumeCommand, detectShellType, envPreamble } from './command';
import type { AgentChoices, BuiltCommand } from './command';
import { useCliCapsStore } from '../../stores/cli-caps-store';
import { reportDiagnostic } from '../../stores/diagnostic-report-store';
import { swarmRefusalFacts } from './refusal-facts';
import { startLaunchTimer, carryLaunch, launchCarried, enumIndex, CLI_KINDS, CLI_SOURCES, launchShellKind, LAUNCH_PHASES, type LaunchTimer } from '../launch-metrics';
import { launchLog } from './launch-log';
import { useTerminalStore } from '../../stores/terminal-store';
import { useSettingsStore } from '../../stores/settings-store';
import { freezeQueuedLaunch } from '../resource-launch-witness';
import { createLaunchScreenTracker, launchFailure, TUI_SCREEN_BYTES as TUI_BYTES } from './launch-screen';
import { resolveSwarmHistory } from './session-continuity';
import { prepareWslSwarmLaunch, validateWslLaunchPlan, validateWslSwarmChoices } from '../wsl-launch';
import { mailScript, swarmScript, notifyScript, shWrapper, cmdWrapper } from './scripts';
import { writeTerminal as sendTerminalInput } from '../terminal-input';

async function installedCliResolution(agentType: string, onProgress?: (progress: CliPreparationProgress) => void, reviewedAutomation = false): Promise<CliResolution | undefined> {
  let res;
  try {
    res = reviewedAutomation ? await resolveAgentCli(agentType) : await prepareAgentCli(agentType, onProgress);
  } catch (error) {
    if (reviewedAutomation || agentType === 'codex') throw new SwarmSpawnError(String((error as Error)?.message ?? error), false, false);
    return undefined;
  }
  if (res && 'error' in res) {
    const cli = AGENT_CLI_BY_ID[agentType];
    const hint = res.error === 'not-found' ? cli?.installHint ?? '' : '';
    throw new SwarmSpawnError(`${cli?.name ?? agentType} CLI is unavailable (${res.error}). ${hint}`.trim(), false, false);
  }
  return res;
}

function choicesFor(config: SwarmAgentConfig): AgentChoices | undefined {
  if (!config.model && !config.effort && !config.serviceTier && config.agentType !== 'claude') return undefined;
  return { model: config.model, effort: config.effort, serviceTier: config.serviceTier, caps: useCliCapsStore.getState().caps[config.agentType] ?? null };
}

export { agentEnv, buildAgentCommand, buildResumeCommand, detectShellType, envPreamble, guardCommand, quoteArg } from './command';
export type { BuiltCommand, BuildCommandInput, ShellType } from './command';

const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);


const PROMPT_SETTLE_MS = 1500;
const PROMPT_WAIT_CAP_MS = IS_WINDOWS ? 8000 : 4000;
const WATCHDOG_SILENCE_MS = 6000;
const WATCHDOG_ATTEMPTS = IS_WINDOWS ? 2 : 1;
const LAUNCH_VERIFY_MS = IS_WINDOWS ? 30_000 : 15_000;
const SPAWN_ATTEMPTS = 4;
const SPAWN_BACKOFF_MS = 1000;
const EOL = IS_WINDOWS ? '\r' : '\n';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function writeTerminal(sessionId: string, data: string): void {
  sendTerminalInput(sessionId, data);
}

export function waitForPromptReady(sessionId: string): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let settle: ReturnType<typeof setTimeout> | null = null;
    let off: (() => void) | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (settle) clearTimeout(settle);
      clearTimeout(cap);
      off?.();
      resolve();
    };
    const bump = () => {
      if (settle) clearTimeout(settle);
      settle = setTimeout(finish, PROMPT_SETTLE_MS);
    };
    off = onSessionData(sessionId, (data) => {
      if (done) return;
      if (data.includes('\x1b]133;A')) bump();
      bump();
    });
    const cap = setTimeout(finish, PROMPT_WAIT_CAP_MS);
    bump();
  });
}

export function waitForAgentScreen(sessionId: string, opts: { capMs?: number; readyMarkers?: readonly string[] } = {}): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let drawing = false;
    let armed = false;
    const screenPhase = createLaunchScreenTracker(opts.readyMarkers);
    let settle: ReturnType<typeof setTimeout> | null = null;
    let off: (() => void) | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (settle) clearTimeout(settle);
      clearTimeout(cap);
      clearTimeout(arm);
      off?.();
      resolve();
    };
    const bump = () => {
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => { if (armed && drawing) finish(); }, 350);
    };
    const arm = setTimeout(() => { armed = true; if (drawing) bump(); }, 400);
    const cap = setTimeout(finish, opts.capMs ?? (IS_WINDOWS ? 4000 : 2500));
    off = onSessionData(sessionId, (data) => {
      if (done || data.length === 0) return;
      const phase = screenPhase(data);
      if (phase === 'ready') { if (settle) clearTimeout(settle); settle = setTimeout(finish, 250); return; }
      if (phase === 'drawing') drawing = true;
      if (drawing) bump();
    });
  });
}

export interface SpawnInput {
  reviewedAutomation?: boolean;
  onPreparationProgress?: (progress: CliPreparationProgress) => void;
  onQueued?: (reason: string) => void;
  onHookCapability?: (capability: { cooperative: boolean; reason?: string }) => void | Promise<void>;
  signal?: AbortSignal;
  workspaceId: string;
  rootPath: string;
  scopeId: string;
  config: SwarmAgentConfig;
  prompt: string;
  index: number;
  historyKey?: string;
  historyArchiveId?: string;
  knownNativeSessionId?: string;
  requireVerifiedResume?: boolean;
  freshWhenUnverifiable?: boolean;
  freshPrompt?: string;
  interactive?: boolean;
  resume?: { nativeId?: string | null; catchUpNudge?: string };
  onSessionCreated?: (session: Pick<SpawnResult, 'sessionId' | 'pid' | 'shell' | 'cwd' | 'historyKey' | 'archiveId' | 'nativeSessionId'>) => void;
  onVerified?: (outcome: LaunchOutcome) => void;
}

export type LaunchOutcome = { kind: 'verified'; via: 'output' | 'process' } | { kind: 'accepted'; via: 'native-wsl' } | { kind: 'failed'; reason: string; retryable?: boolean };

export interface SpawnResult {
  sessionId: string;
  nativeSessionId?: string;
  freshReason?: string;
  freshLine?: boolean;
  catchUpUndelivered?: boolean;
  historyKey?: string;
  archiveId?: string;
  pid?: number;
  shell: string;
  cwd: string;
  command: string;
  verification: Promise<LaunchOutcome>;
  launchTimer?: LaunchTimer;
}

export class SwarmSpawnError extends Error {
  constructor(message: string, public readonly trust = false, public readonly retryable = true) {
    super(message);
    this.name = 'SwarmSpawnError';
  }
}

function reportSwarmRefusal(reason: string, label: string,
  profile: { executable?: string; args?: string[] } | undefined, extraPath: readonly string[] | undefined): void {
  const facts = swarmRefusalFacts(reason, profile?.executable, profile?.args, extraPath);
  if (!facts) return;
  reportDiagnostic('cli-unavailable', `${label} could not be started`,
    'The agent CLI was found, but the launch it produced was refused before the agent started.',
    'swarm-launch-refused',
    { schema: 1, component: 'provider', operation: 'create-terminal', errorType: 'Error',
      errorCode: 'swarm-launch-refused', stack: [], facts });
}

async function pidOnceStarted(sessionId: string): Promise<number | undefined> {
  const list = window.spalestudio.terminalList;
  if (typeof list !== 'function') return undefined;
  for (let i = 0; i < 12; i++) {
    try {
      const rows = (await list()) as Array<{ id: string; pid?: number | null }>;
      const row = rows.find((r) => r.id === sessionId);
      if (row?.pid) return row.pid;
    } catch { }
    await new Promise((r) => setTimeout(r, 250));
  }
  return undefined;
}

function watchdog(sessionId: string, pid: number | undefined, command: string, label: string): () => void {
  let saw = false;
  const off = onSessionData(sessionId, (d) => { if (d.length > 0) saw = true; });
  let cancelled = false;
  const tick = async (left: number) => {
    await sleep(WATCHDOG_SILENCE_MS);
    if (cancelled) return;
    if (saw || (await fsx.processHasChildren(pid)) === true) { off(); return; }
    if (left <= 0) { off(); return; }
    console.warn(`[swarm] No agent output ${WATCHDOG_SILENCE_MS}ms after launch for ${label}; retrying command write (attempt ${WATCHDOG_ATTEMPTS - left + 1}/${WATCHDOG_ATTEMPTS})`);
    try {
      const admission = await window.spalestudio.terminalCheckAgentStart(sessionId);
      if (cancelled || !admission.ok) { off(); return; }
      writeTerminal(sessionId, command + EOL);
    } catch (e) { console.warn('[swarm] Watchdog retry failed:', e); off(); return; }
    void tick(left - 1);
  };
  void tick(WATCHDOG_ATTEMPTS);
  return () => { cancelled = true; off(); };
}

function verifyLaunch(sessionId: string, pid: number | undefined, commandLength: number, signal?: AbortSignal): Promise<LaunchOutcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    let bytes = 0;
    let tail = '';
    let sawChild = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (o: LaunchOutcome) => { if (done) return; done = true; off(); offExit(); clearTimeout(timer); signal?.removeEventListener('abort', aborted); resolve(o); };
    const aborted = () => finish({ kind: 'failed', reason: 'Launch cancelled', retryable: false });
    const off = onSessionData(sessionId, (d) => {
      bytes += d.length;
      tail = (tail + d).slice(-16_000);
      const failure = launchFailure(tail);
      if (failure) { finish({ kind: 'failed', reason: failure, retryable: false }); return; }
      if (!fsx.hasProcessProbe() && bytes > commandLength + TUI_BYTES) finish({ kind: 'verified', via: 'output' });
    });
    const offExit = onTerminalExit((id) => { if (id === sessionId) finish({ kind: 'failed', reason: 'Terminal closed during launch', retryable: false }); });
    signal?.addEventListener('abort', aborted, { once: true });
    const poll = async () => {
      if (done) return;
      const alive = await fsx.processHasChildren(pid);
      if (done) return;
      if (alive === true && sawChild) { finish({ kind: 'verified', via: 'process' }); return; }
      sawChild = alive === true;
      if (Date.now() - started >= LAUNCH_VERIFY_MS) { finish({ kind: 'failed', reason: `CLI not running after ${Math.round(LAUNCH_VERIFY_MS / 1000)}s` }); return; }
      timer = setTimeout(poll, Date.now() - started < 3000 ? 500 : 1500);
    };
    timer = setTimeout(poll, 350);
  });
}

function observeWslStart(sessionId:string,signal?:AbortSignal):{verification:Promise<LaunchOutcome>;accepted:()=>void;failed:(reason:string)=>void}{
  let accepted=()=>{};
  let failed=(_reason:string)=>{};
  const verification=new Promise<LaunchOutcome>(resolve=>{
    let done=false;let off=()=>{};let offExit=()=>{};
    let timer:ReturnType<typeof setTimeout>|undefined;
    const finish=(outcome:LaunchOutcome)=>{if(done)return;done=true;off();offExit();clearTimeout(timer);signal?.removeEventListener('abort',aborted);resolve(outcome);};
    failed=reason=>finish({kind:'failed',reason,retryable:false});
    const aborted=()=>finish({kind:'failed',reason:'Launch cancelled',retryable:false});
    let tail='';
    off=onSessionData(sessionId,data=>{tail=(tail+data).slice(-16000);const failure=launchFailure(tail);if(failure||tail.includes('[SpaleStudio] ERROR:'))finish({kind:'failed',reason:failure??'The reviewed WSL launch guard refused the changed or unavailable environment.',retryable:false});});
    offExit=onTerminalExit(id=>{if(id===sessionId)finish({kind:'failed',reason:'The WSL launch exited during startup. Review its terminal output before a fresh request.',retryable:false});});
    accepted=()=>{if(!done)timer=setTimeout(()=>finish({kind:'accepted',via:'native-wsl'}),8000);};
    signal?.addEventListener('abort',aborted,{once:true});if(signal?.aborted)aborted();
  });
  return {verification,accepted:()=>accepted(),failed:reason=>failed(reason)};
}

async function spawnReviewedWsl(input:SpawnInput,config:SwarmAgentConfig):Promise<SpawnResult>{
  if(input.resume||input.knownNativeSessionId||input.historyArchiveId||input.requireVerifiedResume||config.serviceTier)throw new SwarmSpawnError('WSL supports a fresh explicit normal-permission launch. Linux conversation resume and service tiers are not verified by this bridge.',false,false);
  const api=window.spalestudio as unknown as {wslPlanRead:(id:string)=>Promise<unknown>;wslHelperSnapshot:(root:string,workspace:string,scope:string)=>Promise<{helpersRevision:string;hashes:Record<string,string>}>};
  const plan=validateWslLaunchPlan(await api.wslPlanRead(config.wslPlanId!));
  const choices=validateWslSwarmChoices(plan,{agentType:config.agentType,label:config.label,autoApprove:config.autoApprove,launchMode:config.launchMode,model:config.model,effort:config.effort},input.rootPath);
  if(config.wslLinuxPath!==plan.linuxPath)throw new SwarmSpawnError('The WSL mission folder differs from its reviewed mapped folder.',false,false);
  if(!config.mailToken||config.mailToken.length<16)throw new SwarmSpawnError('WSL Swarm requires the existing signed mailbox identity before creating a launch.',false,false);
  input.signal?.throwIfAborted();
  await input.onHookCapability?.({cooperative:false,reason:'WSL uses exact scoped mail helpers. Windows hooks, resident prompt injection, automatic handoff, Linux history and child-process verification are unavailable.'});
  const templates:Record<string,string>={'sp-mail.cjs':mailScript(),'sp-mail':shWrapper('sp-mail'),'sp-mail.cmd':cmdWrapper('sp-mail'),'sp-swarm.cjs':swarmScript(),'sp-swarm':shWrapper('sp-swarm'),'sp-swarm.cmd':cmdWrapper('sp-swarm'),'sp-notify.cjs':notifyScript()};
  const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
  const helper=await api.wslHelperSnapshot(input.rootPath,input.workspaceId,input.scopeId);
  for(const [name,body]of Object.entries(templates))if(helper.hashes[name]!==await digest(body))throw new SwarmSpawnError('The scoped WSL helpers differ from this app build. Recreate the Swarm helpers through its normal app workflow.',false,false);
  const file=await writePromptFile(input.rootPath,input.scopeId,config.label,input.prompt);
  const promptFile={path:file.promptFilePath,sha256:await digest(input.prompt)};
  const envelope=await prepareWslSwarmLaunch({plan,config:choices,root:input.rootPath,scopeId:input.scopeId,workspaceId:input.workspaceId,promptFile,helpersRevision:helper.helpersRevision});
  const owner='swarm:'+input.workspaceId,historyKey=input.historyKey??crypto.randomUUID();
  const env={...envelope.env,SWARM_AGENT_NAME:config.label,SPALESTUDIO_SWARM_SCOPE_ID:input.scopeId,SPALESTUDIO_FAST_SHELL:'1',
    ...(config.mailToken?{SWARM_AGENT_TOKEN:config.mailToken}:{}),...(config.resourceNonce?{SPALE_RESOURCE_NONCE:config.resourceNonce}:{})};
  const nativePayload=freezeQueuedLaunch({cwd:plan.path,name:config.label,cliId:config.agentType,launch:envelope.launch,wslLaunch:envelope.wslLaunch,
    reviewedSwarm:envelope.reviewedSwarm as TerminalCreateOptions['reviewedSwarm'],env,background:true,historyKey,requireExistingCwd:true,
    resourceProvider:config.agentType,resourceOwner:owner,resourceProfile:{executable:envelope.launch.file,args:[],cwd:plan.path},internalLaunchWitness:{grant:null,args:[]}});
  const launchWitness=Object.freeze({terminal:nativePayload,swarm:Object.freeze({version:1,scopeId:input.scopeId,rootPath:plan.path,label:config.label,provider:config.agentType,autoApprove:false,launchMode:'normal',...(config.model?{model:config.model}:{}),...(config.effort?{effort:config.effort}:{}),promptFile:Object.freeze(promptFile)})});
  const request={id:'wsl-swarm:'+crypto.randomUUID(),owner,provider:config.agentType,priority:input.interactive||config.role==='coordinator'?'interactive' as const:'swarm' as const,profile:nativePayload.resourceProfile,launchWitness};
  const ticket=await awaitResourceAdmission(request,input.signal,input.onQueued);
  let session:Awaited<ReturnType<typeof createTerminalSession>>|undefined;
  let observation:ReturnType<typeof observeWslStart>|undefined;
  const retire=()=>{if(session)useTerminalStore.getState().removeSession(session.id);};
  try{
    input.signal?.throwIfAborted();
    session=await createTerminalSession({name:config.label,cwd:input.rootPath,cliId:config.agentType,signal:input.signal,ownerWorkspaceId:input.workspaceId,resourceTicket:ticket,nativePayload,reviewedAutomation:true},true);
    input.signal?.addEventListener('abort',retire,{once:true});input.signal?.throwIfAborted();
    input.onSessionCreated?.({sessionId:session.id,pid:session.pid,shell:session.shell,cwd:session.cwd,historyKey:session.historyKey,archiveId:session.archiveId});
    observation=observeWslStart(session.id,input.signal);const verification=observation.verification;
    await startWithResourceAdmission(session.id,120,40,{request,ticket,signal:input.signal,onQueued:input.onQueued});
    observation.accepted();
    input.signal?.throwIfAborted();
    const pid=await pidOnceStarted(session.id);
    void verification.then(outcome=>{if(!input.signal?.aborted)input.onVerified?.(outcome);});
    return {sessionId:session.id,historyKey:session.historyKey,archiveId:session.archiveId,pid,shell:session.shell,cwd:input.rootPath,command:JSON.stringify(envelope.publicReview),verification};
  }catch(error){observation?.failed(String((error as Error)?.message??error));retire();await cancelResourceRequests({id:request.id}).catch(()=>{});throw new SwarmSpawnError(String((error as Error)?.message??error),isTrustRefusal(error),false);}
  finally{input.signal?.removeEventListener('abort',retire);}
}

export async function spawnSwarmAgent(input: SpawnInput): Promise<SpawnResult> {
  const lt = startLaunchTimer();
  const label = input.config.label;
  launchLog(label, 0, `start ${input.config.agentType}${input.resume ? ' (resume)' : ''}`);
  try {
    const result = await spawnSwarmAgentMeasured(input, lt);
    launchLog(label, lt.totalMs, `terminal ${result.sessionId} ready, waiting for the CLI to answer`);
    void result.verification.then(o => launchLog(label, lt.totalMs, o.kind === 'failed' ? `CLI gave no answer: ${o.reason}` : `CLI answered (${o.kind})`), () => {});
    return { ...result, launchTimer: lt };
  }
  catch (e) {
    lt.fail();
    launchLog(label, lt.totalMs, `failed at ${LAUNCH_PHASES[lt.failedPhase] ?? 'start'}: ${(e as Error)?.message ?? String(e)}`);
    throw carryLaunch(e, { timer: lt });
  }
}

async function spawnSwarmAgentMeasured(input: SpawnInput, lt: LaunchTimer): Promise<SpawnResult> {
  input = { ...input, config: JSON.parse(JSON.stringify(input.config)), resume: input.resume ? { ...input.resume } : undefined };
  input.signal?.throwIfAborted();
  await loadSwarmPermissions();
  const { rootPath, scopeId } = input;
  const config = Object.freeze(JSON.parse(JSON.stringify(input.reviewedAutomation
    ? { ...input.config, autoApprove: false, launchMode: 'normal', approvalMode: undefined }
    : effectiveSwarmMode(input.config))) as SwarmAgentConfig);
  const cli = AGENT_CLI_BY_ID[config.agentType];
  if (!cli) throw new SwarmSpawnError(`Unknown agent CLI: ${config.agentType}`);
  lt.env.cliKind = enumIndex(CLI_KINDS, config.agentType); lt.env.resume = input.resume ? 1 : 0;
  if(config.wslPlanId)return spawnReviewedWsl(input,config);
  const paths = swarmPaths(rootPath, scopeId);
  let continuation: Awaited<ReturnType<typeof resolveSwarmHistory>> | undefined;
  let freshReason: string | undefined;
  const unverifiable = 'its saved conversation could not be verified for continuation';
  let lineage: TerminalContinuation | undefined;
  const readLineage = async (key: string, archive?: string) => {
    const read = await window.spalestudio.terminalContinuation(key, archive);
    lineage = read;
    return read;
  };
  try {
    if (input.historyKey) continuation = await resolveSwarmHistory({ historyKey: input.historyKey,
      archiveId: input.historyArchiveId, provider: config.agentType,
      canResume: cli.resumeStrategy === 'native-id' && !!cli.resumeTemplate,
      knownNativeSessionId: input.knownNativeSessionId }, readLineage);
  } catch (error) {
    if (!input.freshWhenUnverifiable) throw new SwarmSpawnError(String(error), false, false);
    swarmDebug('resume-fresh', { label: config.label, reason: String(error) }, input.workspaceId);
    freshReason = unverifiable;
    continuation = undefined;
  }
  input.signal?.throwIfAborted();
  let resume = continuation?.nativeId ? { ...input.resume, nativeId: continuation.nativeId }
    : (!input.historyKey && input.resume?.nativeId ? input.resume : undefined);
  if (input.requireVerifiedResume && (!continuation?.nativeId || continuation.history.historyBindingValid === false)) {
    if (!input.freshWhenUnverifiable) throw new SwarmSpawnError('The saved conversation could not be verified. Its history and your draft were kept.', false, false);
    freshReason ??= unverifiable;
    resume = undefined;
  } else if (input.resume && !resume && continuation && continuation.history.archiveIds.length > 0) {
    freshReason ??= 'its saved conversation could not be resumed by the CLI';
  }
  if (freshReason) resume = undefined;
  const prompt = freshReason ? (input.freshPrompt ?? input.prompt) : input.prompt;
  const history = continuation?.history ?? (freshReason ? lineage : undefined);
  const cwd = history?.cwd || rootPath;
  const resolution = await installedCliResolution(config.agentType, progress => {
    if (!input.signal?.aborted) input.onPreparationProgress?.(progress);
  }, input.reviewedAutomation);
  const resourceProfile = resolution ? buildResourceProfile(config.agentType, resolution, cwd,
    JSON.stringify({model:config.model ?? '',effort:config.effort ?? '',serviceTier:config.serviceTier ?? '',launchMode:config.launchMode,autoApprove:config.autoApprove,approvalMode:config.approvalMode ?? ''})) : undefined;
  lt.env.cliSource = resolution ? enumIndex(CLI_SOURCES, resolution.source ?? 'other') : 0;
  launchLog(config.label, lt.totalMs, resolution ? `cli ${resolution.resolvedFrom || resolution.file}${resolution.source ? ' via ' + resolution.source : ''}${resolution.version ? ' v' + resolution.version : ''}` : 'cli not resolved natively; the shell will look it up');
  input.signal?.throwIfAborted();
  lt.to('hooks');
  let capability: { cooperative: boolean; reason?: string };
  try {
    capability = input.reviewedAutomation
      ? { cooperative:false, reason:'Reviewed automation does not install persistent completion hooks. Automatic handoff is unavailable unless separately enabled in the app.' }
      : await window.spalestudio.swarmHooksEnsure?.(config.agentType)
      ?? { cooperative:false, reason:'The authenticated completion bridge is unavailable. Automatic handoff is disabled for this worker.' };
  } catch (error) {
    capability = { cooperative:false, reason:'Automatic handoff is unavailable: '+String(error) };
  }
  const hookAnswer = capability as { updated?: unknown; part?: unknown; after?: unknown };
  if (typeof hookAnswer.updated === 'boolean') {
    const updated = hookAnswer.updated, part = Number(hookAnswer.part) || 0, after = typeof hookAnswer.after === 'string' ? hookAnswer.after : undefined;
    void Promise.all([import('../../stores/diagnostic-report-store'), import('../cli-report-code'), import('../addons/service')]).then(([{ recordDiagnostic }, { cliReportCode }, { hookStateCode }]) =>
      recordDiagnostic('app-error', { schema: 1, component: 'application', operation: 'load-hooks', errorType: 'Error', errorCode: 'hooks-auto-update', stack: [],
        facts: { hooksCli: cliReportCode(config.agentType), hooksResult: updated ? 1 : 2, hooksPart: part, hooksAfter: hookStateCode(after), hooksNode: 1, hooksWhere: 2 } })).catch(() => {});
  }
  input.signal?.throwIfAborted();
  await input.onHookCapability?.(capability);
  input.signal?.throwIfAborted();

  lt.to('shell');
  const owner = 'swarm:' + input.workspaceId;
  const configuredShell = useSettingsStore.getState().settings.terminal.defaultShell?.trim();
  const shells = await window.spalestudio.terminalDetectShells();
  const shellKey = (value: string) => value.replaceAll('\\', '/').toLowerCase();
  const selectedShell = configuredShell
    ? shells.find(s => shellKey(s.path) === shellKey(configuredShell) || s.id === configuredShell
      || (!/[\\/]/.test(configuredShell) && shellKey(s.path).endsWith('/' + shellKey(configuredShell))))
    : shells.find(s => s.isDefault) ?? shells[0];
  if (!selectedShell) throw new SwarmSpawnError('The configured shell is unavailable. Select an installed shell before launching this agent.', false, false);
  const shellType = detectShellType(selectedShell.path);
  lt.env.shellKind = launchShellKind(shellType);
  launchLog(config.label, lt.totalMs, `shell ${selectedShell.path} (${shellType})`);
  if(input.reviewedAutomation&&shellType==='wsl')throw new SwarmSpawnError('Request an explicitly approved wsl_provider_plan and select its wslPlanId before launching through WSL.',false,false);
  const witnessedLaunch = shellType !== 'wsl';
  const historyKey = history?.historyKey ?? input.historyKey ?? crypto.randomUUID();
  lt.to('caps');
  if (config.model || config.effort || config.agentType === 'claude') {
    await useCliCapsStore.getState().ensureLoaded(config.agentType, 12_000, { final: !!config.effort });
  }
  input.signal?.throwIfAborted();
  const env = agentEnv(config, paths.bin, scopeId);
  const executablePath = witnessedLaunch ? resolution?.resolvedFrom : undefined;
  const managedUpdates = witnessedLaunch && resolution?.managedUpdates === true;
  lt.env.managedUpdates = managedUpdates ? 1 : 0;
  const cliVersion = witnessedLaunch ? resolution?.version : undefined;
  const cut = executablePath ? Math.max(executablePath.lastIndexOf('\\'), executablePath.lastIndexOf('/')) : -1;
  const cliDir = cut > 0 ? executablePath!.slice(0, /^[A-Za-z]:$/.test(executablePath!.slice(0, cut)) ? cut + 1 : cut) : undefined;
  lt.to('witness');
  if (witnessedLaunch && !input.reviewedAutomation && !window.spalestudio.automationInternalLaunchWitness) {
    throw new SwarmSpawnError('This shell cannot review the complete Swarm launch. Rebuild and restart before launching.', false, false);
  }
  const internalLaunchWitness = witnessedLaunch
    ? input.reviewedAutomation ? {grant:null,args:[]} : await window.spalestudio.automationInternalLaunchWitness!(historyKey, config.agentType, cwd) : undefined;
  input.signal?.throwIfAborted();
  let promptFile: { path: string; sha256: string } | undefined;
  let built: BuiltCommand;
  if (resume) {
    const command = buildResumeCommand({ agentType: config.agentType, nativeId: resume.nativeId, autoApprove: config.autoApprove,
      launchMode: config.launchMode, approvalMode: config.approvalMode, shell: shellType, choices: choicesFor(config), executablePath, managedUpdates, cliVersion,
      binDir: paths.bin, automationArgs: internalLaunchWitness?.args ?? [] });
    if (!command) throw new SwarmSpawnError(`${cli.name} cannot resume a saved conversation`);
    built = { type: 'single', command };
  } else {
    let promptFilePath: string | undefined;
    let promptRelPath: string | undefined;
    try {
      const file = await writePromptFile(rootPath, scopeId, config.label, prompt);
      promptFilePath = file.promptFilePath; promptRelPath = file.promptRelPath;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt));
      promptFile = { path: promptFilePath, sha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
    } catch (error) { console.warn(`[swarm] Failed to write prompt file for ${config.label}, falling back to inline:`, error); }
    built = buildAgentCommand({ agentType: config.agentType, prompt, shell: shellType, autoApprove: config.autoApprove,
      launchMode: config.launchMode, approvalMode: config.approvalMode, promptFilePath, promptRelPath, choices: choicesFor(config), executablePath,
      managedUpdates, cliVersion, binDir: paths.bin, automationArgs: internalLaunchWitness?.args ?? [] });
  }
  const command = (witnessedLaunch ? '' : envPreamble(env, paths.bin, shellType, cliDir ? [cliDir] : []))
    + (built.type === 'single' ? built.command : built.launchCommand);
  const nativePayload: TerminalCreateOptions = freezeQueuedLaunch({ cwd, name: config.label, cliId: config.agentType,
    shell: selectedShell.path, ...(selectedShell.distro ? { shellArgs: ['-d', selectedShell.distro] } : {}), background: true,
    historyKey, historyArchiveId: history?.latestArchiveId ?? (freshReason ? input.historyArchiveId : undefined),
    resumeNativeSessionId: supportsNativeHistoryVerification(config.agentType) ? resume?.nativeId ?? undefined : undefined,
    requireExistingCwd: !!history?.archiveIds.length, resourceProvider: config.agentType, resourceOwner: owner, resourceProfile,
    ...(witnessedLaunch ? { env: { ...env, ...accountEnv(config) }, extraPath: [paths.bin, ...(cliDir ? [cliDir] : [])], internalLaunchWitness } : {}),
  });
  const launchWitness = witnessedLaunch ? Object.freeze({ terminal: nativePayload, shellCommand: command,
    swarm: Object.freeze({ version: 1, scopeId, rootPath, label: config.label, provider: config.agentType,
      autoApprove: config.autoApprove, launchMode: config.launchMode, model: config.model, effort: config.effort,
      serviceTier: config.serviceTier, ...(promptFile ? { promptFile: Object.freeze(promptFile) } : {}) }) }) : undefined;
  input.signal?.throwIfAborted();
  const requestId = 'swarm-launch:' + (config.resourceNonce ?? crypto.randomUUID()) + ':' + crypto.randomUUID();
  const priority = input.interactive || config.role === 'coordinator' ? ('interactive' as const) : ('swarm' as const);
  const request = {id:requestId,owner,provider:config.agentType,priority,profile:resourceProfile,...(launchWitness ? {launchWitness} : {})};
  let ticket;
  const onQueued = (reason: string) => { lt.round(); launchLog(config.label, lt.totalMs, `queued: ${reason}`); input.onQueued?.(reason); };
  lt.to('admission');
  try {
    ticket = await awaitResourceAdmission(request,input.signal,onQueued);
  } catch (e) {
    reportSwarmRefusal((e as Error)?.message || String(e), config.label, resourceProfile, nativePayload.extraPath);
    throw e;
  }
  lt.to('create');
  let session;
  let freshLine = false;
  let catchUpUndelivered = false;
  try {
    input.signal?.throwIfAborted();
    const onLineage = { cwd, name: config.label, cliId: config.agentType, signal: input.signal, ownerWorkspaceId: input.workspaceId,
      historyKey: history?.historyKey ?? input.historyKey, historyArchiveId: history?.latestArchiveId ?? (freshReason ? input.historyArchiveId : undefined),
      resumeNativeSessionId: supportsNativeHistoryVerification(config.agentType) ? resume?.nativeId ?? undefined : undefined,
      historyArchiveIds: history?.archiveIds, requireExistingCwd: !!history?.archiveIds.length,
      resourceTicket:ticket,resourceProvider:config.agentType,resourceOwner:owner,resourceProfile };
    try {
      session = await createTerminalSession({ ...onLineage, reviewedAutomation: input.reviewedAutomation,
        ...(witnessedLaunch ? { nativePayload } : { env: accountEnv(config), shell: selectedShell.path, shellArgs: nativePayload.shellArgs }) }, true);
    } catch (e) {
      const reason = (e as Error)?.message || String(e);
      if (witnessedLaunch || !freshReason || !input.historyKey || !/Terminal history (changed|has reached)/.test(reason)) throw e;
      swarmDebug('resume-fresh-line', { label: config.label, reason }, input.workspaceId);
      freshReason += ', and its old history line could not be continued (' + reason.replace(/;.*$/, '') + '), so it starts on a new one; the earlier archives stay under the old key';
      freshLine = true;
      session = await createTerminalSession({ ...onLineage, cwd: rootPath, historyKey: undefined, historyArchiveId: undefined, historyArchiveIds: undefined, requireExistingCwd: false }, true);
    }
    session.workspaceId = input.workspaceId;
  } catch (e) {
    await cancelResourceRequests({id:requestId}).catch(()=>{});
    const reason = (e as Error)?.message || String(e);
    reportSwarmRefusal(reason, config.label, resourceProfile, nativePayload.extraPath);
    if (reason.includes('RESOURCE_DEFERRED:')) {
      throw new SwarmSpawnError('RESOURCE_QUEUED:'+reason.slice(reason.indexOf('RESOURCE_DEFERRED:')+'RESOURCE_DEFERRED:'.length).trim(),false,true);
    }
    throw new SwarmSpawnError(reason, isTrustRefusal(e), !witnessedLaunch);
  }
  let stopWatchdog: (() => void) | undefined;
  let retired = false;
  const cancelSession = () => {
    if (retired) return;
    retired = true;
    stopWatchdog?.();
    useTerminalStore.getState().removeSession(session.id);
  };
  input.signal?.addEventListener('abort', cancelSession, { once: true });
  const checkCancelled = () => {
    if (input.signal?.aborted) { cancelSession(); input.signal.throwIfAborted(); }
  };
  try {
    checkCancelled();
    input.onSessionCreated?.({ nativeSessionId: continuation?.nativeId, sessionId: session.id, pid: session.pid, shell: session.shell, cwd: session.cwd || rootPath, historyKey: session.historyKey, archiveId: session.archiveId });
    lt.to('start');
    await startWithResourceAdmission(session.id,120,40,{request,ticket,signal:input.signal,onQueued});
    checkCancelled();
    const pid = session.pid ?? await pidOnceStarted(session.id);
    checkCancelled();
    if (shellType === 'wsl') {
      await input.onHookCapability?.({cooperative:false,reason:'The Windows hook adapter does not establish completion inside WSL. Automatic handoff is unavailable for this worker.'});
    }
    checkCancelled();
    if (config.agentType === 'cline' && !input.reviewedAutomation) {
      try {
        const hub = await window.spalestudio.clineHubEnsure?.(rootPath);
        if (hub) {
          if (!hub.running && hub.error?.includes('RESOURCE_DEFERRED')) throw new Error(hub.error);
          swarmDebug('cline-hub', hub);
          if (!hub.running) console.warn(`[swarm] ${config.label}: Cline hub is not ready${hub.error ? `: ${hub.error}` : ''}; the CLI will attempt its own connection`);
        }
      } catch (e) {
        if(String(e).includes('RESOURCE_DEFERRED')) {
          cancelSession();
          throw new SwarmSpawnError('RESOURCE_QUEUED:Waiting for safe Cline hub capacity',false,true);
        }
        swarmDebug('cline-hub', { error: String(e) });
      }
    }
    checkCancelled();
    await waitForPromptReady(session.id);
    checkCancelled();
    if (!witnessedLaunch) stopWatchdog = watchdog(session.id, pid, command, config.label);
    const verification = verifyLaunch(session.id, pid, command.length, input.signal).then(withMemoryHint);
    lt.to('start-check');
    const start = await window.spalestudio.terminalCheckAgentStart(session.id);
    if (!start.ok) {
      cancelSession();
      throw new SwarmSpawnError('RESOURCE_QUEUED:' + (start.reason ?? 'Waiting for safe system capacity'),false,true);
    }
    checkCancelled();
    lt.to('queued-launch');
    launchLog(config.label, lt.totalMs, `typing the ${built.type} command into ${session.id}`);
    if (witnessedLaunch) {
      try {
        if (await window.spalestudio.terminalQueuedLaunch(session.id) !== true) throw new Error('The native launch queue did not acknowledge the command.');
      } catch (error) {
        reportSwarmRefusal(String((error as Error)?.message ?? error), config.label, resourceProfile, nativePayload.extraPath);
        throw new SwarmSpawnError('The reviewed launch could not be confirmed; it will not be replayed automatically. ' + String(error), false, false);
      }
    } else writeTerminal(session.id, command + EOL);
    lt.to('verify');
    void verification.then(o => (o.kind === 'failed' ? lt.fail() : lt.end()), () => lt.fail());
    void verification.then((o) => { stopWatchdog?.(); if (!input.signal?.aborted) input.onVerified?.(o); });

    if (built.type === 'two-step' || resume?.catchUpNudge) {
      const outcome = await verification;
      checkCancelled();
      if (outcome.kind === 'failed') throw new SwarmSpawnError(outcome.reason, false, outcome.retryable !== false);
    }

    if (built.type === 'two-step') {
      const cli = AGENT_CLI_BY_ID[config.agentType];
      const readyMarkers = cli?.readyMarkers;
      await waitForAgentScreen(session.id, { capMs: readyMarkers ? (cli?.spawnGraceMs ?? 15_000) : undefined, readyMarkers });
      checkCancelled();
      if (await pasteInstruction(session.id, pid, built.followUpText) !== 'written') throw new SwarmSpawnError('CLI stopped before receiving its initial mission', false, false);
      if (readyMarkers) {
        await sleep(6000);
        checkCancelled();
        const lines = recentTerminalLines(session.id).slice(-12).join('\n');
        const probe = built.followUpText.replace(/\s+/g, ' ').trim().slice(0, 24);
        const echoed = probe.length > 0 && lines.replace(/\s+/g, ' ').includes(probe);
        const stillReady = readyMarkers.some((m) => lines.includes(m));
        if (!echoed && stillReady) {
          console.warn(`[swarm] ${config.label}: the brief was not taken by the CLI's screen; typing it again`);
          if (await pasteInstruction(session.id, pid, built.followUpText) !== 'written') throw new SwarmSpawnError('CLI stopped before receiving its initial mission', false, false);
        }
      }
    } else if (resume?.catchUpNudge) {
      await waitForAgentScreen(session.id);
      await sleep(2500);
      checkCancelled();
      if (await pasteInstruction(session.id, pid, resume.catchUpNudge) !== 'written') {
        if (await fsx.processHasChildren(pid) !== true) throw new SwarmSpawnError('CLI stopped before receiving its resume instruction', false, false);
        catchUpUndelivered = true;
      }
    }

    return { nativeSessionId: continuation?.nativeId, freshReason, freshLine: freshLine || undefined, catchUpUndelivered: catchUpUndelivered || undefined, sessionId: session.id, historyKey: session.historyKey, archiveId: session.archiveId, pid, shell: session.shell, cwd: session.cwd || rootPath, command, verification };
  } catch (e) {
    cancelSession();
    throw e;
  } finally {
    input.signal?.removeEventListener('abort', cancelSession);
  }
}

export async function spawnSwarmAgentWithRetry(input: SpawnInput & { awaitVerification?: boolean }): Promise<SpawnResult & { attempts: number; launchAllMs: number; launchRequeues: number }> {
  let last: unknown;
  const began = performance.now();
  let requeues = 0;
  const carry = (e: unknown, attempts: number) => carryLaunch(e, { attempts, allMs: performance.now() - began, requeues });
  for (let attempt = 0; attempt < SPAWN_ATTEMPTS; attempt++) {
    try {
      const r = await spawnSwarmAgent(input);
      if (input.awaitVerification) {
        const o = await r.verification;
        if (o.kind === 'failed') {
          useTerminalStore.getState().removeSession(r.sessionId);
          throw carryLaunch(new SwarmSpawnError(o.reason, false, o.retryable !== false), { timer: r.launchTimer });
        }
      }
      return { ...r, attempts: attempt + 1, launchAllMs: performance.now() - began, launchRequeues: requeues };
    } catch (e) {
      if (input.signal?.aborted) throw e;
      if (e instanceof SwarmSpawnError && e.message.startsWith('RESOURCE_QUEUED:')) {
        requeues++;
        input.onQueued?.(e.message.slice('RESOURCE_QUEUED:'.length));
        attempt -= 1;
        await sleep(1000);
        continue;
      }
      last = e;
      if (e instanceof SwarmSpawnError && (e.trust || !e.retryable)) throw carry(e, attempt + 1);
      console.warn(`[swarm] Spawn attempt ${attempt + 1}/${SPAWN_ATTEMPTS} failed for ${input.config.label}: ${(e as Error)?.message ?? e}`);
      if (attempt < SPAWN_ATTEMPTS - 1) await sleep(SPAWN_BACKOFF_MS * 2 ** attempt);
    }
  }
  throw carry(carryLaunch(new SwarmSpawnError(`Gave up after ${SPAWN_ATTEMPTS} tries: ${(last as Error)?.message ?? String(last)}`), { timer: launchCarried(last)?.timer }), SPAWN_ATTEMPTS);
}

export async function pasteInstruction(sessionId: string, pid: number | undefined, text: string,
  options?: { signal?: AbortSignal; canWrite?: () => boolean; canPaste?: () => boolean; onQueued?: (reason: string) => void; operatorPrefix?: string; intent?: TerminalExecutionIntent; lease?: string }): Promise<'written' | 'skipped' | 'unknown'> {
  const allowed = () => !options?.signal?.aborted && (options?.canWrite?.() ?? true);
  if (!allowed()) return 'skipped';
  let submitAttempted = false;
  const alive = await fsx.processHasChildren(pid);
  if (alive !== true) return 'skipped';
  const intent=options?.intent??createTerminalExecutionIntent('paste',text,options?.operatorPrefix);
  if(intent.kind!=='paste'||intent.text!==text||intent.operatorPrefix!==options?.operatorPrefix)throw new Error('Resident instruction changed after admission.');
  try {
    const lease=options?.lease??await awaitTerminalExecutionIntent(sessionId,intent,options?.signal,options?.onQueued,allowed);
    if (!allowed() || sessionHasOpenPrompt(sessionId) || await fsx.processHasChildren(pid) !== true) return 'skipped';
    if (!allowed() || sessionHasOpenPrompt(sessionId)) return 'skipped';
    if (options?.canPaste && !options.canPaste()) return 'skipped';
    if (await window.spalestudio.terminalExecutionPaste(sessionId,lease) !== true) return 'skipped';
    await sleep(text.length >= 1024 ? 2000 : 500);
    if (!allowed() || sessionHasOpenPrompt(sessionId)) return 'skipped';
    if (await fsx.processHasChildren(pid) !== true) return 'skipped';
    if (!allowed() || sessionHasOpenPrompt(sessionId)) return 'skipped';
    if (typeof window.spalestudio.terminalExecutionSubmit !== 'function') return 'skipped';
    submitAttempted = true;
    if (await window.spalestudio.terminalExecutionSubmit(sessionId,lease) !== true) return 'skipped';
    emitTerminalInput(sessionId, text + '\r');
    return 'written';
  } catch (error) {
    if (!options?.signal?.aborted) console.warn('[swarm] instruction was kept out of the terminal:', error);
    return submitAttempted ? 'unknown' : 'skipped';
  } finally {await cancelTerminalExecutionIntent(sessionId,intent).catch(()=>{});}
}

export async function stopSwarmAgent(sessionId: string, pid: number | undefined, mode: 'graceful' | 'hard', stillSafe?:()=>boolean,
  report?: (outcome: TerminalStopReport) => void): Promise<boolean> {
  if(stillSafe && !stillSafe()) return false;
  if (mode === 'graceful') {
    try { writeTerminal(sessionId, '\x03'); } catch { }
    await sleep(2000);
    if(stillSafe && !stillSafe()) return false;
    if ((await fsx.processHasChildren(pid)) !== false) {
      if(stillSafe && !stillSafe()) return false;
      try { writeTerminal(sessionId, '\x03'); } catch { }
      await sleep(2000);
    }
  }
  if(stillSafe && !stillSafe()) return false;
  try {
    if (!report) { await window.spalestudio.terminalClose(sessionId); return true; }
    const outcome = await window.spalestudio.terminalClose(sessionId, { report: true });
    if (outcome && typeof outcome === 'object') report(outcome);
    return true;
  } catch { return false; }
}

export async function runWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}
