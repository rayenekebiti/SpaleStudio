import type { AutomationContext } from './automation-extended';

export async function executeReports({job,call,active}:AutomationContext):Promise<unknown> {
  const {operation:name,input:a}=job;
  await active();
  if(name.startsWith('reports_technical_')){
    const history=await import('./local-technical-history');
    const controller=await import('./automation-technical-history');
    const port={read:history.readLocalTechnicalHistory,clear:history.clearLocalTechnicalHistory};
    if(name==='reports_technical_history')return controller.technicalHistoryPage(port,a.offset,a.limit);
    if(name==='reports_technical_clear')return controller.clearTechnicalHistory(port,a.expectedRevision,active);
    if(name==='reports_technical_export')return controller.exportTechnicalHistory(port,a.expectedRevision,a.path,active,(path,content)=>call('automationReportsTechnicalExport',path,content));
  }
  switch(name) {
    case 'reports_crash_pending': return call('automationReportsCrashRead');
    case 'reports_crash_save': return call('automationReportsCrashSave',a.expectedRevision,a.message);
    case 'reports_crash_dismiss': return call('automationReportsCrashDismiss',a.expectedRevision);
    default: throw Error('Operation has no supported local report implementation.');
  }
}
