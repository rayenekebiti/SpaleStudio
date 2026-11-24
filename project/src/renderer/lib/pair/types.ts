export type PairStatus =
  | 'idle'
  | 'working'
  | 'awaiting-review'
  | 'reviewing'
  | 'changes-requested'
  | 'approved'
  | 'paused'
  | 'capped';

export type PairVerdict = 'approve' | 'changes';

export type PairReadySource = 'hook' | 'heuristic' | 'script';

export type PairDelivery = 'bus' | 'paste';

export interface PairRound {
  n: number;
  openedAt: number;
  readyAt?: number;
  readySource?: PairReadySource;
  sentAt?: number;
  deliveredVia?: PairDelivery;
  files: string[];
  changeWords?: string[];
  fileCount: number;
  patchPath: string | null;
  patchTruncated?: boolean;
  summary?: string;
  verdict?: PairVerdict;
  verdictNote?: string;
  verdictAt?: number;
  relayedAt: number | null;
  noVerdict?: boolean;
}

export interface SpacePair {
  id: string;
  workspaceId: string;
  mainSessionId: string;
  reviewerSessionId: string;
  cwd: string;
  baseOid: string | null;
  status: PairStatus;
  round: number;
  maxRounds: number;
  rounds: PairRound[];
}


export const PAIR_MAX_ROUNDS = 3;
export const PAIR_MAX_FILES = 40;
export const PAIR_MAX_PATCH_BYTES = 200 * 1024;
export const PAIR_MAX_MESSAGE = 4000;
export const PAIR_MAX_SUMMARY = 400;
export const PAIR_MAX_NOTE = 1200;
export const PAIR_MAX_AGENT_FILE_BYTES = 64 * 1024;
export const PAIR_MIN_RELAY_GAP_MS = 30_000;
export const PAIR_SETTLE_MS = 4000;

export function newPairId(): string {
  return `pair-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
