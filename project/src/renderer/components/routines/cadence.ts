export type Cadence =
  | { kind: 'interval'; seconds: number }
  | { kind: 'clock'; hour: number; minute: number; second?: number; weekdays: number[] | null; startDate?: string }
  | { kind: 'once'; atMs: number };

export const MIN_INTERVAL_SECONDS = 900;

export const ROUTINE_NAME_MAX = 9;
export const ROUTINE_PROMPT_MAX = 8000;

export type RoutineTarget =
  | { kind: 'swarm'; workspaceId: string; label: string }
  | { kind: 'space'; cli: string; cwd: string; label: string };

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  cadence: Cadence;
  enabled: boolean;
  target: RoutineTarget;
  createdAtMs: number;
  nextRunAtMs: number;
  lastRunAtMs: number | null;
  lastSessionId: string | null;
  lastError: string | null;
  pendingRunId: string | null;
  lastRequestId?: string | null;
}

export interface RoutineCollection {
  schemaVersion: number;
  revision: string;
  routines: Routine[];
}


export interface CadencePreset {
  id: string;
  title: string;
  short: string;
  cadence: Cadence;
}

export const CADENCE_PRESETS: CadencePreset[] = [
  { id: 'every-hour', title: 'Every hour', short: 'Hourly', cadence: { kind: 'interval', seconds: 3600 } },
  { id: 'daily-nine', title: 'Every day at 9:00', short: 'Daily 9:00', cadence: { kind: 'clock', hour: 9, minute: 0, weekdays: null } },
  { id: 'weekdays-nine', title: 'Weekdays at 9:00', short: 'Weekdays', cadence: { kind: 'clock', hour: 9, minute: 0, weekdays: [1, 2, 3, 4, 5] } },
  { id: 'every-fifteen', title: 'Every 15 minutes', short: '15 min', cadence: { kind: 'interval', seconds: MIN_INTERVAL_SECONDS } },
];


const DAY_MS = 24 * 60 * 60 * 1000;

function clampInt(n: unknown, lo: number, hi: number, fallback: number): number {
  const v = Math.trunc(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

export function normaliseCadence(c: Cadence): Cadence {
  if (c.kind === 'once') return { kind: 'once', atMs: Number.isFinite(c.atMs) ? Math.trunc(c.atMs) : 0 };
  if (c.kind === 'interval') {
    const raw = Number(c.seconds);
    const seconds = Number.isFinite(raw) ? Math.max(MIN_INTERVAL_SECONDS, Math.round(raw)) : MIN_INTERVAL_SECONDS;
    return { kind: 'interval', seconds };
  }
  const hour = clampInt(c.hour, 0, 23, 9);
  const minute = clampInt(c.minute, 0, 59, 0);
  const second = clampInt(c.second ?? 0, 0, 59, 0);
  let weekdays: number[] | null = null;
  if (Array.isArray(c.weekdays)) {
    const days = Array.from(new Set(
      c.weekdays.map((d) => clampInt(d, 1, 7, 0)).filter((d) => d >= 1 && d <= 7),
    )).sort((a, b) => a - b);
    weekdays = days.length === 0 || days.length === 7 ? null : days;
  }
  return { kind: 'clock', hour, minute, weekdays, ...(second ? { second } : {}), ...(c.startDate ? { startDate: c.startDate } : {}) };
}

export function sameCadence(a: Cadence, b: Cadence): boolean {
  const x = normaliseCadence(a);
  const y = normaliseCadence(b);
  if (x.kind !== y.kind) return false;
  if (x.kind === 'once' && y.kind === 'once') return x.atMs === y.atMs;
  if (x.kind === 'interval' && y.kind === 'interval') return x.seconds === y.seconds;
  if (x.kind === 'clock' && y.kind === 'clock') {
    if (x.hour !== y.hour || x.minute !== y.minute || (x.second ?? 0) !== (y.second ?? 0) || (x.startDate ?? '') !== (y.startDate ?? '')) return false;
    if (x.weekdays === null || y.weekdays === null) return x.weekdays === y.weekdays;
    return x.weekdays.length === y.weekdays.length && x.weekdays.every((d, i) => d === y.weekdays![i]);
  }
  return false;
}

export function matchingPreset(c: Cadence): CadencePreset | null {
  return CADENCE_PRESETS.find((p) => sameCadence(p.cadence, c)) ?? null;
}


export function localDateParts(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? { year, month, day } : null;
}

export function localDateValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function cadenceError(cadence: Cadence, nowMs: number): string | null {
  if (cadence.kind === 'once') {
    if (!Number.isSafeInteger(cadence.atMs) || cadence.atMs <= 0 || cadence.atMs > 253402300799999) return 'Choose a valid date and time.';
    if (cadence.atMs <= nowMs) return 'Choose a future date and time for a one-time routine.';
  } else if (cadence.kind === 'clock') {
    if (![cadence.hour, cadence.minute, cadence.second ?? 0].every(Number.isInteger)
      || cadence.hour < 0 || cadence.hour > 23 || cadence.minute < 0 || cadence.minute > 59 || (cadence.second ?? 0) < 0 || (cadence.second ?? 0) > 59) return 'Enter a valid time, including hours, minutes and seconds.';
    if (cadence.startDate && !localDateParts(cadence.startDate)) return 'Choose a valid start date.';
    if (cadence.weekdays !== null && (!cadence.weekdays.length || cadence.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7))) return 'Choose at least one day of the week.';
  }
  return null;
}

export function isoWeekdayOf(d: Date): number {
  return ((d.getDay() + 6) % 7) + 1;
}

export function nextRun(cadence: Cadence, fromMs: number): number {
  const c = normaliseCadence(cadence);
  if (c.kind === 'interval') return fromMs + c.seconds * 1000;
  if (c.kind === 'once') return c.atMs > fromMs ? c.atMs : 0;

  let from = new Date(fromMs);
  if (c.startDate) {
    const start = localDateParts(c.startDate);
    if (!start) return 0;
    if (c.startDate > localDateValue(from)) from = new Date(start.year, start.month - 1, start.day);
  }
  for (let step = 0; step <= 8; step += 1) {
    const cand = new Date(
      from.getFullYear(), from.getMonth(), from.getDate() + step,
      c.hour, c.minute, c.second ?? 0, 0,
    );
    const t = cand.getTime();
    if (t <= fromMs) continue;
    if (c.weekdays && !c.weekdays.includes(isoWeekdayOf(cand))) continue;
    return t;
  }
  return fromMs + DAY_MS;
}


function plural(n: number, one: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${one}s`;
}

export function intervalWords(seconds: number): string {
  const s = Math.max(MIN_INTERVAL_SECONDS, Math.round(seconds));
  if (s % 86400 === 0) {
    const days = s / 86400;
    return days === 1 ? 'day' : `${days} days`;
  }
  if (s % 3600 === 0) {
    const hours = s / 3600;
    return hours === 1 ? 'hour' : `${hours} hours`;
  }
  const minutes = Math.max(1, Math.floor(s / 60));
  return minutes === 1 ? 'minute' : `${minutes} minutes`;
}

const DAY_NAMES: Array<[number, string]> = [
  [1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun'],
];

const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [6, 7];

function sameDays(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((d) => b.includes(d));
}

export function cadenceWords(cadence: Cadence): string {
  const c = normaliseCadence(cadence);
  if (c.kind === 'interval') return `every ${intervalWords(c.seconds)}`;
  if (c.kind === 'once') return `once on ${new Date(c.atMs).toLocaleString('en', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`;
  const at = `${c.hour}:${String(c.minute).padStart(2, '0')}${c.second ? `:${String(c.second).padStart(2, '0')}` : ''}`;
  const start = c.startDate ? `, starting ${c.startDate}` : '';
  if (c.weekdays === null) return `every day at ${at}${start}`;
  if (sameDays(c.weekdays, WEEKDAYS)) return `weekdays at ${at}${start}`;
  if (sameDays(c.weekdays, WEEKEND)) return `weekends at ${at}${start}`;
  const names = DAY_NAMES.filter(([n]) => c.weekdays!.includes(n)).map(([, s]) => s);
  return `${names.join(', ')} at ${at}${start}`;
}

export function untilWords(whenMs: number, nowMs: number): string {
  const delta = whenMs - nowMs;
  if (delta <= 0) return 'now';
  const minutes = Math.ceil(delta / 60000);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(delta / 3600000);
  if (hours < 36) return `in ${hours}h`;
  const days = Math.round(delta / DAY_MS);
  return `in ${plural(days, 'day')}`;
}

export function agoWords(whenMs: number, nowMs: number): string {
  const delta = Math.max(0, nowMs - whenMs);
  const minutes = Math.floor(delta / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(delta / 3600000);
  if (hours < 36) return `${hours}h ago`;
  return `${plural(Math.floor(delta / DAY_MS), 'day')} ago`;
}

export function statusWords(r: Pick<Routine, 'enabled' | 'nextRunAtMs' | 'lastError'> & Partial<Pick<Routine, 'cadence' | 'lastRunAtMs' | 'pendingRunId'>>, nowMs: number): {
  text: string;
  tone: 'plain' | 'error' | 'quiet';
} {
  if (r.cadence?.kind === 'once' && !r.enabled && r.nextRunAtMs === 0) {
    if (r.pendingRunId) return { text: 'Running', tone: 'plain' };
    if (r.lastError) return { text: r.lastError, tone: 'error' };
    return { text: r.lastRunAtMs ? 'Completed' : 'No upcoming run', tone: 'quiet' };
  }
  if (!r.enabled) return { text: 'Paused', tone: 'quiet' };
  if (r.lastError) return { text: r.lastError, tone: 'error' };
  return { text: `Next ${untilWords(r.nextRunAtMs, nowMs)}`, tone: 'plain' };
}

export function sortRoutines(list: Routine[]): Routine[] {
  return [...list].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.nextRunAtMs !== b.nextRunAtMs) return a.nextRunAtMs - b.nextRunAtMs;
    return a.createdAtMs - b.createdAtMs;
  });
}


export function targetWords(t: RoutineTarget, resolved?: string | null): string {
  const name = plainLabel((resolved ?? '').trim() || t.label);
  return t.kind === 'swarm' ? `Swarm: ${name}` : name;
}

export function plainLabel(label: string): string {
  return label.replace(/\s+—\s+/g, ' · ');
}

export function canSave(draft: { name: string; prompt: string; target: RoutineTarget | null }): boolean {
  return draft.name.trim().length > 0
    && draft.prompt.trim().length > 0
    && draft.target !== null;
}

export interface DayAhead {
  startMs: number;
  runs: number[];
}

const FIRES_AHEAD_MAX = 700;

export function weekAhead(cadence: Cadence, fromMs: number): DayAhead[] {
  const today = new Date(fromMs);
  const dayStart = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const days: DayAhead[] = Array.from({ length: 7 }, (_, offset) => ({ startMs: dayStart(offset), runs: [] }));
  const endMs = dayStart(7);
  let at = fromMs;
  for (let fired = 0; fired < FIRES_AHEAD_MAX; fired++) {
    const next = nextRun(cadence, at);
    if (next <= at || next >= endMs) break;
    at = next;
    let day = days.length - 1;
    while (day > 0 && days[day].startMs > next) day--;
    days[day].runs.push(next);
  }
  return days;
}
