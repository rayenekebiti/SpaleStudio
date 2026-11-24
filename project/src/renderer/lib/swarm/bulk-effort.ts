import type { AgentCliCapabilities } from '../../../shared/types';

export interface BulkAgent { agentType: string; model?: string; effort?: string }
type CapsOf = (cliId: string) => AgentCliCapabilities | undefined;

export function effortWordsFor(caps: AgentCliCapabilities | undefined, model?: string): string[] {
  const cap = caps?.effort;
  if (!cap) return [];
  const chosen = (model ?? '').trim();
  if (cap.via === 'env-config' && !chosen) return [];
  const words = (chosen ? cap.perModel?.[chosen] : undefined) ?? [...cap.choices, ...cap.suggestions];
  return [...new Set(words.map((word) => word.trim()).filter(Boolean))];
}

export function rosterEffortWords(agents: BulkAgent[], capsOf: CapsOf): string[] {
  return [...new Set(agents.flatMap((a) => effortWordsFor(capsOf(a.agentType), a.model)))];
}

export function effortAfterBulk(agent: BulkAgent, word: string | undefined, capsOf: CapsOf): string | undefined {
  if (word === undefined) return undefined;
  return effortWordsFor(capsOf(agent.agentType), agent.model).includes(word) ? word : agent.effort;
}
