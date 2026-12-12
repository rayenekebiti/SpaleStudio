import type { FileEntry } from '../../shared/types';
import { DEFAULT_IGNORED_NAMES } from '../../shared/explorer-ignore';

type Params = Record<string, unknown>;
type Method = (p: Params, conn: number) => Promise<unknown> | unknown;

export const READ_MOST_BYTES = 2 * 1024 * 1024;
export const WRITE_MOST_BYTES = 2 * 1024 * 1024;
export const LIST_MOST_ENTRIES = 5_000;
const PATH_MOST = 2_000;
const ROOTS_MOST = 200;
const RESOLVE_AT_ONCE = 200;

/** What the native side says about a full path (src-tauri/src/remote_paths.rs). */
export interface Place { path: string; real: string | null; exists: boolean; directory: boolean; file: boolean; link: boolean; wide: boolean }

/**
 * A folder a request may work in. `path` is the folder as the client named it, with `.` and `..` taken out the way
 * Windows takes them out; the work is done there, as the window would do it. `real` is where it really is, and
 * `roots` are where the project folders SpaleStudio knows really are: what a path is checked against.
 */
export interface ProjectFolder { path: string; real: string; roots: string[] }

const DEVICE_NAME = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

// Windows takes a trailing dot or space off a name and reads a device name as the device, so such a name would
// reach something other than what it says; it is refused rather than guessed at.
function nameOk(name: string): boolean {
  return !/[<>:"|?*\\/\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !DEVICE_NAME.test(name);
}

/** A path as Windows compares paths: without case, either separator, no separator at the end. */
export function pathKey(path: string): string {
  const flat = path.replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();
  return /^[a-z]:\\$/.test(flat) ? flat : flat.replace(/\\$/, '');
}

export function within(path: string, root: string): boolean {
  const [inner, outer] = [pathKey(path), pathKey(root)];
  return inner === outer || inner.startsWith(outer.endsWith('\\') ? outer : `${outer}\\`);
}

/** The names below `root` on the way to `path`, in lower case, or null when it is not below it. */
export function namesBelow(path: string, root: string): string[] | null {
  if (!within(path, root)) return null;
  const [inner, outer] = [pathKey(path), pathKey(root)];
  return inner.slice(outer.length).split('\\').filter(Boolean);
}

export function joinPath(folder: string, rel: string): string {
  if (!rel) return folder;
  return `${folder.replace(/[\\/]+$/, '')}\\${rel.replace(/\//g, '\\')}`;
}

export const parentOf = (rel: string): string => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
export const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);

/** A full folder path on a drive of this computer, with `.` and `..` taken out as Windows takes them out. */
export function absoluteFolder(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error('Say which folder: the full path of a project folder on this computer.');
  if (text.length > PATH_MOST || /[\x00-\x1f]/.test(text)) throw new Error('That is not a folder path.');
  const drive = /^([A-Za-z]):[\\/]/.exec(text);
  if (!drive) throw new Error('A folder is a full path on a drive of this computer, such as C:\\Projects\\app.');
  const names: string[] = [];
  for (const name of text.slice(3).split(/[\\/]+/)) {
    if (!name || name === '.') continue;
    if (name === '..') { names.pop(); continue; }
    if (!nameOk(name)) throw new Error('That folder path has a name Windows does not give a folder.');
    names.push(name);
  }
  return `${drive[1].toUpperCase()}:\\${names.join('\\')}`;
}

/** A path inside the folder: relative to it, `/` between names. "" is the folder itself. */
export function relativePath(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error('A path is text: names inside the folder with / between them.');
  if (value.length > PATH_MOST || /[\x00-\x1f]/.test(value)) throw new Error('That is not a path a file can have.');
  if (/^[\\/]/.test(value) || value.includes(':')) throw new Error('A path is relative to the folder: no drive, no colon, no / at the start.');
  const names: string[] = [];
  for (const name of value.split(/[\\/]+/)) {
    if (!name || name === '.') continue;
    if (name === '..') throw new Error('A path may not leave the folder.');
    if (!nameOk(name)) throw new Error('That path has a name Windows does not give a file or folder.');
    names.push(name);
  }
  return names.join('/');
}

function needPath(value: unknown): string {
  const rel = relativePath(value);
  if (!rel) throw new Error('Say which file or folder: a path inside the folder.');
  return rel;
}

export async function reals(paths: readonly string[]): Promise<Place[]> {
  const resolve = window.spalestudio.remotePathsReal;
  if (!resolve) throw new Error('This SpaleStudio cannot check where a path leads.');
  const out: Place[] = [];
  for (let at = 0; at < paths.length; at += RESOLVE_AT_ONCE) {
    const part = paths.slice(at, at + RESOLVE_AT_ONCE);
    const found = await resolve([...part]);
    if (!Array.isArray(found) || found.length !== part.length) throw new Error('This SpaleStudio could not check where a path leads.');
    out.push(...found);
  }
  return out;
}

/**
 * The folder rule: a full path that is one of the folders SpaleStudio knows as projects (`candidates`), or inside
 * one, compared where each really is. A drive, the home folder and system folders are never projects, even when a
 * workspace's terminals all stand in one.
 */
export async function projectFolder(value: unknown, candidates: readonly string[]): Promise<ProjectFolder> {
  const path = absoluteFolder(value);
  const known = [...new Map(candidates.flatMap((candidate) => {
    try { const folder = absoluteFolder(candidate); return [[pathKey(folder), folder] as const]; } catch { return []; }
  })).values()].slice(0, ROOTS_MOST);
  const [self, ...found] = await reals([path, ...known]);
  if (!self?.real || !self.exists) throw new Error('That folder is not on this computer.');
  if (!self.directory) throw new Error('That is a file, not a folder.');
  const roots = found.filter((root) => root.real && root.exists && root.directory && !root.wide).map((root) => root.real as string);
  if (!roots.some((root) => within(self.real as string, root))) throw new Error('SpaleStudio has no project in that folder. workspaces.list and create.options name the folders it knows.');
  return { path, real: self.real, roots };
}

export interface Spot extends Place { rel: string; abs: string; real: string; below: string[] }

/** Where `rel` leads from the folder, refused when it leads out of it by any spelling or through any link. */
export async function spot(folder: ProjectFolder, rel: string, base = folder.path): Promise<Spot> {
  const abs = joinPath(base, rel);
  const [found] = await reals([abs]);
  const below = found?.real ? namesBelow(found.real, folder.real) : null;
  if (!found?.real || !below) throw new Error('That path leads out of the folder.');
  return { ...found, rel, abs, real: found.real, below };
}

// Git keeps its history, its settings and its hooks in .git; a client changes them through git.* only.
function refuseGit(at: Spot): void {
  if ([...at.rel.toLowerCase().split('/'), ...at.below].includes('.git')) throw new Error('Git keeps its own files in .git; files.* does not change them.');
}

function refuseProject(folder: ProjectFolder, at: Spot): void {
  if (within(folder.real, at.real) || folder.roots.some((root) => within(root, at.real))) {
    throw new Error('That is a project folder SpaleStudio has open; it is not moved or deleted from another computer.');
  }
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

export function remoteFileMethods(helpers: { folder: (value: unknown) => Promise<ProjectFolder> }): Record<string, Method> {
  const app = () => window.spalestudio;
  return {
    'files.list': async (p) => {
      const folder = await helpers.folder(p.folder);
      const at = await spot(folder, relativePath(p.path));
      if (!at.exists) throw new Error('That folder is not there.');
      if (!at.directory) throw new Error('That is a file, not a folder. files.read reads it.');
      // Everything is listed; hidden and ignored entries carry isHidden and isIgnored, so the client hides them.
      const found = await app().fsReadDirectory(at.abs, { showHidden: true, showIgnored: true, ignored: [...DEFAULT_IGNORED_NAMES], root: folder.path });
      const all: FileEntry[] = Array.isArray(found) ? found : [];
      const entries = all.slice(0, LIST_MOST_ENTRIES).map((entry) => ({ ...entry, path: at.rel ? `${at.rel}/${entry.name}` : entry.name }));
      return { path: at.rel, entries, ...(all.length > entries.length ? { truncated: true, total: all.length } : {}) };
    },

    'files.read': async (p) => {
      const folder = await helpers.folder(p.folder);
      const at = await spot(folder, needPath(p.path));
      if (at.directory) throw new Error('That is a folder. files.list lists it.');
      if (!at.file) throw new Error('That file is not there.');
      const stat = await app().fsStat(at.abs);
      if (!stat.exists) throw new Error('That file is not there.');
      if (stat.size > READ_MOST_BYTES) return { path: at.rel, size: stat.size, modifiedAt: stat.modifiedAt, tooLarge: true };
      const read = await app().fsReadFile(at.abs);
      const told = { path: at.rel, size: read.size, modifiedAt: read.modifiedAt };
      if (read.size > READ_MOST_BYTES) return { ...told, tooLarge: true };
      if (read.isBinary || read.encoding !== 'utf-8' || read.content.includes('\u0000')) return { ...told, binary: true };
      return { ...told, text: read.content };
    },

    'files.write': async (p) => {
      const folder = await helpers.folder(p.folder);
      const rel = needPath(p.path);
      if (typeof p.text !== 'string') throw new Error('Give the text to write.');
      if (utf8Bytes(p.text) > WRITE_MOST_BYTES) throw new Error('That text is over 2 MiB, the most files.write takes.');
      const expected = p.modifiedAt ?? null;
      if (expected !== null && (typeof expected !== 'number' || !Number.isFinite(expected))) throw new Error('modifiedAt is the number files.read gave for the file.');
      const at = await spot(folder, rel);
      refuseGit(at);
      if (at.directory) throw new Error('That is a folder, not a file.');
      if (!(await spot(folder, parentOf(rel))).directory) throw new Error('The folder it goes in is not there. Make it with files.create first.');
      if (expected !== null) {
        const stat = await app().fsStat(at.abs);
        if (!stat.exists) throw new Error('That file is not there any more.');
        if (stat.modifiedAt !== expected) throw new Error('The file changed since it was read. Read it again before writing.');
      }
      const written = await app().fsWriteFile(at.abs, p.text);
      if (!written?.success) throw new Error(written?.error || 'The file was not written.');
      return { ok: true, modifiedAt: (await app().fsStat(at.abs)).modifiedAt };
    },

    'files.create': async (p) => {
      const folder = await helpers.folder(p.folder);
      const rel = needPath(p.path);
      const at = await spot(folder, rel);
      refuseGit(at);
      if (at.exists) throw new Error('Something with that name is already here.');
      const parent = await spot(folder, parentOf(rel));
      if (!parent.directory) throw new Error('The folder it goes in is not there. Make that folder first.');
      const made = p.directory === true ? await app().fsCreateFolder(parent.abs, nameOf(rel)) : await app().fsCreateFile(parent.abs, nameOf(rel));
      if (!made?.success) throw new Error(made?.error || 'It was not made.');
      return { ok: true };
    },

    'files.rename': async (p) => {
      const folder = await helpers.folder(p.folder);
      const fromRel = needPath(p.path);
      const toRel = relativePath(p.to);
      if (!toRel) throw new Error('Say where it goes: to is a path inside the folder.');
      const [from, to] = [await spot(folder, fromRel), await spot(folder, toRel)];
      refuseGit(from); refuseGit(to);
      refuseProject(folder, from);
      if (!from.exists) throw new Error('That is not there any more.');
      if (to.exists) throw new Error('Something with that name is already here.');
      if (within(to.real, from.real)) throw new Error('A folder cannot be moved into itself.');
      const [here, there] = [await spot(folder, parentOf(fromRel)), await spot(folder, parentOf(toRel))];
      if (!there.directory) throw new Error('The folder it goes to is not there.');
      if (pathKey(here.real) === pathKey(there.real)) {
        const renamed = await app().fsRename(from.abs, nameOf(toRel));
        if (!renamed?.success) throw new Error(renamed?.error || 'It was not renamed.');
        return { ok: true };
      }
      // Another folder: the app moves it there under its own name, then renames it, and moves it back if that fails.
      const sameName = nameOf(fromRel) === nameOf(toRel);
      if (!sameName && (await spot(folder, parentOf(toRel) ? `${parentOf(toRel)}/${nameOf(fromRel)}` : nameOf(fromRel))).exists) {
        throw new Error('Something with its present name is already in the folder it goes to.');
      }
      const moved = await app().fsMoveInto(from.abs, there.abs);
      if (!moved?.success) throw new Error(moved?.error || 'It was not moved.');
      if (sameName) return { ok: true };
      const landed = moved.path ?? joinPath(there.abs, nameOf(fromRel));
      const renamed = await app().fsRename(landed, nameOf(toRel));
      if (!renamed?.success) {
        await app().fsMoveInto(landed, here.abs).catch(() => undefined);
        throw new Error(renamed?.error || 'It was not renamed.');
      }
      return { ok: true };
    },

    'files.delete': async (p) => {
      const folder = await helpers.folder(p.folder);
      const rel = relativePath(p.path);
      if (!rel) throw new Error('The project folder itself is not deleted from another computer.');
      const at = await spot(folder, rel);
      refuseGit(at);
      refuseProject(folder, at);
      if (!at.exists) throw new Error('That is not there any more.');
      if (at.directory && !at.link && (await reals([joinPath(at.abs, '.git')]))[0]?.exists) {
        throw new Error('That folder is a Git repository; its .git is not deleted from another computer.');
      }
      // The app's own delete: the item goes to the Recycle Bin, as from the file explorer.
      const gone = await app().fsDelete(at.abs);
      if (!gone?.success) throw new Error(gone?.error || 'It was not deleted.');
      return { ok: true };
    },
  };
}
