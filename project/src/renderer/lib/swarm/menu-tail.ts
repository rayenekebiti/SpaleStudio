import { stripAnsi } from '../../../shared/agent-clis';

export const MENU_TAIL_MAX = 2000;

export function isTurnBoundary(hookEventName: string): boolean {
  return hookEventName === 'Stop' || hookEventName === 'UserPromptSubmit'
    || hookEventName === 'SessionStart' || hookEventName === 'SessionEnd';
}

export interface MenuTailKeeper {
  feed(sessionId: string, data: string): void;
  tail(sessionId: string): string | undefined;
  retire(sessionId: string): void;
  prune(keep: ReadonlySet<string>): void;
  size(): number;
  witnessed(sessionId: string): boolean;
}

export function createMenuTailKeeper(): MenuTailKeeper {
  const tails = new Map<string, string>();
  const seen = new Set<string>();
  return {
    feed(sessionId: string, data: string): void {
      if (data.length <= 2) return;
      seen.add(sessionId);
      tails.set(sessionId, ((tails.get(sessionId) ?? '') + stripAnsi(data)).slice(-MENU_TAIL_MAX));
    },
    tail: (sessionId) => tails.get(sessionId),
    retire: (sessionId) => { tails.delete(sessionId); },
    prune(keep: ReadonlySet<string>): void {
      for (const id of Array.from(tails.keys())) if (!keep.has(id)) tails.delete(id);
      for (const id of Array.from(seen)) if (!keep.has(id)) seen.delete(id);
    },
    size: () => tails.size,
    witnessed: (sessionId) => seen.has(sessionId),
  };
}
