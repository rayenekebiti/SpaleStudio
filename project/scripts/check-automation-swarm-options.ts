import assert from 'node:assert/strict';
import { automationSwarmLaunchMode, automationSwarmSkillCatalogue, prepareSwarmOptions, validateSwarmOptions } from '../src/renderer/lib/automation-swarm-options';
import { AGENT_CLIS } from '../src/shared/agent-clis';
import { SKILL_BODY_MAX, SWARM_SKILLS } from '../src/renderer/lib/swarm/skills';
import additions from '../src/shared/automation-additions-swarm-options.json';

async function main() {
  const base = { rootPath: 'D:/fixture', agents: [{ agentType: 'codex' }] };
  const goodId = SWARM_SKILLS[0].id;
  assert.deepEqual(validateSwarmOptions(base), { paths: [], selection: { selectedSkills: [] } });
  for (const cli of AGENT_CLIS) {
    assert.equal(automationSwarmLaunchMode({ agentType: cli.id }), 'normal');
    if (cli.planModeFlag || cli.planModeEnv) assert.equal(automationSwarmLaunchMode({ agentType: cli.id, launchMode: 'plan' }), 'plan');
    else assert.throws(() => automationSwarmLaunchMode({ agentType: cli.id, launchMode: 'plan' }), /does not support/);
  }
  for (const agent of [{ agentType: '__proto__' }, { agentType: 'invented' }, { agentType: 'codex', launchMode: 'fullAccess' }]) assert.throws(() => automationSwarmLaunchMode(agent));
  const custom = { category: 'quality', title: 'Review exact diff', description: '', body: 'Read the diff and report one concrete risk.' };
  const selected = validateSwarmOptions({ ...base, selectedSkills: [goodId], customSkills: [custom, custom], skillOverrides: [{ id: goodId, body: 'Keep the scope explicit.' }] }).selection;
  assert.deepEqual(selected.selectedSkills, [goodId, 'custom-review-exact-diff', 'custom-review-exact-diff-2']);
  assert.equal(selected.customSkills?.[0].description, 'Written for this swarm');
  assert.equal(selected.customSkills?.[0].icon, 'pen');
  assert.equal(selected.skillOverrides?.[goodId], 'Keep the scope explicit.');
  assert.equal(SWARM_SKILLS[0].body, automationSwarmSkillCatalogue().skills[0].body);
  const catalogue = automationSwarmSkillCatalogue(); catalogue.skills[0].body = 'Mutated response';
  assert.notEqual(SWARM_SKILLS[0].body, catalogue.skills[0].body);
  for (const bad of [
    { selectedSkills: [goodId, goodId] }, { selectedSkills: ['__proto__'] }, { selectedSkills: ['unknown'] },
    { customSkills: [{ ...custom, id: goodId }] }, { customSkills: [{ ...custom, category: 'shell' }] },
    { customSkills: [{ ...custom, roles: ['coordinator'] }] }, { customSkills: [{ ...custom, body: 'x'.repeat(SKILL_BODY_MAX + 1) }] },
    { customSkills: Array.from({ length: 11 }, () => custom) },
    { skillOverrides: { [goodId]: 'Unbounded map' } }, { skillOverrides: [{ id: goodId, body: 'Unselected override' }] },
    { selectedSkills: [goodId], skillOverrides: [{ id: goodId, body: 'a' }, { id: goodId, body: 'b' }] },
    { selectedSkills: [goodId], skillOverrides: [{ id: goodId, body: 'a', command: 'run' }] },
  ]) assert.throws(() => validateSwarmOptions({ ...base, ...bad }));
  const conflicting = SWARM_SKILLS.find(skill => skill.conflictsWith?.some(id => SWARM_SKILLS.some(other => other.id === id)))!;
  assert.throws(() => validateSwarmOptions({ ...base, selectedSkills: [conflicting.id, conflicting.conflictsWith![0]] }), /conflict/);
  for (const paths of [
    ['D:/elsewhere/file.md'], ['D:/fixture/../outside.md'], ['D:/fixture/./file.md'], ['relative.md'],
    ['D:/fixture/a.md', 'd:\\fixture\\A.md'], Array.from({ length: 21 }, (_, i) => `D:/fixture/${i}.md`),
    [{ sourcePath: 'D:/fixture/file.md', stagedPath: 'D:/elsewhere' }], ['D:/fixture/a\0.md'],
  ]) assert.throws(() => validateSwarmOptions({ ...base, supportingKnowledge: paths }));
  const calls: Array<[string, ...unknown[]]> = [];
  const call = async (method: string, ...args: unknown[]) => { calls.push([method, ...args]); assert.equal(method, 'fsStat'); return { isFile: true, isDirectory: false, size: 8 * 1024 * 1024 }; };
  const prepared = await prepareSwarmOptions({ ...base, supportingKnowledge: ['D:/fixture/source.md'], customSkills: [custom] }, call);
  assert.deepEqual(prepared.supportingKnowledge, [{ sourcePath: 'D:/fixture/source.md', fileName: 'source.md', size: 8 * 1024 * 1024 }]);
  assert.deepEqual(calls, [['fsStat', 'D:/fixture/source.md']]);
  for (const stat of [null, { isFile: true, size: 8 * 1024 * 1024 + 1 }, { isDirectory: true, size: 10 }, { isFile: true, size: -1 }, { isFile: true, size: NaN }, { isFile: true, size: 0.5 }]) await assert.rejects(prepareSwarmOptions({ ...base, supportingKnowledge: ['D:/fixture/source.md'] }, async () => stat), /regular file/);
  await assert.rejects(prepareSwarmOptions({ ...base, supportingKnowledge: ['D:/fixture/source.md'] }, async () => { throw Error('Missing'); }), /Missing/);
  let touched = false;
  await assert.rejects(prepareSwarmOptions({ ...base, selectedSkills: ['unknown'], supportingKnowledge: ['D:/fixture/source.md'] }, async () => { touched = true; }), /exact built-in/);
  assert.equal(touched, false, 'invalid selections fail before native access');
  const create = additions.operations.find(op => op.name === 'swarm_create')!;
  const schema = create.inputSchema.properties as any;
  assert.equal(create.effect, 'mutate');
  assert.equal(create.confirmation, 'session-grant');
  assert.equal(schema.supportingKnowledge.items['x-project-path'], true);
  assert.equal(schema.supportingKnowledge.maxItems, 20);
  assert.equal(schema.customSkills.items.additionalProperties, false);
  assert.deepEqual(new Set(schema.selectedSkills.items.enum), new Set(SWARM_SKILLS.map(skill => skill.id)));
  assert.deepEqual(schema.agents.items.properties.launchMode.enum, ['normal', 'plan']);
  assert(!Object.hasOwn(schema.agents.items.properties, 'autoApprove'));
  const read = additions.operations.find(op => op.name === 'swarm_skill_catalogue')!;
  assert.equal(read.effect, 'read'); assert(!Object.hasOwn(read, 'confirmation'));
  console.log('PASS Swarm options: registry plan modes, bounded knowledge metadata, root traversal refusal, exact built-in skills, generated custom IDs, conflict checks, closed overrides and schema parity. No provider or app launched.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
