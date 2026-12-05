import { workflowCapabilities } from '../../lib/swarm/role-requests';
import { requestWorkflowRoleReview } from '../../lib/swarm/workflow-review';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePresenceStore, watchAgent } from '../../stores/presence-store';
import { Crosshair, Plus, Square, Terminal, X } from 'lucide-react';
import { AGENT_CLIS, getAgentCli } from '../../../shared/agent-clis';
import type { SwarmAgent, SwarmRecord, SwarmRole } from '../../lib/swarm/types';
import { ROLE_LABEL, SWARM_ROLES } from '../../lib/swarm/types';
import { useTerminalTail } from './use-terminal-tail';
import { RoleMark, roleColor } from './SwarmMarks';
import { AgentConversation, AgentLive } from './SwarmChatPane';
import { CliChoiceField } from './CliChoiceField';
import { AgentPermissionChip } from './AgentPermissionMenu';
import { SameForAll } from './SameForAll';
import { agentPermissionPatch, waitsForRestart, type AgentPermissionMode } from '../../lib/swarm/permission-policy';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import type { DockTab } from './SwarmHeader';
import { AccountChip } from '../chat/AccountChip';
import { agentClock, cachedNote, speedLabel, speedTitle, isAgentLive, relativeCwd, shortName, shownAgentStatus, speaks, statusColor, usageLine, usageTitle, isWholeSentence } from './swarm-ui';


const WIDTH_KEY = 'spale.swarm.dock-width';
const MIN_W = 352;
const MAX_W = 520;
const EDGE_STEP = 16;
const MOST_OF_VIEW = 0.45;

const widestIn = (view: number): number => Math.min(MAX_W, Math.floor(view * MOST_OF_VIEW));
const held = (width: number, widest: number): number => Math.min(widest, Math.max(Math.min(MIN_W, widest), width));

function readWidth(): number {
  try { const n = Number(localStorage.getItem(WIDTH_KEY)); if (Number.isFinite(n) && n > 0) return Math.min(MAX_W, Math.max(MIN_W, n)); } catch { }
  return 380;
}

const TITLE: Record<DockTab, string> = {
  'agent-detail': 'Agent', messages: 'Chat', plan: 'Plan', activity: 'Activity', roster: 'Roster', memory: 'Memory', git: 'Git',
};

export interface SwarmDockProps {
  tab: DockTab;
  onSelectTab: (t: DockTab) => void;
  onClose: () => void;
  children: React.ReactNode;
}

export const SwarmDock: React.FC<SwarmDockProps> = ({ tab, onSelectTab, onClose, children }) => {
  const [width, setWidth] = useState(readWidth);
  const [widest, setWidest] = useState(MAX_W);
  const shown = held(width, widest);
  const shell = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; w: number; last: number | null } | null>(null);
  const keepWidth = (w: number) => { try { localStorage.setItem(WIDTH_KEY, String(w)); } catch { } };
  useLayoutEffect(() => {
    const view = shell.current?.closest('.ssv-body');
    const owner = view?.ownerDocument.defaultView;
    if (!view || !owner) return undefined;
    const read = () => setWidest(widestIn(view.clientWidth));
    read();
    const watch = new owner.ResizeObserver(read);
    watch.observe(view);
    return () => watch.disconnect();
  }, []);
  const onEdgeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowLeft: shown + EDGE_STEP, ArrowRight: shown - EDGE_STEP, Home: 0, End: widest };
    const asked = steps[e.key];
    if (asked === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const next = held(asked, widest);
    setWidth(next);
    keepWidth(next);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.last !== null) keepWidth(d.last);
  };
  return (
    <aside ref={shell} className="ssd" style={{ width: shown }} aria-label={TITLE[tab]}>
      <div className="ssd-resize" role="separator" aria-orientation="vertical" aria-label="Resize panel" tabIndex={0} aria-valuenow={shown} aria-valuemin={held(0, widest)} aria-valuemax={widest}
        onKeyDown={onEdgeKey}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, w: shown, last: null };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const next = held(d.w + (d.x - e.clientX), widest);
          if (d.last === null && next === d.w) return;
          d.last = next;
          setWidth(next);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
      <div className="ssd-bar">
        {tab !== 'agent-detail' && <button type="button" className="ssv-ghost ssd-agent" onClick={() => onSelectTab('agent-detail')} title="Show the agent picked on the board">Agent</button>}
        <button type="button" className="ssv-icon-btn ssd-close" onClick={onClose} title="Close panel" aria-label="Close panel"><X size={13} /></button>
      </div>
      <div className="ssd-content">{children}</div>
    </aside>
  );
};


const FollowButton: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const followed = usePresenceStore((s) => s.following === sessionId);
  return (
    <button
      type="button"
      className={`ssv-press${followed ? ' success' : ''}`}
      onClick={() => watchAgent(sessionId)}
      aria-pressed={followed}
      title={followed ? 'Stop following this agent' : 'Show what this agent reads or writes in the editor, file by file'}
    >
      <Crosshair size={10} /> {followed ? 'Following' : 'Follow'}
    </button>
  );
};

export const AgentDetailPane: React.FC<{ swarm: SwarmRecord; agent: SwarmAgent; onViewTerminal?: () => void; onStop?: () => void; onReplyTo: (label: string) => void; onOpenTask?: (taskId: string) => void; onSetMode: (mode: AgentPermissionMode) => void; onRestart: () => void }> = ({ swarm, agent, onViewTerminal, onStop, onReplyTo, onOpenTask, onSetMode, onRestart }) => {
  const cliNames = useCliNames();
  const tail = useTerminalTail(agent.sessionId, 5);
  const task = agent.currentTaskId ? swarm.tasks.find((t) => t.id === agent.currentTaskId) : undefined;
  const goal = task ? swarm.goals.find((g) => g.id === task.goalId) : undefined;
  const accent = roleColor(agent.role);
  const raw = relativeCwd(agent.cwd, swarm.rootPath);
  const cwd = raw && raw !== '.' ? raw : null;
  const detailClock = agentClock(agent, Date.now());
  return (
    <div className="ssd-pane" style={{ '--pane-accent': accent } as React.CSSProperties}>
      <div className="ssd-pane-head">
        <span className="ssd-pane-mark"><RoleMark role={agent.role} size={18} /></span>
        <div className="ssd-pane-title">
          <h3>{agent.label}</h3>
          <div className="ssd-pane-sub"><span className="ssd-role">{ROLE_LABEL[agent.role]}</span>{isAgentLive(agent) && <span>{shownAgentStatus(agent)}</span>}<span>{cliDisplayName(agent.agentType, cliNames)}</span>{detailClock && <span>{detailClock}</span>}{usageLine(agent.usage) && <span title={usageTitle(agent.usage)}>{usageLine(agent.usage)}{cachedNote(agent.usage) && <i className="ssv-usage-cached">{cachedNote(agent.usage)}</i>}</span>}</div>
        </div>
      </div>
      <div className="ssd-pane-tools">
        <button type="button" className="ssv-press" onClick={() => onReplyTo(agent.label)}>Message</button>
        {onViewTerminal && <button type="button" className="ssv-press" onClick={onViewTerminal}><Terminal size={10} /> Terminal</button>}
        {isAgentLive(agent) && agent.sessionId && <FollowButton sessionId={agent.sessionId} />}
        {onStop && <button type="button" className="ssv-press danger" onClick={onStop}><Square size={10} /> Stop</button>}
        <AgentPermissionChip cliId={agent.agentType} value={agent} waiting={waitsForRestart(agent)} onChange={onSetMode} onRestart={onRestart} />
        {cwd && <span className="ssd-cwd">{cwd}</span>}
      </div>
      {(isAgentLive(agent) || (speaks(agent.activityText, shownAgentStatus(agent)) && isWholeSentence(agent.activityText))) && <AgentLive agent={agent} />}
      {task && (
        <div className="ssd-task">
          <label>{isAgentLive(agent) ? 'Working on' : 'Waiting to resume'} · {task.status}</label>
          <div className="ssd-task-title">{task.title}</div>
          {goal && <em>{goal.title}</em>}
          {task.ownedFiles.length > 0 && <div className="ssd-files">{task.ownedFiles.slice(0, 4).map((f) => <code key={f}>{shortName(f)}</code>)}</div>}
        </div>
      )}
      {tail.length > 0 && <div className="ssd-tail"><label>Terminal</label>{tail.map((l, i) => <div key={i}>{l}</div>)}</div>}
      <div className="ssd-pane-body ssd-thread">
        <AgentConversation swarm={swarm} agent={agent} onReplyTo={onReplyTo} onOpenTask={onOpenTask} />
      </div>
    </div>
  );
};


export { SwarmPlanPane as PlanPane } from './SwarmPlanPane';
export type { PlanFocus } from './SwarmPlanPane';


export { SwarmChatPane as ChatPane, MessageModal } from './SwarmChatPane';


export { SwarmActivityPane as ActivityPane } from './SwarmActivityPane';


export { SwarmMemoryPane as MemoryPane, useSwarmMemoryUnread } from './SwarmMemoryPane';


export { SwarmGitPane as GitPane } from './SwarmGitPane';


export const RosterPane: React.FC<{
  swarm: SwarmRecord;
  onAdd: (cfg: { role: SwarmRole; agentType: string; autoApprove: boolean }) => void;
  onUpdate: (id: string, patch: Partial<Pick<SwarmAgent, 'autoApprove' | 'role' | 'agentType' | 'model' | 'effort' | 'launchMode' | 'approvalMode' | 'roleBrief'>>) => void;
  onRemove: (id: string) => void;
  onLaunch: (ids: string[]) => void;
  onStop: (id: string) => void;
  onRestart: (ids: string[]) => void;
}> = ({ swarm, onAdd, onUpdate, onRemove, onLaunch, onStop, onRestart }) => {
  const cliNames = useCliNames();
  const launchable = swarm.agents.filter((a) => !a.sessionId);
  const [addRole, setAddRole] = useState<SwarmRole>('builder');
  const [workflowSupported, setWorkflowSupported] = useState(false);
  useEffect(() => { let live = true; void workflowCapabilities().then(c => { if (live) setWorkflowSupported(c.roles); }); return () => { live = false; }; }, []);
  const [addCli, setAddCli] = useState('claude');
  const supports = useCallback((id: string) => { const c = getAgentCli(id); return !!(c?.autoApproveFlag || c?.autoApproveEnv); }, []);
  return (
    <div className="ssd-pane">
      <div className="ssd-pane-head"><div className="ssd-pane-title"><h3>Roster</h3><div className="ssd-pane-sub"><span>{swarm.agents.length} agent{swarm.agents.length === 1 ? '' : 's'}</span></div></div></div>
      <div className="ssd-pane-body ssd-roster">
        {swarm.agents.length > 1 && (
          <div className="ssd-same-all">
            <span>All agents</span>
            <SameForAll agents={swarm.agents.map((a) => ({ ...a, live: isAgentLive(a) }))}
              onCli={(id) => { for (const a of swarm.agents) if (a.agentType !== id) onUpdate(a.id, { agentType: id, autoApprove: a.autoApprove && supports(id), model: undefined, effort: undefined }); }}
              onEffort={(effortOf) => { for (const a of swarm.agents) onUpdate(a.id, { effort: effortOf(a) }); }} />
          </div>
        )}
        {swarm.agents.map((a) => {
          const live = isAgentLive(a);
          return (
            <div key={a.id} className="ssd-roster-card" style={{ '--pane-accent': roleColor(a.role) } as React.CSSProperties}>
              <div className="ssd-roster-head">
                <span className="ssd-pane-mark small"><RoleMark role={a.role} size={12} /></span>
                <div className="ssd-roster-name"><b>{a.label}</b><span style={{ color: statusColor(shownAgentStatus(a)) }}>{shownAgentStatus(a)}</span></div>
                <AgentPermissionChip cliId={a.agentType} value={a} waiting={waitsForRestart(a)} onChange={(mode) => onUpdate(a.id, agentPermissionPatch(mode))} onRestart={() => onRestart([a.id])} />
                {!a.sessionId && <button type="button" className="ssv-press success" onClick={() => onLaunch([a.id])}>Launch</button>}
                {live && <button type="button" className="ssv-press danger" onClick={() => onStop(a.id)} title="End this agent's session">Stop</button>}
                <button type="button" className="ssv-icon-btn danger" onClick={() => onRemove(a.id)} title="Remove agent" aria-label={`Remove ${a.label}`}><X size={13} /></button>
              </div>
              <div className="ssd-roster-grid">
                <label>Role<select value={a.role} disabled={!workflowSupported} onChange={(e) => requestWorkflowRoleReview(swarm.workspaceId, a.id, e.target.value as SwarmRole)}>{SWARM_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
                <label>CLI<select value={a.agentType} onChange={(e) => onUpdate(a.id, { agentType: e.target.value, autoApprove: a.autoApprove && supports(e.target.value), model: undefined, effort: undefined })}>{AGENT_CLIS.map((c) => <option key={c.id} value={c.id}>{cliDisplayName(c.id, cliNames)}</option>)}</select></label>
              </div>
              <div className="ssd-roster-grid">
                <CliChoiceField cliId={a.agentType} kind="model" value={a.model} onChange={(model) => onUpdate(a.id, { model })} />
                <CliChoiceField cliId={a.agentType} kind="effort" value={a.effort} model={a.model} onChange={(effort) => onUpdate(a.id, { effort })} />
                {live && <em className="ssd-roster-hint">A new CLI restarts this agent right away. A new model or effort waits for its next start.</em>}
              </div>
              <div className="ssd-account"><AccountChip cli={a.agentType} scope={`swarm:${a.id}`} where="agent" /></div>
              {usageLine(a.usage) && <div className="ssd-usage" title={usageTitle(a.usage)}>{usageLine(a.usage)}{cachedNote(a.usage) && <i className="ssv-usage-cached">{cachedNote(a.usage)}</i>}{a.usage?.speed && <span title={speedTitle(a.usage.speed)}> · {speedLabel(a.usage.speed)}</span>}</div>}
              {a.role === 'custom' && (
                <label className="ssd-field">What this agent does
                  <textarea rows={2} value={a.roleBrief ?? ''} disabled={live} placeholder="Example: Docs writer. Updates the docs after each builder change and leaves the code alone." onChange={(e) => onUpdate(a.id, { roleBrief: e.target.value })} />
                </label>
              )}
            </div>
          );
        })}
      </div>
      <div className="ssd-roster-foot">
        <select value={addRole} onChange={(e) => setAddRole(e.target.value as SwarmRole)} aria-label="Role for the new agent">{SWARM_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
        <select value={addCli} onChange={(e) => setAddCli(e.target.value)} aria-label="CLI for the new agent">{AGENT_CLIS.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <button type="button" className="ssv-press" disabled={swarm.agents.length >= 100} onClick={() => onAdd({ role: addRole, agentType: addCli, autoApprove: supports(addCli) && swarm.agents.some((x) => x.autoApprove) })}><Plus size={12} /> Add</button>
        {launchable.length > 0 && <button type="button" className="ssv-press success" onClick={() => onLaunch(launchable.map((a) => a.id))}>Launch {launchable.length}</button>}
      </div>
    </div>
  );
};
