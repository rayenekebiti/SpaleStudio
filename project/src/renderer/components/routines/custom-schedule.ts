import { cadenceError, localDateParts, localDateValue, type Cadence } from './cadence';

export type ScheduleRepeat = 'once' | 'daily' | 'weekdays' | 'weekends' | 'days';
export interface CustomScheduleDraft {
  date: string;
  hour: string;
  minute: string;
  second: string;
  repeat: ScheduleRepeat;
  days: number[];
}

const pad = (value: number) => String(value).padStart(2, '0');
const equals = (a: number[], b: number[]) => a.length === b.length && a.every(day => b.includes(day));

export function scheduleDraftFromCadence(cadence: Cadence, nowMs: number): CustomScheduleDraft {
  const clock = cadence.kind === 'clock' ? cadence : null;
  const date = new Date(cadence.kind === 'once' ? cadence.atMs : nowMs + 60_000);
  const days = clock?.weekdays ?? [];
  const repeat: ScheduleRepeat = cadence.kind === 'once' ? 'once' : days.length === 0 ? 'daily'
    : equals(days, [1, 2, 3, 4, 5]) ? 'weekdays' : equals(days, [6, 7]) ? 'weekends' : 'days';
  return {
    date: clock?.startDate ?? localDateValue(date),
    hour: pad(clock?.hour ?? date.getHours()), minute: pad(clock?.minute ?? date.getMinutes()),
    second: pad(clock?.second ?? (cadence.kind === 'once' ? date.getSeconds() : 0)),
    repeat, days: days.length ? [...days] : [1, 2, 3, 4, 5],
  };
}

export function cadenceFromScheduleDraft(draft: CustomScheduleDraft, nowMs: number): { cadence: Cadence | null; error: string | null } {
  const parts = localDateParts(draft.date);
  if (!parts) return { cadence: null, error: 'Choose a valid date.' };
  const fields = [draft.hour, draft.minute, draft.second];
  if (fields.some(value => !/^\d{1,2}$/.test(value))) return { cadence: null, error: 'Enter hours, minutes and seconds.' };
  const [hour, minute, second] = fields.map(Number);
  if (hour > 23 || minute > 59 || second > 59) return { cadence: null, error: 'Use hours 0-23, minutes 0-59 and seconds 0-59.' };
  let cadence: Cadence;
  if (draft.repeat === 'once') {
    const local = new Date(parts.year, parts.month - 1, parts.day, hour, minute, second, 0);
    if (local.getFullYear() !== parts.year || local.getMonth() !== parts.month - 1 || local.getDate() !== parts.day
      || local.getHours() !== hour || local.getMinutes() !== minute || local.getSeconds() !== second) {
      return { cadence: null, error: 'That time does not exist on this date in your time zone. Choose another time.' };
    }
    cadence = { kind: 'once', atMs: local.getTime() };
  } else {
    const weekdays = draft.repeat === 'daily' ? null : draft.repeat === 'weekdays' ? [1, 2, 3, 4, 5]
      : draft.repeat === 'weekends' ? [6, 7] : [...new Set(draft.days)].sort((a, b) => a - b);
    cadence = { kind: 'clock', hour, minute, second, weekdays, startDate: draft.date };
  }
  return { cadence, error: cadenceError(cadence, nowMs) };
}
