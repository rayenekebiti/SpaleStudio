import { HOOK_ADDONS, type HookAddonSnapshot } from '../../../shared/addons';
import type { TerminalSession } from '../../../shared/types';
import { plainInk } from '../../lib/swarm/activity-text';
import { mayCompleteSwarm } from '../../lib/swarm/lifecycle';
import { ownsSwarmTerminal } from '../../lib/swarm/session-continuity';
import { OPERATOR_LABEL, SYSTEM_LABEL, type SwarmRecord } from '../../lib/swarm/types';
import { agoWords, plainLabel } from './cadence';
import { RESULT_MAX, runWords, type RunEnd, type RunLine, type RunRecord, type RunReport, type RunSignal } from './run-log';


export const QUIET_AFTER_MS = 30 * 60_000;

export const OPEN_TURN_MS = 6 * 60 * 60_000;

export const UNCHECKED_MAX = 3;

export const UNCHECKED_WORDS = `${UNCHECKED_MAX} runs with no finish signal are waiting for you. Mark one reviewed or close its terminal.`;

const ID_MAX = 256;

const INTERRUPTED = 'The turn was interrupted.';
const FAILED = 'The agent reported that this turn stopped before completing.';
const ENDED = 'The CLI ended before it reported a finished turn.';
const SWARM_STOPPED = 'The swarm was stopped before it finished.';

const OPENCODE_TEXT_MAX = 4096;

const ASKED_COMPARED = 200;

const ENDS_ONLY = new Set(['cursor', 'antigravity']);

export function cliSignal(cli: string, snapshot: HookAddonSnapshot | null): RunSignal {
  if (!HOOK_ADDONS.some((row) => row.id === cli)) return 'none';
  if (!snapshot?.available) return 'hook';
  const row = snapshot.providers.find((p) => p.id === cli);
  const connected = !!row && snapshot.nodeAvailable && snapshot.listener.listening
    && (row.configuration === 'current' || row.configuration === 'outdated');
  return connected ? 'hook' : 'off';
}

export function signalNote(signal: RunSignal, cliName: string): string | null {
  if (signal === 'none') return `${cliName} does not report when it finishes, so its result stays in its terminal.`;
  if (signal === 'off') return `The ${cliName} hook is off, so its result stays in its terminal. Turn it on in Addons.`;
  return null;
}

export function hearingOrder<T extends Pick<RunRecord, 'atMs' | 'reviewedAtMs'>>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => Number(!!a.reviewedAtMs) - Number(!!b.reviewedAtMs) || a.atMs - b.atMs);
}


export interface TurnResponse { turn: string; text: string; cut?: boolean }

export interface HookVerdict {
  pin?: string;
  turnAtMs?: number;
  response?: TurnResponse;
  end?: RunEnd;
}

const words = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text : null;
};

const shortId = (value: unknown): string => {
  if (typeof value !== 'string' || value.length > ID_MAX || /[\x00-\x1f\x7f]/.test(value)) return '';
  return value.trim();
};

const clippedOnTheWay = (value: unknown, provider: string): boolean => (
  typeof value === 'string' && value.length >= (provider === 'opencode' ? OPENCODE_TEXT_MAX : RESULT_MAX)
);

const typedBy = (asked: string, prompt: string): boolean => {
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
  return plain(prompt).includes(plain(asked).slice(0, ASKED_COMPARED));
};

export function hearingLine<T extends Pick<RunRecord, 'atMs' | 'reviewedAtMs' | 'end' | 'asked' | 'nativeId' | 'turnAtMs' | 'typing'>>(
  lines: readonly T[],
  event: Record<string, unknown>,
  handTurn: string | null = null,
): T | null {
  const nativeId = shortId(event.session_id);
  const open = lines.filter((r) => !r.end);
  const fitting = open.filter((r) => !r.nativeId || r.nativeId === nativeId);
  const waiting = hearingOrder(fitting.filter((r) => !r.turnAtMs));
  const delivered = waiting.filter((r) => !r.typing);
  const name = String(event.hook_event_name ?? '');
  if (name === 'SessionStart') return waiting.find((r) => !r.asked && !r.nativeId) ?? null;
  if (name === 'UserPromptSubmit') {
    const prompt = words(event.prompt);
    if (!prompt) return delivered[0] ?? null;
    return waiting.find((r) => !!r.asked && typedBy(r.asked, prompt)) ?? waiting.find((r) => !r.asked) ?? null;
  }
  if (nativeId === handTurn) return null;
  const inTurn = fitting.reduce<T | null>((newest, r) => ((r.turnAtMs ?? 0) > (newest?.turnAtMs ?? 0) ? r : newest), null);
  if (inTurn) return inTurn;
  if (handTurn || open.some((r) => r.turnAtMs)) return null;
  const promptsHeard = lines.some((r) => r.turnAtMs);
  const hearing = promptsHeard ? delivered.filter((r) => !r.asked) : delivered;
  return hearing.find((r) => !open.some((other) => other.atMs - r.atMs > QUIET_AFTER_MS)) ?? null;
}

export function handTurnAfter(turn: string | null, event: Record<string, unknown>, claimed: boolean): string | null {
  const name = String(event.hook_event_name ?? '');
  const nativeId = shortId(event.session_id);
  if (name === 'UserPromptSubmit') return claimed ? null : nativeId || null;
  const ended = TURN_ENDS.has(name) && event.stop_hook_active !== true;
  return ended && nativeId === turn ? null : turn;
}

export function promptBehind(event: Record<string, unknown>): Record<string, unknown> {
  return TOOL_CALLS.has(String(event.hook_event_name ?? '')) ? { ...event, hook_event_name: 'UserPromptSubmit' } : event;
}

const COMPLETE = new Set(['completed', 'complete', 'success', 'succeeded']);
const WATCHED = new Set(['SessionStart', 'UserPromptSubmit', 'AgentResponse', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd']);
const TURN_ENDS = new Set(['Stop', 'StopFailure', 'Interrupt', 'SessionEnd']);
const TOOL_CALLS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

export function hookVerdict(input: {
  run: Pick<RunRecord, 'archiveId' | 'nativeId' | 'turnAtMs'>;
  session: { archiveId?: string; isActive: boolean; runtimeState?: string } | undefined;
  provider: string | undefined;
  event: Record<string, unknown>;
  response?: TurnResponse;
  nowMs: number;
}): HookVerdict | null {
  const { run, session, provider, event, response, nowMs } = input;
  if (!session?.isActive || session.runtimeState === 'shell' || session.runtimeState === 'ended') return null;
  if (!session.archiveId || event.spale_archive_id !== session.archiveId || event.parent_session_id) return null;
  if (run.archiveId !== session.archiveId) return null;
  if (!provider || (event.cli ?? event.agent ?? 'claude') !== provider) return null;
  const name = String(event.hook_event_name ?? '');
  if (!WATCHED.has(name)) return null;
  const nativeId = shortId(event.session_id);
  if (!nativeId) return null;
  if (run.nativeId && run.nativeId !== nativeId) return null;
  const pin = run.nativeId ? undefined : nativeId;
  const turn = shortId(event.turn_id);

  if (name === 'SessionStart') return pin ? { pin } : null;
  if (name === 'UserPromptSubmit') {
    if (run.turnAtMs) return pin ? { pin } : null;
    return { ...(pin ? { pin } : {}), turnAtMs: nowMs };
  }
  if (name === 'AgentResponse') {
    const text = words(event.last_assistant_message);
    const cut = clippedOnTheWay(event.last_assistant_message, provider);
    return { pin, response: turn && text ? { turn, text, ...(cut ? { cut } : {}) } : undefined };
  }
  const stopped = (fallback: string): HookVerdict => ({
    pin, end: { kind: 'stopped', atMs: nowMs, text: words(event.reason) ?? words(event.message) ?? fallback },
  });
  if (name === 'Interrupt') return stopped(INTERRUPTED);
  if (name === 'StopFailure') return stopped(FAILED);
  if (name === 'SessionEnd') return { pin, end: { kind: 'stopped', atMs: nowMs, text: ENDED } };

  if (event.stop_hook_active === true) return pin ? { pin } : null;
  if (provider === 'opencode' && !run.nativeId) return null;
  if (event.is_interrupt === true) return stopped(INTERRUPTED);
  if (typeof event.status === 'string' && !COMPLETE.has(event.status)) return stopped(FAILED);
  const own = words(event.last_assistant_message);
  const held = turn && response?.turn === turn ? response : null;
  const cut = own ? clippedOnTheWay(event.last_assistant_message, provider) : !!held?.cut;
  return { pin, end: { kind: 'finished', atMs: nowMs, text: own ?? held?.text ?? null, ...(cut ? { cut } : {}) } };
}


export interface SwarmVerdict { end?: RunEnd; report?: RunReport }

const mailFloor = (atMs: number): number => Math.floor(atMs / 1000) * 1000;

export function spentEnd(
  run: Pick<RunRecord, 'id' | 'atMs'>,
  others: readonly Pick<RunRecord, 'id' | 'end'>[],
): RunEnd | null {
  const floor = mailFloor(run.atMs);
  let spent: RunEnd | null = null;
  for (const other of others) {
    if (other.id === run.id || !other.end || other.end.atMs < floor) continue;
    if (!spent || other.end.atMs > spent.atMs) spent = other.end;
  }
  return spent;
}

export function swarmVerdict(
  run: Pick<RunRecord, 'atMs' | 'mailMark'>,
  record: Pick<SwarmRecord, 'messages' | 'agents' | 'status' | 'completedAt'>,
  spent: Pick<RunEnd, 'atMs' | 'text'> | null = null,
): SwarmVerdict | null {
  const marked = run.mailMark !== undefined;
  const floor = Math.max(mailFloor(run.atMs), spent ? spent.atMs + 1 : 0);
  let report: RunReport | undefined;
  for (let i = record.messages.length - 1; i >= 0; i -= 1) {
    const m = record.messages[i];
    if (m.timestamp < floor || (marked && m.id === run.mailMark)) break;
    if (m.unverified || m.fromAgentLabel === OPERATOR_LABEL || m.fromAgentLabel === SYSTEM_LABEL) continue;
    if (m.type === 'swarm_complete') {
      const role = record.agents.find((a) => a.label === m.fromAgentLabel)?.role;
      const copy = !!spent && words(m.content) === spent.text;
      if (mayCompleteSwarm(role, record.agents) && !copy) {
        return { end: { kind: 'finished', atMs: m.timestamp, text: words(m.content), from: m.fromAgentLabel } };
      }
    }
    const toOwner = m.toAgentLabel === OPERATOR_LABEL && (m.type === 'message' || m.type === 'escalation');
    const text = toOwner ? words(m.content) : null;
    if (!report && text) report = { atMs: m.timestamp, text, from: m.fromAgentLabel };
  }
  const closedAt = record.status === 'completed' ? record.completedAt ?? 0 : 0;
  if (closedAt >= (marked ? run.atMs : mailFloor(run.atMs))) {
    if (!record.agents.some((a) => !!a.sessionId)) return { end: { kind: 'stopped', atMs: closedAt, text: SWARM_STOPPED }, report };
    if (!spent) return { end: { kind: 'finished', atMs: closedAt, text: report?.text ?? null, from: report?.from ?? null } };
  }
  return report ? { report } : null;
}


interface LiveSession { id: string; archiveId?: string; isActive: boolean; runtimeState?: string; createdAt?: number }

export function terminalAlive(line: Pick<RunLine, 'sessionId' | 'archiveId'>, sessions: readonly LiveSession[]): boolean {
  if (!line.sessionId || !line.archiveId) return false;
  const s = sessions.find((x) => x.id === line.sessionId);
  return !!s && s.isActive && s.archiveId === line.archiveId
    && s.runtimeState !== 'shell' && s.runtimeState !== 'ended';
}

export function terminalOpen(line: Pick<RunLine, 'outcome' | 'sessionId' | 'archiveId' | 'tileAtMs'>, sessions: readonly LiveSession[]): boolean {
  const s = sessions.find((x) => x.id === line.sessionId);
  if (!s) return false;
  if (line.archiveId) return s.archiveId === line.archiveId;
  return line.outcome === 'failed' && !!line.tileAtMs && s.createdAt === line.tileAtMs;
}

export function swarmAlive(record: Pick<SwarmRecord, 'workspaceId' | 'agents'> | undefined, sessions: readonly TerminalSession[]): boolean {
  if (!record) return false;
  return record.agents.some((a) => sessions.some((s) => s.isActive && ownsSwarmTerminal(record.workspaceId, a, s)));
}

export type RunPhase = 'none' | 'running' | 'long' | 'quiet' | 'finished' | 'stopped' | 'gone' | 'unreported';

const inOpenTurn = (line: Pick<RunLine, 'turnAtMs' | 'cli'>): boolean => !!line.turnAtMs || ENDS_ONLY.has(line.cli ?? '');

export function runPhase(line: Pick<RunLine, 'outcome' | 'signal' | 'end' | 'atMs' | 'heardAtMs' | 'turnAtMs' | 'reviewedAtMs' | 'cli'>, alive: boolean, nowMs: number): RunPhase {
  if (line.outcome !== 'sent' || !line.signal) return 'none';
  if (line.end) return line.end.kind;
  if (!alive) return 'gone';
  if (line.signal === 'none' || line.signal === 'off') return 'unreported';
  if (inOpenTurn(line) && line.reviewedAtMs) return 'quiet';
  const silent = nowMs - Math.max(line.atMs, line.heardAtMs ?? 0);
  if (silent <= QUIET_AFTER_MS) return 'running';
  return inOpenTurn(line) && silent <= OPEN_TURN_MS ? 'long' : 'quiet';
}

const isWorking = (phase: RunPhase): boolean => phase === 'running' || phase === 'long';

export function workingRun<T extends Parameters<typeof runPhase>[0]>(
  lines: readonly T[],
  aliveOf: (line: T) => boolean,
  nowMs: number,
): T | null {
  return lines.find((line) => isWorking(runPhase(line, aliveOf(line), nowMs))) ?? null;
}

const unchecked = (line: Pick<RunLine, 'asked' | 'reviewedAtMs' | 'workspaceId'>, phase: RunPhase): boolean => (
  !line.asked && !line.workspaceId && !line.reviewedAtMs && (phase === 'unreported' || phase === 'quiet')
);

export function uncheckedRun<T extends Parameters<typeof runPhase>[0] & Pick<RunLine, 'asked' | 'workspaceId'>>(
  lines: readonly T[],
  aliveOf: (line: T) => boolean,
  nowMs: number,
): T | null {
  const open = lines.filter((line) => unchecked(line, runPhase(line, aliveOf(line), nowMs)));
  return open.length >= UNCHECKED_MAX ? open[0] : null;
}

export function lastAgentMailAt(record: Pick<SwarmRecord, 'messages'>): number {
  for (let i = record.messages.length - 1; i >= 0; i -= 1) {
    const m = record.messages[i];
    if (!m.unverified && m.fromAgentLabel !== OPERATOR_LABEL && m.fromAgentLabel !== SYSTEM_LABEL) return m.timestamp;
  }
  return 0;
}

export function needsReview(line: Pick<RunLine, 'reviewedAtMs'>, phase: RunPhase): boolean {
  if (line.reviewedAtMs) return false;
  return phase === 'finished' || phase === 'stopped' || phase === 'gone' || phase === 'unreported';
}

export function waitingRuns<T extends { line: Pick<RunLine, 'asked' | 'reviewedAtMs' | 'workspaceId'>; phase: RunPhase }>(read: readonly T[]): T[] {
  const full = read.filter(({ line, phase }) => unchecked(line, phase)).length >= UNCHECKED_MAX;
  return read.filter(({ line, phase }) => needsReview(line, phase) || (full && unchecked(line, phase)));
}

export function canMarkReviewed(line: Pick<RunLine, 'reviewedAtMs'>, phase: RunPhase): boolean {
  return needsReview(line, phase) || ((phase === 'quiet' || phase === 'long') && !line.reviewedAtMs);
}


export function excerpt(text: string, limit = 140): string {
  const first = plainInk(text).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return first.length > limit ? `${first.slice(0, limit - 1).trimEnd()}…` : first;
}

const NOT_FINISHED = 'Not finished';

function reviewWord(phase: RunPhase): string {
  if (phase === 'stopped') return 'Stopped early';
  if (phase === 'gone') return 'No result';
  if (phase === 'unreported') return 'No finish signal';
  return 'Result waiting';
}

export function resultTitle(phase: RunPhase): string {
  switch (phase) {
    case 'running': return 'Running';
    case 'long': return NOT_FINISHED;
    case 'quiet': return 'No finish signal yet';
    case 'stopped': return 'Stopped early';
    case 'gone': return 'No result';
    case 'unreported': return 'No finish signal';
    default: return 'Result';
  }
}

export function resultNote(line: Pick<RunLine, 'workspaceId' | 'signal' | 'atMs'>, phase: RunPhase, cliName: string, nowMs: number): string {
  const where = line.workspaceId ? 'swarm' : 'terminal';
  switch (phase) {
    case 'running': return `Started ${agoWords(line.atMs, nowMs)}.`;
    case 'long': return `Started ${agoWords(line.atMs, nowMs)}. ${cliName} has not closed this turn. A long step sends nothing until it is done.`;
    case 'quiet': return `Started ${agoWords(line.atMs, nowMs)}. Nothing has said it finished.`;
    case 'gone': return line.workspaceId ? 'The swarm stopped before it reported.' : 'Its terminal closed before it reported.';
    case 'unreported': return signalNote(line.signal ?? 'none', cliName) ?? 'Nothing reported how this ended.';
    default: return `${line.workspaceId ? 'The swarm' : cliName} sent no text with its finish. Read it in its ${where}.`;
  }
}

export function lineWords(line: RunLine, phase: RunPhase): string {
  const head = line.asked ? 'Follow-up. ' : '';
  const label = plainLabel(line.targetLabel);
  switch (phase) {
    case 'running': return `${head}Running on ${label}`;
    case 'long': return `${head}Sent to ${label}. ${NOT_FINISHED}.`;
    case 'quiet': return `${head}Sent to ${label}. No finish signal yet.`;
    case 'finished': return `${head}${line.end?.text ? excerpt(line.end.text, 110) : 'Finished'}`;
    case 'stopped': return `${head}Stopped: ${excerpt(line.end?.text ?? ENDED, 100)}`;
    case 'gone': return `${head}${line.workspaceId ? 'The swarm stopped before it reported.' : 'Its terminal closed before it reported.'}`;
    case 'unreported': return `${head}Sent to ${label}. No finish signal.`;
    default: return runWords(line);
  }
}

function lastWords(line: RunLine | undefined, phase: RunPhase, nowMs: number): string {
  if (!line) return 'Has not run yet';
  const ago = agoWords(line.end?.atMs ?? line.atMs, nowMs);
  switch (phase) {
    case 'running': return `Started ${ago}`;
    case 'long': return `Started ${ago}, not finished`;
    case 'quiet': return `Started ${ago}, no finish signal yet`;
    case 'finished': return line.end?.text ? `${ago}: ${excerpt(line.end.text)}` : `Finished ${ago}`;
    case 'stopped': return `Stopped ${ago}: ${excerpt(line.end?.text ?? ENDED)}`;
    case 'gone': return `Started ${ago}, no report came`;
    case 'unreported': return `Sent ${ago}, no finish signal`;
    default:
      if (line.outcome === 'failed') return `Did not run, ${ago}`;
      if (line.outcome === 'pending') return 'Starting now';
      return `${line.outcome === 'ran' ? 'Ran' : 'Sent'} ${ago}`;
  }
}

export interface AgentFace {
  waiting: RunLine[];
  running: boolean;
  status: string | null;
  last: string;
}

export function agentFace(lines: readonly RunLine[], aliveOf: (line: RunLine) => boolean, nowMs: number): AgentFace {
  const read = lines.map((line) => ({ line, phase: runPhase(line, aliveOf(line), nowMs) }));
  const waiting = waitingRuns(read);
  const running = read.some(({ phase }) => isWorking(phase));
  const quiet = read.some(({ line, phase }) => phase === 'quiet' && !line.reviewedAtMs);
  const latest = read.find(({ line }) => line.outcome !== 'missed' && line.outcome !== 'skipped');
  let status: string | null = null;
  if (waiting.length > 1) status = `${waiting.length} to review`;
  else if (waiting.length === 1) status = reviewWord(waiting[0].phase);
  else if (read.some(({ phase }) => phase === 'running')) status = 'Running';
  else if (running) status = NOT_FINISHED;
  else if (quiet) status = 'No finish signal yet';
  return {
    waiting: waiting.map(({ line }) => line),
    running,
    status,
    last: lastWords(latest?.line, latest?.phase ?? 'none', nowMs),
  };
}
