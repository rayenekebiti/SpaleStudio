import { dirname, basename, normalizePath } from './scope';

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

const api = () => window.spalestudio;

export async function exists(path: string): Promise<boolean> {
  try {
    const st = await api().fsStat(path);
    return !!st?.exists;
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    const st = await api().fsStat(path);
    return !!st?.exists && !!st.isDirectory;
  } catch {
    return false;
  }
}

export async function mkdirAll(path: string): Promise<void> {
  const a = api();
  if (a.swarmMkdirAll) {
    const r = await a.swarmMkdirAll(path);
    if (!r?.success) throw new Error(r?.error || `Could not create ${path}`);
    return;
  }
  if (await isDirectory(path)) return;
  const parent = dirname(path);
  if (parent && normalizePath(parent) !== normalizePath(path)) await mkdirAll(parent);
  if (await isDirectory(path)) return;
  const r = await a.fsCreateFolder(parent, basename(path));
  if (!r?.success) throw new Error(r?.error || `Could not create ${path}`);
}

export async function writeFile(path: string, content: string): Promise<void> {
  const a = api();
  if (a.swarmWriteFile) {
    const r = await a.swarmWriteFile(path, content, false);
    if (!r?.success) throw new Error(r?.error || `Could not write ${path}`);
    return;
  }
  await mkdirAll(dirname(path));
  const r = await a.fsWriteFile(path, content);
  if (!r?.success) throw new Error(r?.error || `Could not write ${path}`);
}

export async function readFile(path: string): Promise<string | null> {
  const a = api();
  if (a.swarmReadFiles) {
    const [one] = await a.swarmReadFiles([path]);
    return one ?? null;
  }
  try {
    const r = await a.fsReadFile(path);
    return typeof r?.content === 'string' ? r.content : null;
  } catch {
    return null;
  }
}

export async function readFiles(paths: string[]): Promise<Array<string | null>> {
  if (paths.length === 0) return [];
  const a = api();
  if (a.swarmReadFiles) return a.swarmReadFiles(paths);
  return Promise.all(paths.map(readFile));
}

export async function readJson<T>(path: string): Promise<T | null> {
  const text = await readFile(path);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function fileSize(path: string): Promise<number | null> {
  try {
    const st = await api().fsStat(path);
    return st?.exists && !st.isDirectory ? st.size : null;
  } catch {
    return null;
  }
}

export async function listDir(path: string): Promise<DirEntry[]> {
  const a = api();
  try {
    if (a.swarmListDir) return (await a.swarmListDir(path)) ?? [];
    const entries = await a.fsReadDirectory(path);
    return (entries ?? []).map((e) => ({
      name: e.name, isDirectory: !!e.isDirectory, size: e.size ?? 0, modifiedAt: e.modifiedAt ?? 0,
    }));
  } catch {
    return [];
  }
}

export async function rename(path: string, newName: string): Promise<boolean> {
  try {
    return !!(await api().fsRename(path, newName))?.success;
  } catch {
    return false;
  }
}

export async function remove(path: string): Promise<boolean> {
  const a = api();
  try {
    if (a.swarmRemove) return !!(await a.swarmRemove(path))?.success;
    if (!(await exists(path))) return true;
    return !!(await a.fsDelete(path))?.success;
  } catch {
    return false;
  }
}

export async function setExecutable(path: string): Promise<void> {
  try {
    await api().swarmSetExecutable?.(path);
  } catch { }
}

export async function processHasChildren(pid: number | undefined): Promise<boolean | null> {
  if (!pid) return null;
  const a = api();
  if (!a.swarmProcessHasChildren) return null;
  try {
    return await a.swarmProcessHasChildren(pid);
  } catch {
    return null;
  }
}

export function hasProcessProbe(): boolean {
  return typeof api().swarmProcessHasChildren === 'function';
}

export async function homeDir(): Promise<string> {
  try {
    const h = await (api() as unknown as { getHomePath?: () => Promise<string> }).getHomePath?.();
    if (typeof h === 'string' && h) return h;
  } catch { }
  return '';
}

export async function platform(): Promise<string> {
  try {
    return (await api().getPlatform?.()) || (navigator.userAgent.includes('Windows') ? 'win32' : 'linux');
  } catch {
    return navigator.userAgent.includes('Windows') ? 'win32' : 'linux';
  }
}
