import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useProjectStore } from '../../stores/project-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { useDockStore } from '../../stores/dock-store';
import { useToastStore } from '../../stores/toast-store';
import { confirmRightPanelClose, runRightPanelCleanup, consumeRightPanelCloseApproval } from '../right-panel-owners';
import { swarmController } from './controller';

const pending = new Map<string, Promise<boolean>>();
export function closeSwarmWorkspaceWindow(ownerRowKey?: string): Promise<boolean> {
  const rows = useOpenWorkspacesStore.getState();
  const row = rows.entries.find(entry => entry.key === (ownerRowKey ?? rows.activeKey) && entry.contents.includes('swarm'));
  if (!row) return Promise.resolve(false);
  const projectId = useProjectStore.getState().currentProject?.metadata.id ?? null;
  const workspaceId = row.swarmWorkspaceId;
  const record = workspaceId ? useSwarmStore.getState().swarms[workspaceId] : undefined;
  const key = JSON.stringify([projectId,row.key,workspaceId,record?.createdAt]);
  const existing = pending.get(key);
  if (existing) return existing;
  const current = () => {
    const owner = useOpenWorkspacesStore.getState().entries.find(entry => entry.key === row.key);
    return projectId === (useProjectStore.getState().currentProject?.metadata.id ?? null)
      && !!owner?.contents.includes('swarm') && owner.swarmWorkspaceId === workspaceId
      && (!workspaceId || useSwarmStore.getState().swarms[workspaceId]?.createdAt === record?.createdAt);
  };
  const work = (async () => {
    try {
      const scope = `row:${row.key}`;
      if (!await confirmRightPanelClose(scope) || !current()) return false;
      if (!await runRightPanelCleanup(scope) || !current()) return false;
      if (workspaceId && record) {
        await swarmController.stopAll(workspaceId, {
          mode: 'hard', reason: 'close', activityText: 'Closed', haltWorkspace: true, preserveProgress: true,
        });
        if (!current()) return false;
        swarmController.detach(workspaceId);
      }
      if (!current() || !consumeRightPanelCloseApproval(scope)) return false;
      const selected = useOpenWorkspacesStore.getState();
      const active = selected.entries.find(entry => entry.key === selected.activeKey);
      if (active?.key === row.key || !active?.contents.includes('swarm')) {
        useDockStore.getState().removeTab('dock_spale_swarm');
      }
      useOpenWorkspacesStore.getState().noteClosed('swarm', row.key);
      return !useOpenWorkspacesStore.getState().entries.some(entry => entry.key === row.key && entry.contents.includes('swarm'));
    } catch (error) {
      if (current()) useToastStore.getState().addToast('error', `Could not close Swarm: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  })();
  pending.set(key,work);
  void work.finally(() => { if (pending.get(key) === work) pending.delete(key); });
  return work;
}
