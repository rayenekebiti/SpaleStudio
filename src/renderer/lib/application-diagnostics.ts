import { technicalDetails } from './diagnostic-details';

export function captureApplicationError(error: unknown, component = 'renderer', operation = 'uncaught-error'): void {
  const details = technicalDetails(error, component, operation);
  void import('../stores/diagnostic-report-store').then(({ reportDiagnostic }) =>
    reportDiagnostic('app-error', 'An application error occurred', 'The technical details are kept in this window only.', operation, details),
  ).catch(() => {});
}

function isResizeObserverDeliveryNotice(event: ErrorEvent): boolean {
  return event.message === 'ResizeObserver loop completed with undelivered notifications.'
    && event.error == null && event.lineno === 0 && event.colno === 0;
}
const onError = (event: ErrorEvent) => {
  if (isResizeObserverDeliveryNotice(event)) return;
  const error = event.error ?? { name:'Error', message:event.message,
    stack: event.filename && event.lineno ? event.filename + ':' + event.lineno + ':' + event.colno : '' };
  captureApplicationError(error);
};
const onRejection = (event: PromiseRejectionEvent) => { captureApplicationError(event.reason, 'renderer', 'unhandled-rejection'); };
window.addEventListener('error', onError);
window.addEventListener('unhandledrejection', onRejection);
if (import.meta.hot) import.meta.hot.dispose(() => {
  window.removeEventListener('error', onError);
  window.removeEventListener('unhandledrejection', onRejection);
});

const offIncident=window.spalestudio?.onDiagnosticIncident?.(incident=>{
  void import('../stores/diagnostic-report-store').then(({reportDiagnostic})=>{
    reportDiagnostic(incident.code,'An application error occurred','The technical details are kept in this window only.',incident.id,incident.details,incident.id);
  }).catch(()=>{});
});
if(import.meta.hot)import.meta.hot.dispose(()=>offIncident?.());
