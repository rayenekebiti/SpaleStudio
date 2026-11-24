import React from 'react';
import { X } from 'lucide-react';
import AddonsPage from './AddonsPage';
import { useDestinationStore } from '../../stores/destination-store';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import './setup-addons.css';

export function AddonsGateOverlay() {
  const open = useDestinationStore(state => state.open === 'skills');
  const close = useDestinationStore(state => state.close);
  useSuppressNativeOverlay(open);
  const dialog = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('.addons-gate-close')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key !== 'Tab') return;
      const nodes = [...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]') ?? []]
        .filter(node => node.getClientRects().length && !node.closest('[hidden],[inert]'));
      const index = nodes.indexOf(document.activeElement as HTMLElement);
      if (!nodes.length) { e.preventDefault(); return; }
      if (e.shiftKey && index <= 0) { e.preventDefault(); nodes[nodes.length - 1].focus(); }
      else if (!e.shiftKey && (index < 0 || index === nodes.length - 1)) { e.preventDefault(); nodes[0].focus(); }
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus(); };
  }, [open, close]);
  if (!open) return null;
  return <div className="modal-overlay"><section ref={dialog} className="addons-gate" role="dialog" aria-modal="true" aria-label="Addons">
    <button className="addons-gate-close" onClick={close} aria-label="Close Addons"><X size={18} /></button>
    <AddonsPage />
  </section></div>;
}
