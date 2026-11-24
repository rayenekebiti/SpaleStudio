import { usePairStore } from '../../../stores/pair-store';
import { useTerminalStore } from '../../../stores/terminal-store';
import { raise } from '../centre';
import { oneLine, pairCapPhrase, pairReviewRequestedPhrase, pairVerdictPhrase } from '../phrasing';
import type { SpacePair } from '../../pair/types';


interface Seen {
  sentRound: number;
  verdicts: Set<number>;
  capped: boolean;
}

const seen = new Map<string, Seen>();

function nameOf(sessionId: string): string {
  const session = useTerminalStore.getState().sessions.find((s) => s.id === sessionId);
  return session?.name || 'Agent';
}

function shapeOf(pair: SpacePair): Seen {
  let sentRound = 0;
  const verdicts = new Set<number>();
  for (const r of pair.rounds) {
    if (r.sentAt && r.n > sentRound) sentRound = r.n;
    if (r.verdict) verdicts.add(r.n);
  }
  return { sentRound, verdicts, capped: pair.status === 'capped' };
}

function look(workspaceId: string, pair: SpacePair, first: boolean): void {
  const prev = seen.get(pair.id);
  const now = shapeOf(pair);
  seen.set(pair.id, now);
  if (first || !prev) return;

  const target = { surface: 'space' as const, workspaceId };

  if (now.sentRound > prev.sentRound) {
    const round = pair.rounds.find((r) => r.n === now.sentRound);
    const phrase = pairReviewRequestedPhrase(now.sentRound, round?.fileCount ?? 0);
    raise({
      source: 'space',
      kind: phrase.kind,
      subject: `${pair.id}:round-${now.sentRound}`,
      actor: nameOf(pair.mainSessionId),
      predicate: phrase.predicate,
      body: phrase.body,
      target: { ...target, sessionId: pair.mainSessionId },
    });
  }

  for (const n of now.verdicts) {
    if (prev.verdicts.has(n)) continue;
    const round = pair.rounds.find((r) => r.n === n);
    if (!round?.verdict) continue;
    const phrase = pairVerdictPhrase(round.verdict);
    raise({
      source: 'space',
      kind: phrase.kind,
      subject: `${pair.id}:verdict-${n}`,
      actor: nameOf(pair.reviewerSessionId),
      predicate: phrase.predicate,
      body: round.verdictNote ? oneLine(round.verdictNote, 160) : undefined,
      target: { ...target, sessionId: pair.reviewerSessionId },
    });
  }

  if (now.capped && !prev.capped) {
    const phrase = pairCapPhrase();
    raise({
      source: 'space',
      kind: phrase.kind,
      subject: `${pair.id}:cap`,
      actor: nameOf(pair.mainSessionId),
      predicate: phrase.predicate,
      body: phrase.body,
      target: { ...target, sessionId: pair.mainSessionId },
    });
  }
}

export function wirePairNotifications(): () => void {
  let first = true;
  const scan = (pairs: Record<string, SpacePair | null>) => {
    for (const [workspaceId, pair] of Object.entries(pairs)) {
      if (pair) look(workspaceId, pair, first);
    }
    first = false;
  };
  scan(usePairStore.getState().pairs);
  return usePairStore.subscribe((s) => scan(s.pairs));
}
