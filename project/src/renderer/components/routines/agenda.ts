import {
  agoWords, nextRun, sortRoutines, statusWords, untilWords,
  type Routine,
} from './cadence';


const DAY_MS = 24 * 60 * 60 * 1000;

export const MISSED_SENTENCE = 'Missed while SpaleStudio was closed.';
export const SKIPPED_SENTENCE = 'Skipped: the previous run had not finished.';

export type ProblemKind = 'missed' | 'skipped' | 'failed';

export function problemKind(lastError: string | null | undefined): ProblemKind | null {
  if (!lastError) return null;
  if (lastError === MISSED_SENTENCE) return 'missed';
  if (lastError === SKIPPED_SENTENCE) return 'skipped';
  return 'failed';
}

export function problemAdvice(kind: ProblemKind | null): string | null {
  if (kind === 'missed') return 'Runs are not made up later. Use Run now if you still want this one.';
  if (kind === 'skipped') return 'The run before it had not reported back, so nothing new was started.';
  return null;
}

const LEADING_CODE = /^(?:[A-Za-z]*Error|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|E[A-Z]{3,}):\s*/;
const TRAILING_CODE = /\s*\((?:os error|errno|code)[ :]*-?\w+\)$/i;
const ONLY_A_CODE = /^(?:[a-z0-9]+(?:_[a-z0-9]+)+|[A-Z0-9]+(?:_[A-Z0-9]+)*|[A-Za-z]*Error)\.?$/;

export function plainFailure(raw: string, fallback: string): string {
  let text = raw.trim().replace(/\s+/g, ' ');
  for (let before = ''; before !== text;) {
    before = text;
    text = text.replace(LEADING_CODE, '').replace(TRAILING_CODE, '');
  }
  if (!text || ONLY_A_CODE.test(text)) return fallback;
  const short = text.slice(0, 200);
  return /[.!?]$/.test(short) ? short : `${short}.`;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function daysAway(ms: number, nowMs: number): number {
  return Math.round((startOfDay(ms) - startOfDay(nowMs)) / DAY_MS);
}

export function dayWords(ms: number, nowMs: number): string {
  const away = daysAway(ms, nowMs);
  if (away === 0) return 'Today';
  if (away === 1) return 'Tomorrow';
  if (away === -1) return 'Yesterday';
  const date = new Date(ms);
  if (away > 1 && away < 7) return date.toLocaleDateString('en', { weekday: 'long' });
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function clockWords(ms: number, withSeconds = true): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const seconds = withSeconds ? date.getSeconds() : 0;
  return `${pad(date.getHours())}:${pad(date.getMinutes())}${seconds ? `:${pad(seconds)}` : ''}`;
}

export function momentWords(ms: number, nowMs: number, withSeconds = true): string {
  return `${dayWords(ms, nowMs)} at ${clockWords(ms, withSeconds)}`;
}

function chosenSeconds(r: Pick<Routine, 'cadence'>): boolean {
  return r.cadence.kind !== 'interval';
}

export function isFinished(r: Pick<Routine, 'cadence' | 'enabled' | 'nextRunAtMs'>): boolean {
  return r.cadence.kind === 'once' && !r.enabled && r.nextRunAtMs === 0;
}

export function scheduleHasEnded(r: Pick<Routine, 'cadence' | 'enabled'>, nowMs: number): boolean {
  return r.cadence.kind === 'once' && !r.enabled && r.cadence.atMs <= nowMs;
}

export function agendaClock(r: Routine, nowMs: number): { time: string; day: string } | null {
  if (!r.enabled || isFinished(r)) return null;
  if (r.nextRunAtMs <= nowMs) return { time: 'now', day: 'Today' };
  return { time: clockWords(r.nextRunAtMs, chosenSeconds(r)), day: dayWords(r.nextRunAtMs, nowMs) };
}

export interface AgendaGroup {
  id: string;
  title: string;
  showsDay: boolean;
  routines: Routine[];
}

export interface AgendaMarks {
  review?: ReadonlySet<string>;
  running?: ReadonlySet<string>;
}

export function agendaGroups(list: readonly Routine[], nowMs: number, marks: AgendaMarks = {}): AgendaGroup[] {
  const review: Routine[] = [];
  const attention: Routine[] = [];
  const running: Routine[] = [];
  const paused: Routine[] = [];
  const finished: Routine[] = [];
  const days = new Map<number, AgendaGroup>();

  for (const r of sortRoutines([...list])) {
    if (marks.review?.has(r.id)) { review.push(r); continue; }
    if (statusWords(r, nowMs).tone === 'error') { attention.push(r); continue; }
    if (isFinished(r)) { (r.pendingRunId || marks.running?.has(r.id) ? running : finished).push(r); continue; }
    if (!r.enabled) { paused.push(r); continue; }
    const moment = Math.max(r.nextRunAtMs, nowMs);
    const key = startOfDay(moment);
    const day = days.get(key);
    if (day) day.routines.push(r);
    else days.set(key, { id: `day-${key}`, title: dayWords(moment, nowMs), showsDay: false, routines: [r] });
  }

  const groups: AgendaGroup[] = [];
  if (review.length) groups.push({ id: 'review', title: 'To review', showsDay: true, routines: review });
  if (attention.length) groups.push({ id: 'attention', title: 'Needs a look', showsDay: true, routines: attention });
  if (running.length) groups.push({ id: 'running', title: 'Running', showsDay: false, routines: running });
  groups.push(...days.values());
  if (paused.length) groups.push({ id: 'paused', title: 'Paused', showsDay: false, routines: paused });
  if (finished.length) groups.push({ id: 'finished', title: 'Finished', showsDay: false, routines: finished });
  return groups;
}

export function summaryWords(list: readonly Routine[], nowMs: number, marks: AgendaMarks = {}): string {
  if (list.length === 0) return 'Nothing scheduled';
  const groups = agendaGroups(list, nowMs, marks);
  const count = (id: string) => groups.find((g) => g.id === id)?.routines.length ?? 0;
  const parts: string[] = [];
  const review = count('review');
  if (review) parts.push(`${review} ${review === 1 ? 'Bud' : 'Buds'} to review`);
  const attention = count('attention');
  if (attention) parts.push(`${attention} ${attention === 1 ? 'needs' : 'need'} a look`);
  const ran = list.filter((r) => r.lastRunAtMs !== null).reduce<Routine | null>(
    (best, r) => (best && (best.lastRunAtMs as number) >= (r.lastRunAtMs as number) ? best : r), null,
  );
  if (ran) parts.push(`Last: ${ran.name} ${agoWords(ran.lastRunAtMs as number, nowMs)}`);
  const next = groups.find((g) => g.id.startsWith('day-'))?.routines[0];
  parts.push(next ? `Next: ${next.name} ${untilWords(next.nextRunAtMs, nowMs)}` : 'Nothing coming up');
  const paused = count('paused');
  if (paused) parts.push(`${paused} paused`);
  return parts.join(' · ');
}

export function nextWords(r: Routine, nowMs: number): string {
  if (isFinished(r)) return 'None. This one-time schedule has ended.';
  if (!r.enabled) {
    const at = nextRun(r.cadence, nowMs);
    return at > 0 ? `When resumed: ${momentWords(at, nowMs, chosenSeconds(r))}` : 'Its date has passed, so it needs a new one.';
  }
  if (r.nextRunAtMs <= nowMs) return 'Now';
  return `${momentWords(r.nextRunAtMs, nowMs, chosenSeconds(r))}, ${untilWords(r.nextRunAtMs, nowMs)}`;
}

export interface FolderChanges {
  commits: number;
  commitsCapped: boolean;
  uncommitted: number;
}

function counted(n: number, one: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${one}s`;
}

export function changesWords(c: FolderChanges): string {
  const commits = c.commits === 0 ? 'no new commits' : c.commitsCapped ? `${c.commits} or more commits` : counted(c.commits, 'commit');
  const files = c.uncommitted === 0 ? 'nothing uncommitted' : `${counted(c.uncommitted, 'file')} not committed`;
  return `${commits}, ${files}.`;
}
