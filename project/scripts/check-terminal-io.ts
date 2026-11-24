import type { Terminal } from '@xterm/xterm';

class FakeTerm {
  out: string[] = [];
  write(d: string): void { this.out.push(d); }
  get text(): string { return this.out.join(''); }
}

let emit: (id: string, data: string, metadata?: import('../src/shared/resource-types').TerminalArchivePosition) => void = () => {};
let listenerCount = 0;

(globalThis as unknown as { window: unknown }).window = {
  spalestudio: {
    onTerminalData(cb: typeof emit) {
      listenerCount++;
      emit = cb;
      return () => { listenerCount--; };
    },
  },
};

async function main() {
const {
  beginTerminalIO, attachTerminalSink, detachTerminalSink, endTerminalIO, releaseTerminalView, freezeTerminalIO,
  supersedeQueuedOutput, pendingBytesFor, terminalArchiveId, rebindTerminalArchive, recentOutput, appliedTerminalPosition, terminalArchiveGeneration, terminalIOEpochIsCurrent,
  tapTerminalOutput, recentRawOutput,
} = await import('../src/renderer/lib/terminal-io');

const as = (t: FakeTerm) => t as unknown as Terminal;

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

{
  const id = 'archive-before-mount';
  beginTerminalIO(id);
  emit(id, 'first output', { archiveId: 'native-start-archive', seq: 2, cursor: 250 });
  check('archive identity is known before a parser mounts', terminalArchiveId(id) === 'native-start-archive');
  endTerminalIO(id);
  check('session cleanup releases archive identity', terminalArchiveId(id) === undefined);
}

{
  const id = 'same-tile-new-shell';
  const term = new FakeTerm();
  attachTerminalSink(id, as(term), beginTerminalIO(id));
  emit(id, 'old agent output\r\n', { archiveId: 'old-generation', seq: 10, cursor: 500 });
  rebindTerminalArchive(id, 'new-generation');
  emit(id, 'shell> ', { archiveId: 'new-generation', seq: 2, cursor: 100 });
  check('shell recovery retains the same parser and old visible output', term.text === 'old agent output\r\nshell> ');
  check('old watermark cannot discard new generation output', terminalArchiveId(id) === 'new-generation' && recentOutput(id) === 'shell> ');
  rebindTerminalArchive(id, 'new-generation');
  check('late recovery reply keeps already delivered shell output', recentOutput(id) === 'shell> ');
  emit(id, 'echo works\r\nworks', { archiveId: 'new-generation', seq: 3, cursor: 180 });
  check('same sink continues receiving ordinary shell output', term.text.endsWith('echo works\r\nworks'));
  endTerminalIO(id);
}

{
  const id = 'archive-callback-generation';
  const callbacks: Array<() => void> = [];
  const out: string[] = [];
  const term = { write(data: string, callback?: () => void) { out.push(data); if (callback) callbacks.push(callback); } } as unknown as Terminal;
  const epoch = beginTerminalIO(id); attachTerminalSink(id, term, epoch);
  emit(id, 'old visible', { archiveId: 'old', seq: 500, cursor: 50000 });
  callbacks.shift()!();
  const oldGeneration = terminalArchiveGeneration(id);
  emit(id, 'old late callback', { archiveId: 'old', seq: 501, cursor: 50100 });
  const oldCallback = callbacks.shift()!;
  rebindTerminalArchive(id, 'new');
  check('recovery advances archive generation without retiring the mounted view', terminalArchiveGeneration(id) !== oldGeneration && terminalIOEpochIsCurrent(id, epoch));
  check('old applied watermark is cleared on archive recovery', appliedTerminalPosition(id) === undefined);
  emit(id, 'new prompt', { archiveId: 'new', seq: 2, cursor: 200 }); callbacks.shift()!();
  oldCallback();
  check('new low sequence is acknowledged and a late old callback cannot overwrite it', appliedTerminalPosition(id)?.archiveId === 'new' && appliedTerminalPosition(id)?.seq === 2);
  rebindTerminalArchive(id, 'new');
  check('late same-generation recovery reply preserves its parsed watermark', appliedTerminalPosition(id)?.seq === 2);
  detachTerminalSink(id, term);
  emit(id, 'new queued', { archiveId: 'new', seq: 3, cursor: 300 });
  emit(id, 'next shell queued', { archiveId: 'next', seq: 1, cursor: 100 });
  attachTerminalSink(id, term, epoch);
  while (callbacks.length) callbacks.shift()!();
  check('recovery keeps queued generations in order while acknowledging only the current one', out.slice(-2).join('|') === 'new queued|next shell queued' && appliedTerminalPosition(id)?.archiveId === 'next' && appliedTerminalPosition(id)?.seq === 1);
  endTerminalIO(id);
}


{
  const s = 'sess-retile';
  const first = new FakeTerm();
  attachTerminalSink(s, as(first), beginTerminalIO(s));
  emit(s, 'before ');
  check('output reaches a live sink', first.text === 'before ', first.out);

  detachTerminalSink(s, as(first));
  emit(s, 'DURING-HOLE ');
  check('output during the hole is queued, not dropped',
    pendingBytesFor(s) === 'DURING-HOLE '.length * 2, pendingBytesFor(s));

  const second = new FakeTerm();
  attachTerminalSink(s, as(second), beginTerminalIO(s));
  check('the queue is flushed into the new terminal', second.text === 'DURING-HOLE ', second.out);
  check('and the queue is emptied', pendingBytesFor(s) === 0, pendingBytesFor(s));

  emit(s, 'after');
  check('later output goes straight through', second.text === 'DURING-HOLE after', second.out);
  check('nothing leaks back into the old terminal', first.text === 'before ', first.out);
  endTerminalIO(s);
}


{
  const s = 'sess-strict';
  const dead = new FakeTerm();
  const live = new FakeTerm();

  const e1 = beginTerminalIO(s);
  const e2 = beginTerminalIO(s);
  attachTerminalSink(s, as(live), e2);
  emit(s, 'one ');
  check('the current mount owns the sink', live.text === 'one ', live.out);

  attachTerminalSink(s, as(dead), e1);
  emit(s, 'two');
  check('a stale epoch cannot claim the sink', dead.out.length === 0, dead.out);
  check('output keeps reaching the live terminal', live.text === 'one two', live.out);
  endTerminalIO(s);
}

{
  const s = 'sess-stale-detach';
  const oldTerm = new FakeTerm();
  const newTerm = new FakeTerm();
  attachTerminalSink(s, as(oldTerm), beginTerminalIO(s));
  attachTerminalSink(s, as(newTerm), beginTerminalIO(s));
  detachTerminalSink(s, as(oldTerm));
  emit(s, 'still flowing');
  check('a stale detach does not null a newer sink', newTerm.text === 'still flowing', newTerm.out);
  endTerminalIO(s);
}



{
  const id = 'released-during-replay'; const oldTerm = new FakeTerm();
  const epoch = beginTerminalIO(id); attachTerminalSink(id, as(oldTerm), epoch);
  freezeTerminalIO(id, as(oldTerm)); releaseTerminalView(id, as(oldTerm), epoch);
  attachTerminalSink(id, as(oldTerm), epoch); emit(id, 'after teardown');
  check('replay finally cannot reattach a released parser', oldTerm.out.length === 0);
  const live = new FakeTerm(); attachTerminalSink(id, as(live), beginTerminalIO(id));
  check('released replay output reaches the next live view', live.text === 'after teardown');
  releaseTerminalView(id, as(oldTerm), epoch); emit(id, ' still live');
  check('late view release cannot retire the replacement', live.text === 'after teardown still live');
  endTerminalIO(id);
}
{
  const s = 'sess-dockback';
  const t = new FakeTerm();
  attachTerminalSink(s, as(t), beginTerminalIO(s));
  detachTerminalSink(s, as(t));
  emit(s, 'work done in the floating window');
  check('the queue fills while detached', pendingBytesFor(s) > 0, pendingBytesFor(s));

  supersedeQueuedOutput(s);
  check('a newer capture drops the queue', pendingBytesFor(s) === 0, pendingBytesFor(s));

  const back = new FakeTerm();
  attachTerminalSink(s, as(back), beginTerminalIO(s));
  check('so nothing is shown twice on dock-back', back.out.length === 0, back.out);
  endTerminalIO(s);
}


{
  const s = 'sess-untracked';
  emit(s, 'nobody is listening for this');
  check('an untracked session is ignored, not tracked', pendingBytesFor(s) === 0, pendingBytesFor(s));
}

{
  const s = 'sess-ended';
  const t = new FakeTerm();
  attachTerminalSink(s, as(t), beginTerminalIO(s));
  detachTerminalSink(s, as(t));
  emit(s, 'queued');
  endTerminalIO(s);
  emit(s, 'after end');
  check('ending a session stops collecting for it', pendingBytesFor(s) === 0, pendingBytesFor(s));
}

{
  check('exactly one ipc listener is registered', listenerCount === 1, listenerCount);
}

{
  const s = 'sess-cap';
  const t = new FakeTerm();
  attachTerminalSink(s, as(t), beginTerminalIO(s));
  detachTerminalSink(s, as(t));
  const chunk = 'x'.repeat(512 * 1024);
  for (let i = 0; i < 12; i++) emit(s, chunk);
  const held = pendingBytesFor(s);
  check('a detached session cannot grow without bound', held <= 8 * 1024 * 1024, held);
  check('and it still holds the most recent output', held > 0, held);
  endTerminalIO(s);
}


const { sessionToAdopt, buildAdoptedSession, ownedSessionToRestore, liveSessionsHoldingHistory, AmbiguousWorkspaceTerminalError, WorkspaceTerminalVerificationError } = await import('../src/renderer/lib/session-adoption');
type Desc = import('../src/shared/types').TerminalSession;

const desc = (over: Partial<Desc> = {}): Desc => ({
  id: 't3', type: 'terminal', name: 'Shell 1', cwd: 'D:\\proj', shell: 'C:\\WINDOWS\\system32\\cmd.exe',
  pid: 4242, createdAt: 1, isActive: true, ...over,
});
const liveOf = (...ds: Desc[]) => new Map(ds.map((d) => [d.id, d]));
const none = new Set<string>();

{
  const d = desc();
  const got = sessionToAdopt({
    config: { name: 'Shell 1', cwd: 'D:\\proj', shell: 'C:/Windows/System32/cmd.exe' },
    savedId: 't3', live: liveOf(d), claimed: none,
  });
  check('adopt: a live saved session is re-attached, shells compared across separators and case', got === d);

  const a = desc({ id: 't7', type: 'agent', cliId: 'claude', name: 'Claude 1' });
  const gotAgent = sessionToAdopt({
    config: { name: 'Claude 1', cwd: 'D:\\proj', type: 'agent', cliId: 'claude' },
    savedId: 't7', live: liveOf(a), claimed: none,
  });
  check('adopt: an agent tile re-attaches to the agent session running its CLI', gotAgent === a);
  check('adopt: a session saved before cliId existed defaults to claude on both sides',
    sessionToAdopt({ config: { name: 'C', cwd: 'D:\\p', type: 'agent' }, savedId: 't7', live: liveOf(a), claimed: none }) === a);
}

{
  const d = desc();
  const base = { config: { name: 'Shell 1', cwd: 'D:\\proj' }, live: liveOf(d), claimed: none };
  check('adopt: no saved id, no adoption', sessionToAdopt({ ...base, savedId: undefined }) === null);
  check('adopt: an id the shell no longer lists respawns', sessionToAdopt({ ...base, savedId: 't9' }) === null);
  check('adopt: a session whose child exited respawns',
    sessionToAdopt({ ...base, savedId: 't3', live: liveOf(desc({ isActive: false })) }) === null);
  check('adopt: a session a swarm agent holds is never stolen into a tile',
    sessionToAdopt({ ...base, savedId: 't3', claimed: new Set(['t3']) }) === null);
  check('adopt: an agent tile never takes a plain shell (the swarm-agent and missing-CLI shapes)',
    sessionToAdopt({ config: { name: 'C', cwd: 'D:\\p', type: 'agent', cliId: 'claude' }, savedId: 't3', live: liveOf(d), claimed: none }) === null);
  check('adopt: a plain tile never takes an agent session',
    sessionToAdopt({ ...base, savedId: 't3', live: liveOf(desc({ type: 'agent', cliId: 'claude' })) }) === null);
  check('adopt: a different CLI under a reused id respawns',
    sessionToAdopt({
      config: { name: 'C', cwd: 'D:\\p', type: 'agent', cliId: 'codex' },
      savedId: 't7', live: liveOf(desc({ id: 't7', type: 'agent', cliId: 'claude' })), claimed: none,
    }) === null);
  check('adopt: a different shell under a reused id respawns',
    sessionToAdopt({
      config: { name: 'S', cwd: 'D:\\p', shell: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
      savedId: 't3', live: liveOf(d), claimed: none,
    }) === null);
}

{
  const d = desc({ id: 't7', type: 'agent', cliId: 'claude', name: 'Agent', pid: 777 });
  const s = buildAdoptedSession(
    { name: 'My renamed Claude', cwd: 'D:\\elsewhere', type: 'agent', cliId: 'claude', agentId: 5, agentAvatar: 'A', conversationId: 9, autoAccept: true },
    d,
  );
  check('adopted session keeps the live id and pid', s.id === 't7' && s.pid === 777);
  check('adopted session wears the persisted name, cwd and agent identity',
    s.name === 'My renamed Claude' && s.cwd === 'D:\\elsewhere' && s.type === 'agent'
    && s.agentId === 5 && s.agentAvatar === 'A' && s.conversationId === 9 && s.autoAccept === true && s.cliId === 'claude');
  const governed = desc({ type: 'terminal', cliId: 'claude', resourceProvider: 'claude', historyKey: 'continued-key' });
  const config = { name: 'Continued', cwd: 'D:/proj', type: 'agent' as const, cliId: 'claude', historyKey: 'continued-key' };
  const adoption = { config, savedId: governed.id, live: liveOf(governed), claimed: none };
  check('adopt: exact resumed agent in a governed shell keeps its live process', sessionToAdopt(adoption) === governed);
  check('adopt: historical fallback shell cannot masquerade as a running agent',
    sessionToAdopt({ ...adoption, live: liveOf({ ...governed, resourceProvider: undefined }) }) === null);
  check('adopt: an agent intent from another provider cannot match',
    sessionToAdopt({ ...adoption, live: liveOf({ ...governed, resourceProvider: 'codex' }) }) === null);
  check('adopt: resumed shell requires exact saved history identity',
    sessionToAdopt({ ...adoption, config: { ...config, historyKey: undefined } }) === null);
  check('adopt: same CLI under reused native id cannot steal a different saved history',
    sessionToAdopt({ ...adoption, live: liveOf({ ...governed, type: 'agent', historyKey: 'different-key' }) }) === null);
  check('adopt: same shell under reused native id cannot steal a different saved history',
    sessionToAdopt({ ...adoption, config: { ...config, type: 'terminal' }, live: liveOf({ ...governed, historyKey: 'different-key' }) }) === null);
  const continued = buildAdoptedSession(config, governed);
  check('adopt: resumed shell wears the agent presentation while preserving native identity',
    continued.id === governed.id && continued.pid === governed.pid && continued.historyKey === governed.historyKey && continued.type === 'agent');
  const plain = buildAdoptedSession({ name: '', cwd: '' }, desc({ cliId: undefined }));
  check('an adopted plain shell falls back to the shell\'s own name and cwd',
    plain.name === 'Shell 1' && plain.cwd === 'D:\\proj' && plain.type === 'terminal' && plain.autoAccept === false);
}

{
  const session = desc({ id:'t7', type:'agent', cliId:'claude', workspaceId:'space-a', historyKey:'stable-a' });
  const config = { type:'agent' as const, cliId:'claude', historyKey:'stable-a', name:'Rex', cwd:'D:/same-folder' };
  const base = { config, savedId:'t7', workspaceId:'space-a', sessions:[session], live:liveOf(session), excluded:none };
  check('owned restore: foreground terminal is reused rather than duplicated', ownedSessionToRestore(base) === session);
  check('owned restore: unavailable native list retains an exact foreground owner', ownedSessionToRestore({...base,live:null}) === session);
  check('owned restore: unavailable native list still rejects a different history', ownedSessionToRestore({...base,live:null,config:{...config,historyKey:'different'}}) === null);
  check('owned restore: unavailable native list never takes another Space', ownedSessionToRestore({...base,live:null,workspaceId:'space-b'}) === null);
  check('owned restore: unavailable native list still excludes swarm ownership', ownedSessionToRestore({...base,live:null,excluded:new Set(['t7'])}) === null);
  for (const patch of [{savedId:'stale'}, {config:{...config,cliId:'codex'}}, {config:{...config,type:'terminal' as const}}]) {
    let verification: unknown;
    try { ownedSessionToRestore({...base,live:null,...patch}); } catch (error) { verification=error; }
    check('owned restore: native-list failure cannot guess stale, wrong-provider or wrong-kind owners', verification instanceof WorkspaceTerminalVerificationError && verification.code === 'workspace-terminal-verification-unavailable');
  }
  check('owned restore: stale runtime id can use one exact history key in its own Space', ownedSessionToRestore({...base,savedId:'t1'}) === session);
  const replacement = { ...session, cliId: 'opencode', name: 'Kai', historyBindingValid: false };
  check('owned restore: same-history pane keeps its current provider instead of duplicating the saved CLI',
    ownedSessionToRestore({ ...base, sessions: [replacement], live: liveOf(replacement) }) === replacement);
  const recoveredShell = { ...session, type: 'terminal' as const, cliId: undefined };
  check('owned restore: exited saved agent retains its verified current shell',
    ownedSessionToRestore({ ...base, sessions: [recoveredShell], live: liveOf(recoveredShell) }) === recoveredShell);
  check('owned restore: replacement provider still requires exact native history ownership',
    ownedSessionToRestore({ ...base, sessions: [replacement], live: liveOf({ ...replacement, historyKey: 'unrelated' }) }) === null);
  const sameName = { ...replacement, id: 't8', historyKey: 'different', pid: 900 };
  check('owned restore: equal display names do not merge distinct terminal identities',
    ownedSessionToRestore({ ...base, sessions: [replacement, sameName], live: liveOf(replacement, sameName) }) === replacement);
  check('owned restore: another Space cannot be selected by history or folder', ownedSessionToRestore({...base,workspaceId:'space-b'}) === null);
  check('owned restore: explicit workspace ownership is required', ownedSessionToRestore({...base,workspaceId:null}) === null);
  check('owned restore: a reused runtime id with another history is rejected', ownedSessionToRestore({...base,config:{...config,historyKey:'different'}}) === null);
  check('owned restore: a different native PID is not this renderer process', ownedSessionToRestore({...base,live:liveOf({...session,pid:999})}) === null);
  check('owned restore: a stopped native process is not reused', ownedSessionToRestore({...base,live:liveOf({...session,isActive:false})}) === null);
  let pendingProvider: unknown;
  try { ownedSessionToRestore({...base,live:liveOf({...session,cliId:'codex'})}); } catch (error) { pendingProvider=error; }
  check('owned restore: a newer native provider waits for reconciliation without duplicating the owned pane', pendingProvider instanceof WorkspaceTerminalVerificationError);
  check('owned restore: a swarm-owned or already used session is excluded', ownedSessionToRestore({...base,excluded:new Set(['t7'])}) === null);
  for (const patch of [{chatOwned:true},{background:true},{workspaceId:undefined}]) {
    const other={...session,...patch};
    check('owned restore: unrelated background, Chat and unowned sessions stay outside the Space', ownedSessionToRestore({...base,sessions:[other],live:liveOf(other)}) === null);
  }
  const parked={...session,background:true,workspaceParked:true};
  check('owned restore: a parked owned Space remains reusable', ownedSessionToRestore({...base,sessions:[parked],live:liveOf(parked)}) === parked);
  const asCreated={...parked,pid:null as unknown as number};
  check('owned restore: a parked agent whose store pid is still null (as created) is reused, not respawned',
    ownedSessionToRestore({...base,sessions:[asCreated],live:liveOf({...asCreated,pid:54056})}) === asCreated);
  const shellAsCreated=desc({id:'t3',workspaceId:'space-a',historyKey:'stable-s',background:true,workspaceParked:true,pid:null as unknown as number});
  check('owned restore: a parked plain shell whose store pid is still null is reused, not respawned',
    ownedSessionToRestore({...base,config:{name:'Terminal',cwd:'D:/same-folder',type:'terminal',historyKey:'stable-s',shell:'C:\\WINDOWS\\system32\\cmd.exe'},
      savedId:'t3',sessions:[shellAsCreated],live:liveOf({...shellAsCreated,pid:58012})}) === shellAsCreated);
  check('owned restore: a known store pid that differs from the shell is still another process',
    ownedSessionToRestore({...base,sessions:[{...parked,pid:4242}],live:liveOf({...parked,pid:999})}) === null);
  const duplicate={...session,id:'t8',pid:777};
  let ambiguity: unknown;
  try { ownedSessionToRestore({...base,savedId:'stale',sessions:[session,duplicate],live:liveOf(session,duplicate)}); }
  catch (error) { ambiguity=error; }
  check('owned restore: ambiguous same-history sessions fail closed instead of requesting a fresh spawn', ambiguity instanceof AmbiguousWorkspaceTerminalError && ambiguity.code === 'ambiguous-workspace-terminal');
  check('owned restore: an explicit correct id wins over an ambiguous history key', ownedSessionToRestore({...base,sessions:[session,duplicate],live:liveOf(session,duplicate)}) === session);
}

{
  const elsewhere = desc({ id:'t7', type:'agent', cliId:'claude', workspaceId:'space-b', historyKey:'stable-a' });
  const base = { historyKey:'stable-a', sessions:[elsewhere], live:liveOf(elsewhere), excluded:none };
  check('held history: a live CLI under another Space is found before a resume duplicates it',
    liveSessionsHoldingHistory(base).length === 1);
  check('held history: a parked owner counts — that is the reported case exactly',
    liveSessionsHoldingHistory({ ...base, sessions:[{...elsewhere,background:true,workspaceParked:true}],
      live:liveOf({...elsewhere,background:true,workspaceParked:true}) }).length === 1);
  check('held history: two owners are reported, so the caller can refuse instead of picking',
    liveSessionsHoldingHistory({ ...base, sessions:[elsewhere,{...elsewhere,id:'t8'}],
      live:liveOf(elsewhere,{...elsewhere,id:'t8'}) }).length === 2);
  check('held history: a different conversation is not held', liveSessionsHoldingHistory({ ...base, historyKey:'other' }).length === 0);
  check('held history: no history key never blocks a restore', liveSessionsHoldingHistory({ ...base, historyKey:undefined }).length === 0);
  check('held history: an exited process is not an owner',
    liveSessionsHoldingHistory({ ...base, sessions:[{...elsewhere,isActive:false}], live:liveOf({...elsewhere,isActive:false}) }).length === 0);
  check('held history: a store row the shell no longer lists is not an owner',
    liveSessionsHoldingHistory({ ...base, live:liveOf(desc({id:'t9'})) }).length === 0);
  check('held history: a native row whose history moved on is not an owner',
    liveSessionsHoldingHistory({ ...base, live:liveOf({...elsewhere,historyKey:'moved'}) }).length === 0);
  check('held history: a session already claimed by this restore is not a duplicate',
    liveSessionsHoldingHistory({ ...base, excluded:new Set(['t7']) }).length === 0);
  check('held history: Chat-owned terminals are never adopted into a Space',
    liveSessionsHoldingHistory({ ...base, sessions:[{...elsewhere,chatOwned:true}], live:liveOf({...elsewhere,chatOwned:true}) }).length === 0);
  check('held history: without the shell list the guard stands down rather than blocking on a stale row',
    liveSessionsHoldingHistory({ ...base, live:null }).length === 0);
}

{
  const id = 'mouse-encoding';
  const first = new FakeTerm();
  const firstEpoch = beginTerminalIO(id);
  attachTerminalSink(id, as(first), firstEpoch);
  check('a fresh view of a fresh session is given no mouse mode', first.text === '', first.out);
  emit(id, 'TUI\x1b[?1049h\x1b[?1002h\x1b[?10');
  emit(id, '06h ready');
  releaseTerminalView(id, as(first), firstEpoch);
  const second = new FakeTerm();
  attachTerminalSink(id, as(second), beginTerminalIO(id));
  check('a remounted view gets SGR back, even when the sequence was split across chunks', second.out[0] === '\x1b[?1006h', second.out);
  emit(id, '\x1b[?1006l\x1b[?1002l');
  detachTerminalSink(id, as(second));
  const third = new FakeTerm();
  attachTerminalSink(id, as(third), beginTerminalIO(id));
  check('an encoding the program turned off is not restored', !third.text.includes('\x1b[?1006h'), third.out);
  emit(id, '\x1b[?1000;1006h');
  detachTerminalSink(id, as(third));
  emit(id, 'queued\x1bc');
  const fourth = new FakeTerm();
  attachTerminalSink(id, as(fourth), beginTerminalIO(id));
  check('a full reset (RIS) clears it, also while no view was attached', fourth.text === 'queued\x1bc', fourth.out);
  emit(id, '\x1b[?1000;1006h');
  detachTerminalSink(id, as(fourth));
  emit(id, 'more output');
  const fifth = new FakeTerm();
  attachTerminalSink(id, as(fifth), beginTerminalIO(id));
  check('combined DECSET parameters count, and the mode comes before queued output', fifth.out[0] === '\x1b[?1006h' && fifth.out[1] === 'more output', fifth.out);
  endTerminalIO(id);
}

{
  const id = 'tapped-for-another-computer';
  beginTerminalIO(id);
  const seen: string[] = [];
  const untap = tapTerminalOutput(id, (data) => seen.push(data));
  emit(id, '\x1b[31mred\x1b[0m');
  emit(id, ' more', { archiveId: 'tap-archive', seq: 2, cursor: 20 });
  check('a tap gets every byte as it arrives, colours kept', seen.join('') === '\x1b[31mred\x1b[0m more', seen);
  check('the raw tail keeps the escape codes', recentRawOutput(id).includes('\x1b[31mred'), recentRawOutput(id));
  untap();
  emit(id, ' after');
  check('an untapped view gets nothing more', seen.join('') === '\x1b[31mred\x1b[0m more', seen);
  endTerminalIO(id);
}

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
