import type { SwarmMessage, SwarmMessageType, SwarmPlanEvent } from './types';
import { OPERATOR_LABEL } from './types';
import { basename, joinPath, swarmPaths } from './scope';
import * as fsx from './fs';
import { restoreStaleClaims } from './mail-claims';
import { parsePlanEvent } from './plan-fold';
import { deliverImmutableBatches, orderImmutableKeys } from './immutable-batches';
import { historyCall, historyProject } from './history';
import { CHOICE_ID_RE, parseChoiceRequest, type ChoiceRequest } from './choice-requests';

const POLL_ACTIVE_MS = 2000;
const POLL_BACKGROUND_MS = 5000;
const BURST_MS = 1000;
const BURST_POLLS = 5;
const SEEN_TTL_MS = 10 * 60 * 1000;
const SEEN_SWEEP_MS = 60 * 1000;
const SEEN_MAX_BYTES = 4 * 1024 * 1024;
const MAX_LABEL = 160;

function bounded(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) : t;
}

function messageType(v: unknown): SwarmMessageType {
  return v === 'resource_yield' || v === 'worker_done' || v === 'swarm_complete' || v === 'escalation' || v === 'status' || v === 'message' ? v : 'message';
}

export function parseMailFile(raw: unknown, workspaceId: string): SwarmMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = bounded(r.id, 240);
  const from = bounded(r.from, MAX_LABEL);
  const body = typeof r.body === 'string' && r.body.trim() ? r.body : null;
  if (!id || !from || !body) return null;
  const to = bounded(r.to, MAX_LABEL);
  const ts = typeof r.timestamp === 'string' || typeof r.timestamp === 'number' ? Number(r.timestamp) : NaN;
  return {
    id,
    workspaceId,
    fromAgentId: from,
    fromAgentLabel: from,
    toAgentId: to,
    toAgentLabel: to,
    content: body,
    timestamp: Number.isFinite(ts) ? ts * 1000 : Date.now(),
    type: messageType(r.type),
    read: false,
    sig: typeof r.sig === 'string' && /^[0-9a-f]{64}$/.test(r.sig) ? r.sig : undefined,
  };
}

interface Poller {
  destroy(): void;
  setActive(active: boolean): void;
  pollNow(): void;
}

interface WatcherSnapshot { seen?: Array<[string, number]>; startedAt?: number; previous?: string }
interface ManagedPoller extends Poller {
  settled(): Promise<void>;
  snapshot(): WatcherSnapshot;
  updateAgents?(labels: string[]): void;
}

function makePoller(run: () => Promise<boolean>): Poller & { settled(): Promise<void> } {
  let active = true;
  let destroyed = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let burst = 0;
  let pending: Promise<void> = Promise.resolve();
  const delay = () => {
    if (burst > 0) { burst -= 1; return BURST_MS; }
    return active ? POLL_ACTIVE_MS : POLL_BACKGROUND_MS;
  };
  const schedule = (ms?: number) => {
    if (destroyed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; if (!running) pending = tick(); }, ms ?? delay());
  };
  const tick = async () => {
    if (destroyed || running) return;
    running = true;
    try {
      if (await run()) burst = BURST_POLLS;
    } catch (e) {
      console.warn('[swarm] watcher poll failed', e);
    } finally {
      running = false;
      schedule();
    }
  };
  schedule(0);
  return {
    destroy: () => { destroyed = true; if (timer) clearTimeout(timer); timer = null; },
    setActive: (a) => { if (active !== a) { active = a; if (a) schedule(0); } },
    pollNow: () => schedule(0),
    settled: () => pending,
  };
}

class Seen {
  private map = new Map<string, number>();
  private bytes = 0;
  private sweeper: ReturnType<typeof setInterval>;
  constructor(saved: Array<[string, number]> = []) {
    for (const [key, at] of saved) { this.map.set(key, at); this.bytes += key.length * 2 + 64; }
    this.sweeper = setInterval(() => {
      const cutoff = Date.now() - SEEN_TTL_MS;
      for (const [k, at] of this.map) if (at < cutoff) this.forget(k);
    }, SEEN_SWEEP_MS);
  }
  key(dir: string, name: string, mtime?: number): string {
    return mtime ? `${dir}::${name}::${mtime}` : `${dir}::${name}`;
  }
  has(k: string): boolean { return this.map.has(k); }
  add(k: string): void {
    if (!this.map.has(k)) this.bytes += k.length * 2 + 64;
    this.map.set(k, Date.now());
    while (this.bytes > SEEN_MAX_BYTES && this.map.size) this.forget(this.map.keys().next().value!);
  }
  forget(k: string): void { if (this.map.delete(k)) this.bytes -= k.length * 2 + 64; }
  snapshot(): Array<[string, number]> { return [...this.map]; }
  destroy(): void { clearInterval(this.sweeper); this.map.clear(); this.bytes = 0; }
}

export interface MailWatcherInput {
  rootPath: string;
  scopeId: string;
  workspaceId: string;
  agentLabels: string[];
  projectId?: string | null;
  onMessage: (message: SwarmMessage) => boolean | void | Promise<boolean | void>;
  onClaimRestored?: (label: string) => void;
}

export interface MailWatcher extends Poller {
  updateAgents(labels: string[]): void;
}

function immutableReceiptScope(kind: string, input: { projectId?: string | null; rootPath: string; scopeId: string }): string {
  return JSON.stringify([kind, historyProject(input.projectId), input.rootPath, input.scopeId]);
}

function makeMailWatcher(input: MailWatcherInput, saved: WatcherSnapshot = {}): ManagedPoller {
  const paths = swarmPaths(input.rootPath, input.scopeId);
  const seen = new Seen(saved.seen);
  const scope = immutableReceiptScope('mail', input);
  let labels = [...input.agentLabels];
  let destroyed = false;
  const poller = makePoller(async () => {
    let delivered = false;
    const dirs = [paths.transcript, ...labels.map(l => joinPath(paths.inbox, l)), joinPath(paths.inbox, OPERATOR_LABEL)];
    for (const dir of dirs) {
      if (destroyed) break;
      const listed = await fsx.listDir(dir);
      if (listed.some(e => e.name.includes('.json.claim-'))) {
        const restored = await restoreStaleClaims(dir, listed.map(e => e.name));
        if (restored.length) input.onClaimRestored?.(basename(dir));
      }
      const entries = listed.filter(e => !e.isDirectory && e.name.endsWith('.json')).sort((a,b) => a.name.localeCompare(b.name));
      const keys = entries.map(e => joinPath(dir,e.name)).filter(key => !seen.has(key));
      delivered = await deliverImmutableBatches({
        keys, alive: () => !destroyed,
        unseen: async keys => (await historyCall('unseen',{scope,keys})).keys as string[],
        read: keys => fsx.readFiles(keys),
        parse: text => parseMailFile(JSON.parse(text),input.workspaceId),
        compare: (a,b) => a.timestamp-b.timestamp,
        deliver: async messages => {
          for (const message of messages) {
            if (destroyed || await input.onMessage(message) === false) return false;
          }
        },
        acknowledge: async keys => { await historyCall('ack',{scope,keys}); },
        remembered: key => seen.add(key),
      }) || delivered;
    }
    return delivered;
  });
  return {
    ...poller,
    snapshot: () => ({ seen: seen.snapshot() }),
    destroy: () => { destroyed = true; poller.destroy(); seen.destroy(); },
    updateAgents: next => {
      if ([...labels].sort().join('|') !== [...next].sort().join('|')) {
        labels = [...next]; poller.pollNow();
      }
    },
  };
}

export interface PlanWatcherInput {
  rootPath: string;
  scopeId: string;
  workspaceId: string;
  projectId?: string | null;
  onEvents: (events: SwarmPlanEvent[]) => boolean | void | Promise<boolean | void>;
  onCommit: () => Promise<void>;
}

function makePlanWatcher(input: PlanWatcherInput, saved: WatcherSnapshot = {}): ManagedPoller {
  const paths = swarmPaths(input.rootPath, input.scopeId);
  const seen = new Seen(saved.seen);
  const scope = immutableReceiptScope('plan',input);
  let destroyed = false;
  const poller = makePoller(async () => {
    const entries = (await fsx.listDir(paths.planEvents)).filter(e => !e.isDirectory && e.name.endsWith('.json')).sort((a,b) => a.name.localeCompare(b.name));
    const keys = await orderImmutableKeys({
      keys: entries.map(e => joinPath(paths.planEvents,e.name)).filter(key => !seen.has(key)),
      alive: () => !destroyed,
      unseen: async keys => (await historyCall('unseen',{scope,keys})).keys as string[],
      read: keys => fsx.readFiles(keys),
      timestamp: text => parsePlanEvent(JSON.parse(text),input.workspaceId)?.timestamp ?? null,
      remembered: key => seen.add(key),
    });
    return deliverImmutableBatches({
      keys, alive: () => !destroyed,
      unseen: async keys => (await historyCall('unseen',{scope,keys})).keys as string[],
      read: keys => fsx.readFiles(keys),
      parse: text => parsePlanEvent(JSON.parse(text),input.workspaceId),
      compare: (a,b) => a.timestamp-b.timestamp,
      deliver: async events => input.onEvents(events),
      commit: input.onCommit,
      acknowledge: async keys => { await historyCall('ack',{scope,keys}); },
      remembered: key => seen.add(key),
    });
  });
  return { ...poller, snapshot: () => ({ seen: seen.snapshot() }), destroy: () => { destroyed = true; poller.destroy(); seen.destroy(); } };
}

export interface AgentStatusFile {
  agent: string;
  status: string;
  title: string;
  body: string;
  timestamp: number;
}

export interface StatusWatcherInput {
  rootPath: string;
  scopeId: string;
  onStatus: (status: AgentStatusFile) => void;
  onSession?: (session: { agent: string; cli: string; id: string; timestamp: number }) => void;
}

function makeStatusWatcher(input: StatusWatcherInput, saved: WatcherSnapshot = {}): ManagedPoller {
  const paths = swarmPaths(input.rootPath, input.scopeId);
  const seen = new Seen(saved.seen);
  const startedAt = saved.startedAt ?? Date.now();
  let destroyed = false;
  const poller = makePoller(async () => {
    const dir = paths.status;
    const entries = (await fsx.listDir(dir)).filter((e) => !e.isDirectory && e.name.endsWith('.json'));
    const fresh = entries.filter((e) => !seen.has(seen.key(dir, e.name, e.modifiedAt)));
    if (fresh.length === 0) return false;
    let any = false;
    for (let offset = 0; offset < fresh.length && !destroyed; offset += 32) {
    const batch = fresh.slice(offset,offset+32);
    const texts = await fsx.readFiles(batch.map((e) => joinPath(dir, e.name)));
    if (destroyed) break;
    batch.forEach((e, i) => {
      const text = texts[i];
      if (text === null) return;
      try {
        const raw = JSON.parse(text) as Record<string, unknown>;
        seen.add(seen.key(dir, e.name, e.modifiedAt));
        const ts = Number(raw.timestamp);
        if (!Number.isFinite(ts) || ts < startedAt - 5000) return;
        any = true;
        if (e.name.endsWith('.session.json')) {
          const id = bounded(raw.id, 200);
          const cli = bounded(raw.cli, 40);
          if (id && cli && /^[A-Za-z0-9._:-]+$/.test(id)) {
            input.onSession?.({ agent: bounded(raw.agent, MAX_LABEL) ?? e.name.replace(/\.session\.json$/, ''), cli, id, timestamp: ts });
          }
          return;
        }
        input.onStatus({
          agent: bounded(raw.agent, MAX_LABEL) ?? e.name.replace(/\.json$/, ''),
          status: bounded(raw.status, 40) ?? 'idle',
          title: bounded(raw.title, 200) ?? '',
          body: bounded(raw.body, 2000) ?? '',
          timestamp: ts,
        });
      } catch { }
    });
    }
    return any;
  });
  return { ...poller, snapshot: () => ({ seen: seen.snapshot(), startedAt }), destroy: () => { destroyed = true; poller.destroy(); seen.destroy(); } };
}

interface ChoiceWatcherInput {
  rootPath: string;
  scopeId: string;
  onRequests: (requests: ChoiceRequest[]) => Promise<void>;
}
function makeChoiceWatcher(input: ChoiceWatcherInput, saved: WatcherSnapshot = {}): ManagedPoller {
  const dir = joinPath(swarmPaths(input.rootPath, input.scopeId).swarm, 'choices');
  let destroyed = false;
  let previous = saved.previous ?? '';
  const poller = makePoller(async () => {
    const entries = await fsx.listDir(dir);
    const answered = new Set(entries.filter((e) => e.name.endsWith('.answer.json')).map((e) => e.name.replace('.answer.json', '')));
    const requests: ChoiceRequest[] = [];
    const pending = entries.filter((e) => !e.isDirectory && e.name.endsWith('.json') && CHOICE_ID_RE.test(e.name.replace(/\.json$/, ''))
      && e.size <= 160 * 1024 && !answered.has(e.name.replace(/\.json$/, ''))).slice(0, 256);
    for (let i = 0; i < pending.length && !destroyed; i += 32) {
      const texts = await fsx.readFiles(pending.slice(i, i + 32).map((e) => joinPath(dir, e.name)));
      for (const text of texts) {
        try { const r = text && parseChoiceRequest(JSON.parse(text)); if (r) requests.push(r); }
        catch { }
      }
    }
    if (destroyed) return false;
    await input.onRequests(requests);
    const next = requests.map((r) => r.id).sort().join('|');
    const changed = next !== previous;
    previous = next;
    return changed;
  });
  return { ...poller, snapshot: () => ({ previous }), destroy: () => { destroyed = true; poller.destroy(); } };
}

type WatcherKind = 'mail' | 'plan' | 'status' | 'choice';
type WatcherInput = MailWatcherInput | PlanWatcherInput | StatusWatcherInput | ChoiceWatcherInput;
type WatcherFactory = (input: WatcherInput, saved?: WatcherSnapshot) => ManagedPoller;
interface WatcherRecord {
  kind: WatcherKind;
  input: WatcherInput;
  current: ManagedPoller;
  active: boolean;
  destroyed: boolean;
  version: object;
  saved?: WatcherSnapshot;
}
export interface SwarmWatcherRepairState {
  records: Set<WatcherRecord>;
  factories: Record<WatcherKind, WatcherFactory>;
  version: object;
  repairing: Promise<void>;
}

declare const __SPALE_SWARM_DEBUG__: boolean;
const repairEnabled = typeof __SPALE_SWARM_DEBUG__ !== 'undefined' && __SPALE_SWARM_DEBUG__;
const implementation = {};
const factories: Record<WatcherKind, WatcherFactory> = {
  mail: (input, saved) => makeMailWatcher(input as MailWatcherInput, saved),
  plan: (input, saved) => makePlanWatcher(input as PlanWatcherInput, saved),
  status: (input, saved) => makeStatusWatcher(input as StatusWatcherInput, saved),
  choice: (input, saved) => makeChoiceWatcher(input as ChoiceWatcherInput, saved),
};
let repairState: SwarmWatcherRepairState = { records: new Set(), factories, version: implementation, repairing: Promise.resolve() };

function managedWatcher(kind: WatcherKind, input: WatcherInput): MailWatcher {
  const state = repairState;
  const record: WatcherRecord = { kind, input, current: state.factories[kind](input), active: true, destroyed: false, version: state.version };
  state.records.add(record);
  return {
    destroy: () => { record.destroyed = true; state.records.delete(record); record.current.destroy(); },
    setActive: (active) => { record.active = active; if (!record.destroyed) record.current.setActive(active); },
    pollNow: () => { if (!record.destroyed) record.current.pollNow(); },
    updateAgents: (labels) => {
      if (record.destroyed || kind !== 'mail') return;
      record.input = { ...record.input, agentLabels: [...labels] } as MailWatcherInput;
      record.current.updateAgents?.(labels);
    },
  };
}

export function createMailWatcher(input: MailWatcherInput): MailWatcher {
  return repairEnabled ? managedWatcher('mail', input) : makeMailWatcher(input) as MailWatcher;
}
export function createPlanWatcher(input: PlanWatcherInput): Poller {
  return repairEnabled ? managedWatcher('plan', input) : makePlanWatcher(input);
}
export function createStatusWatcher(input: StatusWatcherInput): Poller {
  return repairEnabled ? managedWatcher('status', input) : makeStatusWatcher(input);
}
export function createChoiceWatcher(input: ChoiceWatcherInput): Poller {
  return repairEnabled ? managedWatcher('choice', input) : makeChoiceWatcher(input);
}

export function captureSwarmWatcherState(): SwarmWatcherRepairState | null {
  return repairEnabled ? repairState : null;
}

export function repairSwarmWatchers(previous: SwarmWatcherRepairState | null): Promise<void> {
  if (!repairEnabled || !previous) return Promise.resolve();
  repairState = previous;
  if (previous.version === implementation) return previous.repairing;
  previous.version = implementation;
  previous.factories = factories;
  previous.repairing = previous.repairing.then(async () => {
    const replacing = [...previous.records].filter((record) => !record.destroyed && record.version !== implementation).map((record) => {
      const saved = record.saved ?? record.current.snapshot();
      record.saved = saved;
      record.current.destroy();
      return { record, saved, settled: record.current.settled() };
    });
    await Promise.all(replacing.map(({ settled }) => settled));
    for (const { record, saved } of replacing) {
      if (record.destroyed || previous.version !== implementation) continue;
      record.current = factories[record.kind](record.input, saved);
      record.saved = undefined;
      record.version = implementation;
      record.current.setActive(record.active);
    }
  });
  return previous.repairing;
}
