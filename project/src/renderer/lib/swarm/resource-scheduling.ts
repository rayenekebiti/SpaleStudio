import type { CliPreparationProgress } from '../../../shared/types';

export interface YieldCheckpoint {
  nonce: string;
  sessionId: string;
  messageId: string;
  at: number;
  body: string;
}

export function canRetireCheckpoint(input: {
  checkpoint?: YieldCheckpoint;
  nonce?: string;
  sessionId?: string;
  turnStoppedAt?: number;
  lastInteractionAt?: number;
  focused: boolean;
  promptOpen: boolean;
  cancelled: boolean;
  persisted: boolean;
}): boolean {
  const c = input.checkpoint;
  return !!c && !!input.nonce && c.nonce === input.nonce && c.sessionId === input.sessionId
    && (input.turnStoppedAt ?? 0) >= c.at
    && (input.lastInteractionAt ?? 0) <= c.at
    && !input.focused && !input.promptOpen && !input.cancelled && input.persisted;
}

export function parseYieldBody(body: string): { nonce: string; checkpoint: string; at: number } | null {
  try {
    const value = JSON.parse(body) as { nonce?: unknown; checkpoint?: unknown; at?: unknown };
    if (typeof value.nonce !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(value.nonce)
      || typeof value.checkpoint !== 'string' || !value.checkpoint.trim() || typeof value.at !== 'number' || !Number.isFinite(value.at) || value.at<=0) return null;
    return { nonce: value.nonce, checkpoint: value.checkpoint,at:value.at };
  } catch { return null; }
}

export function initialWorkers<A extends { id: string; role: string }>(agents: A[]): string[] {
  if (agents.some(a => a.role === 'coordinator')) return agents.filter(a => a.role === 'coordinator').map(a => a.id);
  if (agents.length === 2 && agents.some(a => a.role === 'builder') && agents.some(a => a.role === 'reviewer')) return agents.filter(a => a.role === 'builder').map(a => a.id);
  return agents.map(a => a.id);
}

export function cliPreparationActivity(progress: CliPreparationProgress): string {
  const name = progress.agent === 'codex' ? 'Codex' : progress.agent;
  if (progress.state === 'checking') return `Checking ${name}...`;
  if (progress.state !== 'updating') return progress.message || `Preparing ${name}...`;
  const percent = progress.progress !== null && Number.isFinite(progress.progress)
    ? Math.round(Math.max(0, Math.min(100, progress.progress))) : null;
  const detail = progress.message ? `: ${progress.message}` : '';
  const amount = percent === null ? '' : progress.progressKind === 'bytes'
    ? ` (download ${percent}%)` : ` (update steps ${percent}%)`;
  return `Updating ${name}${detail}${amount}`;
}
