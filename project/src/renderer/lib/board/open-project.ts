import { useProjectStore } from '../../stores/project-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import type { BoardProject } from '../../../shared/types';


export const OPEN_BOARD_PROJECT_EVENT = 'spalestudio:open-board-project';
export const BOARD_CHANGED_EVENT = 'spalestudio:board-changed';

export interface BoardProjectContext {
  rootPath: string;
  projectId?: string | null;
  boardId?: string;
}

export interface BoardProjectResolution {
  ok: boolean;
  project?: BoardProject;
  candidates?: BoardProject[];
  error?: string;
  rootPath?: string;
  unsupported?: boolean;
}

const NOT_IN_BUILD = /is not available in this build/i;

declare module '../../../shared/types' {
  interface IpcApi {
    boardProjectResolve?: (context: BoardProjectContext) => Promise<BoardProjectResolution>;
  }
}

export interface BoardOpenRequest {
  targetTabId?: string;
  projectId?: string;
  context?: BoardProjectContext;
}

const pending = new Map<string, { projectId: string | undefined; request: BoardOpenRequest }>();

export async function resolveProjectBoard(context: BoardProjectContext): Promise<BoardProjectResolution> {
  const resolve = window.spalestudio.boardProjectResolve;
  if (!resolve) return { ok: false, unsupported: true, error: 'This shell cannot detect project boards.' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolve(context),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The project board did not answer.')), 6000); }),
    ]);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (NOT_IN_BUILD.test(text)) return { ok: false, unsupported: true, error: text };
    throw error;
  } finally { if (timer) clearTimeout(timer); }
}

export function openBoardProject(projectId: string, context?: BoardProjectContext): void {
  const id = (projectId ?? '').trim();
  if (!id) return;
  requestBoardProject({ projectId: id, context });
}

export function requestBoardProject(request: BoardOpenRequest): void {
  const projectId = useProjectStore.getState().currentProject?.metadata.id;
  void useOpenWorkspacesStore.getState().routeToolWindow('board', request.targetTabId).then(targetTabId => {
    if (!targetTabId || projectId !== useProjectStore.getState().currentProject?.metadata.id) return;
    const scoped = { ...request, targetTabId };
    pending.set(targetTabId, { projectId, request: scoped });
    if (pending.size > 256) pending.delete(pending.keys().next().value!);
    window.dispatchEvent(new CustomEvent(OPEN_BOARD_PROJECT_EVENT, { detail: scoped }));
  }).catch(error => console.warn('[board] could not front SpaleBoard', error));
}

export function takePendingBoardProject(): string | null {
  return takePendingBoardRequest()?.projectId ?? null;
}

export function takePendingBoardRequest(instanceId = 'dock_spale_board'): BoardOpenRequest | null {
  const entry = pending.get(instanceId);
  pending.delete(instanceId);
  return entry?.projectId === useProjectStore.getState().currentProject?.metadata.id ? entry?.request ?? null : null;
}

export async function recordBoardUse(projectId: string): Promise<void> {
  try {
    const result = await window.spalestudio.boardProjectOpened?.(projectId);
    if (result?.ok) window.dispatchEvent(new CustomEvent('spalestudio:board-history-changed'));
  } catch (error) { console.warn('[board] could not save last use', error); }
}
