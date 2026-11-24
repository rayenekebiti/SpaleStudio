import { create } from 'zustand';


export const SUBAGENT_EXIT_MS = 340;

export interface SubAgent {
  id: string;
  parentAgentId: string;
  label: string;
  startedAt: number;
  endedAt?: number;
}

interface SubagentStore {
  byParent: Record<string, SubAgent[]>;
  start: (parentAgentId: string, subId: string, label: string) => void;
  stop: (parentAgentId: string, subId: string) => void;
  clearForWorkspace: (parentAgentIds: string[]) => void;
}

const removals = new Map<string, ReturnType<typeof setTimeout>>();

function cancelRemoval(id: string): void {
  const t = removals.get(id);
  if (t !== undefined) {
    clearTimeout(t);
    removals.delete(id);
  }
}

function forget(byParent: Record<string, SubAgent[]>, parentAgentId: string, id: string): Record<string, SubAgent[]> {
  const list = byParent[parentAgentId];
  if (!list) return byParent;
  const next = list.filter((s) => s.id !== id);
  const out = { ...byParent };
  if (next.length === 0) delete out[parentAgentId];
  else out[parentAgentId] = next;
  return out;
}

export const useSubagentStore = create<SubagentStore>((set, get) => ({
  byParent: {},

  start: (parentAgentId, subId, label) => {
    if (!parentAgentId || !subId) return;
    const id = `${parentAgentId}:${subId}`;
    cancelRemoval(id);
    const list = get().byParent[parentAgentId] ?? [];
    if (list.some((s) => s.id === id && s.endedAt === undefined)) return;
    const sub: SubAgent = { id, parentAgentId, label: label.trim() || 'subagent', startedAt: Date.now() };
    set({ byParent: { ...get().byParent, [parentAgentId]: [...list.filter((s) => s.id !== id), sub] } });
  },

  stop: (parentAgentId, subId) => {
    const id = `${parentAgentId}:${subId}`;
    const list = get().byParent[parentAgentId];
    if (!list) return;
    const found = list.find((s) => s.id === id);
    if (!found || found.endedAt !== undefined) return;
    set({ byParent: { ...get().byParent, [parentAgentId]: list.map((s) => (s.id === id ? { ...s, endedAt: Date.now() } : s)) } });
    cancelRemoval(id);
    removals.set(id, setTimeout(() => {
      removals.delete(id);
      set({ byParent: forget(get().byParent, parentAgentId, id) });
    }, SUBAGENT_EXIT_MS));
  },

  clearForWorkspace: (parentAgentIds) => {
    const current = get().byParent;
    const next = { ...current };
    let changed = false;
    for (const parentAgentId of parentAgentIds) {
      const list = current[parentAgentId];
      if (!list) continue;
      for (const s of list) cancelRemoval(s.id);
      delete next[parentAgentId];
      changed = true;
    }
    if (changed) set({ byParent: next });
  },
}));


export const SUBAGENT_TARGET_PREFIX = 'sub:';

export function subagentTarget(sub: SubAgent): string {
  return `${SUBAGENT_TARGET_PREFIX}${sub.id}`;
}

export function isSubagentTarget(target: string): boolean {
  return target.startsWith(SUBAGENT_TARGET_PREFIX);
}

export function subagentDisplayLabel(parentLabel: string, subLabel: string): string {
  return `${parentLabel} › ${subLabel}`;
}

export interface RosterAgent { id: string; label: string }

export type OperatorAddress =
  | { kind: 'roster'; labels: string[] }
  | { kind: 'subagent'; parent: RosterAgent; sub: SubAgent };

export function resolveOperatorAddress(
  target: string,
  agents: RosterAgent[],
  byParent: Record<string, SubAgent[]>,
): OperatorAddress | null {
  if (target === '@all') {
    return agents.length > 0 ? { kind: 'roster', labels: agents.map((a) => a.label) } : null;
  }
  if (isSubagentTarget(target)) {
    const id = target.slice(SUBAGENT_TARGET_PREFIX.length);
    for (const agent of agents) {
      const sub = (byParent[agent.id] ?? []).find((x) => x.id === id && x.endedAt === undefined);
      if (sub) return { kind: 'subagent', parent: agent, sub };
    }
    return null;
  }
  const one = agents.find((a) => a.label === target);
  return one ? { kind: 'roster', labels: [one.label] } : null;
}

export function subagentRelayBody(subLabel: string, body: string): string {
  return [
    `[For your sub-agent ${subLabel}]`,
    `The operator wrote to your sub-agent ${subLabel}, not to you. Relay it as that sub-agent's next instruction.`,
    `If that sub-agent has already finished, do not spawn a replacement for it silently: handle this yourself and say that the sub-agent had already returned.`,
    '',
    body,
  ].join('\n');
}

export function subagentMentionOptions(
  agents: RosterAgent[],
  byParent: Record<string, SubAgent[]>,
): Array<{ value: string; label: string; subLabel: string; parentLabel: string; parentId: string }> {
  const out: Array<{ value: string; label: string; subLabel: string; parentLabel: string; parentId: string }> = [];
  for (const agent of agents) {
    for (const sub of byParent[agent.id] ?? []) {
      if (sub.endedAt !== undefined) continue;
      out.push({ value: subagentTarget(sub), label: subagentDisplayLabel(agent.label, sub.label), subLabel: sub.label, parentLabel: agent.label, parentId: agent.id });
    }
  }
  return out;
}

if (typeof import.meta.env !== 'undefined' && import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__spaleSubagents = {
    start: (parentAgentId: string, subId: string, label: string) => useSubagentStore.getState().start(parentAgentId, subId, label),
    stop: (parentAgentId: string, subId: string) => useSubagentStore.getState().stop(parentAgentId, subId),
    list: () => useSubagentStore.getState().byParent,
  };
}
