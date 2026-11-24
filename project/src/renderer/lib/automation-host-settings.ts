import type { AutomationContext } from './automation-extended';

export async function executeHostSettings({ job, active, call }: AutomationContext): Promise<unknown> {
  switch (job.operation) {
    case 'android_gpu_adapters':
    case 'android_emulator_graphics_path':
    case 'android_host_settings_plan':
    case 'android_host_settings_open':
      await active();
      return call('automationNativeExecute', job.sessionId, job.requestId);
    default: throw Error('Unsupported Android host-settings operation.');
  }
}
