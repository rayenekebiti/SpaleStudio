import { idlePatternFor, looksBusy, permissionPatternFor, stripAnsi } from '../../../shared/agent-clis';
import { PAIR_SETTLE_MS } from './types';


export const TURN_END_QUIET_MS = 2500;
export const TURN_END_BIG_CHUNK_BYTES = 10;
export const TURN_END_MIN_BIG_CHUNKS = 3;
export const TURN_END_TAIL_BYTES = 2000;

export interface TurnEndSample {
  cliId?: string | null;
  bigChunks: number;
  recent: string;
  claudeHooksActive: boolean;
}

export function heuristicTurnEnd(s: TurnEndSample): boolean {
  if (s.bigChunks < TURN_END_MIN_BIG_CHUNKS) return false;
  if (permissionPatternFor(s.cliId ?? undefined).test(s.recent)) return false;
  if (s.cliId === 'codex') {
    const prompt = [...s.recent.matchAll(/^[ \t]*[>\u276f\u203a][ \t]*\r?$/gm)].at(-1)?.index ?? -1;
    if (prompt < 0) return false;
    for (const waiting of s.recent.matchAll(/(?:Skip until (?:the )?next version|Starting MCP servers\s*\(\d+\/\d+\))/gi)) {
      if (waiting.index > prompt) return false;
    }
  }
  if (!idlePatternFor(s.cliId ?? undefined).test(s.recent)) return false;
  if (looksBusy(s.cliId ?? undefined, s.recent)) return false;
  if (s.cliId === 'claude' && s.claudeHooksActive) return false;
  return true;
}

export interface TurnEndTracker {
  feed(data: string): boolean;
  sample(cliId: string | undefined | null, claudeHooksActive: boolean): TurnEndSample;
  reset(): void;
}

export function createTurnEndTracker(): TurnEndTracker {
  let bigChunks = 0;
  let recent = '';
  return {
    feed(data: string): boolean {
      if (data.length <= 2) return false;
      if (stripAnsi(data).trim().length > TURN_END_BIG_CHUNK_BYTES) bigChunks += 1;
      recent = (recent + stripAnsi(data)).slice(-TURN_END_TAIL_BYTES);
      return true;
    },
    sample: (cliId, claudeHooksActive) => ({ cliId, bigChunks, recent, claudeHooksActive }),
    reset: () => { bigChunks = 0; recent = ''; },
  };
}


export interface ReadinessState {
  stoppedAt: number | null;
  source: 'hook' | 'heuristic' | null;
}

export const IDLE_READINESS: ReadinessState = { stoppedAt: null, source: null };

export function foldHookEvent(state: ReadinessState, hookEventName: string, at: number): ReadinessState {
  switch (hookEventName) {
    case 'Stop':
      return { stoppedAt: at, source: 'hook' };
    case 'UserPromptSubmit':
    case 'SessionStart':
    case 'SessionEnd':
      return IDLE_READINESS;
    default:
      return state;
  }
}

export function foldHeuristicStop(state: ReadinessState, at: number): ReadinessState {
  if (state.stoppedAt !== null && state.source === 'hook') return state;
  return { stoppedAt: at, source: 'heuristic' };
}

export function settleElapsed(state: ReadinessState, now: number, settleMs: number = PAIR_SETTLE_MS): boolean {
  return state.stoppedAt !== null && now - state.stoppedAt >= settleMs;
}


export interface DiffFileLike {
  path: string;
  status?: string;
  changeType?: string;
}

export function diffSignature(files: DiffFileLike[]): string {
  return files
    .map((f) => `${f.path} ${f.changeType ?? f.status ?? ''}`)
    .sort()
    .join('\n');
}

export function isFreshDiff(signature: string, previousSignature: string | null): boolean {
  return signature !== '' && signature !== previousSignature;
}


export function canOpenRound(roundsOpened: number, maxRounds: number): boolean {
  return roundsOpened + 1 <= maxRounds;
}
