import type { AutomationContext } from './automation-extended';

export async function executeOs({job, active, call}: AutomationContext): Promise<unknown> {
  switch (job.operation) {
    case 'file_external_plan': case 'file_open_external':
    case 'document_external_plan': case 'document_open_external':
    case 'url_external_plan': case 'url_open_external':
    case 'agent_log_folder_reveal': case 'reports_folder_reveal':
      await active();
      return call('automationNativeExecute', job.sessionId, job.requestId);
    default: throw Error('Unsupported OS viewing operation.');
  }
}
