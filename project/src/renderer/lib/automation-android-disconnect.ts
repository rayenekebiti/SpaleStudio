import type {AutomationContext} from './automation-extended';
import {useAndroidStore} from '../stores/android-store';
import {useAndroidFilesStore} from '../stores/android-files-store';
import {useTerminalStore} from '../stores/terminal-store';

export function assertAndroidDisconnectIdle():void {
  const state=useAndroidStore.getState(), files=useAndroidFilesStore.getState();
  if(state.isBuildRunning||state.buildProgress.isRunning||state.stoppingEmulator)throw Error('Finish Android build or device work explicitly before disconnecting.');
  if(files.loading||files.tasks.some(transfer=>transfer.status==='running'))throw Error('Finish Android file operations and transfers before disconnecting.');
  if(useTerminalStore.getState().sessions.length)throw Error('Close retained terminals explicitly before disconnecting; their device work cannot be excluded.');
}
export async function executeAndroidDisconnect({job,call,active}:AutomationContext):Promise<unknown>{
  if(!['android_wifi_disconnect_plan','android_wifi_disconnect'].includes(job.operation))throw Error('Unsupported Android disconnect operation.');
  assertAndroidDisconnectIdle();
  await active();
  assertAndroidDisconnectIdle();
  return call('automationNativeExecute',job.sessionId,job.requestId);
}
