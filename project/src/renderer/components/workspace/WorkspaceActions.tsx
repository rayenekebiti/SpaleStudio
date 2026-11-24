import { useProjectStore } from '../../stores/project-store';
import { freeSpaceName, useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useGitStore } from '../../stores/git-store';
import { useToastStore } from '../../stores/toast-store';
import type { WorkspaceData } from '../../../shared/types';
import { pickFolder } from '../common/FolderPicker';


export const EDIT_WORKSPACE_EVENT = 'spalestudio:edit-workspace';

export function currentWorkspaceName(): string {
  const ws = useEnhancedWorkspaceStore.getState();
  const project = useProjectStore.getState().currentProject;
  const hasWorkspace = !!ws.currentWorkspaceId || !!ws.currentWorkspace;
  if (!hasWorkspace) return '';
  return ws.currentWorkspace?.name
    || ws.workspaceList.find((w) => w.id === ws.currentWorkspaceId)?.name
    || project?.workspaceName
    || 'Untitled workspace';
}

const gather = (): Partial<WorkspaceData> =>
  useEnhancedWorkspaceStore.getState().gatherLiveState();

export async function changeWorkspaceFolder(): Promise<void> {
  const dir = await pickFolder({ title: 'Workspace folder', key: 'workspaceFolder' });
  if (!dir) return;
  useFileExplorerStore.getState().setRootPath(dir);
  useGitStore.getState().setRepoPath(dir);
  useEnhancedWorkspaceStore.getState().markDirty();
  useToastStore.getState().addToast(
    'info',
    `Workspace folder is now ${dir}. Terminals already open keep their own.`,
  );
}

export async function duplicateWorkspace(): Promise<void> {
  const name = currentWorkspaceName() || 'Workspace';
  await useEnhancedWorkspaceStore.getState().saveWorkspaceAs(freeSpaceName(`${name} (copy)`), gather);
}

export function renameCurrentWorkspace(next: string): void {
  const name = next.trim();
  if (!name || name === currentWorkspaceName()) return;
  const currentWorkspaceId = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  if (currentWorkspaceId) {
    void useEnhancedWorkspaceStore.getState().renameWorkspace(currentWorkspaceId, name);
  } else if (useProjectStore.getState().currentProject) {
    useProjectStore.getState().setWorkspaceName(name);
  } else {
    void useEnhancedWorkspaceStore.getState().saveWorkspaceAs(name, gather);
  }
}
