import { create } from 'zustand';
import { sanitizeDiagnosticDetails, type DiagnosticDetails } from '../../shared/diagnostic-details';
import type { DiagnosticCode } from '../../shared/types';
import { useNotificationStore } from './notification-store';

export interface DiagnosticReport {
  id: string;
  code: DiagnosticCode;
  details: DiagnosticDetails;
}
export const useDiagnosticReportStore = (import.meta.hot?.data.reportStore as ReturnType<typeof makeReportStore> | undefined) ?? makeReportStore();
function makeReportStore() { return create<{ reports: Record<string, DiagnosticReport> }>(() => ({ reports: {} })); }
if (import.meta.hot) import.meta.hot.data.reportStore = useDiagnosticReportStore;
const legacyReportIds = new Map<string, string>();
const CODES = new Set<DiagnosticCode>(['history-restore-failed','session-unavailable','cli-unavailable','history-replay-failed','app-crash','app-error']);
export function notificationDiagnostic(n: { id: string; type: string; title: string; source?: string; diagnosticId?: string; diagnosticCode?: DiagnosticCode }): {id: string; code: DiagnosticCode} | null {
  const existing = n.diagnosticId && useDiagnosticReportStore.getState().reports[n.diagnosticId];
  let code = existing ? existing.code : n.diagnosticCode;
  if (!code && n.type === 'notify-error' && n.source === 'SpaleStudio') {
    if (n.title === 'An application error occurred') code = 'app-error';
    else if (n.title === 'SpaleStudio closed unexpectedly') code = 'app-crash';
    else if (n.title === 'Could not display saved terminal history') code = 'history-replay-failed';
    else if (n.title.startsWith('Could not restore ')) code = 'history-restore-failed';
    else if (n.title.startsWith('Could not continue ')) code = 'session-unavailable';
  }
  if (!code || !CODES.has(code)) return null;
  let id = n.diagnosticId || legacyReportIds.get(n.id);
  if (!id) { id = crypto.randomUUID(); legacyReportIds.set(n.id,id); }
  return {id,code};
}
const recent = new Map<string, { at: number; id: string }>();

export function reportDiagnostic(code: DiagnosticCode, title: string, body: string, localKey: string = code, details?: DiagnosticDetails, existingId?: string): string {
  const queued = keepDiagnostic(code, localKey, details, existingId);
  if (queued.fresh) useNotificationStore.getState().notify({ type: 'notify-error', title, body, source: 'SpaleStudio', diagnosticId: queued.id, diagnosticCode: code, ttlMs: 12000 });
  return queued.id;
}

export function recordDiagnostic(code: DiagnosticCode, details: DiagnosticDetails): void {
  const { component, operation, errorCode, facts } = sanitizeDiagnosticDetails(details);
  const log = (globalThis as { spalestudio?: { jslog?: (level: string, message: string) => unknown } }).spalestudio?.jslog;
  if (typeof log !== 'function') return;
  try { void Promise.resolve(log('diagnostic', JSON.stringify({ code, component, operation, errorCode, facts }).slice(0, 600))).catch(() => {}); } catch { }
}

function keepDiagnostic(code: DiagnosticCode, localKey: string, details?: DiagnosticDetails, existingId?: string): { id: string; fresh: boolean } {
  const technical = sanitizeDiagnosticDetails(details);
  const now = Date.now(), key = JSON.stringify([code,localKey,technical.component,technical.operation,technical.errorType,technical.errorCode,technical.stack,technical.facts.osError,technical.facts.exitCode,technical.facts.processKind]);
  const last = recent.get(key);
  if (last && now - last.at < 30_000 && useDiagnosticReportStore.getState().reports[last.id]) return { id: last.id, fresh: false };
  const id = existingId ?? crypto.randomUUID();
  recent.set(key, { at: now, id });
  for (const [k, v] of recent) if (now - v.at > 30_000) recent.delete(k);
  useDiagnosticReportStore.setState(s => ({ reports: { ...Object.fromEntries(Object.entries(s.reports).slice(-199)), [id]: { id, code, details: technical } } }));
  return { id, fresh: true };
}
