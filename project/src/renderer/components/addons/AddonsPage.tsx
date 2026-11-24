import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { RefreshCw, LoaderCircle, ChevronDown } from 'lucide-react';
import { SkillsPage } from '../skills/SkillsPage';
import { BuiltInMark, OnDiskMark } from '../skills/skills-marks';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { getHookAddonSnapshot, getHookAddonBusy, subscribeHookAddons, loadHookAddons, installHookAddon, type HookAddonPhase } from '../../lib/addons/service';
import { getAgentCli } from '../../../shared/agent-clis';
import { installAgentCli } from '../../lib/install-agent-cli';
import { useCliInstallStore } from '../../stores/cli-install-store';
import { CliInstallProgress } from '../agents/CliInstallProgress';
import { useAddonsNavigation, type AddonTab, type AddonShelf } from './addons-navigation';
import './AddonsPage.css';
import { AgentBridgeAddon } from './AgentBridgeAddon';
import { HookUninstallDialog } from './HookUninstallDialog';
import { hookAddonPresentation } from '../../lib/addons/presentation';

const tabs: readonly { id: AddonTab; name: string }[] = [{ id: 'skills', name: 'Skills' }, { id: 'hooks', name: 'Hooks' }, { id: 'mcp', name: 'MCP' }];
const shelves: readonly { id: AddonShelf; name: string }[] = [{ id: 'official', name: 'Official' }, { id: 'yours', name: 'Yours' }];
function ShelfHead({ mark, name, count, sub, tone, action }: { mark: React.ReactNode; name: string; count?: number; sub: string; tone: string; action?: React.ReactNode }) {
  return <div className="addons-section-heading">
    <div className="addons-shelf">
      <div className="addons-shelf-head" style={{ ['--sk-sec-tone' as string]: tone }}>
        <span className="addons-shelf-mark">{mark}</span><h2>{name}</h2>{count !== undefined && <span className="addons-shelf-n">{count}</span>}<span className="addons-shelf-rule" />
      </div>
      <p>{sub}</p>
    </div>
    {action}
  </div>;
}

const hookRank = (state: string) => ({ outdated: 0, conflict: 1, missing: 2, error: 3, current: 4, 'provider-missing': 5 } as Record<string, number>)[state] ?? 3;

function HooksView({ shelf, active }: { shelf: AddonShelf; active: boolean }) {
  const snapshot = useSyncExternalStore(subscribeHookAddons, getHookAddonSnapshot);
  const busy = useSyncExternalStore(subscribeHookAddons, getHookAddonBusy);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [uninstallIds, setUninstallIds] = useState<string[] | null>(null);
  const [phases, setPhases] = useState<Record<string, HookAddonPhase>>({});
  const installs = useCliInstallStore(s => s.installs);
  const hookFollows = useRef(new Set<string>());
  const refresh = async () => {
    setError(null);
    setChecking(true);
    try { await loadHookAddons(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setChecking(false); }
  };
  useEffect(() => {
    if (!active) return;
    void refresh();
    const onFocus = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [active]);
  const change = async (id: string, remove: boolean) => {
    if (getHookAddonBusy().length) return;
    if (remove) { setUninstallIds([id]); return; }
    setError(null);
    try {
      const result = await installHookAddon(id, phase => setPhases(old => ({ ...old, [id]: phase })));
      if (!result.ok) setError(result.error || 'The hook configuration could not be changed.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setTimeout(() => setPhases(old => { const { [id]: _done, ...rest } = old; return rest; }), 1200); }
  };
  const installAgent = (id: string) => {
    const cli = getAgentCli(id);
    if (!cli) return;
    setError(null);
    if (cli.installCmd) hookFollows.current.add(id);
    void installAgentCli(cli);
  };
  useEffect(() => {
    for (const id of [...hookFollows.current]) {
      const phase = installs[id]?.phase;
      if (phase === 'failed') { hookFollows.current.delete(id); continue; }
      if (phase !== 'done') continue;
      hookFollows.current.delete(id);
      void loadHookAddons().then(fresh => {
        const row = fresh.providers.find(row => row.id === id);
        if (fresh.available && fresh.nodeAvailable && row?.cliAvailable && row.configuration === 'missing') void change(id, false);
      });
    }
  }, [installs]);
  const installMissing = async () => {
    for (const row of getHookAddonSnapshot()?.providers ?? []) {
      const current = getHookAddonSnapshot();
      const fresh = current?.providers.find(item => item.id === row.id);
      if (!current?.available || !current.nodeAvailable || !fresh?.cliAvailable || !['missing', 'outdated'].includes(fresh.state)) continue;
      await change(row.id, false);
    }
  };
  const local = shelf === 'yours';
  const rows = snapshot?.providers.filter(row => !local || ['current', 'outdated'].includes(row.configuration)) ?? [];
  return <div className="addons-hooks">
    <ShelfHead
      mark={local ? <OnDiskMark size={15} strokeWidth={1.6} /> : <BuiltInMark size={15} strokeWidth={1.6} />}
      name={local ? 'Installed on this computer' : 'Official hooks'}
      count={snapshot?.available ? rows.length : undefined}
      tone={local ? 'var(--text-tertiary)' : 'var(--accent)'}
      sub={local ? 'Your local copies of official Studio hooks. Custom hook configurations are not listed.' : 'Connect your agents to Studio. Install only for the agents you use.'}
      action={<div className="addons-heading-actions">{!local && snapshot?.available && snapshot.nodeAvailable && snapshot.providers.some(row => row.cliAvailable && ['missing', 'outdated'].includes(row.state)) && <button type="button" className="addons-button addons-button--primary" disabled={busy.length > 0} onClick={() => void installMissing()}>Install all</button>}{snapshot?.available && snapshot.providers.some(row => ['current', 'outdated'].includes(row.configuration)) && <button type="button" className="addons-button" disabled={busy.length > 0} onClick={() => setUninstallIds([])}>Uninstall...</button>}<button type="button" className="addons-button" onClick={() => void refresh()} disabled={checking || busy.length > 0} aria-label="Refresh hook status"><RefreshCw size={13} />{checking ? 'Checking' : 'Refresh'}</button></div>}
    />
    <p className="addons-note">Without hooks, Studio can still run terminals. Agent activity, file locations and approval requests may be incomplete or inferred from terminal output.</p>
    <p className="addons-note">Restart existing agent sessions after changing hooks.</p>
    {uninstallIds && <HookUninstallDialog initialIds={uninstallIds} onClose={() => setUninstallIds(null)} />}
    {error && <div className="addons-error" role="alert">{error}</div>}
    {!snapshot ? <p className="addons-loading" role="status"><LoaderCircle size={14} /> Checking installed hooks...</p>
      : !snapshot.available ? <div className="addons-empty" role="status"><h2>Hook status unavailable</h2><p>{snapshot.error || 'This running Studio build does not support addon setup yet.'}</p></div>
      : <>
        {!snapshot.nodeAvailable && <div className="addons-error" role="status">Node.js is required to run these hooks. <button type="button" className="addons-button" onClick={() => window.dispatchEvent(new Event('spalestudio:setup'))}>Open setup</button></div>}
        {snapshot.error && <div className="addons-error" role="status">{snapshot.error}</div>}
        {!snapshot.listener.listening && snapshot.providers.some(row => row.configuration === 'current') && <p className="addons-note" role="status">Event listener unavailable{snapshot.listener.error ? `: ${snapshot.listener.error}` : '.'}</p>}
        {local && !rows.length && <p className="addons-empty" role="status">No official hooks installed on this computer.</p>}
        <div className="addons-hook-list">{[...rows].sort((a, b) => hookRank(a.state) - hookRank(b.state)).map(row => {
          const { installable, removable, enableListener, label, tone, action } = hookAddonPresentation(snapshot, row, busy);
          const cli = getAgentCli(row.id);
          const agentMissing = row.state === 'provider-missing';
          const agentInstall = installs[row.id];
          const hookPhase = phases[row.id];
          const hookPercent = hookPhase === 'complete' ? 100 : hookPhase === 'verifying' ? 70 : hookPhase === 'installing' ? 35 : 0;
          const mark = openMarkKind(row.id);
          const known = mark !== 'unknown' && mark !== 'terminal';
          return <div className="addons-hook-row" key={row.id} data-addon-id={row.id}>
            {known && <span className="addons-hook-mark"><OpenMark kind={mark} size={16} /></span>}
            <div className="addons-hook-main"><div className="addons-hook-title"><h3>{row.name}</h3><span className="addons-status" data-state={row.state} data-tone={agentInstall && agentInstall.phase !== 'failed' ? 'accent' : tone}>{agentInstall && agentInstall.phase !== 'failed' && agentInstall.phase !== 'done' ? 'Installing agent' : label}</span></div>
              {agentMissing && !agentInstall && <p className="addons-note">{cli?.installCmd ? `Install ${row.name}, and Studio connects its hook right after.` : `${row.name} installs from its own site. Come back after installing it.`}</p>}
              {agentInstall && <div className="addons-hook-progress"><CliInstallProgress cliId={row.id} /></div>}
              {hookPhase && <div className="addons-hook-progress"><span className={`cli-install cli-install-${hookPhase === 'complete' ? 'done' : 'downloading'}`}>
                <span className="cli-install-track" role="progressbar" aria-label={`${row.name} hook install`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={hookPercent}><span className="cli-install-fill" style={{ width: `${hookPercent}%` }} /></span>
                <span className="cli-install-meta"><span className="cli-install-phase">{hookPhase === 'complete' ? 'Hook installed' : hookPhase === 'verifying' ? 'Checking the hook' : 'Installing the hook'}</span><span className="cli-install-pct">{hookPercent}%</span></span>
              </span></div>}
              {local && <p className="addons-note">Official / local copy</p>}
              {row.error && <p className="addons-row-error">{row.error}</p>}
              {row.capabilities.length > 0 && <details className="addons-hook-details"><summary>Reported activity <ChevronDown size={12} /></summary><ul>{row.capabilities.map(capability => <li key={capability}>{capability}</li>)}</ul></details>}
              {row.state === 'conflict' && <p className="addons-note">{row.canCompose ? 'Connect keeps your existing notifications and adds Studio.' : 'Existing settings need review before this hook can be changed.'}</p>}
            </div>
            {enableListener && <button type="button" className="addons-button" disabled={busy.length > 0} onClick={() => void change(row.id, false)}>Enable</button>}
            {(installable || removable) && <button type="button" className={`addons-button${installable && !removable ? ' addons-button--primary' : ''}`} disabled={busy.length > 0} onClick={() => void change(row.id, removable)}>{action}</button>}
            {agentMissing && cli && (!agentInstall || agentInstall.phase === 'failed') && <button type="button" className={`addons-button${cli.installCmd ? ' addons-button--primary' : ''}`} onClick={() => installAgent(row.id)}>{cli.installCmd ? 'Install' : 'Get'} {row.name}</button>}
          </div>;
        })}</div>
      </>}
  </div>;
}

export const AddonsPage: React.FC = () => {
  const { tab, shelf, setTab, setShelf } = useAddonsNavigation();
  const [visited, setVisited] = useState<Set<AddonTab>>(() => new Set([tab]));
  const [skillView, setSkillView] = useState<'list' | 'detail' | 'form'>('list');
  const id = useId();
  useEffect(() => { setVisited(old => old.has(tab) ? old : new Set([...old, tab])); }, [tab]);
  return <div className="addons-page">
    <header className="addons-heading"><h1>Addons</h1><p>Skills guide your agents. Hooks report activity. MCP addons connect their tools.</p></header>
    <div className="addons-navigation"><div className="addons-tabs" role="tablist" aria-label="Addon type">{tabs.map((item, index) => <button type="button" role="tab" key={item.id} id={`${id}-${item.id}-tab`} aria-controls={`${id}-${item.id}`} aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      setTab(tabs[next].id); document.getElementById(`${id}-${tabs[next].id}-tab`)?.focus();
    }}>{item.name}</button>)}</div>
      <div className="addons-shelves" hidden={tab === 'skills' && skillView !== 'list'} role="group" aria-label="Addon source">{shelves.map(item => <button type="button" key={item.id} aria-pressed={shelf === item.id} onClick={() => setShelf(item.id)}>{item.name}</button>)}</div>
    </div>
    <div className="addons-content">
      {(visited.has('mcp') || tab === 'mcp') && <section className="addons-pane" id={`${id}-mcp`} role="tabpanel" aria-labelledby={`${id}-mcp-tab`} hidden={tab !== 'mcp'}><AgentBridgeAddon shelf={shelf} active={tab === 'mcp'} /></section>}
      {(visited.has('skills') || tab === 'skills') && <section className="addons-pane" id={`${id}-skills`} role="tabpanel" aria-labelledby={`${id}-skills-tab`} hidden={tab !== 'skills'}><SkillsPage embedded shelf={shelf} onViewChange={setSkillView} /></section>}
      {(visited.has('hooks') || tab === 'hooks') && <section className="addons-pane addons-hook-pane" id={`${id}-hooks`} role="tabpanel" aria-labelledby={`${id}-hooks-tab`} hidden={tab !== 'hooks'}><HooksView shelf={shelf} active={tab === 'hooks'} /></section>}
    </div>
  </div>;
};
export default AddonsPage;
