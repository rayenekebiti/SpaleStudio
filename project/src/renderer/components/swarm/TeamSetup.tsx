import React, { useCallback, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Popover } from '../common/Popover';
import { getAgentCli } from '../../../shared/agent-clis';
import { cliDisplayName } from '../../lib/cli-names';
import type { BulkAgent } from '../../lib/swarm/bulk-effort';
import { commonEngine, engineLine } from '../../lib/swarm/roster-setup';
import { CliMenu } from './AgentSlotRow';
import { CliChoiceField } from './CliChoiceField';
import { RosterEffortMenu, useRosterEffort } from './SameForAll';

export const TeamSetup: React.FC<{
  agents: BulkAgent[];
  onCli: (cliId: string) => void;
  onModel: (model: string | undefined) => void;
  onEffort: (effortOf: (agent: BulkAgent) => string | undefined) => void;
}> = ({ agents, onCli, onModel, onEffort }) => {
  const roster = useRosterEffort(agents);
  const [menu, setMenu] = useState<'cli' | 'effort' | null>(null);
  const cliBtn = useRef<HTMLButtonElement>(null);
  const effortBtn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setMenu(null), []);
  const oneCli = roster.clis.length === 1 ? roster.clis[0] : null;
  const models = new Set(agents.map((a) => (a.model ?? '').trim()));
  const oneModel = models.size === 1 ? [...models][0] : null;
  const cliName = oneCli ? cliDisplayName(oneCli, roster.names) : 'Mixed';
  const effort = roster.same === null ? 'Mixed' : roster.same || 'Default';
  const noEffort = roster.words.length === 0;
  const { engine, count } = commonEngine(agents);
  const line = engineLine(engine, cliDisplayName(engine.agentType, roster.names));
  const said = agents.length < 2 ? `On ${line}`
    : count === agents.length ? `All ${count} on ${line}`
      : `${count} of ${agents.length} on ${line}, the rest set on their own`;
  return (
    <div className="ssw-setup" role="group" aria-label="CLI, model and effort for all agents">
      <div className="ssw-setup-head"><b>All agents</b><span>{said}</span></div>
      <div className="ssw-setup-shared">
        <div className="ssw-picker">
          <label>CLI</label>
          <button ref={cliBtn} type="button" className="ssw-picker-btn" aria-expanded={menu === 'cli'} onClick={() => setMenu((m) => (m === 'cli' ? null : 'cli'))}>
            <span className="ssw-menu-row-mark">{oneCli ? cliName.slice(0, 1) : '·'}</span>
            <span className="ssw-picker-text"><b>{cliName}</b><span>{oneCli ? getAgentCli(oneCli)?.bin : 'pick one for everyone'}</span></span>
            <ChevronDown size={13} />
          </button>
          {menu === 'cli' && (
            <Popover anchorRef={cliBtn} gap={6} className="ssw-menu ssw-menu-float ssw-same-menu" role="listbox" aria-label="CLI for every agent" onClose={close}>
              <CliMenu selected={oneCli} title="CLI for every agent" onSelect={(id) => { setMenu(null); onCli(id); }} onClose={close} />
            </Popover>
          )}
        </div>
        {oneCli ? (
          <CliChoiceField variant="picker" cliId={oneCli} kind="model" value={oneModel ?? undefined} mixed={oneModel === null} onChange={onModel} />
        ) : (
          <div className="ssw-picker">
            <label>Model</label>
            <button type="button" className="ssw-picker-btn" disabled title="Each CLI has its own models. Pick one CLI for everyone, or set the model on each agent.">
              <span className="ssw-menu-row-mark">·</span>
              <span className="ssw-picker-text"><b>Mixed</b><span>set it on each agent</span></span>
            </button>
          </div>
        )}
        <div className="ssw-picker">
          <label>Effort</label>
          <button ref={effortBtn} type="button" className="ssw-picker-btn" aria-expanded={menu === 'effort'} disabled={noEffort}
            title={noEffort ? undefined : 'A CLI takes the word only if it knows it; the others keep what they have.'} onClick={() => setMenu((m) => (m === 'effort' ? null : 'effort'))}>
            <span className="ssw-menu-row-mark">{noEffort || roster.same === null ? '·' : effort.slice(0, 1).toUpperCase()}</span>
            <span className="ssw-picker-text">
              <b>{noEffort ? 'No effort option' : effort}</b>
              <span>{noEffort ? (oneCli ? 'this CLI has none' : 'these CLIs have none') : roster.same === null ? 'pick one for everyone' : roster.same ? 'effort for this launch' : oneCli ? 'the CLI decides' : 'each CLI decides'}</span>
            </span>
            {!noEffort && <ChevronDown size={13} />}
          </button>
          {menu === 'effort' && <RosterEffortMenu anchorRef={effortBtn} roster={roster} onPick={(word) => { setMenu(null); onEffort(roster.after(word)); }} onClose={close} />}
        </div>
      </div>
    </div>
  );
};
