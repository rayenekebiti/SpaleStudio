import type { SystemMemory } from '../../../shared/types';

export const AGENT_COMMIT_MB: Readonly<Record<string, number>> = { claude: 1024, codex: 1280 };
export const DEFAULT_AGENT_COMMIT_MB = 1024;

export const HEADROOM_MB = 1536;

export const STARVED_MB = 512;

export function teamCommitMb(agentTypes: readonly string[]): number {
  return agentTypes.reduce((sum, t) => sum + (AGENT_COMMIT_MB[t] ?? DEFAULT_AGENT_COMMIT_MB), 0);
}

const gb = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;
const agents = (n: number): string => (n === 1 ? '1 agent' : `${n} agents`);

export type MemoryVerdict = { kind: 'refuse' | 'warn'; text: string } | null;

export function memoryVerdict(mem: SystemMemory | null | undefined, agentTypes: readonly string[]): MemoryVerdict {
  if (!mem || agentTypes.length === 0) return null;
  const avail = Number(mem.commitAvailMb);
  const limit = Number(mem.commitLimitMb);
  if (!Number.isFinite(avail) || !Number.isFinite(limit) || limit <= 0) return null;
  const need = teamCommitMb(agentTypes);
  const n = agentTypes.length;
  if (avail < need) {
    return {
      kind: 'refuse',
      text: `Not enough memory to start ${agents(n)}: they need about ${gb(need)} and Windows can commit only ${gb(Math.max(0, avail))} more (the limit, RAM plus paging file, is ${gb(limit)}). Close programs you are not using, then launch again.`,
    };
  }
  if (avail < need + HEADROOM_MB) {
    return {
      kind: 'warn',
      text: `Memory is tight: ${agents(n)} need about ${gb(need)} and Windows can commit ${gb(avail)} more. Close what you can first, or press Launch again to go ahead.`,
    };
  }
  return null;
}

export function memoryHint(mem: SystemMemory | null | undefined): string | null {
  if (!mem) return null;
  const avail = Number(mem.commitAvailMb);
  const limit = Number(mem.commitLimitMb);
  if (!Number.isFinite(avail) || !Number.isFinite(limit) || limit <= 0 || avail >= STARVED_MB) return null;
  return `The PC is out of memory to commit (${gb(Math.max(0, avail))} of ${gb(limit)} left, RAM plus paging file): a new process cannot start until something closes.`;
}

export async function readSystemMemory(): Promise<SystemMemory | null> {
  try {
    const api = (globalThis as { window?: { spalestudio?: { systemMemory?: () => Promise<SystemMemory | null> } } }).window?.spalestudio;
    const mem = await api?.systemMemory?.();
    if (!mem || typeof mem !== 'object') return null;
    return mem;
  } catch {
    return null;
  }
}

export async function withMemoryHint<T extends { kind: string; reason?: string }>(outcome: T): Promise<T> {
  if (outcome.kind !== 'failed') return outcome;
  const hint = memoryHint(await readSystemMemory());
  if (!hint) return outcome;
  return { ...outcome, reason: `${outcome.reason ?? 'Launch failed'} — ${hint}` };
}
