import assert from 'node:assert/strict';
import type { TerminalSession } from '../src/shared/types';
import type { SpaleNotification } from '../src/renderer/stores/notification-store';
import { focusApprovals } from '../src/renderer/lib/presence/focus-approvals';

const agents = [{ sessionId: 'a', label: 'Alice' }, { sessionId: 'b', label: 'Bob' }];
const session = (id: string, patch: Partial<TerminalSession> = {}): TerminalSession => ({
  id, name: id, cwd: 'D:/same-folder', shell: 'pwsh', type: 'agent', isActive: true,
  createdAt: 100, pid: 42, runtimeState: 'agent', ...patch,
});
const offer = (sessionId: string, stamp = 1, patch: Partial<SpaleNotification> = {}): SpaleNotification => ({
  id: `notice-${sessionId}-${stamp}`, sessionId, timestamp: stamp, type: 'permission-request', title: 'Approval',
  promptId: `witness-${sessionId}-${stamp}`,
  prompt: { kind: 'permission', question: 'Run this?', detail: 'git status', options: [
    { index: 1, keys: '1\r', label: 'Yes, allow once' }, { index: 2, keys: '2\r', label: 'No, deny' },
  ] }, ...patch,
});
const sessions = [session('a'), session('b'), session('foreign')];
const history = [offer('foreign', 4), offer('b', 3), offer('a', 1)];
assert.deepEqual(focusApprovals(agents, sessions, history).map(r => r.agent.label), ['Alice', 'Bob'],
  'Requests belong to exact workspace members, even when a foreign agent has the same folder');
assert.equal(focusApprovals([], sessions, history).length, 0, 'No inferred membership from cwd');
for (const patch of [{ isActive: false }, { runtimeState: 'ended' }, { runtimeState: 'shell' }] as Partial<TerminalSession>[]) {
  assert.equal(focusApprovals(agents, [session('a', patch)], history).length, 0, JSON.stringify(patch));
}
assert.equal(focusApprovals(agents, [session('a', { runtimeState: undefined })], history).length, 1,
  'Legacy active agent metadata remains usable');
assert.equal(focusApprovals(agents, [], history).length, 0, 'Closed terminals cannot offer permissions');
const replacement = offer('a', 8);
const replaced = focusApprovals(agents, sessions, [replacement, ...history]);
assert.equal(replaced.filter(r => r.agent.sessionId === 'a').length, 1);
assert.equal(replaced.find(r => r.agent.sessionId === 'a')?.notification, replacement,
  'Latest request wins regardless of history order');
assert.notEqual(replaced.find(r => r.agent.sessionId === 'a')?.key,
  focusApprovals(agents, sessions, history)[0].key, 'New prompt replaces card identity');
const choice = offer('a', 9, { prompt: { kind: 'choice', question: 'Choose model', options: [] } });
assert.equal(focusApprovals(agents, sessions, [choice, ...history]).some(r => r.agent.sessionId === 'a'), false,
  'A newer ordinary menu cannot expose an older approval');
for (const patch of [{ promptId: undefined }, { prompt: undefined }, { sessionId: undefined }]) {
  assert.equal(focusApprovals(agents, sessions, [offer('a', 1, patch)]).length, 0, 'Incomplete request is excluded');
}
const uncertain = offer('a', 10, { promptError: 'Write acknowledgement failed' });
assert.equal(focusApprovals(agents, sessions, [uncertain])[0].notification.promptError, uncertain.promptError,
  'Uncertain acknowledgement stays available for terminal inspection, never silently retried');
assert.equal(focusApprovals(agents, sessions, [offer('a', 1, { prompt: undefined })]).length, 0,
  'Resolved notifications cannot reappear from history');
assert.equal(focusApprovals(agents, [session('a', { type: 'terminal', runtimeState: undefined })], history).length, 1,
  'Exact owned legacy Swarm terminals can ask permission before runtime metadata arrives');
assert.equal(focusApprovals(agents, [session('a', { type: 'terminal', runtimeState: 'unknown' })], history).length, 1,
  'Verified Swarm ownership does not depend on a frontend agent type label');
assert.equal(focusApprovals(agents, [session('foreign', { type: 'terminal', runtimeState: undefined })], history).length, 0,
  'Unowned plain terminals remain excluded');
console.log('PASS Focus approval ownership, runtime ends, legacy sessions, request replacement, menus and uncertain responses.');
