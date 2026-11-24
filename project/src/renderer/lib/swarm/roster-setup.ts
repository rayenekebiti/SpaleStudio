export interface AgentEngine { agentType: string; model?: string; effort?: string }

const word = (value?: string) => (value ?? '').trim();

export function engineOf(agent: AgentEngine): AgentEngine {
  return { agentType: agent.agentType, model: word(agent.model) || undefined, effort: word(agent.effort) || undefined };
}

export function sameEngine(a: AgentEngine, b: AgentEngine): boolean {
  return a.agentType === b.agentType && word(a.model) === word(b.model) && word(a.effort) === word(b.effort);
}

export function commonEngine(agents: readonly AgentEngine[], fallbackCli = 'claude'): { engine: AgentEngine; count: number } {
  let best: AgentEngine | null = null;
  let count = 0;
  for (const agent of agents) {
    const alike = agents.filter((other) => sameEngine(agent, other)).length;
    if (alike > count) { count = alike; best = agent; }
  }
  return { engine: best ? engineOf(best) : { agentType: fallbackCli }, count };
}

export function engineLine(engine: AgentEngine, cliName: string): string {
  return [cliName, word(engine.model), word(engine.effort)].filter(Boolean).join(' · ');
}
