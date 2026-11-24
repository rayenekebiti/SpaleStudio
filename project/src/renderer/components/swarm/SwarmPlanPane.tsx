import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { SwarmAgent, SwarmGoalStatus, SwarmPlanEvent, SwarmRecord, SwarmTask } from '../../lib/swarm/types';
import { isPairRoster } from '../../lib/swarm/types';
import { pairTaskReviewLine } from '../../lib/swarm/pair-review';
import { effectiveGoalStatus, parsePlanEvent } from '../../lib/swarm/plan-fold';
import { taskChangeHistory } from '../../lib/swarm/plan-diff';
import { listDir, readFiles } from '../../lib/swarm/fs';
import { joinPath, swarmPaths, swarmScopeOf } from '../../lib/swarm/scope';
import { swarmController } from '../../lib/swarm/controller';
import { AlertMark, CheckMark, GoalMark, RuleMark, roleColor } from './SwarmMarks';
import { TASK_META, shortName } from './swarm-ui';
import { SwarmPlanBoard } from './SwarmPlanBoard';
import { taskReviewSummary } from '../../lib/swarm/plan-fold';
import { useT } from '../../lib/i18n';
import { useOwnerDocument } from '../../lib/owner-document';

const RecordedTime: React.FC<{ at?: number }> = ({ at }) => {
  if (at === undefined || !Number.isFinite(at) || at < 0 || at > 8.64e15) return <>Not recorded</>;
  const date = new Date(at);
  return <time dateTime={date.toISOString()} title={date.toString()}>{date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })}</time>;
};

const TaskDetailDialog: React.FC<{
  task: SwarmTask;
  swarm: SwarmRecord;
  tasks: SwarmTask[];
  onClose: () => void;
  onReturnFocus: () => void;
}> = ({ task, swarm, tasks, onClose, onReturnFocus }) => {
  const ownerDocument = useOwnerDocument();
  const text = useT();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const notes = useMemo(() => [...task.notes].sort((a, b) => a.timestamp - b.timestamp), [task.notes]);
  const [recorded, setRecorded] = useState<{ events: SwarmPlanEvent[]; loading: boolean; incomplete: boolean }>({ events: [], loading: true, incomplete: false });
  const eventDir = swarmPaths(swarm.rootPath, swarmScopeOf(swarm)).planEvents;
  useEffect(() => {
    let cancelled = false;
    setRecorded(current => ({ ...current, loading: true }));
    void (async () => {
      const files = (await listDir(eventDir)).filter(file => !file.isDirectory && /^[^/\\]+\.json$/.test(file.name));
      const events: SwarmPlanEvent[] = [];
      let incomplete = files.length === 0;
      for (let offset = 0; offset < files.length && !cancelled; offset += 64) {
        const batch = files.slice(offset, offset + 64);
        const values = await readFiles(batch.map(file => joinPath(eventDir, file.name)));
        for (let index = 0; index < batch.length; index++) {
          try {
            const value = values[index];
            if (value === null || value === undefined) { incomplete = true; continue; }
            const raw = JSON.parse(value);
            if (raw?.task?.id !== task.id && raw?.taskId !== task.id) continue;
            if (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp) || raw.timestamp < 0 || raw.timestamp > 8.64e15) { incomplete = true; continue; }
            const event = parsePlanEvent(raw, task.workspaceId);
            if (event) events.push(event); else incomplete = true;
          } catch { incomplete = true; }
        }
      }
      if (!cancelled) setRecorded({ events, loading: false, incomplete });
    })().catch(() => { if (!cancelled) setRecorded({ events: [], loading: false, incomplete: true }); });
    return () => { cancelled = true; };
  }, [eventDir, task.id, task.workspaceId, task.updatedAt, swarm.planEventIds]);
  const history = useMemo(() => taskChangeHistory(task, recorded.events), [task, recorded.events]);
  const review = taskReviewSummary(task, swarm);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => { element.close(); onReturnFocus(); };
  }, [onReturnFocus]);
  return createPortal(
    <dialog ref={dialog} className="ssg-detail" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
        if (event.key !== 'Tab') return;
        const stops = event.currentTarget.querySelectorAll<HTMLElement>('button, [tabindex="0"]');
        const first = stops[0]; const last = stops[stops.length - 1];
        if (event.shiftKey && ownerDocument.activeElement === first) { event.preventDefault(); last?.focus({ preventScroll: true }); }
        else if (!event.shiftKey && ownerDocument.activeElement === last) { event.preventDefault(); first?.focus({ preventScroll: true }); }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}>
      <div className="ssg-detail-head">
        <span>{text('swarm.taskDetail.heading')}</span>
        <button ref={closeButton} type="button" className="ssv-icon-btn" onClick={onClose} aria-label={text('common.close')}><X size={16} /></button>
      </div>
      <div className="ssg-detail-body" tabIndex={0} role="region" aria-label={text('swarm.taskDetail.content')}>
        <h2 id={titleId}>{task.title}</h2>
        <dl>
          <dt>{text('swarm.taskDetail.owner')}</dt><dd>{task.ownerAgentLabel || text('swarm.taskDetail.unassigned')}</dd>
          <dt>{text('swarm.taskDetail.status')}</dt><dd>{text(`swarm.taskDetail.status.${task.status}`)}</dd>
          <dt>Reviewer</dt><dd data-task-reviewer>{review.review?.reviewerAgentLabel || 'Not assigned'}</dd>
          <dt>Review progress</dt><dd data-task-review-state={review.state}>{review.label}</dd>
          {review.review && <>
            <dt>Review assigned</dt><dd><RecordedTime at={review.review.assignedAt} /></dd>
            {review.review.startedAt !== undefined && <><dt>Review started</dt><dd><RecordedTime at={review.review.startedAt} /></dd></>}
            <dt>Review updated</dt><dd><RecordedTime at={review.review.updatedAt} /> · {review.review.updatedBy}</dd>
          </>}
          <dt>Created</dt><dd data-task-created><RecordedTime at={history.createdAt} /></dd>
          <dt>Last changed</dt><dd data-task-last-changed><RecordedTime at={history.lastChangedAt} /><p>{history.lastChange}</p></dd>
        </dl>
        <section aria-label="Change history" aria-busy={recorded.loading}>
          <h3>Change history</h3>
          {recorded.loading && <p role="status">Loading history…</p>}
          {!recorded.loading && (recorded.incomplete || !history.hasCreation) && <p>Part of this history is missing. Below is everything that was saved.</p>}
          {history.entries.length > 0 ? <ol>{history.entries.map(entry => <li key={entry.id} data-task-change={entry.kind}>
            <RecordedTime at={entry.at} /><p>{entry.text}</p>
          </li>)}</ol> : !recorded.loading && <p>No changes on record.</p>}
        </section>
        <section><h3>{text('swarm.taskDetail.description')}</h3><p>{task.description || text('swarm.taskDetail.noDescription')}</p></section>
        {task.status === 'blocked' && <section><h3>{text('swarm.taskDetail.blockingReason')}</h3><p>{task.blockedReason?.trim() ? task.blockedReason : text('swarm.taskDetail.noBlockingReason')}</p></section>}
        <section><h3>{text('swarm.taskDetail.acceptance')}</h3>
          {task.acceptanceCriteria.length ? <ul>{task.acceptanceCriteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul> : <p>{text('swarm.taskDetail.noAcceptance')}</p>}
        </section>
        <section><h3>{text('swarm.taskDetail.dependencies')}</h3>
          {task.dependsOn.length ? <ul>{task.dependsOn.map(id => {
            const dependency = tasks.find(item => item.id === id);
            return <li key={id}>{dependency?.title || id}{dependency && <small>{id}</small>}</li>;
          })}</ul> : <p>{text('swarm.taskDetail.noDependencies')}</p>}
        </section>
        {task.ownedFiles.length > 0 && <section><h3>{text('swarm.taskDetail.files')}</h3><ul>{task.ownedFiles.map((file, i) => <li key={i}>{file}</li>)}</ul></section>}
        <section><h3>{text('swarm.taskDetail.notes')}</h3>
          {notes.length ? <ol className="ssg-detail-notes">{notes.map(note => <li key={note.id}><b>{note.agentLabel}</b> · <RecordedTime at={note.timestamp} /><p>{note.text}</p></li>)}</ol> : <p>{text('swarm.taskDetail.noNotes')}</p>}
        </section>
      </div>
    </dialog>, ownerDocument.body,
  );
};

const blockingReason = (task: SwarmTask): string => task.blockedReason?.trim() || 'Nobody said why this is blocked.';

export const BlockedTaskDialog: React.FC<{
  swarm: SwarmRecord;
  onClose: () => void;
  onViewTerminal: (id: string) => void;
}> = ({ swarm, onClose, onViewTerminal }) => {
  const ownerDocument = useOwnerDocument();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    const first = buttons[0]; const last = buttons[buttons.length - 1];
    if (e.shiftKey && ownerDocument.activeElement === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && ownerDocument.activeElement === last) { e.preventDefault(); first?.focus(); }
  };
  return createPortal(
    <div className="ssv-blocked-veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="ssv-blocked-dialog" role="dialog" aria-modal="true" aria-label="Blocked tasks" onKeyDown={onKeyDown}>
        <div className="ssv-blocked-heading"><h2>Blocked tasks</h2><button type="button" className="ssv-icon-btn" onClick={onClose} aria-label="Close blocked tasks"><X size={16} /></button></div>
        <ul className="ssv-blocked-list">
          {swarm.tasks.filter((task) => task.status === 'blocked').map((task) => {
            const owner = swarm.agents.find((agent) => agent.label.toLowerCase() === task.ownerAgentLabel?.toLowerCase());
            return <li key={task.id}>
              <h3>{task.title}</h3>
              <span>{task.ownerAgentLabel || 'Unassigned'}</span>
              <p>{blockingReason(task)}</p>
              {owner ? <button type="button" className="ssv-ghost" onClick={() => onViewTerminal(owner.id)}>Open {owner.label} terminal</button>
                : <span>No terminal to open.</span>}
            </li>;
          })}
        </ul>
      </div>
    </div>, ownerDocument.body,
  );
};


const GOAL_MARK: Record<SwarmGoalStatus, React.ReactNode> = {
  active: <GoalMark size={12} />,
  completed: <CheckMark size={12} />,
  blocked: <AlertMark size={12} />,
  cancelled: <RuleMark size={12} />,
};

const GOAL_WORD: Record<SwarmGoalStatus, string> = {
  active: 'active',
  completed: 'done',
  blocked: 'blocked',
  cancelled: 'cancelled',
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const SUMMARY: Array<{ key: 'active' | 'done' | 'blocked'; label: string; tone: string }> = [
  { key: 'active', label: 'active', tone: 'var(--accent)' },
  { key: 'done', label: 'done', tone: 'var(--success)' },
  { key: 'blocked', label: 'blocked', tone: 'var(--danger)' },
];

const PlanSummary: React.FC<{ counts: Record<'active' | 'done' | 'blocked', number> }> = ({ counts }) => (
  <div className="ssg-summary">
    <div className="ssg-summary-row">
      {SUMMARY.map((s) => (
        <span key={s.key} className="ssg-summary-item" data-zero={counts[s.key] === 0 ? '' : undefined}>
          <b style={counts[s.key] > 0 ? { color: s.tone } : undefined}>{counts[s.key]}</b>{s.label}
        </span>
      ))}
    </div>
    <div className="ssg-summary-bar" aria-hidden="true">
      {SUMMARY.filter((s) => counts[s.key] > 0).map((s) => <i key={s.key} style={{ flex: `${counts[s.key]} 1 0`, background: s.tone }} />)}
    </div>
  </div>
);

interface PlanFrame {
  key: string;
  title: string;
  description?: string;
  status: SwarmGoalStatus;
  tasks: SwarmTask[];
}

function orphanStatus(tasks: SwarmTask[]): SwarmGoalStatus {
  const live = tasks.filter((t) => t.status !== 'cancelled');
  return live.length > 0 && live.every((t) => t.status === 'done') ? 'completed' : 'active';
}

const TaskRow: React.FC<{
  task: SwarmTask;
  byLabel: Map<string, SwarmAgent>;
  open: boolean;
  onToggle: () => void;
  onSelectAgent: (id: string) => void;
  onRemove: (id: string) => void;
  focused?: boolean;
  pair?: boolean;
  onRow?: (id: string, el: HTMLLIElement | null) => void;
}> = ({ task, byLabel, open, onToggle, onSelectAgent, onRemove, focused, pair, onRow }) => {
  const meta = TASK_META[task.status] ?? TASK_META.open;
  const roundLine = pair ? pairTaskReviewLine(task) : null;
  const owner = task.ownerAgentLabel ? byLabel.get(task.ownerAgentLabel.toLowerCase()) : undefined;
  const files = task.ownedFiles;
  const checks = task.acceptanceCriteria;
  const notes = task.notes.slice(-3);
  return (
    <li ref={(el) => onRow?.(task.id, el)} className="ssg-task" data-status={task.status} data-open={open ? '' : undefined} data-hi={focused ? '' : undefined} style={{ '--task-tone': meta.tone } as React.CSSProperties}>
      <button type="button" className="ssg-task-row" aria-expanded={open} onClick={onToggle}>
        <span className="ssg-task-title">{task.title}</span>
        <span className="ssg-task-meta">
          <span>{meta.label.toLowerCase()}</span>
          {roundLine && <span>{roundLine}</span>}
          {task.ownerAgentLabel && <span className="ssg-task-owner" style={owner ? { color: roleColor(owner.role) } : undefined}>{task.ownerAgentLabel}</span>}
          {files[0] && <span className="ssg-task-file" title={files.join('\n')}>{shortName(files[0])}{files.length > 1 ? ` +${files.length - 1}` : ''}</span>}
          {checks.length > 0 && <span>{plural(checks.length, 'check')}</span>}
        </span>
        {!open && task.status === 'blocked' && <span className="ssg-task-why">{blockingReason(task)}</span>}
        <ChevronRight size={12} className="ssg-task-caret" aria-hidden="true" />
      </button>
      {open && (
        <div className="ssg-task-open">
          {task.description && <p className="ssg-task-desc">{task.description}</p>}
          {task.status === 'blocked' && <p className="ssg-task-desc">{blockingReason(task)}</p>}
          {checks.length > 0 && (
            <>
              <h5>Acceptance</h5>
              <ul className="ssg-checks">{checks.map((c, i) => <li key={`${task.id}-c${i}`}>{c}</li>)}</ul>
            </>
          )}
          {files.length > 0 && (
            <>
              <h5>Files</h5>
              <p className="ssg-mono" title={files.join('\n')}>{files.map(shortName).join(', ')}</p>
            </>
          )}
          {task.dependsOn.length > 0 && (
            <>
              <h5>Waits for</h5>
              <p className="ssg-mono">{task.dependsOn.join(', ')}</p>
            </>
          )}
          {notes.length > 0 && (
            <>
              <h5>Notes</h5>
              {notes.map((n) => {
                const author = byLabel.get(n.agentLabel.toLowerCase());
                return <p key={n.id} className="ssg-note"><b style={author ? { color: roleColor(author.role) } : undefined}>{n.agentLabel}</b>{n.text}</p>;
              })}
            </>
          )}
          <div className="ssg-task-foot">
            <span>{task.id}</span>
            {task.status === 'cancelled' && <button type="button" className="ssg-jump ssg-remove" onClick={() => onRemove(task.id)}>Remove</button>}
            {owner && <button type="button" className="ssg-jump" onClick={() => onSelectAgent(owner.id)}>Show {owner.label}</button>}
          </div>
        </div>
      )}
    </li>
  );
};

const GoalFrame: React.FC<{
  frame: PlanFrame;
  byLabel: Map<string, SwarmAgent>;
  openIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelectAgent: (id: string) => void;
  onRemove: (id: string) => void;
  focusTaskId?: string;
  pair?: boolean;
  onRow?: (id: string, el: HTMLLIElement | null) => void;
}> = ({ frame, byLabel, openIds, onToggle, onSelectAgent, onRemove, focusTaskId, pair, onRow }) => {
  const live = frame.tasks.filter((t) => t.status !== 'cancelled');
  const done = live.filter((t) => t.status === 'done').length;
  const blocked = live.filter((t) => t.status === 'blocked').length;
  const pct = live.length > 0 ? Math.round((done / live.length) * 100) : 0;
  return (
    <section className="ssg-goal" data-status={frame.status}>
      <div className="ssg-goal-head">
        <h4 className="ssg-goal-title">{frame.title}</h4>
        {frame.description && <p className="ssg-goal-desc">{frame.description}</p>}
        <div className="ssg-goal-meta">
          <span className="ssg-goal-state">{GOAL_MARK[frame.status]}{GOAL_WORD[frame.status]}</span>
          {live.length > 0 && <span>{done} of {live.length} done</span>}
          {blocked > 0 && <span className="ssg-goal-blocked">{plural(blocked, 'task')} blocked</span>}
          {frame.tasks.length === 0 && <span>no tasks yet</span>}
        </div>
      </div>
      {live.length > 0 && <div className="ssg-goal-line" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>}
      {frame.tasks.length > 0 && (
        <ol className="ssg-tasks">
          {frame.tasks.map((t) => (
            <TaskRow key={t.id} task={t} byLabel={byLabel} open={openIds.has(t.id)} onToggle={() => onToggle(t.id)} onSelectAgent={onSelectAgent} onRemove={onRemove} focused={focusTaskId === t.id} pair={pair} onRow={onRow} />
          ))}
        </ol>
      )}
    </section>
  );
};

export interface PlanFocus { id: string; at: number }

export const SwarmPlanPane: React.FC<{ swarm: SwarmRecord; onSelectAgent: (id: string) => void; focusTask?: PlanFocus }> = ({ swarm, onSelectAgent, focusTask }) => {
  const pane = useRef<HTMLDivElement>(null);
  const detailTrigger = useRef<HTMLElement | null>(null);
  const [detail, setDetail] = useState<{ id: string; workspaceId: string } | null>(null);
  const detailTask = detail?.workspaceId === swarm.workspaceId ? swarm.tasks.find(task => task.id === detail.id) : undefined;
  const closeDetail = useCallback(() => setDetail(null), []);
  const returnDetailFocus = useCallback(() => {
    const target = detailTrigger.current?.isConnected ? detailTrigger.current : pane.current;
    target?.focus({ preventScroll: true });
  }, []);
  const remove = useCallback((id: string) => { void swarmController.removeTask(swarm.workspaceId, id); }, [swarm.workspaceId]);
  const byLabel = useMemo(() => new Map(swarm.agents.map((a) => [a.label.toLowerCase(), a])), [swarm.agents]);
  const pair = useMemo(() => isPairRoster(swarm.agents), [swarm.agents]);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set<string>());
  const toggle = useCallback((id: string) => {
    setOpenIds((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  }, []);

  const rows = useRef(new Map<string, HTMLLIElement>());
  const planBody = useRef<HTMLDivElement>(null);
  const pendingReveal = useRef<string | undefined>();
  const revealFrame = useRef<number | undefined>();
  const revealRow = useCallback(() => {
    if (revealFrame.current !== undefined) cancelAnimationFrame(revealFrame.current);
    revealFrame.current = requestAnimationFrame(() => {
      revealFrame.current = undefined;
      const id = pendingReveal.current;
      const row = id ? rows.current.get(id) : undefined;
      const body = planBody.current;
      if (!row?.isConnected || !body?.contains(row) || !row.hasAttribute('data-open')) return;
      const heading = row.querySelector<HTMLButtonElement>('.ssg-task-row');
      if (!heading || !body.clientHeight || !body.offsetHeight) return;
      const bounds = body.getBoundingClientRect();
      const target = heading.getBoundingClientRect();
      if (!bounds.height || !target.height) return;
      const scale = bounds.height / body.offsetHeight;
      const top = bounds.top + body.clientTop * scale;
      const bottom = top + body.clientHeight * scale;
      const delta = target.top < top ? target.top - top : target.bottom > bottom ? target.bottom - bottom : 0;
      pendingReveal.current = undefined;
      if (delta) body.scrollTop += delta / scale;
    });
  }, []);
  const tasksRef = useRef(swarm.tasks);
  tasksRef.current = swarm.tasks;
  const [hi, setHi] = useState<string | undefined>();
  const [boardFocus, setBoardFocus] = useState<PlanFocus | undefined>();
  const focusFromBoard = useCallback((id: string) => {
    if (!tasksRef.current.some(task => task.id === id)) return;
    const cardId = swarm.boardTaskIds?.[id];
    const card = Array.from(pane.current?.querySelectorAll<HTMLElement>('[data-card-id]') ?? []).find(element => element.dataset.cardId === cardId);
    detailTrigger.current = card?.querySelector<HTMLButtonElement>('.sspb-card') ?? null;
    setBoardFocus({ id, at: Date.now() });
    setDetail({ id, workspaceId: swarm.workspaceId });
  }, [swarm.boardTaskIds, swarm.workspaceId]);
  useEffect(() => {
    const f = boardFocus && (!focusTask || boardFocus.at >= focusTask.at) ? boardFocus : focusTask;
    const id = f?.id;
    if (!id || !tasksRef.current.some((t) => t.id === id)) return;
    pendingReveal.current = id;
    setOpenIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
    setHi(id);
    revealRow();
    const t = setTimeout(() => setHi((h) => (h === id ? undefined : h)), 2600);
    return () => {
      clearTimeout(t);
      pendingReveal.current = undefined;
      if (revealFrame.current !== undefined) cancelAnimationFrame(revealFrame.current);
    };
  }, [focusTask, boardFocus, revealRow]);
  const onRow = useCallback((id: string, el: HTMLLIElement | null) => {
    if (el) {
      rows.current.set(id, el);
      if (pendingReveal.current === id) revealRow();
    } else rows.current.delete(id);
  }, [revealRow]);

  const stats = useMemo(() => {
    let done = 0; let blocked = 0; let active = 0;
    for (const t of swarm.tasks) {
      if (t.status === 'done') done++;
      else if (t.status === 'blocked') blocked++;
      else if (t.status !== 'cancelled') active++;
    }
    return { done, blocked, active };
  }, [swarm.tasks]);

  const frames = useMemo<PlanFrame[]>(() => {
    const byGoal = new Map<string, SwarmTask[]>();
    for (const t of [...swarm.tasks].sort((a, b) => (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))) {
      const list = byGoal.get(t.goalId);
      if (list) list.push(t); else byGoal.set(t.goalId, [t]);
    }
    const out: PlanFrame[] = swarm.goals.map((g) => {
      const tasks = byGoal.get(g.id) ?? [];
      byGoal.delete(g.id);
      return { key: g.id, title: g.title, description: g.description, status: effectiveGoalStatus(g, tasks), tasks };
    });
    const orphans = [...byGoal.values()].flat();
    if (orphans.length > 0) out.push({ key: 'ssg-orphans', title: 'Tasks without a goal', status: orphanStatus(orphans), tasks: orphans });
    return out;
  }, [swarm.goals, swarm.tasks]);

  return (
    <div ref={pane} className="ssd-pane ssg-plan-pane" tabIndex={-1}>
      {detailTask && <TaskDetailDialog key={`${swarm.workspaceId}:${detailTask.id}`} task={detailTask} swarm={swarm} tasks={swarm.tasks} onClose={closeDetail} onReturnFocus={returnDetailFocus} />}
      <div className="ssd-pane-head">
        <div className="ssd-pane-title">
          <h3>Goals &amp; tasks</h3>
          <div className="ssd-pane-sub"><span>{plural(swarm.goals.length, 'goal')} · {plural(swarm.tasks.length, 'task')}</span></div>
        </div>
      </div>
      <SwarmPlanBoard swarm={swarm} onFocusTask={focusFromBoard} />
      {swarm.tasks.length > 0 && <PlanSummary counts={stats} />}
      <div ref={planBody} className="ssd-pane-body ssg-plan">
        {frames.length === 0 ? (
          <div className="ssg-seed">Nothing to track yet. Tasks show up here, with their owner and progress, once the coordinator runs <code>sp-swarm task create</code>.</div>
        ) : frames.map((f) => (
          <GoalFrame key={f.key} frame={f} byLabel={byLabel} openIds={openIds} onToggle={toggle} onSelectAgent={onSelectAgent} onRemove={remove} focusTaskId={hi} pair={pair} onRow={onRow} />
        ))}
      </div>
    </div>
  );
};
