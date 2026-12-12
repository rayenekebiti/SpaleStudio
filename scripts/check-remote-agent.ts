import assert from 'node:assert/strict';
import { ATTACH_MOST_BYTES, ATTACH_PART_BYTES, attachmentName, rawBytes } from '../src/renderer/lib/attachment-name';
import { chatThreadItems, swarmChatItems, withFiles, type RemoteSwarm } from '../src/web/model';
import { tileSlashRows } from '../src/renderer/components/terminal/tile-model-chips';
import { slashAnswersInTerminal } from '../src/shared/cli-slash-commands';
import { slashRowsFor } from '../src/renderer/lib/cli-slash-commands';
import { accountChoices, pickAccount } from '../src/renderer/stores/cli-accounts-store';
import type { CliAccount } from '../src/shared/types';

// The pure parts of the agent's chat face on the web page (`agent.*`, `chat.*`, `swarm.*` in docs/protocol.md):
// what a file sent to an agent is called and how it travels, the "/" list the tile's composer has, the account chip
// by names only, and SpaleChat's and a Swarm's rows. The page itself is driven in check-web-client-browser.cjs.

const groups: string[] = [];

{
  // A part is a multiple of 3 bytes, so the base64 of the parts, joined, is the base64 of the file.
  assert.equal(ATTACH_PART_BYTES % 3, 0);
  const wire = ATTACH_PART_BYTES / 3 * 4;
  assert.ok(wire + 200 < 4 * 1024 * 1024, 'a part and its envelope fit in one message of the link (4 MiB)');
  const file = Buffer.alloc(ATTACH_PART_BYTES * 2 + 7);
  for (let i = 0; i < file.length; i++) file[i] = (i * 7919) % 251;
  const parts: string[] = [];
  for (let at = 0; at < file.length || at === 0; at += ATTACH_PART_BYTES) parts.push(file.subarray(at, at + ATTACH_PART_BYTES).toString('base64'));
  assert.equal(parts.length, 3);
  assert.ok(parts.slice(0, -1).every((part) => !part.includes('=') && rawBytes(part) === ATTACH_PART_BYTES), 'only the last part may be padded');
  assert.ok(Buffer.from(parts.join(''), 'base64').equals(file), 'the parts join into the very file');
  assert.equal(parts.reduce((sum, part) => sum + rawBytes(part), 0), file.length);
  for (const size of [0, 1, 2, 3, 4, 5]) assert.equal(rawBytes(Buffer.alloc(size).toString('base64')), size, `${size} bytes`);
  assert.equal(Math.ceil(ATTACH_MOST_BYTES / ATTACH_PART_BYTES), 11, 'a file of 20 MiB is 11 parts');
  groups.push('A file travels in parts of 2097150 bytes whose base64 joins into the file, each part one message under 4 MiB');
}

{
  // The name a file is kept under: one name in .spale/web-files/<id>/, never a path, on any computer.
  const cases: Array<[string, string]> = [
    ['notes.txt', 'notes.txt'],
    ['shop photo.png', 'shop-photo.png'],
    ['..\\..\\secrets.env', 'secrets.env'],
    ['../../../etc/passwd', 'passwd'],
    ['C:\\Users\\me\\Desktop\\plan.md', 'plan.md'],
    ['..', 'file'],
    ['', 'file'],
    ['   ', 'file'],
    ['CON', 'file-CON'],
    ['nul.txt', 'file-nul.txt'],
    ['com1', 'file-com1'],
    ['.env', 'env'],
    ['report (final)?.pdf', 'report-final-.pdf'],
    ['Übersicht – März.xlsx', 'bersicht-M-rz.xlsx'],
    ['日本語.txt', 'txt'],
  ];
  for (const [given, kept] of cases) assert.equal(attachmentName(given), kept, given);
  const long = attachmentName(`${'a'.repeat(300)}.tar.gz`);
  assert.ok(long.length <= 80 && long.endsWith('.tar.gz'), long);
  for (const [given] of cases) {
    const kept = attachmentName(given);
    assert.ok(/^[A-Za-z0-9._-]+$/.test(kept) && !kept.startsWith('.') && !kept.includes('..'), `${given} is kept as ${kept}`);
  }
  groups.push('A file is kept under one plain name: no folder, no "..", no name Windows keeps for itself, at most 80 characters');
}

{
  // Its path goes into the message as a file dropped on the terminal goes in.
  assert.equal(withFiles('Look at these.', ['C:\\shop\\a.txt', '"C:\\shop\\b c.png"']), 'Look at these. C:\\shop\\a.txt "C:\\shop\\b c.png"');
  assert.equal(withFiles('', ['C:\\shop\\a.txt']), 'C:\\shop\\a.txt');
  assert.equal(withFiles('Only words.', []), 'Only words.');
  assert.equal(withFiles('Only words.', ['']), 'Only words.');
  groups.push('A message names its files after its words, as the terminal gets a dropped file');
}

{
  // The "/" list: agent.commands answers with slashRowsFor, the very rows the tile's composer has; the page turns
  // /model and /effort into its chips with the tile's own tileSlashRows.
  const rows = slashRowsFor([{ cli: 'claude', cwd: 'C:\\shop', local: false }]);
  const names = rows.map((row) => row.name);
  for (const name of ['model', 'effort', 'clear', 'compact', 'context']) assert.ok(names.includes(name), `/${name} in ${names.join(' ')}`);
  const model = rows.find((row) => row.name === 'model')!;
  assert.equal(model.insert, '/model ', 'a command is written in, to be sent');
  const tile = tileSlashRows(rows, true, true, true);
  assert.deepEqual(tile.find((row) => row.name === 'model'), { id: 'model', name: 'model', title: '/model', detail: 'Switch the model for this agent' });
  assert.equal(tile.find((row) => row.name === 'effort')?.insert, undefined, '/effort opens the effort chip');
  assert.deepEqual(tileSlashRows(rows, false, true, true), rows, 'a CLI whose model is not chosen in SpaleStudio keeps its own /model');
  assert.equal(tileSlashRows(rows, true, false, true).find((row) => row.name === 'model')?.insert, '/model ', 'nor while there is no list to pick from');
  const codex = slashRowsFor([{ cli: 'codex', cwd: 'C:\\shop', local: false }]).map((row) => row.name);
  assert.ok(codex.includes('review') && !codex.includes('context'), 'each CLI has its own list');
  // Which command hands over to the terminal: the same test the tile makes after sending.
  assert.equal(slashAnswersInTerminal('claude', '/context', () => false), true);
  assert.equal(slashAnswersInTerminal('claude', 'Fix it.', () => false), false);
  assert.equal(slashAnswersInTerminal('claude', '/deploy-shop', (name) => name === 'deploy-shop'), false, 'a project\'s own command stays in the chat');
  groups.push('The "/" list is the tile composer\'s, with /model and /effort opening the chips as in the tile');
}

{
  // The account chip, by names only.
  const accounts = [
    { id: 'acct-work', cli: 'claude', name: 'Work', kind: 'apiKey', key: 'sk-example-not-a-key' },
    { id: 'acct-home', cli: 'codex', name: 'Home', kind: 'login' },
  ] as unknown as CliAccount[];
  const store = { accounts, active: {}, scopes: { 'tile-1': 'acct-work' }, ownNames: { claude: 'me@example.invalid' } };
  const chosen = accountChoices(store, 'claude', 'tile-1');
  assert.deepEqual(chosen, {
    chosen: 'acct-work',
    accounts: [
      { id: 'own', name: 'me@example.invalid', kind: 'login', isDefault: true },
      { id: 'acct-work', name: 'Work', kind: 'apiKey', isDefault: false },
    ],
  });
  assert.ok(!JSON.stringify(chosen).includes('sk-example'), 'no key goes out with an account');
  assert.equal(accountChoices(store, 'claude').chosen, 'own', 'with no scope, the default for new agents');
  assert.deepEqual(accountChoices({ ...store, ownNames: {} }, 'codex').accounts.map((a) => a.name), ['Codex login', 'Home']);
  const done: string[] = [];
  const picker = { active: { claude: 'acct-work' }, assign: async (scope: string, id: string | null) => { done.push(`assign ${scope} ${id}`); }, activate: async (cli: string, id: string | null) => { done.push(`activate ${cli} ${id}`); } };
  void pickAccount(picker, 'claude', 'tile-1', 'acct-work');
  void pickAccount(picker, 'claude', 'tile-1', 'own');
  void pickAccount(picker, 'claude', undefined, 'own');
  assert.deepEqual(done, ['assign tile-1 null', 'assign tile-1 own', 'activate claude null'], 'the default is kept as no choice of its own, as the chip in the window does');
  groups.push('The account chip lists names only, and a pick does what the window\'s chip does');
}

{
  // SpaleChat's rows: chat.read carries no approval's details, so a question is answered in the window.
  const items = chatThreadItems({
    items: [
      { id: 'a', kind: 'user', text: 'Write the notes.', title: null, at: 1, streaming: false },
      { id: 'b', kind: 'approval', text: 'Allow Bash?', title: 'Bash', at: 2, streaming: false },
      { id: 'c', kind: 'assistant', text: 'Here is a draft.', title: null, at: 3, streaming: true },
    ],
  });
  assert.deepEqual(items.map((item) => [item.id, item.kind, item.seq, item.streaming]), [['a', 'user', 0, false], ['c', 'assistant', 1, true]]);
  groups.push('SpaleChat\'s rows are its pane\'s, without a question the page cannot answer');
}

{
  // A Swarm's messages: the app keeps who wrote and to whom by label ('@operator', '@all', an agent's label).
  const swarm: RemoteSwarm = {
    workspaceId: 'sw-1', name: 'Checkout', rootPath: 'C:\\shop', goal: 'Make checkout work.', status: 'active', createdAt: 1,
    agents: [
      { id: 'ag-lead', label: 'Lead', role: 'coordinator', agentType: 'claude', status: 'running' },
      { id: 'ag-build', label: 'Builder', role: 'builder', agentType: 'codex', status: 'idle' },
    ],
    messages: [
      { id: 'm1', fromAgentId: '@operator', toAgentId: '@all', content: 'Start.', timestamp: 10, type: 'message' },
      { id: 'm2', fromAgentId: 'Lead', toAgentId: 'Builder', content: 'Build the form.', timestamp: 20_000, type: 'message' },
      { id: 'm3', fromAgentId: 'Builder', toAgentId: '@operator', content: 'Done.', timestamp: 40_000, type: 'worker_done' },
      { id: 'm4', fromAgentId: '@operator', toAgentId: 'Builder', content: 'Add a test.', timestamp: 60_000, type: 'message' },
      { id: 'm5', fromAgentId: 'ag-lead', toAgentId: '@all', content: 'Wrapping up.', timestamp: 80_000, type: 'message' },
    ],
  };
  const rows = swarmChatItems(swarm).map((item) => [item.kind, item.text]);
  assert.deepEqual(rows, [
    ['user', 'Start.'],
    ['note', 'From Lead to Builder'],
    ['assistant', 'Build the form.'],
    ['note', 'From Builder to you'],
    ['assistant', 'Done.'],
    ['note', 'From you to Builder'],
    ['user', 'Add a test.'],
    ['note', 'From Lead to everyone'],
    ['assistant', 'Wrapping up.'],
  ]);
  groups.push('A Swarm\'s messages read as its chat: what you sent on the right, who wrote to whom above each agent\'s');
}

console.log(`PASS ${groups.length} remote agent groups:\n- ${groups.join('\n- ')}`);
