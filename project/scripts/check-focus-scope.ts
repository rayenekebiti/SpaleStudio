import assert from 'node:assert/strict';
import { createFocusScope, focusScopeSessions, focusSessionGeneration } from '../src/renderer/lib/presence/focus-scope';
import type { TerminalSession } from '../src/shared/types';
import type { OpenEntry } from '../src/renderer/stores/open-workspaces-store';
import type { SwarmRecord } from '../src/renderer/lib/swarm/types';
let checks = 0;
function check(name: string, body: () => void) { body(); checks++; console.log(`PASS ${name}`); }
const session = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({
  id, type: 'agent', cliId: 'claude', name: id, cwd: 'D:/shared', shell: 'cmd.exe',
  createdAt: 1, pid: 10, isActive: true, ...extra,
});
const row = (key: string, workspaceId?: string): OpenEntry => ({ key, workspaceId,
  kind: 'terminals', contents: ['terminals'], name: key, renamed: false });
const a = session('a', { workspaceId: 'a' }), b = session('b', { workspaceId: 'b' });
const scope = (entry: OpenEntry, sessions: TerminalSession[], currentWorkspaceId: string | null = 'a') =>
  createFocusScope({ workspaceKey: `row:${entry.key}`, row: entry, rootPath: 'D:/shared', sessions, currentWorkspaceId });
const ids = (owner: ReturnType<typeof scope>, sessions: TerminalSession[], swarms: Record<string, SwarmRecord> = {}) =>
  focusScopeSessions(owner, sessions, swarms).map(item => item.id);
check('same-folder saved Spaces have distinct agent membership', () => assert.deepEqual(ids(scope(row('ra', 'a'), [a, b]), [a, b]), ['a']));
check('another row cannot impersonate the scope key', () => assert.deepEqual(ids(createFocusScope({ workspaceKey: 'row:other', row: row('ra', 'a'), rootPath: 'D:/shared', sessions: [a], currentWorkspaceId: 'a' }), [a]), []));
check('missing row never falls back to folder ownership', () => assert.deepEqual(ids(createFocusScope({ workspaceKey: 'default', rootPath: 'D:/shared', sessions: [a], currentWorkspaceId: 'a' }), [a]), []));
const loose = session('loose');
check('unbound live grid supports its current unsaved row', () => assert.deepEqual(ids(scope(row('unsaved'), [loose], null), [loose]), ['loose']));
check('an inactive unsaved row cannot claim the current saved grid', () => assert.deepEqual(ids(scope(row('unsaved'), [loose], 'a'), [loose]), []));
check('parked saved agents retain explicit workspace ownership', () => {
  const parked = { ...a, background: true, workspaceParked: true };
  assert.deepEqual(ids(scope(row('ra', 'a'), [parked]), [parked]), ['a']);
});
for (const extra of [{ runtimeState: 'shell' }, { runtimeState: 'ended' }, { isActive: false }, { chatOwned: true }, { type: 'terminal', cliId: undefined }]) {
  check(`non-agent lifecycle excluded: ${JSON.stringify(extra)}`, () => {
    const value = { ...a, ...extra } as TerminalSession;
    assert.deepEqual(ids(scope(row('ra', 'a'), [value]), [value]), []);
  });
}
const worker = session('worker', { type: 'terminal', background: true, workspaceId: 'sw', historyKey: 'history', runtimeState: 'agent' });
const swarm = { workspaceId: 'sw', rootPath: 'D:/shared', agents: [{ id: 'agent', sessionId: 'worker', agentType: 'claude', historyKey: 'history', status: 'idle' }] } as SwarmRecord;
const swRow = { ...row('sw-row'), kind: 'swarm', contents: ['swarm'], swarmWorkspaceId: 'sw' } as OpenEntry;
check('owned waiting Swarm sessions remain available for explicit approval', () => assert.deepEqual(ids(scope(swRow, [worker]), [worker], { sw: swarm }), ['worker']));
check('another same-folder Swarm cannot steal the session', () => assert.deepEqual(ids(scope({ ...swRow, key: 'other', swarmWorkspaceId: 'other' }, [worker]), [worker], { sw: swarm }), []));
for (const extra of [{ historyBindingValid: false }, { cliId: 'codex' }, { historyKey: 'replacement' }, { workspaceId: 'other' }]) {
  check(`Swarm ownership rejects replacement: ${JSON.stringify(extra)}`, () => {
    const value = { ...worker, ...extra };
    assert.deepEqual(ids(scope(swRow, [value]), [value], { sw: swarm }), []);
  });
}
check('stale saved roster does not rename an independently owned new Space agent', () => {
  const fresh = { ...a, id: 'worker', cliId: 'codex', historyKey: 'fresh' };
  assert.deepEqual(ids(scope(row('ra', 'a'), [fresh]), [fresh], { sw: swarm }), ['worker']);
});
check('process generation changes independently of native terminal ID', () => {
  for (const extra of [{ runtimeProcessId: 'new' }, { pid: 11 }, { createdAt: 2 }, { cliId: 'codex' }, { archiveId: 'new' }])
    assert.notEqual(focusSessionGeneration(a), focusSessionGeneration({ ...a, ...extra }));
});
console.log(`Focus scope: ${checks} checks passed.`);
