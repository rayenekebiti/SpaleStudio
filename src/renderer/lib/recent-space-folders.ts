// Folders the user recently started a Space or Swarm in from the Space wizard, newest first.
const KEY = 'spale.recent-space-folders';
const KEPT = 8;
export const RECENT_SPACE_FOLDERS_SHOWN = 6;

const keyOf = (path: string): string => path.trim().replace(/[\\/]+$/, '').toLowerCase();

export function recentSpaceFolders(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    const seen = new Set<string>();
    return saved.filter((path): path is string => {
      if (typeof path !== 'string' || !path.trim() || seen.has(keyOf(path))) return false;
      seen.add(keyOf(path));
      return true;
    }).slice(0, KEPT);
  } catch { return []; }
}

export function rememberSpaceFolder(folder: string): void {
  const path = folder.trim();
  if (!path) return;
  const key = keyOf(path);
  const next = [path, ...recentSpaceFolders().filter((saved) => keyOf(saved) !== key)].slice(0, KEPT);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { }
}

export async function recentSpaceFolderChoices(current: string, most = RECENT_SPACE_FOLDERS_SHOWN): Promise<string[]> {
  const here = keyOf(current);
  const candidates = recentSpaceFolders().filter((path) => keyOf(path) !== here);
  const present = await Promise.all(candidates.map(async (path) => {
    try {
      const stat = await window.spalestudio.fsStat?.(path);
      return !stat || (stat.exists && stat.isDirectory);
    } catch { return true; }
  }));
  return candidates.filter((_, index) => present[index]).slice(0, most);
}
