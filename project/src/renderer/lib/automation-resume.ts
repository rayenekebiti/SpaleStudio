import { useProjectStore } from '../stores/project-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useTrustStore } from '../stores/trust-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useDockStore } from '../stores/dock-store';
import { useSettingsStore } from '../stores/settings-store';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { normalResumeLaunch, normalAgentProfile, savedSpaceRevision, spaceAgentLaunch } from './automation-project-plan';
import { resolveAgentCli, resolvedTerminalLaunch, buildResourceProfile } from './resource-provider';
import { createQueuedTerminal } from './create-terminal-session';
import { beginTerminalIO } from './terminal-io';
import { withinRoot } from './automation-contract';
import type { AutomationContext } from './automation-extended';
import type { TerminalSession } from '../../shared/types';

export interface ReviewedResumeTarget {
  provider:string;nativeSessionId?:string;cwd:string;title?:string;revision:string;
  contentRevision?:string;historyKey?:string;archiveId?:string;archiveIds?:string[];
  model?:string;effort?:string;serviceTier?:string;
}
export async function prepareReviewedLaunch(target:ReviewedResumeTarget,root:string){
  if(!withinRoot(target.cwd,root)||!useTrustStore.getState().isInsideTrusted(target.cwd)||useTrustStore.getState().isReadOnly(target.cwd))throw Error('The exact saved working folder is not currently trusted for execution.');
  const caps=await useCliCapsStore.getState().ensureLoaded(target.provider,30000,{final:true});
  let profile=target.nativeSessionId?normalResumeLaunch(target.provider,target.nativeSessionId,caps):normalAgentProfile(target.provider,caps);
  if(target.model){const normal=normalAgentProfile(target.provider,caps),chosen=spaceAgentLaunch({kind:'agent',cli:target.provider,name:target.title||target.provider,model:target.model,effort:target.effort||'',serviceTier:target.serviceTier||''},caps);profile={args:[...profile.args.slice(0,profile.args.length-normal.args.length),...chosen.args],env:chosen.env};}
  else if(target.effort||target.serviceTier)throw Error('Saved effort or service tier requires an exact saved model.');
  const resolution=await resolveAgentCli(target.provider);if('error'in resolution)throw Error(`Provider unavailable: ${resolution.error}`);
  const launch=resolvedTerminalLaunch(target.provider,resolution,profile.args);
  const revision=await savedSpaceRevision({target,caps,resolution,launch,project:useProjectStore.getState().currentProject?.metadata.id,workspace:useEnhancedWorkspaceStore.getState().currentWorkspaceId});
  return {target,profile,resolution,launch,revision};
}
export async function startReviewedLaunch(prepared:Awaited<ReturnType<typeof prepareReviewedLaunch>>,signal:AbortSignal,swarm?:{env:Record<string,string>;helpers:{root:string;workspaceId:string;scopeId:string;helpersRevision:string};owner:string}):Promise<TerminalSession>{
  const {target,profile,resolution,launch}=prepared;
  if(signal.aborted)throw Error('Reviewed launch cancelled.');
  if(!useTrustStore.getState().isInsideTrusted(target.cwd)||useTrustStore.getState().isReadOnly(target.cwd))throw Error('Saved folder execution trust changed.');
  const session=await createQueuedTerminal({cwd:target.cwd,name:target.title?.slice(0,100)||'Resumed session',background:true,requireExistingCwd:true,
    launch,env:{...swarm?.env,...profile.env},...(swarm?{reviewedSwarm:swarm.helpers,resourceOwner:swarm.owner,internalLaunchWitness:{grant:null,args:[]}}:{}),cliId:target.provider,resourceProvider:target.provider,resourceProfile:buildResourceProfile(target.provider,resolution,target.cwd,'reviewed-resume'),
    historyKey:target.historyKey,historyArchiveId:target.archiveId,resumeNativeSessionId:target.nativeSessionId,resumeContentRevision:target.contentRevision,
    autoConfirmTrust:false,logInput:useSettingsStore.getState().settings.agentLog?.enabled!==false}, {signal,guardWorkspace:false});
  session.type='agent';session.cliId=target.provider;session.autoAccept=false;
  if(target.archiveIds)session.historyArchiveIds=target.archiveIds.filter(id=>id!==session.archiveId);
  session.restoringConversation=!!target.nativeSessionId;beginTerminalIO(session.id);return session;
}
export async function executeResume(c:AutomationContext):Promise<unknown>{
  const {job,active,call,signal}=c;
  await active();const target=await call('automationNativeExecute',job.sessionId,job.requestId) as ReviewedResumeTarget;
  const prepared=await prepareReviewedLaunch(target,job.rootPath);
  if(job.operation==='history_resume_plan')return {target,launchRevision:prepared.revision,provider:target.provider,cwd:target.cwd,permissions:'normal',persistentMcpRegistration:false,providerAutoUpdate:false};
  if(prepared.revision!==job.input.expectedLaunchRevision)throw Error('Provider capabilities, installed CLI, workspace or saved conversation changed. Read history_resume_plan again.');
  await active();const current=await prepareReviewedLaunch(target,job.rootPath);if(current.revision!==prepared.revision)throw Error('The reviewed launch changed before acceptance.');
  const session=await startReviewedLaunch(current,signal);session.background=false;
  useTerminalStore.getState().addSession(session,true);useDockStore.getState().addTerminalTab(session.id,session.name,true,session.agentAvatar);useTerminalStore.getState().setActive(session.id);
  return {resumed:true,sessionId:session.id,provider:target.provider,cwd:target.cwd,permissions:'normal',historyPreserved:true,note:'Accepted provider launch; inspect the terminal for authentication or task status.'};
}
