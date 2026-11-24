import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useDockStore } from '../stores/dock-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { savedSpaceRevision } from './automation-project-plan';
import { prepareReviewedLaunch,startReviewedLaunch } from './automation-resume';
import { createQueuedTerminal } from './create-terminal-session';
import { beginTerminalIO } from './terminal-io';
import type { AutomationContext } from './automation-extended';
import type { WorkspaceData } from '../../shared/types';
import {prepareRestoreViews,installRestoreViews} from './automation-restored-views';

function unowned(id:string){
  const ws=useEnhancedWorkspaceStore.getState();
  if(ws.currentWorkspaceId===id||ws.workspaceRecovery[id]||useTerminalStore.getState().sessions.some(s=>s.workspaceId===id))throw Error('This Space already has retained live state. Focus that Space through its existing row; a saved snapshot cannot replace it.');
}
export async function prepareRestore(c:AutomationContext,snapshot:any,checkOwnership=true){
  if(checkOwnership)unowned(snapshot.record.id);
  const targets=snapshot.manifest.targets as any[];
  const launches=await Promise.all(targets.map(target=>target.kind==='agent'?prepareReviewedLaunch({...target.target,title:target.title},c.job.rootPath):null));
  return{snapshot,targets,launches,launchRevision:await savedSpaceRevision({manifest:snapshot.manifest,launches:launches.map(p=>p?.revision??null)})};
}
export async function executeRestore(c:AutomationContext):Promise<unknown>{
  await c.active();const snapshot=await prepareRestoreViews(c,await c.call('automationNativeExecute',c.job.sessionId,c.job.requestId));
  const prepared=await prepareRestore(c,snapshot);
  if(c.job.operation==='space_restore_plan')return {revision:snapshot.revision,launchRevision:prepared.launchRevision,viewsId:snapshot.views.viewsId,manifest:snapshot.manifest};
  if(c.job.input.expectedLaunchRevision!==prepared.launchRevision)throw Error('Saved composition, installed CLI, capabilities or workspace changed; read space_restore_plan again.');
  if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save dirty editor buffers before restoring the saved Space.');
  const ws=useEnhancedWorkspaceStore.getState();if(!ws.reviewedWorkspaceApplier)throw Error('The reviewed workspace applier is not ready.');
  await c.active();if((await prepareRestore(c,snapshot)).launchRevision!==prepared.launchRevision)throw Error('Reviewed restore changed before acceptance.');
  const data=structuredClone(snapshot.record) as WorkspaceData;const created:string[]=[];let applied=false;
  const opened=await ws.createWorkspace(async context=>{
    const abort=new AbortController(),cancel=()=>abort.abort();c.signal.addEventListener('abort',cancel,{once:true});context.signal.addEventListener('abort',cancel,{once:true});if(c.signal.aborted||context.signal.aborted)cancel();
    const current=async()=>{abort.signal.throwIfAborted();if(!context.isCurrent())throw Error('Project changed during restore.');await c.active();};
    try{
      await current();unowned(data.id);
      installRestoreViews(snapshot);
      useEnhancedWorkspaceStore.setState({currentWorkspaceId:data.id,currentWorkspace:data,isDirty:false});
      for(let i=0;i<prepared.targets.length;i++){
        await current();const target=prepared.targets[i];
        const session=prepared.launches[i]?await startReviewedLaunch(prepared.launches[i]!,abort.signal):await createQueuedTerminal({cwd:target.cwd,shell:target.shell,name:target.title,background:true,requireExistingCwd:true,historyKey:target.historyKey,historyArchiveId:target.archiveId},{signal:abort.signal,guardWorkspace:false});
        session.workspaceId=data.id;session.autoAccept=false;session.background=false;
        if(target.archiveIds)session.historyArchiveIds=target.archiveIds.filter((id:string)=>id!==session.archiveId);
        beginTerminalIO(session.id);useTerminalStore.getState().addSession(session);created.push(session.id);
      }
      await current();const ids=new Set(created);useTerminalStore.setState(s=>({sessions:s.sessions.map(t=>ids.has(t.id)?{...t,background:false,workspaceParked:false}:t)}));
      const applier=useEnhancedWorkspaceStore.getState().reviewedWorkspaceApplier;
      if(!applier||!await applier(data,{...context,signal:abort.signal},created))throw Error('The reviewed workspace layout did not finish applying.');
      applied=true;
      useEnhancedWorkspaceStore.setState({currentWorkspace:{...data,terminalSessionIds:created,terminalConfigs:data.terminalConfigs.map(t=>({...t,autoAccept:false}))},isDirty:prepared.targets.some(t=>t.normalPermissionReset)});
      const rows=useOpenWorkspacesStore.getState();rows.ensureWorkspaceRow(data.id,data.name,true);const row=useOpenWorkspacesStore.getState().entries.find(r=>r.workspaceId===data.id&&r.kind==='terminals');if(row)useOpenWorkspacesStore.getState().activate(row.key);
    }catch(error){throw Error(`${(error as Error).message} Accepted terminal IDs: ${created.join(', ')||'none'}. Existing Spaces were preserved; inspect before retrying.`);}
    finally{
      c.signal.removeEventListener('abort',cancel);context.signal.removeEventListener('abort',cancel);
      if(!applied&&created.length&&context.isCurrent()){
        const ids=new Set(created);useTerminalStore.setState(s=>({sessions:s.sessions.map(t=>ids.has(t.id)?{...t,background:false}:t)}));
        useDockStore.getState().arrangeTerminalGrid(useTerminalStore.getState().sessions.filter(t=>ids.has(t.id)).map(t=>({sessionId:t.id,name:t.name,isAgent:t.type==='agent',avatar:t.agentAvatar})));
      }
    }
  });
  if(!opened)throw Error('Saved Space restoration was cancelled.');
  return {restored:true,id:data.id,sessionIds:created,source:'named saved record',permissions:'normal',existingWorkPreserved:true};
}
