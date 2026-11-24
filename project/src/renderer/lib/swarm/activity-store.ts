import { MAX_ACTIVITY_ENTRIES, type ActivityEntry, type ActivityKind, type ActivityTone, type ActivityActor, type ActivityLink } from './activity-log';
import type { SwarmRole } from './types';
import { createPaneHistory, historyText as text, type HistorySwarm } from './pane-history';

export type { HistorySwarm as ActivitySwarm };

const KINDS = new Set<ActivityKind>(['started', 'working', 'finished', 'closed', 'error', 'mail', 'goal', 'task', 'note', 'subagent']);
const TONES = new Set<ActivityTone>(['role', 'good', 'bad', 'warn', 'info', 'quiet']);
const ACTORS = new Set<ActivityActor>(['agent', 'operator', 'system']);
const ROLES = new Set<SwarmRole>(['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom']);

function link(value: unknown): ActivityLink | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as { kind?: unknown; agentId?: unknown; tab?: unknown };
  if (raw.kind === 'agent') {
    const agentId = text(raw.agentId, 128);
    return agentId ? { kind: 'agent', agentId } : undefined;
  }
  if (raw.kind === 'tab' && (raw.tab === 'plan' || raw.tab === 'messages')) return { kind: 'tab', tab: raw.tab };
  return undefined;
}

export function parseActivityEntry(value: unknown): ActivityEntry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 200);
  const at = raw.at;
  const actorLabel = text(raw.actorLabel, 120);
  const predicate = text(raw.predicate, 200);
  if (!id || !actorLabel || !predicate) return null;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return null;
  if (!KINDS.has(raw.kind as ActivityKind) || !TONES.has(raw.tone as ActivityTone)) return null;
  if (!ACTORS.has(raw.actor as ActivityActor) || !ROLES.has(raw.role as SwarmRole)) return null;
  const entry: ActivityEntry = {
    id, at: Math.floor(at), kind: raw.kind as ActivityKind, tone: raw.tone as ActivityTone,
    actorLabel, role: raw.role as SwarmRole, actor: raw.actor as ActivityActor, predicate,
  };
  const agentId = text(raw.agentId, 128);
  if (agentId) entry.agentId = agentId;
  const object = text(raw.object, 400);
  if (object) entry.object = object;
  const detail = text(raw.detail, 2_000);
  if (detail) entry.detail = detail;
  const target = link(raw.link);
  if (target) entry.link = target;
  const collapse = raw.collapse as { key?: unknown; label?: unknown } | undefined;
  const key = text(collapse?.key, 64);
  const label = text(collapse?.label, 120);
  if (key && label) entry.collapse = { key, label };
  return entry;
}

const history = createPaneHistory<ActivityEntry>({
  file: 'activity.jsonl',
  parse: parseActivityEntry,
  keyOf: (entry) => entry.id,
  order: (a, b) => (a.at - b.at) || a.id.localeCompare(b.id),
  cap: MAX_ACTIVITY_ENTRIES,
  keep: 'tail',
});

export const activityLogPath = history.path;
export const parseActivityLog = history.parseLog;
export const serializeActivityLog = history.serializeLog;
export const loadSavedActivity = history.load;
export const saveActivity = history.save;
export { flushPaneHistory as flushActivity } from './pane-history';
