const BRANCH_CHARS = /^[A-Za-z0-9._/-]+$/;

export function validateBranchName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Enter a branch name';
  if (name.startsWith('-')) return "Remove the '-' at the start of the branch name";
  if (name.includes('..') || name.includes('@{') || name.endsWith('.lock')) {
    return "Git refuses '..', '@{' and a '.lock' ending in branch names";
  }
  if (name.split('/').some((seg) => seg.length === 0)) {
    return 'Remove the extra slash from the branch name';
  }
  if (!BRANCH_CHARS.test(name)) {
    return 'Use only letters, digits and these marks: / - _ .';
  }
  return null;
}

export function validateFolderName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return 'Enter a folder name';
  if (name === '.' || name === '..') return "Choose a real name, not '.' or '..'";
  if (/[\\/]/.test(name)) return 'Use one folder name, with no slashes';
  if (name.toLowerCase() === '.git') return "Git keeps '.git' for itself, so choose another name";
  return null;
}

export function slugFromBranch(branch: string): string {
  const last = branch.trim().split('/').filter(Boolean).pop() ?? '';
  return last
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

export function repoSlug(repoBasename: string): string {
  return slugFromBranch(repoBasename) || 'repo';
}

export function timestampSlug(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function defaultBranchName(repoBasename: string, now: Date = new Date()): string {
  return `worktree/${repoSlug(repoBasename)}-${timestampSlug(now)}`;
}


const WIN_ABS = /^[A-Za-z]:[\\/]/;

export function separatorOf(p: string): '\\' | '/' {
  if (WIN_ABS.test(p) || /^\\\\/.test(p)) return '\\';
  return p.includes('\\') && !p.includes('/') ? '\\' : '/';
}

export function basenameOf(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return i === -1 ? trimmed : trimmed.slice(i + 1);
}

export function dirnameOf(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (i <= 0) return trimmed;
  const head = trimmed.slice(0, i);
  return /^[A-Za-z]:$/.test(head) ? `${head}${separatorOf(p)}` : head;
}

export function joinPath(base: string, ...parts: string[]): string {
  const sep = separatorOf(base);
  let out = base.replace(/[\\/]+$/, '');
  for (const part of parts) {
    const clean = part.replace(/^[\\/]+|[\\/]+$/g, '');
    if (clean) out = out ? `${out}${sep}${clean}` : clean;
  }
  return out;
}

export function defaultWorktreeLocation(repoRoot: string): string {
  return joinPath(repoRoot, '.spale-worktrees');
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}
