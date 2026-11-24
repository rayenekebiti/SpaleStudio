export const SWARM_SNAPSHOT_KEY = 'spale.swarm-snapshot';

export function snapshotKeyFor(projectId: string | null): string {
  return projectId ? `${SWARM_SNAPSHOT_KEY}:${projectId}` : SWARM_SNAPSHOT_KEY;
}

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function isUnder(path: string | undefined | null, folder: string | null | undefined): boolean {
  if (!path || !folder) return false;
  const a = norm(path);
  const b = norm(folder);
  return a === b || a.startsWith(`${b}/`);
}

export interface Scoped { projectId?: string | null; rootPath?: string }

export function claimLegacy<T extends Scoped>(
  legacy: Record<string, T>,
  projectId: string,
  projectDir: string | null,
): { claimed: Record<string, T>; rest: Record<string, T> } {
  const claimed: Record<string, T> = {};
  const rest: Record<string, T> = {};
  for (const [id, r] of Object.entries(legacy)) {
    const mine = r.projectId === projectId || (r.projectId == null && isUnder(r.rootPath, projectDir));
    if (mine) claimed[id] = { ...r, projectId };
    else rest[id] = r;
  }
  return { claimed, rest };
}

export function projectDirOf(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const i = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return i > 0 ? filePath.slice(0, i) : null;
}
