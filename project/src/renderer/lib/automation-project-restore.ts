import { useProjectStore } from '../stores/project-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { useDockStore } from '../stores/dock-store';
import { useAndroidStore } from '../stores/android-store';
import { prepareRestore } from './automation-restore';
import { startReviewedLaunch } from './automation-resume';
import { createQueuedTerminal } from './create-terminal-session';
import { beginTerminalIO } from './terminal-io';
import type { AutomationContext } from './automation-extended';
import type { WorkspaceData, SpvProjectData } from '../../shared/types';
import {prepareRestoreViews,installRestoreViews} from './automation-restored-views';

export async function assertIdleProject(c:Pick<AutomationContext,'call'>){
  const android=useAndroidStore.getState();
  if(android.isBuildRunning||android.stoppingEmulator||Object.keys(android.avdLaunchIds).length||Object.values(android.emulatorOwnerStates).some(owner=>owner.emulatorBoot&&['starting','booting','ready'].includes(owner.emulatorBoot.status)))throw Error('Stop and close owned emulator work explicitly before switching projects.');
  if(useTerminalStore.getState().sessions.length)throw Error('Close every terminal explicitly before switching projects, including parked Spaces.');
  if(useProjectStore.getState().isDirty||useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save project changes and dirty editor buffers before switching.');
  const [terminals,resources,routines]=await Promise.all([c.call('terminalList'),c.call('resourceSnapshot'),c.call('routinesList')]);
  if(!Array.isArray(terminals)||terminals.length)throw Error('Native terminals still exist; close them explicitly before switching.');
  if(!resources||!Array.isArray(resources.queue)||resources.queue.length)throw Error('Wait for or explicitly cancel queued resource work before switching.');
  if(!Array.isArray(routines?.snapshot?.routines)||routines.snapshot.routines.some((routine:{pendingRunId?:string|null})=>routine.pendingRunId))throw Error('Wait for pending routine runs to finish before switching projects.');
}
export async function executeProjectRestore(c:AutomationContext):Promise<unknown>{
  await c.active();const snapshot=await prepareRestoreViews(c,await c.call('automationNativeExecute',c.job.sessionId,c.job.requestId));
  const prepared=await prepareRestore(c,snapshot,false);
  if(c.job.operation==='project_restore_plan')return {revision:snapshot.revision,launchRevision:prepared.launchRevision,viewsId:snapshot.views.viewsId,manifest:snapshot.manifest};
  if(c.job.input.expectedLaunchRevision!==prepared.launchRevision)throw Error('The installed CLI, conversation or current workspace changed; read project_restore_plan again.');
  const store=useProjectStore.getState();if(!store.projectSwitcher||!useEnhancedWorkspaceStore.getState().reviewedWorkspaceApplier)throw Error('The project restore controller is not ready.');
  await assertIdleProject(c);await c.active();
  if((await prepareRestore(c,snapshot,false)).launchRevision!==prepared.launchRevision)throw Error('Reviewed launch changed before acceptance.');
  const data=structuredClone(snapshot.record) as WorkspaceData;
  const project=structuredClone(snapshot.project) as SpvProjectData;const created:string[]=[];
  const accepted=await c.call('automationProjectAccept',c.job.sessionId,c.job.requestId);
  if(!accepted?.accepted||typeof accepted.actionId!=='string')throw Error('Native project acceptance failed.');
  const actionId=accepted.actionId;
  let success=false;
  try{
    installRestoreViews(snapshot);
    success=await store.projectSwitcher(()=>Promise.resolve(useProjectStore.getState().adoptOpenedProject({data:project,filePath:snapshot.filePath})),{
      assertIdle:()=>assertIdleProject(c),
      restore:async context=>{
        const check=()=>{context.signal.throwIfAborted();if(!context.isCurrent())throw Error('Reviewed project restore was superseded.');};
        check();useEnhancedWorkspaceStore.setState({currentWorkspaceId:data.id,currentWorkspace:data,isDirty:false});
        useEnhancedWorkspaceStore.getState().importWorkspaceRecovery(project.workspaceStates??{});
        try{
          for(let i=0;i<prepared.targets.length;i++){
            check();const target=prepared.targets[i];
            const session=prepared.launches[i]?await startReviewedLaunch(prepared.launches[i]!,context.signal):await createQueuedTerminal({cwd:target.cwd,shell:target.shell,name:target.title,background:true,requireExistingCwd:true,historyKey:target.historyKey,historyArchiveId:target.archiveId},{signal:context.signal,guardWorkspace:false});
            session.workspaceId=data.id;session.autoAccept=false;session.background=false;
            if(target.archiveIds)session.historyArchiveIds=target.archiveIds.filter((id:string)=>id!==session.archiveId);
            beginTerminalIO(session.id);useTerminalStore.getState().addSession(session);created.push(session.id);
          }
          check();const ids=new Set(created);useTerminalStore.setState(s=>({sessions:s.sessions.map(t=>ids.has(t.id)?{...t,background:false}:t)}));
          const apply=useEnhancedWorkspaceStore.getState().reviewedWorkspaceApplier;if(!apply||!await apply(data,context,created))throw Error('Reviewed project layout did not finish applying.');
          check();useEnhancedWorkspaceStore.setState({currentWorkspace:{...data,terminalSessionIds:created,terminalConfigs:data.terminalConfigs.map(t=>({...t,autoAccept:false}))},isDirty:prepared.targets.some(t=>t.normalPermissionReset)});
          if(project.openRows)useOpenWorkspacesStore.getState().importRows(project.openRows);
          else if(created.length)useOpenWorkspacesStore.getState().ensureWorkspaceRow(data.id,data.name,true);
        }catch(error){
          if(context.isCurrent()&&created.length){const ids=new Set(created);useTerminalStore.setState(s=>({sessions:s.sessions.map(t=>ids.has(t.id)?{...t,background:false}:t)}));useDockStore.getState().arrangeTerminalGrid(useTerminalStore.getState().sessions.filter(t=>ids.has(t.id)).map(t=>({sessionId:t.id,name:t.name,isAgent:t.type==='agent',avatar:t.agentAvatar})));}
          throw Error(`${(error as Error).message} Accepted terminal IDs: ${created.join(', ')||'none'}. The destination remains open; inspect before retrying.`);
        }
      },
    });
    if(!success)throw Error('Project restore was cancelled.');
    return {restored:true,projectId:project.metadata.id,sessionIds:created,newGrantRequired:true};
  }finally{await c.call('automationProjectFinish',actionId,success);}
}
