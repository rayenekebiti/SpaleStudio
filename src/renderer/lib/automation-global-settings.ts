import type { AutomationContext } from './automation-extended';

export async function executeGlobalSettings({job,active,call}:AutomationContext):Promise<unknown>{
  if(!['settings_global_git','settings_global_git_update','settings_global_shortcuts','settings_global_shortcut_update'].includes(job.operation))throw Error('Unsupported global preference operation.');
  await active();
  const result=await call('automationNativeExecute',job.sessionId,job.requestId);
  if(result?.error||result?.ok===false)throw Error(result.error||'Global preference action failed.');
  if(job.operation==='settings_global_shortcut_update'){
    const {useSettingsStore}=await import('../stores/settings-store');
    await useSettingsStore.getState().loadSettings();
  }
  return result;
}
