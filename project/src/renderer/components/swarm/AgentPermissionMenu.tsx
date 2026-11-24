import React, { useRef, useState, useSyncExternalStore } from 'react';
import { Bot, Check, ChevronDown, FileSearch, Hand, PencilLine, ShieldOff, type LucideIcon } from 'lucide-react';
import { Popover } from '../common/Popover';
import { skipPermissionsLaunch, supportsAcceptEdits, supportsAutoMode, supportsPlanMode } from '../../lib/agent-launch-options';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import { agentPermissionMode, effectiveSwarmMode, permissionSubscribe, permissionValue, permissionView, waitsForRestart, type AgentPermissionMode } from '../../lib/swarm/permission-policy';
import { useSettingsStore } from '../../stores/settings-store';
import type { SwarmAgent, SwarmRecord } from '../../lib/swarm/types';
import { RoleMark, roleColor } from './SwarmMarks';

const SHORT: Record<AgentPermissionMode, string> = { manual: 'Manual', edits: 'Edits', auto: 'Auto', skip: 'Skip', plan: 'Plan' };
const ICON: Record<AgentPermissionMode, LucideIcon> = { manual: Hand, edits: PencilLine, auto: Bot, skip: ShieldOff, plan: FileSearch };
const ORDER: AgentPermissionMode[] = ['manual', 'edits', 'auto', 'skip', 'plan'];
const SETTINGS_NOTE = 'Set for every agent in Settings / Agents & AI / Swarm permissions';
const openPermissionSettings = () => useSettingsStore.getState().openSettings('ai-agents');
const hasSkip = (cliId: string) => !!skipPermissionsLaunch(cliId);
const modesOf = (cliId: string): AgentPermissionMode[] => ORDER.filter((mode) =>
  mode === 'manual' || (mode === 'edits' ? supportsAcceptEdits(cliId) : mode === 'auto' ? supportsAutoMode(cliId) : mode === 'skip' ? hasSkip(cliId) : supportsPlanMode(cliId)));

export function modeForCli(cliId: string, mode: AgentPermissionMode): AgentPermissionMode {
  return modesOf(cliId).includes(mode) ? mode : 'manual';
}

const usePolicyLock = () => { useSyncExternalStore(permissionSubscribe, permissionView); return !!permissionValue('cli.mode'); };

const RestartNote: React.FC<{ count: number; onRestart: () => void }> = ({ count, onRestart }) => {
  const [sure, setSure] = useState(false);
  return (
    <div className="ssw-perm-foot">
      <span>{count === 1 ? 'On its old mode until it restarts.' : `${count} agents are on their old mode until they restart.`}</span>
      <button type="button" className="ssv-press" title="Stops the step in progress and brings the agent back in its conversation" onClick={() => { if (sure) onRestart(); else setSure(true); }}>{sure ? 'Confirm restart' : 'Restart now'}</button>
    </div>
  );
};

export const AgentPermissionChip: React.FC<{
  cliId: string;
  value: { autoApprove: boolean; launchMode?: string };
  waiting?: boolean;
  onChange: (mode: AgentPermissionMode) => void;
  onRestart?: () => void;
}> = ({ cliId, value, waiting, onChange, onRestart }) => {
  const locked = usePolicyLock();
  const names = useCliNames();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const mode = agentPermissionMode(effectiveSwarmMode(value));
  const Icon = ICON[mode];
  const row = (id: AgentPermissionMode, title: string, detail: string, disabled = false) => {
    const Mark = ICON[id];
    return (
      <button key={id} type="button" role="menuitem" disabled={disabled} className={`ssw-menu-row${mode === id ? ' is-on' : ''}`} onClick={() => { onChange(id); if (!onRestart) setOpen(false); }}>
        <span className="ssw-menu-row-mark"><Mark size={13} /></span>
        <span className="ssw-menu-row-text"><b>{title}</b><span>{detail}</span></span>
        {mode === id && <Check size={13} />}
      </button>
    );
  };
  return (
    <span className="ssw-perm" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button ref={btn} type="button" className={`ssw-perm-chip${mode === 'skip' ? ' warn' : ''}${waiting ? ' waiting' : ''}`} aria-haspopup="menu" aria-expanded={open}
        title={locked ? SETTINGS_NOTE : 'Permissions for this agent'}
        onClick={() => { if (locked) openPermissionSettings(); else setOpen((o) => !o); }}>
        <Icon size={11} />{SHORT[mode]}<ChevronDown size={10} />
      </button>
      {open && (
        <Popover anchorRef={btn} align="right" gap={6} className="ssw-menu ssw-menu-float ssw-perm-menu" aria-label="Permissions for this agent" onClose={() => setOpen(false)}>
          <div className="ssw-menu-list">
            {row('skip', 'Skip Permissions', hasSkip(cliId) ? 'Runs edits and commands without asking' : `${cliDisplayName(cliId, names)} has no skip mode`, !hasSkip(cliId))}
            {supportsAutoMode(cliId) && row('auto', 'Auto', 'The CLI decides what is safe and asks about the rest')}
            {supportsAcceptEdits(cliId) && row('edits', 'Accept edits', 'Edits files without asking, asks before commands')}
            {row('manual', 'Manual', 'Asks whenever the CLI wants permission')}
            {supportsPlanMode(cliId) && row('plan', 'Plan', 'Reads and plans, edits nothing until you approve')}
          </div>
          {waiting && onRestart && <RestartNote count={1} onRestart={() => { setOpen(false); onRestart(); }} />}
        </Popover>
      )}
    </span>
  );
};

const MODE_TITLE: Record<AgentPermissionMode, string> = {
  manual: 'Asks whenever the CLI wants permission',
  edits: 'Edits files without asking, asks before commands',
  auto: 'The CLI decides what is safe and asks about the rest',
  skip: 'Runs edits and commands without asking',
  plan: 'Reads and plans, edits nothing until you approve',
};

const ModeSwitch: React.FC<{ label: string; value: AgentPermissionMode | null; modes: AgentPermissionMode[]; noSkip?: string; onChange: (mode: AgentPermissionMode) => void }> = ({ label, value, modes, noSkip, onChange }) => (
  <div className="ssw-perm-switch" role="radiogroup" aria-label={label}>
    {modes.map((id) => (
      <button key={id} type="button" role="radio" aria-checked={value === id} title={MODE_TITLE[id]} className={`ssw-perm-word${value === id ? ' is-on' : ''}${id === 'skip' ? ' warn' : ''}`} onClick={() => onChange(id)}>{SHORT[id]}</button>
    ))}
    {noSkip && !modes.includes('skip') && <span className="ssw-perm-none" title={noSkip}>No skip</span>}
  </div>
);

export const SwarmPermissionPanel: React.FC<{
  swarm: SwarmRecord;
  onSetAll: (mode: AgentPermissionMode) => void;
  onSetAgent: (agent: SwarmAgent, mode: AgentPermissionMode) => void;
  onRestart: (ids: string[]) => void;
}> = ({ swarm, onSetAll, onSetAgent, onRestart }) => {
  const names = useCliNames();
  const modes = swarm.agents.map((a) => agentPermissionMode(effectiveSwarmMode(a)));
  const all = modes.every((m) => m === modes[0]) ? modes[0] ?? null : null;
  const waiting = swarm.agents.filter(waitsForRestart).map((a) => a.id);
  return (
    <div className="ssw-perm-panel">
      <div className="ssw-perm-line all">
        <div className="ssw-perm-who"><b>All agents</b></div>
        <ModeSwitch label="Permissions for all agents" value={all} modes={ORDER.filter((mode) => swarm.agents.some((a) => modesOf(a.agentType).includes(mode)))} onChange={onSetAll} />
      </div>
      <div className="ssw-perm-list">
        {swarm.agents.map((a, i) => (
          <div key={a.id} className="ssw-perm-line" style={{ '--pane-accent': roleColor(a.role) } as React.CSSProperties}>
            <span className="ssd-pane-mark small"><RoleMark role={a.role} size={12} /></span>
            <div className="ssw-perm-who"><b>{a.label}</b><span>{cliDisplayName(a.agentType, names)}</span></div>
            <ModeSwitch label={`Permissions for ${a.label}`} value={modes[i]} modes={modesOf(a.agentType)} noSkip={`${cliDisplayName(a.agentType, names)} has no skip mode`} onChange={(mode) => onSetAgent(a, mode)} />
          </div>
        ))}
      </div>
      {waiting.length > 0 && <RestartNote count={waiting.length} onRestart={() => onRestart(waiting)} />}
    </div>
  );
};
