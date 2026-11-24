import type { MemoryChange } from '../../../shared/types';
import { pickHub } from '../swarm/memory-keeper';


export const MEMORY_POLL_MS = 5_000;

export const MEMORY_CHANGE_LIMIT = 60;

const SEEN_MAX = 400;

const SEP = '\u001f';

export function memoryChangeKey(c: MemoryChange): string {
  return [c.hub, c.title, c.kind, c.when].join(SEP);
}

export function stripBrackets(title: string): string {
  const t = (title ?? '').trim();
  const m = /^\[\[([\s\S]+)\]\]$/.exec(t);
  const inner = (m ? m[1] : t).trim();
  const pipe = inner.indexOf('|');
  if (pipe < 0) return inner;
  return inner.slice(pipe + 1).trim() || inner.slice(0, pipe).trim();
}


const NOT_AN_AGENT = new Set(['', 'you', 'spalestudio', 'spale studio', 'spale']);

const AUTHOR_ALIASES: Record<string, string> = {
  'claude-code': 'claude',
  'claude code': 'claude',
  claudecode: 'claude',
  'codex-cli': 'codex',
  'open-code': 'opencode',
  'open code': 'opencode',
  'kimi-cli': 'kimi',
};

export function memoryAuthorId(by: string | undefined): string {
  const raw = (by ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return AUTHOR_ALIASES[raw] ?? raw;
}

export function memoryAuthorIsAgent(by: string | undefined): boolean {
  return !NOT_AN_AGENT.has(memoryAuthorId(by));
}

export interface MemoryAuthorCandidate {
  id: string;
  label: string;
  agentType: string;
  lastActivityAt?: number;
  sessionId?: string;
}

export function matchMemoryAuthor<T extends MemoryAuthorCandidate>(
  by: string | undefined,
  agents: readonly T[],
): T | null {
  const who = memoryAuthorId(by);
  if (NOT_AN_AGENT.has(who)) return null;

  const byLabel = agents.find((a) => a.label.trim().toLowerCase() === who);
  if (byLabel) return byLabel;

  const same = agents.filter((a) => memoryAuthorId(a.agentType) === who);
  if (same.length === 0) return null;
  if (same.length === 1) return same[0];

  const rank = (a: T): number => (a.sessionId ? 1 : 0);
  return same.reduce((best, a) => {
    if (rank(a) !== rank(best)) return rank(a) > rank(best) ? a : best;
    return (a.lastActivityAt ?? 0) > (best.lastActivityAt ?? 0) ? a : best;
  }, same[0]);
}


export function memoryChangeVerb(kind: MemoryChange['kind']): string {
  switch (kind) {
    case 'created': return 'added a memory';
    case 'updated': return 'updated a memory';
    case 'linked': return 'linked a memory';
    case 'renamed': return 'renamed a memory';
    case 'deleted': return 'removed a memory';
    default: return 'wrote to memory';
  }
}

export const MEMORY_SUMMARY_CHARS = 240;

const BOOKKEEPING = new Set(['saved', 'created', 'updated', 'deleted']);

export function memoryChangeSummary(c: MemoryChange): string {
  const flat = (c.summary ?? '').replace(/\s+/g, ' ').trim();
  if (BOOKKEEPING.has(flat.toLowerCase())) return '';
  return flat.length > MEMORY_SUMMARY_CHARS ? `${flat.slice(0, MEMORY_SUMMARY_CHARS - 1)}…` : flat;
}

export function memoryChangeDetail(c: MemoryChange): string {
  const summary = memoryChangeSummary(c);
  if (summary) return summary;
  const links = (c.links ?? []).filter(Boolean);
  if (links.length === 1) return `linked to ${links[0]}`;
  if (links.length > 1) return `linked to ${links.length} notes`;
  return '';
}


type Listener = (change: MemoryChange) => void;

interface Feed {
  listeners: Set<Listener>;
  seen: Set<string>;
  timer: ReturnType<typeof setInterval> | null;
  cursor: number;
  reading: boolean;
  primed: boolean;
  quietUntil: number;
  recheck: ReturnType<typeof setTimeout> | null;
}

export const MEMORY_NOT_A_HUB_MS = 60_000;

const feeds = new Map<string, Feed>();

export function memoryHubKey(hub: string | null | undefined): string {
  return (hub ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

function hubKey(hub: string): string {
  return memoryHubKey(hub);
}

function feedFor(hub: string): Feed {
  const key = hubKey(hub);
  let feed = feeds.get(key);
  if (!feed) {
    feed = {
      listeners: new Set(), seen: new Set(), timer: null, cursor: 0,
      reading: false, primed: false, quietUntil: 0, recheck: null,
    };
    feeds.set(key, feed);
  }
  return feed;
}


interface HubPaths { at: number; hubs: Array<{ path: string; present?: boolean }>; global?: Promise<string | null> }
let hubPaths: HubPaths | null = null;
let readingHubs: Promise<HubPaths> | null = null;
const HUBS_CACHE_MS = 30_000;

export async function resolveMemoryHub(folder: string, reportError = false): Promise<string | null> {
  const want = memoryHubKey(folder);
  if (!want) return null;
  const bridge = typeof window === 'undefined' ? undefined : window.spalestudio;
  try {
    if (!bridge?.memoryHubsGet) throw new Error('The memory hub service is unavailable.');
    if (!hubPaths || Date.now() - hubPaths.at > HUBS_CACHE_MS) {
      if (!readingHubs) readingHubs = bridge.memoryHubsGet().then(hubs => {
        hubPaths = { at: Date.now(), hubs: hubs ?? [] };
        return hubPaths;
      }).finally(() => { readingHubs = null; });
      await readingHubs;
    }
    const paths = hubPaths!;
    const project = pickHub(paths.hubs, folder.trim(), null);
    if (project) return project;
    if (!paths.global) paths.global = (async () => {
      if (!bridge.memoryGlobalHubState) return null;
      const state = await bridge.memoryGlobalHubState();
      if (!state.ok) throw new Error(state.error || 'Could not read the global memory hub.');
      return state.registered && state.path ? state.path : null;
    })().catch(err => { paths.global = undefined; throw err; });
    return pickHub(paths.hubs, folder.trim(), await paths.global);
  } catch (err) {
    if (reportError) throw err;
    console.warn('[memory] could not resolve the memory hub', err);
    return null;
  }
}

export interface MemoryHubResolution { hub: string | null; loading: boolean; error?: string }
interface HubResolutionWatch {
  state: MemoryHubResolution;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => MemoryHubResolution;
}
const hubResolutions = new Map<string, HubResolutionWatch>();

export function memoryHubResolution(folder: string): HubResolutionWatch {
  const key = memoryHubKey(folder.replace(/\\/g, '/'));
  const existing = hubResolutions.get(key);
  if (existing) return existing;
  for (const [oldKey, watch] of hubResolutions) {
    if (hubResolutions.size < 128) break;
    if (watch.listeners.size === 0) hubResolutions.delete(oldKey);
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  let reading = false;
  const watch: HubResolutionWatch = {
    state: { hub: null, loading: true }, listeners: new Set(),
    getSnapshot: () => watch.state,
    subscribe: listener => {
      watch.listeners.add(listener);
      if (!timer) { void refresh(); timer = setInterval(() => { void refresh(); }, HUBS_CACHE_MS + 100); }
      return () => { watch.listeners.delete(listener); if (!watch.listeners.size && timer) { clearInterval(timer); timer = null; } };
    },
  };
  const publish = (state: MemoryHubResolution) => {
    if (state.hub === watch.state.hub && state.loading === watch.state.loading && state.error === watch.state.error) return;
    watch.state = state;
    for (const listener of watch.listeners) listener();
  };
  const refresh = async () => {
    if (reading) return;
    reading = true;
    try { publish({ hub: await resolveMemoryHub(folder, true), loading: false }); }
    catch (err) { publish({ hub: watch.state.hub, loading: false, error: err instanceof Error ? err.message : String(err) }); }
    finally { reading = false; }
  };
  hubResolutions.set(key, watch);
  return watch;
}

export function publishMemoryChange(change: MemoryChange): void {
  if (!change || !change.hub) return;
  const feed = feeds.get(hubKey(change.hub));
  if (!feed || feed.listeners.size === 0) return;
  const key = memoryChangeKey(change);
  if (feed.seen.has(key)) return;
  remember(feed, key);
  if (change.when > feed.cursor) feed.cursor = change.when;
  for (const listener of Array.from(feed.listeners)) {
    try { listener(change); } catch (err) { console.warn('[memory] a change listener threw', err); }
  }
}

function remember(feed: Feed, key: string): void {
  feed.seen.add(key);
  if (feed.seen.size <= SEEN_MAX) return;
  const drop = feed.seen.size - SEEN_MAX;
  let n = 0;
  for (const k of feed.seen) { feed.seen.delete(k); if (++n >= drop) break; }
}


let bridgeOff: (() => void) | null = null;

function openBridge(): void {
  if (bridgeOff) return;
  const bridge = typeof window === 'undefined' ? undefined : window.spalestudio;
  if (!bridge?.onMemoryChanged) return;
  try {
    bridgeOff = bridge.onMemoryChanged((change) => publishMemoryChange(change));
  } catch (err) {
    console.warn('[memory] could not listen for writes', err);
    bridgeOff = null;
  }
}

async function readHub(hub: string): Promise<void> {
  const feed = feedFor(hub);
  if (feed.reading || feed.listeners.size === 0) return;
  const bridge = typeof window === 'undefined' ? undefined : window.spalestudio;
  if (!bridge?.memoryChanges) return;
  feed.reading = true;
  try {
    const res = await bridge.memoryChanges(hub, undefined, MEMORY_CHANGE_LIMIT);
    if (feeds.get(hubKey(hub)) !== feed || !feed.listeners.size) return;
    if (!res?.ok) {
      feed.quietUntil = Date.now() + MEMORY_NOT_A_HUB_MS;
      stopPoll(hub);
      if (feed.listeners.size > 0 && feed.recheck === null) {
        feed.recheck = setTimeout(() => { feed.recheck = null; feed.quietUntil = 0; runPoll(hub); }, MEMORY_NOT_A_HUB_MS);
      }
      return;
    }
    feed.quietUntil = 0;
    if (!res.changes) return;
    const ordered = [...res.changes].sort((a, b) => a.when - b.when);
    if (!feed.primed) {
      feed.primed = true;
      for (const c of ordered) { remember(feed, memoryChangeKey(c)); if (c.when > feed.cursor) feed.cursor = c.when; }
      return;
    }
    for (const c of ordered) publishMemoryChange(c);
  } catch (err) {
    console.warn('[memory] could not read the change record', err);
  } finally {
    feed.reading = false;
  }
}

function runPoll(hub: string): void {
  const feed = feedFor(hub);
  if (feed.timer !== null || feed.listeners.size === 0) return;
  if (feed.recheck !== null || Date.now() < feed.quietUntil) return;
  feed.timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void readHub(hub);
  }, MEMORY_POLL_MS);
  void readHub(hub);
}

function stopPoll(hub: string): void {
  const feed = feeds.get(hubKey(hub));
  if (!feed) return;
  if (feed.timer !== null) { clearInterval(feed.timer); feed.timer = null; }
}

function stopAll(hub: string): void {
  const feed = feeds.get(hubKey(hub));
  if (!feed) return;
  stopPoll(hub);
  if (feed.recheck !== null) { clearTimeout(feed.recheck); feed.recheck = null; }
  feed.quietUntil = 0;
}

export function subscribeMemoryChanges(hub: string | null | undefined, cb: Listener): () => void {
  const path = (hub ?? '').trim();
  if (!path || typeof cb !== 'function') return () => {};
  const feed = feedFor(path);
  feed.listeners.add(cb);
  openBridge();
  runPoll(path);
  return () => {
    feed.listeners.delete(cb);
    if (feed.listeners.size === 0) { stopAll(path); feeds.delete(hubKey(path)); }
  };
}

export function resetMemoryChangeFeeds(): void {
  for (const [key, feed] of feeds) {
    if (feed.timer !== null) clearInterval(feed.timer);
    if (feed.recheck !== null) clearTimeout(feed.recheck);
    feeds.delete(key);
  }
  hubPaths = null;
  bridgeOff?.();
  bridgeOff = null;
}

const hot = (import.meta as unknown as { hot?: { dispose: (cb: () => void) => void } }).hot;
hot?.dispose(() => resetMemoryChangeFeeds());

if (typeof import.meta.env !== 'undefined' && import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__spaleMemory = {
    push: (change: Partial<MemoryChange> & { hub: string; title: string }) => publishMemoryChange({
      when: Date.now(),
      at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      kind: 'created',
      by: 'claude',
      links: [],
      summary: '',
      ...change,
    } as MemoryChange),
    hubs: () => Array.from(feeds.entries()).map(([k, f]) => `${k} (${f.listeners.size})`),
    read: (hub: string) => readHub(hub),
  };
}
