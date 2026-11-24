import type {AutomationContext} from './automation-extended';
import {assertAndroidCacheIdle} from './automation-android-setup';

export async function executeAndroidAvds(context:AutomationContext):Promise<unknown>{
  const {job,call,active}=context;
  if(!['android_system_images','android_device_profiles','android_avd_creation_options','android_avd_create_plan','android_avd_create','android_avd_delete_plan','android_avd_delete','android_avd_preferences_plan','android_avd_preferences_apply'].includes(job.operation))throw Error('Unsupported reviewed AVD lifecycle operation.');
  if(job.operation==='android_avd_create'||job.operation==='android_avd_delete'||job.operation==='android_avd_preferences_apply')await assertAndroidCacheIdle(context);
  await active();return call('automationNativeExecute',job.sessionId,job.requestId);
}
