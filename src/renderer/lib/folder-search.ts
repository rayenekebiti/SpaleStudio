import { listFoldersIn } from './folder-probe';

export interface FolderHit {
  name: string;
  path: string;
  depth: number;
}

export type ListFolders = (dir: string) => Promise<Array<{ name: string; path: string }> | null>;

export type SearchStop = 'done' | 'cap' | 'time' | 'cancelled';

export interface SearchLimits {
  depth: number;
  cap: number;
  budgetMs: number;
}

export const HERE_LIMITS: SearchLimits = { depth: 4, cap: 200, budgetMs: 2000 };

export const COMPUTER_LIMITS: SearchLimits = { depth: 3, cap: 200, budgetMs: 2000 };

export const SKIPPED_FOLDERS = [
  'node_modules', '.git', '.svn', '.hg',
  'AppData', 'Application Data', 'Windows', 'WinSxS',
  'Program Files', 'Program Files (x86)', 'ProgramData',
  '$Recycle.Bin', 'System Volume Information',
  'Local Settings', 'Temporary Internet Files',
];

const SKIP_KEYS = new Set(SKIPPED_FOLDERS.map((n) => n.toLowerCase()));

export function shouldEnterFolder(name: string, query: string): boolean {
  const lower = name.toLowerCase();
  if (SKIP_KEYS.has(lower)) return false;
  if (name.startsWith('.') && !query.trim().startsWith('.')) return false;
  return true;
}

export function matchesQuery(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return name.toLowerCase().includes(q);
}

export function sortHits(hits: FolderHit[]): FolderHit[] {
  return hits.slice().sort((a, b) =>
    a.depth - b.depth || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.path.localeCompare(b.path));
}

export interface SearchOptions {
  roots: string[];
  query: string;
  limits?: SearchLimits;
  list?: ListFolders;
  now?: () => number;
  onHit?: (hit: FolderHit) => void;
  cancelled?: () => boolean;
}

export interface SearchResult {
  hits: FolderHit[];
  stop: SearchStop;
  scanned: number;
}

export async function searchFolders(opts: SearchOptions): Promise<SearchResult> {
  const {
    roots, query,
    limits = HERE_LIMITS,
    list = listFoldersIn,
    now = () => Date.now(),
    onHit,
    cancelled,
  } = opts;

  const hits: FolderHit[] = [];
  const seen = new Set<string>();
  const started = now();
  let scanned = 0;
  let stop: SearchStop = 'done';

  if (!query.trim()) return { hits, stop: 'done', scanned };

  const key = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  let level: string[] = [];
  for (const r of roots) {
    if (!r) continue;
    const k = key(r);
    if (seen.has(k)) continue;
    seen.add(k);
    level.push(r);
  }

  for (let depth = 1; depth <= limits.depth && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (cancelled?.()) return { hits, stop: 'cancelled', scanned };
      if (now() - started > limits.budgetMs) return { hits, stop: 'time', scanned };
      const entries = await list(dir);
      if (!entries) continue;
      for (const entry of entries) {
        scanned += 1;
        if (matchesQuery(entry.name, query)) {
          const k = key(entry.path);
          if (!seen.has(`hit:${k}`)) {
            seen.add(`hit:${k}`);
            const hit: FolderHit = { name: entry.name, path: entry.path, depth };
            hits.push(hit);
            onHit?.(hit);
            if (hits.length >= limits.cap) return { hits, stop: 'cap', scanned };
          }
        }
        if (depth < limits.depth && shouldEnterFolder(entry.name, query)) {
          const k = key(entry.path);
          if (!seen.has(k)) { seen.add(k); next.push(entry.path); }
        }
      }
    }
    level = next;
  }

  return { hits, stop, scanned };
}
