import React, { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FileWarning, X } from 'lucide-react';
import type { DiagnosticCode } from '../../../shared/types';
import { useDiagnosticReportDialogStore } from '../../stores/diagnostic-report-dialog-store';
import { useDiagnosticReportStore } from '../../stores/diagnostic-report-store';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import { tr } from '../../lib/i18n-runtime';
import '../../styles/diagnostic-report-dialog.css';

type Selection = NonNullable<ReturnType<typeof useDiagnosticReportDialogStore.getState>['selected']>;
const explanations: Record<DiagnosticCode, string> = {
  'history-restore-failed': 'SpaleStudio could not reopen this saved terminal.',
  'session-unavailable': 'The requested agent conversation could not be resumed.',
  'cli-unavailable': 'The requested agent CLI could not be found or started.',
  'history-replay-failed': 'SpaleStudio could not display the saved terminal history.',
  'app-crash': 'A part of SpaleStudio stopped unexpectedly.',
  'app-error': 'SpaleStudio encountered an error while handling an operation.',
};
export function DiagnosticReportDialog(): React.ReactElement | null {
  const selected = useDiagnosticReportDialogStore(state => state.selected);
  useSuppressNativeOverlay(!!selected);
  return selected ? createPortal(<ReportDialog key={selected.id} selected={selected} />, document.body) : null;
}

function ReportDialog({ selected }: { selected: Selection }): React.ReactElement {
  const report = useDiagnosticReportStore(state => state.reports[selected.id]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const descriptionId = useId();
  const closeThisReport = () => {
    const state = useDiagnosticReportDialogStore.getState();
    if (state.selected?.id === selected.id) state.close();
  };

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const owner = dialog.ownerDocument;
    const ownerWindow = owner.defaultView;
    const active = owner.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== owner.body && active !== owner.documentElement ? active : null;
    const close = () => {
      const state = useDiagnosticReportDialogStore.getState();
      if (state.selected?.id === selected.id) state.close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!dialog.open || !dialog.matches(':modal')) return;
      const activeModal = owner.activeElement?.closest('dialog:modal');
      if (activeModal ? activeModal !== dialog : [...owner.querySelectorAll('dialog:modal')].at(-1) !== dialog) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        return;
      }
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]')]
        .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]')
          && element.getClientRects().length > 0 && ownerWindow?.getComputedStyle(element).visibility !== 'hidden');
      const first = focusable[0];
      const last = focusable.at(-1);
      const outside = !dialog.contains(owner.activeElement) || owner.activeElement === dialog;
      if (outside || (event.shiftKey ? owner.activeElement === first : owner.activeElement === last)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      }
    };
    ownerWindow?.addEventListener('keydown', onKey, true);
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      ownerWindow?.removeEventListener('keydown', onKey, true);
      if (dialog.open) dialog.close();
      const target = returnFocus?.isConnected && !returnFocus.closest('[inert]')
        ? returnFocus : owner.querySelector<HTMLElement>(`[aria-label="${CSS.escape(tr('Notifications'))}"]`);
      target?.focus({ preventScroll: true });
    };
  }, [selected.id]);

  const date = new Date(selected.timestamp);
  const validDate = Number.isFinite(date.getTime());
  const timestamp = validDate ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(date) : 'Time unavailable';
  const title = selected.code === 'app-crash' ? 'SpaleStudio stopped unexpectedly' : 'SpaleStudio encountered a problem';
  const explanation = explanations[selected.code] ?? explanations['app-error'];

  return <dialog
    ref={dialogRef}
    className="diagnostic-report-dialog"
    aria-labelledby={headingId}
    aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); closeThisReport(); }}
    onClose={event => { if (!event.currentTarget.open) closeThisReport(); }}
    onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}
  >
    <header className="drd-header">
      <span className="drd-header-icon" aria-hidden="true"><FileWarning size={17} /></span>
      <div className="drd-heading">
        <h2 id={headingId}>{title}</h2>
        <time className="drd-time" dateTime={validDate ? date.toISOString() : undefined}>{timestamp}</time>
      </div>
      <button ref={closeRef} type="button" className="drd-close" aria-label="Close report" title="Close report (Esc)" onClick={closeThisReport}>
        <X size={17} aria-hidden="true" />
      </button>
    </header>

    <div className="drd-body">
      <p id={descriptionId} className="drd-explanation">{explanation}</p>
      {report ? <pre className="drd-details">{JSON.stringify(report.details, null, 2)}</pre>
        : <p className="drd-muted">No technical details were kept for this notification.</p>}
    </div>
  </dialog>;
}
