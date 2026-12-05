import React, { useEffect, useMemo } from 'react';
import type { SwarmAgent } from '../../lib/swarm/types';
import { LIMIT_CLIS, limitEntries } from '../../lib/swarm/limit-entries';
import { chosenAccount, useCliAccountsStore } from '../../stores/cli-accounts-store';
import { AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { AccountChip } from '../chat/AccountChip';
import { UsageLimitsChip } from '../chat/UsageLimits';
import { compactCount, shownAgentStatus, sumUsage, swarmSpeed, swarmUsageTitle, usageSides } from './swarm-ui';


export const SwarmTokens: React.FC<{ agents: readonly SwarmAgent[] }> = ({ agents }) => {
  const spent = useMemo(() => {
    const usage = sumUsage(agents.map((a) => a.usage));
    return { usage, sides: usageSides(usage), speed: swarmSpeed(agents.map((a) => a.usage)) };
  }, [agents]);
  if (spent.usage.fresh <= 0) return null;
  return (
    <span className="ssv-tokens" title={swarmUsageTitle(agents, spent.speed)}>
      <b>{compactCount(spent.sides.input)}</b> in · <b>{compactCount(spent.sides.output)}</b> out{spent.speed !== null && <> · <b>{spent.speed}</b> tok/s</>}
    </span>
  );
};

export const SwarmPlanLimits: React.FC<{ agents: readonly SwarmAgent[] }> = ({ agents }) => {
  const accounts = useCliAccountsStore();
  const load = accounts.load;
  const readable = agents.some((a) => LIMIT_CLIS.has(a.agentType));
  useEffect(() => { if (readable) void load().catch(() => {}); }, [readable, load]);
  const entries = useMemo(() => limitEntries(
    agents.map((a) => {
      const status: string = shownAgentStatus(a);
      return { id: a.id, label: a.label, agentType: a.agentType, busy: status === 'running' || status === 'spawning', model: a.usage?.model ?? a.model };
    }),
    (agent) => chosenAccount(accounts, agent.agentType, `swarm:${agent.id}`),
  ), [agents, accounts]);
  if (!entries.length) return null;
  return <>
    <span className="ssv-divider" />
    <span className="ssv-limits" role="group" aria-label="Plan limits by CLI">
      {entries.map((entry, index) => {
        const name = AGENT_CLI_BY_ID[entry.cli]?.name ?? entry.cli;
        if (entry.account === null) {
          const what = `${name}${entry.models.length ? ` (${entry.models.join(', ')})` : ''}: no plan limit can be read from this CLI. Used by ${entry.agents.join(', ')}.`;
          return <span key={entry.key} className="ssv-limit ssv-limit--none" role="img" aria-label={what} title={what}><OpenMark kind={openMarkKind(entry.cli)} size={13} /></span>;
        }
        const lastOfCli = !entries.some((other, at) => at > index && other.cli === entry.cli);
        return <span key={entry.key} className="ssv-limit">
          <UsageLimitsChip cli={entry.cli} account={entry.account} busy={entry.busy} usedBy={entry.agents} compact mark live />
          {lastOfCli && <AccountChip cli={entry.cli} iconOnly />}
        </span>;
      })}
    </span>
  </>;
};
