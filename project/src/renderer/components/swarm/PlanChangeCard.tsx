import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { BoardStatus, BoardTask } from '../../../shared/types';
import type { SwarmRole } from '../../lib/swarm/types';
import { useSwarmStore } from '../../stores/swarm-store';
import { noteBoardUserAction } from '../../lib/notify';
import { OWN_ACTION_MS } from '../../lib/notify/gate';
import {
  PLAN_SECTION_LABEL, boardSnapshot, diffBoard, diffPlan, mergePlanCards, planCardDuration, planCardSections,
  type BoardSnapshot, type PlanCard, type PlanCardItem, type PlanChangeGroup, type PlanChangeKind, type PlanSnapshot,
} from '../../lib/swarm/plan-diff';
import { RoleMark, roleColor } from './SwarmMarks';
import { BoardSourceMark, DismissMark } from '../common/NotifyMarks';
import { useSwarmStyles } from './swarm-styles';


const EXIT_MS = 240;

const SWEEP_MS = 120;

const BOARD_POLL_MS = 4_000;

const BOARD_SETTLE_MS = 1_500;


export interface PlanDeckEntry {
  card: PlanCard;
  leaving: boolean;
}

const NO_ENTRIES: readonly PlanDeckEntry[] = [];

class PlanDeck {
  private cards: readonly PlanCard[] = [];
  private entries: readonly PlanDeckEntry[] = NO_ENTRIES;
  private listeners = new Set<() => void>();
  private deadline = new Map<string, number>();
  private goneAt = new Map<string, number>();
  private held = new Set<string>();
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private lastSweep = 0;
  private minted = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getSnapshot = (): readonly PlanDeckEntry[] => this.entries;

  clear():void {this.stop();this.cards=[];this.deadline.clear();this.goneAt.clear();this.held.clear();this.publish();}

  push(groups: readonly PlanChangeGroup[], now: number): void {
    if (groups.length === 0) return;
    const before = this.cards;
    const after = mergePlanCards(before, groups, now, () => `sspc-${++this.minted}`);
    if (after === before) return;
    for (const card of after) {
      const prev = before.find((c) => c.id === card.id);
      if (!prev || prev.updatedAt !== card.updatedAt) {
        this.deadline.set(card.id, now + planCardDuration(card.items.length));
        this.goneAt.delete(card.id);
      }
    }
    this.cards = after;
    this.publish();
    this.run();
  }

  dismiss(id: string): void {
    if (this.goneAt.has(id)) return;
    this.goneAt.set(id, Date.now());
    this.publish();
    this.run();
  }

  hold(id: string): void { this.held.add(id); }
  release(id: string): void { this.held.delete(id); }

  private sweep(): void {
    const now = Date.now();
    const elapsed = Math.max(0, now - this.lastSweep);
    this.lastSweep = now;
    let changed = false;
    const keep: PlanCard[] = [];

    for (const card of this.cards) {
      const gone = this.goneAt.get(card.id);
      if (gone !== undefined) {
        if (now - gone >= EXIT_MS) { changed = true; continue; }
        keep.push(card);
        continue;
      }
      if (this.held.has(card.id)) {
        this.deadline.set(card.id, (this.deadline.get(card.id) ?? now) + elapsed);
      } else if (now >= (this.deadline.get(card.id) ?? now)) {
        this.goneAt.set(card.id, now);
        changed = true;
      }
      keep.push(card);
    }

    if (changed) {
      this.cards = keep;
      this.publish();
    }
    if (this.cards.length === 0) this.stop();
  }

  private publish(): void {
    const live = new Set(this.cards.map((c) => c.id));
    for (const map of [this.deadline, this.goneAt]) for (const id of map.keys()) if (!live.has(id)) map.delete(id);
    for (const id of this.held) if (!live.has(id)) this.held.delete(id);
    this.entries = this.cards.length === 0
      ? NO_ENTRIES
      : this.cards.map((card) => ({ card, leaving: this.goneAt.has(card.id) }));
    for (const listener of this.listeners) listener();
  }

  private run(): void {
    if (this.sweeper !== null || this.cards.length === 0) return;
    this.lastSweep = Date.now();
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
  }

  private stop(): void {
    if (this.sweeper === null) return;
    clearInterval(this.sweeper);
    this.sweeper = null;
  }
}


interface MarkProps { size?: number; strokeWidth?: number }

const markBase = (size: number, strokeWidth: number) => ({
  viewBox: '0 0 24 24',
  width: size,
  height: size,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
});

const AddedMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 2 }) => (
  <svg {...markBase(size, strokeWidth)}><path d="M12 5v14" /><path d="M5 12h14" /></svg>
);

const MovedMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 2 }) => (
  <svg {...markBase(size, strokeWidth)}><path d="M4 12h14" /><path d="m13 7 5 5-5 5" /></svg>
);

const DoneMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 2 }) => (
  <svg {...markBase(size, strokeWidth)}><path d="m4.5 12.5 4.5 4.5L19.5 6.5" /></svg>
);

const RemovedMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 2 }) => (
  <svg {...markBase(size, strokeWidth)}><path d="M5 12h14" /></svg>
);

const BlockedMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 2 }) => (
  <svg {...markBase(size, strokeWidth)}><path d="M5 12h14" /><path d="M8 7v10" /><path d="M16 7v10" /></svg>
);

const NoteMark: React.FC<MarkProps> = ({ size = 11, strokeWidth = 1.8 }) => (
  <svg {...markBase(size, strokeWidth)}>
    <path d="M6 4h8l4 4v12H6z" /><path d="M14 4v4h4" /><path d="M9 13h6" /><path d="M9 16.5h4" />
  </svg>
);

const KIND_MARK: Record<PlanChangeKind, React.FC<MarkProps>> = {
  added: AddedMark,
  moved: MovedMark,
  done: DoneMark,
  removed: RemovedMark,
  blocked: BlockedMark,
  note: NoteMark,
};


const PlanLine: React.FC<{ item: PlanCardItem; onOpen?: () => void }> = ({ item, onOpen }) => {
  const body = item.kind === 'note' ? (
    <>
      <q className="sspc-quote">{item.detail}</q>
      <span className="sspc-on">{item.title}</span>
    </>
  ) : (
    <>
      <span className="sspc-title">{item.title}</span>
      {item.detail && <span className="sspc-detail">{item.detail}</span>}
    </>
  );

  const style = { ['--i' as string]: item.seq } as React.CSSProperties;
  return (
    <li className="sspc-line" style={style}>
      {onOpen
        ? <button type="button" className="sspc-line-body is-btn" onClick={onOpen}>{body}</button>
        : <span className="sspc-line-body">{body}</span>}
    </li>
  );
};


export interface PlanChangeCardProps {
  card: PlanCard;
  leaving: boolean;
  predicate: string;
  tone: string;
  mark: React.ReactNode;
  onOpenItem?: (item: PlanCardItem) => void;
  onDismiss: (id: string) => void;
  onHold: (id: string) => void;
  onRelease: (id: string) => void;
}

export const PlanChangeCard: React.FC<PlanChangeCardProps> = ({ card, leaving, predicate, tone, mark, onOpenItem, onDismiss, onHold, onRelease }) => {
  const sections = useMemo(() => planCardSections(card), [card]);
  const id = card.id;
  const life = planCardDuration(card.items.length);

  useEffect(() => () => onRelease(id), [id, onRelease]);

  return (
    <div
      className={`sspc-card${leaving ? ' is-leaving' : ''}`}
      style={{ ['--card-tone' as string]: tone, ['--card-life' as string]: `${life}ms` } as React.CSSProperties}
      onMouseEnter={() => onHold(id)}
      onMouseLeave={() => onRelease(id)}
      role="status"
      aria-live="polite"
    >
      <span className="sspc-edge" aria-hidden="true" />

      <div className="sspc-head">
        <span className="sspc-mark">{mark}</span>
        <div className="sspc-said">
          <b className="sspc-actor">{card.actor}</b> <span className="sspc-predicate">{predicate}</span>
        </div>
        <span className="sspc-count" key={card.items.length}>{card.items.length}</span>
        <button type="button" className="sspc-x" onClick={() => onDismiss(id)} aria-label="Dismiss">
          <DismissMark size={11} />
        </button>
      </div>

      {sections.map(({ kind, items }) => {
        const Mark = KIND_MARK[kind];
        return (
          <div className="sspc-section" data-kind={kind} key={kind}>
            <div className="sspc-section-head">
              <Mark />
              <span>{PLAN_SECTION_LABEL[kind]}</span>
              <em key={items.length}>{items.length}</em>
            </div>
            <ul className="sspc-lines">
              {items.map((item) => (
                <PlanLine
                  key={`${item.kind}:${item.entity}:${item.id}:${item.detail ?? ''}`}
                  item={item}
                  onOpen={onOpenItem ? () => { onOpenItem(item); onDismiss(id); } : undefined}
                />
              ))}
            </ul>
          </div>
        );
      })}

      {card.dropped > 0 && (
        <div className="sspc-dropped">
          {card.dropped} earlier {card.dropped === 1 ? 'change' : 'changes'} not shown
        </div>
      )}

      <span className="sspc-drain" key={card.updatedAt} aria-hidden="true" />
    </div>
  );
};


interface PlanChangeLayerProps {
  deck: PlanDeck;
  predicate: string;
  toneFor: (actor: string) => string;
  markFor: (actor: string) => React.ReactNode;
  onOpenItem?: (item: PlanCardItem) => void;
  clearsBottomBar?: boolean;
}

const PlanChangeLayer: React.FC<PlanChangeLayerProps> = ({ deck, predicate, toneFor, markFor, onOpenItem, clearsBottomBar }) => {
  useSwarmStyles();
  const entries = useSyncExternalStore(deck.subscribe, deck.getSnapshot);
  const dismiss = useCallback((id: string) => deck.dismiss(id), [deck]);
  const hold = useCallback((id: string) => deck.hold(id), [deck]);
  const release = useCallback((id: string) => deck.release(id), [deck]);

  if (entries.length === 0) return null;
  return (
    <div className={`sspc-layer${clearsBottomBar ? ' clears-bar' : ''}`} data-keeps-wheel>
      {entries.map(({ card, leaving }) => (
        <PlanChangeCard
          key={card.id}
          card={card}
          leaving={leaving}
          predicate={predicate}
          tone={toneFor(card.actor)}
          mark={markFor(card.actor)}
          onOpenItem={onOpenItem}
          onDismiss={dismiss}
          onHold={hold}
          onRelease={release}
        />
      ))}
    </div>
  );
};


interface SwarmWatch {
  off?:()=>void;
  deck: PlanDeck;
  roles: Map<string, SwarmRole>;
}

const swarmWatches = new Map<string, SwarmWatch>();

function watchSwarm(workspaceId: string): SwarmWatch {
  const existing = swarmWatches.get(workspaceId);
  if (existing) return existing;

  const watch: SwarmWatch = { deck: new PlanDeck(), roles: new Map() };
  swarmWatches.set(workspaceId, watch);

  const readPlan = (): PlanSnapshot | null => {
    const record = useSwarmStore.getState().swarms[workspaceId];
    if (!record||record.historyCold) return null;
    for (const agent of record.agents) watch.roles.set(agent.label, agent.role);
    return { goals: record.goals, tasks: record.tasks };
  };

  let previous = readPlan();
  let lastRev = useSwarmStore.getState().rev;

  watch.off=useSwarmStore.subscribe((s) => {
    if(!s.swarms[workspaceId]||s.swarms[workspaceId].historyCold) {
      previous=null;watch.off?.();watch.roles.clear();watch.deck.clear();swarmWatches.delete(workspaceId);return;
    }
    if (s.rev === lastRev) return;
    lastRev = s.rev;
    const next = readPlan();
    if (!next || !previous) { previous = next; return; }
    if (previous.goals === next.goals && previous.tasks === next.tasks) return;
    const groups = diffPlan(previous, next);
    previous = next;
    watch.deck.push(groups, Date.now());
  });

  return watch;
}

export interface SwarmPlanChangesProps {
  workspaceId: string;
  onOpenPlan?: () => void;
}

export const SwarmPlanChanges: React.FC<SwarmPlanChangesProps> = ({ workspaceId, onOpenPlan }) => {
  const watch = useMemo(() => watchSwarm(workspaceId), [workspaceId]);

  const toneFor = useCallback((actor: string) => roleColor(watch.roles.get(actor) ?? 'custom'), [watch]);
  const markFor = useCallback((actor: string) => <RoleMark role={watch.roles.get(actor) ?? 'custom'} size={13} />, [watch]);
  const open = useRef(onOpenPlan); open.current = onOpenPlan;
  const openPlan = useCallback(() => { open.current?.(); }, []);

  return (
    <PlanChangeLayer
      deck={watch.deck}
      predicate="updated the plan"
      toneFor={toneFor}
      markFor={markFor}
      onOpenItem={onOpenPlan ? openPlan : undefined}
      clearsBottomBar
    />
  );
};


const ownBoardEdits = new Map<string, number>();

export function noteBoardEdit(taskId: string): void {
  ownBoardEdits.set(taskId, Date.now());
  noteBoardUserAction(taskId);
  if (ownBoardEdits.size > 64) {
    const cutoff = Date.now() - OWN_ACTION_MS * 4;
    for (const [id, at] of ownBoardEdits) if (at < cutoff) ownBoardEdits.delete(id);
  }
}

function isOwnBoardEdit(taskId: string): boolean {
  const at = ownBoardEdits.get(taskId);
  return at !== undefined && Date.now() - at < OWN_ACTION_MS;
}

interface BoardWatch {
  deck: PlanDeck;
  previous: BoardSnapshot | null;
  settleUntil: number;
}

const boardWatches = new Map<string, BoardWatch>();

function watchBoard(projectId: string): BoardWatch {
  const existing = boardWatches.get(projectId);
  if (existing) return existing;
  const watch: BoardWatch = { deck: new PlanDeck(), previous: null, settleUntil: Date.now() + BOARD_SETTLE_MS };
  boardWatches.set(projectId, watch);
  return watch;
}

export interface BoardPlanChangesProps {
  projectId: string;
  tasks: readonly BoardTask[];
  columnLabel: (status: BoardStatus) => string;
  projectName: string;
  onRefresh: () => void;
}

const BOARD_TONE = 'var(--info)';

export const BoardPlanChanges: React.FC<BoardPlanChangesProps> = ({ projectId, tasks, columnLabel, projectName, onRefresh }) => {
  const watch = useMemo(() => watchBoard(projectId), [projectId]);

  const label = useRef(columnLabel); label.current = columnLabel;
  const name = useRef(projectName); name.current = projectName;
  const refresh = useRef(onRefresh); refresh.current = onRefresh;

  useEffect(() => {
    const now = Date.now();
    const before = now < watch.settleUntil ? null : watch.previous;
    watch.previous = boardSnapshot(tasks);
    if (!before) return;
    watch.deck.push(diffBoard(before, tasks, {
      isOwn: isOwnBoardEdit,
      columnLabel: (s) => label.current(s),
      actor: name.current,
    }, now), now);
  }, [tasks, watch]);

  useEffect(() => {
    const timer = setInterval(() => { if (document.hasFocus()) refresh.current(); }, BOARD_POLL_MS);
    return () => clearInterval(timer);
  }, [projectId]);

  const toneFor = useCallback(() => BOARD_TONE, []);
  const markFor = useCallback(() => <BoardSourceMark size={13} />, []);

  return (
    <PlanChangeLayer
      deck={watch.deck}
      predicate="changed outside this window"
      toneFor={toneFor}
      markFor={markFor}
    />
  );
};
