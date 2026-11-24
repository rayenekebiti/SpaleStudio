export const DEFAULT_IGNORED_NAMES: readonly string[] = [
  'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.astro',
  '.output', '.turbo', '.cache', '.parcel-cache', 'target', '__pycache__', '.venv',
  '.virtualenv', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.gradle',
  '.git', '.DS_Store', 'Thumbs.db', '.vscode', '.idea',
];

export interface ReadDirectoryOptions {
  showHidden?: boolean;
  showIgnored?: boolean;
  ignored?: string[];
  root?: string;
}

interface Rule {
  pattern: string;
  dirOnly: boolean;
  anchored: boolean;
}

export function parseGitignore(text: string): Rule[] {
  const out: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    let pat = line.replace(/\\/g, '/');
    const dirOnly = pat.endsWith('/');
    if (dirOnly) pat = pat.slice(0, -1);
    const leading = pat.startsWith('/');
    if (leading) pat = pat.slice(1);
    if (pat.startsWith('**/')) pat = pat.slice(3);
    if (!pat) continue;
    out.push({ pattern: pat, dirOnly, anchored: leading || pat.includes('/') });
  }
  return out;
}

export function globMatch(pattern: string, text: string): boolean {
  const p = pattern.toLowerCase();
  const t = text.toLowerCase();
  const go = (pi: number, ti: number): boolean => {
    while (pi < p.length) {
      const c = p[pi];
      if (c === '*') {
        if (p[pi + 1] === '*') {
          let next = pi + 2;
          if (p[next] === '/') next++;
          if (next >= p.length) return true;
          for (let k = ti; k <= t.length; k++) if (go(next, k)) return true;
          return false;
        }
        for (let k = ti; k <= t.length; k++) {
          if (go(pi + 1, k)) return true;
          if (k < t.length && t[k] === '/') break;
        }
        return false;
      }
      if (c === '?') {
        if (ti >= t.length || t[ti] === '/') return false;
        pi++; ti++;
        continue;
      }
      if (ti >= t.length || t[ti] !== c) return false;
      pi++; ti++;
    }
    return ti === t.length;
  };
  return go(0, 0);
}

function ancestors(rel: string): string[] {
  const out: string[] = [];
  let end = rel.length;
  for (;;) {
    const i = rel.lastIndexOf('/', end - 1);
    if (i < 0) break;
    out.push(rel.slice(0, i));
    end = i;
  }
  return out;
}

const lastSegment = (p: string) => p.slice(p.lastIndexOf('/') + 1);

function ruleMatches(rule: Rule, name: string, rel: string, isDir: boolean): boolean {
  if (!rule.anchored) {
    if (rule.dirOnly) {
      if (isDir && globMatch(rule.pattern, name)) return true;
      return ancestors(rel).some((a) => globMatch(rule.pattern, lastSegment(a)));
    }
    if (globMatch(rule.pattern, name)) return true;
    return !rule.pattern.includes('*') && ancestors(rel).some((a) => globMatch(rule.pattern, lastSegment(a)));
  }
  if (rule.dirOnly && !isDir && globMatch(rule.pattern, rel)) return false;
  if (globMatch(rule.pattern, rel)) return true;
  return ancestors(rel).some((a) => globMatch(rule.pattern, a));
}

export class ExplorerIgnore {
  private readonly names: string[];
  private readonly rules: Rule[];

  constructor(names: readonly string[], gitignoreText?: string | null) {
    this.names = names.map((n) => n.toLowerCase());
    this.rules = gitignoreText ? parseGitignore(gitignoreText) : [];
  }

  matches(name: string, rel: string, isDir: boolean): boolean {
    if (this.names.includes(name.toLowerCase())) return true;
    return this.rules.some((r) => ruleMatches(r, name, rel, isDir));
  }
}

export function relativeToRoot(root: string, dir: string): string | null {
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const d = dir.replace(/\\/g, '/');
  if (d.toLowerCase() === r) return '';
  if (d.toLowerCase().startsWith(r + '/')) return d.slice(r.length + 1);
  return null;
}
