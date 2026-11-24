import React, {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import type { MemoryChange } from '../../../shared/types';
import type { SwarmRole } from '../../lib/swarm/types';
import { resolveMemoryHub, subscribeMemoryChanges } from '../../lib/memory/changes';
import { openMemoryNote } from '../../lib/memory/open-note';
import {
  MEMORY_CARD_GAP, MEMORY_CARD_H, MEMORY_CARD_W, memoryCardSpot, swarmMemoryEntry,
  type MemoryCardViewport, type SwarmMemoryEntry,
} from '../../lib/swarm/memory-feed';
import { MemoryMark, roleColor } from './SwarmMarks';
import { useSwarmStyles } from './swarm-styles';


export const MEMORY_HOLD_MS = 4_000;
const EXIT_MS = 240;
const SWEEP_MS = 120;
const QUEUE_MAX = 4;


export interface DeckEntry { key: string }

export interface MemoryShow<T extends DeckEntry = SwarmMemoryEntry> {
  slot: string;
  entry: T;
  leaving: boolean;
}

const NO_SHOWS: readonly MemoryShow<DeckEntry>[] = [];

export class MemoryDeck<T extends DeckEntry = SwarmMemoryEntry> {
  private live = new Map<string, { entry: T; until: number; goneAt: number | null; held: boolean }>();
  constructor(private readonly holdMs: number = MEMORY_HOLD_MS) {}
  private waiting = new Map<string, T[]>();
  private shows: readonly MemoryShow<T>[] = NO_SHOWS as readonly MemoryShow<T>[];
  private listeners = new Set<() => void>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getSnapshot = (): readonly MemoryShow<T>[] => this.shows;

  push(slot: string, entry: T, now: number = Date.now()): void {
    if (!slot || !entry) return;
    const showing = this.live.get(slot);
    if (showing) {
      if (showing.entry.key === entry.key) return;
      const queue = this.waiting.get(slot) ?? [];
      if (queue.some((e) => e.key === entry.key)) return;
      queue.push(entry);
      while (queue.length > QUEUE_MAX) queue.shift();
      this.waiting.set(slot, queue);
      return;
    }
    this.live.set(slot, { entry, until: now + this.holdMs, goneAt: null, held: false });
    this.publish();
    this.run();
  }

  dismiss(slot: string): void {
    const showing = this.live.get(slot);
    if (!showing || showing.goneAt !== null) return;
    showing.goneAt = Date.now();
    this.publish();
    this.run();
  }

  hold(slot: string): void {
    const s = this.live.get(slot);
    if (s && s.goneAt === null) s.held = true;
  }

  release(slot: string, now: number = Date.now()): void {
    const s = this.live.get(slot);
    if (!s || !s.held) return;
    s.held = false;
    s.until = Math.max(s.until, now + 1500);
    this.run();
  }

  clear(): void {
    this.live.clear();
    this.waiting.clear();
    this.stop();
    this.publish();
  }

  private sweep(): void {
    const now = Date.now();
    let changed = false;
    for (const [slot, showing] of Array.from(this.live)) {
      if (showing.goneAt !== null) {
        if (now - showing.goneAt < EXIT_MS) continue;
        this.live.delete(slot);
        changed = true;
        const queue = this.waiting.get(slot);
        const next = queue?.shift();
        if (queue && queue.length === 0) this.waiting.delete(slot);
        if (next) this.live.set(slot, { entry: next, until: now + this.holdMs, goneAt: null, held: false });
        continue;
      }
      if (!showing.held && now >= showing.until) { showing.goneAt = now; changed = true; }
    }
    if (changed) this.publish();
    if (this.live.size === 0) this.stop();
  }

  private publish(): void {
    const shows: MemoryShow<T>[] = [];
    for (const [slot, showing] of this.live) shows.push({ slot, entry: showing.entry, leaving: showing.goneAt !== null });
    this.shows = shows.length === 0 ? (NO_SHOWS as readonly MemoryShow<T>[]) : shows;
    for (const listener of Array.from(this.listeners)) listener();
  }

  private run(): void {
    if (this.sweeper !== null || this.live.size === 0) return;
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
  }

  private stop(): void {
    if (this.sweeper === null) return;
    clearInterval(this.sweeper);
    this.sweeper = null;
  }
}


export interface MemoryNoteCardProps {
  entry: SwarmMemoryEntry;
  leaving: boolean;
  tone?: string;
  minimal?: boolean;
  onOpen?: () => void;
}

export const MemoryNoteCard: React.FC<MemoryNoteCardProps> = ({ entry, leaving, tone, minimal, onOpen }) => {
  const said = entry.agentLabel ? `${entry.agentLabel} ${entry.verb}` : entry.verb;
  return (
    <div
      className={`ssmn-card${leaving ? ' is-leaving' : ''}${minimal ? ' is-minimal' : ''}`}
      style={tone ? ({ ['--card-tone' as string]: tone } as React.CSSProperties) : undefined}
      role="status"
      aria-live="polite"
    >
      <span className="ssmn-edge" aria-hidden="true" />
      <div className="ssmn-head">
        <span className="ssmn-mark"><MemoryMark size={13} /></span>
        <span className="ssmn-where">SpaleMemory</span>
      </div>
      {onOpen
        ? <button type="button" className="ssmn-title is-btn" onClick={onOpen} title={entry.title}>{entry.title}</button>
        : <span className="ssmn-title" title={entry.title}>{entry.title}</span>}
      {!minimal && (
        <div className="ssmn-said">
          {said}
          {entry.detail && <span className="ssmn-detail">{entry.detail}</span>}
        </div>
      )}
    </div>
  );
};


export interface MemoryBoardAgent {
  id: string;
  label: string;
  role: SwarmRole;
  x: number;
  y: number;
  half: { hw: number; hh: number };
}

const MemorySlot: React.FC<{
  deck: MemoryDeck;
  slot: string;
  entry: SwarmMemoryEntry;
  leaving: boolean;
  agent: MemoryBoardAgent;
  board: number;
  view: MemoryCardViewport | null;
}> = ({ deck, slot, entry, leaving, agent, board, view }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(MEMORY_CARD_H);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => { const h = el.offsetHeight; if (h > 0) setHeight((prev) => (prev === h ? prev : h)); };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [entry.key]);
  const spot = memoryCardSpot(
    { x: agent.x, y: agent.y }, agent.half, board,
    { w: MEMORY_CARD_W, h: height }, MEMORY_CARD_GAP, view,
  );
  return (
    <div
      ref={ref}
      className="ssmn-slot"
      data-place={spot.place}
      data-keeps-wheel
      style={{ left: spot.x, top: spot.y, width: MEMORY_CARD_W }}
    >
      <MemoryNoteCard
        entry={entry}
        leaving={leaving}
        tone={roleColor(agent.role)}
        onOpen={() => { openMemoryNote(entry.hub, entry.title); deck.dismiss(slot); }}
      />
    </div>
  );
};

export interface SwarmMemoryNotesProps {
  deck: MemoryDeck;
  agents: readonly MemoryBoardAgent[];
  board: number;
  view?: MemoryCardViewport | null;
}

export const SwarmMemoryNotes: React.FC<SwarmMemoryNotesProps> = ({ deck, agents, board, view }) => {
  useSwarmStyles();
  const shows = useSyncExternalStore(deck.subscribe, deck.getSnapshot);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  if (shows.length === 0) return null;
  return (
    <>
      {shows.map(({ slot, entry, leaving }) => {
        const agent = byId.get(slot);
        if (!agent) return null;
        return (
          <MemorySlot
            key={`${slot}:${entry.key}`}
            deck={deck} slot={slot} entry={entry} leaving={leaving}
            agent={agent} board={board} view={view ?? null}
          />
        );
      })}
    </>
  );
};


const tileDeck = new MemoryDeck();

export function tileMemoryDeck(): MemoryDeck {
  return tileDeck;
}

export interface TileMemoryNoteProps {
  sessionId: string;
  cwd: string;
  cliId?: string;
  name?: string;
}

export const TileMemoryNote: React.FC<TileMemoryNoteProps> = ({ sessionId, cwd, cliId, name }) => {
  useSwarmStyles();
  const shows = useSyncExternalStore(tileDeck.subscribe, tileDeck.getSnapshot);

  useEffect(() => {
    const folder = (cwd ?? '').trim();
    const cli = (cliId ?? '').trim();
    if (!folder || !cli || !sessionId) return undefined;
    const roster = [{ id: sessionId, label: (name ?? '').trim() || cli, agentType: cli, sessionId }];
    let alive = true;
    let off: (() => void) | null = null;
    void resolveMemoryHub(folder).then((hub) => {
      if (!alive || !hub) return;
      off = subscribeMemoryChanges(hub, (change: MemoryChange) => {
        const entry = swarmMemoryEntry(change, roster);
        if (entry) tileDeck.push(sessionId, entry);
      });
    });
    return () => { alive = false; off?.(); };
  }, [sessionId, cwd, cliId, name]);

  const show = shows.find((s) => s.slot === sessionId);
  const dismiss = useCallback(() => tileDeck.dismiss(sessionId), [sessionId]);
  if (!show) return null;
  return (
    <div className="ssmn-tile" data-keeps-wheel>
      <MemoryNoteCard
        entry={show.entry}
        leaving={show.leaving}
        minimal
        onOpen={() => { openMemoryNote(show.entry.hub, show.entry.title); dismiss(); }}
      />
    </div>
  );
};
