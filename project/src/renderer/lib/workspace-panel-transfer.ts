import { Actions, type TabNode } from 'flexlayout-react';
import { useDockStore } from '../stores/dock-store';
import { ensureWorkspace, newKey, suspendRowTrackingKeepingRows, useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useProjectStore } from '../stores/project-store';
import { confirmRightPanelClose, consumeRightPanelCloseApproval } from './right-panel-owners';
import { planWorkspacePanelMove, planWorkspacePanelSeparate, withoutWorkspacePanel, workspacePanelKind, type WorkspacePanel } from './workspace-panel-model';

const pending = new Set<string>();
export function workspacePanelSource(panel: WorkspacePanel): string | undefined {
  const {entries,activeKey}=useOpenWorkspacesStore.getState();
  if (panel.component === 'spale-swarm') {
    const active = entries.find(row => row.key === activeKey);
    return active?.contents.includes('swarm') ? active.key : undefined;
  }
  const owner=entries.find(row=>row.toolWindows?.some(w=>w.id===panel.id) || row.workspacePanels?.some(w=>w.id===panel.id));
  if(owner)return owner.key;
  const kind=workspacePanelKind(panel), active=entries.find(row=>row.key===activeKey);
  if(kind==='windows' || active?.contents.includes(kind))return active?.key;
  const candidates=entries.filter(row=>row.contents.includes(kind));
  return candidates.length===1?candidates[0].key:undefined;
}
export async function moveWorkspacePanel(panelId:string,sourceKey:string,targetKey:string):Promise<boolean> {
  if(pending.has(panelId))return false;
  const original=useDockStore.getState().model.getNodeById(panelId) as TabNode|undefined;
  if(!original || original.getType()!=='tab')throw Error('This window closed. Open it and try again.');
  const panel:WorkspacePanel={id:panelId,name:original.getName(),component:original.getComponent()??'',config:original.getConfig()};
  const rows=useOpenWorkspacesStore.getState(),source=rows.entries.find(r=>r.key===sourceKey),target=rows.entries.find(r=>r.key===targetKey);
  if(!source || !target || workspacePanelSource(panel)!==sourceKey)throw Error('The window or workspace changed. Choose again.');
  planWorkspacePanelMove(rows.exportRows(),panel,sourceKey,targetKey);
  const projectId=useProjectStore.getState().currentProject?.metadata.id;
  const sourceDockWorkspaceId=source.workspaceId ?? useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  const current=()=>{
    const now=useOpenWorkspacesStore.getState();
    return projectId===useProjectStore.getState().currentProject?.metadata.id
      && now.entries.some(r=>r.key===sourceKey && r.workspaceId===source.workspaceId && r.swarmWorkspaceId===source.swarmWorkspaceId)
      && now.entries.some(r=>r.key===targetKey && r.workspaceId===target.workspaceId && r.swarmWorkspaceId===target.swarmWorkspaceId);
  };
  const roots=panel.component==='spalecontest-memory'?[...document.querySelectorAll<HTMLElement>('[data-memory-instance]')].filter(el=>el.dataset.memoryInstance===panelId):[];
  const inert=roots.map(el=>el.inert);
  pending.add(panelId);roots.forEach(el=>{el.inert=true;});
  try {
    if(panel.component==='spalecontest-memory') {
      if(!await confirmRightPanelClose(`tool:${panelId}`) || !current())return false;
      if(!consumeRightPanelCloseApproval(`tool:${panelId}`))return false;
    }
    return await suspendRowTrackingKeepingRows(async()=>{
      if(!await ensureWorkspace(target.workspaceId))return false;
      if(!current() || (target.workspaceId && useEnhancedWorkspaceStore.getState().currentWorkspaceId!==target.workspaceId))throw Error('A workspace changed during the move. The original window was kept.');
      const snapshot=useOpenWorkspacesStore.getState().exportRows();
      const plan=planWorkspacePanelMove(snapshot,panel,sourceKey,targetKey);
      const dock=useDockStore.getState(),before=dock.model.toJson();
      const ws=useEnhancedWorkspaceStore.getState(),recovery=ws.workspaceRecovery;
      try {
        dock.takePanelForWorkspaceMove(panelId);
        if(sourceDockWorkspaceId && sourceDockWorkspaceId!==target.workspaceId && recovery[sourceDockWorkspaceId]) {
          const saved=recovery[sourceDockWorkspaceId];
          useEnhancedWorkspaceStore.setState({workspaceRecovery:{...recovery,[sourceDockWorkspaceId]:{...saved,dockLayout:withoutWorkspacePanel(saved.dockLayout,panelId)}}});
        }
        useOpenWorkspacesStore.getState().importRows(plan);
        const config={...panel.config,ownerRowKey:targetKey,placement:{mode:'cell',index:256}};
        useDockStore.getState().addDockTab(panel.id,panel.name,panel.component,config);
        useOpenWorkspacesStore.getState().activate(targetKey);
        const live=useDockStore.getState();
        const max=live.model.getMaximizedTabset();if(max)live.model.doAction(Actions.maximizeToggle(max.getId()));
        live.activateTab(panelId);live.bump();
        if(!live.model.getNodeById(panelId))throw Error('The window could not be placed.');
        useProjectStore.getState().markDirty();
        window.dispatchEvent(new Event('spalestudio:flush-session'));
        return true;
      } catch(error) {
        useEnhancedWorkspaceStore.setState({workspaceRecovery:recovery});
        useOpenWorkspacesStore.getState().importRows(snapshot);
        useDockStore.getState().fromJson(before);
        throw error;
      }
    });
  } finally {roots.forEach((el,i)=>{el.inert=inert[i];});pending.delete(panelId);}
}
export async function separateWorkspacePanel(panelId:string,sourceKey:string):Promise<boolean> {
  if(pending.has(panelId))return false;
  const node=useDockStore.getState().model.getNodeById(panelId) as TabNode|undefined;
  if(!node || node.getType()!=='tab')throw Error('This window closed. Open it and try again.');
  const panel:WorkspacePanel={id:panelId,name:node.getName(),component:node.getComponent()??'',config:node.getConfig()};
  if(workspacePanelSource(panel)!==sourceKey)throw Error('The window or workspace changed. Choose again.');
  const snapshot=useOpenWorkspacesStore.getState().exportRows();
  const plan=planWorkspacePanelSeparate(snapshot,panel,sourceKey,newKey());
  pending.add(panelId);
  try {
    useOpenWorkspacesStore.getState().importRows(plan);
    if(!useOpenWorkspacesStore.getState().entries.some(r=>r.key===plan.activeKey))throw Error('The new workspace could not be saved.');
    useOpenWorkspacesStore.getState().activate(plan.activeKey!);
    if(!useDockStore.getState().model.getNodeById(panelId))throw Error('The window could not be placed.');
    useProjectStore.getState().markDirty();
    window.dispatchEvent(new Event('spalestudio:flush-session'));
    return true;
  } catch(error) {
    useOpenWorkspacesStore.getState().importRows(snapshot);
    useOpenWorkspacesStore.getState().activate(sourceKey);
    throw error;
  } finally {pending.delete(panelId);}
}
