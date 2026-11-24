import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, Check, LoaderCircle, RefreshCw } from 'lucide-react';
import type { AddonShelf } from './addons-navigation';
import './AgentBridgeAddon.css';

export interface BridgeTool { id: string; name: string; present: boolean; configuration: 'missing' | 'current' | 'conflict' | 'error' }
export interface BridgeSnapshot { schema: 1; available: true; name: string; error: string | null; sourceReadable: boolean; entry: { command: string; args: string[] } | null; tools: BridgeTool[] }
interface BridgeResult { ok: boolean; results: Array<{ displayName?: string; tool?: string; ok: boolean; error?: string; skippedReason?: string }>; snapshot: BridgeSnapshot }
declare module '../../../shared/types' {
  interface IpcApi {
    agentBridgeStatus?: () => Promise<BridgeSnapshot>;
    agentBridgeInstall?: (ids: string[]) => Promise<BridgeResult>;
    agentBridgeUninstall?: (ids: string[]) => Promise<BridgeResult>;
  }
}
const descriptions = [
  ['Messages', 'Send between agents, then acknowledge after reading.'],
  ['Files & images', 'Share an explicit snapshot with a verified SHA-256 hash.'],
  ['Project scope', 'Only agents in the same trusted project on this computer.'],
];
export function AgentBridgeAddon({ shelf, active }: { shelf: AddonShelf; active: boolean }) {
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = async () => {
    setChecking(true);
    try {
      const value = await window.spalestudio.agentBridgeStatus?.();
      if (!value || value.schema !== 1 || value.available !== true || !Array.isArray(value.tools)) throw new Error('unsupported');
      setSnapshot(value); setError(null);
    } catch { setSnapshot(null); setError('Update SpaleStudio to use Agent Bridge. This running build does not include the addon yet.'); }
    finally { setChecking(false); }
  };
  useEffect(() => {
    if (!active) return;
    void refresh();
    const focus = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [active]);
  const change = async (remove: boolean) => {
    if (busy || !selected.length) return;
    setBusy(true); setNotice(null); setError(null);
    try {
      const method = remove ? window.spalestudio.agentBridgeUninstall : window.spalestudio.agentBridgeInstall;
      if (!method) throw new Error('Update SpaleStudio to change this addon.');
      const result = await method(selected);
      if (result.snapshot) setSnapshot(result.snapshot);
      if (!result.ok) {
        const failed = result.results.filter(row => !row.ok).map(row => `${row.displayName || row.tool}: ${row.error || row.skippedReason || 'Could not change this client'}`);
        throw new Error(failed.join(' · ') || 'The addon change could not be verified.');
      }
      setSelected([]);
      setNotice(remove ? 'Disconnected from the selected tools. Your bridge history is kept.' : 'Connected. New agent sessions can discover the MCP tools. Existing terminals remain open.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const installed = snapshot?.tools.some(row => row.configuration === 'current');
  if (shelf === 'yours' && snapshot && !installed) return <div className="bridge-addon-empty"><h2>No Agent Bridge connections yet</h2><p>Open Official to connect the coding tools you use.</p></div>;
  const picked = snapshot?.tools.filter(row => selected.includes(row.id)) || [];
  const canConnect = snapshot?.sourceReadable && snapshot.entry && picked.length > 0 && picked.every(row => row.present && ['missing', 'current'].includes(row.configuration));
  const canDisconnect = picked.length > 0 && picked.every(row => row.configuration === 'current');
  return <div className="bridge-addon-page">
    <div className="bridge-addon-shelf"><span>Official MCP addon</span><button className="addons-button" type="button" disabled={busy || checking} onClick={() => void refresh()}><RefreshCw size={13} />{checking ? 'Checking' : 'Refresh'}</button></div>
    <article className="bridge-addon" data-addon-id="spalecontest-agent-bridge">
      <header className="bridge-addon-head"><span className="bridge-addon-mark" aria-hidden="true"><ArrowLeftRight size={22} /></span><div><h2>Agent Bridge</h2><p>Let your agents exchange messages and files while you keep working.</p></div><span className="bridge-addon-label">SpaleStudio</span></header>
      <div className="bridge-addon-capabilities">{descriptions.map(([title, text]) => <div key={title}><h3>{title}</h3><p>{text}</p></div>)}</div>
      {error && <div className="addons-error" role="alert">{error}</div>}
      {snapshot?.error && <p className="bridge-addon-note" role="status">{snapshot.error}</p>}
      {snapshot && !snapshot.entry && <p className="bridge-addon-note" role="status">Connect from the updated, installed SpaleStudio build. This preview keeps the current installation unchanged.</p>}
      {!snapshot ? <p className="bridge-addon-note" role="status">{checking ? 'Checking this Studio build…' : 'Addon setup unavailable.'}</p> : <>
        <h3 className="bridge-addon-client-title">Connect your coding tools</h3>
        <p className="bridge-addon-note">Only the tools you select are changed. Messages never run commands or interrupt a terminal.</p>
        <div className="bridge-addon-clients">{snapshot.tools.map(row => <label key={row.id} className="bridge-addon-client"><input type="checkbox" checked={selected.includes(row.id)} disabled={busy || !row.present || ['conflict', 'error'].includes(row.configuration)} onChange={event => setSelected(old => event.target.checked ? [...old, row.id] : old.filter(id => id !== row.id))} /><span>{row.name}</span><small data-state={row.configuration}>{!row.present ? 'Not installed' : row.configuration === 'current' ? 'Connected' : row.configuration === 'conflict' ? 'Review in Settings → MCP' : row.configuration === 'error' ? 'Could not check' : 'Not connected'}</small>{row.configuration === 'current' && <Check size={14} aria-hidden="true" />}</label>)}</div>
        {snapshot.entry && <details className="bridge-addon-command"><summary>What will be installed</summary><code>{JSON.stringify(snapshot.entry.command)} {snapshot.entry.args.join(' ')}</code><p>No Python, package download or API key is needed. The Studio executable provides this MCP over stdio.</p></details>}
        <div className="bridge-addon-actions"><button className="addons-button" type="button" disabled={busy || !canConnect} onClick={() => void change(false)}>{busy && <LoaderCircle size={13} />}Connect selected tools</button><button className="addons-button" type="button" disabled={busy || !canDisconnect} onClick={() => void change(true)}>Disconnect selected</button></div>
      </>}
      {notice && <p className="bridge-addon-notice" role="status">{notice}</p>}
    </article>
  </div>;
}
