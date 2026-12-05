import { KIND_RANK } from './types';
import type {
  NotifyDecision,
  NotifyEntry,
  NotifyKind,
  NotifySignal,
  NotifySource,
  NotifyTarget,
  NotifyWorld,
} from './types';



export const DEDUPE_MS = 6_000;

export const BURST_WINDOW_MS = 8_000;

export const OWN_ACTION_MS = 5_000;

export const SPACING_MS = 2_100;

export const HISTORY_TTL_MS = 24 * 60 * 60 * 1_000;

export function ttlFor(kind: NotifyKind): number | null {
  switch (kind) {
    case 'needs-input': return null;
    case 'error': return 12_000;
    case 'completed': return 7_000;
    case 'info': default: return 5_000;
  }
}

interface Burst {
  openedAt: number;
  held: NotifySignal[];
  subjects: Set<string>;
}

export interface GateState {
  seen: Map<string, { at: number; words: string }>;
  events: Map<string, number>;
  bursts: Map<string, Burst>;
  ownActions: Map<string, number>;
  lastEmitAt: number;
}

export function newGateState(): GateState {
  return { seen: new Map(), events: new Map(), bursts: new Map(), ownActions: new Map(), lastEmitAt: 0 };
}

function dedupeKey(s: NotifySignal): string {
  return `${s.source}:${s.subject}:${s.kind}`;
}

function words(s: NotifySignal): string {
  return `${s.actor} ${s.predicate}|${s.body ?? ''}`;
}

function collapseKey(s: NotifySignal): string | null {
  if (!s.collapseNoun) return null;
  return `${s.source}:${s.kind}:${s.collapseNoun}`;
}

function ownActionKey(source: NotifySource, subject: string): string {
  return `${source}:${subject}`;
}

export function noteOwnAction(
  state: GateState,
  source: NotifySource,
  subject: string,
  now: number,
): void {
  state.ownActions.set(ownActionKey(source, subject), now);
}

function toEntry(s: NotifySignal, count: number): NotifyEntry {
  return {
    source: s.source,
    kind: s.kind,
    actor: s.actor,
    predicate: s.predicate,
    title: `${s.actor} ${s.predicate}`,
    body: s.body,
    tone: s.tone ?? 'neutral',
    target: s.target,
    count,
    extra: s.extra,
  };
}

function rollupPredicate(held: NotifySignal[], kind: NotifyKind): string {
  const first = held[0].predicate;
  if (held.every((h) => h.predicate === first)) return first;
  switch (kind) {
    case 'needs-input': return 'are waiting on you';
    case 'error': return 'failed';
    case 'completed': return 'finished';
    case 'info': default: return 'have updates';
  }
}

function toRollup(held: NotifySignal[]): NotifyEntry {
  const s = held[0];
  const noun = s.collapseNoun ?? 'items';
  const names = held.map((h) => h.actor);
  return {
    source: s.source,
    kind: s.kind,
    actor: `${held.length} ${noun}`,
    predicate: rollupPredicate(held, s.kind),
    title: `${held.length} ${noun} ${rollupPredicate(held, s.kind)}`,
    body: names.join(', '),
    tone: 'neutral',
    target: s.target ? { surface: s.target.surface, workspaceId: s.target.workspaceId } : undefined,
    count: held.length,
  };
}

export function admit(
  signal: NotifySignal,
  world: NotifyWorld,
  state: GateState,
): NotifyDecision {
  const { now } = world;
  const blocking = signal.kind === 'needs-input';

  if (!world.sourceEnabled(signal.source)) {
    return { deliver: false, reason: 'source-off' };
  }

  if (!world.enabled && !blocking) {
    return { deliver: false, reason: 'kind-off' };
  }

  const messageId = signal.target?.messageId;
  if (messageId) {
    const event = JSON.stringify([signal.source, signal.target?.workspaceId, messageId]);
    if (state.events.has(event)) return { deliver: false, reason: 'duplicate' };
    state.events.set(event, now);
    while (state.events.size > 4096) state.events.delete(state.events.keys().next().value!);
  }

  const dk = dedupeKey(signal);
  const w = words(signal);
  const prior = state.seen.get(dk);
  if (prior && prior.words === w && now - prior.at < DEDUPE_MS) {
    return { deliver: false, reason: 'duplicate' };
  }

  if (!blocking) {
    const own = state.ownActions.get(ownActionKey(signal.source, signal.subject));
    if (signal.bySelf === true || (own !== undefined && now - own < OWN_ACTION_MS)) {
      return { deliver: false, reason: 'own-action' };
    }

    if (world.isWatching(signal.target)) {
      return { deliver: false, reason: 'looking-at-it' };
    }
  }

  state.seen.set(dk, { at: now, words: w });

  const ck = blocking ? null : collapseKey(signal);
  if (ck) {
    const open = state.bursts.get(ck);
    if (open && now - open.openedAt < BURST_WINDOW_MS) {
      if (open.subjects.has(dk)) return { deliver: false, reason: 'same-subject' };
      open.subjects.add(dk);
      open.held.push(signal);
      return { deliver: false, reason: 'collapsing' };
    }
    state.bursts.set(ck, { openedAt: now, held: [], subjects: new Set([dk]) });
  }

  return { deliver: true, entry: toEntry(signal, 1) };
}

export function dueRollups(state: GateState, now: number): NotifyEntry[] {
  const out: NotifyEntry[] = [];
  for (const [key, burst] of state.bursts) {
    if (now - burst.openedAt < BURST_WINDOW_MS) continue;
    state.bursts.delete(key);
    if (burst.held.length === 0) continue;
    if (burst.held.length === 1) out.push(toEntry(burst.held[0], 1));
    else out.push(toRollup(burst.held));
  }
  return out;
}


export function prune(state: GateState, now: number): void {
  for (const [k, at] of state.events) if (now - at > HISTORY_TTL_MS) state.events.delete(k);
  for (const [k, v] of state.seen) if (now - v.at > DEDUPE_MS * 4) state.seen.delete(k);
  for (const [k, v] of state.ownActions) if (now - v > OWN_ACTION_MS * 4) state.ownActions.delete(k);
}

export function nextEmitAt(state: GateState, kind: NotifyKind, now: number): number {
  if (kind === 'needs-input') return now;
  return Math.max(now, state.lastEmitAt + SPACING_MS);
}

export function strongestKind(kinds: NotifyKind[]): NotifyKind | null {
  let best: NotifyKind | null = null;
  let rank = 0;
  for (const k of kinds) {
    if (KIND_RANK[k] > rank) { rank = KIND_RANK[k]; best = k; }
  }
  return best;
}

export function surfaceTarget(surface: NotifySource, workspaceId?: string): NotifyTarget {
  return { surface, workspaceId };
}
