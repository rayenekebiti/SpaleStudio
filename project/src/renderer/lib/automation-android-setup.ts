import type {AutomationContext} from './automation-extended';
import {useAndroidStore} from '../stores/android-store';
import {useTerminalStore} from '../stores/terminal-store';

export async function assertAndroidCacheIdle({call}:Pick<AutomationContext,'call'>){
  const android=useAndroidStore.getState();
  if(android.isBuildRunning||android.buildProgress.isRunning||android.stoppingEmulator||Object.keys(android.avdLaunchIds).length||Object.values(android.emulatorOwnerStates).some(owner=>owner.emulatorBoot&&['starting','booting','ready'].includes(owner.emulatorBoot.status)))throw Error('Finish Android builds and stop owned emulators explicitly before cache repair.');
  if(useTerminalStore.getState().sessions.length)throw Error('Close retained terminals explicitly before cache repair.');
  const [terminals,resources,routines]=await Promise.all([call('terminalList'),call('resourceSnapshot'),call('routinesList')]);
  if(!Array.isArray(terminals)||terminals.length)throw Error('Native terminals still own work; cache repair was not started.');
  if(!Array.isArray(resources?.queue)||resources.queue.length)throw Error('Finish or explicitly cancel queued work before cache repair.');
  if(!Array.isArray(routines?.snapshot?.routines)||routines.snapshot.routines.some((r:{pendingRunId?:string|null})=>r.pendingRunId))throw Error('Wait for pending routine runs before cache repair.');
}
export async function executeAndroidSetup(context:AutomationContext):Promise<unknown>{
  const {job,call,active}=context;
  if(!['android_emulator_preferences','android_emulator_preferences_save','android_project_scaffold_plan','android_project_scaffold_create','android_gradle_cache_plan','android_gradle_cache_repair'].includes(job.operation))throw Error('Unsupported Android setup operation.');
  if(job.operation==='android_gradle_cache_repair')await assertAndroidCacheIdle(context);
  await active();return call('automationNativeExecute',job.sessionId,job.requestId);
}
