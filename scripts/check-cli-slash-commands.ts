import assert from 'node:assert/strict';
import { AGENT_CLI_BY_ID } from '../src/shared/agent-clis';
import {
  CLAUDE_CHAT_HIDDEN, CLI_SLASH_COMMANDS, cliSlashCommands, findCliSlashCommand, slashAnswersInTerminal, slashCommandName,
} from '../src/shared/cli-slash-commands';
import { chatSlashRows, sharedSlashRows, terminalSlashRows } from '../src/renderer/lib/cli-slash-commands';
import { matchCommands } from '../src/renderer/components/chat/chat-assist';
import type { FoundSlashCommand } from '../src/shared/types';

const NAME = /^[a-z0-9?][a-z0-9:_.?-]*$/;
for (const [cli, commands] of Object.entries(CLI_SLASH_COMMANDS)) {
  assert.ok(AGENT_CLI_BY_ID[cli], `${cli} is an agent CLI SpaleStudio knows`);
  assert.ok(commands.length >= 15, `${cli} lists its commands`);
  const taken = new Set<string>();
  for (const command of commands) {
    for (const name of [command.name, ...(command.aliases ?? [])]) {
      assert.match(name, NAME, `${cli} /${name} is a name someone can type`);
      assert.ok(!taken.has(name), `${cli} /${name} is listed once`);
      taken.add(name);
    }
    assert.ok(command.detail.length >= 8 && command.detail.length <= 90 && !/[.:]$/.test(command.detail), `${cli} /${command.name} says what it does in one short line`);
    assert.ok(!command.hint || command.hint.length <= 80, `${cli} /${command.name} has a short argument hint`);
  }
}
assert.deepEqual(cliSlashCommands('nothing'), []);
assert.deepEqual(cliSlashCommands('toString'), [], 'an object key is not a CLI');
assert.equal(findCliSlashCommand('claude', 'RESET')?.name, 'clear', 'an alias finds its command');
assert.equal(findCliSlashCommand('codex', 'usage')?.name, 'usage');
assert.equal(findCliSlashCommand('claude', 'nope'), undefined);
for (const name of CLAUDE_CHAT_HIDDEN) assert.match(name, NAME);

assert.equal(slashCommandName('/usage'), 'usage');
assert.equal(slashCommandName('  /model opus  '), 'model');
assert.equal(slashCommandName('/team/review now'), 'team/review');
assert.equal(slashCommandName('/git:commit'), 'git:commit');
assert.equal(slashCommandName('/usr/bin/'), null, 'a path is not a command');
assert.equal(slashCommandName('/'), null);
assert.equal(slashCommandName('see /usage'), null);
assert.equal(slashCommandName('/usage\nand then this'), null, 'a command stands alone');

assert.equal(slashAnswersInTerminal('claude', '/usage'), true, 'its panel is drawn in the terminal');
assert.equal(slashAnswersInTerminal('claude', '/cost'), true);
assert.equal(slashAnswersInTerminal('claude', '/compact keep the plan'), false, 'it works inside the conversation');
assert.equal(slashAnswersInTerminal('claude', '/model'), true, 'alone it opens a picker');
assert.equal(slashAnswersInTerminal('claude', '/model opus'), false, 'with a value it only switches');
assert.equal(slashAnswersInTerminal('claude', '/settings'), true, 'an alias follows its command');
assert.equal(slashAnswersInTerminal('claude', '/my-team:ship'), false, 'a plugin command is a prompt');
assert.equal(slashAnswersInTerminal('claude', '/ship-it'), true, 'an unknown command can only answer in the terminal');
assert.equal(slashAnswersInTerminal('claude', '/ship-it', name => name === 'ship-it'), false, 'a command found on this computer is a prompt');
assert.equal(slashAnswersInTerminal('cline', '/anything'), true);
assert.equal(slashAnswersInTerminal('claude', 'plain words'), false);

const extra: FoundSlashCommand[] = [
  { name: 'compact', detail: 'Free up context', hint: '<instructions>', source: 'cli' },
  { name: 'heapdump', detail: 'internal', hint: '', source: 'cli' },
  { name: 'deploy-site', detail: 'Deploy this project', hint: '[branch]', source: 'project' },
  { name: 'pdf', detail: 'Work with PDF files', hint: '', source: 'skill' },
  { name: 'model', detail: 'Switch model', hint: '', source: 'cli' },
  { name: 'reset', detail: 'A custom command under a built-in alias', hint: '', source: 'user' },
];
const terminal = terminalSlashRows('claude', extra);
const named = (rows: Array<{ name?: string }>) => rows.map(row => row.name);
assert.equal(terminal.length, cliSlashCommands('claude').length + 2, 'what this computer adds comes after the built-in commands, once');
assert.deepEqual(named(terminal).slice(-2), ['deploy-site', 'pdf']);
assert.deepEqual(terminal.find(row => row.name === 'usage'), { id: '/usage', name: 'usage', title: '/usage', insert: '/usage ', detail: 'Session cost, plan limits and activity', shows: 'terminal' });
assert.equal(terminal.find(row => row.name === 'model')?.shows, 'picker');
assert.equal(terminal.find(row => row.name === 'compact')?.shows, undefined);
assert.equal(terminal.find(row => row.name === 'deploy-site')?.hint, '[branch]');
assert.equal(terminal.find(row => row.name === 'compact')?.hint, '[instructions]', 'the built-in hint is kept');
assert.deepEqual(named(terminalSlashRows('cline', [])), [], 'a CLI with no known list offers nothing made up');

assert.deepEqual(named(chatSlashRows('claude', extra)), ['compact', 'deploy-site', 'pdf', 'reset'], 'a chat without a terminal offers only what the CLI can run that way');
assert.deepEqual(chatSlashRows('claude', []), [], 'nothing is offered before the CLI has answered');
assert.deepEqual(chatSlashRows('codex', extra), [], 'a chat protocol that reads "/" as words offers none');

const both = sharedSlashRows([
  { label: 'Claude Code', rows: terminalSlashRows('claude', []) },
  { label: 'Codex', rows: terminalSlashRows('codex', []) },
]);
assert.equal(both.find(row => row.name === 'compact')?.only, undefined, 'a command every agent has says nothing more');
assert.equal(both.find(row => row.name === 'ultrareview')?.only, 'Claude Code');
assert.equal(both.find(row => row.name === 'worktree')?.only, 'Codex');
assert.equal(both.find(row => row.name === 'review')?.shows, 'terminal', 'one agent answering in its terminal is enough to say so');
assert.equal(new Set(named(both)).size, both.length);
assert.deepEqual(sharedSlashRows([]), []);

// Typing narrows the list letter by letter, the name's own start first.
const first = (query: string, count = 3) => matchCommands(terminal, query).slice(0, count).map(row => row.name);
assert.equal(matchCommands(terminal, '').length, terminal.length);
assert.ok(matchCommands(terminal, 'u').length > matchCommands(terminal, 'us').length && matchCommands(terminal, 'us').length > matchCommands(terminal, 'usa').length);
assert.deepEqual(first('us', 2), ['usage', 'usage-credits']);
assert.deepEqual(first('usage', 1), ['usage']);
assert.deepEqual(first('settings', 1), ['config'], 'an alias finds its command');
assert.deepEqual(first('cred', 1), ['usage-credits'], 'a later word of the name counts');
assert.deepEqual(first('rvw', 1), ['code-review'], 'letters in order still find a name');
assert.ok(matchCommands(terminal, 'qqqq').length === 0);
assert.ok(matchCommands(terminal, 'us').every(row => /u.*s/.test([row.name, ...(row.aliases ?? [])].join(' '))), 'two letters are looked for in the names only');
assert.deepEqual(matchCommands(terminal, 'context window').map(row => row.name), ['context'], 'a longer word is looked for in the descriptions too');
const starts = matchCommands(terminal, 'co');
assert.ok(starts.findIndex(row => row.name === 'compact') < starts.findIndex(row => row.name === 'autocompact'), 'a name that starts with the letters comes before one that only contains them');

console.log(`All CLI slash command checks passed (${Object.values(CLI_SLASH_COMMANDS).reduce((sum, list) => sum + list.length, 0)} commands across ${Object.keys(CLI_SLASH_COMMANDS).length} CLIs).`);
