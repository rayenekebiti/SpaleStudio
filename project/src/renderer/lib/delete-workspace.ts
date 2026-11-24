import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';

export const CLOSE_WORKSPACE_ROWS_EVENT = 'spalestudio:close-workspace-rows';

export interface CloseWorkspaceRowsRequest {
  workspaceId: string;
  taken: boolean;
  done: (closed: boolean) => void;
}

const isOpen = (workspaceId: string) =>
  useOpenWorkspacesStore.getState().entries.some((entry) => entry.workspaceId === workspaceId);

export function closeWorkspaceRows(workspaceId: string): Promise<boolean> {
  if (!isOpen(workspaceId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const request: CloseWorkspaceRowsRequest = { workspaceId, taken: false, done: resolve };
    window.dispatchEvent(new CustomEvent<CloseWorkspaceRowsRequest>(CLOSE_WORKSPACE_ROWS_EVENT, { detail: request }));
    if (!request.taken) resolve(false);
  });
}

export async function deleteSavedWorkspace(workspaceId: string): Promise<'deleted' | 'kept-open' | 'failed'> {
  if (!(await closeWorkspaceRows(workspaceId)) || isOpen(workspaceId)) return 'kept-open';
  return (await useEnhancedWorkspaceStore.getState().deleteWorkspace(workspaceId)) ? 'deleted' : 'failed';
}
