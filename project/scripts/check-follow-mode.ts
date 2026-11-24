import {
  HOLD_MS, QUIET_MS, UNKNOWN_WRITE_WEIGHT, WRITE_ACTIVITY_CAP, WRITER_TICK_MS, WRITER_WINDOW_MS,
  nextFollow, recordWrites, writeWeight, type FollowClock,
} from '../src/renderer/lib/presence/follow-mode';
import { attribute, hookSignal } from '../src/renderer/lib/presence/ingest';
import { focusCoordinates } from '../src/renderer/lib/swarm/agent-focus';
import type { PresenceSignal } from '../src/renderer/lib/presence/types';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

const t0 = 1_000_000;
const live = new Set(['b1', 's1', 'c1']);
const idle: FollowClock = { current: null, lastSwitchAt: 0, mode: 'writer', paused: false };
const following: FollowClock = { ...idle, current: 'b1', lastSwitchAt: t0 };
const write = (agentId: string, at: number, chars: number, extra: Partial<PresenceSignal> = {}): PresenceSignal => ({
  agentId, path: `D:\\proj\\${agentId}.ts`, at, kind: 'edit', source: 'hook', fidelity: 'exact', confidence: 'certain',
  edit: { tool: 'Edit', inserted: 'x'.repeat(chars) }, ...extra,
});

const first = recordWrites([], [write('b1', t0, 400)], t0);
check('the first observed local agent is followed', nextFollow(idle, first, t0, live) === 'b1');
check('an empty global focus waits', nextFollow(idle, [], t0, live) === null);
const competition = recordWrites(first, [write('s1', t0 + 100, 120), write('c1', t0 + 200, 1)], t0 + 200);
check('latest activity wins independently of edit size', nextFollow(following, competition, t0 + 200, live) === 'c1');
const read = write('s1', t0 + 300, 0, { kind: 'read', edit: undefined });
const withRead = recordWrites(competition, [read], t0 + 300);
check('a newer read cannot displace the latest actual writer', nextFollow(following, withRead, t0 + 300, live) === 'c1');
check('reads alone do not invent a selected writer', nextFollow(idle, recordWrites([], [read], t0 + 300), t0 + 300, live) === null);
check('a read has zero write weight', writeWeight(read) === 0);
check('stopped agents cannot compete', nextFollow(following, withRead, t0 + 300, new Set(['c1'])) === 'c1');
check('closed or foreign IDs cannot remain selected', nextFollow(following, [], t0, new Set()) === null);
check('a retained location outside the new root cannot survive a quiet gap', nextFollow({ ...following, currentPath: 'D:/old/a.ts' }, [], t0, live, 'D:/new') === null);
check('a quiet active session remains selected', nextFollow(following, [], t0 + WRITER_WINDOW_MS * 20, live) === 'b1');
check('an out-of-root activity cannot win', nextFollow(idle, [...first, { agentId: 's1', at: t0 + 10, path: 'D:/other/a.ts', weight: 999, source: 'hook' }], t0 + 10, live, 'D:/proj') === 'b1');
check('pinned mode never follows another agent', nextFollow({ ...following, mode: 'pinned' }, withRead, t0 + 300, live) === 'b1');
check('an explicit pause never resumes itself', nextFollow({ ...idle, paused: true }, withRead, t0 + 300, live) === null);
check('a read does not deduplicate a later actual write to the same file', recordWrites(recordWrites([], [read], t0 + 300), [write('s1', t0 + 400, 5, { source: 'watch' })], t0 + 400).length === 2);

const hook = write('b1', t0 + 100, 500, { path: 'D:\\proj\\same.ts' });
const watch = write('b1', t0, 0, { path: 'd:/PROJ/same.ts', source: 'watch', fidelity: 'save', confidence: 'likely', edit: undefined });
const watchThenHook = recordWrites(recordWrites([], [watch], t0), [hook], t0 + 100);
check('a late hook replaces its watcher estimate with the actual inserted count', watchThenHook.length === 1 && watchThenHook[0].weight === 500);
const hookThenWatch = recordWrites(recordWrites([], [hook], t0 + 100), [{ ...watch, at: t0 + 200 }], t0 + 200);
check('a late watcher does not count an exact hook twice or extend its activity', hookThenWatch.length === 1 && hookThenWatch[0].at === hook.at);
check('a hook corrects an earlier inferred agent for the same save',
  recordWrites(recordWrites([], [{ ...watch, agentId: 's1' }], t0), [hook], t0 + 100).every((item) => item.agentId === 'b1'));
const twoSaves = recordWrites([], [watch, { ...watch, at: t0 + 700 }], t0 + 700);
check('a late hook matches the nearest save while retaining earlier work',
  recordWrites(twoSaves, [{ ...hook, at: t0 + 800 }], t0 + 800).some((item) => item.source === 'watch' && item.at === t0));
check('separate tool edits to the same file still count separately',
  recordWrites(watchThenHook, [{ ...hook, at: t0 + 200 }], t0 + 200).length === 2);
check('watcher create/modify bursts count as one estimated save',
  recordWrites([], [watch, { ...watch, at: t0 + 100 }], t0 + 100).length === 1);
check('an unchanged stamped event cannot count twice', recordWrites(watchThenHook, [hook], t0 + 100).length === 1);
check('anonymous events and folder activity cannot invent a writer',
  recordWrites([], [{ ...hook, agentId: null }, { ...hook, kind: 'folder' }], t0 + 100).length === 0);
check('removing a file retires its writing activity', recordWrites(watchThenHook, [{ ...hook, kind: 'gone' }], t0 + 100).length === 0);
check('old activity is pruned without incoming writes', recordWrites(first, [], t0 + WRITER_WINDOW_MS).length === 0);
check('the ledger stays bounded under a burst of writes',
  recordWrites([], Array.from({ length: WRITE_ACTIVITY_CAP + 50 }, (_, i) => write('b1', t0 + i, 1)), t0 + WRITE_ACTIVITY_CAP + 50).length === WRITE_ACTIVITY_CAP);
check('watcher-only saves use a bounded event estimate', writeWeight(watch) === UNKNOWN_WRITE_WEIGHT);
check('a deletion still counts as work', writeWeight(write('b1', t0, 0)) === 1);
check('MultiEdit counts every replacement instead of just its final edit',
  writeWeight({ ...hook, edit: { tool: 'MultiEdit', inserted: ['abc', 'defgh'] } }) === 8);
const wholeFile = hookSignal('b1', { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: 'D:\\proj\\file.ts', content: 'abcde' } }, t0);
check('whole-file Write retains its observed character count', !!wholeFile && writeWeight(wholeFile) === 5);
const sharedFolder = { path: 'D:/proj/src/edited.ts', at: t0, hooks: [], tiles: [
  { agentId: 'b1', cwd: 'D:/proj' }, { agentId: 's1', cwd: 'D:/proj' },
] };
check('a task-owned directory attributes a shell write without a tool hook',
  attribute({ ...sharedFolder, tasks: [{ agentId: 'b1', ownedFiles: ['src/'] }] }).agentId === 'b1');
check('an absolute task-owned directory attributes a nested shell write',
  attribute({ ...sharedFolder, tasks: [{ agentId: 'b1', ownedFiles: ['D:\\proj\\src\\'] }] }).agentId === 'b1');
check('task directory matching cannot claim a similarly named sibling',
  attribute({ ...sharedFolder, path: 'D:/proj/src-other/edited.ts', tasks: [{ agentId: 'b1', ownedFiles: ['src/'] }] }).agentId === null);
check('shared directory ownership stays ambiguous',
  attribute({ ...sharedFolder, tasks: [{ agentId: 'b1', ownedFiles: ['src/'] }, { agentId: 's1', ownedFiles: ['src/'] }] }).agentId === null);
check('header coordinates use the measured edit offset', JSON.stringify(focusCoordinates('one\ntwo\nthree', 6)) === JSON.stringify({ line: 2, column: 3 }));
check('header coordinates retain a known first character', focusCoordinates('one', 0)?.column === 1);
check('unknown or stale offsets never invent a header line', focusCoordinates('one', null) === null && focusCoordinates('one', 50) === null);

async function checkStoreLifecycle() {
  const Module = (await import('node:module')).default as unknown as { _load: (request: string, ...args: unknown[]) => unknown };
  const load = Module._load;
  type Row = import('../src/renderer/stores/open-workspaces-store').OpenEntry;
  const probeRow: Row = { key: 'probe', kind: 'swarm', contents: ['swarm'], swarmWorkspaceId: 'probe', name: 'Probe', renamed: false };
  const otherRow: Row = { key: 'other', kind: 'terminals', contents: ['terminals'], workspaceId: 'other', name: 'Other', renamed: false };
  const rows = { entries: [probeRow, otherRow], activeKey: 'probe' as string | null };
  const rowListeners = new Set<(state: typeof rows, previous: typeof rows) => void>();
  const replaceRows = (entries: Row[], activeKey: string | null) => {
    const previous = { ...rows }; rows.entries = entries; rows.activeKey = activeKey;
    for (const listener of rowListeners) listener(rows, previous);
  };
  Module._load = function(request, ...args) {
    if (request.endsWith('/resource-store')) return { reportResources: () => {}, useResourceStore: { getState: () => ({ snapshot: null }), subscribe: () => () => {} } };
    if (request.endsWith('/open-workspaces-store')) return { useOpenWorkspacesStore: { getState: () => rows, subscribe: (callback: (state: typeof rows, previous: typeof rows) => void) => { rowListeners.add(callback); return () => rowListeners.delete(callback); } } };
    if (request.endsWith('/enhanced-workspace-store')) return { useEnhancedWorkspaceStore: { getState: () => ({ currentWorkspaceId: null }) } };
    return load.call(this, request, ...args);
  };
  let storeModule;
  try { storeModule = await import('../src/renderer/stores/presence-store'); } finally { Module._load = load; }
  const { acquirePresence, allMarks, latestAgentWrite, usePresenceStore: presence } = storeModule;
  const { useTerminalStore: terminals } = await import('../src/renderer/stores/terminal-store');
  const { useSwarmStore: swarms } = await import('../src/renderer/stores/swarm-store');
  const { useFileExplorerStore: explorer } = await import('../src/renderer/stores/file-explorer-store');
  const { recordTerminalLines, recentAgentTarget, forgetTerminalLines } = await import('../src/renderer/lib/swarm/agent-focus');
  const saved = { presence: presence.getState(), terminals: terminals.getState(), swarms: swarms.getState(), explorer: explorer.getState() };
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalNow = Date.now, originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
  let now = t0 * 2;
  let tick: () => void = () => { throw new Error('presence clock was not installed'); };
  let hookSink: (payload: { agentId: string; event: Record<string, unknown> }) => void = () => {};
  let treeSink: (payload: { watchId: string; path: string; at: number; kind: 'modify' }) => void = () => {};
  let release: (() => void) | undefined;
  const root = 'D:/proj';
  const emit = (id: string, hook_event_name: string, chars = 0, extra: Record<string, unknown> = {}) => hookSink({ agentId: `${id}.stamp`, event: {
    hook_event_name, tool_name: 'Edit', tool_input: { file_path: `${root}/${id}.ts`, new_string: 'x'.repeat(chars) }, ...extra,
  } });
  const advance = (ms = WRITER_TICK_MS) => { now += ms; tick(); };
  const setup = () => {
    release?.();
    replaceRows([probeRow, otherRow], 'probe');
    for (const id of ['b1', 's1', 'human']) forgetTerminalLines(id);
    now += WRITER_WINDOW_MS * 3;
    terminals.setState({ sessions: ['b1', 's1', 'human'].map(id => ({ id, name: id, type: 'terminal', cwd: root,
      shell: 'cmd.exe', createdAt: now, isActive: true, background: true, workspaceId: 'probe',
      ...(id === 'human' ? {} : { cliId: 'codex', historyKey: id }) })) });
    swarms.setState({ swarms: { probe: {
      workspaceId: 'probe', name: 'Focus lifecycle check', rootPath: root, goal: '', status: 'active', createdAt: now,
      agents: ['b1', 's1'].map(id => ({ id, sessionId: id, historyKey: id, workspaceId: 'probe', label: id, agentType: 'codex',
        role: 'builder', status: 'running', autoApprove: false, launchMode: 'normal', paneId: id, createdAt: now, lastActivityAt: now })),
      goals: [], tasks: [], messages: [], planEventIds: [], supportingKnowledge: [], selectedSkills: [],
    } } });
    explorer.setState({ rootPath: root, treeWatchId: 'focus-check' });
    presence.setState({ byAgent: {}, anon: {}, coarse: {}, following: null, followMode: 'writer', followWas: null, followPaused: false, lastSwitchAt: 0 });
    release = acquirePresence(root, { key: 'row:probe', rootPath: root, workspaceId: null, swarmWorkspaceId: 'probe', terminalIds: [] });
    presence.getState().setFollowMode('writer');
    emit('b1', 'PostToolUse', 400);
  };
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { spalestudio: {
      onClaudeHookEvent: (sink: typeof hookSink) => { hookSink = sink; return () => {}; },
      onFsTreeFile: (sink: typeof treeSink) => { treeSink = sink; return () => {}; },
    } } });
    Date.now = () => now;
    globalThis.setInterval = ((callback: () => void, ms: number) => {
      if (ms !== WRITER_TICK_MS) throw new Error(`Unexpected timer: ${ms}`);
      tick = callback;
      return 1;
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = (() => {}) as typeof clearInterval;

    setup();
    check('the store follows a roster-owned terminal session from a hook', presence.getState().following === 'b1');
    now += 100;
    hookSink({ agentId: 's1.stamp', event: { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: root + '/reference.ts' } } });
    check('a reader whose status still says running does not displace an editing agent', presence.getState().following === 'b1');
    hookSink({ agentId: 'b1.stamp', event: { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: root + '/reference.ts' } } });
    check('the selected writer retains its edit file after reading a reference', latestAgentWrite('b1')?.path === root + '/b1.ts'
      && presence.getState().byAgent.b1?.path === root + '/reference.ts');
    check('global marks show the retained edit while pinned marks show the later read',
      allMarks(presence.getState(), 'b1').find(mark => mark.agentId === 'b1')?.path === root + '/b1.ts'
      && allMarks(presence.getState()).find(mark => mark.agentId === 'b1')?.path === root + '/reference.ts');
    advance(QUIET_MS + WRITER_TICK_MS);
    check('the store clock retains its writer through a quiet gap', presence.getState().following === 'b1');
    advance(WRITER_WINDOW_MS * 20);
    check('the store retains its writer even after the marker expires', presence.getState().following === 'b1' && !presence.getState().byAgent.b1);

    for (const event of ['Stop', 'SessionEnd', 'StopFailure', 'Interrupt']) {
      setup();
      recordTerminalLines('b1', 'Edit(b1.ts)\n  40 + terminal change\n', now);
      check(`${event} fixture has a live terminal writing target`, recentAgentTarget('b1', root)?.writing === true);
      now += 100;
      emit('s1', 'PostToolUse', 50);
      emit('b1', event);
      check(`${event} drops the retained edit location`, latestAgentWrite('b1') === undefined);
      check(`${event} excludes a stopped reader from fallback election`, !presence.getState().isAgentActive('b1'));
      check(`${event} immediately releases its global selection`, presence.getState().following === 's1');
      advance();
      check(`${event} cannot revive its stale terminal target on the next tick`, presence.getState().following === 's1');
      treeSink({ watchId: 'focus-check', path: `${root}/b1.ts`, at: now, kind: 'modify' });
      emit('s1', 'Stop');
      emit('b1', 'UserPromptSubmit');
      advance();
      check(`${event} resume waits for new work instead of old terminal or watcher activity`, presence.getState().following === null);
      emit('b1', 'PostToolUse', 300);
      check(`${event} writer can be followed again on its next actual edit`, presence.getState().following === 'b1');
    }

    setup();
    recordTerminalLines('b1', 'Edit(b1.ts)\n  40 + old turn\n', now);
    now += 100;
    emit('b1', 'Stop');
    now += WRITER_TICK_MS;
    recordTerminalLines('b1', 'Edit(b1.ts)\n  80 + next turn\n', now);
    advance();
    check('a CLI with no prompt-start hook resumes on a new terminal write', presence.getState().following === 'b1');

    setup();
    emit('b1', 'Stop');
    now += WRITER_TICK_MS;
    recordTerminalLines('s1', 'Edit(s1.ts)\n  20 + watcher-only change\n', now);
    treeSink({ watchId: 'focus-check', path: `${root}/s1.ts`, at: now, kind: 'modify' });
    check('a roster-owned terminal supplies watcher attribution and tool activity',
      presence.getState().following === 's1' && presence.getState().byAgent.s1?.source === 'watch');

    setup();
    const shellSwarm = swarms.getState().swarms.probe;
    swarms.setState({ swarms: { probe: { ...shellSwarm, tasks: [{ id: 'shell-write', workspaceId: 'probe', goalId: 'goal',
      title: 'Change source', status: 'building', ownerAgentLabel: 's1', ownedFiles: ['src/'], acceptanceCriteria: [],
      dependsOn: [], notes: [], createdAt: now, updatedAt: now }] } } });
    now += 100;
    treeSink({ watchId: 'focus-check', path: root + '/src/shell.ts', at: now, kind: 'modify' });
    check('a shell-made write selects its task owner while the other agent still says running',
      presence.getState().following === 's1' && latestAgentWrite('s1')?.path === root + '/src/shell.ts'
      && presence.getState().byAgent.s1?.source === 'watch');
    now += 100;
    treeSink({ watchId: 'retired-watch', path: root + '/src/foreign.ts', at: now, kind: 'modify' });
    check('a stale watch cannot replace the retained shell-write location', latestAgentWrite('s1')?.path === root + '/src/shell.ts');

    setup();
    emit('b1', 'Stop');
    const idleSwarm = swarms.getState().swarms.probe;
    swarms.setState({ swarms: { probe: { ...idleSwarm, agents: idleSwarm.agents.map(a => ({ ...a, status: 'idle' })) } } });
    recordTerminalLines('human', 'Edit(human.ts)\n  20 + a person owns this shell\n', now);
    treeSink({ watchId: 'focus-check', path: `${root}/human.ts`, at: now, kind: 'modify' });
    advance();
    check('a user shell cannot become an agent or claim its watcher save',
      presence.getState().following === null && !presence.getState().byAgent.human
      && !!presence.getState().anon['d:\\proj\\human.ts']);

    for (const status of ['idle', 'done', 'error'] as const) {
      setup();
      now += 100;
      emit('s1', 'PostToolUse', 50);
      const swarm = swarms.getState().swarms.probe;
      swarms.setState({ swarms: { probe: { ...swarm, agents: swarm.agents.map(a => a.id === 'b1' ? { ...a, status } : a) } } });
      advance();
      check(`swarm ${status} hands off within one 250 ms tick`, presence.getState().following === 's1');
    }
    setup();
    now += 100;
    emit('s1', 'PostToolUse', 50);
    terminals.setState({ sessions: terminals.getState().sessions.filter(s => s.id !== 'b1') });
    advance();
    check('session closure hands off within one 250 ms tick', presence.getState().following === 's1');

    setup();
    const scopeA = { key: 'row:probe', rootPath: root, workspaceId: null, swarmWorkspaceId: 'probe', terminalIds: [] };
    const scopeB = { key: 'row:other', rootPath: root, workspaceId: 'other', swarmWorkspaceId: null, terminalIds: [] };
    presence.getState().setFollowMode('writer');
    presence.getState().setScope({ ...scopeA, rootPath: 'D:/other' });
    check('changing folder in the same row clears a foreign global location', presence.getState().following === null);
    advance();
    check('a later tick cannot restore its old out-of-root location', presence.getState().following === null);
    presence.getState().setScope(scopeA);
    presence.getState().follow('b1');
    presence.getState().setScope(scopeB);
    check('another workspace does not inherit a same-folder pin', presence.getState().following === null && presence.getState().scopeKey === 'row:other');
    presence.getState().setFollowMode('writer');
    emit('b1', 'PostToolUse', 500);
    check('foreign same-folder work cannot win the selected scope', presence.getState().following === null);
    check('inactive workspace markers are retained independently of selection', !!presence.getState().byAgent.b1);
    presence.getState().breakFollow();
    presence.getState().setScope(scopeA);
    check('returning to a workspace restores its own pin', presence.getState().following === 'b1' && !presence.getState().followPaused);
    presence.getState().setScope(scopeB);
    check('explicit pause belongs to its workspace', presence.getState().followPaused && presence.getState().followMode === 'writer');
    presence.getState().setScope(scopeA);
    recordTerminalLines('b1', 'Read(b1.ts)\n', now);
    terminals.setState({ sessions: terminals.getState().sessions.map(session => session.id === 'b1' ? { ...session, runtimeProcessId: 'replacement', runtimeState: 'agent' } : session) });
    check('new process drops the previous pin, marker and parsed location', presence.getState().following === null && !presence.getState().byAgent.b1 && recentAgentTarget('b1', root) === null);
    terminals.setState({ sessions: terminals.getState().sessions.map(session => session.id === 'b1' ? { ...session, runtimeState: 'shell' } : session) });
    emit('b1', 'PostToolUse', 900);
    check('a shell cannot revive presence through an old agent hook', !presence.getState().byAgent.b1 && !presence.getState().isAgentActive('b1'));

    setup();
    terminals.setState({ sessions: terminals.getState().sessions.map(session => session.id === 'b1' ? { ...session, archiveId: 'archive-new' } : session) });
    emit('b1', 'PostToolUse', 999, { spale_archive_id: 'archive-old' });
    check('an enqueued predecessor hook cannot restore a new process marker', !presence.getState().byAgent.b1 && presence.getState().following === null);
    emit('b1', 'PostToolUse', 50, { spale_archive_id: 'archive-new' });
    check('a hook for the current archive still updates focus', !!presence.getState().byAgent.b1 && presence.getState().following === 'b1');
    emit('b1', 'Stop', 0, { spale_archive_id: 'archive-old' });
    check('an enqueued predecessor Stop cannot retire the new process', presence.getState().isAgentActive('b1') && !!presence.getState().byAgent.b1);
    for (const malformed of ['', null, 12]) {
      emit('b1', 'Stop', 0, { spale_archive_id: malformed });
      check(`a malformed generation field cannot retire current work: ${JSON.stringify(malformed)}`, presence.getState().isAgentActive('b1'));
    }
    emit('b1', 'Stop');
    check('legacy native hooks without a generation field remain supported', !presence.getState().isAgentActive('b1'));
    terminals.setState({ sessions: terminals.getState().sessions.map(session => session.id === 'b1' ? { ...session, archiveId: undefined } : session) });
    emit('b1', 'PostToolUse', 80, { spale_archive_id: 'archive-new' });
    check('new-format hooks wait for known native archive ownership', !presence.getState().byAgent.b1);

    for (const paused of [false, true]) {
      setup();
      presence.getState().follow('b1');
      if (paused) presence.getState().breakFollow();
      replaceRows([otherRow], 'other');
      presence.getState().setScope(scopeB);
      replaceRows([probeRow, otherRow], 'probe');
      presence.getState().setScope(scopeA);
      check(`closing a row cannot resurrect its ${paused ? 'paused' : 'pinned'} follow when its key is reused`,
        presence.getState().following === null && presence.getState().followWas === null && !presence.getState().followPaused);
    }

    setup();
    presence.getState().follow('b1');
    emit('b1', 'Stop');
    advance(WRITER_WINDOW_MS);
    check('stop handling preserves a pinned follow', presence.getState().following === 'b1' && presence.getState().followMode === 'pinned');
    presence.getState().setFollowMode('writer');
    presence.getState().breakFollow();
    emit('s1', 'PostToolUse', 1_000);
    advance();
    check('stop handling and new writes cannot undo an explicit pause', presence.getState().following === null && presence.getState().followPaused);
  } finally {
    release?.();
    for (const id of ['b1', 's1', 'human']) forgetTerminalLines(id);
    presence.setState(saved.presence, true);
    terminals.setState(saved.terminals, true);
    swarms.setState(saved.swarms, true);
    explorer.setState(saved.explorer, true);
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    globalThis.clearInterval = originalClear;
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

checkStoreLifecycle().then(() => {
  if (failures) { console.log(`\n${failures} follow-mode check(s) failed.`); process.exitCode = 1; }
  else console.log('\nAll follow-mode checks passed.');
}).catch(error => { console.error(error); process.exitCode = 1; });
