import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import type { SwarmMessageType } from '../../lib/swarm/types';
import {
  MEMORY_CARD_GAP, MEMORY_CARD_H, MEMORY_CARD_W, memoryCardSpot,
  type MemoryCardViewport,
} from '../../lib/swarm/memory-feed';
import { MemoryDeck, type MemoryBoardAgent } from './MemoryNoteCard';
import { roleColor } from './SwarmMarks';
import { useSwarmStyles } from './swarm-styles';


export const SAY_HOLD_MS = 8_000;

export interface SayEntry {
  key: string;
  msgId: string;
  from: string;
  type: SwarmMessageType;
  headline: string;
  sentence: string;
  full: string;
}

export type SayDeck = MemoryDeck<SayEntry>;
export const saySwarmDeck = (): SayDeck => new MemoryDeck<SayEntry>(SAY_HOLD_MS);

export const SayCard: React.FC<{ entry: SayEntry; leaving: boolean; tone: string; open: boolean; onOpen?: () => void; onDismiss: () => void }> = ({ entry, leaving, tone, open, onOpen, onDismiss }) => (
  <div
    className={`ssmn-card sssy-card${leaving ? ' is-leaving' : ''}${open ? ' is-open' : ''}`}
    style={{ ['--card-tone' as string]: tone } as React.CSSProperties}
    role="status"
    aria-live="polite"
    data-type={entry.type}
  >
    <span className="ssmn-edge" aria-hidden="true" />
    <div className="ssmn-head">
      <span className="ssmn-where sssy-from">{entry.from}</span>
      <button type="button" className="sssy-x" onClick={onDismiss} aria-label="Dismiss"><X size={11} /></button>
    </div>
    {onOpen
      ? <button type="button" className="ssmn-title is-btn" onClick={onOpen} title="Open in Chat">{entry.headline}</button>
      : <span className="ssmn-title">{entry.headline}</span>}
    {(open ? entry.full : entry.sentence) && <div className="ssmn-said sssy-said">{open ? entry.full : entry.sentence}</div>}
  </div>
);

const SaySlot: React.FC<{
  deck: SayDeck;
  slot: string;
  entry: SayEntry;
  leaving: boolean;
  agent: MemoryBoardAgent;
  board: number;
  view: MemoryCardViewport | null;
  onOpen?: (messageId: string) => void;
}> = ({ deck, slot, entry, leaving, agent, board, view, onOpen }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(MEMORY_CARD_H);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const read = () => { const h = el.offsetHeight; if (h > 0) setHeight((prev) => (prev === h ? prev : h)); };
    read();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [entry.key, open]);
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
      onMouseEnter={() => { deck.hold(slot); setOpen(true); }}
      onMouseLeave={() => { deck.release(slot); setOpen(false); }}
    >
      <SayCard
        entry={entry}
        leaving={leaving}
        tone={entry.type === 'escalation' ? 'var(--danger)' : roleColor(agent.role)}
        open={open}
        onOpen={onOpen ? () => { onOpen(entry.msgId); deck.dismiss(slot); } : undefined}
        onDismiss={() => deck.dismiss(slot)}
      />
    </div>
  );
};

export interface SwarmSayNotesProps {
  deck: SayDeck;
  agents: readonly MemoryBoardAgent[];
  board: number;
  view?: MemoryCardViewport | null;
  onOpenMessage?: (messageId: string) => void;
}

export const SwarmSayNotes: React.FC<SwarmSayNotesProps> = ({ deck, agents, board, view, onOpenMessage }) => {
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
          <SaySlot
            key={`${slot}:${entry.key}`}
            deck={deck} slot={slot} entry={entry} leaving={leaving}
            agent={agent} board={board} view={view ?? null} onOpen={onOpenMessage}
          />
        );
      })}
    </>
  );
};
