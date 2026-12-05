import { useProjectStore } from '../stores/project-store';
import { spacesInScope, useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { duplicateEntityNameMessage, entityNamedLike } from '../../shared/entity-names';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useGitStore } from '../stores/git-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import { useTrustStore } from '../stores/trust-store';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { useSettingsStore } from '../stores/settings-store';
import { AGENT_CLIS } from '../../shared/agent-clis';
import { SPACE_PRESETS } from '../components/workspace/space-presets';
import { createQueuedTerminal } from './create-terminal-session';
import { resolveAgentCli, resolvedTerminalLaunch, buildResourceProfile } from './resource-provider';
import { beginTerminalIO } from './terminal-io';
import { pairController } from './pair/controller';
import { pathKey, withinRoot } from './automation-contract';
import { parseSpacePlan, spaceAgentLaunch } from './automation-project-plan';
import type { AutomationContext } from './automation-extended';
import type { AgentCliCapabilities, CliResolution } from '../../shared/types';

const instance=crypto.randomUUID();let revision=0;
useProjectStore.subscribe((s,p)=>{if(s.currentProject!==p.currentProject||s.currentFilePath!==p.currentFilePath||s.isDirty!==p.isDirty)revision++;});
const projectRevision=()=>`${instance}:project:${revision}`;
const hash=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
const checked=(v:any)=>{if(v===false||v===null||v?.ok===false||v?.success===false||v?.error)throw Error(v?.error||'The app refused this operation.');return v;};

async function preparePlan(value:unknown,root:string) {
  const plan=parseSpacePlan(value);
  if(!withinRoot(plan.path,root))throw Error('Space folder is outside the approved project.');
  if(!useTrustStore.getState().isInsideTrusted(plan.path)||useTrustStore.getState().isReadOnly(plan.path))throw Error('This folder is not currently trusted for execution.');
  const caps:Record<string,AgentCliCapabilities>=Object.create(null),launches:Record<string,{args:string[];env:Record<string,string>}>=Object.create(null);
  for(const slot of plan.slots)if(slot.kind==='agent'){
    const cap=caps[slot.cli]??await useCliCapsStore.getState().ensureLoaded(slot.cli,30000,{final:true});
    launches[slot.name]=spaceAgentLaunch(slot,cap);caps[slot.cli]=cap!;
  }
  return {plan,caps,launches,revision:await hash({plan,caps,project:useProjectStore.getState().currentProject?.metadata.id,workspace:useEnhancedWorkspaceStore.getState().currentWorkspaceId})};
}

async function requireFreeSpaceName(call:AutomationContext['call'],projectId:string|null,wanted:string):Promise<void> {
  const list=spacesInScope(await call('workspaceList',projectId)??[],projectId);
  if(entityNamedLike(list,wanted))throw Error(duplicateEntityNameMessage('space',wanted));
}

export async function executeProjects(c:AutomationContext):Promise<unknown> {
  const {job,call,active,signal}=c,{operation:name,input:a,rootPath:root}=job;
  switch(name){
    case 'browser_restored_open':case 'swarm_restored_resume_plan':case 'swarm_restored_resume':return(await import('./automation-restored-views')).executeRestoredView(c);
    case 'space_restore_plan':case 'space_restore':return(await import('./automation-restore')).executeRestore(c);
    case 'project_restore_plan':case 'project_restore':return(await import('./automation-project-restore')).executeProjectRestore(c);
    case 'project_details': {const s=useProjectStore.getState(),revision=projectRevision();const file=s.currentFilePath&&withinRoot(s.currentFilePath,root)?checked(await call('automationProjectSnapshot',s.currentFilePath)):null;if(revision!==projectRevision())throw Error('Project changed while reading details.');return {revision,projectId:s.currentProject?.metadata.id,name:s.currentProject?.metadata.name,path:s.currentFilePath,dirty:s.isDirty,fileSha256:file?.sha256??null,savedName:file?.name??null};}
    case 'project_recent_pin': case 'project_recent_remove': {
      const rows=await call('projectGetRecent');
      if(!rows.some((p:any)=>pathKey(p.filePath??'')===pathKey(a.path)))throw Error('That recent-project entry no longer exists.');
      if(name==='project_recent_remove'&&pathKey(useProjectStore.getState().currentFilePath??'')===pathKey(a.path))throw Error('Close the current project explicitly before removing its recent entry.');
      await active();await call(name==='project_recent_pin'?'projectSetRecentPinned':'projectRemoveRecent',a.path,...(name==='project_recent_pin'?[a.pinned]:[]));
      await useProjectStore.getState().loadRecent();
      const row=useProjectStore.getState().recentProjects.find(p=>pathKey(p.filePath)===pathKey(a.path));
      if(name==='project_recent_remove'?!!row:!row||row.pinned!==a.pinned)throw Error('The recent-project change did not complete.');
      return {path:a.path,...(name==='project_recent_pin'?{pinned:a.pinned}:{removed:true}),deletedFromDisk:false};
    }
    case 'project_rename': case 'project_save_as': {
      const s=useProjectStore.getState();
      if(a.expectedRevision!==projectRevision()||pathKey(s.currentFilePath??'')!==pathKey(a.path)||!s.currentProject)throw Error('The current project changed; read project_details again.');
      if(s.isDirty||useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save the project and dirty editor buffers before renaming the project file.');
      if(name==='project_rename'&&(/[<>:"/\\|?*\x00-\x1f]/.test(a.name)||a.name.trim()!==a.name||/[. ]$/.test(a.name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(a.name)))throw Error('Choose an exact valid project filename stem.');
      await active();const result=checked(await call(name==='project_rename'?'automationProjectRename':'automationProjectSaveAs',a.path,name==='project_rename'?a.name:a.targetPath,a.expectedSha256));const next=result.path;
      if(typeof next!=='string'||!withinRoot(next,root))throw Error('Project rename returned an invalid path. Inspect the project file before retrying.');
      const data=result.data;
      if(data.metadata?.id!==job.projectId||data.metadata?.name!==result.name)throw Error('Project metadata change could not be verified. Inspect the file before retrying.');
      if(useProjectStore.getState().currentProject!==s.currentProject||useProjectStore.getState().currentFilePath!==s.currentFilePath)throw Error('The project changed during rename. Reload its actual saved file before retrying.');
      useProjectStore.setState({currentProject:data,currentFilePath:next,lastSaved:new Date().toISOString(),isDirty:false});
      await call('setWindowTitle',`${result.name} - SpaleStudio`);await useProjectStore.getState().loadRecent();
      return {name:result.name,path:next,fileRenamed:result.fileRenamed??false,sourceKept:result.sourceKept??false,backupPath:result.backupPath??null,fileSha256:result.sha256,revision:projectRevision()};
    }
    case 'space_folder': {
      const ws=useEnhancedWorkspaceStore.getState();
      if(ws.currentWorkspaceId!==a.expectedWorkspaceId)throw Error('The selected Space changed.');
      if(!(await call('fsStat',a.path))?.isDirectory)throw Error('Choose an existing folder.');
      await active();if(useEnhancedWorkspaceStore.getState().currentWorkspaceId!==a.expectedWorkspaceId)throw Error('The selected Space changed.');
      useFileExplorerStore.getState().setRootPath(a.path);useGitStore.getState().setRepoPath(a.path);ws.markDirty();
      return {path:a.path,terminalsChanged:false,saved:false};
    }
    case 'space_presets': return {version:1,presets:SPACE_PRESETS,providers:AGENT_CLIS.map(cli=>({id:cli.id,name:cli.name,supported:!!(cli.manualApproveFlag||cli.manualApproveEnv),reason:cli.manualApproveFlag||cli.manualApproveEnv?null:'No explicit normal permission profile in the app registry.'})),slotLimit:12,note:'space_plan validates exact models; preset Pair arms the existing review relay. No provider is silently substituted.'};
    case 'space_models': return useCliCapsStore.getState().ensureLoaded(a.cli,30000,{final:true});
    case 'space_plan': {const p=await preparePlan(a.plan,root);await requireFreeSpaceName(call,job.projectId,p.plan.name);return {revision:p.revision,plan:p.plan,permissions:'normal',existingWork:'parked and preserved',pairRelay:p.plan.preset==='pair',persistentMcpRegistration:false,providerAutoUpdate:false};}
    case 'space_launch': {
      const p=await preparePlan(a.plan,root);if(p.revision!==a.expectedRevision)throw Error('Space plan, capabilities or selected workspace changed; read space_plan again.');
      await requireFreeSpaceName(call,job.projectId,p.plan.name);
      if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save dirty editor buffers before opening a new Space.');
      if(!(await call('fsStat',p.plan.path))?.isDirectory)throw Error('The Space folder is unavailable.');
      const resolutions:Record<string,CliResolution>=Object.create(null);
      for(const slot of p.plan.slots)if(slot.kind==='agent'&&!resolutions[slot.cli]){const r=await resolveAgentCli(slot.cli);if('error'in r)throw Error(`Provider unavailable: ${slot.cli}: ${r.error}`);resolutions[slot.cli]=r;}
      await active();if((await preparePlan(a.plan,root)).revision!==p.revision)throw Error('The reviewed workspace or provider capabilities changed before launch.');
      const created:string[]=[];let workspaceId:string|null=null;
      const opened=await useEnhancedWorkspaceStore.getState().createWorkspace(async context=>{
        const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});context.signal.addEventListener('abort',abort,{once:true});if(signal.aborted||context.signal.aborted)abort();
        const current=async()=>{if(!context.isCurrent())throw Error('The project changed.');controller.signal.throwIfAborted();await active();};
        try{
          await current();
          for(const slot of p.plan.slots){
            await current();if(!useTrustStore.getState().isInsideTrusted(p.plan.path)||useTrustStore.getState().isReadOnly(p.plan.path))throw Error('Folder execution trust changed.');
            const agent=slot.kind==='agent',r=agent?resolutions[slot.cli]:undefined,choice=agent?p.launches[slot.name]:undefined;
            const session=await createQueuedTerminal({cwd:p.plan.path,name:slot.name,background:true,requireExistingCwd:true,
              ...(agent?{launch:resolvedTerminalLaunch(slot.cli,r!,choice!.args),env:choice!.env,cliId:slot.cli,agentLabel:slot.name,autoConfirmTrust:false,logInput:useSettingsStore.getState().settings.agentLog?.enabled!==false,resourceProvider:slot.cli,resourceProfile:buildResourceProfile(slot.cli,r!,p.plan.path,'automation-space')}:{})},
              {signal:controller.signal,guardWorkspace:false});
            session.type=agent?'agent':'terminal';if(agent)session.cliId=slot.cli;
            session.background=false;
            beginTerminalIO(session.id);useTerminalStore.getState().addSession(session);created.push(session.id);
          }
          await current();useFileExplorerStore.getState().setRootPath(p.plan.path);useGitStore.getState().setRepoPath(p.plan.path);
        }catch(error){
          if(created.length)throw Error(`${created.length} terminal(s) were accepted (${created.join(', ')}), then launch stopped: ${(error as Error).message}. Existing work is preserved. Inspect these terminals before retrying.`);
          throw error;
        }finally{
          signal.removeEventListener('abort',abort);context.signal.removeEventListener('abort',abort);
          if(context.isCurrent()){
            const ids=new Set(created);useTerminalStore.setState(s=>({sessions:s.sessions.map(t=>ids.has(t.id)?{...t,background:false}:t),activeId:created[0]??s.activeId}));
            const sessions=useTerminalStore.getState().sessions.filter(s=>ids.has(s.id));
            if(sessions.length)useDockStore.getState().arrangeTerminalGrid(sessions.map(s=>({sessionId:s.id,name:s.name,isAgent:s.type==='agent',avatar:s.agentAvatar})));
          }
        }
        const ws=useEnhancedWorkspaceStore.getState(),old=ws.currentWorkspaceId;await ws.saveWorkspaceAs(p.plan.name,()=>ws.gatherLiveState());
        workspaceId=useEnhancedWorkspaceStore.getState().currentWorkspaceId;
        if(!workspaceId||workspaceId===old)throw Error(`Opened ${created.length} terminals, but the Space was not saved. Inspect terminal_list; do not replay the launch.`);
        if(p.plan.preset==='pair'){
          await current();const linked=await pairController.armPair({workspaceId,mainSessionId:created[0],reviewerSessionId:created[1],cwd:p.plan.path});
          if(!linked.ok)throw Error(`Space created, but Pair relay was not armed: ${linked.error??'refused'}. Inspect the saved Space before retrying.`);
        }
      });
      if(!opened)throw Error('Space creation was cancelled. Existing work was preserved.');
      return {workspaceId,sessionIds:created,preset:p.plan.preset,pairRelay:p.plan.preset==='pair',note:'Launch acceptance does not mean providers authenticated or completed work. Inspect their terminals.'};
    }
    default:throw Error('Unsupported project or Space operation.');
  }
}
