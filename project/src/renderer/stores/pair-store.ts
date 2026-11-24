import { create } from 'zustand';
import type { PairRound, SpacePair } from '../lib/pair/types';
import { PAIR_MAX_ROUNDS } from '../lib/pair/types';
import { deferPairChange } from '../lib/pair/interjection-owner';

const STATE_KEY_PREFIX = 'spale.pair.';

const STATUSES: SpacePair['status'][] = [
  'idle', 'working', 'awaiting-review', 'reviewing', 'changes-requested', 'approved', 'paused', 'capped',
];

const readySourceOf = (v: unknown): PairRound['readySource'] =>
  (v === 'hook' ? 'hook' : v === 'heuristic' ? 'heuristic' : v === 'script' ? 'script' : undefined);
const deliveryOf = (v: unknown): PairRound['deliveredVia'] =>
  (v === 'bus' ? 'bus' : v === 'paste' ? 'paste' : undefined);
const verdictOf = (v: unknown): PairRound['verdict'] =>
  (v === 'approve' ? 'approve' : v === 'changes' ? 'changes' : undefined);

export function normalizePair(raw: unknown, workspaceId: string): SpacePair | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.mainSessionId !== 'string' || typeof r.reviewerSessionId !== 'string') return null;
  if (typeof r.cwd !== 'string' || !r.cwd) return null;
  const rounds: PairRound[] = Array.isArray(r.rounds)
    ? (r.rounds as unknown[])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({
        n: Number(x.n) || 0,
        openedAt: Number(x.openedAt) || 0,
        readyAt: typeof x.readyAt === 'number' ? x.readyAt : undefined,
        readySource: readySourceOf(x.readySource),
        sentAt: typeof x.sentAt === 'number' ? x.sentAt : undefined,
        deliveredVia: deliveryOf(x.deliveredVia),
        files: Array.isArray(x.files) ? (x.files as unknown[]).filter((f): f is string => typeof f === 'string').slice(0, 40) : [],
        changeWords: Array.isArray(x.changeWords)
          ? (x.changeWords as unknown[]).filter((w): w is string => typeof w === 'string').slice(0, 40)
          : undefined,
        fileCount: Number(x.fileCount) || 0,
        patchPath: typeof x.patchPath === 'string' ? x.patchPath : null,
        patchTruncated: x.patchTruncated === true ? true : undefined,
        summary: typeof x.summary === 'string' && x.summary ? x.summary.slice(0, 400) : undefined,
        verdict: verdictOf(x.verdict),
        verdictNote: typeof x.verdictNote === 'string' && x.verdictNote ? x.verdictNote.slice(0, 1200) : undefined,
        verdictAt: typeof x.verdictAt === 'number' ? x.verdictAt : undefined,
        relayedAt: typeof x.relayedAt === 'number' ? x.relayedAt : null,
        noVerdict: x.noVerdict === true ? true : undefined,
      }))
      .filter((x) => x.n >= 1)
      .slice(0, PAIR_MAX_ROUNDS)
    : [];
  return {
    id: r.id,
    workspaceId,
    mainSessionId: r.mainSessionId,
    reviewerSessionId: r.reviewerSessionId,
    cwd: r.cwd,
    baseOid: typeof r.baseOid === 'string' ? r.baseOid : null,
    status: STATUSES.includes(r.status as SpacePair['status']) ? (r.status as SpacePair['status']) : 'idle',
    round: Number.isInteger(r.round) && (r.round as number) >= 0 ? (r.round as number) : rounds.length,
    maxRounds: Number.isInteger(r.maxRounds) && (r.maxRounds as number) >= 1 ? (r.maxRounds as number) : PAIR_MAX_ROUNDS,
    rounds,
  };
}

function readPair(workspaceId: string): SpacePair | null {
  try {
    const raw = localStorage.getItem(STATE_KEY_PREFIX + workspaceId);
    return raw ? normalizePair(JSON.parse(raw), workspaceId) : null;
  } catch {
    return null;
  }
}

function writePair(workspaceId: string, pair: SpacePair | null): void {
  try {
    if (pair === null) localStorage.removeItem(STATE_KEY_PREFIX + workspaceId);
    else localStorage.setItem(STATE_KEY_PREFIX + workspaceId, JSON.stringify(pair));
  } catch { }
}

interface PairStoreState {
  pairs: Record<string, SpacePair | null>;

  loadWorkspace: (workspaceId: string) => SpacePair | null;
  setPair: (pair: SpacePair) => void;
  clearPair: (workspaceId: string) => void;
  patchPair: (workspaceId: string, patch: Partial<SpacePair>) => void;
  upsertRound: (workspaceId: string, round: PairRound) => void;
  patchRound: (workspaceId: string, n: number, patch: Partial<PairRound>) => void;
}

export const usePairStore = create<PairStoreState>((set, get) => {
  const apply = (workspaceId: string, fn: (pair: SpacePair) => SpacePair) => {
    if (deferPairChange(workspaceId, () => apply(workspaceId, fn))) return;
    const { pairs } = get();
    const prev = pairs[workspaceId] ?? readPair(workspaceId);
    if (!prev) return;
    const next = fn(prev);
    writePair(workspaceId, next);
    set({ pairs: { ...pairs, [workspaceId]: next } });
  };

  return {
    pairs: {},

    loadWorkspace: (workspaceId) => {
      const { pairs } = get();
      if (workspaceId in pairs) return pairs[workspaceId];
      const pair = readPair(workspaceId);
      set({ pairs: { ...pairs, [workspaceId]: pair } });
      return pair;
    },
    setPair: (pair) => {
      if (deferPairChange(pair.workspaceId, () => get().setPair(pair))) return;
      writePair(pair.workspaceId, pair);
      set((s) => ({ pairs: { ...s.pairs, [pair.workspaceId]: pair } }));
    },
    clearPair: (workspaceId) => {
      if (deferPairChange(workspaceId, () => get().clearPair(workspaceId))) return;
      writePair(workspaceId, null);
      set((s) => ({ pairs: { ...s.pairs, [workspaceId]: null } }));
    },
    patchPair: (workspaceId, patch) => apply(workspaceId, (p) => ({ ...p, ...patch })),
    upsertRound: (workspaceId, round) => apply(workspaceId, (p) => ({
      ...p,
      round: Math.max(p.round, round.n),
      rounds: p.rounds.some((r) => r.n === round.n)
        ? p.rounds.map((r) => (r.n === round.n ? round : r))
        : [...p.rounds, round],
    })),
    patchRound: (workspaceId, n, patch) => apply(workspaceId, (p) => ({
      ...p,
      rounds: p.rounds.map((r) => (r.n === n ? { ...r, ...patch } : r)),
    })),
  };
});
