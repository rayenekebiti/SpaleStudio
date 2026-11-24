import { BUILTIN_SKILLS } from '../right-panel/skills-data';
import { buildShelfIndex, classifyInstalledCopy, normalizeCategory, parseSkillFile, serializeSkillFile, slugify,
  type InstalledSkillGroup, type InstalledSkillRow, type UserSkill } from './skills-library';

const imports = new Map<string, Promise<UserSkill>>();
const bodyKey = (text: string) => parseSkillFile(text).body.replace(/\r\n/g, '\n').trim();

export function importLocalSkill(group: InstalledSkillGroup, row: InstalledSkillRow, project: string,
  isCurrent: () => boolean, approvedSource?: { content: string; sha256: string; destinationSlug: string; beforeCreate: () => Promise<void>; createPrivate: (slug:string,content:string)=>Promise<{success:boolean;error?:string;path?:string}> }): Promise<UserSkill> {
  const slug = slugify(row.name);
  if (approvedSource && approvedSource.destinationSlug !== slug) return Promise.reject(new Error('The reviewed destination does not match this source. Use its suggested destination slug.'));
  const pending = imports.get(slug);
  if (pending) return approvedSource ? Promise.reject(new Error('This skill is already being imported. Wait for that import to finish.')) : pending;
  const assertCurrent = () => { if (!isCurrent()) throw new Error('The open folder changed. Choose the skill again.'); };
  const run = (async () => {
    assertCurrent();
    const source = approvedSource ? { ...approvedSource, success: true } : await window.spalestudio.skillsInstalledOperation({ action: 'read', name: row.name,
      scope: group.scope, program: group.program, project });
    assertCurrent();
    if (!source?.success || typeof source.content !== 'string' || !/^[a-f0-9]{64}$/i.test(source.sha256 ?? '')) {
      throw new Error(source?.error || 'Could not read this installed skill.');
    }
    if (row.sha256 && source.sha256 !== row.sha256) throw new Error('This skill changed. Refresh the list before adding it.');
    const files = await window.spalestudio.skillsList();
    assertCurrent();
    if (!Array.isArray(files)) throw new Error('Could not check your existing skills.');
    const index = buildShelfIndex({ builtinIds: BUILTIN_SKILLS.map(skill => skill.id), authoredSlugs: files.map(file => file.slug) });
    const parsed = parseSkillFile(source.content);
    const identities = [row.name, slug, parsed.meta.id, parsed.meta.name].filter(Boolean);
    if (identities.some(name => classifyInstalledCopy({ name, scope: group.scope, program: group.program }, index) !== 'other')) {
      throw new Error('This skill is already in Yours or Official.');
    }
    const body = bodyKey(source.content);
    if (!body) throw new Error('This skill has no instruction to copy.');
    if ([...BUILTIN_SKILLS, ...files].some(skill => typeof skill.content === 'string' && bodyKey(skill.content) === body)) {
      throw new Error('This instruction is already in Yours or Official.');
    }
    const now = new Date().toISOString();
    const category = normalizeCategory(parsed.meta.category);
    const record: Omit<UserSkill, 'path'> = { slug, title: parsed.meta.title || parsed.meta.name || row.title || row.name,
      description: parsed.meta.description || '', category: category === 'spaleskills' ? 'other' : category,
      author: parsed.meta.author || '', created: now, updated: now, published: 'draft', programs: approvedSource ? [] : ['spalestudio'], content: parsed.body };
    assertCurrent();
    if (approvedSource) { await approvedSource.beforeCreate(); assertCurrent(); }
    const result = approvedSource ? await approvedSource.createPrivate(slug,serializeSkillFile(record)) : await window.spalestudio.skillsCreate(slug, serializeSkillFile(record));
    if (!result?.success) throw new Error(result?.error || 'Could not add this skill to Yours.');
    return { ...record, path: result.path || slug + '.spaleskills' };
  })().finally(() => { imports.delete(slug); });
  imports.set(slug, run);
  return run;
}
