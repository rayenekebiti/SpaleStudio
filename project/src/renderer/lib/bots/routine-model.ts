export type When =
  | { kind: 'every'; minutes: number }
  | { kind: 'daily'; at: number; days?: number[] }
  | { kind: 'monthly'; day: number; at: number }
  | { kind: 'once'; atMs: number };

export interface BotRoutine {
  id: string;
  name: string;
  instruction: string;
  when: When;
  enabled: boolean;
  createdAt: number;
  nextAt: number | null;
  lastAt: number | null;
}

export const ROUTINES_MAX = 12;
export const EVERY_MIN_MINUTES = 15;
export const INSTRUCTION_MAX = 1200;
const MINUTE = 60_000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_WORDS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function timeOfDay(text: string): number | null {
  const found = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!found) return null;
  let hours = Number(found[1]);
  const minutes = Number(found[2] ?? 0);
  const half = found[3]?.toLowerCase();
  if (half) { if (hours < 1 || hours > 12) return null; hours = (hours % 12) + (half === 'pm' ? 12 : 0); }
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
}
const span = (count: string, unit: string): number => Number(count) * (/^h/i.test(unit) ? 60 : /^d/i.test(unit) ? 1440 : 1);

export function parseWhen(text: string, now: number): When | string {
  const words = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^at /, 'daily ').replace(/^every day( at)? /, 'daily ').replace(/^every weekday( at)? /, 'weekdays ');
  let found: RegExpExecArray | null;
  if ((found = /^(?:every|in) (\d{1,4}) ?(m|min|mins|minutes?|h|hours?|hrs?|d|days?)$/.exec(words))) {
    const minutes = span(found[1], found[2]);
    if (words.startsWith('in ')) return minutes >= 1 ? { kind: 'once', atMs: now + minutes * MINUTE } : 'A reminder is at least a minute away.';
    return minutes >= 1 ? { kind: 'every', minutes: Math.max(EVERY_MIN_MINUTES, minutes) } : 'A routine needs some time between its runs.';
  }
  if ((found = /^(daily|weekdays|weekends) (?:at )?(.+)$/.exec(words))) {
    const at = timeOfDay(found[2]);
    if (at === null) return `"${found[2]}" is not a time of day. Write it as 08:00.`;
    return found[1] === 'daily' ? { kind: 'daily', at } : { kind: 'daily', at, days: found[1] === 'weekdays' ? [1, 2, 3, 4, 5] : [0, 6] };
  }
  if ((found = /^weekly ([a-z, ]+?) (?:at )?(\d.*)$/.exec(words))) {
    const days = [...new Set(found[1].split(/[, ]+/).filter(Boolean).map((day) => DAY_NAMES.indexOf(day.slice(0, 3))))].sort();
    const at = timeOfDay(found[2]);
    if (!days.length || days.includes(-1)) return `"${found[1].trim()}" is not a day of the week. Write mon, tue, wed, thu, fri, sat or sun.`;
    if (at === null) return `"${found[2]}" is not a time of day. Write it as 09:00.`;
    return { kind: 'daily', at, days };
  }
  if ((found = /^monthly (\d{1,2})(?:st|nd|rd|th)? (?:at )?(.+)$/.exec(words))) {
    const day = Number(found[1]);
    const at = timeOfDay(found[2]);
    if (day < 1 || day > 31) return 'A month has days 1 to 31.';
    if (at === null) return `"${found[2]}" is not a time of day. Write it as 09:00.`;
    return { kind: 'monthly', day, at };
  }
  if ((found = /^once (\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}:\d{2})$/.exec(words))) {
    const at = timeOfDay(found[4]);
    const date = new Date(Number(found[1]), Number(found[2]) - 1, Number(found[3]), 0, at ?? 0);
    if (at === null || Number.isNaN(date.getTime()) || date.getMonth() !== Number(found[2]) - 1) return 'That is not a date and a time. Write it as once 2026-11-14 15:30.';
    return date.getTime() > now ? { kind: 'once', atMs: date.getTime() } : 'That time has already passed.';
  }
  return `"${text.trim()}" is not a time a routine can run at. Write, for example: daily 08:00, weekdays 08:00, weekly mon 09:00, every 2h, monthly 1 09:00, once 2026-11-14 15:30, or in 20m.`;
}

export function whenFromCadence(cadence: { kind: string; seconds?: number; hour?: number; minute?: number; weekdays?: number[] | null; atMs?: number }): When | null {
  if (cadence.kind === 'interval' && typeof cadence.seconds === 'number') return { kind: 'every', minutes: Math.max(EVERY_MIN_MINUTES, Math.round(cadence.seconds / 60)) };
  if (cadence.kind === 'once' && typeof cadence.atMs === 'number') return { kind: 'once', atMs: cadence.atMs };
  if (cadence.kind !== 'clock' || typeof cadence.hour !== 'number' || typeof cadence.minute !== 'number') return null;
  const at = cadence.hour * 60 + cadence.minute;
  const days = cadence.weekdays?.length ? [...new Set(cadence.weekdays.map((day) => day % 7))].sort() : undefined;
  return days && days.length < 7 ? { kind: 'daily', at, days } : { kind: 'daily', at };
}

const atOn = (day: Date, at: number): number => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, at).getTime();

export function nextRun(when: When, after: number): number | null {
  if (when.kind === 'every') return after + when.minutes * MINUTE;
  if (when.kind === 'once') return when.atMs > after ? when.atMs : null;
  const from = new Date(after);
  if (when.kind === 'daily') {
    for (let ahead = 0; ahead <= 7; ahead++) {
      const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead);
      const at = atOn(day, when.at);
      if (at > after && (!when.days || when.days.includes(day.getDay()))) return at;
    }
    return null;
  }
  for (let ahead = 0; ahead <= 12; ahead++) {
    const first = new Date(from.getFullYear(), from.getMonth() + ahead, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const at = atOn(new Date(first.getFullYear(), first.getMonth(), Math.min(when.day, last)), when.at);
    if (at > after) return at;
  }
  return null;
}

const clock = (at: number): string => `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;

export function whenWords(when: When): string {
  if (when.kind === 'every') return when.minutes % 1440 === 0 ? `every ${when.minutes / 1440} day${when.minutes === 1440 ? '' : 's'}` : when.minutes % 60 === 0 ? `every ${when.minutes / 60} hour${when.minutes === 60 ? '' : 's'}` : `every ${when.minutes} minutes`;
  if (when.kind === 'once') return `once, ${new Date(when.atMs).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
  if (when.kind === 'monthly') return `on day ${when.day} of each month at ${clock(when.at)}`;
  const days = when.days;
  if (!days || days.length === 7) return `every day at ${clock(when.at)}`;
  if (days.join() === '1,2,3,4,5') return `weekdays at ${clock(when.at)}`;
  if (days.join() === '0,6') return `weekends at ${clock(when.at)}`;
  return `${days.map((day) => DAY_WORDS[day]).join(', ')} at ${clock(when.at)}`;
}

export function whenWritten(when: When): string {
  if (when.kind === 'every') return when.minutes % 60 === 0 ? `every ${when.minutes / 60}h` : `every ${when.minutes}m`;
  if (when.kind === 'once') { const d = new Date(when.atMs); return `once ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${clock(d.getHours() * 60 + d.getMinutes())}`; }
  if (when.kind === 'monthly') return `monthly ${when.day} ${clock(when.at)}`;
  const days = when.days;
  if (!days || days.length === 7) return `daily ${clock(when.at)}`;
  if (days.join() === '1,2,3,4,5') return `weekdays ${clock(when.at)}`;
  if (days.join() === '0,6') return `weekends ${clock(when.at)}`;
  return `weekly ${days.map((day) => DAY_NAMES[day]).join(',')} ${clock(when.at)}`;
}

const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
export const routineName = (instruction: string): string => { const words = flat(instruction).replace(/[.!?:;,]+$/, ''); return words.length > 48 ? `${words.slice(0, 47).trimEnd()}…` : words; };

export interface RoutineAsk { when: string; instruction: string }

export function routinesIn(reply: string): { asks: RoutineAsk[]; stops: string[] } {
  const asks: RoutineAsk[] = [];
  const stops: string[] = [];
  let fenced = false;
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const stop = /^(?:[-*>]\s*)?\**STOP ROUTINE:\**\s*(.+)$/i.exec(line);
    if (stop) { const name = flat(stop[1]).replace(/\*+$/, '').trim(); if (name) stops.push(name); continue; }
    const ask = /^(?:[-*>]\s*)?\**ROUTINE:\**\s*([^|]+)\|(.+)$/i.exec(line);
    if (!ask) continue;
    const instruction = flat(ask[2]).replace(/\*+$/, '').trim().slice(0, INSTRUCTION_MAX);
    if (instruction.length >= 3) asks.push({ when: flat(ask[1]), instruction });
  }
  return { asks, stops };
}

export function routineNamed(routines: readonly BotRoutine[], words: string): BotRoutine | null {
  const wanted = flat(words).toLowerCase().replace(/^["'#]+|["'.]+$/g, '');
  if (/^\d{1,2}$/.test(wanted)) return routines[Number(wanted) - 1] ?? null;
  const exact = routines.find((routine) => routine.name.toLowerCase() === wanted);
  if (exact) return exact;
  const holds = routines.filter((routine) => routine.name.toLowerCase().includes(wanted) || routine.instruction.toLowerCase().includes(wanted));
  return holds.length === 1 ? holds[0] : null;
}

export function runText(routine: Pick<BotRoutine, 'name' | 'instruction' | 'when'>): string {
  return `[Routine: ${whenWords(routine.when)}]\n${routine.instruction}`;
}

export function dueRoutines(routines: readonly BotRoutine[], now: number): BotRoutine[] {
  return routines.filter((routine) => routine.enabled && routine.nextAt !== null && routine.nextAt <= now);
}

export function afterRun(routine: BotRoutine, now: number): BotRoutine {
  const nextAt = nextRun(routine.when, now);
  return { ...routine, lastAt: now, nextAt, enabled: nextAt !== null && routine.enabled };
}

export function routinesContext(routines: readonly BotRoutine[]): string {
  const list = routines.length
    ? `Your routines (prompts you run on your own; each is said to you here when its time comes):\n${routines.map((routine, at) => `${at + 1}. ${whenWritten(routine.when)} | ${routine.instruction}${routine.enabled ? '' : ' (paused)'}`).join('\n')}`
    : 'You have no routines yet.';
  return `${list}\nTo start a routine or a reminder, write a line of its own: "ROUTINE: <when> | <what to do>", where <when> is one of: daily 08:00, weekdays 08:00, weekends 10:00, weekly mon,thu 09:00, monthly 1 09:00, every 2h, every 30m (never closer than 15 minutes), once 2026-11-14 15:30, in 20m. Times are your owner's local time. To stop one, write "STOP ROUTINE: <its number or the start of its text>". Say in your answer what you scheduled or stopped.`;
}
