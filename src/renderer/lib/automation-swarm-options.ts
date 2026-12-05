import { AGENT_CLIS } from '../../shared/agent-clis';
import { withinRoot, pathKey } from './automation-contract';
import { CUSTOM_SKILL_ID_PREFIX, SKILL_BODY_MAX, SWARM_SKILLS, SWARM_SKILL_BY_ID, SWARM_SKILL_CATEGORIES, customSkillId, skillConflicts, type SwarmSkill } from './swarm/skills';
import type { SwarmKnowledgeFile, SwarmLaunchMode } from './swarm/types';

type Row = Record<string, unknown>;
type Selection = { supportingKnowledge: SwarmKnowledgeFile[]; selectedSkills: string[]; customSkills?: SwarmSkill[]; skillOverrides?: Record<string, string> };
const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Row, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value: unknown, max: number, empty = false): value is string => typeof value === 'string' && value.length <= max && (empty || !!value.trim()) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
const list = (value: unknown, max: number, label: string): unknown[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw Error(`${label} must be a bounded list of at most ${max} entries.`);
  return value;
};
const knownSkill = (id: unknown): id is string => typeof id === 'string' && Object.hasOwn(SWARM_SKILL_BY_ID, id);

export function automationSwarmLaunchMode(agent: unknown): SwarmLaunchMode {
  if (!object(agent) || typeof agent.agentType !== 'string') throw Error('Choose a registered Swarm provider.');
  const cli = AGENT_CLIS.find(entry => entry.id === agent.agentType);
  const mode = agent.launchMode === undefined ? 'normal' : agent.launchMode;
  if (!cli || !['normal', 'plan'].includes(String(mode))) throw Error('Choose normal or plan launch mode for a registered provider.');
  if (mode === 'plan' && !cli.planModeFlag && !cli.planModeEnv) throw Error(`${agent.agentType} does not support plan mode in this app.`);
  return mode as SwarmLaunchMode;
}

export function validateSwarmOptions(input: unknown): { paths: string[]; selection: Omit<Selection, 'supportingKnowledge'> } {
  if (!object(input) || typeof input.rootPath !== 'string' || !Array.isArray(input.agents) || !input.agents.length || input.agents.length > 8) throw Error('A Swarm root and one to eight agents are required.');
  input.agents.forEach(automationSwarmLaunchMode);
  const paths = list(input.supportingKnowledge, 20, 'Supporting knowledge').map(value => {
    if (typeof value !== 'string' || !value.length || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value) || /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(value) || !/^(?:[A-Za-z]:[\\/]|\/)/.test(value) || !withinRoot(value, input.rootPath as string)) throw Error('Supporting knowledge must name an exact file within the Swarm root.');
    return value;
  });
  if (new Set(paths.map(pathKey)).size !== paths.length) throw Error('Supporting knowledge files must be distinct.');
  const selectedSkills = list(input.selectedSkills, SWARM_SKILLS.length, 'Selected skills').map(id => {
    if (!knownSkill(id)) throw Error('Select exact built-in IDs from swarm_skill_catalogue.');
    return id;
  });
  if (new Set(selectedSkills).size !== selectedSkills.length) throw Error('Selected skill IDs must be distinct.');
  const customSkills: SwarmSkill[] = [];
  for (const entry of list(input.customSkills, 10, 'Custom skills')) {
    if (!object(entry) || !exact(entry, ['category', 'title', 'description', 'body']) || !SWARM_SKILL_CATEGORIES.includes(entry.category as any) || !text(entry.title, 80) || !text(entry.description, 240, true) || !text(entry.body, SKILL_BODY_MAX)) throw Error('Custom skills require a known category, title (80), description (240) and nonempty body (1200), with no extra fields.');
    const id = customSkillId(entry.title, customSkills.map(skill => skill.id));
    customSkills.push({ id, category: entry.category as SwarmSkill['category'], title: entry.title.trim(), description: entry.description.trim() || 'Written for this swarm', body: entry.body.trim(), icon: 'pen', custom: true });
    selectedSkills.push(id);
  }
  const overrides: Array<[string, string]> = [];
  for (const entry of list(input.skillOverrides, SWARM_SKILLS.length, 'Skill overrides')) {
    if (!object(entry) || !exact(entry, ['id', 'body']) || !knownSkill(entry.id) || !selectedSkills.includes(entry.id) || !text(entry.body, SKILL_BODY_MAX)) throw Error('Skill overrides require a selected built-in ID and nonempty body of at most 1200 characters.');
    if (overrides.some(([id]) => id === entry.id)) throw Error('Override each skill at most once.');
    overrides.push([entry.id, entry.body.trim()]);
  }
  const selection = { selectedSkills, ...(customSkills.length ? { customSkills } : {}), ...(overrides.length ? { skillOverrides: Object.fromEntries(overrides) } : {}) };
  const conflicts = skillConflicts(selection);
  if (conflicts.length) throw Error(`Selected skills conflict: ${conflicts.map(([a, b]) => `${a.id} / ${b.id}`).join(', ')}. Choose one from each pair.`);
  return { paths, selection };
}

export async function prepareSwarmOptions(input: unknown, call: (method: string, ...args: any[]) => Promise<any>): Promise<Selection> {
  const { paths, selection } = validateSwarmOptions(input);
  const supportingKnowledge: SwarmKnowledgeFile[] = [];
  for (const path of paths) {
    const stat = await call('fsStat', path);
    if (!stat?.isFile || stat.isDirectory || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > 8 * 1024 * 1024) throw Error('Each supporting knowledge source must be a regular file no larger than 8 MiB.');
    const fileName = path.replace(/\\/g, '/').split('/').at(-1)!;
    if (!fileName) throw Error('Supporting knowledge needs a file name.');
    supportingKnowledge.push({ sourcePath: path, fileName, size: stat.size });
  }
  return { supportingKnowledge, ...selection };
}

export function automationSwarmSkillCatalogue() {
  return { skills: structuredClone(SWARM_SKILLS), limits: { supportingKnowledge: 20, knowledgeFileBytes: 8 * 1024 * 1024, customSkills: 10, skillBodyCharacters: SKILL_BODY_MAX }, customIdPrefix: CUSTOM_SKILL_ID_PREFIX, customSkillsAutomaticallySelected: true };
}
