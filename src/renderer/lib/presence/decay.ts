export const PRESENCE_ACTIVE_MS = 8_000;
export const PRESENCE_RECENT_MS = 45_000;
export const PRESENCE_GONE_MS = 120_000;

export const PRESENCE_TINT_MS = 4_000;
export const PRESENCE_FLAG_MS = 8_000;

export type PresenceTier = 'active' | 'recent' | 'fading' | 'gone';

export function tierAt(at: number, now: number): PresenceTier {
  const age = now - at;
  if (age < PRESENCE_ACTIVE_MS) return 'active';
  if (age < PRESENCE_RECENT_MS) return 'recent';
  if (age < PRESENCE_GONE_MS) return 'fading';
  return 'gone';
}

export function isLive(at: number, now: number): boolean {
  return tierAt(at, now) !== 'gone';
}

export function fadeFraction(at: number, now: number, span: number): number {
  if (span <= 0) return 0;
  const left = 1 - (now - at) / span;
  return left > 1 ? 1 : left < 0 ? 0 : left;
}

export function fadeLeftMs(at: number, now: number, span: number): number {
  const age = now - at;
  if (age <= 0) return span;
  if (age >= span) return 0;
  return span - age;
}
