#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import {
  adjacentThreadId, filterThreadRows, folderKey, groupThreadRows, leavesThreadUnseen, threadAge, threadAttention, threadPill, threadPillOf,
  visibleThreadIds, type ThreadRow,
} from '../src/renderer/components/chat/chat-threads-model';

const NOON = new Date(2026, 10, 12, 12, 0, 0).getTime();
const HOUR = 3_600_000, DAY = 24 * HOUR;
const row = (id: string, over: Partial<ThreadRow> = {}): ThreadRow => ({
  id, title: `Thread ${id}`, provider: 'claude', cwd: 'D:\\work\\app', updatedAt: NOON - HOUR, pill: null, pinned: false, unread: false, ...over,
});
const label = (provider: string) => (provider === 'codex' ? 'Codex' : 'Claude');

const idle = { status: 'idle' as const, hasContent: true, pendingApprovals: 0 };
assert.equal(threadPill({ ...idle, status: 'waiting' }, true)?.kind, 'approval', 'an approval outranks everything');
assert.equal(threadPill({ ...idle, status: 'running', pendingApprovals: 1 }, false)?.kind, 'approval', 'a pending approval counts while the turn runs');
assert.equal(threadPill({ ...idle, status: 'running' }, true)?.kind, 'working');
assert.equal(threadPill({ ...idle, status: 'error' }, true)?.kind, 'failed', 'a failure outranks an unseen finish');
assert.equal(threadPill({ ...idle, status: 'error', hasContent: false }, false)?.kind, 'draft', 'a thread with nothing in it has nothing that failed');
assert.equal(threadPill(idle, true)?.kind, 'done');
assert.equal(threadPill(idle, false), null, 'an idle, opened thread shows its age');
assert.equal(threadPill({ ...idle, hasContent: false }, true)?.kind, 'draft', 'an empty thread is a draft, never done');
assert.deepEqual(threadPillOf('live'), { kind: 'live', label: 'Live' });

assert.equal(leavesThreadUnseen('running', 'idle', false), true);
assert.equal(leavesThreadUnseen('waiting', 'error', false), true, 'a failure off screen is unseen too');
assert.equal(leavesThreadUnseen('running', 'idle', true), false, 'the thread being looked at is seen');
assert.equal(leavesThreadUnseen(undefined, 'idle', false), false, 'a list that has just loaded marks nothing');
assert.equal(leavesThreadUnseen('idle', 'idle', false), false, 'a rename is not a finished turn');
assert.equal(leavesThreadUnseen('running', 'waiting', false), false, 'asking for approval is not finishing');

assert.deepEqual([30_000, 5 * 60_000, 3 * HOUR, 2 * DAY, 9 * DAY, 400 * DAY].map(age => threadAge(NOON - age, NOON)), ['now', '5m', '3h', '2d', '1w', '1y']);
assert.equal(threadAge(NOON + 5000, NOON), 'now', 'a clock a little ahead is still now');

assert.equal(folderKey('D:\\Work\\App\\'), folderKey('d:/work/app'), 'two spellings of one Windows folder are one project');
const projects = groupThreadRows([
  row('a', { updatedAt: NOON - 3 * HOUR }),
  row('b', { cwd: 'd:/work/app/', updatedAt: NOON - HOUR }),
  row('c', { cwd: 'D:\\work\\site', updatedAt: NOON - 2 * HOUR }),
  row('d', { cwd: 'D:\\work\\site', updatedAt: NOON - 10 * 60_000, pinned: true }),
  row('e', { cwd: '', updatedAt: NOON - 9 * DAY }),
], 'project', NOON);
assert.deepEqual(projects.map(group => `${group.kind}:${group.label}:${group.rows.map(thread => thread.id).join('')}`),
  ['pinned:Pinned:d', 'project:app:ba', 'project:site:c', 'project:No folder yet:e'], 'pinned first; then projects by their newest thread; newest first inside');
assert.equal(projects[1].cwd, 'd:/work/app/', 'a project remembers a folder to start a thread in');
assert.equal(projects[3].cwd, undefined, 'threads without a folder offer none');
const twins = groupThreadRows([row('a', { cwd: 'D:\\one\\app' }), row('b', { cwd: 'D:\\two\\app', updatedAt: NOON - 2 * HOUR })], 'project', NOON);
assert.deepEqual(twins.map(group => group.label), ['app · one', 'app · two'], 'projects that share a name are told apart by where they live');
assert.notEqual(twins[0].key, twins[1].key);

const days = groupThreadRows([
  row('a', { updatedAt: NOON - HOUR }),
  row('b', { updatedAt: NOON - 13 * HOUR }),
  row('c', { updatedAt: NOON - 3 * DAY }),
  row('d', { updatedAt: NOON - 20 * DAY }),
  row('e', { updatedAt: NOON - 90 * DAY }),
  row('f', { updatedAt: NOON - 13 * HOUR - 60_000, pinned: true }),
], 'recent', NOON);
assert.deepEqual(days.map(group => `${group.label}:${group.rows.map(thread => thread.id).join('')}`),
  ['Pinned:f', 'Today:a', 'Yesterday:b', 'Previous 7 days:c', 'Previous 30 days:d', 'Older:e'], 'a day begins at local midnight, not 24 hours ago');
assert.ok(days.every(group => group.cwd === undefined), 'a day is not a folder to start a thread in');

const searchable = [row('a', { title: 'Fix the login redirect' }), row('b', { title: 'Release notes', provider: 'codex', cwd: 'D:\\work\\site' })];
assert.deepEqual(filterThreadRows(searchable, '  LOGIN ', label).map(thread => thread.id), ['a']);
assert.deepEqual(filterThreadRows(searchable, 'codex site', label).map(thread => thread.id), ['b'], 'the agent and the folder are searched too');
assert.deepEqual(filterThreadRows(searchable, 'codex login', label), [], 'every word must match');
assert.equal(filterThreadRows(searchable, '   ', label).length, 2, 'an empty search hides nothing');

const ids = visibleThreadIds(projects, { 'project:d:/work/site': true });
assert.deepEqual(ids, ['d', 'b', 'a', 'e'], 'a folded group is stepped over');
assert.equal(adjacentThreadId(ids, 'b', 'next'), 'a');
assert.equal(adjacentThreadId(ids, 'b', 'previous'), 'd');
assert.equal(adjacentThreadId(ids, 'e', 'next'), null, 'the end is the end');
assert.equal(adjacentThreadId(ids, 'd', 'previous'), null);
assert.equal(adjacentThreadId(ids, null, 'next'), 'd', 'with nothing open, down starts at the top');
assert.equal(adjacentThreadId(ids, 'c', 'previous'), 'e', 'a thread hidden in a fold starts from the nearest end');
assert.equal(adjacentThreadId([], 'a', 'next'), null);

assert.deepEqual(threadAttention([
  row('a', { pill: threadPillOf('working') }), row('b', { pill: threadPillOf('approval') }),
  row('c', { pill: threadPillOf('done'), unread: true }), row('d', { pill: threadPillOf('failed'), unread: true }), row('e'),
]), { working: 1, waiting: 1, unread: 2 });

console.log('PASS chat threads: status, unseen, age, projects, days, search, walking, attention');
