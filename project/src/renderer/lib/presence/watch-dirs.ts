const SKIP = new Set(['.git', '.spalecontest', '.spalecontestmemory', '.opencode', '.claude', '.agents',
  'node_modules', 'target', 'dist', 'build', 'out', '.venv', 'venv', '__pycache__', '.cache', '.next', 'coverage']);
export const PRESENCE_WATCH_DIR_CAP = 1024;
interface DirectoryEntry { path: string; name: string; isDirectory: boolean }

export async function presenceWatchDirs(
  root: string, read: (path: string) => Promise<readonly DirectoryEntry[]>,
  cap = PRESENCE_WATCH_DIR_CAP,
): Promise<string[]> {
  const dirs = [root];
  const seen = new Set([root.replace(/\\/g, '/').toLowerCase()]);
  let at = 0;
  while (at < dirs.length && dirs.length < cap) {
    const batch = dirs.slice(at, at + 8);
    at += batch.length;
    const entries = await Promise.allSettled(batch.map(read));
    for (const result of entries) {
      if (result.status !== 'fulfilled') continue;
      for (const entry of result.value) {
        if (!entry.isDirectory || SKIP.has(entry.name.toLowerCase())) continue;
        const key = entry.path.replace(/\\/g, '/').toLowerCase();
        const parent = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        if (!key.startsWith(parent + '/') || seen.has(key)) continue;
        seen.add(key);
        dirs.push(entry.path);
        if (dirs.length >= cap) return dirs;
      }
    }
  }
  return dirs;
}
