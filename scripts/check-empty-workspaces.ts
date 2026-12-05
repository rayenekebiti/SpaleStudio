import { emptyWorkspaces, isEmptyGrid, type EmptySweepInput } from '../src/renderer/stores/empty-workspaces-rules';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

const NOW = Date.parse('2026-09-03T12:00:00Z');
const old = new Date(NOW - 10 * 60_000).toISOString();
const base = (over: Partial<EmptySweepInput> = {}): EmptySweepInput => ({
  saved: [{ id: 'test', lastOpened: old }],
  windows: new Map([['test', 0]]),
  currentWorkspaceId: null,
  liveTerminals: 0,
  entries: [],
  swarmWorkspaceIds: new Set(),
  now: NOW,
  ...over,
});

check('a saved workspace with no window is removed', emptyWorkspaces(base()).remove.join() === 'test');
check('one with a window is kept', emptyWorkspaces(base({ windows: new Map([['test', 1]]) })).remove.length === 0);
check('one the arm could not count is kept', emptyWorkspaces(base({ windows: new Map() })).remove.length === 0);
check('a swarm\'s workspace is kept', emptyWorkspaces(base({ swarmWorkspaceIds: new Set(['test']) })).remove.length === 0);
check('a row holding a tool tab keeps its workspace', emptyWorkspaces(base({ entries: [{ workspaceId: 'test', contents: ['terminals', 'board'] }] })).remove.length === 0);
check('a plain grid row does not', emptyWorkspaces(base({ entries: [{ workspaceId: 'test', contents: ['terminals'] }] })).remove.join() === 'test');
check('the workspace on screen is kept while its grid shows a terminal', emptyWorkspaces(base({ currentWorkspaceId: 'test', liveTerminals: 1 })).remove.length === 0);
check('the workspace on screen goes when its grid is empty', emptyWorkspaces(base({ currentWorkspaceId: 'test', liveTerminals: 0 })).remove.join() === 'test');
check('another workspace\'s live grid says nothing about this one', emptyWorkspaces(base({ currentWorkspaceId: 'other', liveTerminals: 3 })).remove.join() === 'test');
const fresh = { saved: [{ id: 'test', lastOpened: new Date(NOW - 5_000).toISOString() }] };
const instant = emptyWorkspaces(base(fresh));
check('by default a record touched seconds ago goes at once (instant)', instant.remove.join() === 'test' && instant.young === false);
const young = emptyWorkspaces(base({ ...fresh, youngMs: 30_000 }));
check('with a grace period asked for, it is kept and flagged for a later look', young.remove.length === 0 && young.young === true);
check('an unreadable lastOpened is not "young"', emptyWorkspaces(base({ saved: [{ id: 'test', lastOpened: '' }] })).remove.join() === 'test');
const many = emptyWorkspaces(base({
  saved: [{ id: 'a', lastOpened: old }, { id: 'b', lastOpened: old }, { id: 'c', lastOpened: old }],
  windows: new Map([['a', 0], ['b', 2], ['c', 0]]),
}));
check('only the empty ones go, in list order', many.remove.join() === 'a,c' && many.young === false);

check('a populated terminal config may be saved', !isEmptyGrid({ terminalConfigs: [{}] }));
check('a live terminal id may be saved', !isEmptyGrid({ terminalSessionIds: ['shell'] }));
check('an empty grid cannot overwrite the saved snapshot', isEmptyGrid({ terminalConfigs: [], terminalSessionIds: [] }));
check('empty configs alone cannot be saved', isEmptyGrid({ terminalConfigs: [] }));
check('empty session ids alone cannot be saved', isEmptyGrid({ terminalSessionIds: [] }));
check('a silent partial update is not an empty grid', !isEmptyGrid({}));
check('configs preserve a grid when runtime ids are absent', !isEmptyGrid({ terminalConfigs: [{}], terminalSessionIds: [] }));
check('live ids preserve a grid before configs arrive', !isEmptyGrid({ terminalConfigs: [], terminalSessionIds: ['shell'] }));

if (failures) { console.log(`\n${failures} empty-workspace check(s) failed.`); process.exit(1); }
console.log('\nAll empty-workspace checks passed.');
