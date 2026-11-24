import { SWARM_MEMORY_MAX, type SwarmMemoryEntry } from './memory-feed';
import type { MemoryChange } from '../../../shared/types';
import { createPaneHistory, historyText as text } from './pane-history';

const KINDS = new Set<MemoryChange['kind']>(['created', 'updated', 'linked', 'renamed', 'deleted']);

export function parseMemoryEntry(value: unknown): SwarmMemoryEntry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const key = text(raw.key, 400);
  const title = text(raw.title, 300);
  const by = text(raw.by, 120);
  const verb = text(raw.verb, 80);
  const when = raw.when;
  if (!key || !title || !by || !verb) return null;
  if (typeof when !== 'number' || !Number.isFinite(when) || when < 0) return null;
  if (!KINDS.has(raw.kind as MemoryChange['kind'])) return null;
  const links = Array.isArray(raw.links)
    ? raw.links.map((value) => text(value, 300)).filter((value): value is string => !!value).slice(0, 24)
    : [];
  return {
    key, when: Math.floor(when), at: text(raw.at, 40) ?? '', hub: text(raw.hub, 4_000) ?? '',
    title, kind: raw.kind as MemoryChange['kind'], by,
    agentId: text(raw.agentId, 128) ?? null, agentLabel: text(raw.agentLabel, 120) ?? null,
    verb, summary: text(raw.summary, 2_000) ?? '', detail: text(raw.detail, 2_000) ?? '', links,
  };
}

const history = createPaneHistory<SwarmMemoryEntry>({
  file: 'memory.jsonl',
  parse: parseMemoryEntry,
  keyOf: (entry) => entry.key,
  order: (a, b) => (b.when - a.when) || a.key.localeCompare(b.key),
  cap: SWARM_MEMORY_MAX,
  keep: 'head',
});

export const memoryLogPath = history.path;
export const parseMemoryLog = history.parseLog;
export const serializeMemoryLog = history.serializeLog;
export const loadSavedMemory = history.load;
export const saveMemory = history.save;
