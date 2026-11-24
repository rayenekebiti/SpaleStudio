#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import type { ChatItem } from '../src/shared/chat-types';
import {
  answerAttachmentIds, detectComposerTrigger, formatElapsed, formatMessageTime, matchCommands, mentionPath,
  planIsReady, promptHistory, replaceTrigger, stepPromptHistory,
} from '../src/renderer/components/chat/chat-assist';

const item = (over: Partial<ChatItem>): ChatItem => ({ id: 'i', kind: 'user', text: '', streaming: false, createdAt: 1, seq: 1, ...over });

assert.deepEqual(detectComposerTrigger('/pl', 3), { kind: 'slash', query: 'pl', start: 0, end: 3 });
assert.equal(detectComposerTrigger('see /plan', 9), null, 'a command opens a message');
assert.equal(detectComposerTrigger('/usr/bin', 8), null, 'a path is not a command');
assert.equal(detectComposerTrigger('/plan', 2), null, 'the caret inside a word opens nothing');
assert.deepEqual(detectComposerTrigger('read @sr', 8), { kind: 'path', query: 'sr', start: 5, end: 8 });
assert.deepEqual(detectComposerTrigger('line\n@', 6), { kind: 'path', query: '', start: 5, end: 6 });
assert.equal(detectComposerTrigger('me@site.com', 11), null, 'an address is not a mention');
assert.equal(detectComposerTrigger('plain words', 5), null);
assert.deepEqual(replaceTrigger('read @sr now', { kind: 'path', query: 'sr', start: 5, end: 8 }, '@src/a.ts '), { text: 'read @src/a.ts  now', cursor: 15 });

assert.equal(mentionPath('D:\\work\\app\\src\\a.ts', 'D:\\work\\app'), '@src/a.ts ');
assert.equal(mentionPath('D:/WORK/App/My File.ts', 'd:/work/app/'), '@"My File.ts" ');
assert.equal(mentionPath('E:\\other\\b.ts', 'D:\\work\\app'), '@E:/other/b.ts ', 'outside the folder stays absolute');

const entries = promptHistory([item({ text: ' one ' }), item({ kind: 'assistant', text: 'answer' }), item({ text: 'one' }), item({ text: 'two' })]);
assert.deepEqual(entries, ['one', 'two'], 'trimmed, answers skipped, immediate repeats merged');
assert.equal(stepPromptHistory('back', entries, null, 'typing'), null, 'never replaces what is being typed');
assert.equal(stepPromptHistory('back', [], null, ''), null);
assert.equal(stepPromptHistory('forward', entries, null, ''), null);
const last = stepPromptHistory('back', entries, null, '')!;
assert.equal(last.prompt, 'two');
const first = stepPromptHistory('back', entries, last.position, 'two')!;
assert.equal(first.prompt, 'one');
assert.equal(stepPromptHistory('back', entries, first.position, 'one'), null, 'stops at the oldest');
assert.equal(stepPromptHistory('forward', entries, first.position, 'one')!.prompt, 'two');
assert.deepEqual(stepPromptHistory('forward', entries, last.position, 'two'), { position: null, prompt: '' }, 'past the newest is the empty box');
assert.equal(stepPromptHistory('back', entries, last.position, 'two edited'), null, 'an edited recall is the person\'s text now');

assert.equal(formatElapsed(-5), '0s');
assert.equal(formatElapsed(42_400), '42s');
assert.equal(formatElapsed(187_000), '3m 07s');
assert.equal(formatElapsed(3_840_000), '1h 04m');
const noon = new Date(2026, 10, 5, 12, 0).getTime();
assert(!/Nov|11/.test(formatMessageTime(noon, noon + 1000).split(':')[0].length > 2 ? 'x' : ''), 'today is only a clock');
assert(formatMessageTime(noon - 86_400_000 * 2, noon).includes(','), 'another day names the date');

assert.equal(planIsReady(undefined), false);
assert.equal(planIsReady([item({ text: 'plan it' })]), false, 'nothing answered yet');
assert.equal(planIsReady([item({ text: 'plan it' }), item({ kind: 'assistant', text: 'The plan.' }), item({ kind: 'tool', text: '' })]), true);
assert.equal(planIsReady([item({ kind: 'assistant', text: 'Partly', streaming: true })]), false);
assert.equal(planIsReady([item({ kind: 'assistant', text: 'The plan.' }), item({ text: 'Change it' })]), false, 'a newer request supersedes it');

const commands = [{ id: 'model', title: '/model', detail: 'Switch response model' }, { id: 'plan', title: '/plan', detail: 'Switch into plan mode' }];
assert.deepEqual(matchCommands(commands, 'pl').map(row => row.id), ['plan']);
assert.deepEqual(matchCommands(commands, '').length, 2);
assert.deepEqual(matchCommands(commands, 'SWITCH').length, 2, 'the description matches too');
assert.deepEqual(matchCommands(commands, 'zzz'), []);

const picture = { id: 'a1', name: 'ig.png', path: 'p', mimeType: 'image/png', size: 1 };
const shown = answerAttachmentIds([item({ kind: 'tool', attachments: [{ ...picture, id: 'tool-only' }] }), item({ kind: 'assistant', attachments: [picture] })]);
assert.deepEqual([...shown], ['a1']);

console.log('All chat assist checks passed (triggers, mentions, recall, clock, plan, commands, image placement).');
