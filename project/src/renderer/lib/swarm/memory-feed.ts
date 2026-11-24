import { boundedHead, rendererByteBudgets } from '../byte-budget';
import type { MemoryChange } from '../../../shared/types';
import {
  matchMemoryAuthor, memoryChangeDetail, memoryChangeKey, memoryChangeSummary, memoryChangeVerb,
  stripBrackets, type MemoryAuthorCandidate,
} from '../memory/changes';


export interface SwarmMemoryEntry {
  key: string;
  when: number;
  at: string;
  hub: string;
  title: string;
  kind: MemoryChange['kind'];
  by: string;
  agentId: string | null;
  agentLabel: string | null;
  verb: string;
  summary: string;
  detail: string;
  links: string[];
}

export const SWARM_MEMORY_MAX = 80;

export function swarmMemoryEntry<T extends MemoryAuthorCandidate>(
  change: MemoryChange,
  agents: readonly T[],
): SwarmMemoryEntry | null {
  const ownKeeper = (change.by ?? '').trim().toLowerCase() === 'spaleswarm';
  const agent = ownKeeper ? null : matchMemoryAuthor(change.by, agents);
  if (!agent && !ownKeeper) return null;
  return {
    key: memoryChangeKey(change),
    when: change.when,
    at: change.at,
    hub: change.hub,
    title: change.title,
    kind: change.kind,
    by: change.by,
    agentId: agent ? agent.id : 'swarm',
    agentLabel: agent ? agent.label : 'SpaleSwarm',
    verb: memoryChangeVerb(change.kind),
    summary: memoryChangeSummary(change),
    detail: memoryChangeDetail(change),
    links: (change.links ?? []).map(stripBrackets).filter(Boolean),
  };
}

export function swarmMemoryEntries<T extends MemoryAuthorCandidate>(
  changes: readonly MemoryChange[],
  agents: readonly T[],
  since: number,
): SwarmMemoryEntry[] {
  const out: SwarmMemoryEntry[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    if (!change || change.when < since) continue;
    const entry = swarmMemoryEntry(change, agents);
    if (!entry || seen.has(entry.key)) continue;
    seen.add(entry.key);
    out.push(entry);
  }
  out.sort((a, b) => b.when - a.when);
  return boundedHead(out, SWARM_MEMORY_MAX, rendererByteBudgets().feedCacheBytes);
}

export function foldSwarmMemory(
  previous: readonly SwarmMemoryEntry[],
  entry: SwarmMemoryEntry | null,
): readonly SwarmMemoryEntry[] {
  if (!entry) return previous;
  if (previous.some((e) => e.key === entry.key)) return previous;
  const next = [entry, ...previous];
  next.sort((a, b) => b.when - a.when);
  return boundedHead(next, SWARM_MEMORY_MAX, rendererByteBudgets().feedCacheBytes);
}

export function swarmMemoryUnread(entries: readonly SwarmMemoryEntry[], lastReadAt: number): number {
  let n = 0;
  for (const e of entries) if (e.when > lastReadAt) n += 1;
  return n;
}

export function swarmMemoryEmptyLine(hasHub: boolean): string {
  return hasHub
    ? 'Nothing has been written to memory since this swarm started.'
    : 'No project or global memory hub is registered, so there is nowhere for the agents to write yet.';
}


export const MEMORY_CARD_W = 226;
export const MEMORY_CARD_H = 116;
export const MEMORY_CARD_GAP = 12;

export interface MemoryCardSpot {
  x: number;
  y: number;
  place: 'above' | 'below';
}

export interface MemoryCardViewport {
  originX: number;
  originY: number;
  zoom: number;
  w: number;
  h: number;
}

export function memoryCardViewport(
  stage: { w: number; h: number },
  board: number,
  zoom: number,
  pan: { x: number; y: number },
): MemoryCardViewport {
  return {
    originX: stage.w / 2 - (board / 2) * zoom + pan.x,
    originY: stage.h / 2 - (board / 2) * zoom + pan.y,
    zoom,
    w: stage.w,
    h: stage.h,
  };
}

export function memoryCardSpot(
  p: { x: number; y: number },
  half: { hw: number; hh: number },
  board: number,
  card: { w: number; h: number } = { w: MEMORY_CARD_W, h: MEMORY_CARD_H },
  gap: number = MEMORY_CARD_GAP,
  view?: MemoryCardViewport | null,
): MemoryCardSpot {
  if (!view || !(view.zoom > 0) || !(view.w > 0) || !(view.h > 0)) {
    const above = p.y - half.hh - gap - card.h >= 0;
    const halfW = card.w / 2;
    return {
      x: Math.min(Math.max(p.x, halfW), Math.max(halfW, board - halfW)),
      y: above ? p.y - half.hh - gap : p.y + half.hh + gap,
      place: above ? 'above' : 'below',
    };
  }

  const z = view.zoom;
  const sx = view.originX + p.x * z;
  const sy = view.originY + p.y * z;
  const hh = half.hh * z;
  const cw = card.w * z;
  const ch = card.h * z;
  const g = gap * z;

  const roomAbove = sy - hh - g;
  const roomBelow = view.h - (sy + hh + g);
  const place: 'above' | 'below' = roomAbove >= ch
    ? 'above'
    : roomBelow >= ch ? 'below' : (roomAbove >= roomBelow ? 'above' : 'below');

  let ay = place === 'above' ? sy - hh - g : sy + hh + g;
  if (place === 'above') {
    if (ay - ch < 0) ay = Math.min(ch, view.h);
    if (ay > view.h) ay = view.h;
  } else {
    if (ay + ch > view.h) ay = Math.max(0, view.h - ch);
  }

  const halfW = cw / 2;
  const ax = view.w >= cw ? Math.min(Math.max(sx, halfW), view.w - halfW) : view.w / 2;
  return { x: (ax - view.originX) / z, y: (ay - view.originY) / z, place };
}
