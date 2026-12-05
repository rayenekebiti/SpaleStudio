import type { AutomationContext } from './automation-extended';

export async function executeAndroidSigning({ job, active, call }: AutomationContext): Promise<unknown> {
  switch (job.operation) {
    case 'android_apk_sign_plan':
    case 'android_apk_sign':
    case 'android_aab_sign_plan':
    case 'android_aab_sign':
      await active();
      return call('automationNativeExecute', job.sessionId, job.requestId);
    default: throw Error('Unsupported Android artifact signing operation.');
  }
}
