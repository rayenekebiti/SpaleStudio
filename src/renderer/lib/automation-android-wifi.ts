import type {AutomationContext} from './automation-extended';
import {assertAndroidDisconnectIdle} from './automation-android-disconnect';

export async function executeAndroidWifi({job,call,active}:AutomationContext):Promise<unknown>{
  if(!['android_adb_restart_plan','android_adb_restart_reviewed','android_wifi_mdns_cached','android_wifi_connect_plan','android_wifi_connect','android_wifi_pair_plan','android_wifi_pair'].includes(job.operation))throw Error('Unsupported Wi-Fi operation.');
  if(job.operation!=='android_wifi_mdns_cached')assertAndroidDisconnectIdle();
  await active();
  if(job.operation!=='android_wifi_mdns_cached')assertAndroidDisconnectIdle();
  return call('automationNativeExecute',job.sessionId,job.requestId);
}
