import type { AutomationContext } from './automation-extended';

export async function executeReports({job,call,active}:AutomationContext):Promise<unknown> {
  const {operation:name,input:a}=job;
  await active();
  switch(name) {
    case 'reports_crash_pending': return call('automationReportsCrashRead');
    case 'reports_crash_save': return call('automationReportsCrashSave',a.expectedRevision,a.message);
    case 'reports_crash_dismiss': return call('automationReportsCrashDismiss',a.expectedRevision);
    default: throw Error('Operation has no supported local report implementation.');
  }
}
