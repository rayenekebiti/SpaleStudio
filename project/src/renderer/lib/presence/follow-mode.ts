import { HOOK_MATCH_MS, isInside, normPath } from './ingest';
import type { PresenceSignal } from './types';

export const WRITER_WINDOW_MS = 6_000;
export const QUIET_MS = 1_800;
export const HOLD_MS = 650;
export const WRITER_TICK_MS = 250;
export const UNKNOWN_WRITE_WEIGHT = 80;
export const WRITE_ACTIVITY_CAP = 256;

export interface WriteActivity {
  agentId: string;
  path: string;
  at: number;
  weight: number;
  source: 'hook' | 'watch' | 'tool';
  kind?: 'read' | 'write';
}

export interface FollowClock {
  current: string | null;
  currentPath?: string;
  lastSwitchAt: number;
  mode: 'pinned' | 'writer';
  paused: boolean;
}

export function writeWeight(signal: PresenceSignal): number {
  if (signal.kind === 'read') return 0;
  const edit = signal.edit;
  if (!edit) return UNKNOWN_WRITE_WEIGHT;
  if (edit.tool === 'Write') return Math.max(1, edit.insertedLength ?? UNKNOWN_WRITE_WEIGHT);
  if (edit.tool === 'MultiEdit') return Math.max(1, edit.inserted.reduce((sum, text) => sum + text.length, 0));
  return Math.max(1, edit.inserted.length);
}

export function recordWrites(
  previous: readonly WriteActivity[], signals: readonly PresenceSignal[], now: number,
): WriteActivity[] {
  const next = previous.filter((item) => now - item.at < WRITER_WINDOW_MS && item.at <= now);
  for (const signal of signals) {
    const path = normPath(signal.path);
    if (signal.kind === 'gone') {
      for (let i = next.length - 1; i >= 0; i--) if (next[i].path === path) next.splice(i, 1);
      continue;
    }
    if (!signal.agentId || (signal.kind !== 'edit' && signal.kind !== 'write' && signal.kind !== 'read')) continue;
    if (signal.confidence === 'unattributed' || now - signal.at >= WRITER_WINDOW_MS || signal.at > now + 1_000) continue;
    const at = Math.min(signal.at, now);
    const kind = signal.kind === 'read' ? 'read' : 'write';
    let counterpart = -1;
    let nearest = HOOK_MATCH_MS + 1;
    for (let i = 0; i < next.length; i++) {
      const item = next[i];
      const distance = Math.abs(item.at - at);
      if (item.path === path && (item.kind ?? 'write') === kind && item.source !== signal.source && distance < nearest) {
        counterpart = i;
        nearest = distance;
      }
    }
    if (counterpart >= 0) {
      if (signal.source === 'watch') continue;
      next.splice(counterpart, 1);
    }
    if (next.some((item) => item.path === path && (item.kind ?? 'write') === kind && item.agentId === signal.agentId && item.source === signal.source
      && (item.at === at || (signal.source === 'watch' && Math.abs(item.at - at) < 300)))) continue;
    next.push({ agentId: signal.agentId, path, at, weight: writeWeight(signal), source: signal.source, kind });
  }
  return next.sort((a, b) => a.at - b.at).slice(-WRITE_ACTIVITY_CAP);
}

export function nextFollow(
  clock: FollowClock, activity: readonly WriteActivity[], now: number, liveAgentIds: ReadonlySet<string>, root?: string | null,
): string | null {
  if (clock.mode !== 'writer' || clock.paused) return clock.current;
  const active = activity.filter(item => item.kind !== 'read' && liveAgentIds.has(item.agentId)
    && item.at <= now && now - item.at < WRITER_WINDOW_MS
    && (!root || isInside(root, item.path)));
  active.sort((a, b) => b.at - a.at
    || Number(b.agentId === clock.current) - Number(a.agentId === clock.current)
    || a.agentId.localeCompare(b.agentId));
  return active[0]?.agentId ?? (clock.current && liveAgentIds.has(clock.current) && (!root || !clock.currentPath || isInside(root, clock.currentPath)) ? clock.current : null);
}
