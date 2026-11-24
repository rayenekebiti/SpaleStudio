import { SKILL_DRAG_MIME, type Skill } from '../right-panel/skills-data';


export const SKILL_EXT = '.spaleskills';


export const SKILL_CATEGORIES = [
  'uncategorized', 'security', 'building', 'research', 'growth',
  'workflow', 'memory', 'quality', 'ops', 'analysis', 'other',
  'spaleskills',
] as const;

export type SkillCategoryKey = (typeof SKILL_CATEGORIES)[number];

export const FORM_CATEGORIES: SkillCategoryKey[] = [
  'uncategorized', 'security', 'building', 'research', 'growth', 'workflow', 'other',
];

export const SPALE_CATEGORY: SkillCategoryKey = 'spaleskills';

const CATEGORY_LABELS: Record<string, string> = {
  spaleskills: 'SpaleSkills',
  uncategorized: 'Uncategorized',
  security: 'Security',
  building: 'Building',
  research: 'Research',
  growth: 'Growth',
  workflow: 'Workflow',
  memory: 'Memory',
  quality: 'Quality',
  ops: 'Ops',
  analysis: 'Analysis',
  other: 'Other',
};

const CATEGORY_TONES: Record<string, string> = {
  spaleskills: 'color-mix(in srgb, var(--accent) 72%, var(--purple))',
  security: 'var(--danger)',
  building: 'var(--accent)',
  research: 'var(--info)',
  growth: 'var(--success)',
  workflow: 'var(--warning)',
  memory: 'var(--purple)',
  quality: 'var(--cyan)',
  ops: 'color-mix(in srgb, var(--warning) 62%, var(--danger))',
  analysis: 'color-mix(in srgb, var(--info) 58%, var(--purple))',
  other: 'var(--text-tertiary)',
  uncategorized: 'var(--text-tertiary)',
};

export function normalizeCategory(raw: string | undefined | null): SkillCategoryKey {
  const key = String(raw ?? '').trim().toLowerCase();
  return (SKILL_CATEGORIES as readonly string[]).includes(key)
    ? (key as SkillCategoryKey)
    : 'other';
}

export function categoryLabel(raw: string): string {
  const key = String(raw ?? '').trim().toLowerCase();
  return CATEGORY_LABELS[key] ?? (raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Other');
}

export function categoryTone(raw: string): string {
  return CATEGORY_TONES[String(raw ?? '').trim().toLowerCase()] ?? 'var(--text-tertiary)';
}


export type SkillStatus = 'draft' | 'pending' | 'approved' | 'rejected';

const STATUSES: SkillStatus[] = ['draft', 'pending', 'approved', 'rejected'];

export function parsePrograms(raw: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? '').split(',')) {
    const name = part.trim().toLowerCase();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

export interface UserSkill {
  slug: string;
  path: string;
  title: string;
  description: string;
  category: SkillCategoryKey;
  author: string;
  created: string;
  updated: string;
  published: SkillStatus;
  programs: string[];
  content: string;
}

export function slugify(title: string): string {
  const s = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return s || 'skill';
}


function yamlEscape(value: string): string {
  const v = value ?? '';
  if (v === '') return '';
  const risky = /[:#"']|[\r\n]|^\s|\s$|^[-?[\]{}&*!|>%@]/.test(v);
  if (!risky) return v;
  const body = v
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n');
  return `"${body}"`;
}

function yamlUnescape(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

export function parseSkillFile(text: string): { meta: Record<string, string>; body: string } {
  const norm = text.replace(/^\uFEFF/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(norm);
  if (!m) return { meta: {}, body: norm };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    meta[line.slice(0, at).trim().toLowerCase()] = yamlUnescape(line.slice(at + 1));
  }
  return { meta, body: norm.slice(m[0].length) };
}

export function serializeSkillFile(s: Omit<UserSkill, 'path'>): string {
  const head = [
    '---',
    `title: ${yamlEscape(s.title)}`,
    `description: ${yamlEscape(s.description)}`,
    `category: ${s.category}`,
    ...(s.programs.length ? [`program: ${s.programs.join(', ')}`] : []),
    `author: ${yamlEscape(s.author)}`,
    `created: ${s.created}`,
    `updated: ${s.updated}`,
    `published: ${s.published}`,
    '---',
  ].join('\n');
  const body = s.content.replace(/^\r?\n+/, '');
  return `${head}\n${body}${body.endsWith('\n') ? '' : '\n'}`;
}

function skillFromText(slug: string, path: string, text: string, modifiedAt: number): UserSkill {
  const { meta, body } = parseSkillFile(text);
  const stamp = modifiedAt ? new Date(modifiedAt).toISOString() : new Date().toISOString();
  const status = String(meta.published ?? '').toLowerCase() as SkillStatus;
  return {
    slug,
    path,
    title: meta.title || slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: meta.description || '',
    category: normalizeCategory(meta.category),
    author: meta.author || '',
    created: meta.created || stamp,
    updated: meta.updated || stamp,
    published: STATUSES.includes(status) ? status : 'draft',
    programs: parsePrograms(meta.program),
    content: body,
  };
}


export async function listUserSkills(): Promise<UserSkill[]> {
  let records;
  try {
    records = await window.spalestudio.skillsList();
  } catch {
    return [];
  }
  return (records ?? [])
    .map((r) => skillFromText(r.slug, r.path, r.content, r.modifiedAt))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function userSkillExists(slug: string): Promise<boolean> {
  try {
    const records = await window.spalestudio.skillsList();
    return (records ?? []).some((r) => r.slug === slug);
  } catch {
    return false;
  }
}

export async function writeUserSkill(s: Omit<UserSkill, 'path'>): Promise<string> {
  const res = await window.spalestudio.skillsWrite(s.slug, serializeSkillFile(s));
  if (!res?.success) throw new Error(res?.error || 'Could not save the skill file.');
  return res.path ?? s.slug + SKILL_EXT;
}

export async function deleteUserSkill(slug: string): Promise<boolean> {
  try {
    const res = await window.spalestudio.skillsDelete(slug);
    return !!res?.success;
  } catch {
    return false;
  }
}


declare module '../../../shared/types' {
  interface IpcApi {
    skillsScanInstalled: (projectPath: string) => Promise<Array<{
      scope: string;
      program: string;
      name: string;
      title: string;
      path: string;
      root: string;
      modifiedMs: number;
      sha256?: string; bodySha256?: string; bytes?: number; version?: string; uninstallable?: boolean;
    }>>;
  }
}

export type InstalledScope = 'user' | 'project';

export interface InstalledSkillRecord {
  sha256?: string; bodySha256?: string; bytes?: number; version?: string; uninstallable?: boolean;
  scope: InstalledScope;
  program: string;
  name: string;
  title: string;
  path: string;
  root: string;
  modifiedMs: number;
}

export interface InstalledSkillRow {
  sha256?: string; bodySha256?: string; bytes?: number; version?: string; uninstallable?: boolean;
  name: string;
  title: string;
  path: string;
  modifiedMs: number;
  placed: boolean;
}

export interface InstalledSkillGroup {
  key: string;
  scope: InstalledScope;
  program: string;
  label: string;
  root: string;
  rows: InstalledSkillRow[];
}

export const INSTALLED_ROOTS: ReadonlyArray<{
  scope: InstalledScope;
  program: string;
  label: string;
}> = [
  { scope: 'user', program: 'spalestudio', label: 'SpaleStudio' },
  { scope: 'user', program: 'claude', label: 'Claude Code' },
  { scope: 'project', program: 'claude', label: 'Claude Code, in the open folder' },
  { scope: 'project', program: 'agents', label: 'Agents, in the open folder' },
];

function installedKey(scope: string, program: string): string {
  return `${scope}/${program}`;
}

function coerceRecord(raw: unknown): InstalledSkillRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const program = typeof r.program === 'string' ? r.program.trim().toLowerCase() : '';
  const scope = r.scope === 'project' ? 'project' : 'user';
  if (!name || !program) return null;
  const modified = typeof r.modifiedMs === 'number' && Number.isFinite(r.modifiedMs) ? r.modifiedMs : 0;
  return {
    scope,
    program,
    name,
    title: typeof r.title === 'string' ? r.title.trim() : '',
    path: typeof r.path === 'string' ? r.path : '',
    root: typeof r.root === 'string' ? r.root : '',
    modifiedMs: modified > 0 ? modified : 0,
    sha256: typeof r.sha256 === 'string' && /^[a-f0-9]{64}$/.test(r.sha256) ? r.sha256 : undefined,
    bodySha256: typeof r.bodySha256 === 'string' && /^[a-f0-9]{64}$/.test(r.bodySha256) ? r.bodySha256 : undefined,
    version: typeof r.version === 'string' ? r.version : undefined,
    bytes: typeof r.bytes === 'number' ? r.bytes : undefined,
    uninstallable: r.uninstallable === true,
  };
}

export type InstalledScan =
  | { ok: true; rows: InstalledSkillRecord[] }
  | { ok: false };

export async function readInstalledSkills(projectPath: string): Promise<InstalledScan> {
  let raw: unknown;
  try {
    raw = await window.spalestudio.skillsScanInstalled(projectPath ?? '');
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(raw)) return { ok: false };
  const rows: InstalledSkillRecord[] = [];
  for (const entry of raw) {
    const rec = coerceRecord(entry);
    if (rec) rows.push(rec);
  }
  return { ok: true, rows };
}

export function groupInstalledSkills(records: InstalledSkillRecord[]): InstalledSkillGroup[] {
  const claudeNames = new Set(
    records.filter((r) => r.scope === 'user' && r.program === 'claude').map((r) => r.name),
  );

  const groups = new Map<string, InstalledSkillGroup>();
  const order: string[] = INSTALLED_ROOTS.map((r) => installedKey(r.scope, r.program));

  for (const rec of records) {
    if (!rec.name || !rec.name.trim() || !rec.program) continue;

    const key = installedKey(rec.scope, rec.program);
    let group = groups.get(key);
    if (!group) {
      const known = INSTALLED_ROOTS.find((r) => r.scope === rec.scope && r.program === rec.program);
      group = {
        key,
        scope: rec.scope,
        program: rec.program,
        label: known?.label ?? rec.program,
        root: rec.root,
        rows: [],
      };
      groups.set(key, group);
      if (!order.includes(key)) order.push(key);
    }
    const placed = rec.scope === 'user' && rec.program === 'spalestudio' && claudeNames.has(rec.name);
    const already = group.rows.find((row) => row.name === rec.name);
    if (already) {
      if (rec.modifiedMs > already.modifiedMs) {
        already.title = rec.title;
        already.path = rec.path;
        already.modifiedMs = rec.modifiedMs;
        already.sha256 = rec.sha256; already.bodySha256 = rec.bodySha256;
        already.bytes = rec.bytes; already.version = rec.version; already.uninstallable = rec.uninstallable;
      }
      already.placed = already.placed || placed;
      continue;
    }
    group.rows.push({
      name: rec.name,
      title: rec.title,
      path: rec.path,
      modifiedMs: rec.modifiedMs,
      sha256: rec.sha256, bodySha256: rec.bodySha256, bytes: rec.bytes, version: rec.version, uninstallable: rec.uninstallable,
      placed,
    });
  }

  const out: InstalledSkillGroup[] = [];
  for (const key of order) {
    const group = groups.get(key);
    if (!group || group.rows.length === 0) continue;
    group.rows.sort((a, b) => a.name.localeCompare(b.name));
    out.push(group);
  }
  return out;
}

export function installedSubtitle(row: InstalledSkillRow): string {
  const title = row.title.trim();
  if (!title) return '';
  return title.toLowerCase() === row.name.trim().toLowerCase() ? '' : title;
}

export function countInstalled(groups: InstalledSkillGroup[]): number {
  return groups.reduce((n, g) => n + g.rows.length, 0);
}


export type InstalledShelf = 'official' | 'yours' | 'other';

const SPALE_PREFIX = 'spale-';

export interface ShelfCatalogue {
  builtinIds: Iterable<string>;
  authoredSlugs: Iterable<string>;
}

export interface ShelfIndex {
  official: Set<string>;
  yours: Set<string>;
}

export function buildShelfIndex(cat: ShelfCatalogue): ShelfIndex {
  const official = new Set<string>();
  for (const id of cat.builtinIds) official.add(id.toLowerCase());
  const yours = new Set<string>();
  for (const slug of cat.authoredSlugs) yours.add(slug.toLowerCase());
  return { official, yours };
}

export function classifyInstalledCopy(
  copy: { name: string; scope: InstalledScope; program: string },
  index: ShelfIndex,
): InstalledShelf {
  const name = copy.name.trim().toLowerCase();
  if (index.official.has(name)) return 'official';
  if (index.yours.has(name)) return 'yours';
  if (name.startsWith(SPALE_PREFIX)) return 'official';
  if (copy.scope === 'user' && copy.program === 'spalestudio') return 'yours';
  return 'other';
}

export function filterInstalledGroups(
  groups: InstalledSkillGroup[],
  shelf: InstalledShelf,
  index: ShelfIndex,
): InstalledSkillGroup[] {
  const out: InstalledSkillGroup[] = [];
  for (const group of groups) {
    const rows = group.rows.filter(
      (row) => classifyInstalledCopy({ name: row.name, scope: group.scope, program: group.program }, index) === shelf,
    );
    if (rows.length) out.push({ ...group, rows });
  }
  return out;
}

export function homeFromInstalled(records: InstalledSkillRecord[]): string {
  for (const rec of records) {
    if (rec.scope !== 'user') continue;
    const tail = rec.program === 'spalestudio' ? '.spalecontest' : rec.program === 'claude' ? '.claude' : '';
    if (!tail) continue;
    const m = new RegExp(`^(.*)[\\\\/]\\${tail}[\\\\/]skills$`).exec(rec.root);
    if (m && m[1]) return m[1];
  }
  return '';
}

export function shortenRoot(root: string, home: string): string {
  if (!root || !home) return root;
  if (root.toLowerCase() === home.toLowerCase()) return '~';
  if (root.length <= home.length) return root;
  if (root.slice(0, home.length).toLowerCase() !== home.toLowerCase()) return root;
  const next = root.charAt(home.length);
  if (next !== '\\' && next !== '/') return root;
  return `~${root.slice(home.length)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatModifiedDate(ms: number, now: Date = new Date()): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.getDate();
  const month = MONTHS[d.getMonth()] ?? '';
  if (!month) return '';
  return d.getFullYear() === now.getFullYear()
    ? `${day} ${month}`
    : `${day} ${month} ${d.getFullYear()}`;
}

export function countPhases(content: string): number {
  const headings = content.match(/^##[ \t]+\S/gm);
  if (headings && headings.length > 0) return headings.length;
  const numbered = content.match(/^[ \t]*\d+\.[ \t]+\S/gm);
  if (numbered && numbered.length > 0) return numbered.length;
  const bullets = content.match(/^[ \t]*[-*][ \t]+\S/gm);
  if (bullets && bullets.length > 0) return bullets.length;
  return 1;
}

export function phaseLabel(n: number): string {
  return n === 1 ? '1 phase' : `${n} phases`;
}

export const MAX_PHASE_SEGMENTS = 7;


export function userSkillDragId(slug: string): string {
  return `file:${slug}`;
}

export function userSkillAsDragSkill(s: UserSkill): Skill {
  return {
    id: userSkillDragId(s.slug),
    title: s.title,
    description: s.description,
    category: categoryLabel(s.category),
    content: s.content,
    source: 'user',
  };
}

export { SKILL_DRAG_MIME };

export const NEW_SKILL_TEMPLATE = [
  '# Skill name',
  '',
  '## Phase 1',
  '- Step',
  '- Step',
  '',
  '## Phase 2',
  '- Step',
  '- Step',
].join('\n');
