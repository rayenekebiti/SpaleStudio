#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addressees, answerTo, catchUp, completeMention, deliveryRef, deliveryText, mentionAt, mentionChoices, roomMembers, settled, threadBusy, threadTitle,
  type RoomEntry, type RoomMember, type RoomThread,
} from '../src/renderer/lib/group-chat-model';

const cliName = (cli: string) => ({ claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' }[cli] ?? cli);

const room = roomMembers([
  { id: 'a', name: 'Luna', cliId: 'claude' }, { id: 'b', name: 'Rey', cliId: 'codex' },
  { id: 'c', name: 'Iris', cliId: 'claude' }, { id: 'd', name: 'Claude Code', cliId: 'claude' },
], cliName);
assert.deepEqual(room.map((m) => m.name), ['Luna', 'Rey', 'Iris', 'Claude Code'], 'a tile\'s name is its agent\'s name in the room');
const twins = roomMembers([{ id: '1', name: 'Claude', cliId: 'claude' }, { id: '2', name: 'claude', cliId: 'claude' }, { id: '3', name: '  ', cliId: 'codex' }, { id: '4', cliId: 'codex' }], cliName);
assert.deepEqual(twins.map((m) => m.name), ['Claude', 'claude 2', 'Codex', 'Codex 2'], 'two that share a name are told apart, and an unnamed one goes by its CLI');

const to = (text: string, members: RoomMember[] = room) => { const found = addressees(text, members); return `${found.how}:${found.ids.join('')}`; };

assert.equal(to('what is everyone working on?'), 'unnamed:abcd', 'nobody named: it goes to everyone, and says it was by default');
assert.equal(to('@everyone stop what you are doing'), 'everyone:abcd');
assert.equal(to('@all status?'), 'everyone:abcd');
assert.equal(to('@svi javite se'), 'everyone:abcd', '"svi" is everyone as the owner writes it');
assert.equal(to('@Luna and @everyone look'), 'everyone:abcd', 'the whole room outranks a tag beside it');
assert.equal(to('Everyone, pull master first'), 'everyone:abcd', 'the room called at the start of a message');
assert.equal(to('Svi: status'), 'everyone:abcd');
assert.equal(to('@everyones not a tag'), 'unnamed:abcd', 'a longer word is not the tag');

assert.equal(to('@Luna fix the header'), 'tagged:a');
assert.equal(to('@luna and @REY please review'), 'tagged:ab', 'a tag is not case-sensitive, and several may be given');
assert.equal(to('ask @Rey, then tell Iris'), 'tagged:b', 'once someone is tagged, a name merely written addresses nobody');
assert.equal(to('@Claude Code run the tests'), 'tagged:d', 'a name of two words is tagged as it is written');
assert.equal(to('@claude-code run the tests'), 'tagged:d', 'or with a hyphen');
assert.equal(to('@claude run the tests'), 'tagged:d', 'or by its first word, when that is nobody else\'s');
assert.equal(to('mail me at alex@example.com'), 'unnamed:abcd', 'an address is not a tag');
assert.equal(to('@Lunatic is not Luna\'s tag'), 'named:a', 'a longer word is not the tag; the name written after it still names her');
assert.equal(to('@nobody here'), 'unnamed:abcd', 'a tag for no one in the room addresses no one');
assert.equal(to('@claude hi', twins), 'tagged:1', 'with two Claudes, the tag is the one named exactly so');
assert.equal(to('@claude 2 hi', twins), 'tagged:2', 'and the longer name wins where both stand');
assert.equal(to('@codex hi', twins), 'tagged:3');

assert.equal(to('Luna, look at what Rey wrote'), 'named:a', 'called at the start, the message is hers though it names another');
assert.equal(to('Luna and Rey: split the work'), 'named:ab', 'several may be called');
assert.equal(to('luna i rey, podelite posao'), 'named:ab', '"i" joins names as "and" does');
assert.equal(to('Rey wrote this, Luna should check it'), 'named:ab', 'not called at the start: everyone named hears it');
assert.equal(to('can iris take the tests?'), 'named:c', 'a name anywhere, in any case');
assert.equal(to('the lunar module and reyes'), 'unnamed:abcd', 'only whole words are names');
assert.equal(to('claude code should run this'), 'named:d', 'a name of two words, written');
assert.equal(to('Iris: status?'), 'named:c');

assert.deepEqual(mentionAt('hey @lu', 7), { from: 4, query: 'lu' });
assert.deepEqual(mentionAt('@', 1), { from: 0, query: '' }, 'a bare @ offers everyone and every member');
assert.equal(mentionAt('hey lu', 6), null);
assert.equal(mentionAt('a@lu', 4), null, 'an @ inside a word is not a tag');
assert.equal(mentionAt('@luna done', 10), null, 'the caret is past the tag');
assert.deepEqual(mentionChoices('', room).map((c) => c.label), ['everyone', 'Luna', 'Rey', 'Iris', 'Claude Code']);
assert.deepEqual(mentionChoices('ev', room).map((c) => c.label), ['everyone']);
assert.deepEqual(mentionChoices('sv', room).map((c) => c.label), ['everyone'], '"svi" finds everyone too');
assert.deepEqual(mentionChoices('r', room).map((c) => c.label), ['Rey', 'Iris'], 'names that start with it first, then names that hold it');
assert.deepEqual(mentionChoices('code', room).map((c) => c.label), ['Claude Code']);
assert.deepEqual(mentionChoices('zzz', room), []);
assert.deepEqual(mentionChoices('', [room[0]]).map((c) => c.label), ['Luna'], 'a room of one has no everyone');
assert.deepEqual(completeMention('hey @lu there', { from: 4, query: 'lu' }, 7, 'Luna'), { text: 'hey @Luna there', caret: 10 });
assert.deepEqual(completeMention('@', { from: 0, query: '' }, 1, 'everyone'), { text: '@everyone ', caret: 10 });
assert.equal(to(completeMention('@cl', { from: 0, query: 'cl' }, 3, 'Claude Code').text + 'go'), 'tagged:d', 'a completed tag addresses who it names');

const told = deliveryText({ me: room[0], members: room, toIds: ['a', 'b'], everyone: false, text: '  split the header work  ', ref: 'g-abc123', since: [], cliName });
assert.equal(told, '[Group chat. Your name here is Luna. Also in the room: Rey (Codex), Iris (Claude Code), Claude Code (Claude Code). This message is for you and Rey. Ref g-abc123]\nsplit the header work',
  'one line: its own name, who else is here, who the message is for; then the message');
assert.match(deliveryText({ me: room[1], members: room, toIds: ['a', 'b', 'c', 'd'], everyone: true, text: 'status', ref: 'g-1', since: [], cliName }), /Your name here is Rey\..* This message is for everyone\. Ref g-1\]\nstatus$/s);
assert.match(deliveryText({ me: room[2], members: room, toIds: ['c'], everyone: false, text: 'status', ref: 'g-1', since: [], cliName }), /This message is for you\. Ref/);
assert.equal(deliveryText({ me: room[0], members: [room[0]], toIds: ['a'], everyone: true, text: 'hi', ref: 'g-1', since: [], cliName }), '[Group chat. Your name here is Luna. This message is for you. Ref g-1]\nhi', 'alone in the room, there is no one else to list');
assert.match(deliveryText({ me: room[0], members: room, toIds: ['a'], everyone: false, text: 'and you?', ref: 'g-2', since: ['The user, to Rey: status?', 'Rey: tests pass'], cliName }),
  /Ref g-2\]\nSaid in the room since you last heard from it:\n- The user, to Rey: status\?\n- Rey: tests pass\n\nand you\?$/, 'what the room said since it last heard stands between the line and the message');
const refs = new Set(Array.from({ length: 200 }, () => deliveryRef()));
assert.ok(refs.size > 190 && [...refs].every((ref) => /^g-[a-z2-9]{6}$/.test(ref)), 'a delivery\'s ref is short and its own');

const you = (id: string, text: string, toIds: string[], everyone = false): RoomEntry => ({ id, kind: 'you', at: 1, text, toIds, toNames: toIds.map((x) => room.find((m) => m.id === x)!.name), everyone });
const said = (id: string, memberId: string, text: string, state: 'done' | 'working' | 'queued' = 'done'): RoomEntry => ({ id, kind: 'agent', at: 2, memberId, name: room.find((m) => m.id === memberId)!.name, cli: 'claude', ref: `g-${id}`, text, state });
const talk: RoomEntry[] = [
  you('1', 'status?', ['a', 'b', 'c', 'd'], true), said('2', 'a', 'header done'), said('3', 'b', 'tests pass'), said('4', 'c', 'idle'), said('5', 'd', 'idle'),
  you('6', 'Rey, run\nthe full suite', ['b']), said('7', 'b', 'all green'),
];
assert.deepEqual(catchUp(talk, 'Luna'), ['Rey: tests pass', 'Iris: idle', 'Claude Code: idle', 'The user, to Rey: Rey, run the full suite', 'Rey: all green'], 'what others answered and what went to others, since Luna was last addressed; never her own answer');
assert.deepEqual(catchUp(talk, 'Rey'), [], 'Rey was the last one addressed: nothing to catch up on, and never his own answer');
assert.deepEqual(catchUp([], 'Luna'), []);
assert.equal(catchUp(talk, 'Nova').length, 7, 'a name the room has not addressed yet hears what was said, up to the bound');
assert.equal(catchUp([...talk, ...Array.from({ length: 20 }, (_, i) => said(`x${i}`, 'c', `note ${i}`))], 'Luna').length, 8, 'only the last few lines are carried');
assert.ok(catchUp([you('1', 'x'.repeat(2000), ['b'])], 'Luna')[0].length < 460, 'and each is kept short');
assert.deepEqual(catchUp([you('1', 'go', ['b']), said('2', 'b', '', 'working')], 'Luna'), ['The user, to Rey: go'], 'an answer not written yet is not quoted');

const history = [
  { role: 'user', text: 'earlier, typed in the terminal' }, { role: 'assistant', text: 'earlier answer' },
  { role: 'user', text: '[Group chat. Your name here is Luna. This message is for you. Ref g-abc123]\nsplit the header work' },
  { role: 'assistant', text: 'Looking at the header.' }, { role: 'tool', text: 'cat TerminalHeader.tsx' },
  { role: 'user', text: '<system-reminder>context</system-reminder>' },
  { role: 'assistant', text: 'Done: two commits.' },
  { role: 'user', text: 'typed later in the terminal' }, { role: 'assistant', text: 'a later answer' },
];
assert.deepEqual(answerTo(history, 'g-abc123'), { heard: true, text: 'Looking at the header.\n\nDone: two commits.' }, 'what it said after that message, tool calls and the CLI\'s own notes left out, up to the next thing a person said');
assert.deepEqual(answerTo(history, 'g-zzz999'), { heard: false, text: '' }, 'a delivery its CLI has not written down yet');
assert.deepEqual(answerTo(history.slice(0, 3), 'g-abc123'), { heard: true, text: '' }, 'heard, nothing said yet');
assert.deepEqual(answerTo([...history, { role: 'user', text: 'again Ref g-abc123' }, { role: 'assistant', text: 'second time' }], 'g-abc123'), { heard: true, text: 'second time' }, 'the last message that carries the ref is the one');

assert.equal(threadTitle('@Luna @Rey  split the\nheader work'), 'split the header work', 'a thread is called by the first thing said, without its tags');
assert.equal(threadTitle('@everyone'), '@everyone', 'unless the tags are all there is');
assert.ok(threadTitle('x'.repeat(300)).length <= 64);
const thread: RoomThread = { id: 't', scope: 's', title: 'x', createdAt: 1, updatedAt: 2, entries: [you('1', 'go', ['a', 'b', 'c']), said('2', 'a', '', 'queued'), said('3', 'b', 'half an ans', 'working'), said('4', 'c', '', 'working'), said('5', 'd', 'kept')] };
assert.equal(threadBusy(thread), true);
const read = settled(thread);
assert.deepEqual(read.entries.slice(1).map((e) => e.kind === 'agent' && e.state), ['failed', 'done', 'elsewhere', 'done'], 'read back after the app was closed, nothing is still on its way');
assert.equal(threadBusy(read), false);
assert.equal(settled(read), read, 'a thread with nothing on its way is left as it is');
assert.equal(threadBusy(null), false);

const read_ = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
const engine = read_('src/renderer/lib/group-chat.ts');
assert.ok(engine.includes("send: (id, text) => sendToTile(id, text),"), "a message reaches an agent through its own tile's send");
assert.doesNotMatch(engine, /terminalGuiWrite|terminalWrite|sendAgentGuiInput|writeToTerminal/, 'the room has no way of its own into a PTY');
assert.ok(engine.includes("return turnRunning(id) || asking(id) ? 'busy' : 'free';") && engine.includes("if (state === 'busy') continue;"), 'an agent in a turn, or waiting for an answer to its own question, is not written to');
assert.match(engine, /if \(sending\.has\(memberId\) \|\| answering\.has\(memberId\)\) continue;/, 'and one message at a time goes to each agent');
assert.match(read_('src/renderer/components/terminal/TerminalPanel.tsx'), /registerTileSender\(session\.id, \{ send: sendChat, interrupt: interruptChat \}\)/, 'every agent tile lists its verified send and its stop');
const deck = read_('src/renderer/components/terminal/ChatDeck.tsx');
assert.match(deck, /const hasRoom = members\.length > 1;/, 'it takes two agents among the tabs to have a room');
assert.match(deck, /\{roomSeen && <React\.Suspense fallback=\{null\}><GroupChat members=\{members\} visible=\{inRoom\} onShowMember=\{show\} \/><\/React\.Suspense>\}/, 'the room is drawn in the tabs\' block, loaded when first opened');
assert.match(read_('src/renderer/lib/chat-deck.ts'), /export function openGroupRoom\(\): boolean \{\s*settleStageMotion\(\);\s*if \(deckCandidates\(sessions\(\)\)\.length < 2\) return false;\s*const show = [^\n]+\n\s*if \(memberIds\(\)\.length < 2\) return showAllAsChatTabs\(useTerminalStore\.getState\(\)\.activeId, show\);/, 'opening the room gathers the agents first, and shows the room once they are gathered');
assert.match(read_('src/renderer/App.tsx'), /id: 'group-chat', label: 'Space: Group chat/, 'the palette opens it');

console.log('PASS group chat: names, everyone, tags, names simply written, a tag being typed, what an agent is told, what the room said since, an answer found in its history, a saved thread, and where the room stands in the app');
