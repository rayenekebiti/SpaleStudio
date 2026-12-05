import React from 'react';
import { Check, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import type { HookAddonSnapshot } from '../../../shared/addons';
import type { HookAddonPhase } from '../../lib/addons/service';
import { hookAddonPresentation } from '../../lib/addons/presentation';
import { setupHookCandidates } from '../../../shared/setup-addons';

export function SetupHookReview({ ids, selected, chosenTools, snapshot, busy, disabled, activeId, phases, errors, onToggle, onInstall, onRemove }: {
  ids: readonly string[]; snapshot: HookAddonSnapshot | null; busy: readonly string[]; disabled: boolean;
  selected: ReadonlySet<string>; chosenTools: ReadonlySet<string>; onToggle: (id: string) => void;
  activeId: string | null; phases: Readonly<Record<string, HookAddonPhase>>; errors: Readonly<Record<string, string>>;
  onInstall: (id: string) => void; onRemove: (id: string) => void;
}) {
  if (!ids.length) return null;
  const selectable = new Set(setupHookCandidates(snapshot, chosenTools));
  return <section aria-label="Selected agent hooks">
    <h4 className="setup-sub-title">Agent hooks · {selected.size} selected</h4>
    <p className="setup-note">Selected hooks are included in Install selected. They run after the tools above.</p>
    {ids.map(id => {
      const row = snapshot?.providers.find(row => row.id === id);
      if (!snapshot || !row) return null;
      const view = hookAddonPresentation(snapshot, row, busy);
      const pending = busy.includes(id) || activeId === id;
      const phase = phases[id];
      const percent = phase === 'complete' ? 100 : phase === 'verifying' ? 50 : 0;
      const installed = view.label === 'Installed';
      const included = selected.has(id);
      const agentPlanned = !row.cliAvailable && chosenTools.has(`cli:${id}`);
      const nodePlanned = !snapshot.nodeAvailable && chosenTools.has('node');
      const prerequisite = !snapshot.available ? 'Hook status is unavailable. Check again.'
        : !snapshot.nodeAvailable ? 'Install Node.js first.' : !row.cliAvailable ? `Install ${row.name} first.` : undefined;
      const canInstall = !disabled && !pending && !prerequisite && (view.installable || view.enableListener);
      const action = view.enableListener ? 'Enable now' : row.configuration === 'outdated' ? 'Update now' : row.canCompose ? 'Connect now' : 'Install now';
      const removable = view.uninstallable && !(id === 'opencode' && row.configuration === 'outdated');
      const message = errors[id] || row.error || (pending
        ? phase === 'verifying' ? 'Checking the installed local integration.' : 'Installing the local integration.'
        : installed ? 'Local integration verified.'
          : included && agentPlanned ? `Included after ${row.name} is installed.`
          : included && nodePlanned ? 'Included after Node.js is installed.'
          : prerequisite || (included ? 'Included in setup. Local files only; no download.' : 'Not selected for this setup.'));
      return <div className="setup-plan-row setup-plan-row--hook" data-hook-id={id} key={id}>
        <input className="setup-hook-select" type="checkbox" aria-label={`Include ${row.name} hook`}
          checked={installed || included} disabled={disabled || pending || installed || !selectable.has(id)}
          onChange={() => onToggle(id)} />
        <span className="setup-plan-body">
          <span className="setup-plan-name">{row.name} hook</span>
          <span className={`setup-plan-why${errors[id] ? ' setup-hook-error' : ''}`} role={errors[id] ? 'alert' : undefined}>{message}</span>
          {pending && <span className="setup-hook-progress" role="progressbar" aria-label={`${row.name} local installation`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></span>}
        </span>
        <span className="setup-hook-actions">
          {pending ? <span className="setup-hook-state" role="status"><Loader2 size={13} className="spin" />{phase === 'verifying' ? 'Verifying' : 'Installing'} · {percent}%</span>
            : <>
              {(installed || included || row.configuration === 'current' || !view.installable) && <span className={`setup-hook-state${installed ? ' is-installed' : ''}`}>
                {(installed || included) && <Check size={13} />}{installed && phase === 'complete' ? '100% · Installed' : installed ? view.label : included ? 'Selected' : view.label}
              </span>}
              {(!installed && (row.configuration !== 'current' || view.enableListener)) && <button type="button" className="setup-hook-action" disabled={!canInstall} title={prerequisite || row.error || undefined} onClick={() => onInstall(id)}>
                <RefreshCw size={13} />{action}
              </button>}
              {removable && <button type="button" className="setup-hook-action setup-hook-remove" disabled={disabled} aria-label={`Remove ${row.name} hook`} title={`Remove ${row.name} hook`} onClick={() => onRemove(id)}><Trash2 size={14} /></button>}
            </>}
        </span>
      </div>;
    })}
  </section>;
}
