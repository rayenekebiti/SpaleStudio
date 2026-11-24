export const SPALE_PATHS_MIME = 'application/x-spale-paths';

const MAX_DROPPED_PATHS = 256;

function readCustomPaths(payload: string): string[] {
  const paths = payload.split('\n').filter(path => path.length > 0);
  if (paths.length > MAX_DROPPED_PATHS || paths.some(path =>
    /[\x00-\x1f\x7f-\x9f]/.test(path)
    || (!IS_WINDOWS_PATH.test(path) && !path.startsWith('/'))
    || (IS_WINDOWS_PATH.test(path) && path.includes('"'))
  )) return [];
  return paths;
}

export function resolveFilePath(file: File): string {
  const resolve = window.spalestudio?.getPathForFile;
  if (typeof resolve !== 'function') return '';
  try {
    return resolve(file) || '';
  } catch {
    return '';
  }
}

export function dragHasPaths(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  return types.includes('Files') || types.includes(SPALE_PATHS_MIME);
}

export function dragHasOutsideFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  return Array.from(dt.types ?? []).includes('Files');
}

export function countDraggedFiles(dt: DataTransfer | null | undefined): number {
  if (!dt) return 0;
  try {
    return Array.from(dt.items ?? []).filter((i) => i.kind === 'file').length;
  } catch {
    return 0;
  }
}

export function readDroppedPaths(dt: DataTransfer | null | undefined): string[] {
  if (!dt) return [];

  let own = '';
  try {
    own = dt.getData(SPALE_PATHS_MIME);
  } catch {
    own = '';
  }
  if (own) {
    return readCustomPaths(own);
  }

  const out: string[] = [];
  for (const file of Array.from(dt.files ?? [])) {
    const p = resolveFilePath(file);
    if (p) out.push(p);
  }
  return out;
}

export async function readDroppedPathsAsync(dt: DataTransfer | null | undefined): Promise<string[]> {
  if (!dt) return [];
  let own = '';
  try { own = dt.getData(SPALE_PATHS_MIME); } catch { }
  if (own) return readCustomPaths(own);
  const files = Array.from(dt.files ?? []);
  if (!files.length) return [];
  const resolve = window.spalestudio?.getPathsForFiles;
  if (typeof resolve !== 'function') return files.map(resolveFilePath).filter(Boolean);
  const paths = await resolve(files);
  if (!Array.isArray(paths) || paths.length !== files.length) throw new Error('Windows did not return the dropped file paths.');
  return paths.filter((path): path is string => typeof path === 'string' && !!path &&
    !/[\x00-\x1f\x7f]/.test(path) && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(path));
}

const IS_WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const WIN_NEEDS_QUOTING = /[\s&()[\]{}^=;!'+,`~]/;
const POSIX_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

export function quotePath(p: string): string {
  if (IS_WINDOWS_PATH.test(p)) {
    return WIN_NEEDS_QUOTING.test(p) ? `"${p}"` : p;
  }
  if (POSIX_SAFE.test(p)) return p;
  return `'${p.replace(/'/g, `'\\''`)}'`;
}

export function formatPathsForTerminal(paths: string[]): string {
  return paths.map(quotePath).join(' ');
}
