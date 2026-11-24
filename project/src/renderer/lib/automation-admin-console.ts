import type { AutomationContext } from './automation-extended';

export async function executeAdminConsole({ job, active, call }: AutomationContext): Promise<unknown> {
  if (!['terminal_admin_console_plan', 'terminal_admin_console_open'].includes(job.operation)) {
    throw Error('Unsupported administrator-console operation.');
  }
  await active();
  return call('automationNativeExecute', job.sessionId, job.requestId);
}
