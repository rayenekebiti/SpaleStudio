import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { withWorkspaceTerminalHistory, prepareWorkspaceHistoryBranch } from '../src/renderer/lib/workspace-terminal-history';
import type { TerminalSession, WorkspaceData } from '../src/shared/types';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const shell = (id: string, extra: Partial<TerminalSession> = {}): TerminalSession => ({
  id, name: id, cwd: 'C:/fixture', shell: 'cmd', type: 'terminal', pid: 1, ...extra,
} as TerminalSession);
let checks = 0;
const check = (name: string, fn: () => void) => { fn(); checks++; console.log(`ok  ${name}`); };

async function main() {
  const original = {
    id: 'workspace-one', name: 'Original', terminalConfigs: [
      { name: 'first', cwd: 'C:/one', archiveId: 'old-archive', scrollback: 'old output' },
      { name: 'second', cwd: 'C:/two', historyKey: 'existing-key' },
    ],
    terminalSessionIds: ['live-first', 'closed-second'],
    dockLayout: { kept: true },
  };
  const before = JSON.stringify(original);
  const first = await withWorkspaceTerminalHistory(original);
  const renamed = await withWorkspaceTerminalHistory({ ...original, name: 'Renamed' });
  const another = await withWorkspaceTerminalHistory({ ...original, id: 'workspace-two' });
  const repeat = await withWorkspaceTerminalHistory(first);
  check('legacy identity is stable across reopen and rename', () => assert.equal(first.terminalConfigs[0].historyKey, renamed.terminalConfigs[0].historyKey));
  check('different saved records own independent histories', () => assert.notEqual(first.terminalConfigs[0].historyKey, another.terminalConfigs[0].historyKey));
  check('existing terminal identity is preserved', () => assert.equal(first.terminalConfigs[1].historyKey, 'existing-key'));
  check('normalization neither mutates saved data nor changes layout/history', () => {
    assert.equal(JSON.stringify(original), before);
    assert.equal(first.dockLayout, original.dockLayout);
    assert.equal(first.terminalConfigs[0].archiveId, 'old-archive');
    assert.equal(first.terminalConfigs[0].scrollback, 'old output');
  });
  check('already normalized data is returned untouched', () => assert.equal(repeat, first));
  const bothLegacy = await withWorkspaceTerminalHistory({ ...original, terminalConfigs: [original.terminalConfigs[0], original.terminalConfigs[0]] });
  check('two terminal slots never share a generated legacy key', () => assert.notEqual(bothLegacy.terminalConfigs[0].historyKey, bothLegacy.terminalConfigs[1].historyKey));
  check('legacy key satisfies native length and character limits', () => assert.match(first.terminalConfigs[0].historyKey!, /^[A-Za-z0-9-]{1,128}$/));
  const empty = { id: 'empty', terminalConfigs: [] };
  check('normalization never creates terminals in an empty workspace', () => assert.equal(empty.terminalConfigs.length, 0));
  assert.equal(await withWorkspaceTerminalHistory(empty), empty);

  const calls: [string, string | undefined][] = [];
  let key = 0;
  const live = shell('live-first', { historyKey: 'live-key', archiveId: 'live-archive' });
  const branch = await prepareWorkspaceHistoryBranch(first, [live, shell('unrelated')], {
    terminalContinuation: async (historyKey, fallback) => {
      calls.push([historyKey, fallback]);
      return { latestArchiveId: historyKey === 'live-key' ? 'newest-live-run' : 'newest-closed-run' };
    },
  }, () => `fresh-${++key}`);
  check('Save As follows current native heads, not the stale saved archive', () => {
    assert.equal(branch.data.terminalConfigs![0].archiveId, 'newest-live-run');
    assert.equal(branch.data.terminalConfigs![1].archiveId, 'newest-closed-run');
    assert.deepEqual(calls, [['live-key', 'live-archive'], ['existing-key', undefined]]);
  });
  check('Save As prepares independent keys for all slots', () => {
    assert.deepEqual(branch.data.terminalConfigs!.map(config => config.historyKey), ['fresh-1', 'fresh-2']);
    assert.equal(first.terminalConfigs[1].historyKey, 'existing-key');
    assert.equal(live.historyKey, 'live-key');
  });
  check('only exact live session ids become rebind targets', () => assert.deepEqual(branch.bindings, [{ sessionId: 'live-first', historyKey: 'fresh-1' }]));
  const inactive = await prepareWorkspaceHistoryBranch(first, [shell('unrelated'), shell('live-first', { background: true })], {
    terminalContinuation: async () => ({ latestArchiveId: null }),
  }, () => `fresh-${++key}`);
  check('inactive copies and hidden shells never rebind other sessions', () => assert.deepEqual(inactive.bindings, []));
  check('an unavailable head retains the explicitly saved archive', () => assert.equal(inactive.data.terminalConfigs![0].archiveId, 'old-archive'));
  const early = await prepareWorkspaceHistoryBranch({ terminalConfigs: [{ name: 'new', cwd: 'C:/new', historyKey: 'early-key' }], terminalSessionIds: ['new'] }, [shell('new', { historyKey: 'early-key' })], {
    terminalContinuation: async () => ({ latestArchiveId: null }),
  }, () => 'fresh-early');
  check('a shell saved before start keeps its identity without inventing output', () => {
    assert.equal(early.data.terminalConfigs![0].archiveId, undefined);
    assert.deepEqual(early.bindings, [{ sessionId: 'new', historyKey: 'fresh-early' }]);
  });
  await assert.rejects(prepareWorkspaceHistoryBranch(first, [live], { terminalContinuation: async () => { throw Error('disk unavailable'); } }), /disk unavailable/);
  check('failed preparation leaves original saved and live identity intact', () => {
    assert.equal(JSON.stringify(original), before);
    assert.equal(live.historyKey, 'live-key');
  });
  console.log(`${checks} workspace terminal history checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
