export const LIMIT_CLIS: ReadonlySet<string> = new Set(['claude', 'codex']);

export interface LimitAgent {
  id: string;
  label: string;
  agentType: string;
  busy: boolean;
  model?: string;
}

export interface LimitEntry {
  key: string;
  cli: string;
  account: string | null;
  agents: string[];
  busy: boolean;
  models: string[];
}

export function limitEntries(agents: readonly LimitAgent[], accountOf: (agent: LimitAgent) => string): LimitEntry[] {
  const entries = new Map<string, LimitEntry>();
  for (const agent of agents) {
    const readable = LIMIT_CLIS.has(agent.agentType);
    const account = readable ? accountOf(agent) : null;
    const key = account === null ? agent.agentType : `${agent.agentType}:${account}`;
    let entry = entries.get(key);
    if (!entry) { entry = { key, cli: agent.agentType, account, agents: [], busy: false, models: [] }; entries.set(key, entry); }
    entry.agents.push(agent.label);
    if (agent.busy) entry.busy = true;
    if (agent.model && !entry.models.includes(agent.model)) entry.models.push(agent.model);
  }
  return [...entries.values()];
}
