export interface EmptySweepInput {
  saved: readonly { id: string; lastOpened: string }[];
  windows: ReadonlyMap<string, number>;
  currentWorkspaceId: string | null;
  liveTerminals: number;
  entries: readonly { workspaceId?: string; contents: readonly string[] }[];
  swarmWorkspaceIds: ReadonlySet<string>;
  now: number;
  youngMs?: number;
}

export interface EmptySweepVerdict {
  remove: string[];
  young: boolean;
}

export function isEmptyGrid(
  state: { terminalConfigs?: readonly unknown[]; terminalSessionIds?: readonly unknown[] },
): boolean {
  const { terminalConfigs: configs, terminalSessionIds: ids } = state;
  if (configs === undefined && ids === undefined) return false;
  return (configs?.length ?? 0) === 0 && (ids?.length ?? 0) === 0;
}

export function emptyWorkspaces(input: EmptySweepInput): EmptySweepVerdict {
  const youngMs = input.youngMs ?? 0;
  const remove: string[] = [];
  let young = false;
  for (const w of input.saved) {
    if (input.windows.get(w.id) !== 0) continue;
    if (input.swarmWorkspaceIds.has(w.id)) continue;
    if (input.entries.some((e) => e.workspaceId === w.id && e.contents.some((k) => k !== 'terminals'))) continue;
    if (w.id === input.currentWorkspaceId && input.liveTerminals > 0) continue;
    if (youngMs > 0) {
      const opened = Date.parse(w.lastOpened);
      if (Number.isFinite(opened) && input.now - opened < youngMs) { young = true; continue; }
    }
    remove.push(w.id);
  }
  return { remove, young };
}

export function inactiveEmptyWorkspaceIds(input: {
  projectId: string;
  currentWorkspaceId: string | null;
  entries: readonly { workspaceId?: string; swarmWorkspaceId?: string; contents: readonly string[] }[];
  workspaceProjects: ReadonlyMap<string, string | null | undefined>;
  liveWorkspaceIds: ReadonlySet<string>;
}): string[] {
  const ids = new Set(input.entries.flatMap(row => row.workspaceId ? [row.workspaceId] : []));
  return [...ids].filter(id => {
    if (id === input.currentWorkspaceId || !input.workspaceProjects.has(id) || input.liveWorkspaceIds.has(id)) return false;
    const owner = input.workspaceProjects.get(id);
    if (owner && owner !== input.projectId) return false;
    const rows = input.entries.filter(row => row.workspaceId === id);
    return rows.some(row => row.contents.includes('terminals'))
      && rows.every(row => !row.swarmWorkspaceId && row.contents.every(kind => kind === 'terminals'));
  });
}
