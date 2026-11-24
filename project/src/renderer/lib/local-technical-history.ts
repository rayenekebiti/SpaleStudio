import { LIFECYCLE_SCHEMA, type LifecycleEvent } from '../../shared/lifecycle-journal';
import { LAUNCH_FIELDS, STARTUP_FIELDS, SESSION_FIELDS, LAUNCH_PHASES, CLI_KINDS, SHELL_KINDS, ROLE_KINDS, FAILURE_KINDS } from './launch-metrics';

export const LOCAL_HISTORY_CAPACITY = 10_000;
export const LOCAL_HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY = 'spale.local-technical-history.v1';
const MAX_BYTES = 3_000_000;
export const TERMINAL_STAGES = ['mount', 'unmount', 'initial-fit-attempt', 'initial-fit', 'first-paint', 'history-ready', 'fit', 'start-request', 'start-queued', 'start-ack', 'start-failed', 'resize-request', 'visibility'] as const;
export type TerminalStage = typeof TERMINAL_STAGES[number];
export interface TechnicalGeometry {
  cols?: number; rows?: number; width?: number; height?: number;
  dpr100?: number; fontSize100?: number; lineHeight100?: number; visible?: boolean; fontReady?: boolean;
}
export interface LocalTechnicalEvent {
  seq: number; at: number; run: number; entity: LifecycleEvent['entity']; action: LifecycleEvent['action'];
  ref: number; owner?: number; kind?: LifecycleEvent['kind']; phase?: LifecycleEvent['phase'];
  mount?: number; stage?: TerminalStage; geometry?: TechnicalGeometry;
}
export interface LocalMetricRecord { at: number; run: number; k: 0 | 1 | 2; v: number[] }
export const LOCAL_METRICS_CAPACITY = 50;
const METRIC_LENGTHS = [LAUNCH_FIELDS.length, STARTUP_FIELDS.length, SESSION_FIELDS.length] as const;
export const METRICS_LEGEND = { kinds: ['launch', 'startup', 'session'], launch: LAUNCH_FIELDS, startup: STARTUP_FIELDS, session: SESSION_FIELDS,
  phases: LAUNCH_PHASES, cli: CLI_KINDS, shell: SHELL_KINDS, role: ROLE_KINDS, failure: FAILURE_KINDS } as const;
export interface LocalTechnicalSnapshot {
  schema: 1; enabled: boolean; capacity: number; maxAgeMs: number; total: number; omitted: number;
  events: LocalTechnicalEvent[]; latestGeometry: LocalTechnicalEvent[]; storageAvailable: boolean;
  metrics: LocalMetricRecord[]; metricsLegend: typeof METRICS_LEGEND;
}
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const integer = (v: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max ? v : undefined;
function sanitizeEvent(raw: unknown, now: number): LocalTechnicalEvent | undefined {
  const v = object(raw), seq = integer(v.seq), at = integer(v.at), run = integer(v.run), ref = integer(v.ref);
  if (!seq || at === undefined || at > now + 60_000 || at < now - LOCAL_HISTORY_MAX_AGE_MS || !run || ref === undefined
    || !(LIFECYCLE_SCHEMA.entities as readonly unknown[]).includes(v.entity)
    || !(LIFECYCLE_SCHEMA.actions as readonly unknown[]).includes(v.action)) return;
  const event: LocalTechnicalEvent = { seq, at, run, ref, entity: v.entity as LocalTechnicalEvent['entity'], action: v.action as LocalTechnicalEvent['action'] };
  for (const field of ['owner', 'mount'] as const) { const n = integer(v[field]); if (n !== undefined) event[field] = n; }
  if ((LIFECYCLE_SCHEMA.kinds as readonly unknown[]).includes(v.kind)) event.kind = v.kind as LocalTechnicalEvent['kind'];
  if ((LIFECYCLE_SCHEMA.phases as readonly unknown[]).includes(v.phase)) event.phase = v.phase as LocalTechnicalEvent['phase'];
  if ((TERMINAL_STAGES as readonly unknown[]).includes(v.stage)) event.stage = v.stage as TerminalStage;
  const g = object(v.geometry), geometry: TechnicalGeometry = {};
  for (const field of ['cols', 'rows', 'width', 'height', 'dpr100', 'fontSize100', 'lineHeight100'] as const) {
    const n = integer(g[field], 100_000); if (n !== undefined) geometry[field] = n;
  }
  if (typeof g.visible === 'boolean') geometry.visible = g.visible;
  if (typeof g.fontReady === 'boolean') geometry.fontReady = g.fontReady;
  if (Object.keys(geometry).length) event.geometry = geometry;
  return event;
}

function sanitizeMetric(raw: unknown, now: number): LocalMetricRecord | undefined {
  const v = object(raw), at = integer(v.at), run = integer(v.run), k = v.k;
  if (at === undefined || at > now + 60_000 || at < now - LOCAL_HISTORY_MAX_AGE_MS || !run || (k !== 0 && k !== 1 && k !== 2) || !Array.isArray(v.v) || v.v.length !== METRIC_LENGTHS[k]) return;
  const values: number[] = [];
  for (const n of v.v) { const x = integer(n, 10_000_000_000); if (x === undefined) return; values.push(x); }
  return { at, run, k, v: values };
}

export function createLocalTechnicalHistory(storage?: StoragePort, now: () => number = Date.now) {
  let enabled = false, initialized = false, total = 0, run = 0, available = !!storage;
  let events: LocalTechnicalEvent[] = [];
  let metrics: LocalMetricRecord[] = [];
  const pruneMetrics = () => { const cutoff = now() - LOCAL_HISTORY_MAX_AGE_MS; while (metrics.length && (metrics[0].at < cutoff || metrics.length > LOCAL_METRICS_CAPACITY)) metrics.shift(); };
  const latest = new Map<string, LocalTechnicalEvent>();
  const prune = () => { const cutoff = now() - LOCAL_HISTORY_MAX_AGE_MS; let expired = 0; while (expired < events.length && events[expired].at < cutoff) expired++; const remove = Math.max(expired, events.length - LOCAL_HISTORY_CAPACITY); if (remove > 0) events.splice(0, remove); };
  const load = () => {
    try {
      const raw = storage?.getItem(STORAGE_KEY);
      if (!raw || raw.length > MAX_BYTES) return;
      const data = object(JSON.parse(raw)); if (data.schema !== 1 || !Array.isArray(data.events)) return;
      total = integer(data.total) ?? 0;
      let previous = 0;
      for (const item of data.events.slice(-LOCAL_HISTORY_CAPACITY)) {
        const event = sanitizeEvent(item, now());
        if (!event || event.seq <= previous || event.seq > total) continue;
        previous = event.seq; events.push(event); run = Math.max(run, event.run);
      }
      if (Array.isArray(data.metrics)) for (const item of data.metrics.slice(-LOCAL_METRICS_CAPACITY)) {
        const metric = sanitizeMetric(item, now()); if (metric) { metrics.push(metric); run = Math.max(run, metric.run); }
      }
    } catch { available = false; }
  };
  const api = {
    get enabled() { return enabled; },
    setEnabled(next: boolean): void {
      if (next === enabled && initialized) return;
      initialized = true; enabled = next;
      if (next) { load(); run++; }
      else { api.clear(); }
    },
    append(input: Omit<LocalTechnicalEvent, 'seq' | 'at' | 'run'>): void {
      if (!enabled) return;
      const event = sanitizeEvent({ ...input, seq: total + 1, at: now(), run }, now());
      if (!event) return;
      total++; events.push(event); prune();
      const key = `${run}:${event.ref}:${event.mount ?? 0}`;
      if (event.action === 'removed') { for (const [id, item] of latest) if (item.run === run && item.ref === event.ref) latest.delete(id); }
      else if (event.stage === 'unmount') latest.delete(key);
      else if (event.geometry) { latest.set(key, event); if (latest.size > 256) latest.delete(latest.keys().next().value!); }
    },
    appendMetric(k: 0 | 1 | 2, values: readonly number[]): LocalMetricRecord | undefined {
      if (!enabled) return;
      const metric = sanitizeMetric({ at: now(), run, k, v: values }, now());
      if (!metric) return;
      metrics.push(metric); pruneMetrics();
      return metric;
    },
    read(): LocalTechnicalSnapshot {
      prune(); pruneMetrics();
      for (const [key, event] of latest) if (event.at < now() - LOCAL_HISTORY_MAX_AGE_MS) latest.delete(key);
      return JSON.parse(JSON.stringify({ schema: 1, enabled, capacity: LOCAL_HISTORY_CAPACITY, maxAgeMs: LOCAL_HISTORY_MAX_AGE_MS,
        total, omitted: Math.max(0, total - events.length), events, latestGeometry: [...latest.values()], storageAvailable: available,
        metrics, metricsLegend: METRICS_LEGEND })) as LocalTechnicalSnapshot;
    },
    flush(): void {
      if (!enabled) return;
      prune(); pruneMetrics();
      try {
        let serialized = JSON.stringify({ schema: 1, total, events, metrics });
        while (serialized.length > MAX_BYTES && events.length) { events.splice(0, Math.max(1, Math.floor(events.length / 10))); serialized = JSON.stringify({ schema: 1, total, events, metrics }); }
        storage?.setItem(STORAGE_KEY, serialized); available = !!storage;
      } catch { available = false; }
    },
    clear(): void {
      events = []; metrics = []; total = 0; latest.clear();
      try { storage?.removeItem(STORAGE_KEY); } catch { available = false; }
    },
  };
  return api;
}

function browserStorage(): StoragePort | undefined { try { return globalThis.localStorage; } catch { return undefined; } }
const runtime = (import.meta.hot?.data.localTechnical as { history: ReturnType<typeof createLocalTechnicalHistory>; listeners: Set<() => void>; timer: ReturnType<typeof setTimeout> | null; nextMount: number } | undefined)
  ?? { history: createLocalTechnicalHistory(browserStorage()), listeners: new Set<() => void>(), timer: null, nextMount: 0 };
if (import.meta.hot) import.meta.hot.data.localTechnical = runtime;
export const readLocalTechnicalHistory = () => runtime.history.read();
export const localTechnicalHistoryEnabled = () => runtime.history.enabled;
export function subscribeLocalTechnicalHistory(listener: () => void): () => void { runtime.listeners.add(listener); return () => { runtime.listeners.delete(listener); }; }
export function configureLocalTechnicalHistory(enabled: boolean): void {
  const changed = enabled !== runtime.history.enabled;
  if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = null; }
  runtime.history.setEnabled(enabled); if (changed) runtime.listeners.forEach(listener => listener());
}
export function flushLocalTechnicalHistory(): void { if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = null; } runtime.history.flush(); }
export function clearLocalTechnicalHistory(): void { if (runtime.timer) { clearTimeout(runtime.timer); runtime.timer = null; } runtime.history.clear(); runtime.listeners.forEach(listener => listener()); }
function append(input: Omit<LocalTechnicalEvent, 'seq' | 'at' | 'run'>): void {
  if (!runtime.history.enabled) return;
  runtime.history.append(input);
  if (!runtime.timer) runtime.timer = setTimeout(() => { runtime.timer = null; runtime.history.flush(); }, 1000);
}
export function recordLocalLifecycle(event: LifecycleEvent): void {
  append({ entity: event.entity, action: event.action, ref: event.ref, owner: event.owner, kind: event.kind, phase: event.phase });
}
export function nextTechnicalMount(): number { return ++runtime.nextMount; }
export const technicalMetricsWanted = (): boolean => runtime.history.enabled;
export function recordLocalMetric(k: 0 | 1 | 2, values: readonly number[]): LocalMetricRecord | undefined {
  return runtime.history.appendMetric(k, values);
}
export function recordLocalTerminal(ref: number, mount: number, stage: TerminalStage, geometry?: TechnicalGeometry): void {
  append({ entity: 'terminal', action: stage === 'mount' ? 'mounted' : stage === 'unmount' ? 'unmounted' : 'state', kind: 'terminal', ref, mount, stage, geometry });
}
