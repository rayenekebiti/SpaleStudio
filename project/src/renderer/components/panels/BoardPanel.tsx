import type { BoardWindowState } from '../../lib/tool-windows';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import { useStageStore } from '../../stores/stage-store';
import { ChevronLeft, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import type { BoardProject, BoardStatus, BoardTask } from '../../../shared/types';
import { BoardChooser } from '../board/BoardChooser';
import { OPEN_BOARD_PROJECT_EVENT, recordBoardUse, takePendingBoardRequest, BOARD_CHANGED_EVENT, resolveProjectBoard, type BoardOpenRequest, type BoardProjectContext, type BoardProjectResolution } from '../../lib/board/open-project';
import { useProjectStore } from '../../stores/project-store';
import { watchBoardProject } from '../../lib/notify';
import { acceptOwnedRecord } from '../../lib/entity-isolation';
import { foreignHistoryMessage } from '../../../shared/entity-names';
import { BoardPlanChanges, noteBoardEdit } from '../swarm/PlanChangeCard';


export const COLUMNS: Array<{ id: BoardStatus; label: string; stripe: string }> = [
  { id: 'todo', label: 'To do', stripe: 'var(--text-quaternary, #6a655e)' },
  { id: 'doing', label: 'In progress', stripe: 'var(--accent)' },
  { id: 'review', label: 'In review', stripe: 'var(--info, #7ba7f5)' },
  { id: 'done', label: 'Complete', stripe: 'var(--success, #57d9b0)' },
  { id: 'cancelled', label: 'Cancelled', stripe: 'var(--danger, #f2685c)' },
];

const COLUMN_LABEL = (status: BoardStatus): string =>
  COLUMNS.find((c) => c.id === status)?.label ?? status;

const STYLE_ID = 'spale-board-styles-v2';

const stylesheet = `
  .bd-root { position: relative; display: flex; flex-direction: column; height: 100%; background: var(--bg-primary); overflow: hidden; }

  .bd-head {
    display: flex; align-items: center; gap: var(--space-4);
    padding: var(--space-3) var(--space-5);
    flex-shrink: 0; min-height: 52px;
    border-bottom: 1px solid var(--border-secondary);
  }
  .bd-head-name { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
  .bd-head-x { margin-left: 6px; font-size: 14px; font-weight: 400; color: var(--text-quaternary); cursor: pointer; opacity: 0; transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .bd-head-name:hover .bd-head-x { opacity: 1; }
  .bd-head-x:hover { color: var(--danger); }
  .bd-head-title {
    font-family: var(--font-display, inherit);
    font-size: 19px; font-weight: 650; letter-spacing: -0.02em;
    color: var(--text-primary); line-height: 1.15;
  }
  .bd-head-sub {
    font-family: var(--font-mono); font-size: 11px; color: var(--text-quaternary);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .bd-head-where {
    flex: 1 1 auto; min-width: 0; margin: 0 var(--space-3);
    text-align: center; font-family: var(--font-mono); font-size: 11px;
    color: var(--text-quaternary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .bd-head-actions { margin-left: auto; display: flex; align-items: center; gap: var(--space-2); }

  .bd-projects {
    display: flex; align-items: center; gap: 4px; overflow-x: auto; min-width: 0;
    padding: 2px; border-radius: var(--radius-md); background: var(--bg-primary); border: 1px solid var(--border-secondary);
  }
  .bd-projects::-webkit-scrollbar { height: 0; }
  .bd-proj {
    display: inline-flex; align-items: center; gap: 7px; flex-shrink: 0;
    padding: 6px 12px; border-radius: var(--radius-full, 9999px);
    font-size: 12.5px; color: var(--text-secondary);
    background: transparent; border: 1px solid var(--border-primary);
    cursor: pointer; user-select: none;
    transition:
      border-color var(--dur-fast) var(--ease-out),
      color var(--dur-fast) var(--ease-out),
      background-color var(--dur-fast) var(--ease-out);
  }
  .bd-proj:hover { color: var(--text-primary); background: var(--bg-hover); }
  .bd-proj.bd-on {
    border-color: var(--accent); color: var(--text-primary);
    background: var(--bg-active); font-weight: 550;
  }
  .bd-proj-count {
    font-family: var(--font-mono); font-size: 10px; font-weight: 600;
    color: var(--text-quaternary); font-variant-numeric: tabular-nums;
  }
  .bd-proj.bd-on .bd-proj-count { color: var(--text-accent); }
  .bd-proj-x { opacity: 0; display: inline-flex; margin-right: -3px; color: var(--text-quaternary); transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .bd-proj:hover .bd-proj-x { opacity: 1; }
  .bd-proj-x:hover { color: var(--danger); }

  .bd-board {
    flex: 1; display: flex; gap: var(--space-3);
    padding: 0 var(--space-5) var(--space-5);
    overflow-x: auto; overflow-y: hidden; align-items: stretch;
  }
  .bd-board::-webkit-scrollbar { height: 8px; }
  .bd-board::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }

  .bd-col {
    flex: 1 1 236px; min-width: 220px; max-width: 460px; display: flex; flex-direction: column; min-height: 0;
    border-radius: var(--radius-lg, 13px);
    background: var(--bg-secondary);
    border: 1px solid var(--border-secondary);
    transition: border-color var(--dur-quick) var(--ease-out), background-color var(--dur-quick) var(--ease-out);
  }
  .bd-col.bd-over { border-color: var(--accent); background: var(--bg-tertiary); }

  .bd-col-head {
    display: flex; align-items: center; gap: 9px;
    padding: 11px 13px 10px; flex-shrink: 0;
    font-size: 10px; font-weight: 600;
    letter-spacing: var(--tracking-caps, 0.07em); text-transform: uppercase;
    color: var(--text-tertiary);
  }
  .bd-stripe { width: 3px; height: 12px; border-radius: 2px; flex-shrink: 0; }
  .bd-col-n {
    margin-left: auto; font-family: var(--font-mono); font-size: 10px;
    letter-spacing: 0; color: var(--text-quaternary);
    font-variant-numeric: tabular-nums;
  }

  .bd-col-body {
    padding: 0 9px; display: flex; flex-direction: column; gap: 7px;
    overflow-y: auto; flex: 1; min-height: 40px;
  }
  .bd-col-body::-webkit-scrollbar { width: 7px; }
  .bd-col-body::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }

  .bd-task {
    position: relative; overflow: hidden;
    border-radius: var(--radius-md, 9px);
    background: var(--bg-surface, var(--bg-tertiary));
    border: 1px solid var(--border-primary);
    padding: 11px 12px 11px 13px;
    cursor: grab; user-select: none;
    display: flex; align-items: flex-start; gap: 8px;
    transition:
      border-color var(--dur-fast) var(--ease-out),
      transform var(--dur-fast) var(--ease-out),
      box-shadow var(--dur-fast) var(--ease-out),
      opacity var(--dur-quick) var(--ease-out);
  }
  .bd-task::before {
    content: ''; position: absolute; left: 0; top: 8px; bottom: 8px; width: 2px;
    border-radius: 2px; background: var(--accent);
    opacity: 0; transform: scaleY(0.4); transform-origin: center;
    transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-quick) var(--ease-out);
  }
  .bd-task:hover {
    border-color: var(--border-strong, var(--accent));
    transform: translateY(-1px);
    box-shadow: 0 8px 18px -12px rgba(0, 0, 0, 0.7);
  }
  .bd-task:hover::before { opacity: 0.85; transform: scaleY(1); }
  .bd-task.bd-dragging {
    opacity: 0.45; cursor: grabbing; transform: none;
    box-shadow: none; border-style: dashed;
  }
  .bd-task-title {
    flex: 1; min-width: 0;
    font-size: 13px; line-height: 1.45; color: var(--text-primary);
    word-break: break-word;
  }
  .bd-task.bd-done { opacity: 0.55; }
  .bd-task.bd-done:hover { opacity: 0.8; }
  .bd-task.bd-done .bd-task-title { text-decoration: line-through; text-decoration-color: var(--text-quaternary); }

  .bd-task-x {
    opacity: 0; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
    width: 20px; height: 20px; margin: -2px -3px 0 0; padding: 0;
    border: none; border-radius: var(--radius-sm, 6px);
    background: transparent; color: var(--text-quaternary); cursor: pointer;
    transition: opacity var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
  }
  .bd-task:hover .bd-task-x { opacity: 1; }
  .bd-task-x:hover { color: var(--danger); background: var(--bg-hover); }

  .bd-add {
    margin: 8px 9px 9px; padding: 7px; flex-shrink: 0;
    border-radius: var(--radius-md, 9px);
    border: 1px solid transparent; background: transparent;
    color: var(--text-quaternary); font-size: 12px; font-family: inherit;
    cursor: pointer; text-align: center;
    transition: color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
  }
  .bd-add:hover { color: var(--text-accent); border-color: var(--border-primary); background: var(--bg-hover); }

  .bd-empty { padding: 10px 4px 12px; text-align: center; font-size: 12px; color: var(--text-quaternary); }

  .bd-blank { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-3); padding: var(--space-10) var(--space-5); }
  .bd-blank-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
  .bd-blank-sub { font-size: 13px; color: var(--text-tertiary); text-align: center; max-width: 44ch; line-height: 1.55; }
`;

function useStylesheet() {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);
}

interface BoardSurfaceProps {
  reviewedRestore?: boolean;
  instanceId?: string;
  openedId: string;
  onLeave: () => void;
  context?: BoardProjectContext;
}

function shortWhere(path: string, max = 56): string {
  return path.length <= max ? path : '…' + path.slice(path.length - (max - 1));
}

const BoardSurface: React.FC<BoardSurfaceProps> = ({ openedId, onLeave, context, instanceId,reviewedRestore }) => {
  useStylesheet();
  const boardWhere = context?.rootPath ?? '';

  const [projects, setProjects] = useState<BoardProject[]>([]);
  const [activeId, setActiveId] = useState<string | null>(openedId);
  const [ownerProjectId] = useState(() => useProjectStore.getState().currentProject?.metadata.id);
  useEffect(() => {
    if (!instanceId || ownerProjectId !== useProjectStore.getState().currentProject?.metadata.id) return;
    useOpenWorkspacesStore.getState().setToolWindowState(instanceId, {version:1,kind:'board',boardId:activeId,...(context ? {context} : {})});
  }, [instanceId,activeId,context,ownerProjectId]);
  useEffect(() => {
    const name = projects.find((p) => p.id === activeId)?.name;
    if (instanceId) { useOpenWorkspacesStore.getState().setToolWindowTitle(instanceId,name ? `Board · ${name}` : 'Board'); return; }
    useStageStore.getState().setStage('board', name ? `Board · ${name}` : null);
    return () => useStageStore.getState().setStage('board', null);
  }, [projects, activeId, instanceId]);
  const [tasks, setTasks] = useState<BoardTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<BoardStatus | null>(null);
  const pendingActions=useRef(0);
  usePanelLifecycleBlocker(()=>pendingActions.current?'Wait for this Board dialog/action to finish.':null);
  const ownAction=async(work:()=>Promise<void>)=>{
    pendingActions.current++;
    try{await work();}finally{pendingActions.current--;}
  };

  const toast = useToastStore.getState;
  const taskRead = useRef(0);

  const loadProjects = useCallback(async (keep?: string | null) => {
    let list: BoardProject[];
    try {
      const result = context && !reviewedRestore ? await resolveProjectBoard(context) : null;
      if (result && !result.unsupported) {
        if (!result.ok || !result.project) throw new Error(result.error ?? 'The project board could not be read.');
        list = [result.project];
      } else { list = await window.spalestudio.boardProjectsGet(); }
    } catch (err) {
      toast().addToast('error', String(err));
      setLoading(false);
      return;
    }
    setProjects(list);
    setActiveId((prev) => {
      const wanted = keep ?? prev;
      if (wanted && list.some((p) => p.id === wanted)) return wanted;
      return null;
    });
    setLoading(false);
  }, [context, toast,reviewedRestore]);

  const loadTasks = useCallback(async (projectId: string | null) => {
    const read = ++taskRead.current;
    if (!projectId) {
      setTasks([]);
      return;
    }
    try {
      const next = await window.spalestudio.boardTasksGet(projectId);
      if (read !== taskRead.current) return;
      const foreign = Array.isArray(next) ? next.find(task => !acceptOwnedRecord('board', projectId, task, 'board tasks', undefined, 'projectId')) : undefined;
      if (foreign || !Array.isArray(next)) { setTasks([]); toast().addToast('error', foreignHistoryMessage('board')); return; }
      setTasks(next);
    } catch (err) { if (read === taskRead.current) toast().addToast('error', String(err)); }
  }, [toast]);

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => {
    if (!activeId || !projects.some(p => p.id === activeId)) return;
    void recordBoardUse(activeId);
  }, [activeId, projects]);
  useEffect(() => { setTasks([]); void loadTasks(activeId); return () => { taskRead.current++; }; }, [activeId, loadTasks]);
  useEffect(() => {
    const on = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id && id === activeId) void loadTasks(activeId); if (!id) void loadProjects(activeId); };
    window.addEventListener(BOARD_CHANGED_EVENT, on);
    return () => window.removeEventListener(BOARD_CHANGED_EVENT, on);
  }, [activeId, loadTasks, loadProjects]);

  useEffect(() => { watchBoardProject(activeId); }, [activeId]);

  const byStatus = useMemo(() => {
    const map = new Map<BoardStatus, BoardTask[]>();
    for (const c of COLUMNS) map.set(c.id, []);
    for (const t of tasks) map.get(t.status)?.push(t);
    return map;
  }, [tasks]);


  const handleNewProject = useCallback(async () => ownAction(async () => {
    if (context) { onLeave(); return; }
    const name = await window.spalestudio.showInputDialog('New project', 'What is this project called?', '');
    if (!name) return;
    const res = await window.spalestudio.boardProjectCreate(name);
    if (!res.ok) {
      toast().addToast('error', res.error ?? 'Could not create the project.');
      return;
    }
    await loadProjects(res.project?.id ?? null);
  }), [loadProjects, toast, context, onLeave]);

  const handleDeleteProject = useCallback(async (p: BoardProject) => ownAction(async () => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete project',
      `Delete "${p.name}" and its ${p.taskCount} task${p.taskCount === 1 ? '' : 's'}? This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    const result = await window.spalestudio.boardProjectDelete(p.id);
    if (!result.ok) { toast().addToast('error', 'Could not delete the project board.'); return; }
    if (context) { onLeave(); return; }
    await loadProjects(null);
  }), [loadProjects, context, onLeave, toast]);


  const handleNewTask = useCallback(async (status: BoardStatus) => ownAction(async () => {
    if (!activeId) return;
    const title = await window.spalestudio.showInputDialog('New task', 'What needs doing?', '');
    if (!title) return;
    const res = await window.spalestudio.boardTaskCreate(activeId, title, status);
    if (res.task?.id) noteBoardEdit(res.task.id);
    if (!res.ok) {
      toast().addToast('error', res.error ?? 'Could not create the task.');
      return;
    }
    await loadTasks(activeId);
    await loadProjects(activeId);
  }), [activeId, loadTasks, loadProjects, toast]);

  const handleDeleteTask = useCallback(async (t: BoardTask) => ownAction(async () => {
    noteBoardEdit(t.id);
    await window.spalestudio.boardTaskDelete(t.id);
    await loadTasks(activeId);
    await loadProjects(activeId);
  }), [activeId, loadTasks, loadProjects]);

  const handleDrop = useCallback(async (status: BoardStatus) => ownAction(async () => {
    setOverCol(null);
    const id = dragId;
    setDragId(null);
    if (!id) return;
    const task = tasks.find((t) => t.id === id);
    if (!task || task.status === status) return;

    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
    noteBoardEdit(id);
    const res = await window.spalestudio.boardTaskMove(id, status);
    if (!res.ok) toast().addToast('error', res.error ?? 'Could not move the task.');
    await loadTasks(activeId);
  }), [dragId, tasks, activeId, loadTasks, toast]);

  const active = projects.find((p) => p.id === activeId) ?? null;
  const openCount = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;

  return (
    <div className="bd-root">
      <div className="bd-head">
        <div className="bd-head-name">
          <div className="bd-head-title">
            {active ? active.name : 'Board'}
            {active && (
              <span
                className="bd-head-x" role="button" tabIndex={0}
                title={`Delete ${active.name}`} aria-label={`Delete project ${active.name}`}
                onClick={() => void handleDeleteProject(active)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleDeleteProject(active); }}
              >
                ×
              </span>
            )}
          </div>
          <div className="bd-head-sub">
            {active
              ? `${tasks.length} task${tasks.length === 1 ? '' : 's'}${openCount ? ` · ${openCount} open` : ''}`
              : 'No project selected'}
          </div>
        </div>
        {boardWhere && <div className="bd-head-where" title={boardWhere}>{shortWhere(boardWhere)}</div>}
        {projects.length > 1 && (
          <div className="bd-projects" role="tablist" aria-label="Projects">
            {projects.map((p) => (
              <span
                key={p.id}
                className={`bd-proj${p.id === activeId ? ' bd-on' : ''}`}
                role="tab" tabIndex={0} aria-selected={p.id === activeId}
                onClick={() => setActiveId(p.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActiveId(p.id); } }}
              >
                {p.name}
                <span className="bd-proj-count">{p.taskCount}</span>
              </span>
            ))}
          </div>
        )}
        <div className="bd-head-actions">
          <button
            className="btn btn-ghost btn-sm" type="button" title="Back to the opening step"
            onClick={onLeave}
          >
            <ChevronLeft size={14} /> Boards
          </button>
          <button
            className="btn btn-ghost btn-sm" type="button" title="Refresh"
            onClick={() => { void loadProjects(activeId); void loadTasks(activeId); }}
          >
            <RefreshCw size={14} />
          </button>
          <button className="btn btn-sm" type="button" onClick={() => void handleNewProject()}>
            {context ? 'Choose project board' : 'New project'}
          </button>
          {active && (
            <button className="btn btn-primary btn-sm" type="button" onClick={() => void handleNewTask('todo')}>
              New task
            </button>
          )}
        </div>
      </div>


      {loading ? (
        <div className="bd-blank"><div className="bd-blank-sub">Loading the board…</div></div>
      ) : projects.length === 0 ? (
        <div className="bd-blank">
          <div className="bd-blank-title">No projects yet</div>
          <div className="bd-blank-sub">
            A project holds its own set of tasks. Make one, then file work under it.
          </div>
          <button className="btn btn-primary" type="button" onClick={() => void handleNewProject()}>
            <Plus size={14} /> New project
          </button>
        </div>
      ) : (
        <div className="bd-board">
          {COLUMNS.map((col) => {
            const items = byStatus.get(col.id) ?? [];
            return (
              <div
                key={col.id}
                className={`bd-col${overCol === col.id ? ' bd-over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setOverCol(col.id); }}
                onDragLeave={() => setOverCol((c) => (c === col.id ? null : c))}
                onDrop={(e) => { e.preventDefault(); void handleDrop(col.id); }}
              >
                <div className="bd-col-head">
                  <span className="bd-stripe" style={{ background: col.stripe }} />
                  {col.label}
                  <span className="bd-col-n">{items.length}</span>
                </div>
                <div className="bd-col-body">
                  {items.length === 0 ? (
                    <div className="bd-empty">Nothing here</div>
                  ) : (
                    items.map((t) => (
                      <div
                        key={t.id}
                        className={`bd-task${dragId === t.id ? ' bd-dragging' : ''}${t.status === 'done' ? ' bd-done' : ''}`}
                        style={{ '--accent': col.stripe } as React.CSSProperties}
                        draggable
                        onDragStart={() => setDragId(t.id)}
                        onDragEnd={() => { setDragId(null); setOverCol(null); }}
                      >
                        <span className="bd-task-title">{t.title}</span>
                        <button
                          type="button" className="bd-task-x"
                          title="Delete task" aria-label={`Delete task ${t.title}`}
                          onClick={() => void handleDeleteTask(t)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
                <button className="bd-add" type="button" onClick={() => void handleNewTask(col.id)}>
                  + Add task
                </button>
              </div>
            );
          })}
        </div>
      )}

      {active && (
        <BoardPlanChanges
          projectId={active.id}
          tasks={tasks}
          columnLabel={COLUMN_LABEL}
          projectName={active.name}
          onRefresh={() => void loadTasks(activeId)}
        />
      )}
    </div>
  );
};

export const BoardPanel: React.FC<{instanceId?:string;restoreState?:BoardWindowState;reviewedRestore?:boolean}> = ({instanceId,restoreState,reviewedRestore}) => {
  const [initialRestore] = useState(() => restoreState);
  const [ownerProjectId] = useState(() => useProjectStore.getState().currentProject?.metadata.id);
  const [openedId, setOpenedId] = useState<string | null>(() => initialRestore?.boardId ?? null);
  const [context, setContext] = useState<BoardProjectContext | undefined>(() => initialRestore?.context);
  const [resolution, setResolution] = useState<BoardProjectResolution>();
  const [asked, setAsked] = useState(false);
  const [resolving, setResolving] = useState(false);
  usePanelLifecycleBlocker(resolving?'Wait for this Board to finish opening.':null);
  const requestEpoch = useRef(0);
  const projectId = useProjectStore((s) => s.currentProject?.metadata.id);

  const resolve = useCallback(async (next: BoardProjectContext) => {
    const epoch = ++requestEpoch.current;
    setAsked(true);
    setContext(next);
    setOpenedId(null);
    setResolution(undefined);
    setResolving(true);
    try {
      const result = await resolveProjectBoard(next);
      if (epoch !== requestEpoch.current) return;
      if (result.unsupported) { setAsked(false); setResolution(undefined); return; }
      setResolution(result);
      if (result.ok && result.project) setOpenedId(result.project.id);
    } catch (err) {
      if (epoch === requestEpoch.current) setResolution({ ok: false, error: `Could not open the project board: ${String(err)}` });
    } finally { if (epoch === requestEpoch.current) setResolving(false); }
  }, []);

  useEffect(() => {
    const apply = (request: BoardOpenRequest) => {
      if (request.context) { void resolve(request.context); return; }
      requestEpoch.current++;
      setAsked(false);
      setContext(undefined);
      setResolving(false);
      setOpenedId(request.projectId ?? null);
    };
    const onAsk = (e: Event) => {
      const target=(e as CustomEvent<BoardOpenRequest>).detail?.targetTabId ?? 'dock_spale_board';
      if (target !== (instanceId ?? 'dock_spale_board')) return;
      takePendingBoardRequest(instanceId);
      const request = (e as CustomEvent<BoardOpenRequest | string>).detail;
      apply(typeof request === 'string' ? { projectId: request } : request);
    };
    window.addEventListener(OPEN_BOARD_PROJECT_EVENT, onAsk);
    const waiting = reviewedRestore ? undefined : takePendingBoardRequest(instanceId);
    if (waiting) apply(waiting);
    else if (initialRestore && ownerProjectId === projectId) {
      requestEpoch.current++;
      setAsked(false);
      setResolution(undefined);
      setContext(initialRestore.context);
      setOpenedId(initialRestore.boardId);
      setResolving(false);
    } else {
      const state = useProjectStore.getState();
      const rootPath = state.currentProject?.explorerRootPath || state.currentFilePath?.replace(/[\\/][^\\/]+$/, '');
      requestEpoch.current++;
      setAsked(false);
      setResolution(undefined);
      setContext(rootPath ? { rootPath, projectId } : undefined);
      setOpenedId(null);
      setResolving(false);
    }
    return () => { requestEpoch.current++; window.removeEventListener(OPEN_BOARD_PROJECT_EVENT, onAsk); };
  }, [projectId, resolve, instanceId, initialRestore, ownerProjectId,reviewedRestore]);

  useEffect(() => {
    if (openedId) return undefined;
    if (instanceId) {
      if (ownerProjectId === useProjectStore.getState().currentProject?.metadata.id) {
        useOpenWorkspacesStore.getState().setToolWindowState(instanceId,{version:1,kind:'board',boardId:null,...(context ? {context} : {})});
      }
      useOpenWorkspacesStore.getState().setToolWindowTitle(instanceId,'Choosing a board'); return;
    }
    useStageStore.getState().setStage('board', 'Choosing a board');
    return () => useStageStore.getState().setStage('board', null);
  }, [openedId, instanceId, context, ownerProjectId]);

  if (resolving) return <div className="bd-blank" role="status">Opening the project board…</div>;
  if (!openedId) return <BoardChooser onOpen={setOpenedId} projectContext={asked ? context : undefined} resolution={resolution} onContextChange={(next) => void resolve(next)} />;
  return <BoardSurface key={openedId} instanceId={instanceId} openedId={openedId} context={context} reviewedRestore={reviewedRestore} onLeave={() => setOpenedId(null)} />;
};
