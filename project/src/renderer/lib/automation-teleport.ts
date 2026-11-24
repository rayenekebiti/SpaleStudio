import type { AutomationContext } from './automation-extended';
import type { TerminalCreateOptions } from '../../shared/types';
import { createQueuedTerminal } from './create-terminal-session';
import { startTerminalWithAdmission } from './resource-command';
import { useTerminalStore } from '../stores/terminal-store';
import { useTrustStore } from '../stores/trust-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { withinRoot } from './automation-contract';

export async function executeTeleport({job,call,active,signal}:AutomationContext):Promise<unknown>{
  if(!['claude_teleport_plan','claude_teleport_open'].includes(job.operation))throw Error('Unsupported Teleport operation.');
  await active();
  const result=await call('automationNativeExecute',job.sessionId,job.requestId);
  if(!result||result.error||result.ok===false)throw Error(result?.error??'The native Teleport operation was refused.');
  if(job.operation==='claude_teleport_plan')return result;
  const review=result.publicReview,path=review?.path;
  if(typeof path!=='string'||!withinRoot(path,job.rootPath)||review.provider!=='claude'
    ||!useTrustStore.getState().isInsideTrusted(path)||useTrustStore.getState().isReadOnly(path))throw Error('The reviewed Teleport folder is no longer approved for execution.');
  if(typeof result.teleportLaunch?.id!=='string'||typeof result.historyKey!=='string'||!result.launch)throw Error('The native Teleport ticket is incomplete.');
  await active();
  const payload:TerminalCreateOptions={cwd:path,name:'Claude Teleport',cliId:'claude',resourceProvider:'claude',
    launch:result.launch,teleportLaunch:result.teleportLaunch,historyKey:result.historyKey,env:{},requireExistingCwd:true,
    internalLaunchWitness:{grant:null,args:[]},autoConfirmTrust:false,
    resourceProfile:{executable:result.launch.file,args:result.launch.args,cwd:path,variant:'reviewed-teleport-picker'}};
  const session=await createQueuedTerminal(payload,{signal});
  session.type='agent';session.autoAccept=false;session.cliId='claude';
  session.workspaceId=useEnhancedWorkspaceStore.getState().currentWorkspaceId??undefined;
  useTerminalStore.getState().addSession(session);
  try{await active();await startTerminalWithAdmission(session.id,120,40,{signal});}
  catch{throw Error(`Teleport terminal ${session.id} was created but start was not confirmed. Inspect it before requesting another launch.`);}
  return {sessionId:session.id,historyKey:session.historyKey,launchAccepted:true,cloudSessionSelected:false,cloudTransferVerified:false,
    note:'Choose a session and complete any authentication, stash or checkout prompts in Claude. Starting this picker does not confirm a cloud transfer.'};
}
