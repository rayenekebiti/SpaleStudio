import type { DrawnPresence } from './types';
import type { PresenceTier } from './decay';
import { tierAt } from './decay';
import { isInside, normPath, parentDir, samePath } from './ingest';

export interface RowPresence {
  count: number;
  tone: string | null;
  below: boolean;
  at: number;
  focus: boolean;
  who: ReadonlyArray<{ id: string; label: string; tone: string | null }>;
}

export interface PresenceIndex {
  files: Map<string, RowPresence>;
  dirs: Map<string, RowPresence>;
}

const EMPTY_ROW: RowPresence = { count: 0, tone: null, below: false, at: 0, focus: false, who: [] };

function bump(map: Map<string, RowPresence>, key: string): RowPresence {
  let row = map.get(key);
  if (!row) { row = { count: 0, tone: null, below: false, at: 0, focus: false, who: [] }; map.set(key, row); }
  return row;
}

function name(row: RowPresence, m: DrawnPresence): void {
  if (!m.agentId || !m.label) return;
  if (row.who.some((w) => w.id === m.agentId)) return;
  (row.who as Array<{ id: string; label: string; tone: string | null }>).push({ id: m.agentId, label: m.label, tone: m.accent || null });
}

export function buildPresenceIndex(
  marks: readonly DrawnPresence[],
  coarse: ReadonlyArray<{ dir: string; at: number }> = [],
  focusAgent?: string | null,
): PresenceIndex {
  const files = new Map<string, RowPresence>();
  const dirs = new Map<string, RowPresence>();

  const owner = new Map<RowPresence, string | null>();
  const shared = new Set<RowPresence>();

  const touch = (row: RowPresence, at: number, tone: string | null, by: string | null): void => {
    if (at >= row.at) row.at = at;
    if (shared.has(row)) return;
    if (!owner.has(row)) { owner.set(row, by); row.tone = tone; return; }
    if (owner.get(row) !== by) { shared.add(row); row.tone = null; return; }
    if (tone) row.tone = tone;
  };

  const markBelow = (dir: string, at: number, tone: string | null, by: string | null, focus = false, who?: DrawnPresence): void => {
    let cur = dir;
    for (let guard = 0; guard < 64; guard++) {
      const parent = parentDir(cur);
      if (!parent || normPath(parent) === normPath(cur)) break;
      const row = bump(dirs, normPath(parent));
      row.below = true;
      if (focus) row.focus = true;
      touch(row, at, tone, by);
      if (who) name(row, who);
      cur = parent;
    }
  };

  for (const m of marks) {
    if (m.kind === 'gone') continue;
    const key = normPath(m.path);
    if (!key) continue;
    const tone = m.accent || null;
    const by = m.agentId;
    if (m.kind === 'folder') {
      const row = bump(dirs, key);
      row.below = true;
      touch(row, m.at, tone, by);
      name(row, m);
      markBelow(key, m.at, tone, by, false, m);
      continue;
    }
    const focus = !!focusAgent && m.agentId === focusAgent;
    const row = bump(files, key);
    row.count += 1;
    if (focus) row.focus = true;
    touch(row, m.at, tone, by);
    name(row, m);

    const dir = parentDir(m.path);
    if (dir) {
      const drow = bump(dirs, normPath(dir));
      drow.count += 1;
      if (focus) drow.focus = true;
      touch(drow, m.at, tone, by);
      name(drow, m);
      markBelow(dir, m.at, tone, by, focus, m);
    }
  }

  for (const c of coarse) {
    const key = normPath(c.dir);
    if (!key) continue;
    const row = bump(dirs, key);
    row.below = true;
    touch(row, c.at, null, null);
    markBelow(key, c.at, null, null);
  }

  return { files, dirs };
}

export function rowPresence(index: PresenceIndex, path: string, isDirectory: boolean): RowPresence {
  const map = isDirectory ? index.dirs : index.files;
  return map.get(normPath(path)) ?? EMPTY_ROW;
}

export function agentsUnder(
  marks: readonly DrawnPresence[],
  root: string | null,
): DrawnPresence[] {
  if (!root) return [];
  const out: DrawnPresence[] = [];
  for (const m of marks) {
    if (!m.agentId || m.kind === 'gone') continue;
    if (isInside(root, m.path) || samePath(root, m.path)) out.push(m);
  }
  out.sort((a, b) => {
    const x = a.agentId ?? '';
    const y = b.agentId ?? '';
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return out;
}

export function rowTier(row: RowPresence, now: number): PresenceTier {
  if (row.count <= 0 && !row.below) return 'gone';
  return tierAt(row.at, now);
}

export const PRESENCE_DOT_CAP = 3;

export function dotCount(count: number): number {
  return count > PRESENCE_DOT_CAP ? PRESENCE_DOT_CAP : count;
}

export function overflowCount(count: number): number {
  return count > PRESENCE_DOT_CAP ? count - PRESENCE_DOT_CAP : 0;
}
