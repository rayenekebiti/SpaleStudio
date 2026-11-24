import type {AutomationContext} from './automation-extended';

export async function executeSetupMetadata({job,active,call}:AutomationContext):Promise<unknown>{
  if(!['setup_installed_metadata','addons_hooks_metadata'].includes(job.operation))throw Error('Unsupported installed-metadata operation.');
  await active();
  const result=await call('automationNativeExecute',job.sessionId,job.requestId);
  await active();
  return result;
}
