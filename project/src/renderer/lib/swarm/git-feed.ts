import { boundedHead, rendererByteBudgets } from '../byte-budget';
import {
  discoverRepository, getRecentLog, getStatus, type GitLogEntry,
} from '../../components/right-panel/git-bridge';
import type { MemoryAuthorCandidate } from '../memory/changes';


export const GIT_POLL_MS = 6_000;

export const GIT_LOG_LIMIT = 20;

export const SWARM_GIT_MAX = 40;

export type GitEventKind = 'commit' | 'push';

export interface SwarmGitEvent {
  key: string;
  when: number;
  kind: GitEventKind;
  repoRoot: string;
  title: string;
  by: string;
  agentId: string | null;
  agentLabel: string | null;
  shortOid: string;
  branch: string | null;
  count: number;
  verb: string;
}

const SEP = '\u001f';

export function gitEventKey(repoRoot: string, kind: GitEventKind, oid: string): string {
  return [repoRoot.toLowerCase(), kind, oid].join(SEP);
}

export interface GitRecord {
  repoRoot: string;
  kind: GitEventKind;
  entry: GitLogEntry;
  branch: string | null;
  count: number;
}

export function gitEventVerb(kind: GitEventKind, count: number): string {
  if (kind === 'push') return count > 1 ? `pushed ${count} commits` : 'pushed';
  return 'commit';
}


const NOT_AN_AGENT = new Set(['', 'spalestudio', 'spale studio', 'spale']);

function flat(t: string): string {
  return (t ?? '').trim().toLowerCase().replace(/[-_.\s]+/g, '');
}

export function matchGitAuthor<T extends MemoryAuthorCandidate & { status?: string; sessionId?: string }>(
  by: string | undefined,
  agents: readonly T[],
): T | null {
  const who = flat(by ?? '');
  if (!NOT_AN_AGENT.has(who)) {
    const byLabel = agents.find((a) => flat(a.label) === who);
    if (byLabel) return byLabel;
  }
  const working = agents.filter((a) => !!a.sessionId && (a.status === 'running' || a.status === 'spawning'));
  return working.length === 1 ? working[0] : null;
}

export function swarmGitEvent<T extends MemoryAuthorCandidate & { status?: string; sessionId?: string }>(
  record: GitRecord,
  agents: readonly T[],
): SwarmGitEvent {
  const { repoRoot, entry, branch, kind, count } = record;
  const agent = matchGitAuthor(entry.authorName, agents);
  const when = Date.parse(entry.timestamp);
  return {
    key: gitEventKey(repoRoot, kind, entry.oid),
    when: Number.isFinite(when) ? when : Date.now(),
    kind,
    repoRoot,
    title: (entry.summary ?? '').trim(),
    by: (entry.authorName ?? '').trim(),
    agentId: agent?.id ?? null,
    agentLabel: agent?.label ?? null,
    shortOid: entry.shortOid,
    branch,
    count,
    verb: gitEventVerb(kind, count),
  };
}

export function swarmGitEvents<T extends MemoryAuthorCandidate & { status?: string; sessionId?: string }>(
  repoRoot: string,
  log: readonly GitLogEntry[],
  branch: string | null,
  agents: readonly T[],
  since: number,
): SwarmGitEvent[] {
  const out: SwarmGitEvent[] = [];
  const seen = new Set<string>();
  for (const entry of log) {
    if (!entry) continue;
    const e = swarmGitEvent({ repoRoot, entry, branch, kind: 'commit', count: 1 }, agents);
    if (e.when < since || seen.has(e.key)) continue;
    seen.add(e.key);
    out.push(e);
  }
  out.sort((a, b) => b.when - a.when);
  return boundedHead(out, SWARM_GIT_MAX, rendererByteBudgets().feedCacheBytes);
}

export function foldSwarmGit(
  previous: readonly SwarmGitEvent[],
  event: SwarmGitEvent | null,
): readonly SwarmGitEvent[] {
  if (!event) return previous;
  if (previous.some((e) => e.key === event.key)) return previous;
  const next = [event, ...previous];
  next.sort((a, b) => b.when - a.when);
  return boundedHead(next, SWARM_GIT_MAX, rendererByteBudgets().feedCacheBytes);
}

export function swarmGitEmptyLine(hasRepo: boolean): string {
  return hasRepo
    ? 'Nothing has been committed here since this swarm started.'
    : 'This folder is not a git repository, so there is nothing to follow.';
}


type Listener = (record: GitRecord) => void;

interface Feed {
  listeners: Set<Listener>;
  seen: Set<string>;
  timer: ReturnType<typeof setInterval> | null;
  reading: boolean;
  primed: boolean;
  ahead: number;
  branch: string | null;
  quietUntil: number;
  recheck: ReturnType<typeof setTimeout> | null;
}

export const GIT_NOT_A_REPO_MS = 60_000;

const SEEN_MAX = 200;

const feeds = new Map<string, Feed>();

export function gitRepoKey(root: string | null | undefined): string {
  return (root ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

function feedFor(root: string): Feed {
  const key = gitRepoKey(root);
  let feed = feeds.get(key);
  if (!feed) {
    feed = {
      listeners: new Set(), seen: new Set(), timer: null, reading: false,
      primed: false, ahead: 0, branch: null, quietUntil: 0, recheck: null,
    };
    feeds.set(key, feed);
  }
  return feed;
}

function remember(feed: Feed, key: string): void {
  feed.seen.add(key);
  if (feed.seen.size <= SEEN_MAX) return;
  const drop = feed.seen.size - SEEN_MAX;
  let n = 0;
  for (const k of feed.seen) { feed.seen.delete(k); if (++n >= drop) break; }
}

export function publishGitEvent(record: GitRecord): void {
  if (!record || !record.repoRoot) return;
  const feed = feeds.get(gitRepoKey(record.repoRoot));
  if (!feed || feed.listeners.size === 0) return;
  const key = gitEventKey(record.repoRoot, record.kind, record.entry.oid);
  if (feed.seen.has(key)) return;
  remember(feed, key);
  for (const listener of Array.from(feed.listeners)) {
    try { listener(record); } catch (err) { console.warn('[git] an event listener threw', err); }
  }
}

async function readRepo(root: string): Promise<void> {
  const feed = feedFor(root);
  if (feed.reading || feed.listeners.size === 0) return;
  feed.reading = true;
  try {
    const found = await discoverRepository(root);
    if (feeds.get(gitRepoKey(root)) !== feed || !feed.listeners.size) return;
    if (!found?.isRepository || !found.repoRoot) {
      feed.quietUntil = Date.now() + GIT_NOT_A_REPO_MS;
      stopPoll(root);
      if (feed.listeners.size > 0 && feed.recheck === null) {
        feed.recheck = setTimeout(() => { feed.recheck = null; feed.quietUntil = 0; runPoll(root); }, GIT_NOT_A_REPO_MS);
      }
      return;
    }
    feed.quietUntil = 0;
    const repoRoot = found.repoRoot;
    const [log, status] = await Promise.all([
      getRecentLog(repoRoot, GIT_LOG_LIMIT).catch(() => [] as GitLogEntry[]),
      getStatus(repoRoot).catch(() => null),
    ]);
    if (feeds.get(gitRepoKey(root)) !== feed || !feed.listeners.size) return;
    const branch = status?.branch ?? found.branch ?? null;
    feed.branch = branch;

    const ordered = [...log].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

    if (!feed.primed) {
      feed.primed = true;
      feed.ahead = status?.ahead ?? 0;
      for (const c of ordered) remember(feed, gitEventKey(repoRoot, 'commit', c.oid));
      return;
    }

    for (const c of ordered) publishGitEvent({ repoRoot, entry: c, branch, kind: 'commit', count: 1 });

    const ahead = status?.ahead ?? 0;
    if (status?.upstream && ahead < feed.ahead && ordered.length > 0) {
      const sent = feed.ahead - ahead;
      const newest = ordered[ordered.length - 1];
      publishGitEvent({ repoRoot, entry: newest, branch, kind: 'push', count: sent });
    }
    feed.ahead = ahead;
  } catch (err) {
    console.warn('[git] could not read the repository', err);
  } finally {
    feed.reading = false;
  }
}

function runPoll(root: string): void {
  const feed = feedFor(root);
  if (feed.timer !== null || feed.listeners.size === 0) return;
  if (feed.recheck !== null || Date.now() < feed.quietUntil) return;
  feed.timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void readRepo(root);
  }, GIT_POLL_MS);
  void readRepo(root);
}

function stopPoll(root: string): void {
  const feed = feeds.get(gitRepoKey(root));
  if (!feed) return;
  if (feed.timer !== null) { clearInterval(feed.timer); feed.timer = null; }
}

function stopAll(root: string): void {
  const feed = feeds.get(gitRepoKey(root));
  if (!feed) return;
  stopPoll(root);
  if (feed.recheck !== null) { clearTimeout(feed.recheck); feed.recheck = null; }
  feed.quietUntil = 0;
}

export function subscribeGitEvents(root: string | null | undefined, cb: Listener): () => void {
  const path = (root ?? '').trim();
  if (!path || typeof cb !== 'function') return () => {};
  const feed = feedFor(path);
  feed.listeners.add(cb);
  runPoll(path);
  return () => {
    feed.listeners.delete(cb);
    if (feed.listeners.size === 0) { stopAll(path); feeds.delete(gitRepoKey(path)); }
  };
}

export function resetGitFeeds(): void {
  for (const [key, feed] of feeds) {
    if (feed.timer !== null) clearInterval(feed.timer);
    if (feed.recheck !== null) clearTimeout(feed.recheck);
    feeds.delete(key);
  }
}

const hot = (import.meta as unknown as { hot?: { dispose: (cb: () => void) => void } }).hot;
hot?.dispose(() => resetGitFeeds());

if (typeof import.meta.env !== 'undefined' && import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__spaleGit = {
    push: (record: Partial<GitRecord> & { repoRoot: string }) => publishGitEvent({
      kind: 'commit',
      branch: 'main',
      count: 1,
      entry: {
        oid: `dev${Date.now()}`,
        shortOid: String(Date.now()).slice(-7),
        authorName: 'you',
        timestamp: new Date().toISOString(),
        summary: 'a commit somebody made',
      },
      ...record,
    } as GitRecord),
    repos: () => Array.from(feeds.entries()).map(([k, f]) => `${k} (${f.listeners.size})`),
    read: (root: string) => readRepo(root),
  };
}
