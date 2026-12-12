import { create } from 'zustand';
import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import { freeTerminalName } from './terminal-names';
import { RANDOM_AGENT_NAMES } from '../../shared/constants';
import { sshComputers } from '../stores/ssh-computers-store';
import { noteRemoteSeen, observeTerminalRemotes, terminalRemote } from '../stores/terminal-remote-store';
import type { SshTypedReach } from '../../shared/types';
import { isPasswordQuestion, isQuestion, lineInFolder, remoteCommandLine } from './ssh-computers';
import { remoteFromPrompt, type RemoteSeen } from './terminal-remote';
import { writeTerminal } from './terminal-input';
import { cliReportCode } from './cli-report-code';
import { forgetAgentScreen } from './agent-screen';
import { forgetRemoteLaunch, noteRemoteLaunch } from './agent-launch';

export interface SshLaunch {
  computerId: string;
  password: boolean;
  command: string | null;
  env?: Record<string, string>;
  fallback?: string;
  cliId?: string;
  /**
   * The terminal was opened again into an ssh the person had typed by hand, to a computer that is not saved
   * (`computerId` is empty): how that ssh got there. Its password question is answered with what they typed
   * before, when they chose to keep that; anything else it asks is theirs to answer.
   */
  typed?: SshTypedReach;
  /** The folder on the far side the command is run in. */
  folder?: string;
}

interface Pending extends SshLaunch {
  processId?: string;
  answered: boolean;
  at: number;
  patience: ReturnType<typeof setTimeout> | null;
  retries: number;
  asked?: boolean;
  prompt?: 1 | 2;
}

const UNKNOWN_PROMPT_MS = 2500;
const CONNECT_WINDOW_MS = 10 * 60_000;
const RETRY_MS = 1500;
const RETRIES = 4;


const pending = new Map<string, Pending>();

interface SshLaunchState {
  cliBySession: Record<string, string>;
}
export const useSshLaunchStore = create<SshLaunchState>(() => ({ cliBySession: {} }));

const remoteNamed = new Map<string, string>();
const withoutNumber = (name: string) => name.replace(/ \d+$/, '');
const savedComputerNamed = (name: string) => sshComputers().some((c) => withoutNumber(name) === c.name);
const ownName = (id: string, name: string) => {
  const ours = remoteNamed.get(id);
  return !name || /^Terminal( \d+)?$/.test(name) || savedComputerNamed(name) || (!!ours && withoutNumber(name) === withoutNumber(ours));
};
const renameTile = (id: string, wanted: string): void => {
  const terminals = useTerminalStore.getState();
  const session = terminals.sessions.find((s) => s.id === id);
  if (!session) return;
  const next = freeTerminalName(terminals.sessions, session, wanted);
  if (next === (session.name ?? '') || !terminals.renameSession(id, next)) return;
  remoteNamed.set(id, next);
  useDockStore.getState().updateTabName('dock_terminal_' + id, next);
  useDockStore.getState().updateTabName('dock_agent_' + id, next);
};

function setTileSsh(id: string, next: { computer: string; cli?: string } | undefined): void {
  const session = useTerminalStore.getState().sessions.find((s) => s.id === id);
  if (!session) return;
  if ((session.ssh?.computer ?? '') === (next?.computer ?? '') && (session.ssh?.cli ?? '') === (next?.cli ?? '')) return;
  useTerminalStore.setState((state) => ({ sessions: state.sessions.map((s) => (s.id === id ? { ...s, ssh: next } : s)) }));
}
const sameReach = (a: SshTypedReach | undefined, b: SshTypedReach | undefined) =>
  (['host', 'user', 'port', 'keyFile', 'jump', 'configFile', 'folder', 'cli'] as const).every((key) => (a?.[key] ?? '') === (b?.[key] ?? '')) && !a === !b;
function setTileTyped(id: string, next: SshTypedReach | undefined): void {
  const session = useTerminalStore.getState().sessions.find((s) => s.id === id);
  if (!session || sameReach(session.sshTyped, next)) return;
  useTerminalStore.setState((state) => ({ sessions: state.sessions.map((s) => (s.id === id ? { ...s, sshTyped: next } : s)) }));
}

/** How each terminal's own ssh got to its computer, as the native side read it from that ssh process, asked once. */
const reachOf = new Map<string, { processId: string; reach: SshTypedReach | null }>();
const word = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * Keeps on the tile how its hand-typed ssh got to a computer that is not saved, the folder its prompt showed last
 * and the agent running there: what the tile needs to come back into that ssh after a restart. The folder is the
 * one shown before the agent started, and an agent that is not where the ssh went (another ssh, su) is not kept.
 */
function keepTypedReach(id: string): void {
  const entry = terminalRemote(id);
  const known = reachOf.get(id);
  if (!entry || !known || known.processId !== entry.remote.processId || !known.reach) return;
  const session = useTerminalStore.getState().sessions.find((s) => s.id === id);
  if (!session || session.ssh?.computer) return;
  const cli = useSshLaunchStore.getState().cliBySession[id];
  const before = session.sshTyped;
  const folder = !cli && !entry.elsewhere ? entry.seen.folder ?? before?.folder : before?.folder;
  setTileTyped(id, { ...known.reach, ...(folder ? { folder } : {}), ...(cli && !entry.elsewhere ? { cli } : {}) });
}
function readTypedReach(id: string): void {
  const entry = terminalRemote(id);
  if (!entry) return;
  const known = reachOf.get(id);
  if (known?.processId === entry.remote.processId) { keepTypedReach(id); return; }
  const asked = { processId: entry.remote.processId, reach: null as SshTypedReach | null };
  reachOf.set(id, asked);
  void Promise.resolve(window.spalestudio.terminalSshReach?.(id)).then((reach) => {
    if (reachOf.get(id) !== asked || !reach || !word(reach.host)) return;
    const port = typeof reach.port === 'number' && reach.port > 0 ? reach.port : undefined;
    asked.reach = {
      host: word(reach.host)!, ...(word(reach.user) ? { user: word(reach.user) } : {}), ...(port ? { port } : {}),
      ...(word(reach.keyFile) ? { keyFile: word(reach.keyFile) } : {}), ...(word(reach.jump) ? { jump: word(reach.jump) } : {}),
      ...(word(reach.configFile) ? { configFile: word(reach.configFile) } : {}),
    };
    keepTypedReach(id);
  }).catch(() => { });
}

function savedComputerOf(id: string) {
  const remote = terminalRemote(id)?.remote;
  const host = (remote?.host ?? '').toLowerCase();
  return host ? sshComputers().find((c) => c.host.toLowerCase() === host && (!c.user || !remote?.user || c.user === remote.user)) : undefined;
}

export function noteRemoteAgent(id: string, cli: string): void {
  if (useSshLaunchStore.getState().cliBySession[id] !== cli) {
    useSshLaunchStore.setState((state) => ({ cliBySession: { ...state.cliBySession, [id]: cli } }));
  }
  const computer = useTerminalStore.getState().sessions.find((s) => s.id === id)?.ssh?.computer ?? savedComputerOf(id)?.id;
  if (computer) setTileSsh(id, { computer, cli });
  else keepTypedReach(id);
  const name = useTerminalStore.getState().sessions.find((s) => s.id === id)?.name?.trim() ?? '';
  const ours = remoteNamed.get(id);
  if (ours && name === ours && RANDOM_AGENT_NAMES.includes(withoutNumber(ours))) return;
  if (!ownName(id, name)) return;
  renameTile(id, RANDOM_AGENT_NAMES[Math.floor(Math.random() * RANDOM_AGENT_NAMES.length)]);
}

export function nameTileForRemote(id: string): void {
  const entry = terminalRemote(id);
  if (!entry) return;
  const { remote, seen } = entry;
  const saved = savedComputerOf(id);
  const agent = useSshLaunchStore.getState().cliBySession[id];
  setTileSsh(id, saved ? { computer: saved.id, ...(agent ? { cli: agent } : {}) } : undefined);
  if (saved) setTileTyped(id, undefined);
  else readTypedReach(id);
  if (agent) return;
  const label = saved?.name ?? seen.host ?? (seen.folder ? remote.host : undefined);
  if (!label) return;
  const name = useTerminalStore.getState().sessions.find((s) => s.id === id)?.name?.trim() ?? '';
  if (!ownName(id, name) || withoutNumber(name) === label) return;
  renameTile(id, label);
}

const BACK_HERE_MS = 1500;
const backHere = new Map<string, ReturnType<typeof setTimeout>>();

export function sshLaunchLostSight(id: string): void {
  remoteAgentEnded(id);
  const waiting = backHere.get(id);
  if (waiting) clearTimeout(waiting);
  backHere.set(id, setTimeout(() => {
    backHere.delete(id);
    if (terminalRemote(id)) return;
    forget(id);
    setTileSsh(id, undefined);
    setTileTyped(id, undefined);
    reachOf.delete(id);
    const name = useTerminalStore.getState().sessions.find((s) => s.id === id)?.name?.trim() ?? '';
    const ours = remoteNamed.get(id);
    if (ours && withoutNumber(name) === withoutNumber(ours) || (name && savedComputerNamed(name))) {
      renameTile(id, 'Terminal');
      remoteNamed.delete(id);
    }
  }, BACK_HERE_MS));
}

// The folder a launch line took its agent to, while that agent runs. No prompt shows it, and a prompt read just
// before the line was typed is noted after it: that one must not put the earlier folder back.
const wentTo = new Map<string, string>();

/** Notes what a prompt showed of where the terminal is; the folder an agent was just started in stays. */
export function notePromptSeen(id: string, processId: string, seen: RemoteSeen): void {
  const went = wentTo.get(id);
  noteRemoteSeen(id, processId, went ? { ...seen, folder: went } : seen);
}

export function remoteAgentEnded(id: string): void {
  wentTo.delete(id);
  forgetRemoteLaunch(id);
  const ssh = useTerminalStore.getState().sessions.find((s) => s.id === id)?.ssh;
  if (ssh?.cli) setTileSsh(id, { computer: ssh.computer });
  if (id in useSshLaunchStore.getState().cliBySession) {
    useSshLaunchStore.setState((state) => {
      const next = { ...state.cliBySession };
      delete next[id];
      return { cliBySession: next };
    });
  }
  keepTypedReach(id);
  // Last, once the tile no longer holds the agent: what its screen said was that agent's.
  forgetAgentScreen(id);
}

export function sshLaunchPending(id: string): boolean {
  return pending.has(id);
}

const forget = (id: string) => {
  const launch = pending.get(id);
  if (launch?.patience) clearTimeout(launch.patience);
  pending.delete(id);
};

export function expectSshLaunch(id: string, launch: SshLaunch): void {
  forget(id);
  pending.set(id, { ...launch, answered: false, at: Date.now(), patience: null, retries: RETRIES });
  // A hand-typed ssh has no saved computer: the tile keeps how to reach it, so it comes back again if the app
  // is closed before this sign-in is over.
  if (launch.typed) setTileTyped(id, launch.typed);
  else setTileSsh(id, { computer: launch.computerId, ...(launch.cliId ? { cli: launch.cliId } : {}) });
  if (launch.cliId && useSshLaunchStore.getState().cliBySession[id] !== launch.cliId) {
    useSshLaunchStore.setState((state) => ({ cliBySession: { ...state.cliBySession, [id]: launch.cliId! } }));
  }
}

export function sshLaunchEnded(id: string): void {
  forget(id);
  remoteAgentEnded(id);
}

function dropped(id: string, launch: Pending, reason: 1 | 2 | 3): void {
  sshLaunchEnded(id);
  if (!launch.command) return;
  const facts = {
    sshLaunchReason: reason,
    sshLaunchCli: launch.cliId ? cliReportCode(launch.cliId) : 99,
    sshLaunchSeconds: Math.min(86_400, Math.round((Date.now() - launch.at) / 1000)),
    sshLaunchAsked: launch.asked ? 1 : 0,
    sshLaunchAnswered: launch.answered ? 1 : 0,
    sshLaunchPrompt: launch.prompt ?? 0,
    sshLaunchSeen: launch.processId ? 1 : 0,
  };
  void import('../stores/diagnostic-report-store').then(({ recordDiagnostic }) => recordDiagnostic('app-error', {
    schema: 1, component: 'terminal', operation: 'unknown', errorType: 'Error', errorCode: 'ssh-agent-not-started', stack: [], facts,
  })).catch(() => { });
}

async function stillConnected(id: string, processId: string): Promise<boolean> {
  try {
    const snapshots = await window.spalestudio.terminalRuntimeStates?.();
    if (!Array.isArray(snapshots)) return false;
    observeTerminalRemotes(snapshots, useTerminalStore.getState().sessions.map((session) => session.id));
  } catch { return false; }
  return terminalRemote(id)?.remote.processId === processId;
}

const running = new Set<string>();

async function run(id: string, launch: Pending, prompt: string): Promise<void> {
  if (pending.get(id) !== launch || !launch.command || !launch.processId || running.has(id)) return;
  running.add(id);
  try {
    if (!(await stillConnected(id, launch.processId))) {
      if (pending.get(id) !== launch) return;
      if (launch.retries-- > 0) launch.patience = setTimeout(() => { launch.patience = null; void run(id, launch, prompt); }, RETRY_MS);
      else dropped(id, launch, 3);
      return;
    }
    if (pending.get(id) !== launch) return;
    pending.delete(id);
    writeTerminal(id, `${lineInFolder(remoteCommandLine(launch.command, launch.env, prompt, launch.fallback), launch.folder, prompt)}\r`);
    // No prompt will show the folder that line went to: the agent draws over it.
    const entry = launch.folder ? terminalRemote(id) : undefined;
    if (entry && launch.folder) {
      wentTo.set(id, launch.folder);
      noteRemoteSeen(id, entry.remote.processId, { folder: launch.folder });
    }
    if (launch.cliId) { noteRemoteAgent(id, launch.cliId); noteRemoteLaunch(id, launch.cliId, launch.command); }
  } finally { running.delete(id); }
}

export function sshLaunchSettled(id: string, line: string): void {
  const launch = pending.get(id);
  const remote = terminalRemote(id)?.remote;
  if (!launch || !remote) return;
  if (!launch.processId && Date.now() - launch.at > CONNECT_WINDOW_MS) { sshLaunchEnded(id); return; }
  launch.processId ??= remote.processId;
  if (launch.processId !== remote.processId) { sshLaunchEnded(id); return; }
  const text = line.trim();
  if (!text) return;
  if (launch.patience) { clearTimeout(launch.patience); launch.patience = null; }
  if (isPasswordQuestion(text)) {
    launch.asked = true;
    if (launch.password && !launch.answered) {
      launch.answered = true;
      void (launch.typed ? window.spalestudio.terminalSshTyped?.(id) : window.spalestudio.terminalSshPassword?.(id, launch.computerId))?.catch(() => { });
    }
    return;
  }
  if (isQuestion(text)) { launch.asked = true; return; }
  if (!launch.command) { pending.delete(id); return; }
  if (remoteFromPrompt(text)) { launch.prompt = 1; void run(id, launch, text); return; }
  launch.patience = setTimeout(() => { launch.patience = null; launch.prompt = 2; void run(id, launch, text); }, UNKNOWN_PROMPT_MS);
}
