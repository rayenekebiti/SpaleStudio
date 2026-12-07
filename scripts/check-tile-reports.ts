#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { noteSaid, observeTileReport, reportedMessages, subscribeTileReports } from '../src/renderer/lib/tile-reports';
import { withHandoff } from '../src/renderer/components/terminal/tile-handoff-format';

const said = (id: string, archive: string) => reportedMessages(id, archive).map((m) => `${m.role}:${m.text}`).join(' | ');
const hook = (name: string, over: Record<string, unknown> = {}) => ({ hook_event_name: name, spale_archive_id: 'arch-1', cli: 'opencode', session_id: 'ses_1', ...over });
let changes = 0;
const off = subscribeTileReports(() => { changes++; });

assert.equal(said('t1', 'arch-1'), '', 'nothing has been said yet');
assert.equal(reportedMessages('t1', 'arch-1'), reportedMessages('t1', 'arch-1'), 'an empty log is one array, so it can be read as a snapshot');
assert.equal(observeTileReport('t1', hook('Stop', { last_assistant_message: 'Done: two files changed.' }), 1000), true);
assert.equal(said('t1', 'arch-1'), 'assistant:Done: two files changed.', 'the message a turn ended with is what the CLI answered');
assert.equal(observeTileReport('t1', hook('UserPromptSubmit', { prompt: 'now run the tests' }), 2000), true, 'and a prompt it reports is what it was asked');
assert.equal(observeTileReport('t1.sub', hook('Stop', { last_assistant_message: 'All green.' }), 3000), true, 'the terminal is the part of the id before the dot');
assert.equal(said('t1', 'arch-1'), 'assistant:Done: two files changed. | user:now run the tests | assistant:All green.');
const snapshot = reportedMessages('t1', 'arch-1');
assert.equal(reportedMessages('t1', 'arch-1'), snapshot, 'the same array until it grows');
assert.equal(changes, 3, 'and whoever listens is told each time it does');

assert.equal(observeTileReport('t1', hook('Stop'), 4000), false, 'a turn end with no message says nothing');
assert.equal(observeTileReport('t1', hook('UserPromptSubmit', { turn_id: 'x' }), 4000), false, 'nor a prompt whose words the CLI does not give (OpenCode gives a turn id only)');
assert.equal(observeTileReport('t1', hook('PreToolUse', { prompt: 'x', last_assistant_message: 'y' }), 4000), false, 'nor any other report');
assert.equal(observeTileReport('t1', hook('Stop', { last_assistant_message: 'from a subagent', parent_session_id: 'ses_1' }), 4000), false, 'a subagent is not the tile\'s conversation');
assert.equal(observeTileReport('t1', hook('Stop', { last_assistant_message: 'no run named', spale_archive_id: undefined }), 4000), false, 'a report the shell did not stamp with its run belongs to no tile');
assert.equal(observeTileReport('', hook('Stop', { last_assistant_message: 'x' }), 4000), false);
assert.equal(observeTileReport('t1', hook('Stop', { last_assistant_message: '   ' }), 4000), false);
assert.equal(observeTileReport('t1', hook('Stop', { last_assistant_message: 'All green.' }), 5000), false, 'the same answer relayed twice is one answer');
assert.equal(reportedMessages('t1', 'arch-1'), snapshot, 'none of that grew the log');

noteSaid('t1', 'arch-1', 'ship it', 6000);
assert.ok(said('t1', 'arch-1').endsWith('user:ship it'), 'is in the log at once, before its CLI says anything');
assert.equal(observeTileReport('t1', hook('UserPromptSubmit', { prompt: '  ship   it ' }), 6500), false, 'and the same words reported back a moment later are that send, heard: not a second message');
noteSaid('t1', 'arch-1', 'ship it', 90_000);
assert.ok(said('t1', 'arch-1').endsWith('user:ship it | user:ship it'), 'the same words sent again later are said again');
noteSaid('t1', null, 'no run', 1);
noteSaid('t1', 'arch-1', '   ', 1);
assert.equal(reportedMessages('t1', 'arch-1').length, 5, 'a send with no run, or with no words, is not one');

assert.equal(said('t2', 'arch-1'), '', 'another terminal has its own');
assert.equal(said('t1', 'arch-2'), '', 'and so has another run in the same terminal');
for (let i = 0; i < 400; i++) observeTileReport('t3', hook('Stop', { last_assistant_message: `answer ${i}` }), 10_000 + i);
assert.ok(reportedMessages('t3', 'arch-1').length <= 240 && reportedMessages('t3', 'arch-1').at(-1)!.text === 'answer 399', 'a long run keeps its latest');
off();

{
  const wire = withHandoff('carry on with the tests', 'Claude', [{ role: 'user', text: 'fix the build' }, { role: 'assistant', text: 'Fixed.' }]);
  assert.equal(observeTileReport('t9', hook('UserPromptSubmit', { prompt: wire }), 1000), true);
  assert.equal(said('t9', 'arch-1'), 'user:carry on with the tests', 'a first message that carried the earlier conversation to a new CLI is reported as what the user wrote');
  noteSaid('t9', 'arch-2', 'carry on', 1000);
  assert.equal(observeTileReport('t9', hook('UserPromptSubmit', { prompt: withHandoff('carry on', 'Claude', [{ role: 'user', text: 'fix the build' }]), spale_archive_id: 'arch-2' }), 1500), false, 'and is that send, heard: not a second message');
}

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
const panel = read('src/renderer/components/terminal/TerminalPanel.tsx');
assert.doesNotMatch(panel, /AgentSessionGui|HISTORY_CHAT_CLIS/, 'a tile has ONE chat face for every agent: the terminal is not replayed into it');
assert.match(panel, /<TileChat key=\{session\.id\} session=\{liveSession\} visible=\{panelVisible && guiShown\} asking=\{asking\}/);
const chat = read('src/renderer/components/terminal/TileChat.tsx');
assert.match(read('src/renderer/components/terminal/tile-handoff.ts'), /export const READS_HISTORY = new Set\(\['claude', 'codex', 'opencode'\]\);/, 'the CLIs whose own history the shell reads');
assert.match(chat, /const reported = !!remoteEntry \|\| !READS_HISTORY\.has\(provider\) \|\| refused;/, 'any other, one on another computer, and one the reader turns down, is shown from its reports');
assert.match(chat, /if \(UNREADABLE\.test\(why\)\) setRefused\(true\); else setReadError\(why\);/, 'a reader that says "not supported" is believed, once');
assert.match(chat, /if \(reported\) \{ noteSaid\(session\.id, archive, text\);/, 'and what is sent from here is in its log');
assert.doesNotMatch(chat, /Terminal screen|TranscriptMessage|segmentMessage/, 'no terminal screen is drawn in a chat');
assert.match(read('src/renderer/lib/tile-conversation.ts'), /observeTileReport\(agentId, event\);/, 'the reports are kept from the moment a terminal panel exists, not only while a chat is open');
const header = read('src/renderer/components/terminal/TerminalHeader.tsx');
const swatch = header.slice(header.indexOf('className="terminal-view-switch"'), header.indexOf('</div>', header.indexOf('className="terminal-view-switch"')));
assert.equal((swatch.match(/<button /g) ?? []).length, 2, 'the switch is two buttons: Terminal and Chat');
assert.match(swatch, /onClick=\{\(\) => onChatViewChange\(false\)\} onDoubleClick=\{onAllTerminals\}/, 'one press on Terminal is this tile, a double press is every agent');
assert.match(swatch, /onClick=\{\(\) => onChatViewChange\(true\)\} onDoubleClick=\{onChatTabs\}/, 'and the same on Chat');
assert.doesNotMatch(header, /terminal-view-tabs|Layers/, 'there is no third button');
assert.match(read('src/renderer/lib/chat-deck.ts'), /export function allToTerminals\(\): boolean \{\s*const moved = backToGrid\(\);\s*const chatting = deckCandidates\(sessions\(\)\)\.filter\(\(session\) => session\.guiMode\);/, 'every agent back to its terminal: the tabs, and any tile showing its chat');

console.log('PASS tile reports: what a CLI reports of itself, what is not a message, what is sent from the chat face, one log for each run, and where it stands: one chat face with no terminal screen, a switch of two buttons');
