import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardStatus, BoardTask } from '../../../shared/types';
import type { SwarmRecord, SwarmTask } from '../../lib/swarm/types';
import { BOARD_CHANGED_EVENT } from '../../lib/board/open-project';
import { boardPlacementNote, movePlanBoardCard } from '../../lib/swarm/board-mirror';
import { noteBoardUserAction } from '../../lib/notify/sources/board';
import { roleColor } from './SwarmMarks';
import { TASK_META } from './swarm-ui';
import { useSwarmStyles } from './swarm-styles';
import { taskReviewSummary } from '../../lib/swarm/plan-fold';
import { isDomElement } from '../../lib/owner-document';


const LANES: Array<{ id: BoardStatus; label: string; tone: string; always: boolean }> = [
  { id: 'todo', label: 'To do', tone: 'var(--text-tertiary)', always: true },
  { id: 'doing', label: 'In progress', tone: 'var(--accent)', always: true },
  { id: 'review', label: 'In review', tone: 'var(--info, var(--accent))', always: true },
  { id: 'done', label: 'Complete', tone: 'var(--success)', always: true },
  { id: 'cancelled', label: 'Cancelled', tone: 'var(--danger)', always: false },
];

export const SwarmPlanBoard: React.FC<{ swarm: SwarmRecord; onFocusTask: (taskId: string) => void }> = ({ swarm, onFocusTask }) => {
  useSwarmStyles();
  const boardId = swarm.boardProjectId;
  const [cards, setCards] = useState<BoardTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropLane, setDropLane] = useState<BoardStatus | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const laneViewport = useRef<HTMLDivElement>(null);
  const hasCards = !!cards?.length;
  useEffect(() => {
    const viewport = laneViewport.current;
    const pane = viewport?.closest<HTMLElement>('.ssg-plan-pane');
    if (!viewport || !pane) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || !event.deltaY || event.defaultPrevented) return;
      if (isDomElement(event.target) && event.target.closest('select, input, textarea, [contenteditable="true"]')) return;
      const atStart = viewport.scrollTop <= 0;
      const atEnd = viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1;
      if (!(event.deltaY < 0 ? atStart : atEnd)) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pane.clientHeight : 1);
      const top = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, pane.scrollTop + delta));
      if (top === pane.scrollTop) return;
      event.preventDefault();
      pane.scrollTop = top;
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [boardId, hasCards]);
  const activeBoard = useRef(boardId);
  activeBoard.current = boardId;
  const loadVersion = useRef(0);
  const mutationBoard = useRef<string | null>(null);
  const load = useCallback(async () => {
    if (!boardId || mutationBoard.current === boardId) return;
    const version = ++loadVersion.current;
    try {
      const next = await window.spalestudio.boardTasksGet(boardId);
      if (activeBoard.current === boardId && loadVersion.current === version) { setCards(next); setError(null); }
    } catch (cause) {
      if (activeBoard.current === boardId && loadVersion.current === version) setError(cause instanceof Error ? cause.message : 'Could not load this board.');
    }
  }, [boardId]);
  useEffect(() => {
    activeBoard.current = boardId;
    setCards(null); setError(null); setAnnouncement(''); setDraggedId(null); setDropLane(null); setSavingId(null);
    return () => { loadVersion.current++; if (activeBoard.current === boardId) activeBoard.current = undefined; };
  }, [boardId]);
  useEffect(() => { void load(); }, [load, swarm.tasks]);
  useEffect(() => {
    if (!boardId) return undefined;
    const on = (e: Event) => { if ((e as CustomEvent<string>).detail === boardId) void load(); };
    window.addEventListener(BOARD_CHANGED_EVENT, on);
    const t = setInterval(() => void load(), 20_000);
    return () => { window.removeEventListener(BOARD_CHANGED_EVENT, on); clearInterval(t); };
  }, [boardId, load]);
  const move = useCallback(async (card: BoardTask, status: BoardStatus) => {
    if (!boardId || activeBoard.current !== boardId || mutationBoard.current
      || (card.status === status && card.operatorStatus === status)) return;
    mutationBoard.current = boardId;
    loadVersion.current++;
    setSavingId(card.id); setError(null); setDraggedId(null); setDropLane(null);
    let saved = false;
    try {
      noteBoardUserAction(card.id);
      const result = await movePlanBoardCard(boardId, card, status, window.spalestudio);
      saved = true;
      if (activeBoard.current === boardId) {
        setCards(current => current?.map(item => item.id === card.id ? result.card : item) ?? null);
        const lane = LANES.find(item => item.id === status)?.label ?? status;
        setAnnouncement(`${card.title} moved to ${lane} by Operator.${status === 'done' ? ' Plan verification is unchanged.' : ''}`);
      }
      if (result.changed) window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: boardId }));
    } catch (cause) {
      if (activeBoard.current === boardId) setError(cause instanceof Error ? cause.message : 'The card could not be moved.');
    } finally {
      mutationBoard.current = null;
      if (activeBoard.current === boardId) { setSavingId(null); if (saved) void load(); }
    }
  }, [boardId, load]);
  const taskOf = useMemo(() => {
    const byId = new Map(swarm.tasks.map((t) => [t.id, t]));
    const m = new Map<string, SwarmTask>();
    for (const [taskId, cardId] of Object.entries(swarm.boardTaskIds ?? {})) { const t = byId.get(taskId); if (t) m.set(cardId, t); }
    return m;
  }, [swarm.boardTaskIds, swarm.tasks]);
  const agentByLabel = useMemo(() => new Map(swarm.agents.map((a) => [a.label, a])), [swarm.agents]);
  if (!boardId) return null;
  if (!cards) return error ? <p className="sspb-none" role="alert">{error} <button onClick={() => void load()}>Retry</button></p> : null;

  const byLane = new Map<BoardStatus, BoardTask[]>();
  for (const c of cards) { const list = byLane.get(c.status) ?? []; list.push(c); byLane.set(c.status, list); }
  for (const list of byLane.values()) list.sort((a, b) => a.sortOrder - b.sortOrder);
  const lanes = LANES.filter((l) => l.always || (byLane.get(l.id)?.length ?? 0) > 0);
  const counts = lanes.map((l) => ({ ...l, n: byLane.get(l.id)?.length ?? 0 })).filter((l) => l.n > 0);

  return (
    <section className="sspb" aria-label="SpaleBoard">
      <div className="sspb-head">
        <b>SpaleBoard</b>
        {counts.length > 0
          ? <span className="sspb-sum">{counts.map((l, i) => <React.Fragment key={l.id}>{i > 0 && ' · '}<i style={{ background: l.tone }} aria-hidden="true" />{l.n} {l.label.toLowerCase()}</React.Fragment>)}</span>
          : <span className="sspb-sum">follows the plan</span>}
      </div>
      {error && <p className="sspb-none" role="alert">{error} <button onClick={() => void load()}>Retry</button></p>}
      <p className="sspb-none" aria-live="polite" style={{ marginBottom: 8 }}>{announcement || 'Drag a card to a lane, or use its Move control.'}</p>
      {cards.length === 0 ? (
        <p className="sspb-none">No cards yet. Each task the coordinator creates lands here, and moves as the plan moves.</p>
      ) : (
        <div ref={laneViewport} className="sspb-lanes" role="region" aria-label="SpaleBoard lanes" tabIndex={0}
          onKeyDown={event => {
            if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
            const viewport = event.currentTarget;
            const page = Math.max(40, viewport.clientHeight - 40);
            const maximum = viewport.scrollHeight - viewport.clientHeight;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? maximum
              : event.key === 'PageDown' ? viewport.scrollTop + page : event.key === 'PageUp' ? viewport.scrollTop - page
              : event.key === 'ArrowDown' ? viewport.scrollTop + 40 : event.key === 'ArrowUp' ? viewport.scrollTop - 40 : undefined;
            if (next === undefined) return;
            const top = Math.max(0, Math.min(maximum, next));
            if (top === viewport.scrollTop) return;
            event.preventDefault();
            viewport.scrollTop = top;
          }}>
          {lanes.map((l) => {
            const list = byLane.get(l.id) ?? [];
            return (
              <div key={l.id} className="sspb-lane" data-lane={l.id} role="group" aria-label={l.label}
                onDragOver={event => {
                  if (!draggedId || savingId) return;
                  event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropLane(l.id);
                }}
                onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropLane(null); }}
                onDrop={event => {
                  event.preventDefault(); setDropLane(null);
                  const card = cards.find(item => item.id === draggedId);
                  if (card && event.dataTransfer.getData('application/x-spalestudio-board-card') === `${boardId}:${card.id}`) void move(card, l.id);
                  setDraggedId(null);
                }}
                style={{ ['--lane-tone' as string]: l.tone, minHeight: 64,
                  outline: dropLane === l.id ? '2px dashed var(--accent)' : undefined,
                  outlineOffset: 3, background: dropLane === l.id ? 'var(--bg-tertiary)' : undefined } as React.CSSProperties}>
                <div className="sspb-lane-head"><span>{l.label}</span><em>{list.length}</em></div>
                {list.map((c) => {
                  const task = taskOf.get(c.id);
                  const owner = task?.ownerAgentLabel ? agentByLabel.get(task.ownerAgentLabel) : undefined;
                  const meta = task ? TASK_META[task.status] : undefined;
                  const review = task && (task.status === 'review' || task.review) ? taskReviewSummary(task, swarm) : undefined;
                  const placement = boardPlacementNote(c, task);
                  const Inner = (
                    <>
                      <span className="sspb-card-title">{c.title}</span>
                      {(owner || meta) && (
                        <span className="sspb-card-meta">
                          {task?.ownerAgentLabel && <span style={owner ? { color: roleColor(owner.role) } : undefined}>{review ? 'Author: ' : ''}{task.ownerAgentLabel}</span>}
                          {task?.ownerAgentLabel && meta && <span className="sspb-dot">·</span>}
                          {meta && <span style={{ color: meta.tone }}>{meta.label.toLowerCase()}</span>}
                        </span>
                      )}
                      {review && <span className="sspb-card-review" data-review-state={review.state}>
                        {review.review && <span className="sspb-reviewer">Reviewer: {review.review.reviewerAgentLabel}</span>}
                        <span className="sspb-review-state">{review.label}</span>
                      </span>}
                      {placement && <span style={{ fontSize: 10.5, lineHeight: '14px', color: 'var(--warning, var(--text-secondary))', overflowWrap: 'anywhere' }}>{placement}</span>}
                    </>
                  );
                  return <div key={c.id} data-card-id={c.id} draggable={!savingId}
                    onDragStart={event => {
                      if (savingId) { event.preventDefault(); return; }
                      setDraggedId(c.id); event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('application/x-spalestudio-board-card', `${boardId}:${c.id}`);
                    }}
                    onDragEnd={() => { setDraggedId(null); setDropLane(null); }}
                    style={{ opacity: draggedId === c.id ? 0.55 : 1 }}>
                    {task
                      ? <button type="button" className="sspb-card" onClick={() => onFocusTask(task.id)} title={c.title}>{Inner}</button>
                      : <div className="sspb-card is-plain" title={c.title}>{Inner}</div>}
                    <label style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, fontSize: 10.5, marginTop: 4, color: 'var(--text-secondary)' }}>
                      Move
                      <select aria-label={`Move ${c.title}`} value={c.status} disabled={!!savingId}
                        onChange={event => void move(c, event.target.value as BoardStatus)}
                        style={{ minWidth: 0, width: '100%', background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-secondary)', borderRadius: 4 }}>
                        {LANES.map(lane => <option key={lane.id} value={lane.id}>{lane.label}</option>)}
                      </select>
                    </label>
                  </div>;
                })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
