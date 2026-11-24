import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  MEMORY_CARD_GAP, MEMORY_CARD_H, MEMORY_CARD_W, memoryCardSpot,
  type MemoryCardViewport,
} from '../../lib/swarm/memory-feed';
import type { SwarmGitEvent } from '../../lib/swarm/git-feed';
import { MemoryDeck, type MemoryBoardAgent } from './MemoryNoteCard';
import { BranchMark, CommitMark, roleColor } from './SwarmMarks';
import { useSwarmStyles } from './swarm-styles';


export type GitDeck = MemoryDeck<SwarmGitEvent>;

export interface GitEventCardProps {
  event: SwarmGitEvent;
  leaving: boolean;
  tone?: string;
  onOpen?: () => void;
}

export const GitEventCard: React.FC<GitEventCardProps> = ({ event, leaving, tone, onOpen }) => {
  const said = event.agentLabel ? `${event.agentLabel} ${event.verb}` : event.verb;
  return (
    <div
      className={`ssmn-card${leaving ? ' is-leaving' : ''}`}
      style={tone ? ({ ['--card-tone' as string]: tone } as React.CSSProperties) : undefined}
      role="status"
      aria-live="polite"
    >
      <span className="ssmn-edge" aria-hidden="true" />
      <div className="ssmn-head">
        <span className="ssmn-mark">{event.kind === 'push' ? <BranchMark size={13} /> : <CommitMark size={13} />}</span>
        <span className="ssmn-where ssgc-where">{event.branch ? `Git · ${event.branch}` : 'Git'}</span>
        <span className="ssgc-oid">{event.shortOid}</span>
      </div>
      {onOpen
        ? <button type="button" className="ssmn-title is-btn" onClick={onOpen} title={event.title}>{event.title}</button>
        : <span className="ssmn-title" title={event.title}>{event.title}</span>}
      <div className="ssmn-said">{said}</div>
    </div>
  );
};


const GitSlot: React.FC<{
  deck: GitDeck;
  slot: string;
  event: SwarmGitEvent;
  leaving: boolean;
  agent: MemoryBoardAgent;
  board: number;
  view: MemoryCardViewport | null;
  onOpen?: () => void;
}> = ({ deck, slot, event, leaving, agent, board, view, onOpen }) => {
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
  }, [event.key]);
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
      <GitEventCard
        event={event}
        leaving={leaving}
        tone={roleColor(agent.role)}
        onOpen={onOpen ? () => { onOpen(); deck.dismiss(slot); } : undefined}
      />
    </div>
  );
};

export interface SwarmGitNotesProps {
  deck: GitDeck;
  agents: readonly MemoryBoardAgent[];
  board: number;
  view?: MemoryCardViewport | null;
  onOpenGit?: () => void;
}

export const SwarmGitNotes: React.FC<SwarmGitNotesProps> = ({ deck, agents, board, view, onOpenGit }) => {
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
          <GitSlot
            key={`${slot}:${entry.key}`}
            deck={deck} slot={slot} event={entry} leaving={leaving}
            agent={agent} board={board} view={view ?? null} onOpen={onOpenGit}
          />
        );
      })}
    </>
  );
};
