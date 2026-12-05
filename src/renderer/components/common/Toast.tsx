import React from 'react';
import { create } from 'zustand';
import { CheckCircle, AlertTriangle, AlertCircle, ArrowRight, Info, X } from 'lucide-react';
import type { Toast as ToastType } from '../../../shared/types';
import { useToastStore } from '../../stores/toast-store';

const ICONS = {
  success: CheckCircle,
  warning: AlertTriangle,
  error: AlertCircle,
  info: Info,
};

const CLIPBOARD_TOAST_MS = 2200;
const useClipboardToastStore = create(() => ({ sequence: 0, visible: false }));
let clipboardToastTimer: ReturnType<typeof setTimeout> | undefined;

function dismissClipboardToast(): void {
  clearTimeout(clipboardToastTimer);
  clipboardToastTimer = undefined;
  useClipboardToastStore.setState({ visible: false });
}

export function showClipboardCopied(): void {
  clearTimeout(clipboardToastTimer);
  useClipboardToastStore.setState(state => ({ sequence: state.sequence + 1, visible: true }));
  clipboardToastTimer = setTimeout(dismissClipboardToast, CLIPBOARD_TOAST_MS);
}

const AgentToast: React.FC<{ agent: NonNullable<ToastType['agent']>; onClose: () => void }> = ({ agent, onClose }) => {
  const body = React.useRef<HTMLSpanElement>(null);
  const [more, setMore] = React.useState(false);
  React.useLayoutEffect(() => {
    const el = body.current;
    if (el) setMore(el.scrollHeight > el.clientHeight + 1);
  }, [agent.text]);
  return <>
    <span className="toast-agent-head">
      <span className="toast-agent-name" title={agent.from}>{agent.from}</span>
      <ArrowRight size={11} className="toast-agent-arrow" aria-label="to" />
      <span className="toast-agent-name" title={agent.to}>{agent.to}</span>
      <button type="button" className="toast-close" onClick={onClose} aria-label="Dismiss"><X size={12} /></button>
    </span>
    <span ref={body} className="toast-agent-body" data-more={more || undefined}>{agent.text}</span>
  </>;
};

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast, holdToast, releaseToast } = useToastStore();
  const clipboard = useClipboardToastStore();

  if (toasts.length === 0 && !clipboard.visible) return null;

  return <>
    {!!toasts.length && <div className="toast-container">
      {toasts.map((toast) => {
        if (toast.agent) return (
          <div key={toast.id} className="toast toast-agent" role="status"
            onPointerEnter={() => holdToast(toast.id)} onPointerLeave={() => releaseToast(toast.id)}>
            <AgentToast agent={toast.agent} onClose={() => removeToast(toast.id)} />
          </div>
        );
        const Icon = ICONS[toast.type];
        return (
          <div key={toast.id} className={`toast toast-${toast.type}`}
            onPointerEnter={() => holdToast(toast.id)} onPointerLeave={() => releaseToast(toast.id)}>
            <Icon size={18} className="toast-icon" />
            <span className="toast-text">{toast.message}</span>
            <button
              className="toast-close"
              onClick={() => removeToast(toast.id)}
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>}
    {clipboard.visible && <div className="clipboard-toast-container" role="status" aria-live="polite" aria-atomic="true">
      <div key={clipboard.sequence} className="toast toast-success clipboard-toast"
        style={{ '--clipboard-toast-duration': `${CLIPBOARD_TOAST_MS}ms` } as React.CSSProperties}>
        <CheckCircle size={18} className="toast-icon" />
        <span>Copied to clipboard</span>
        <button type="button" className="toast-close" onClick={dismissClipboardToast} aria-label="Dismiss clipboard confirmation">
          <X size={14} />
        </button>
      </div>
    </div>}
  </>;
};
