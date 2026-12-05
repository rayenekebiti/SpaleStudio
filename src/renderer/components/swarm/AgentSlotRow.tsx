import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, GripVertical, Search, X } from 'lucide-react';
import { Popover } from '../common/Popover';
import { AGENT_CLIS, getAgentCli } from '../../../shared/agent-clis';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import { ROLE_DESCRIPTION, ROLE_LABEL, SWARM_ROLES, type SwarmRole, type SwarmLaunchMode, type SwarmApprovalMode } from '../../lib/swarm/types';
import { RoleMark } from './SwarmMarks';
import { CliChoiceField } from './CliChoiceField';
import { AgentPermissionChip } from './AgentPermissionMenu';
import { agentPermissionPatch } from '../../lib/swarm/permission-policy';

export interface Slot {
  id: string;
  agentType: string;
  role: SwarmRole;
  autoApprove: boolean;
  model?: string;
  effort?: string;
  launchMode?: SwarmLaunchMode;
  approvalMode?: SwarmApprovalMode;
  label?: string;
  roleBrief?: string;
}

export function supportsAutoApprove(cliId: string): boolean {
  const c = getAgentCli(cliId);
  return !!(c?.autoApproveFlag || c?.autoApproveEnv);
}

export function supportsPlanMode(cliId: string): boolean {
  const c = getAgentCli(cliId);
  return !!(c?.planModeFlag || c?.planModeEnv);
}


export const CliMenu: React.FC<{ selected: string | null; title?: string; onSelect: (id: string) => void; onApplyAll?: (id: string) => void; onClose: () => void }> = ({ selected, title = 'CLI for this agent', onSelect, onApplyAll, onClose }) => {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const names = useCliNames();
  useEffect(() => { ref.current?.focus(); }, []);
  const needle = q.trim().toLowerCase();
  const list = needle
    ? AGENT_CLIS.filter((c) => cliDisplayName(c.id, names).toLowerCase().includes(needle)
      || c.name.toLowerCase().includes(needle) || c.bin.includes(needle) || c.tag.toLowerCase().includes(needle))
    : AGENT_CLIS;
  return (
    <>
      <div className="ssw-menu-head">{title}</div>
      <div className="ssw-menu-search">
        <Search size={12} />
        <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search CLIs…" aria-label="Search CLIs"
          onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) { e.preventDefault(); onSelect(list[0].id); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }} />
      </div>
      <div className="ssw-menu-list">
        {list.length === 0 && <div className="ssw-menu-empty">Nothing found for “{q.trim()}”</div>}
        {list.map((c) => (
          <div key={c.id} className="ssw-menu-row-wrap">
            <button type="button" role="option" aria-selected={c.id === selected} className={`ssw-menu-row${c.id === selected ? ' is-on' : ''}`} onClick={() => onSelect(c.id)}>
              <span className="ssw-menu-row-mark">{cliDisplayName(c.id, names).slice(0, 1)}</span>
              <span className="ssw-menu-row-text"><b>{cliDisplayName(c.id, names)}</b><span>{c.bin} · {c.tag}</span></span>
              {c.id === selected && <Check size={13} />}
            </button>
            {onApplyAll && <button type="button" className="ssw-menu-all" title={`Use ${cliDisplayName(c.id, names)} for all agents`} onClick={() => onApplyAll(c.id)}>All</button>}
          </div>
        ))}
      </div>
    </>
  );
};


export const AgentSlotRow: React.FC<{
  slot: Slot; index: number; expanded: boolean; canRemove: boolean; showIdentity?: boolean; reorderable?: boolean;
  setupOnCard?: boolean;
  onToggle: () => void; onRemove: () => void; onUpdate: (p: Partial<Slot>) => void; onApplyCliToAll?: (id: string) => void;
}> = ({ slot, index, expanded, canRemove, showIdentity, reorderable, setupOnCard, onToggle, onRemove, onUpdate, onApplyCliToAll }) => {
  const [menu, setMenu] = useState<'role' | 'cli' | null>(null);
  const roleBtn = useRef<HTMLButtonElement>(null);
  const cliBtn = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  useEffect(() => { if (!expanded) setMenu((m) => (m === 'role' || !setupOnCard ? null : m)); }, [expanded, setupOnCard]);
  const names = useCliNames();
  const cliName = cliDisplayName(slot.agentType, names);
  const cli = getAgentCli(slot.agentType);
  const pickCli = (id: string) => { if (id !== slot.agentType) onUpdate({ agentType: id, model: undefined, effort: undefined }); setMenu(null); };
  const applyCliToAll = onApplyCliToAll ? (id: string) => { onApplyCliToAll(id); setMenu(null); } : undefined;
  const cliMenu = (matchWidth: boolean) => menu === 'cli' && (
    <Popover anchorRef={cliBtn} matchWidth={matchWidth} gap={6} className={`ssw-menu ssw-menu-float${matchWidth ? '' : ' ssw-compact-menu'}`} role="listbox" aria-label="CLI for this agent" onClose={closeMenu}>
      <CliMenu selected={slot.agentType} onSelect={pickCli} onApplyAll={applyCliToAll} onClose={closeMenu} />
    </Popover>
  );
  return (
    <div className={`ssw-agent${expanded ? ' is-open' : ''}`} data-role={slot.role} data-slot-id={slot.id}>
      <div className="ssw-agent-head" draggable={reorderable || undefined}
        title={reorderable ? 'Hold and drag to reorder · Alt + ↑ / ↓' : undefined}
        aria-expanded={expanded} aria-keyshortcuts={reorderable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
        onClick={onToggle} role="button" tabIndex={0} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToggle(); } }}>
        <span className="ssw-agent-n"><span>{index + 1}</span>{reorderable && <GripVertical size={14} className="ssw-agent-grip" aria-hidden="true" />}</span>
        <span className="ssw-agent-mark"><RoleMark role={slot.role} size={15} /></span>
        <span className="ssw-agent-title">
          <b>{(slot.role === 'custom' && slot.label?.trim()) || ROLE_LABEL[slot.role]}</b>
          <span>{setupOnCard ? (slot.role === 'custom' && slot.roleBrief?.trim()) || ROLE_DESCRIPTION[slot.role] : cliName}</span>
        </span>
        <span className="ssw-agent-tools">
          <AgentPermissionChip cliId={slot.agentType} value={slot} onChange={(mode) => onUpdate(agentPermissionPatch(mode))} />
          {canRemove && <button type="button" className="ssw-icon-btn ssw-danger" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(); }}><X size={13} /></button>}
          <ChevronDown size={14} className={`ssw-chev${expanded ? ' is-open' : ''}`} />
        </span>
      </div>
      {setupOnCard && (
        <div className="ssw-agent-engine" role="group" aria-label="CLI, model and effort">
          <button ref={cliBtn} type="button" className="ssw-compact" data-kind="cli" aria-haspopup="listbox" aria-expanded={menu === 'cli'} title="CLI for this agent" onClick={() => setMenu((m) => (m === 'cli' ? null : 'cli'))}>
            <span>CLI</span><b>{cliName}</b><ChevronDown size={12} />
          </button>
          {cliMenu(false)}
          <CliChoiceField variant="compact" cliId={slot.agentType} kind="model" value={slot.model} onChange={(model) => onUpdate({ model })} />
          <CliChoiceField variant="compact" cliId={slot.agentType} kind="effort" value={slot.effort} model={slot.model} onChange={(effort) => onUpdate({ effort })} />
        </div>
      )}
      {expanded && (
        <div className="ssw-agent-body">
          <div className={`ssw-agent-grid${setupOnCard ? ' is-one' : ''}`}>
            <div className="ssw-picker">
              <label>Role</label>
              <button ref={roleBtn} type="button" className="ssw-picker-btn" aria-expanded={menu === 'role'} onClick={() => setMenu((m) => (m === 'role' ? null : 'role'))}>
                <span className="ssw-agent-mark"><RoleMark role={slot.role} size={14} /></span>
                <span className="ssw-picker-text"><b>{ROLE_LABEL[slot.role]}</b><span>{ROLE_DESCRIPTION[slot.role]}</span></span>
                <ChevronDown size={13} />
              </button>
              {menu === 'role' && (
                <Popover anchorRef={roleBtn} matchWidth gap={6} className="ssw-menu ssw-menu-float" role="listbox" aria-label="Choose role" onClose={closeMenu}>
                  <div className="ssw-menu-head">Choose role</div>
                  <div className="ssw-menu-list">
                    {SWARM_ROLES.map((r) => (
                      <button key={r} type="button" role="option" aria-selected={r === slot.role} className={`ssw-menu-row${r === slot.role ? ' is-on' : ''}`} onClick={() => { onUpdate({ role: r }); setMenu(null); }}>
                        <span className="ssw-menu-row-mark" data-role={r}><RoleMark role={r} size={13} /></span>
                        <span className="ssw-menu-row-text"><b>{ROLE_LABEL[r]}</b><span>{ROLE_DESCRIPTION[r]}</span></span>
                        {r === slot.role && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                </Popover>
              )}
            </div>
            {!setupOnCard && (
              <div className="ssw-picker">
                <label>CLI</label>
                <button ref={cliBtn} type="button" className="ssw-picker-btn" aria-expanded={menu === 'cli'} onClick={() => setMenu((m) => (m === 'cli' ? null : 'cli'))}>
                  <span className="ssw-menu-row-mark">{cliName.slice(0, 1)}</span>
                  <span className="ssw-picker-text"><b>{cliName}</b><span>{cli?.bin}</span></span>
                  <ChevronDown size={13} />
                </button>
                {cliMenu(true)}
              </div>
            )}
          </div>
          {!setupOnCard && (
            <div className="ssw-agent-grid">
              <CliChoiceField variant="picker" cliId={slot.agentType} kind="model" value={slot.model} onChange={(model) => onUpdate({ model })} />
              <CliChoiceField variant="picker" cliId={slot.agentType} kind="effort" value={slot.effort} model={slot.model} onChange={(effort) => onUpdate({ effort })} />
            </div>
          )}
          {(showIdentity || slot.role === 'custom') && (
            <div className="ssw-custom-role">
              <label>Name<input value={slot.label ?? ''} placeholder="e.g. Writer" onChange={(e) => onUpdate({ label: e.target.value })} /></label>
              <label>What this agent does<textarea rows={3} value={slot.roleBrief ?? ''} placeholder="e.g. Technical writer: keeps README and the docs in step with what the builders change; never edits code." onChange={(e) => onUpdate({ roleBrief: e.target.value })} /></label>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
