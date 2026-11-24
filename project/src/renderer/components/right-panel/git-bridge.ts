import type {
  GitActionResult, GitChangedFile, GitCommitInfo, GitFileDiff,
} from '../../../shared/types';


export interface DiscoverResult {
  isRepository: boolean;
  repoRoot: string | null;
  branch: string | null;
  head: string | null;
}

export type GitChangeType = 'added' | 'deleted' | 'renamed' | 'modified';

export interface GitStatusFile {
  path: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  changeType: GitChangeType;
  isSensitive: boolean;
  risk: string | null;
}

export interface GitStatusResult {
  repoRoot: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  isDirty: boolean;
  files: GitStatusFile[];
  warnings: string[];
}

export interface GitDiffResult {
  repoRoot: string;
  staged: boolean;
  paths: string[];
  diff: string;
  truncated: boolean;
  blockedPaths: string[];
  warnings: string[];
}

export interface GitMutationResult {
  ok: boolean;
  commit: string | null;
  stdout: string;
  stderr: string;
  warnings: string[];
}

export interface GitLogEntry {
  oid: string;
  shortOid: string;
  authorName: string;
  timestamp: string;
  summary: string;
}

export interface GitHistoryComparison {
  repoRoot: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  localOnly: GitLogEntry[];
  remoteOnly: GitLogEntry[];
  warnings: string[];
}

export type GitReviewScope = 'staged' | 'working tree' | 'untracked';

export interface GitReviewSection {
  scope: GitReviewScope;
  paths: string[];
  diff: string;
  truncated: boolean;
  warnings: string[];
  blockedPaths: string[];
}

export interface GitReviewPacket {
  repoRoot: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  head: string | null;
  files: GitStatusFile[];
  sections: GitReviewSection[];
  blockedPaths: string[];
  warnings: string[];
  truncated: boolean;
  redacted: boolean;
}


type AnyFn = (...args: unknown[]) => Promise<unknown>;

function arm(name: string): AnyFn | null {
  const api = window.spalestudio as unknown as Record<string, unknown> | undefined;
  const fn = api?.[name];
  return typeof fn === 'function' ? (fn as AnyFn).bind(api) : null;
}

export function hasNativeArm(name: string): boolean {
  return arm(name) !== null;
}


function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
function bool(v: unknown): boolean {
  return v === true;
}
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

export function basename(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

export function dirname(p: string): string {
  const n = p.replace(/\\/g, '/');
  const i = n.lastIndexOf('/');
  return i > 0 ? n.slice(0, i) : '';
}

export function joinPath(root: string, rel: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const r = root.replace(/[\\/]+$/, '');
  return r + sep + rel.replace(/^[\\/]+/, '').split('/').join(sep);
}

export function relativeTo(path: string, root: string | null | undefined): string {
  const p = normalizePath(path);
  const r = root ? normalizePath(root) : '';
  if (r && p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return p.slice(r.length + 1);
  if (r && p.toLowerCase() === r.toLowerCase()) return basename(p);
  return basename(p);
}


const SENSITIVE_RULES: Array<{ re: RegExp; risk: string }> = [
  { re: /(^|\/)\.env(\.[^/]*)?$/i, risk: 'Environment file' },
  { re: /\.(pem|key|p12|pfx|jks|keystore|asc|gpg)$/i, risk: 'Private key' },
  { re: /(^|\/)(id_rsa|id_dsa|id_ecdsa|id_ed25519)$/i, risk: 'SSH private key' },
  { re: /(^|\/)(credentials?|secrets?)(\.[a-z0-9]+)?$/i, risk: 'Credentials file' },
  { re: /(^|\/)\.(npmrc|netrc|pypirc|htpasswd|git-credentials)$/i, risk: 'Stored credentials' },
  { re: /(^|\/)\.aws\/(credentials|config)$/i, risk: 'Cloud credentials' },
  { re: /service[-_]?account.*\.json$/i, risk: 'Service account key' },
  { re: /\.tfvars(\.json)?$/i, risk: 'Terraform variables' },
  { re: /(^|\/)(secrets?|private)\.(ya?ml|json|toml)$/i, risk: 'Secrets file' },
];

export function detectSensitivePath(path: string): { isSensitive: boolean; risk: string | null } {
  const p = normalizePath(path);
  for (const rule of SENSITIVE_RULES) {
    if (rule.re.test(p)) return { isSensitive: true, risk: rule.risk };
  }
  return { isSensitive: false, risk: null };
}


function changeTypeOf(status: string): GitChangeType {
  switch (status) {
    case 'added': case 'untracked': return 'added';
    case 'deleted': return 'deleted';
    case 'renamed': case 'copied': return 'renamed';
    default: return 'modified';
  }
}

function riskLabel(risk: unknown, fallback: string | null): string | null {
  if (typeof risk !== 'string' || !risk || risk === 'none') return fallback;
  if (risk === 'high') return 'Blocked — sensitive path (high risk)';
  if (risk === 'medium') return 'Sensitive name (medium risk) — check it before staging';
  return risk;
}

function sensitivityOf(path: string, raw: { isSensitive?: unknown; risk?: unknown }): { isSensitive: boolean; risk: string | null } {
  const detected = detectSensitivePath(path);
  if (typeof raw.isSensitive === 'boolean') {
    const risk = typeof raw.risk === 'string' ? raw.risk : null;
    const blocked = raw.isSensitive && (risk === null || risk === 'high');
    return { isSensitive: blocked, risk: raw.isSensitive ? riskLabel(raw.risk, detected.risk ?? 'Blocked — sensitive path') : null };
  }
  return detected;
}

function mergeChangedFiles(files: GitChangedFile[]): GitStatusFile[] {
  const byPath = new Map<string, GitStatusFile>();
  for (const f of files) {
    if (!f || typeof f.path !== 'string') continue;
    const path = normalizePath(f.path);
    const detected = sensitivityOf(path, f as GitChangedFile & { isSensitive?: unknown; risk?: unknown });
    const cur = byPath.get(path) ?? {
      path,
      staged: false, unstaged: false, untracked: false, conflicted: false,
      changeType: changeTypeOf(f.status),
      isSensitive: detected.isSensitive,
      risk: detected.risk,
    };
    switch (f.area) {
      case 'staged': cur.staged = true; break;
      case 'unstaged': cur.unstaged = true; break;
      case 'untracked': cur.untracked = true; cur.unstaged = true; cur.changeType = 'added'; break;
      case 'conflicted': cur.conflicted = true; cur.unstaged = true; break;
      default: cur.unstaged = true;
    }
    if (f.status === 'conflicted') cur.conflicted = true;
    if (cur.changeType === 'modified' && changeTypeOf(f.status) !== 'modified') cur.changeType = changeTypeOf(f.status);
    byPath.set(path, cur);
  }
  return Array.from(byPath.values());
}

function contractFiles(list: unknown[]): GitStatusFile[] {
  return list.map((x) => {
    const f = obj(x);
    const path = normalizePath(str(f.path));
    const detected = sensitivityOf(path, f);
    const ct = str(f.changeType, 'modified');
    const area = str(f.area);
    const untracked = bool(f.untracked) || area === 'untracked' || ct === 'untracked';
    const conflicted = bool(f.conflicted) || area === 'conflict' || area === 'conflicted' || ct === 'conflicted';
    return {
      path,
      staged: bool(f.staged) || area === 'staged',
      unstaged: bool(f.unstaged) || area === 'unstaged' || untracked || conflicted,
      untracked,
      conflicted,
      changeType: changeTypeOf(ct),
      isSensitive: detected.isSensitive,
      risk: detected.risk,
    };
  }).filter((f) => f.path.length > 0);
}

function isStoreShape(r: Record<string, unknown>, files: unknown[]): boolean {
  if ('currentBranch' in r || 'isClean' in r) return true;
  return files.some((f) => {
    const o = obj(f);
    return typeof o.area === 'string' && typeof o.staged !== 'boolean';
  });
}

async function upstreamOf(repoRoot: string): Promise<string | null> {
  try {
    const branches = await window.spalestudio.gitGetBranches(repoRoot);
    const current = (Array.isArray(branches) ? branches : []).find((b) => b?.isCurrent);
    return strOrNull(current?.tracking);
  } catch {
    return null;
  }
}

export async function getStatus(repoRoot: string): Promise<GitStatusResult> {
  const raw = await window.spalestudio.gitGetStatus(repoRoot);
  const r = obj(raw);
  if (typeof r.error === 'string' && r.error) throw new Error(r.error);
  if (!raw) {
    return {
      repoRoot, branch: null, upstream: null, ahead: 0, behind: 0, isDirty: false, files: [],
      warnings: ['Git status returned nothing for this folder.'],
    };
  }
  const list = Array.isArray(r.files) ? (r.files as unknown[]) : [];
  const files = isStoreShape(r, list)
    ? mergeChangedFiles(list as GitChangedFile[])
    : contractFiles(list);
  const upstream = strOrNull(r.upstream) ?? await upstreamOf(repoRoot);
  return {
    repoRoot: str(r.repoRoot, str(r.root, repoRoot)),
    branch: strOrNull(r.branch) ?? strOrNull(r.currentBranch),
    upstream,
    ahead: num(r.ahead),
    behind: num(r.behind),
    isDirty: typeof r.isDirty === 'boolean' ? r.isDirty : files.length > 0,
    files,
    warnings: strings(r.warnings),
  };
}


function normalizeDiscover(raw: unknown): DiscoverResult {
  const r = obj(raw);
  if (typeof r.error === 'string' && r.error) throw new Error(r.error);
  return {
    isRepository: bool(r.isRepository),
    repoRoot: strOrNull(r.repoRoot),
    branch: strOrNull(r.branch),
    head: strOrNull(r.head),
  };
}

const SKIP_DIRS = new Set([
  'node_modules', 'target', 'dist', 'build', 'out', '.git', '.hg', '.svn', 'vendor',
  '__pycache__', '.venv', 'venv', '.cache', '.next', '.nuxt', 'coverage', 'Pods',
  'DerivedData', 'bin', 'obj', '.gradle', '.idea', '.vs', 'Library', 'Temp',
]);
const DISCOVER_VISIT_CAP = 400;

export async function discoverRepository(path: string): Promise<DiscoverResult> {
  const native = arm('gitDiscoverRepository');
  if (native) return normalizeDiscover(await native(path));
  let isRepo = false;
  try { isRepo = await window.spalestudio.gitIsRepo(path); } catch { isRepo = false; }
  return { isRepository: isRepo, repoRoot: isRepo ? path : null, branch: null, head: null };
}

export async function discoverRepositories(path: string, maxDepth = 3): Promise<DiscoverResult[]> {
  const native = arm('gitDiscoverRepositories');
  if (native) {
    const raw = await native(path, maxDepth);
    const failed = obj(raw);
    if (!Array.isArray(raw) && typeof failed.error === 'string' && failed.error) throw new Error(failed.error);
    return (Array.isArray(raw) ? raw : [])
      .map(normalizeDiscover)
      .filter((r) => r.isRepository && !!r.repoRoot);
  }

  const root = await discoverRepository(path);
  if (root.isRepository) return [root];

  const found: DiscoverResult[] = [];
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth || visited >= DISCOVER_VISIT_CAP) return;
    let entries: Array<{ name: string; path: string; isDirectory: boolean; isHidden?: boolean }> = [];
    try { entries = await window.spalestudio.fsReadDirectory(dir); } catch { return; }
    const dirs = (Array.isArray(entries) ? entries : [])
      .filter((e) => e && e.isDirectory && !e.isHidden && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name));
    for (const d of dirs) {
      if (visited >= DISCOVER_VISIT_CAP) return;
      visited += 1;
      let isRepo = false;
      try { isRepo = await window.spalestudio.gitIsRepo(d.path); } catch { isRepo = false; }
      if (isRepo) { found.push({ isRepository: true, repoRoot: d.path, branch: null, head: null }); continue; }
      await walk(d.path, depth + 1);
    }
  };
  await walk(path, 1);
  return found;
}


function hunksToUnified(diff: GitFileDiff): string {
  const lines: string[] = [`--- a/${diff.path}`, `+++ b/${diff.path}`];
  for (const h of diff.hunks ?? []) {
    lines.push(`@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@`);
    for (const l of h.lines ?? []) {
      const prefix = l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' ';
      lines.push(prefix + (l.content ?? ''));
    }
  }
  return lines.join('\n');
}

export interface GetDiffOptions {
  paths: string[];
  staged: boolean;
  maxBytes?: number;
}

const DIFF_CAP = 400_000;

export async function getDiff(repoRoot: string, options: GetDiffOptions): Promise<GitDiffResult> {
  const paths = options.paths.map(normalizePath);
  const staged = options.staged === true;
  const blocked = paths.filter((p) => detectSensitivePath(p).isSensitive);
  const safe = paths.filter((p) => !detectSensitivePath(p).isSensitive);
  if (paths.length > 0 && safe.length === 0) {
    return { repoRoot, staged, paths: [], diff: '', truncated: false, blockedPaths: blocked, warnings: [] };
  }

  const native = arm('gitGetDiffText');
  if (native) {
    const r = obj(await native(repoRoot, { paths: safe, staged, maxBytes: options.maxBytes }));
    if (typeof r.error === 'string' && r.error) throw new Error(r.error);
    return {
      repoRoot: str(r.repoRoot, repoRoot),
      staged: typeof r.staged === 'boolean' ? r.staged : staged,
      paths: strings(r.paths).length ? strings(r.paths) : safe,
      diff: str(r.diff),
      truncated: bool(r.truncated),
      blockedPaths: Array.from(new Set([...strings(r.blockedPaths), ...blocked])),
      warnings: strings(r.warnings),
    };
  }

  const chunks: string[] = [];
  const warnings: string[] = [];
  let truncated = false;
  for (const p of safe) {
    try {
      const d = await window.spalestudio.gitGetDiff(repoRoot, p, staged);
      if (!d) continue;
      const text = typeof (d as unknown as { diff?: unknown }).diff === 'string'
        ? (d as unknown as { diff: string }).diff
        : hunksToUnified(d);
      chunks.push(text);
    } catch (err) {
      warnings.push(`${p}: ${errorMessage(err)}`);
    }
  }
  let diff = chunks.join('\n');
  const cap = options.maxBytes ?? DIFF_CAP;
  if (diff.length > cap) { diff = diff.slice(0, cap); truncated = true; }
  return { repoRoot, staged, paths: safe, diff, truncated, blockedPaths: blocked, warnings };
}

export function diffStat(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
}


function normalizeMutation(raw: unknown, fallbackCommit: string | null = null): GitMutationResult {
  const r = obj(raw);
  if ('ok' in r || ('error' in r && !('success' in r))) {
    const ok = bool(r.ok);
    const res: GitMutationResult = {
      ok,
      commit: strOrNull(r.commit) ?? fallbackCommit,
      stdout: str(r.stdout),
      stderr: str(r.stderr),
      warnings: strings(r.warnings),
    };
    if (!ok) throw new Error(res.stderr.trim() || str(r.error) || 'Git operation failed');
    return res;
  }
  const a = raw as GitActionResult | null | undefined;
  if (!a || a.success !== true) throw new Error(a?.error || 'Git operation failed');
  return {
    ok: true,
    commit: strOrNull(a.hash) ?? fallbackCommit,
    stdout: str(a.output),
    stderr: '',
    warnings: strings((a as unknown as Record<string, unknown>).warnings),
  };
}

export async function stagePaths(repoRoot: string, paths: string[]): Promise<GitMutationResult> {
  if (paths.length === 0) return { ok: true, commit: null, stdout: '', stderr: '', warnings: ['Nothing to stage.'] };
  const raw = await window.spalestudio.gitAdd(repoRoot, paths);
  return normalizeMutation(raw);
}

export async function unstagePaths(repoRoot: string, paths: string[]): Promise<GitMutationResult> {
  if (paths.length === 0) return { ok: true, commit: null, stdout: '', stderr: '', warnings: ['Nothing to unstage.'] };
  const raw = await window.spalestudio.gitUnstage(repoRoot, paths);
  return normalizeMutation(raw);
}

export async function commit(repoRoot: string, message: string): Promise<GitMutationResult> {
  const raw = await window.spalestudio.gitCommit(repoRoot, message);
  const res = normalizeMutation(raw);
  if (!res.commit) {
    try {
      const log = await getRecentLog(repoRoot, 1);
      res.commit = log[0]?.oid ?? null;
    } catch { }
  }
  return res;
}


function normalizeLogEntry(raw: unknown): GitLogEntry | null {
  const r = obj(raw);
  if (typeof r.oid === 'string') {
    return {
      oid: r.oid,
      shortOid: str(r.shortOid, r.oid.slice(0, 7)),
      authorName: str(r.authorName),
      timestamp: str(r.timestamp),
      summary: str(r.summary),
    };
  }
  const c = raw as GitCommitInfo | null;
  if (!c || typeof c.hash !== 'string') return null;
  return {
    oid: c.hash,
    shortOid: str(c.shortHash, c.hash.slice(0, 7)),
    authorName: str(c.author),
    timestamp: str(c.date),
    summary: str(c.message).split('\n')[0] ?? '',
  };
}

export async function getRecentLog(repoRoot: string, limit = 30): Promise<GitLogEntry[]> {
  const native = arm('gitGetRecentLog');
  const raw = native ? await native(repoRoot, limit) : await window.spalestudio.gitGetLog(repoRoot, limit);
  const failed = obj(raw);
  if (!Array.isArray(raw) && typeof failed.error === 'string' && failed.error) throw new Error(failed.error);
  return (Array.isArray(raw) ? raw : [])
    .map(normalizeLogEntry)
    .filter((e): e is GitLogEntry => e !== null);
}

export class HistoryComparisonUnavailable extends Error {
  constructor() {
    super('Local vs remote history needs the Git history bridge, which this build does not have yet.');
    this.name = 'HistoryComparisonUnavailable';
  }
}

export async function getHistoryComparison(repoRoot: string, limit = 30): Promise<GitHistoryComparison> {
  const native = arm('gitGetHistoryComparison');
  if (!native) throw new HistoryComparisonUnavailable();
  const r = obj(await native(repoRoot, limit));
  if (typeof r.error === 'string' && r.error) throw new Error(r.error);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map(normalizeLogEntry).filter((e): e is GitLogEntry => e !== null);
  return {
    repoRoot: str(r.repoRoot, repoRoot),
    upstream: strOrNull(r.upstream),
    ahead: num(r.ahead),
    behind: num(r.behind),
    localOnly: list(r.localOnly),
    remoteOnly: list(r.remoteOnly),
    warnings: strings(r.warnings),
  };
}


const SECRET_LINE_RULES: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:api[_-]?key|secret|token|password|passwd|pwd|auth)\s*[:=]\s*['"]?[^\s'"]{8,}/gi,
];

export function redactSecrets(text: string): { text: string; redacted: boolean } {
  let redacted = false;
  let out = text;
  for (const re of SECRET_LINE_RULES) {
    out = out.replace(re, (m) => {
      redacted = true;
      const eq = m.search(/[:=]/);
      return eq > 0 && eq < 32 ? `${m.slice(0, eq + 1)} [REDACTED]` : '[REDACTED]';
    });
  }
  return { text: out, redacted };
}

function normalizeReviewPacket(repoRoot: string, raw: unknown): GitReviewPacket {
  const r = obj(raw);
  if (typeof r.error === 'string' && r.error) throw new Error(r.error);
  const files = contractFiles(Array.isArray(r.files) ? (r.files as unknown[]) : []);
  const sections: GitReviewSection[] = (Array.isArray(r.sections) ? r.sections : []).map((x) => {
    const s = obj(x);
    const scope = str(s.scope, 'working tree');
    return {
      scope: (['staged', 'working tree', 'untracked'] as const).includes(scope as GitReviewScope) ? scope as GitReviewScope : 'working tree',
      paths: strings(s.paths),
      diff: str(s.diff),
      truncated: bool(s.truncated),
      warnings: strings(s.warnings),
      blockedPaths: strings(s.blockedPaths),
    };
  });
  return {
    repoRoot: str(r.repoRoot, repoRoot),
    branch: strOrNull(r.branch),
    upstream: strOrNull(r.upstream),
    ahead: num(r.ahead),
    behind: num(r.behind),
    head: strOrNull(r.head),
    files,
    sections,
    blockedPaths: strings(r.blockedPaths),
    warnings: strings(r.warnings),
    truncated: bool(r.truncated),
    redacted: bool(r.redacted),
  };
}

const REVIEW_SECTION_CAP = 250_000;
const REVIEW_UNTRACKED_FILE_CAP = 60_000;

export async function reviewDiffs(repoRoot: string, options: { includeUntracked?: boolean } = {}): Promise<GitReviewPacket> {
  const native = arm('gitReviewDiffs');
  if (native) return normalizeReviewPacket(repoRoot, await native(repoRoot, { includeUntracked: options.includeUntracked !== false }));

  const status = await getStatus(repoRoot);
  const warnings = [...status.warnings];
  let head: string | null = null;
  try { head = (await getRecentLog(repoRoot, 1))[0]?.oid ?? null; } catch { }

  const blockedPaths = status.files.filter((f) => f.isSensitive).map((f) => f.path);
  const safe = status.files.filter((f) => !f.isSensitive);
  let truncated = false;
  let redacted = false;

  const buildSection = async (scope: GitReviewScope, files: GitStatusFile[], staged: boolean): Promise<GitReviewSection | null> => {
    if (files.length === 0) return null;
    const res = await getDiff(repoRoot, { paths: files.map((f) => f.path), staged, maxBytes: REVIEW_SECTION_CAP });
    const red = redactSecrets(res.diff);
    if (red.redacted) redacted = true;
    if (res.truncated) truncated = true;
    return {
      scope, paths: res.paths, diff: red.text, truncated: res.truncated,
      warnings: res.warnings, blockedPaths: res.blockedPaths,
    };
  };

  const sections: GitReviewSection[] = [];
  const stagedSec = await buildSection('staged', safe.filter((f) => f.staged), true);
  if (stagedSec) sections.push(stagedSec);
  const wtSec = await buildSection('working tree', safe.filter((f) => f.unstaged && !f.untracked), false);
  if (wtSec) sections.push(wtSec);

  if (options.includeUntracked !== false) {
    const untracked = safe.filter((f) => f.untracked && !f.staged);
    if (untracked.length > 0) {
      const parts: string[] = [];
      const secWarnings: string[] = [];
      let secTruncated = false;
      for (const f of untracked) {
        try {
          const abs = joinPath(repoRoot, f.path);
          const read = await window.spalestudio.fsReadFile(abs);
          if (!read || read.isBinary) { secWarnings.push(`${f.path}: binary or unreadable, skipped`); continue; }
          let body = read.content ?? '';
          if (body.length > REVIEW_UNTRACKED_FILE_CAP) { body = body.slice(0, REVIEW_UNTRACKED_FILE_CAP); secTruncated = true; }
          const lines = body.split('\n');
          parts.push([
            `diff --git a/${f.path} b/${f.path}`, 'new file mode 100644', '--- /dev/null', `+++ b/${f.path}`,
            `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`),
          ].join('\n'));
        } catch (err) {
          secWarnings.push(`${f.path}: ${errorMessage(err)}`);
        }
      }
      let diff = parts.join('\n');
      if (diff.length > REVIEW_SECTION_CAP) { diff = diff.slice(0, REVIEW_SECTION_CAP); secTruncated = true; }
      const red = redactSecrets(diff);
      if (red.redacted) redacted = true;
      if (secTruncated) truncated = true;
      sections.push({
        scope: 'untracked', paths: untracked.map((f) => f.path), diff: red.text,
        truncated: secTruncated, warnings: secWarnings, blockedPaths: [],
      });
    }
  }

  return {
    repoRoot, branch: status.branch, upstream: status.upstream, ahead: status.ahead, behind: status.behind,
    head, files: status.files, sections, blockedPaths, warnings, truncated, redacted,
  };
}


export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Git operation failed';
}

export function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  const w = Math.round(d / 7);
  if (w < 5) return `${w}w ago`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `${mo}mo ago` : `${Math.round(d / 365)}y ago`;
}


export function gitTabFolder(editorOpenRootPath: string | null | undefined, workspaceRootPath: string | null | undefined): string | null {
  const editor = (editorOpenRootPath ?? '').trim();
  if (editor) return editor;
  const workspace = (workspaceRootPath ?? '').trim();
  return workspace || null;
}

function pathKey(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\{2,}/g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function pathUnderRepo(repoRoot: string, path: string): boolean {
  if (!repoRoot || !path) return false;
  const r = pathKey(repoRoot);
  const p = pathKey(path);
  return p === r || (p.length > r.length && p.startsWith(r) && p[r.length] === '\\');
}

export function hookTouchedPath(event: Record<string, unknown> | null | undefined): string | null {
  if (!event || String(event.hook_event_name ?? '') !== 'PostToolUse') return null;
  const input = event.tool_input;
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  for (const key of ['file_path', 'notebook_path']) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

export const GIT_WATCH_DIR_CAP = 64;

export function gitWatchDirs(repoRoot: string, changedFiles: readonly string[], cap = GIT_WATCH_DIR_CAP): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (p: string) => {
    const k = pathKey(p);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(p);
  };
  push(repoRoot);
  push(joinPath(repoRoot, '.git'));
  push(joinPath(repoRoot, '.git/refs/heads'));
  for (const file of changedFiles) {
    if (out.length >= 3 + cap) break;
    const dir = dirname(file);
    push(dir ? joinPath(repoRoot, dir) : repoRoot);
  }
  return out;
}

export const GIT_REFRESH_DEBOUNCE_MS = 500;

type Cancel = () => void;
type Schedule = (fn: () => void, ms: number) => Cancel;
const defaultSchedule: Schedule = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

export class GitRefreshGate {
  private cancel: Cancel | null = null;
  private pending = false;
  private suspended = false;
  private disposed = false;

  constructor(
    private readonly run: () => void,
    private readonly delay = GIT_REFRESH_DEBOUNCE_MS,
    private readonly schedule: Schedule = defaultSchedule,
  ) {}

  signal(): void {
    if (this.disposed) return;
    if (this.suspended) { this.pending = true; return; }
    this.arm();
  }

  suspend(): void {
    this.suspended = true;
    if (this.cancel) { this.cancel(); this.cancel = null; this.pending = true; }
  }

  resume(): void {
    this.suspended = false;
    if (this.pending && !this.disposed) { this.pending = false; this.arm(); }
  }

  get armed(): boolean { return this.cancel !== null; }

  dispose(): void {
    this.disposed = true;
    if (this.cancel) { this.cancel(); this.cancel = null; }
    this.pending = false;
  }

  private arm(): void {
    if (this.cancel) this.cancel();
    this.cancel = this.schedule(() => { this.cancel = null; if (!this.disposed) this.run(); }, this.delay);
  }
}
