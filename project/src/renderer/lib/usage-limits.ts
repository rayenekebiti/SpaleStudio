import type { UsageWindow } from '../../shared/types';

// The pace and duration rules follow T3 Code (packages/shared/src/usageLimits.ts),
// Copyright (c) 2026 T3 Tools Inc., MIT licence.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type LimitPace = 'ahead' | 'on' | 'under';

export function elapsedShare(window: UsageWindow, now: number): number | null {
  if (window.resetsAt === undefined || window.windowMinutes === undefined) return null;
  const length = window.windowMinutes * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (window.resetsAt - now)) / length));
}

export function paceOf(window: UsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  if (elapsed === null) return null;
  const gap = window.usedPercent - elapsed * 100;
  return gap > 5 ? 'ahead' : gap < -5 ? 'under' : 'on';
}

export function formatDuration(ms: number): string {
  const left = Math.max(0, ms);
  const days = Math.floor(left / DAY);
  const hours = Math.floor((left % DAY) / HOUR);
  const minutes = Math.floor((left % HOUR) / MINUTE);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function resetsIn(window: UsageWindow, now: number): string | null {
  if (window.resetsAt === undefined) return null;
  if (window.resetsAt <= now) return 'Resets now';
  if (window.resetsAt - now < MINUTE) return 'Resets in a moment';
  return `Resets in ${formatDuration(window.resetsAt - now)}`;
}

export function isExhausted(window: UsageWindow, now: number): boolean {
  return window.usedPercent >= 100 && (window.resetsAt === undefined || window.resetsAt > now);
}

export type LimitTone = 'calm' | 'near' | 'out';

export function toneOf(window: UsageWindow, now: number): LimitTone {
  return isExhausted(window, now) ? 'out' : window.usedPercent >= 80 ? 'near' : 'calm';
}

export function headline(windows: UsageWindow[], one: boolean): UsageWindow[] {
  const main = windows.filter(window => window.kind !== 'monthly' && !window.label.includes('·'));
  const pool = main.length ? main : windows;
  if (!one) return pool.slice(0, 2);
  return pool.length ? [pool.reduce((top, window) => window.usedPercent > top.usedPercent ? window : top)] : [];
}
