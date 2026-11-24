import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import './AddonUninstallDialog.css';

export interface UninstallTarget { id: string; label: string; detail?: string; disabledReason?: string }
interface Props {
  title: string; note: string; targets: readonly UninstallTarget[]; initialIds: readonly string[];
  onRemove: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}
export function AddonUninstallDialog({ title, note, targets, initialIds, onRemove, onClose }: Props) {
  useSuppressNativeOverlay(true);
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const all = useRef<HTMLInputElement>(null), flight = useRef(false), alive = useRef(true);
  const [selected, setSelected] = useState(() => new Set(initialIds.filter(id => targets.some(t => t.id === id && !t.disabledReason))));
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const available = targets.filter(t => !t.disabledReason && !removed.has(t.id));
  const allSelected = available.length > 0 && available.every(t => selected.has(t.id));
  useLayoutEffect(() => { if (all.current) all.current.indeterminate = !allSelected && available.some(t => selected.has(t.id)); });
  useLayoutEffect(() => {
    alive.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal(); cancel.current?.focus();
    return () => { alive.current = false; element?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const remove = async () => {
    if (flight.current) return;
    const captured = available.filter(t => selected.has(t.id));
    if (!captured.length) return;
    flight.current = true; setBusy(true); setError(null);
    try {
      for (const target of captured) {
        if (!alive.current) return;
        const result = await onRemove(target.id);
        if (!alive.current) return;
        if (!result.ok) { setError(result.error || `Could not uninstall from ${target.label}. Remaining copies were kept.`); return; }
        setRemoved(old => new Set([...old, target.id]));
        setSelected(old => { const next = new Set(old); next.delete(target.id); return next; });
      }
      onClose();
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : 'Uninstall failed. Refresh to check the remaining copies.'); }
    finally { flight.current = false; if (alive.current) setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} className="addon-uninstall" aria-labelledby={`${id}-title`} aria-describedby={`${id}-note`} aria-busy={busy}
    onCancel={event => { event.preventDefault(); if (!flight.current) onClose(); }}
    onClose={() => { if (!dialog.current?.open && alive.current && !flight.current) onClose(); }}>
    <h2 id={`${id}-title`}>{title}</h2><p id={`${id}-note`}>{note}</p>
    <label className="addon-uninstall-all"><input ref={all} type="checkbox" checked={allSelected} disabled={busy || available.length === 0}
      onChange={event => setSelected(new Set(event.target.checked ? available.map(t => t.id) : []))} /> All installed clients / locations</label>
    <div className="addon-uninstall-targets">{targets.map(target => <label key={target.id} className="addon-uninstall-target">
      <input type="checkbox" checked={selected.has(target.id)} disabled={busy || !!target.disabledReason || removed.has(target.id)}
        onChange={event => setSelected(old => { const next = new Set(old); event.target.checked ? next.add(target.id) : next.delete(target.id); return next; })} />
      <span><strong>{target.label}</strong>{target.detail && <small>{target.detail}</small>}{removed.has(target.id) ? <small>Uninstalled</small> : target.disabledReason && <small>{target.disabledReason}</small>}</span>
    </label>)}</div>
    {error && <p className="addon-uninstall-error" role="alert">{error}</p>}
    <footer><button ref={cancel} type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy || !available.some(t => selected.has(t.id))} onClick={() => void remove()}>{busy ? 'Uninstalling...' : 'Uninstall selected'}</button></footer>
  </dialog>, document.body);
}
