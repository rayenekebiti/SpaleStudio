import type { TerminalSession } from '../../shared/types';
import { RANDOM_AGENT_NAMES } from '../../shared/constants';

type Named = Pick<TerminalSession, 'id' | 'name' | 'workspaceId' | 'chatOwned'>;

const key = (name: string | undefined): string => (name ?? '').trim().toLowerCase();

export function shareWorkspace(a: Named, b: Named): boolean {
  if (a.chatOwned || b.chatOwned) return false;
  return !a.workspaceId || !b.workspaceId || a.workspaceId === b.workspaceId;
}

export function terminalNamedLike(sessions: readonly Named[], session: Named, name: string): Named | undefined {
  const wanted = key(name);
  if (!wanted) return undefined;
  return sessions.find(s => s.id !== session.id && key(s.name) === wanted && shareWorkspace(s, session));
}

export function freeTerminalName(sessions: readonly Named[], session: Named, wanted: string, reserved: ReadonlySet<string> = new Set()): string {
  const used = new Set(reserved);
  for (const s of sessions) if (s.id !== session.id && shareWorkspace(s, session) && key(s.name)) used.add(key(s.name));
  const trimmed = wanted.trim();
  if (!used.has(key(trimmed))) return trimmed;
  const pool = RANDOM_AGENT_NAMES.findIndex(n => n.toLowerCase() === key(trimmed));
  if (pool >= 0) {
    const everywhere = new Set(sessions.filter(s => s.id !== session.id).map(s => key(s.name)));
    for (const avoid of [everywhere, new Set<string>()]) {
      for (let step = 1; step < RANDOM_AGENT_NAMES.length; step++) {
        const candidate = RANDOM_AGENT_NAMES[(pool + step) % RANDOM_AGENT_NAMES.length];
        if (!used.has(candidate.toLowerCase()) && !avoid.has(candidate.toLowerCase())) return candidate;
      }
    }
  }
  const base = trimmed.replace(/\s+\d+$/, '') || 'Terminal';
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!used.has(key(candidate))) return candidate;
  }
}

export function uniqueTerminalNames(sessions: readonly Named[], previous: readonly Named[] = []): Map<string, string> {
  const before = new Map(previous.map(s => [s.id, key(s.name)]));
  const order = [...sessions].sort((a, b) => Number(before.get(b.id) === key(b.name)) - Number(before.get(a.id) === key(a.name)));
  const settled: Named[] = [];
  const renames = new Map<string, string>();
  for (const session of order) {
    if (!key(session.name) || session.chatOwned || !terminalNamedLike(settled, session, session.name ?? '')) {
      settled.push(session);
      continue;
    }
    const name = freeTerminalName(sessions.filter(s => s.id !== session.id).map(s => {
      const renamed = renames.get(s.id);
      return renamed ? { ...s, name: renamed } : s;
    }), session, session.name ?? '');
    renames.set(session.id, name);
    settled.push({ ...session, name });
  }
  return renames;
}
