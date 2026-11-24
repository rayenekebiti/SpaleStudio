import React from 'react';
import { Check, RefreshCw } from 'lucide-react';
import type { HookAddonSnapshot } from '../../../shared/addons';
import { hookSkipConsequence } from '../../../shared/setup-addons';
import { hookAddonPresentation } from '../../lib/addons/presentation';
import './setup-addons.css';

export function SetupAddonsStep({ snapshot, selected, chosenTools, onToggle, onRefresh }: {
  snapshot: HookAddonSnapshot | null;
  selected: ReadonlySet<string>;
  chosenTools: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onRefresh: () => void;
}) {
  const rows = snapshot?.providers.filter(row => row.cliAvailable || chosenTools.has(`cli:${row.id}`)) ?? [];
  return <div className="setup-addons">
    <div className="setup-addons-heading"><h3>Connect your agents</h3><span>Hooks</span></div>
    <p>Hooks let agents report their activity to SpaleStudio. Choose which integrations to enable.</p>
    {!snapshot ? <p role="status">Checking installed integrations…</p> : !snapshot.available ?
      <div className="setup-addons-notice" role="status">{snapshot.error}<button className="setup-chip" onClick={onRefresh}><RefreshCw size={12} /> Check again</button></div> : <>
        {rows.map(row => {
          const current = row.configuration === 'current' && snapshot.nodeAvailable && snapshot.listener.listening && row.cliAvailable;
          const blocked = row.configuration === 'conflict' || row.configuration === 'error';
          const { label } = hookAddonPresentation(snapshot, row, []);
          return <label className="setup-addons-row" key={row.id}>
            <input type="checkbox" checked={current || selected.has(row.id)} disabled={current || blocked} onChange={() => onToggle(row.id)} />
            <span className="setup-addons-body"><span className="setup-addons-name">{row.name}
              <small>{current ? <><Check size={12} /> {label}</> : !row.cliAvailable && chosenTools.has(`cli:${row.id}`) ? 'After agent install' : label}</small></span>
              <span>{row.capabilities.join(' · ')}</span>
              {blocked ? <span className="setup-addons-consequence">{row.error || 'Review the existing configuration in Addons.'}</span> : !current && !selected.has(row.id) ?
                <span className="setup-addons-consequence">{hookSkipConsequence(row.id)}</span> : null}
            </span>
          </label>;
        })}
        {!rows.length && <p className="setup-addons-notice">Choose an agent on the previous page to see its available hooks. You can also add them later.</p>}
        <p className="setup-addons-footnote">Installed locally with SpaleStudio. No download needed. Restart existing agent sessions after enabling their hooks.</p>
      </>}
    <div className="setup-addons-included"><div className="setup-addons-heading"><h4>Skills</h4><span><Check size={12} /> Included</span></div>
      <p>Skills for security, SEO, GitHub, Obsidian and memory are already in Addons. Use them when a task needs them.</p>
    </div>
    <p className="setup-addons-later">You can manage hooks and skills later in <strong>Addons</strong>.</p>
  </div>;
}
