export interface BootSessionSweepState { promise?: Promise<void> }
const pageSweepKey = Symbol.for('spalestudio.boot-session-sweep');
export function pageBootSessionSweep(page: object): BootSessionSweepState {
  const owner = page as { [pageSweepKey]?: BootSessionSweepState };
  return owner[pageSweepKey] ??= {};
}

interface SweepProject { id: string | null; isCurrent(): boolean }
export interface BootSessionSweepPorts {
  preserveRendererSessions(): boolean;
  captureProject(): SweepProject;
  list(): Promise<{ id: string }[] | null>;
  close(id: string): Promise<unknown>;
  endProject(): Promise<unknown>;
  adoptProject(id: string): Promise<unknown>;
  swept(count: number): void;
  closeFailed(error: unknown): void;
}

export function sweepBootSessions(state: BootSessionSweepState, ports: BootSessionSweepPorts): Promise<void> {
  if (state.promise) return state.promise;
  if (ports.preserveRendererSessions()) return state.promise = Promise.resolve();
  state.promise = (async () => {
    const project = ports.captureProject();
    const list = await ports.list();
    if (!Array.isArray(list) || list.length === 0 || ports.preserveRendererSessions()) return;
    if (!project.isCurrent()) return;
    const closed = await Promise.allSettled(list.map(session => ports.close(session.id)));
    for (const result of closed) if (result.status === 'rejected') ports.closeFailed(result.reason);
    if (!project.isCurrent()) return;
    if (await ports.endProject() === false) throw new Error('The previous project could not release all of its processes.');
    if (!project.isCurrent()) return;
    if (project.id) await ports.adoptProject(project.id);
    if (project.isCurrent()) ports.swept(list.length);
  })();
  return state.promise;
}
