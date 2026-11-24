import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { useSettingsStore } from '../../stores/settings-store';
import { useResourceStore } from '../../stores/resource-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { DEFAULT_RESOURCE_SETTINGS, type ResourceSettings } from '../../../shared/resource-types';

const amount = (bytes: number | null | undefined) => typeof bytes !== 'number' || !Number.isFinite(bytes) ? 'Unavailable' : bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${(bytes / 1048576).toFixed(1)} MB`;
const percent = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : 'Unavailable';
const label = (s: string) => s.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
type NumericSettingKey = 'concurrentAgents' | 'maxLogicalAgents' | 'systemReserveMb' | 'indexCacheMb' | 'safetyMultiplier' | 'hiddenTerminalAfterSec' | 'completedTerminalMinutes' | 'backgroundScrollback' | 'browserSuspendAfterSec';
const requiredNumbers = new Set<NumericSettingKey>(['maxLogicalAgents', 'hiddenTerminalAfterSec', 'completedTerminalMinutes', 'browserSuspendAfterSec']);
const BudgetInput: React.FC<{ id: string; title: string; value: number | null; min: number; max: number; step: number; required: boolean; onCommit: (value: number | null) => void }> = props => {
  const [draft, setDraft] = useState(props.value?.toString() ?? '');
  useEffect(() => setDraft(props.value?.toString() ?? ''), [props.value]);
  const valid = draft === '' ? !props.required : Number.isFinite(Number(draft)) && Number(draft) >= props.min && Number(draft) <= props.max;
  return <div className="settings-row"><label className="settings-row-label" htmlFor={props.id}>{props.title}</label>
    <input className="input settings-input-num" id={props.id} type="number" min={props.min} max={props.max} step={props.step} placeholder={props.required ? undefined : 'Auto'} value={draft} aria-invalid={!valid}
      onChange={e => setDraft(e.target.value)} onBlur={() => { if (valid) props.onCommit(draft === '' ? null : Number(draft)); else setDraft(props.value?.toString() ?? ''); }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  </div>;
};
export const PerformanceSection: React.FC = () => {
  const saved = useSettingsStore(s => s.settings.performance);
  const snapshot = useResourceStore(s => s.snapshot);
  const connectionError = useResourceStore(s => s.error);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const startPending = useRef(false);
  const selectedSwarm = useSwarmStore(s => s.openedWorkspaceId ? s.swarms[s.openedWorkspaceId] : undefined);
  const settings = { ...DEFAULT_RESOURCE_SETTINGS, ...saved, ...snapshot?.settings };
  const running = snapshot?.agents.filter(a => a.state === 'running' && !a.infrastructure && !a.startupReservation).length ?? 0;
  const reserved = snapshot?.agents.filter(a => a.state === 'reserved' && !a.infrastructure && !a.startupReservation).length ?? 0;
  const infrastructure = snapshot?.agents.filter(a => a.infrastructure).length ?? 0;
  const startupReservations = snapshot?.agents.filter(a => a.startupReservation).length ?? 0;
  const startQueued = async (id: string) => {
    if (startPending.current || !window.spalestudio.resourceStartQueued) return;
    startPending.current = true; setStarting(id); setError(null);
    try {
      const result = await window.spalestudio.resourceStartQueued({ id });
      if (!result.ok) setError(result.reason || 'This worker is still waiting for resources.');
      await useResourceStore.getState().refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { startPending.current = false; setStarting(null); }
  };
  const change = async (patch: Partial<ResourceSettings>) => {
    setError(null);
    try {
      await useResourceStore.getState().configure(patch);
      const accepted = useResourceStore.getState().snapshot?.settings ?? { ...settings, ...patch };
      await useSettingsStore.getState().updateSettings({ performance: accepted });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const toggle = (key: 'queueAgents' | 'autoStartQueued' | 'reduceUnderPressure' | 'releaseInactive' | 'reduceCaches' | 'pauseIndexing' | 'lowCpu', title: string, description?: string) => (
    <div className="settings-row" key={key}><div><div className="settings-row-label">{title}</div>{description && <div className="settings-row-desc">{description}</div>}</div>
      <button type="button" className={`toggle ${settings[key] ? 'active' : ''}`} role="switch" aria-label={title} aria-checked={settings[key]} onClick={() => void change({ [key]: !settings[key] })}><div className="toggle-thumb" /></button>
    </div>
  );
  const number = (key: NumericSettingKey, title: string, min: number, max: number, step = 1) => (
    <BudgetInput key={key} id={`resource-${key}`} title={title} value={settings[key]} min={min} max={max} step={step} required={requiredNumbers.has(key)} onCommit={value => { void change({ [key]: value }); }} />
  );
  const page = <>
    <h2>Performance</h2>
    <p className="settings-page-note">Auto adjusts parallel work and caches as your computer's available resources change. Queued agents keep their place in the swarm.</p>
    <div className="settings-row"><label className="settings-row-label" htmlFor="resource-mode">Resource mode</label>
      <select className="select" id="resource-mode" value={settings.mode} onChange={e => void change({ mode: e.target.value as ResourceSettings['mode'] })}>
        <option value="auto">Auto (recommended)</option><option value="low-memory">Low Memory</option><option value="balanced">Balanced</option><option value="performance">Performance</option><option value="custom">Custom</option>
      </select></div>
    <div className="settings-row"><label className="settings-row-label" htmlFor="resource-priority">Performance priority</label>
      <select className="select" id="resource-priority" value={settings.priority} onChange={e => void change({ priority: e.target.value as ResourceSettings['priority'] })}>
        <option value="responsive">Keep my computer responsive</option><option value="balanced">Balanced</option><option value="swarm-speed">Maximize swarm speed</option>
      </select></div>
    {snapshot && <div role="status" aria-live="polite">
      <div className="settings-row"><span>Current behavior</span><strong>{label(snapshot.behavior)} | {snapshot.pressure.toUpperCase()}</strong></div>
      <div className="settings-row"><span>Available RAM</span><span>{snapshot.system.valid ? `${amount(snapshot.system.physicalAvailableBytes)} / ${amount(snapshot.system.physicalTotalBytes)}` : 'Unavailable'}</span></div>
      <div className="settings-row"><span>Commit headroom</span><span>{snapshot.system.valid ? `${amount(snapshot.system.commitHeadroomBytes)} / ${amount(snapshot.system.commitLimitBytes)}` : 'Unavailable'}</span></div>
      <div className="settings-row"><span>Managed workers</span><span>{running} running | {snapshot.queue.length} queued | {snapshot.budgets.safeConcurrency} safe concurrency</span></div>
      <p className="settings-page-note">Includes direct agents, swarm workers and background agents across windows. {reserved} launch reservations; {infrastructure} shared infrastructure leases; {startupReservations} temporary startup reserves.</p>
      {selectedSwarm && <div className="settings-row"><span>Selected swarm: {selectedSwarm.name}</span><span>{selectedSwarm.agents.length} logical agents | {selectedSwarm.agents.filter(a => a.sessionId).length} with live terminals | {selectedSwarm.agents.filter(a => a.scheduling === 'queued').length} queued</span></div>}
      {snapshot.queue[0] && <p className="settings-page-note">{snapshot.queue[0].reason}</p>}
      {!settings.autoStartQueued && snapshot.queue.length > 0 && <details><summary>Queued work</summary>
        <p className="settings-page-note">Start requests are checked against current system resources. A request can remain queued until it is safe.</p>
        <ul>{snapshot.queue.slice(0, 20).map(request => <li key={request.id}>{request.provider}: {request.reason}{window.spalestudio.resourceStartQueued && <button type="button" className="btn btn-sm" aria-label={`Start queued ${request.provider}`} disabled={starting !== null} onClick={() => void startQueued(request.id)}>{starting === request.id ? 'Checking...' : 'Start'}</button>}</li>)}</ul>
        {snapshot.queue.length > 20 && <p>{snapshot.queue.length - 20} more queued workers</p>}
      </details>}
    </div>}
    {(error || connectionError) && <p role="alert">{error || connectionError}</p>}
    <details><summary>Advanced</summary>
      <p className="settings-page-note">Leave number fields empty for automatic management. Every mode retains the native system safety reserve.</p>
      {number('concurrentAgents', 'Concurrent agents (automatic when empty)', 1, 100)}
      {number('maxLogicalAgents', 'Maximum logical agents per swarm', 1, 100)}
      {toggle('queueAgents', 'Queue agents when resources are insufficient')}
      {toggle('autoStartQueued', 'Automatically start queued agents')}
      {toggle('reduceUnderPressure', 'Reduce new parallel work under pressure')}
      {number('systemReserveMb', 'System commit reserve (MB)', 512, 65536, 256)}
      {number('safetyMultiplier', 'Agent estimate safety multiplier', 1.15, 3, 0.05)}
      {number('indexCacheMb', 'Project index RAM cache (MB)', 16, 256, 16)}
      {toggle('releaseInactive', 'Release inactive resources automatically')}
      {toggle('reduceCaches', 'Reduce caches under memory pressure')}
      {toggle('pauseIndexing', 'Reduce background indexing under high load')}
      <div className="settings-row"><label htmlFor="resource-browser">Inactive browser</label><select className="select" id="resource-browser" value={settings.browserInactive} onChange={e => void change({ browserInactive: e.target.value as ResourceSettings['browserInactive'] })}><option value="auto">Automatic</option><option value="active">Keep active</option><option value="suspend">Suspend when hidden</option></select></div>
      {number('browserSuspendAfterSec', 'Suspend hidden browser after (seconds)', 5, 86400, 5)}
      <details><summary>Terminal retention</summary>
        <p className="settings-page-note">Hidden running terminals keep a small parser to preserve interactive programs. Their full history is saved before reducing the visible cache.</p>
        {number('hiddenTerminalAfterSec', 'Reduce hidden terminal after (seconds)', 10, 86400, 10)}
        {number('backgroundScrollback', 'Background scrollback (automatic when empty)', 100, 10000, 100)}
        <div className="settings-row"><label htmlFor="resource-completed">Completed terminals</label><select className="select" id="resource-completed" value={settings.completedTerminalRetention} onChange={e => void change({ completedTerminalRetention: e.target.value as ResourceSettings['completedTerminalRetention'] })}><option value="disk">Disk only when hidden</option><option value="recent">Keep recently used in memory</option><option value="full">Keep in memory until closed</option></select></div>
        {settings.completedTerminalRetention === 'recent' && number('completedTerminalMinutes', 'Keep completed terminal in memory (minutes)', 1, 1440)}
      </details>
      {toggle('lowCpu', 'Reduce CPU use and visual effects', 'Use a 60% system CPU target when admitting new work, and reduce animations and terminal cursor blinking. Running interactive work is preserved.')}
      {snapshot && <details onToggle={e => setTelemetryOpen(e.currentTarget.open)}><summary>Governor telemetry</summary>
        {telemetryOpen && <>
        <p>System CPU: {percent(snapshot.system.cpuPercent)} | new work target: {percent(snapshot.budgets.cpuTargetPercent)} | logical CPUs: {snapshot.system.logicalCpus}</p>
        <p>SpaleStudio process tree private commit: {amount(snapshot.processTreePrivateBytes)} (includes child processes).</p>
        <p>Shell private commit: {amount(snapshot.shellPrivateBytes)} | WebView2 processes: {amount(snapshot.rendererPrivateBytes)}. These are parts of the process tree total; do not add them to it.</p>
        <p>Project index cache allowance: {amount(snapshot.budgets.indexCacheBytes)} | registered resources: {snapshot.resources.length}</p>
        {snapshot.memoryIndex && <div>
          <p>Project index: {snapshot.memoryIndex.active ? 'working' : 'idle'}; active SQLite cache allowance: {amount(snapshot.memoryIndex.cacheBytes)}. This is a configured allowance, not measured resident memory.</p>
          {snapshot.memoryIndex.indexedNotes !== undefined && <p>Last index operation: {snapshot.memoryIndex.indexedNotes} notes indexed, {snapshot.memoryIndex.pendingNotes ?? 0} pending refresh, {snapshot.memoryIndex.truncatedNotes ?? 0} with bounded search metadata. Index on disk: {amount(snapshot.memoryIndex.diskBytes)}.</p>}
          {snapshot.memoryIndex.partial && <p>Search metadata is incomplete; original note files remain intact.</p>}
          {snapshot.memoryIndex.error && <p role="alert">Index: {snapshot.memoryIndex.error}</p>}
        </div>}
        <p>Monitor sampling: {snapshot.monitorCostMs?.toFixed(1) ?? 'Unavailable'} ms</p>
        {snapshot.browser && <p>Embedded browser WebView: {snapshot.browser.active} active, {snapshot.browser.suspended} suspended, {snapshot.browser.resident} resident{snapshot.browser.suspendPending ? ' (suspension pending)' : ''}. App windows are counted separately in WebView2 process memory.</p>}
        <p>Registered terminal/cache payload estimate: {amount(snapshot.resources.filter(r => r.kind === 'terminal' || r.kind === 'cache').reduce((bytes, r) => bytes + r.estimatedBytes, 0))}. Payload estimates exclude allocator overhead and unregistered resources.</p>
        {snapshot.storage && <p>{snapshot.storage.pathLabel}: {amount(snapshot.storage.availableBytes)} available ({snapshot.storage.level})</p>}
        <details><summary>Managed process trees ({snapshot.agents.length} leases)</summary>
          <ul>{snapshot.agents.map(agent => <li key={agent.id}>
            {agent.provider}{agent.infrastructure ? ' (shared infrastructure)' : ''} | {agent.startupReservation ? 'temporary startup reserve' : agent.state ?? 'state unavailable'}: {amount(agent.privateBytes)} private commit, peak {amount(agent.peakBytes)}, {agent.processCount} processes
            {agent.startupPeakBytes !== undefined && <span> | startup peak {amount(agent.startupPeakBytes)}</span>}
            {agent.peakProcessCount !== undefined && <span> | sampled process peak {agent.peakProcessCount}</span>}
            {agent.accountingComplete === false && !agent.startupReservation && agent.state === 'running' && <span> | partial accounting; last safe values retained</span>}
            {agent.runtimeMs !== undefined && <span> | runtime {(agent.runtimeMs / 60000).toFixed(1)} min</span>}
            <div>CPU: {percent(agent.cpuPercent)} | cumulative IO read {amount(agent.readBytes)}, write {amount(agent.writeBytes)}</div>
            {agent.contextId && <div>Configuration profile: {agent.contextId.slice(0, 16)}</div>}
            {agent.members && <details><summary>Process names ({agent.members.length}{agent.membersComplete === false ? '; partial inventory' : ''})</summary><ul>{agent.members.map(member => <li key={member.pid}>{member.name} | PID {member.pid}, parent {member.parentPid}</li>)}</ul></details>}
          </li>)}</ul>
          <p>Agent CPU is a percentage of the whole machine. Job IO totals include exited descendants and are not disk latency measurements.</p>
        </details>
        {snapshot.providerProfiles && <details><summary>Learned provider estimates ({snapshot.providerProfiles.length})</summary>
          <p>Each profile represents a provider and hashed launch configuration. Samples are completed measured runs; estimates retain native safety margins.</p>
          {snapshot.providerProfiles.length === 0 ? <p>No completed measured runs yet.</p> : <ul>{snapshot.providerProfiles.map(profile => <li key={`${profile.provider}-${profile.contextId}`}>
            <strong>{profile.provider}</strong> | {profile.contextId.slice(0, 16)} | {profile.samples} completed runs{profile.verified === false ? ' | configuration identity incomplete' : ''}
            <div>Admission estimate {amount(profile.estimatedBytes)} | moving average {amount(profile.ewmaBytes)} | recent peak {amount(profile.recentPeakBytes)} | startup peak {amount(profile.startupPeakBytes)}</div>
            <div>Processes: moving average {profile.averageProcessCount.toFixed(1)}, sampled peak {profile.peakProcessCount} | moving average of run CPU peaks {percent(profile.cpuPercent)}</div>
            <div>Largest completed-run IO totals: read {amount(profile.readBytes)}, write {amount(profile.writeBytes)}</div>
          </li>)}</ul>}
        </details>}
        <ul>{snapshot.actions.slice(-20).reverse().map((action, i) => <li key={`${action.at}-${i}`}>{action.action}: {action.reason}</li>)}</ul>
        </>}
      </details>}
    </details>
  </>;
  if (snapshot?.managed === true) return <div className="settings-section">{page}</div>;
  return <div className="settings-section perf-locked">
    <div className="perf-locked-page" aria-hidden="true" ref={el => el?.setAttribute('inert', '')}>{page}</div>
    <div className="perf-locked-veil">
      <div className="perf-locked-card" role="status">
        <span className="perf-locked-icon"><Lock size={16} /></span>
        <div className="perf-locked-title">In development</div>
        <p>Performance management is turned off while it is being built. SpaleStudio never queues agents or messages for resources, and never releases terminals, browser tabs or caches in the background.</p>
        <p className="perf-locked-note">Your saved preferences are kept for when it returns.</p>
      </div>
    </div>
  </div>;
};
