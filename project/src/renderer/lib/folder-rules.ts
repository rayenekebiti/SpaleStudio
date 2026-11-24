function key(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function up(p: string): string {
  const trimmed = p.trim().replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (cut < 0) return '';
  if (/^[A-Za-z]:/.test(trimmed) && cut <= 2) return trimmed.length <= 3 ? '' : `${trimmed.slice(0, 2)}\\`;
  if (cut === 0) return '/';
  return trimmed.slice(0, cut);
}

function contains(outer: string, inner: string): boolean {
  const o = key(outer);
  const i = key(inner);
  if (!o || !i) return false;
  return i === o || i.startsWith(`${o}/`);
}

function isRoot(target: string): boolean {
  const t = target.trim();
  if (!t) return true;
  if (/^[A-Za-z]:[\\/]?$/.test(t)) return true;
  if (t === '/' || t === '\\') return true;
  const unc = t.replace(/\//g, '\\');
  if (unc.startsWith('\\\\')) {
    const parts = unc.slice(2).replace(/\\+$/, '').split('\\').filter(Boolean);
    if (parts.length <= 2) return true;
  }
  return false;
}

export function isDriveRootOrHome(target: string, home: string): boolean {
  const t = (target ?? '').trim();
  if (!t) return true;
  if (isRoot(t)) return true;
  const h = (home ?? '').trim();
  if (!h) return false;
  if (key(t) === key(h)) return true;
  const aboveHome = up(h);
  if (aboveHome && key(t) === key(aboveHome)) return true;
  for (const forbidden of forbiddenAncestors(h)) {
    if (contains(forbidden, t)) return true;
  }
  return false;
}

function forbiddenAncestors(home: string): string[] {
  const out: string[] = [];
  const sep = /^[A-Za-z]:/.test(home) || home.startsWith('\\\\') ? '\\' : '/';
  if (sep !== '\\') return out;
  out.push(`${home.replace(/[\\/]+$/, '')}\\AppData`);
  const drive = /^([A-Za-z]:)/.exec(home)?.[1];
  if (drive) {
    out.push(`${drive}\\Windows`, `${drive}\\ProgramData`, `${drive}\\Program Files`, `${drive}\\Program Files (x86)`);
  }
  return out;
}

export const UNSAFE_ROOT_MESSAGE =
  'This folder is your whole home directory or a whole drive — it cannot be trusted for running things. Open a project folder inside it instead.';

export type FolderProbe = 'unknown' | 'folder' | 'missing';

export type WorkingFolderState = 'empty' | 'checking' | 'ok' | 'missing' | 'unsafe-root';

export interface WorkingFolderVerdict {
  state: WorkingFolderState;
  ok: boolean;
  message: string | null;
}

export function describeWorkingFolder(
  input: string,
  opts: { home: string; probe: FolderProbe },
): WorkingFolderVerdict {
  const value = (input ?? '').trim();
  if (!value) return { state: 'empty', ok: false, message: null };
  if (isDriveRootOrHome(value, opts.home)) {
    return { state: 'unsafe-root', ok: false, message: UNSAFE_ROOT_MESSAGE };
  }
  if (opts.probe === 'missing') {
    return { state: 'missing', ok: false, message: 'That folder does not exist yet.' };
  }
  if (opts.probe === 'unknown') return { state: 'checking', ok: false, message: null };
  return { state: 'ok', ok: true, message: null };
}

export function workingFolderLaunchError(input: string, opts: { home: string; probe: FolderProbe }): string | null {
  const verdict = describeWorkingFolder(input, opts);
  if (verdict.ok) return null;
  if (verdict.state === 'unsafe-root') return UNSAFE_ROOT_MESSAGE;
  if (verdict.state === 'empty') return 'Name a folder for this swarm to work in.';
  return `Folder not found: ${input.trim()}`;
}
