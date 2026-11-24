import React, { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useChatDeleteConfirmationStore, type ChatDeleteConfirmationRequest } from '../../stores/chat-delete-confirmation-store';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import './ChatDeleteConfirmation.css';

export function ChatDeleteConfirmation(): React.ReactElement | null {
  const selected = useChatDeleteConfirmationStore(state => state.selected);
  const mounted = useRef(false);
  useSuppressNativeOverlay(!!selected);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const id = useChatDeleteConfirmationStore.getState().selected?.id;
      queueMicrotask(() => {
        if (!mounted.current && id !== undefined) useChatDeleteConfirmationStore.getState().cancel(id);
      });
    };
  }, []);
  return selected ? createPortal(<ConfirmationDialog key={selected.id} request={selected} />, document.body) : null;
}

function ConfirmationDialog({ request }: { request: ChatDeleteConfirmationRequest }): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const descriptionId = useId();
  const finish = (accepted: boolean) => useChatDeleteConfirmationStore.getState().finish(request.id, accepted);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const owner = dialog.ownerDocument;
    const ownerWindow = owner.defaultView;
    const active = owner.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== owner.body && active !== owner.documentElement ? active : null;
    const cancel = () => useChatDeleteConfirmationStore.getState().cancel(request.id);
    const onKey = (event: KeyboardEvent) => {
      if (!dialog.open || !dialog.matches(':modal')) return;
      const activeModal = owner.activeElement?.closest('dialog:modal');
      if (activeModal ? activeModal !== dialog : [...owner.querySelectorAll('dialog:modal')].at(-1) !== dialog) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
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
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      ownerWindow?.removeEventListener('keydown', onKey, true);
      if (dialog.open) dialog.close();
      if (!useChatDeleteConfirmationStore.getState().selected && returnFocus?.isConnected && !returnFocus.closest('[inert]')) {
        returnFocus.focus({ preventScroll: true });
      }
    };
  }, [request.id]);

  return <dialog
    ref={dialogRef}
    className="chat-delete-confirmation"
    aria-labelledby={headingId}
    aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); finish(false); }}
    onClose={event => { if (!event.currentTarget.open) finish(false); }}
    onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}
  >
    <header className="cdc-header">
      <h2 id={headingId}>{request.title}</h2>
      <button type="button" className="cdc-close" aria-label="Close confirmation" title="Close confirmation (Esc)" onClick={() => finish(false)}>
        <X size={17} aria-hidden="true" />
      </button>
    </header>
    <p id={descriptionId} className="cdc-message">{request.message}</p>
    <footer className="cdc-actions">
      <button ref={cancelRef} autoFocus type="button" className="cdc-button cdc-cancel" onClick={() => finish(false)}>Cancel</button>
      <button type="button" className="cdc-button cdc-delete" onClick={() => finish(true)}>{request.confirmLabel}</button>
    </footer>
  </dialog>;
}
