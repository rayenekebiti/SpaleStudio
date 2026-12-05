import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Popover } from '../common/Popover';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import { effortAfterBulk, effortWordsFor, rosterEffortWords, type BulkAgent } from '../../lib/swarm/bulk-effort';
import { useCliCapsStore } from '../../stores/cli-caps-store';
import { CliMenu } from './AgentSlotRow';

export function useRosterEffort(agents: BulkAgent[]) {
  const names = useCliNames();
  const caps = useCliCapsStore((s) => s.caps);
  const ensure = useCliCapsStore((s) => s.ensure);
  const cliKey = [...new Set(agents.map((a) => a.agentType))].join(' ');
  const clis = useMemo(() => cliKey.split(' ').filter(Boolean), [cliKey]);
  useEffect(() => { clis.forEach(ensure); }, [clis, ensure]);
  const capsOf = (id: string) => caps[id];
  const able = agents.filter((a) => effortWordsFor(caps[a.agentType], a.model).length > 0);
  const efforts = new Set((able.length > 0 ? able : agents).map((a) => a.effort ?? ''));
  const same = efforts.size === 1 ? [...efforts][0] : null;
  const words = rosterEffortWords(agents, capsOf);
  const takers = (word: string) => clis
    .filter((id) => agents.some((a) => a.agentType === id && effortWordsFor(caps[id], a.model).includes(word)))
    .map((id) => cliDisplayName(id, names));
  const after = (word: string | undefined) => (agent: BulkAgent) => effortAfterBulk(agent, word, capsOf);
  return { clis, names, same, words, takers, after };
}

export const RosterEffortMenu: React.FC<{
  anchorRef: React.RefObject<HTMLElement | null>;
  roster: ReturnType<typeof useRosterEffort>;
  onPick: (word: string | undefined) => void;
  onClose: () => void;
}> = ({ anchorRef, roster, onPick, onClose }) => (
  <Popover anchorRef={anchorRef} align="right" gap={6} className="ssw-menu ssw-menu-float ssw-same-menu" role="listbox" aria-label="Effort for every agent" onClose={onClose}>
    <div className="ssw-menu-head">Effort for every agent</div>
    <div className="ssw-menu-list">
      <button type="button" role="option" aria-selected={roster.same === ''} className={`ssw-menu-row${roster.same === '' ? ' is-on' : ''}`} onClick={() => onPick(undefined)}>
        <span className="ssw-menu-row-text"><b>Default</b><span>Each CLI uses its own</span></span>
        {roster.same === '' && <Check size={13} />}
      </button>
      {roster.words.map((word) => (
        <button key={word} type="button" role="option" aria-selected={roster.same === word} className={`ssw-menu-row${roster.same === word ? ' is-on' : ''}`} onClick={() => onPick(word)}>
          <span className="ssw-menu-row-text"><b>{word}</b>{roster.clis.length > 1 && <span>{roster.takers(word).join(', ')}</span>}</span>
          {roster.same === word && <Check size={13} />}
        </button>
      ))}
    </div>
  </Popover>
);

export const SameForAll: React.FC<{
  agents: Array<BulkAgent & { live?: boolean }>;
  onCli: (cliId: string) => void;
  onEffort: (effortOf: (agent: BulkAgent) => string | undefined) => void;
}> = ({ agents, onCli, onEffort }) => {
  const roster = useRosterEffort(agents);
  const { clis, names } = roster;
  const [menu, setMenu] = useState<'cli' | 'effort' | null>(null);
  const [swap, setSwap] = useState<string | null>(null);
  const cliBtn = useRef<HTMLButtonElement>(null);
  const effortBtn = useRef<HTMLButtonElement>(null);
  const sameCli = clis.length === 1 ? clis[0] : null;
  const restarts = (id: string) => agents.filter((a) => a.live && a.agentType !== id).length;
  const pickCli = (id: string) => {
    setMenu(null);
    if (restarts(id) > 0) setSwap(id); else onCli(id);
  };
  return (
    <div className="ssw-same">
      <button ref={cliBtn} type="button" className={`ssw-btn${menu === 'cli' ? ' is-on' : ''}`} aria-expanded={menu === 'cli'} title="Set every agent's CLI at once" onClick={() => setMenu((m) => (m === 'cli' ? null : 'cli'))}>
        {sameCli ? `All ${cliDisplayName(sameCli, names)}` : 'Mixed CLIs'} <ChevronDown size={12} />
      </button>
      {menu === 'cli' && (
        <Popover anchorRef={cliBtn} gap={6} className="ssw-menu ssw-menu-float ssw-same-menu" role="listbox" aria-label="CLI for every agent" onClose={() => setMenu(null)}>
          <CliMenu selected={sameCli} title="CLI for every agent" onSelect={pickCli} onClose={() => setMenu(null)} />
        </Popover>
      )}
      <button ref={effortBtn} type="button" className={`ssw-btn${menu === 'effort' ? ' is-on' : ''}`} aria-expanded={menu === 'effort'} disabled={!roster.words.length} title={roster.words.length ? "Set every agent's effort at once" : 'These CLIs offer no effort setting'} onClick={() => setMenu((m) => (m === 'effort' ? null : 'effort'))}>
        Effort: {roster.same === null ? 'mixed' : roster.same || 'default'} <ChevronDown size={12} />
      </button>
      {menu === 'effort' && <RosterEffortMenu anchorRef={effortBtn} roster={roster} onPick={(word) => { setMenu(null); onEffort(roster.after(word)); }} onClose={() => setMenu(null)} />}
      {swap && (
        <div className="ssw-same-ask">
          <span>Restart {restarts(swap)} running {restarts(swap) === 1 ? 'agent' : 'agents'} on {cliDisplayName(swap, names)}?</span>
          <button type="button" className="ssv-press" onClick={() => { onCli(swap); setSwap(null); }}>Restart</button>
          <button type="button" className="ssv-press" onClick={() => setSwap(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
};
