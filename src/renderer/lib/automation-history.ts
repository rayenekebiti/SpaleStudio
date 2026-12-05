import type { AutomationContext } from './automation-extended';

export async function executeHistory(c: AutomationContext): Promise<unknown> {
  const {job,active,call}=c;
  switch (job.operation) {
    case 'history_resume_plan': case 'history_resume': return (await import('./automation-resume')).executeResume(c);
    case 'studio_history_list': case 'studio_history_read':
    case 'studio_history_rename': case 'studio_history_forget':
    case 'agent_log_list': case 'agent_log_read': case 'agent_log_delete': case 'agent_log_clear':
    case 'provider_history_sources': case 'provider_history_source_plan': case 'provider_history_source_read':
      await active();
      return call('automationNativeExecute', job.sessionId, job.requestId);
    default: throw Error('Unsupported Studio history or agent input-log operation.');
  }
}
