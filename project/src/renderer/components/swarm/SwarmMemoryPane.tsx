import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MemoryChange } from '../../../shared/types';
import type { SwarmRecord } from '../../lib/swarm/types';
import { useSwarmStore } from '../../stores/swarm-store';
import { MEMORY_CHANGE_LIMIT, memoryHubKey, memoryHubResolution, subscribeMemoryChanges } from '../../lib/memory/changes';
import { openMemoryNote } from '../../lib/memory/open-note';
import {
  foldSwarmMemory, swarmMemoryEmptyLine, swarmMemoryEntries, swarmMemoryEntry,
  type SwarmMemoryEntry,
} from '../../lib/swarm/memory-feed';
import { loadSavedMemory, saveMemory } from '../../lib/swarm/memory-store';
import { MemoryMark } from './SwarmMarks';
import { ago } from './swarm-ui';


const REREAD_MS = 30_000;

const MemoryRow: React.FC<{ entry: SwarmMemoryEntry; now: number }> = ({ entry, now }) => (
  <article className="ssmy-row">
    <div className="ssmy-said">
      <b className="ssmy-who">{entry.agentLabel ?? entry.by}</b>
      <span className="ssmy-verb">{entry.verb}</span>
      <span className="ssmy-when" title={entry.at}>{ago(entry.when, now)}</span>
    </div>
    <button
      type="button"
      className="ssmy-title"
      onClick={() => openMemoryNote(entry.hub, entry.title)}
      title={`Open ${entry.title} in SpaleMemory`}
    >
      {entry.title}
    </button>
    {entry.summary && <p className="ssmy-detail">{entry.summary}</p>}
    {entry.links.length > 0 && (
      <div className="ssmy-links">
        <span className="ssmy-links-label">Linked</span>
        <div className="ssmy-links-list">
          {entry.links.map((title) => (
            <button
              key={title}
              type="button"
              className="ssmy-link"
              onClick={() => openMemoryNote(entry.hub, title)}
              title={`Open ${title} in SpaleMemory`}
            >
              {title}
            </button>
          ))}
        </div>
      </div>
    )}
  </article>
);

interface UnreadCounter {
  workspaceId: string;
  hub: string;
  count: number;
  open: boolean;
  off: (() => void) | null;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
}

const unreadCounters = new Map<string, UnreadCounter>();

function dropUnreadCounter(key: string): void {
  const c = unreadCounters.get(key);
  if (!c) return;
  unreadCounters.delete(key);
  c.off?.();
}

function tellUnread(c: UnreadCounter): void {
  for (const listener of Array.from(c.listeners)) listener();
}

function unreadCounter(workspaceId: string, hub: string, since: number): UnreadCounter {
  const key = `${workspaceId}::${memoryHubKey(hub)}`;
  const swarms = useSwarmStore.getState().swarms;
  for (const [k, c] of Array.from(unreadCounters)) {
    if (k === key) continue;
    if (c.workspaceId === workspaceId || !swarms[c.workspaceId]) dropUnreadCounter(k);
  }
  const existing = unreadCounters.get(key);
  if (existing) return existing;
  const c: UnreadCounter = {
    workspaceId, hub, count: 0, open: false, off: null, listeners: new Set(),
    subscribe: (listener) => { c.listeners.add(listener); return () => { c.listeners.delete(listener); }; },
    getSnapshot: () => c.count,
  };
  unreadCounters.set(key, c);
  if (hub) c.off = subscribeMemoryChanges(hub, (change: MemoryChange) => {
    if (c.open) return;
    if (change.when < since) return;
    const s = useSwarmStore.getState().swarms[workspaceId];
    if (!s || !swarmMemoryEntry(change, s.agents)) return;
    c.count += 1;
    tellUnread(c);
  });
  return c;
}

useSwarmStore.subscribe((state) => {
  if (unreadCounters.size === 0) return;
  for (const [k, c] of Array.from(unreadCounters)) if ((!state.swarms[c.workspaceId]||state.swarms[c.workspaceId].historyCold)) dropUnreadCounter(k);
});

export function useSwarmMemoryHub(rootPath: string) {
  const resolution = useMemo(() => memoryHubResolution(rootPath), [rootPath]);
  return useSyncExternalStore(resolution.subscribe, resolution.getSnapshot, resolution.getSnapshot);
}

export function useSwarmMemoryUnread(swarm: SwarmRecord, open: boolean): number {
  const { hub } = useSwarmMemoryHub(swarm.rootPath);
  const counter = useMemo(
    () => unreadCounter(swarm.workspaceId, hub ?? '', swarm.createdAt),
    [swarm.workspaceId, hub, swarm.createdAt],
  );
  const count = useSyncExternalStore(counter.subscribe, counter.getSnapshot);
  useEffect(() => {
    counter.open = open;
    if (open && counter.count !== 0) { counter.count = 0; tellUnread(counter); }
    return () => { counter.open = false; };
  }, [counter, open]);
  return open ? 0 : count;
}

export interface SwarmMemoryPaneProps {
  swarm: SwarmRecord;
}

export const SwarmMemoryPane: React.FC<SwarmMemoryPaneProps> = ({ swarm }) => {
  const resolution = useSwarmMemoryHub(swarm.rootPath);
  const hub = resolution.hub;
  const since = swarm.createdAt;
  const [entries, setEntries] = useState<readonly SwarmMemoryEntry[]>([]);
  const [readError, setReadError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const agents = useRef(swarm.agents);
  agents.current = swarm.agents;
  const record = useRef(swarm);
  record.current = swarm;

  useEffect(() => {
    setEntries([]); setReadError('');
    if (!hub) return;
    let alive = true;
    let reading = false;
    void loadSavedMemory(record.current).then((saved) => {
      if (!alive || saved.length === 0) return;
      setEntries(prev => saved.reduce((all, entry) => foldSwarmMemory(all, entry), prev));
    }).catch(() => {});
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const res = await window.spalestudio.memoryChanges(hub, undefined, MEMORY_CHANGE_LIMIT);
        if (!res?.ok) throw new Error(res?.error || 'Could not read this memory hub.');
        if (!alive) return;
        setReadError('');
        const entries = swarmMemoryEntries(res.changes ?? [], agents.current, since);
        setEntries(prev => entries.reduce((all, entry) => foldSwarmMemory(all, entry), prev));
      } catch (err) { if (alive) setReadError(err instanceof Error ? err.message : String(err)); }
      finally { reading = false; }
    };
    void read();
    const t = window.setInterval(() => { void read(); }, REREAD_MS);
    const off = subscribeMemoryChanges(hub, (change: MemoryChange) => {
      if (!alive || change.when < since) return;
      const entry = swarmMemoryEntry(change, agents.current);
      if (entry) setEntries(prev => foldSwarmMemory(prev, entry));
    });
    return () => { alive = false; window.clearInterval(t); off(); };
  }, [hub, since]);

  useEffect(() => { if (entries.length) saveMemory(record.current, entries); }, [entries]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const written = useMemo(() => entries.length, [entries]);

  return (
    <div className="ssd-pane">
      <div className="ssd-pane-head">
        <span className="ssd-pane-mark"><MemoryMark size={18} /></span>
        <div className="ssd-pane-title">
          <h3>Memory</h3>
          <div className="ssd-pane-sub">
            <span>SpaleMemory</span>
            {written > 0 && <span>{written} {written === 1 ? 'memory' : 'memories'}</span>}
          </div>
          {hub && <div className="ssd-pane-sub" title={hub} style={{ overflowWrap: 'anywhere' }}>Writing to {hub}</div>}
        </div>
      </div>
      <div className="ssd-pane-body ssmy-feed">
        {(resolution.error || readError) && <p role="alert" className="ssmy-empty">{resolution.error || readError}</p>}
        {entries.length === 0
          ? !resolution.error && !readError && <p className="ssmy-empty">{resolution.loading ? 'Looking for the memory hub…' : swarmMemoryEmptyLine(!!hub)}</p>
          : entries.map((e) => <MemoryRow key={e.key} entry={e} now={now} />)}
      </div>
    </div>
  );
};
