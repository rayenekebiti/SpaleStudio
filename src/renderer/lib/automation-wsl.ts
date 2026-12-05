import type { AutomationContext } from './automation-extended';
import type { TerminalCreateOptions } from '../../shared/types';
import { createQueuedTerminal } from './create-terminal-session';
import { startTerminalWithAdmission } from './resource-command';
import { useTerminalStore } from '../stores/terminal-store';
import { useTrustStore } from '../stores/trust-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { withinRoot } from './automation-contract';

export async function executeWsl({job,call,active,signal}:AutomationContext):Promise<unknown>{
  if(!['wsl_provider_plan','wsl_provider_plan_read','wsl_provider_launch'].includes(job.operation))throw Error('Unsupported WSL operation.');
  await active();
  const result=await call('automationNativeExecute',job.sessionId,job.requestId);
  if(!result||result.error||result.ok===false)throw Error(result?.error??'The native WSL operation was refused.');
  if(job.operation!=='wsl_provider_launch')return result;
  const review=result.publicReview,path=review?.path;
  if(typeof path!=='string'||!withinRoot(path,job.rootPath)||!useTrustStore.getState().isInsideTrusted(path)||useTrustStore.getState().isReadOnly(path))throw Error('The reviewed WSL folder is no longer approved for execution.');
  await active();
  const payload:TerminalCreateOptions={cwd:path,name:`${review.provider} (${review.distro})`,cliId:review.provider,
    launch:result.launch,wslLaunch:result.wslLaunch,env:result.env,requireExistingCwd:true,
    historyKey:crypto.randomUUID(),resourceProvider:review.provider,internalLaunchWitness:{grant:null,args:[]},
    resourceProfile:{executable:result.launch.file,args:[],cwd:path},autoConfirmTrust:false};
  const session=await createQueuedTerminal(payload,{signal});
  session.workspaceId=useEnhancedWorkspaceStore.getState().currentWorkspaceId??undefined;
  useTerminalStore.getState().addSession(session);
  try{await active();await startTerminalWithAdmission(session.id,120,40,{signal});}
  catch(error){throw Error(`WSL terminal ${session.id} was created but its start was not confirmed. Inspect it before retrying. ${String(error)}`);}
  return {terminalId:session.id,historyKey:session.historyKey,accepted:true,linuxProcessVerified:false,review};
}
