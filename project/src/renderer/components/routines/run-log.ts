import { create } from 'zustand';
import { problemKind } from './agenda';
import { plainLabel, sameCadence, targetWords, type Cadence, type Routine } from './cadence';


const STORAGE_KEY = 'spale.routine-runs';
const STORAGE_VERSION = 1;

export const RUNS_KEPT = 12;

export const RESULTS_KEPT = 4;

export const UNREAD_KEPT = 48;

export const TEXT_ROOM = 1_500_000;

const RESULT_SHORT = 240;

export const RESULT_MAX = 8192;

const ASKED_MAX = 240;

const HEARD_STEP_MS = 60_000;

export type RunOutcome = 'sent' | 'failed' | 'missed' | 'skipped';

export type RunSignal = 'hook' | 'off' | 'none' | 'mail';

export interface RunEnd {
  kind: 'finished' | 'stopped';
  atMs: number;
  text: string | null;
  from?: string | null;
  cut?: boolean;
}

export interface RunReport {
  atMs: number;
  text: string;
  from: string;
  cut?: boolean;
}

export interface RunRecord {
  id: string;
  routineId: string;
  outcome: RunOutcome;
  atMs: number;
  sentence: string | null;
  sessionId: string | null;
  targetLabel: string;
  workspaceId: string | null;
  signal?: RunSignal;
  cli?: string | null;
  archiveId?: string | null;
  nativeId?: string | null;
  turnAtMs?: number | null;
  end?: RunEnd | null;
  report?: RunReport | null;
  asked?: string | null;
  typing?: boolean;
  mailMark?: string | null;
  tileAtMs?: number | null;
  cadence?: Cadence;
  reviewedAtMs?: number | null;
  lost?: number;
  heardAtMs?: number | null;
  heldFor?: string | null;
  skips?: number;
  lastSkip?: string;
}

export interface RunLine extends Omit<RunRecord, 'outcome'> {
  outcome: RunOutcome | 'pending' | 'ran';
}

function isRecord(value: unknown): value is RunRecord {
  const r = value as Partial<RunRecord> | null;
  return !!r && typeof r.id === 'string' && typeof r.routineId === 'string'
    && typeof r.atMs === 'number' && typeof r.outcome === 'string';
}

function readLog(): RunRecord[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { version?: number; runs?: unknown };
    return parsed.version === STORAGE_VERSION && Array.isArray(parsed.runs) ? parsed.runs.filter(isRecord) : [];
  } catch {
    return [];
  }
}

interface RunLogState {
  runs: RunRecord[];
  unsaved: boolean;
}

export const useRunLog = create<RunLogState>(() => ({ runs: readLog(), unsaved: false }));

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) useRunLog.setState({ runs: readLog() });
  });
}

function shortText(text: string): string {
  return `${text.slice(0, RESULT_SHORT)}…`;
}

function shortened(r: RunRecord): RunRecord {
  const text = r.end?.text;
  const said = r.report?.text;
  return {
    ...r,
    ...(r.end && text && text.length > RESULT_SHORT ? { end: { ...r.end, text: shortText(text), cut: true } } : {}),
    ...(r.report && said && said.length > RESULT_SHORT ? { report: { ...r.report, text: shortText(said), cut: true } } : {}),
  };
}

export function awaitsReport(r: Pick<RunLine, 'outcome' | 'signal' | 'end'>): boolean {
  return r.outcome === 'sent' && !r.end && (r.signal === 'hook' || r.signal === 'mail');
}

function unread(r: RunRecord): boolean {
  return !r.reviewedAtMs && (!!r.end || awaitsReport(r));
}

export function boundRuns(runs: readonly RunRecord[], textRoom = TEXT_ROOM): RunRecord[] {
  const seen = new Map<string, { read: number; unread: number; lost: number }>();
  const kept: RunRecord[] = [];
  let room = textRoom;
  for (const r of [...runs].sort((a, b) => b.atMs - a.atMs)) {
    const count = seen.get(r.routineId) ?? { read: 0, unread: 0, lost: 0 };
    seen.set(r.routineId, count);
    const waiting = unread(r);
    const place = waiting ? ++count.unread : ++count.read;
    if (place > (waiting ? UNREAD_KEPT : RUNS_KEPT)) {
      count.lost += (r.lost ?? 0) + (waiting && r.end ? 1 : 0);
      continue;
    }
    const size = (r.end?.text?.length ?? 0) + (r.report?.text?.length ?? 0);
    const whole = (waiting || place <= RESULTS_KEPT) && size <= room;
    if (whole) room -= size;
    kept.push(whole ? r : shortened(r));
  }
  for (const [routineId, { lost }] of seen) {
    if (lost === 0) continue;
    const oldest = kept.map((r) => r.routineId).lastIndexOf(routineId);
    if (oldest >= 0) kept[oldest] = { ...kept[oldest], lost: (kept[oldest].lost ?? 0) + lost };
  }
  return kept;
}

function save(runs: RunRecord[]): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, runs }));
}

function saveWhatFits(runs: RunRecord[]): void {
  for (let room = Math.floor(TEXT_ROOM / 2); ; room = room > RESULT_MAX ? Math.floor(room / 2) : 0) {
    try {
      save(boundRuns(runs, room));
      return;
    } catch {
      if (room === 0) return;
    }
  }
}

function commit(runs: RunRecord[]): void {
  const bounded = boundRuns(runs);
  let unsaved = false;
  try {
    save(bounded);
  } catch {
    unsaved = true;
    saveWhatFits(bounded);
  }
  useRunLog.setState({ runs: bounded, unsaved });
}

const forgotten = new Set<string>();

export function isForgotten(routineId: string): boolean {
  return forgotten.has(routineId);
}

function targetOf(r: Routine, resolvedName?: string | null): Pick<RunRecord, 'targetLabel' | 'workspaceId'> {
  return {
    targetLabel: targetWords(r.target, r.target.kind === 'swarm' ? resolvedName : null),
    workspaceId: r.target.kind === 'swarm' ? r.target.workspaceId : null,
  };
}

function patchRun(id: string, change: (r: RunRecord) => RunRecord | null): void {
  try {
    const { runs } = useRunLog.getState();
    const at = runs.findIndex((r) => r.id === id);
    if (at < 0) return;
    const next = change(runs[at]);
    if (!next || next === runs[at]) return;
    commit(runs.map((r, i) => (i === at ? next : r)));
  } catch { }
}

export function openRun(run: {
  runId: string; routine: Routine; signal: RunSignal; atMs?: number;
  sessionId?: string; archiveId?: string | null; cli?: string; swarmName?: string | null; asked?: string;
  answers?: Pick<RunRecord, 'targetLabel' | 'workspaceId'>;
  typing?: boolean;
  mailMark?: string | null;
}): void {
  try {
    const { runs } = useRunLog.getState();
    if (forgotten.has(run.routine.id) || runs.some((r) => r.id === run.runId)) return;
    commit([{
      id: run.runId,
      routineId: run.routine.id,
      outcome: 'sent',
      atMs: run.atMs ?? run.routine.lastRunAtMs ?? Date.now(),
      sentence: null,
      sessionId: run.sessionId ?? null,
      ...(run.answers
        ? { targetLabel: run.answers.targetLabel, workspaceId: run.answers.workspaceId }
        : targetOf(run.routine, run.swarmName)),
      signal: run.signal,
      cli: run.cli ?? null,
      archiveId: run.archiveId ?? null,
      asked: run.asked ? run.asked.slice(0, ASKED_MAX) : null,
      ...(run.typing ? { typing: true } : {}),
      ...(run.mailMark === undefined ? {} : { mailMark: run.mailMark }),
    }, ...runs]);
  } catch { }
}

export function markDelivered(id: string): void {
  patchRun(id, ({ typing, ...rest }) => (typing ? rest : null));
}

export function endRun(id: string, end: RunEnd): void {
  const cut = end.cut || (end.text?.length ?? 0) > RESULT_MAX;
  const text = end.text ? end.text.slice(0, RESULT_MAX) : null;
  patchRun(id, (r) => (r.end ? null : { ...r, end: { ...end, text, ...(cut ? { cut } : {}) }, reviewedAtMs: null }));
}

export function noteHeard(id: string, atMs: number): void {
  patchRun(id, (r) => (r.end || atMs - Math.max(r.atMs, r.heardAtMs ?? 0) < HEARD_STEP_MS ? null : { ...r, heardAtMs: atMs }));
}

export function pinRun(id: string, nativeId: string | undefined, turnAtMs?: number): void {
  patchRun(id, (r) => {
    const next = { ...r, ...(nativeId ? { nativeId } : {}), ...(turnAtMs ? { turnAtMs } : {}) };
    return next.nativeId === r.nativeId && next.turnAtMs === r.turnAtMs ? null : next;
  });
}

export function noteReport(id: string, report: RunReport): void {
  const kept = report.text.length > RESULT_MAX ? { ...report, text: report.text.slice(0, RESULT_MAX), cut: true } : report;
  patchRun(id, (r) => (r.report?.atMs === kept.atMs && r.report.text === kept.text ? null : { ...r, report: kept }));
}

export function markReviewed(ids: readonly string[], nowMs = Date.now()): void {
  try {
    const { runs } = useRunLog.getState();
    const wanted = new Set(ids);
    if (!runs.some((r) => wanted.has(r.id) && !r.reviewedAtMs)) return;
    commit(runs.map((r) => (wanted.has(r.id) && !r.reviewedAtMs ? { ...r, reviewedAtMs: nowMs } : r)));
  } catch { }
}

export function removeRun(id: string): void {
  try {
    const { runs } = useRunLog.getState();
    if (runs.some((r) => r.id === id)) commit(runs.filter((r) => r.id !== id));
  } catch { }
}

export function forgetRuns(routineId: string): void {
  forgotten.add(routineId);
  try {
    const { runs } = useRunLog.getState();
    if (runs.some((r) => r.routineId === routineId)) commit(runs.filter((r) => r.routineId !== routineId));
  } catch { }
}

export function recordRun(run: {
  runId: string; routine: Routine; ok: boolean; error?: string; sessionId?: string; swarmName?: string | null;
  tileAtMs?: number;
}): void {
  try {
    if (forgotten.has(run.routine.id)) return;
    const { runs } = useRunLog.getState();
    if (runs.some((r) => r.id === run.runId)) {
      if (!run.ok) {
        patchRun(run.runId, (r) => (r.outcome === 'failed' ? null : {
          ...r, outcome: 'failed', sentence: run.error ?? null, sessionId: run.sessionId ?? r.sessionId, signal: undefined,
        }));
      }
      return;
    }
    commit([{
      id: run.runId,
      routineId: run.routine.id,
      outcome: run.ok ? 'sent' : 'failed',
      atMs: run.routine.lastRunAtMs ?? Date.now(),
      sentence: run.ok ? null : run.error ?? null,
      sessionId: run.sessionId ?? null,
      ...targetOf(run.routine, run.swarmName),
      ...(run.tileAtMs ? { tileAtMs: run.tileAtMs } : {}),
    }, ...runs]);
  } catch { }
}

function heldWords(skips: number, why: string): string {
  return skips > 1 ? `Skipped ${skips} times: ${why}` : `Skipped: ${why}`;
}

export function holdRun(run: { runId: string; routine: Routine; heldFor: string; atMs?: number; why?: string }): void {
  const { why = 'the previous run was still working.' } = run;
  try {
    const { runs } = useRunLog.getState();
    if (forgotten.has(run.routine.id) || runs.some((r) => r.id === run.runId || r.lastSkip === run.runId)) return;
    const atMs = run.atMs ?? run.routine.lastRunAtMs ?? Date.now();
    const newest = runs.find((r) => r.routineId === run.routine.id);
    if (newest?.heldFor === run.heldFor) {
      const skips = (newest.skips ?? 1) + 1;
      commit(runs.map((r) => (r === newest ? { ...r, atMs, skips, lastSkip: run.runId, sentence: heldWords(skips, why) } : r)));
      return;
    }
    commit([{
      id: run.runId,
      routineId: run.routine.id,
      outcome: 'skipped',
      atMs,
      sentence: heldWords(1, why),
      sessionId: null,
      ...targetOf(run.routine),
      heldFor: run.heldFor,
    }, ...runs]);
  } catch { }
}

function withoutCadence(run: RunRecord): RunRecord {
  const { cadence: _over, ...rest } = run;
  return rest;
}

export function observeSchedule(routines: readonly Routine[], nowMs = Date.now()): void {
  try {
    const { runs } = useRunLog.getState();
    const ids = new Set(routines.map((r) => r.id));
    const kept = routines.length > 0 ? runs.filter((r) => ids.has(r.routineId)) : [...runs];
    let changed = kept.length !== runs.length;
    for (const r of routines) {
      const kind = problemKind(r.lastError);
      kept.forEach((run, at) => {
        if (run.routineId !== r.id || !run.cadence || run.outcome === kind) return;
        kept[at] = withoutCadence(run);
        changed = true;
      });
      if (kind !== 'missed' && kind !== 'skipped') continue;
      const id = `${kind}:${r.id}:${r.nextRunAtMs}`;
      const written = kept.findIndex((run) => run.id === id);
      const standing = kept.findIndex((run) => run.routineId === r.id && run.outcome === kind && !!run.cadence);
      const edited = standing >= 0 && !sameCadence(kept[standing].cadence as Cadence, r.cadence);
      if (written >= 0 || edited) {
        const at = written >= 0 ? written : standing;
        if (written < 0 || !kept[at].cadence || edited) {
          kept[at] = { ...kept[at], id, cadence: r.cadence };
          changed = true;
        }
        continue;
      }
      kept.unshift({ id, routineId: r.id, outcome: kind, atMs: nowMs, sentence: r.lastError, sessionId: null, ...targetOf(r), cadence: r.cadence });
      changed = true;
    }
    if (changed) commit(kept);
  } catch { }
}

export function runsFor(routine: Routine, runs: readonly RunRecord[], resolvedName?: string | null): RunLine[] {
  const lines: RunLine[] = runs.filter((r) => r.routineId === routine.id);
  const at = routine.lastRunAtMs;
  if (at === null || lines.some((r) => r.atMs === at && r.id !== routine.pendingRunId)) return lines;
  if (routine.pendingRunId && lines.some((r) => r.id === routine.pendingRunId)) return lines;
  const kind = problemKind(routine.lastError);
  const failed = kind === 'failed';
  const line: RunLine = {
    id: routine.pendingRunId ?? `last:${routine.id}:${at}`,
    routineId: routine.id,
    outcome: routine.pendingRunId ? 'pending' : failed ? 'failed' : 'ran',
    atMs: at,
    sentence: !routine.pendingRunId && failed ? routine.lastError : null,
    sessionId: routine.pendingRunId ? null : routine.lastSessionId,
    ...targetOf(routine, resolvedName),
  };
  return [line, ...lines].sort((a, b) => b.atMs - a.atMs);
}

export function runWords(line: Pick<RunLine, 'outcome' | 'sentence' | 'targetLabel'>): string {
  const label = plainLabel(line.targetLabel);
  switch (line.outcome) {
    case 'sent': return `Sent to ${label}`;
    case 'ran': return `Ran on ${label}`;
    case 'pending': return `Being sent to ${label}`;
    default: return line.sentence ?? 'The run did not finish.';
  }
}
