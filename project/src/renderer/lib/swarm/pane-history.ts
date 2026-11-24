import { joinPath, swarmDir, swarmScopeOf } from './scope';
import type { SwarmRecord } from './types';
import { readFile, writeFile } from './fs';

export type HistorySwarm = Pick<SwarmRecord, 'workspaceId' | 'rootPath' | 'agents'>;

export const HISTORY_SAVE_DELAY_MS = 1_200;

export function historyText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/\r/g, '').slice(0, max);
  return clean || undefined;
}

export interface PaneHistoryOptions<T> {
  file: string;
  parse: (value: unknown) => T | null;
  keyOf: (entry: T) => string;
  order: (a: T, b: T) => number;
  cap: number;
  keep: 'tail' | 'head';
}

export interface PaneHistory<T> {
  path: (swarm: HistorySwarm) => string;
  parseLog: (content: string | null) => T[];
  serializeLog: (entries: readonly T[]) => string;
  load: (swarm: HistorySwarm) => Promise<T[]>;
  save: (swarm: HistorySwarm, entries: readonly T[]) => void;
}

interface Pending { timer: ReturnType<typeof setTimeout>; content: string }
const pending = new Map<string, Pending>();
const writes = new Map<string, Promise<void>>();
const written = new Map<string, string>();

async function flushOne(path: string, content: string): Promise<void> {
  if (written.get(path) === content) return;
  const previous = writes.get(path) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    await writeFile(path, content);
    written.set(path, content);
  });
  writes.set(path, next);
  try {
    await next;
  } finally {
    if (writes.get(path) === next) writes.delete(path);
  }
}

export function createPaneHistory<T>(options: PaneHistoryOptions<T>): PaneHistory<T> {
  const { file, parse, keyOf, order, cap, keep } = options;
  const bound = (entries: readonly T[]): readonly T[] => entries.length <= cap ? entries
    : keep === 'tail' ? entries.slice(entries.length - cap) : entries.slice(0, cap);

  const path = (swarm: HistorySwarm): string => {
    const root = swarm.rootPath?.trim();
    if (!root) return '';
    return joinPath(swarmDir(root, swarmScopeOf(swarm)), file);
  };
  const parseLog = (content: string | null): T[] => {
    if (!content) return [];
    const out: T[] = [];
    const seen = new Set<string>();
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let value: unknown;
      try { value = JSON.parse(trimmed); } catch { continue; }
      const entry = parse(value);
      if (!entry) continue;
      const key = keyOf(entry);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
    out.sort(order);
    return [...bound(out)];
  };
  const serializeLog = (entries: readonly T[]): string => {
    const kept = bound([...entries].sort(order));
    return kept.map((entry) => JSON.stringify(entry)).join('\n') + (kept.length ? '\n' : '');
  };
  return {
    path,
    parseLog,
    serializeLog,
    load: async (swarm) => {
      const file = path(swarm);
      if (!file) return [];
      try {
        return parseLog(await readFile(file));
      } catch {
        return [];
      }
    },
    save: (swarm, entries) => {
      const target = path(swarm);
      if (!target) return;
      const content = serializeLog(entries);
      const existing = pending.get(target);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        const held = pending.get(target);
        pending.delete(target);
        void flushOne(target, held?.content ?? content).catch(() => {});
      }, HISTORY_SAVE_DELAY_MS);
      pending.set(target, { timer, content });
    },
  };
}

export async function flushPaneHistory(): Promise<void> {
  const waiting = [...pending.entries()];
  pending.clear();
  for (const [path, held] of waiting) {
    clearTimeout(held.timer);
    await flushOne(path, held.content).catch(() => {});
  }
  await Promise.all([...writes.values()].map((p) => p.catch(() => {})));
}
