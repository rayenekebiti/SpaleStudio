import type {AutomationContext} from './automation-extended';

export async function executeAssistModels({job,active,call}:AutomationContext):Promise<unknown>{
  if(!['settings_code_assist_models','settings_code_assist_model_set'].includes(job.operation))throw Error('Unsupported Assist model operation.');
  await active();return call('automationNativeExecute',job.sessionId,job.requestId);
}
