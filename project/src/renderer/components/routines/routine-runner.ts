import { createAgentSession } from '../../lib/create-terminal-session';
import { swarmController } from '../../lib/swarm/controller';
import { raise } from '../../lib/notify';
import { routineFailedPhrase, routineFiredPhrase, routineRanPhrase } from '../../lib/notify/phrasing';
import { cliDisplayName } from '../../lib/cli-names';
import { useSettingsStore } from '../../stores/settings-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { loadHookAddons } from '../../lib/addons/service';
import type { HookAddonSnapshot } from '../../../shared/addons';
import type { SwarmRecord } from '../../lib/swarm/types';
import { plainFailure } from './agenda';
import { budLaunch } from './bud-launch';
import { budChoiceOf } from './buds';
import { takeHandRun, useRoutinesStore } from './routines-store';
import { awaitsReport, holdRun, isForgotten, markDelivered, markReviewed, observeSchedule, openRun, recordRun, removeRun, useRunLog, type RunLine, type RunRecord, type RunSignal } from './run-log';
import { UNCHECKED_WORDS, cliSignal, swarmAlive, terminalAlive, uncheckedRun, workingRun } from './run-signal';
import { startAgentTile, typeAtAgent } from './run-terminal';
import { startRunWatch } from './run-watch';
import { missingSwarmWords, swarmElsewhere } from './swarm-place';
import type { NotifyKind } from '../../lib/notify';
import type { Routine } from './cadence';
import type { RoutineDue } from './routines-bridge';
import './routines-bridge';


interface RunOutcome { ok: boolean; error?: string; sessionId?: string; tileAtMs?: number }

const inFlight = new Set<string>();

const SIGNAL_READ_CAP_MS = 3_000;

const BRIEF_REFUSED = 'The agent started but would not take the prompt.';

function runAlive(line: RunRecord): boolean {
  const { sessions } = useTerminalStore.getState();
  if (!line.workspaceId) return terminalAlive(line, sessions);
  const record = useSwarmStore.getState().swarms[line.workspaceId];
  return record ? swarmAlive(record, sessions) : swarmElsewhere(line.workspaceId);
}

const linesOf = (routine: Pick<Routine, 'id'>): RunRecord[] => useRunLog.getState().runs.filter((r) => r.routineId === routine.id);

export function busyRun(routine: Pick<Routine, 'id'>, nowMs = Date.now()): RunRecord | null {
  return workingRun(linesOf(routine), runAlive, nowMs);
}

function heldBack(routine: Pick<Routine, 'id'>): { heldFor: string; why?: string } | null {
  const nowMs = Date.now();
  const working = busyRun(routine, nowMs);
  if (working) return { heldFor: working.id };
  const newest = uncheckedRun(linesOf(routine), runAlive, nowMs);
  return newest ? { heldFor: newest.id, why: UNCHECKED_WORDS } : null;
}

function withTimeout(p: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    const t = window.setTimeout(done, ms);
    p.then(() => { window.clearTimeout(t); done(); }, () => { window.clearTimeout(t); done(); });
  });
}

async function liveSwarm(workspaceId: string): Promise<SwarmRecord | null> {
  const read = (): SwarmRecord | null => {
    const record = useSwarmStore.getState().swarms[workspaceId];
    return swarmAlive(record, useTerminalStore.getState().sessions) ? record : null;
  };
  if (!read()) return null;
  await swarmController.attach(workspaceId);
  return read();
}

function newestMail(record: SwarmRecord): string | null {
  return record.messages.at(-1)?.id ?? null;
}

async function runSwarm(r: Routine, workspaceId: string, runId: string): Promise<RunOutcome> {
  useSwarmStore.getState().hydrate();
  if (!useSwarmStore.getState().swarms[workspaceId]) return { ok: false, error: missingSwarmWords(workspaceId) };
  const record = await liveSwarm(workspaceId);
  if (!record) return { ok: false, error: 'The swarm was not running, so nothing was sent.' };
  openRun({ runId, routine: r, signal: 'mail', swarmName: record.name?.trim(), mailMark: newestMail(record) });
  await swarmController.sendOperatorMessage(workspaceId, '@all', r.prompt);
  return { ok: true };
}

async function signalFor(cli: string): Promise<RunSignal> {
  let hooks: HookAddonSnapshot | null = null;
  await withTimeout(loadHookAddons().then((snapshot) => { hooks = snapshot; }), SIGNAL_READ_CAP_MS);
  return cliSignal(cli, hooks);
}

async function runSpace(r: Routine, cli: string, cwd: string, runId: string): Promise<RunOutcome> {
  const { autoAccept, ...launch } = await budLaunch(cli, budChoiceOf(r.id));
  const session = await createAgentSession({ cli, cwd: cwd || undefined, name: r.name, priority: 'background', ...launch }, true);
  if (!session?.id) return { ok: false, error: 'The agent did not start.' };
  if (autoAccept) useTerminalStore.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === session.id ? { ...x, autoAccept: true } : x)) }));
  const tile = { sessionId: session.id, tileAtMs: session.createdAt };
  const cliId = session.cliId ?? cli;
  try {
    const archiveId = await startAgentTile(session.id, cliId);
    if (!archiveId) return { ok: false, error: BRIEF_REFUSED, ...tile };
    openRun({ runId, routine: r, signal: await signalFor(cli), sessionId: session.id, archiveId, cli: cliId });
    const wrote = await typeAtAgent(session.id, r.prompt);
    if (wrote === 'skipped') return { ok: false, error: BRIEF_REFUSED, ...tile };
    return { ok: true, ...tile };
  } catch (e) {
    return { ok: false, error: sentenceOf(e), ...tile };
  }
}

function sentenceOf(e: unknown): string {
  return plainFailure(e instanceof Error ? e.message : typeof e === 'string' ? e : '', 'The run did not finish.');
}

function announce(
  r: Routine,
  phrase: { kind: NotifyKind; predicate: string },
  sessionId?: string,
  problem = false,
): void {
  const { tell } = budChoiceOf(r.id);
  if (tell === 'never' || (tell === 'problems' && !problem)) return;
  const swarm = r.target.kind === 'swarm';
  raise({
    source: swarm ? 'swarm' : 'space',
    kind: phrase.kind,
    subject: `routine:${r.id}`,
    actor: r.name,
    predicate: phrase.predicate,
    target: swarm
      ? { surface: 'swarm', workspaceId: r.target.kind === 'swarm' ? r.target.workspaceId : undefined }
      : { surface: 'space', sessionId },
  });
}

function whatRan(r: Routine): Parameters<typeof routineRanPhrase>[0] {
  if (r.target.kind === 'swarm') {
    const record = useSwarmStore.getState().swarms[r.target.workspaceId];
    return { kind: 'swarm', name: record?.name?.trim() || r.target.label };
  }
  return {
    kind: 'space',
    cliName: cliDisplayName(r.target.cli, useSettingsStore.getState().settings?.cliNames ?? null),
  };
}

async function report(result: { id: string; runId: string; ok: boolean; error?: string; sessionId?: string }): Promise<void> {
  try {
    const res = await window.spalestudio.routineNoteResult?.(result);
    if (res?.snapshot) useRoutinesStore.getState().adopt(res.snapshot);
  } catch { }
}

async function perform(due: RoutineDue): Promise<void> {
  const { routine, runId, routineId } = due;
  if (inFlight.has(runId)) return;
  inFlight.add(runId);
  const held = takeHandRun(routine) ? null : heldBack(routine);
  if (held) {
    holdRun({ runId, routine, ...held });
    inFlight.delete(runId);
    await report({ id: routineId, runId, ok: true });
    return;
  }
  announce(routine, routineFiredPhrase());
  let ok = false;
  let error: string | undefined;
  let sessionId: string | undefined;
  let tileAtMs: number | undefined;
  try {
    const result = routine.target.kind === 'swarm'
      ? await runSwarm(routine, routine.target.workspaceId, runId)
      : await runSpace(routine, routine.target.cli, routine.target.cwd, runId);
    ok = result.ok;
    error = result.ok ? undefined : result.error;
    sessionId = result.sessionId;
    tileAtMs = result.tileAtMs;
  } catch (e) {
    ok = false;
    error = sentenceOf(e);
  } finally {
    inFlight.delete(runId);
    await report({ id: routineId, runId, ok, error, sessionId });
    recordRun({
      runId, routine, ok, error, sessionId, tileAtMs,
      swarmName: routine.target.kind === 'swarm' ? useSwarmStore.getState().swarms[routine.target.workspaceId]?.name?.trim() : null,
    });
    announce(routine, ok ? routineRanPhrase(whatRan(routine)) : routineFailedPhrase(error), sessionId, !ok);
  }
}

function newFollowUpId(): string {
  try {
    return `follow:${globalThis.crypto.randomUUID()}`;
  } catch {
    return `follow:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export async function sendFollowUp(routine: Routine, line: RunLine, text: string): Promise<string | null> {
  const asked = text.trim();
  if (!asked) return null;
  const runId = newFollowUpId();
  const atMs = Date.now();
  try {
    if (line.workspaceId) {
      useSwarmStore.getState().hydrate();
      if (!useSwarmStore.getState().swarms[line.workspaceId]) return missingSwarmWords(line.workspaceId);
      const record = await liveSwarm(line.workspaceId);
      if (!record) return 'The swarm is not running, so nothing was sent.';
      if (isForgotten(routine.id)) return null;
      openRun({ runId, routine, signal: 'mail', atMs, asked, answers: line, mailMark: newestMail(record) });
      const delivery = await swarmController.sendOperatorMessage(line.workspaceId, '@all', asked);
      if (delivery.length === 0) { removeRun(runId); return 'Nobody in that swarm could be reached, so nothing was sent.'; }
    } else {
      const sessions = useTerminalStore.getState().sessions;
      const session = sessions.find((s) => s.id === line.sessionId);
      if (!session || !terminalAlive(line, sessions)) return 'Its terminal is closed, so nothing was sent.';
      const cli = session.cliId ?? line.cli ?? '';
      const signal = await signalFor(cli);
      if (isForgotten(routine.id)) return null;
      openRun({ runId, routine, signal, atMs, sessionId: session.id, archiveId: session.archiveId, cli, asked, answers: line, typing: true });
      const wrote = await typeAtAgent(session.id, asked, () => markDelivered(runId));
      if (wrote === 'skipped') { removeRun(runId); return 'The agent would not take it. It may be waiting on a question in its terminal.'; }
    }
  } catch (e) {
    removeRun(runId);
    return sentenceOf(e);
  }
  const answered = useRunLog.getState().runs.find((r) => r.id === line.id);
  if (!awaitsReport(line) || (answered?.turnAtMs && !answered.end)) markReviewed([line.id]);
  return null;
}

let stop: (() => void) | null = null;

export function startRoutineRunner(): () => void {
  if (stop) return stop;
  const subscribe = window.spalestudio?.onRoutineDue;
  if (!subscribe) {
    stop = () => { stop = null; };
    return stop;
  }
  let pickedUp = false;
  const askAgain = () => { void useRoutinesStore.getState().refresh(); };
  const pickUp = () => {
    if (pickedUp) return;
    pickedUp = true;
    window.removeEventListener('focus', askAgain);
    for (const r of useRoutinesStore.getState().collection?.routines ?? []) {
      const runId = r.pendingRunId;
      if (!runId || inFlight.has(runId)) continue;
      const line = useRunLog.getState().runs.find((run) => run.id === runId);
      if (line) void report({ id: r.id, runId, ok: line.outcome !== 'failed', error: line.sentence ?? undefined, sessionId: line.sessionId ?? undefined });
      else void perform({ routineId: r.id, runId, routine: r });
    }
  };
  window.addEventListener('focus', askAgain);
  const unwatch = useRoutinesStore.subscribe((state, before) => {
    if (!state.collection || state.collection === before.collection) return;
    observeSchedule(state.collection.routines);
    pickUp();
  });
  const unhear = startRunWatch();
  void useRoutinesStore.getState().refresh();
  const off = subscribe((due) => {
    if (!due || typeof due.runId !== 'string' || !due.routine) return;
    void perform(due);
  });
  stop = () => {
    try { off(); } catch { }
    unwatch();
    unhear();
    window.removeEventListener('focus', askAgain);
    stop = null;
  };
  return stop;
}
