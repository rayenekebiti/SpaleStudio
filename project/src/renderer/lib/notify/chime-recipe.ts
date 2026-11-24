import type { NotifyKind } from './types';

export interface Voice {
  frequency: number;
  endFrequency: number;
  startOffsetMs: number;
  durationMs: number;
  gain: number;
}
export const MASTER_GAIN = 0.22;
export const REFERENCE_VOLUME = 0.5;
export const CHIME_MIN_GAP_MS = 600;
export const CHIME_RECIPE: Record<NotifyKind, Voice[]> = {
  completed: [{ frequency: 480, endFrequency: 960, startOffsetMs: 0, durationMs: 260, gain: 0.42 }],
  error: [{ frequency: 420, endFrequency: 210, startOffsetMs: 0, durationMs: 320, gain: 0.4 }],
  'needs-input': [
    { frequency: 640, endFrequency: 640, startOffsetMs: 0, durationMs: 100, gain: 0.38 },
    { frequency: 640, endFrequency: 640, startOffsetMs: 180, durationMs: 100, gain: 0.38 },
  ],
  info: [{ frequency: 720, endFrequency: 600, startOffsetMs: 0, durationMs: 110, gain: 0.2 }],
};
export function chimeDurationMs(kind: NotifyKind): number {
  return Math.max(...CHIME_RECIPE[kind].map(v => v.startOffsetMs + v.durationMs)) + 20;
}
