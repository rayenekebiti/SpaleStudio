import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { RefreshCw, Webhook } from 'lucide-react';
import { getHookAddonSnapshot, getHookAddonBusy, subscribeHookAddons, loadHookAddons, installHookAddon } from '../../lib/addons/service';
import { hookAddonPresentation } from '../../lib/addons/presentation';
import { useAgentIntegrationStyles } from './McpServersSection';
import './agent-hooks-settings.css';
import { HookUninstallDialog } from '../addons/HookUninstallDialog';

export const AgentHooksSection: React.FC = () => {
  useAgentIntegrationStyles();
  const snapshot = useSyncExternalStore(subscribeHookAddons, getHookAddonSnapshot);
  const busy = useSyncExternalStore(subscribeHookAddons, getHookAddonBusy);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(true);
  const [uninstallIds, setUninstallIds] = useState<string[] | null>(null);
  const refresh = useCallback(async () => {
    setChecking(true);
    try { await loadHookAddons(); }
    finally { setChecking(false); }
  }, []);
  useEffect(() => {
    void refresh();
    const onFocus = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [refresh]);
  const rows = snapshot?.available ? snapshot.providers : [];
  const detected = rows.filter(row => row.cliAvailable).length;
  const installed = rows.filter(row => row.configuration === 'current').length;
  const updates = rows.filter(row => row.cliAvailable && row.state === 'outdated');
  const locked = busy.length > 0 || updating;
  const change = async (id: string, remove: boolean) => {
    if (getHookAddonBusy().length || updating) return;
    if (remove) { setUninstallIds([id]); return; }
    setError(null);
    const result = await installHookAddon(id);
    if (!result.ok) setError(result.error || 'The hook configuration could not be changed.');
  };
  const updateInstalled = async () => {
    if (getHookAddonBusy().length || updating) return;
    setUpdating(true); setError(null);
    try {
      for (const candidate of updates) {
        const current = getHookAddonSnapshot();
        const row = current?.providers.find(row => row.id === candidate.id);
        if (!current?.available || !current.nodeAvailable || !row?.cliAvailable || row.state !== 'outdated') continue;
        const result = await installHookAddon(row.id);
        if (!result.ok) { setError(result.error || 'The hook update could not be completed.'); break; }
      }
    } finally { setUpdating(false); }
  };
  const capabilities = [...new Set(rows.flatMap(row => row.capabilities))];
  const columns = rows.filter(row => showAll || row.cliAvailable);
  return <div className="hooks-settings">
    {uninstallIds && <HookUninstallDialog initialIds={uninstallIds} onClose={() => setUninstallIds(null)} />}
    <div className="settings-group-label hooks-settings-heading">
      <span>Source</span><span className="spacer" />
      <button className="btn btn-secondary btn-sm" type="button" onClick={() => void refresh()} disabled={checking || locked} aria-label="Refresh hook status"><RefreshCw size={13} /> {checking ? 'Checking...' : 'Refresh'}</button>
      {rows.some(row => ['current', 'outdated'].includes(row.configuration)) && <button className="btn btn-secondary btn-sm" type="button" disabled={locked} onClick={() => setUninstallIds([])}>Uninstall...</button>}
      <button className="btn btn-primary btn-sm" type="button" onClick={() => void updateInstalled()} disabled={locked || !snapshot?.nodeAvailable || updates.length === 0}>{updating ? 'Updating...' : 'Update installed'}{updates.length > 0 ? ` (${updates.length})` : ''}</button>
    </div>
    <div className="settings-card">
      <div className="mcp-src"><Webhook size={14} /><span className="mcp-path">Official Studio hooks</span>
        <span className={`settings-pill ${snapshot?.available && snapshot.listener.listening && snapshot.nodeAvailable ? 'ok' : 'warn'}`}>{!snapshot ? 'Checking' : !snapshot.available ? 'Unavailable' : `${installed} installed`}</span>
      </div>
      <div className="mcp-src-foot"><span className="hooks-settings-note">Shared with Addons</span><span className="spacer" />
        <span className="hooks-settings-note" role="status">{snapshot?.available ? !snapshot.nodeAvailable ? 'Node.js required' : snapshot.listener.listening ? 'Event listener connected' : 'Event listener unavailable' : 'Checking installed hooks'}</span>
      </div>
    </div>
    {error && <p className="mcp-error" role="alert">{error}</p>}
    {!snapshot ? <p className="settings-page-note" role="status">Checking installed hooks...</p>
      : !snapshot.available ? <p className="settings-page-note" role="status">{snapshot.error || 'Hook status unavailable in this Studio build.'}</p>
      : <>
        {snapshot.error && <p className="mcp-error" role="status">{snapshot.error}</p>}
        <div className="settings-group-label hooks-settings-heading"><span>Tools</span><span className="spacer" /><span className="hooks-settings-count">{detected} / {rows.length} detected</span></div>
        <div className="mcp-tools">{rows.map(row => {
          const view = hookAddonPresentation(snapshot, row, busy);
          return <div key={row.id} className={`mcp-tool hooks-settings-tool${row.cliAvailable ? '' : ' is-missing'}`} data-hook-id={row.id}>
            <b>{row.name} <span className={`settings-pill ${row.cliAvailable ? 'ok' : 'warn'}`}>{row.cliAvailable ? 'Found' : 'Missing'}</span></b>
            <div className="cnt" data-hook-status={row.state}>{view.label}</div>
            <div className="pth">{row.capabilities.length} reported activities</div>
            {row.error && <p className="hooks-settings-error">{row.error}</p>}
            {row.canCompose && <p className="hooks-settings-note">Keeps your existing notifications.</p>}
            {(view.installable || view.removable || view.enableListener) && <div className="hooks-settings-actions">
              {view.enableListener && <button className="btn btn-secondary btn-sm" type="button" disabled={locked} onClick={() => void change(row.id, false)}>Enable</button>}
              {(view.installable || view.removable) && <button className="btn btn-secondary btn-sm" type="button" disabled={locked} aria-label={`${view.action} ${row.name} hook`} onClick={() => void change(row.id, view.removable)}>{view.action}</button>}
            </div>}
          </div>;
        })}</div>
        <div className="settings-group-label hooks-settings-heading"><span>Across tools</span><span className="spacer" /><span className="hooks-settings-count">{capabilities.length} activities</span></div>
        <div className="settings-card hooks-settings-matrix"><table className="mcp-matrix">
          <thead><tr><th>Reported activity</th>{columns.map(row => <th key={row.id} scope="col">{row.name}</th>)}</tr></thead>
          <tbody>{capabilities.map(capability => <tr key={capability}><td>{capability}</td>{columns.map(row => {
            const supports = row.capabilities.includes(capability);
            const connected = row.configuration === 'current' && row.cliAvailable && snapshot.nodeAvailable && snapshot.listener.listening;
            const label = !supports ? 'Not supported' : connected ? 'Configured' : 'Supported; hook not connected';
            return <td key={row.id}><span className={`mcp-dot${supports ? connected ? ' on' : ' drift' : ''}`} role="img" aria-label={`${row.name}: ${label}`} title={`${row.name}: ${label}`} /></td>;
          })}</tr>)}</tbody>
        </table></div>
        <label className="hooks-settings-filter"><input type="checkbox" checked={showAll} onChange={event => setShowAll(event.target.checked)} /> Show agents that are not installed</label>
        <p className="settings-page-note hooks-settings-legend"><span className="mcp-dot on" /> Configured <span className="mcp-dot drift" /> Supported, not connected</p>
      </>}
    <p className="settings-page-note" style={{ marginTop: 14 }}>Changes appear in Addons immediately. Restart existing agent sessions after changing hooks.</p>
  </div>;
};
