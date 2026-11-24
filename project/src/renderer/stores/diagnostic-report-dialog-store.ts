import { create } from 'zustand';
import type { DiagnosticCode } from '../../shared/types';
import { notificationDiagnostic } from './diagnostic-report-store';

export interface SelectedDiagnosticReport {
  id: string;
  code: DiagnosticCode;
  title: string;
  timestamp: number;
}
interface DiagnosticReportDialogState {
  selected: SelectedDiagnosticReport | null;
  close: () => void;
}
export const useDiagnosticReportDialogStore = create<DiagnosticReportDialogState>(set => ({
  selected: null,
  close: () => set({selected:null}),
}));
export function openDiagnosticReport(notification: Parameters<typeof notificationDiagnostic>[0] & {timestamp?:number}): boolean {
  const diagnostic=notificationDiagnostic(notification);
  if(!diagnostic) return false;
  useDiagnosticReportDialogStore.setState({selected:{...diagnostic,title:notification.title,
    timestamp:typeof notification.timestamp==='number' && Number.isFinite(notification.timestamp) ? notification.timestamp : Date.now()}});
  return true;
}
