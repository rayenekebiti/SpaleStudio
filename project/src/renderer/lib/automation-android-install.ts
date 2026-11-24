import type {AutomationContext} from './automation-extended';
import {assertAndroidCacheIdle} from './automation-android-setup';

export async function executeAndroidInstall(context:AutomationContext):Promise<unknown>{
  const {job,call,active}=context;
  if(!['android_install_catalogue','android_install_catalogue_refresh','android_install_plan','android_install_status','android_install_licences_accept','android_install_stage','android_install_publish'].includes(job.operation))throw Error('Unsupported reviewed Android installation operation.');
  if(job.operation==='android_install_publish')await assertAndroidCacheIdle(context);
  await active();return call('automationNativeExecute',job.sessionId,job.requestId);
}
