import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CLIS } from '../../../shared/agent-clis';
import { useCliCapsStore } from '../../stores/cli-caps-store';
import { budLaunch, effortOptions, modelOptions, permissionOptions } from './bud-launch';
import {
  CREW, budChoiceOf, budFromName, budIdOf, forgetBudChoice, freeName, nameKey, nextBud, readChoice, setBudChoice, settingsWords, useBudChoices,
} from './buds';
import type { AgentCliCapabilities } from '../../../shared/types';



assert.deepEqual(
  CREW.map((b) => [b.name, b.role, b.tone]),
  [
    ['Snooze', 'Night watch', '#6C7BE0'], ['Digby', 'Log digger', '#B6E36A'], ['Postie', 'Messenger', '#FFB26B'], ['Bricky', 'Builder', '#74BDF2'],
    ['Scoot', 'Explorer', '#6FD7A3'], ['Specs', 'Reviewer', '#FFD35C'], ['Checkers', 'Verifier', '#5CD0CF'], ['Cappy', 'Coordinator', '#E8503A'],
    ['Miumiu', 'Memory keeper', '#FFB8D2'],
  ],
  'the nine, in their order',
);
for (const bud of CREW) {
  assert.equal(bud.tries.length, 3, `${bud.name} is good at three things`);
  assert.ok(bud.line.endsWith('.') && bud.brief.endsWith('.'), `${bud.name} has whole sentences`);
  assert.ok(!/—/.test([bud.line, bud.brief, ...bud.tries].join(' ')), 'no em dash in product text');
}

const here = dirname(fileURLToPath(import.meta.url));
const art = (name: string) => join(here, '..', '..', 'assets', 'buds', `${name}.png`);
const picture = readFileSync(join(here, 'BudPicture.tsx'), 'utf8');
for (const bud of CREW) {
  assert.ok(existsSync(art(bud.id)), `${bud.id}.png is there`);
  assert.ok(picture.includes(`assets/buds/${bud.id}.png`), `${bud.id}.png is what is drawn`);
  const file = readFileSync(art(bud.id));
  assert.equal(file.readUInt32BE(16), 256, `${bud.id}.png is 256 wide`);
  assert.equal(file.readUInt32BE(20), 256, `${bud.id}.png is 256 high`);
  assert.ok(statSync(art(bud.id)).size < 40_000, `${bud.id}.png is compressed`);
}


assert.equal(budFromName('Morning sweep'), 'snooze');
assert.equal(budFromName('Log rake'), 'digby');
assert.equal(budFromName('Tool watch'), 'scoot');
assert.equal(budFromName('Main check'), 'checkers');
assert.equal(budFromName('Release notes'), 'postie');
assert.equal(budFromName('Security review'), 'specs');
assert.equal(budFromName('Sprint plan'), 'cappy');
assert.equal(budFromName('Fix the small bugs'), 'bricky');
assert.equal(budFromName('blogging'), budFromName('blogging'), 'the same name is always the same Bud');
assert.notEqual(budFromName('Catalog'), 'digby', 'a word inside a word is not that word');
assert.ok(CREW.some((b) => b.id === budFromName('Qwzx')), 'a name with no hint still gets one of the crew');
assert.equal(budFromName(''), budFromName('  '), 'nothing in a name is nothing');


assert.equal(freeName('Snooze', []), 'Snooze');
assert.equal(freeName('Snooze', ['snooze ']), 'Snooze 2', 'the shell compares without case or the spaces at the ends');
assert.equal(freeName('Snooze', ['Snooze', 'Snooze 2']), 'Snooze 3');
assert.equal(nameKey('  Crash RAKE '), 'crash rake');
assert.equal(nextBud([]), 'snooze');
assert.equal(nextBud(['snooze', 'digby']), 'postie');
assert.equal(nextBud(CREW.map((b) => b.id)), 'snooze', 'a full crew starts over');


assert.deepEqual(readChoice({ bud: 'nobody', model: 'bad value', effort: '; rm', permissions: 'root', tell: 'loudly' }), {}, 'nothing unreadable survives');
assert.deepEqual(readChoice(null), {});
assert.deepEqual(readChoice({ bud: 'specs', model: 'gpt-5.5/codex', effort: 'high', permissions: 'full', tell: 'never' }), { bud: 'specs', model: 'gpt-5.5/codex', effort: 'high', permissions: 'full', tell: 'never' });

assert.deepEqual(budChoiceOf('r1'), {}, 'an agent with no choice has none');
assert.equal(budIdOf({ id: 'r1', name: 'Log rake' }, useBudChoices.getState()), 'digby');
setBudChoice('r1', { bud: 'cappy', tell: 'problems' });
assert.equal(budIdOf({ id: 'r1', name: 'Log rake' }, useBudChoices.getState()), 'cappy', 'a choice outranks the name');
setBudChoice('r2', { bud: 'specs' });
assert.equal(budChoiceOf('r1').tell, 'problems', 'one agent does not disturb another');
forgetBudChoice('r1');
assert.deepEqual(budChoiceOf('r1'), {});
assert.equal(budChoiceOf('r2').bud, 'specs');

assert.equal(settingsWords({}), null, 'nothing changed says nothing');
assert.equal(settingsWords({ bud: 'specs' }), null, 'a face is not a setting');
assert.equal(settingsWords({ model: 'o', effort: 'high', permissions: 'ask', tell: 'never' }, 'Opus'), 'Model Opus, high effort, asks before acting, sends no notifications');


const option = (flag: string, choices: string[], patch = {}) => ({ flag, separator: ' ', choices, suggestions: [], help: '', source: 'help' as const, ...patch });
const caps = (cli: string, patch: Partial<AgentCliCapabilities>): AgentCliCapabilities => ({ cli, installed: true, ...patch });

assert.deepEqual(modelOptions(undefined), [], 'nothing heard yet offers nothing');
assert.deepEqual(modelOptions(caps('claude', {})), [], 'a CLI with no model flag offers none');
assert.deepEqual(modelOptions(caps('claude', { model: option('--model', ['a'], { suggestions: ['a', 'b'] }) })).map((m) => m.id), ['a', 'b']);
const named = caps('codex', {
  model: option('-c', [], { configKey: 'model' }), effort: option('-c', ['x'], { configKey: 'model_reasoning_effort' }),
  chat: { modelsSource: 'catalogue', models: [
    { id: 'big', label: 'Big', isDefault: true, efforts: [{ id: 'high', label: 'High' }] },
    { id: 'small', label: 'Small', efforts: [] },
  ] },
});
assert.deepEqual(modelOptions(named), [{ id: 'big', label: 'Big' }, { id: 'small', label: 'Small' }], 'a catalogue gives its own names');
assert.deepEqual(effortOptions(named, '').map((e) => e.id), ['high'], 'no model chosen: the default model\'s efforts');
assert.deepEqual(effortOptions(named, 'small'), [], 'a model with no efforts offers none');
assert.deepEqual(effortOptions(caps('opencode', { effort: option('--variant', ['x'], { via: 'env-config' }) }), ''), [], 'an effort kept in config needs a model');

assert.deepEqual(permissionOptions('claude').map((o) => o.id), ['', 'ask', 'full']);
for (const cli of AGENT_CLIS) assert.equal(permissionOptions(cli.id)[0].id, '', `${cli.id} can always stay on its own setting`);

Object.assign(globalThis, { window: { spalestudio: {} } });
const stored = (entry: AgentCliCapabilities) => useCliCapsStore.setState({ caps: { [entry.cli]: entry } });

const run = async (): Promise<void> => {
  assert.deepEqual(await budLaunch('claude', {}), { autoAccept: false }, 'nothing chosen is nothing added');
  assert.deepEqual(await budLaunch('claude', { bud: 'specs', tell: 'never' }), { autoAccept: false }, 'a face and a voice do not touch the launch');

  stored(caps('claude', { model: option('--model', ['opus']), effort: option('--effort', ['high']), permissionModes: ['manual'] }));
  assert.deepEqual(await budLaunch('claude', { model: 'opus' }), { launchArgs: ['--model', 'opus'], env: {}, autoAccept: false }, 'only what was chosen');
  assert.deepEqual((await budLaunch('claude', { effort: 'high', permissions: 'ask' })).launchArgs, ['--permission-mode', 'manual', '--effort', 'high']);
  const full = await budLaunch('claude', { permissions: 'full', model: 'opus' });
  assert.deepEqual(full.launchArgs, ['--dangerously-skip-permissions', '--model', 'opus']);
  assert.equal(full.autoAccept, true);

  stored(caps('codex', { model: option('-c', [], { configKey: 'model' }) }));
  assert.deepEqual((await budLaunch('codex', { model: 'big' })).launchArgs, ['-c', 'model=big'], 'a value that goes through a config key');
  assert.ok(!(await budLaunch('codex', { permissions: 'full' })).launchArgs?.includes('--dangerously-bypass-hook-trust'), 'Codex keeps its hook trust');

  stored(caps('opencode', { model: option('--model', ['m']), effort: option('--variant', ['v'], { via: 'env-config' }) }));
  const opencode = await budLaunch('opencode', { model: 'm', effort: 'v' });
  assert.deepEqual(opencode.launchArgs, ['--model', 'm']);
  assert.ok(opencode.env?.OPENCODE_CONFIG_CONTENT?.includes('"variant":"v"'), 'an effort kept in config goes to that process');

  stored(caps('claude', {}));
  await assert.rejects(budLaunch('claude', { model: 'opus' }), /nothing was started/, 'a setting that cannot be honoured stops the run');
  await assert.rejects(budLaunch('nobody', { permissions: 'full' }), /nothing was started/, 'as does a CLI with no way to run without asking');

  console.log('buds: all assertions passed');
};

void run().catch((error) => { console.error(error); process.exitCode = 1; });
