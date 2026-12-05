import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownedSpaceRecord, acceptOwnedRecord, claimTerminalHistory, SPACE_UNCHECKED_MESSAGE } from '../src/renderer/lib/entity-isolation';
import { loadSwarm, projectHistoryIndex, SwarmHistoryOwnerError } from '../src/renderer/lib/swarm/history';
import { prepareSwarmHistory } from '../src/renderer/lib/swarm/session-continuity';
import { foreignHistoryMessage } from '../src/shared/entity-names';

const logs: string[] = [];
const owners = new Map<string, string>();
let seed: Array<[string, string]> | null = null;
let claimFails = false;
const claims: Array<{ owner: string; keys: string[] }> = [];
async function terminalHistoryClaim(owner: string, keys: string[]) {
  claims.push({ owner, keys });
  if (claimFails) throw new Error('database is locked');
  if (seed) { for (const [o, k] of seed) if (!owners.has(k)) owners.set(k, o); seed = null; }
  const refused: string[] = [];
  for (const key of keys) {
    const found = owners.get(key);
    if (!found) owners.set(key, owner); else if (found !== owner) refused.push(key);
  }
  return { ok: true, refused };
}
const swarmDb = new Map<string, { record: Record<string, unknown>; messages: Array<Record<string, unknown>> }>();
const puts: Array<Record<string, unknown>> = [];
async function swarmHistory(op: string, input: Record<string, any>) {
  if (op === 'load') return { ok: true, record: structuredClone(swarmDb.get(input.workspaceId)?.record ?? null) };
  if (op === 'messages') { const m = swarmDb.get(input.workspaceId)?.messages ?? []; return { ok: true, messages: structuredClone(m), count: m.length, more: false }; }
  if (op === 'list') return { ok: true, records: [], more: false };
  if (op === 'import') return { ok: true };
  if (op === 'put') { puts.push(structuredClone(input)); return { ok: true }; }
  throw new Error('unexpected ' + op);
}
const continuation = (archive: string) => async (key: string) => ({ historyKey: key, latestArchiveId: archive, archiveIds: [archive] });
const g = globalThis as unknown as { window: unknown; spalestudio: unknown };
g.window = globalThis;
g.spalestudio = { jslog: (_level: string, line: string) => { logs.push(line); }, terminalHistoryClaim, swarmHistory };
console.warn = () => {};

async function main(): Promise<void> {

let passed = 0;
const pass = (name: string) => { passed++; console.log('PASS ' + name); };
const space = (id: string, line: string, extra: Record<string, unknown> = {}) => ({
  id, name: 'spalestudio', projectId: 'p', terminalConfigs: [{ name: 'Enzo', type: 'terminal', historyKey: line, archiveId: 'archive-' + line }], ...extra,
}) as any;
const fresh = () => { owners.clear(); claims.length = 0; logs.length = 0; seed = null; claimFails = false; };

{
  fresh();
  const toasts: string[] = [];
  const s1 = await ownedSpaceRecord('S1', space('S1', 'line-1'), 'saved history', m => toasts.push(m));
  const s2 = await ownedSpaceRecord('S2', space('S2', 'line-2'), 'saved history', m => toasts.push(m));
  assert.ok('data' in s1 && 'data' in s2);
  assert.equal(s1.data.terminalConfigs![0].historyKey, 'line-1');
  assert.equal(s1.data.terminalConfigs![0].archiveId, 'archive-line-1');
  assert.equal(s2.data.terminalConfigs![0].historyKey, 'line-2');
  const again2 = await ownedSpaceRecord('S2', space('S2', 'line-2'), 'recent list');
  const again1 = await ownedSpaceRecord('S1', space('S1', 'line-1'), 'sidebar');
  assert.ok('data' in again1 && 'data' in again2);
  assert.equal(again1.data.terminalConfigs![0].historyKey, 'line-1');
  assert.equal(again2.data.terminalConfigs![0].historyKey, 'line-2');
  assert.deepEqual(toasts, []);
  assert.deepEqual(claims.map(c => c.owner), ['space:S1', 'space:S2', 'space:S2', 'space:S1'], 'claimed by kind and id, never by name');
  pass('Two Spaces named "spalestudio" each open only their own history, in any order');
}
{
  fresh();
  const toasts: string[] = [];
  const swapped = await ownedSpaceRecord('S1', space('S2', 'line-2'), 'saved history', m => toasts.push(m));
  assert.deepEqual(swapped, { refused: 'owner' });
  assert.deepEqual(toasts, [foreignHistoryMessage('space')]);
  assert.ok(logs.some(l => l.startsWith('refused space:S1 at saved history: the record belongs to space:S2')), logs.join('\n'));
  assert.equal(claims.length, 0, 'nothing of the swapped record was even claimed');
  for (const ownerKey of ['space:S2', 'swarm:S1', 'board:S1', '']) {
    const r = await ownedSpaceRecord('S1', space('S1', 'line-1', { ownerKey }), 'automation', m => toasts.push(m));
    assert.deepEqual(r, { refused: 'owner' }, ownerKey);
  }
  for (const bad of [{ id: undefined }, { id: '' }, { id: 42 }]) {
    assert.deepEqual(await ownedSpaceRecord('S1', space('S1', 'line-1', bad), 'restart restore'), { refused: 'owner' });
  }
  pass('A Space record with a swapped, missing or corrupt id, or another owner\'s key, is refused visibly');
}
{
  fresh();
  const legacy = await ownedSpaceRecord('L1', space('L1', 'legacy-line'), 'saved history');
  assert.ok('data' in legacy);
  assert.equal(legacy.data.terminalConfigs![0].historyKey, 'legacy-line');
  const a = await ownedSpaceRecord('old-a', { id: 'old-a', name: 'Same', terminalConfigs: [{ name: 't' }] } as any, 'x');
  const b = await ownedSpaceRecord('old-b', { id: 'old-b', name: 'Same', terminalConfigs: [{ name: 't' }] } as any, 'x');
  assert.ok('data' in a && 'data' in b);
  assert.notEqual(a.data.terminalConfigs![0].historyKey, b.data.terminalConfigs![0].historyKey);
  pass('Records from before owner keys still open, and keyless records get lines of their own');
}
{
  fresh();
  const toasts: string[] = [];
  await ownedSpaceRecord('S1', space('S1', 'line-1'), 'saved history');
  const thief = await ownedSpaceRecord('S4', space('S4', 'line-1'), 'saved history', m => toasts.push(m), undefined, () => 'fresh-line');
  assert.ok('data' in thief);
  const tile = thief.data.terminalConfigs![0];
  assert.equal(tile.historyKey, 'fresh-line', 'a new, empty line');
  assert.equal(tile.archiveId, undefined, 'none of S1\'s runs is replayed');
  assert.equal(tile.name, 'Enzo', 'the tile itself still opens');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /One terminal in this Space had history that belongs to something else/);
  const owner = await ownedSpaceRecord('S1', space('S1', 'line-1'), 'saved history');
  assert.ok('data' in owner && owner.data.terminalConfigs![0].historyKey === 'line-1', 'S1 keeps its line');
  pass('A tile carrying another Space\'s history line starts empty; the owner keeps the line');
}
{
  fresh();
  seed = [['space:orig', 'shared'], ['space:copy', 'shared'], ['space:copy', 'copy-own']];
  const copyRecord = space('copy', 'shared', { terminalConfigs: [{ name: 'a', historyKey: 'shared', archiveId: 'x' }, { name: 'b', historyKey: 'copy-own' }] });
  const copy = await ownedSpaceRecord('copy', copyRecord, 'saved history', undefined, undefined, () => 'copy-fresh');
  const orig = await ownedSpaceRecord('orig', space('orig', 'shared'), 'saved history');
  assert.ok('data' in copy && 'data' in orig);
  assert.deepEqual(copy.data.terminalConfigs!.map(c => c.historyKey), ['copy-fresh', 'copy-own']);
  assert.equal(orig.data.terminalConfigs![0].historyKey, 'shared');
  assert.equal(copyRecord.terminalConfigs[0].historyKey, 'shared', 'the saved record itself is not rewritten by opening it');
  assert.notEqual(copy.data.id, orig.data.id);
  pass('Migrating duplicate-named legacy Spaces: the older keeps a shared line, both stay separate');
}
{
  fresh();
  claimFails = true;
  const toasts: string[] = [];
  const record = space('S1', 'line-1');
  assert.deepEqual(await ownedSpaceRecord('S1', record, 'saved history', m => toasts.push(m)), { refused: 'unchecked' });
  assert.deepEqual(toasts, [SPACE_UNCHECKED_MESSAGE]);
  assert.equal(record.terminalConfigs[0].historyKey, 'line-1', 'nothing replaced: the Space keeps its own lines');
  claimFails = false;
  const before = claims.length;
  await claimTerminalHistory('space', 'live-1234', [{ historyKey: 'grid-line' }], 'restore');
  assert.equal(claims.length, before);
  assert.ok('data' in await ownedSpaceRecord('S9', space('S9', 'grid-line'), 'saved history'));
  pass('Ownership that cannot be checked refuses to open; an unsaved grid never claims a line');
}
{
  fresh();
  const stale = { ...space('S2', 'line-2'), terminalSessionIds: ['t'] };
  assert.equal(acceptOwnedRecord('space', 'S1', stale, 'recovery cache'), false);
  assert.ok(logs.some(l => l.includes('refused space:S1 at recovery cache')));
  assert.equal(acceptOwnedRecord('space', 'S2', stale, 'recovery cache'), true);
  pass('A stale cache entry keyed by one Space but holding another is refused');
}

const swarmRecord = (ws: string, extra: Record<string, unknown> = {}) => ({
  workspaceId: ws, projectId: 'p', name: 'spalestudio', rootPath: 'D:/p', goal: 'g', status: 'idle', createdAt: 1,
  agents: [], messages: [], goals: [], tasks: [], planEventIds: [], supportingKnowledge: [], selectedSkills: [], ...extra,
}) as any;
const message = (ws: string, text: string) => ({ id: ws + '-m', workspaceId: ws, content: text, timestamp: 1, type: 'message' });
{
  fresh();
  swarmDb.clear();
  swarmDb.set('W1', { record: swarmRecord('W1', { ownerKey: 'swarm:W1' }), messages: [message('W1', 'history of W1')] });
  swarmDb.set('W2', { record: swarmRecord('W2'), messages: [message('W2', 'history of W2')] });
  const w1 = await loadSwarm({ ...swarmRecord('W1'), historyCold: true });
  const w2 = await loadSwarm({ ...swarmRecord('W2'), historyCold: true });
  assert.deepEqual(w1.messages.map(m => m.content), ['history of W1']);
  assert.deepEqual(w2.messages.map(m => m.content), ['history of W2']);
  pass('Two Swarms named "spalestudio" each load only their own messages');
}
{
  fresh();
  swarmDb.set('W2', { record: swarmRecord('W1'), messages: [message('W2', 'history of W2')] });
  await assert.rejects(loadSwarm({ ...swarmRecord('W2'), historyCold: true }), (e: Error) => e instanceof SwarmHistoryOwnerError && e.message === foreignHistoryMessage('swarm'));
  swarmDb.set('W1', { record: swarmRecord('W1'), messages: [message('W1', 'mine'), message('W2', 'stolen')] });
  await assert.rejects(loadSwarm({ ...swarmRecord('W1'), historyCold: true }), SwarmHistoryOwnerError);
  swarmDb.set('S1', { record: swarmRecord('S1', { ownerKey: 'space:S1' }), messages: [] });
  await assert.rejects(loadSwarm({ ...swarmRecord('S1'), historyCold: true }), SwarmHistoryOwnerError);
  assert.ok(logs.filter(l => l.startsWith('refused swarm:')).length >= 3, logs.join('\n'));
  pass('A tampered Swarm record or a foreign message is refused; a Space-typed record never opens as a Swarm');
}
{
  fresh();
  puts.length = 0;
  const legacy = {
    L1: swarmRecord('L1', { messages: [message('L1', 'l1')] }),
    L2: swarmRecord('L2', { messages: [message('L2', 'l2')] }),
    A: swarmRecord('B', { messages: [message('B', 'b')] }),
  };
  const index = await projectHistoryIndex('p', legacy);
  assert.deepEqual(Object.keys(index).sort(), ['L1', 'L2']);
  assert.deepEqual(puts.map(p => [p.workspaceId, p.legacyImport]), [['L1', true], ['L2', true]]);
  assert.ok(logs.some(l => l.includes('refused swarm:A at legacy snapshot import')));
  pass('Migrating the old snapshot keeps duplicate-named swarms apart and refuses a mis-keyed entry');
}
{
  fresh();
  const notes: string[] = [];
  const swarm = swarmRecord('S1');
  const agent = { id: 'agent', label: 'Builder 1', historyKey: 'space-line', archiveId: 'space-archive', historyOwner: 'x' } as any;
  owners.set('space-line', 'space:S1');
  const prepared = await prepareSwarmHistory(swarm, agent, true, continuation('space-archive'), () => 'agent-fresh', terminalHistoryClaim, m => notes.push(m));
  assert.equal(prepared.historyKey, 'agent-fresh');
  assert.equal(prepared.archiveId, undefined, 'nothing of the Space\'s runs is resumed');
  assert.match(notes[0], /Builder 1's saved history belongs to something else/);
  const own = { ...agent, historyKey: 'agent-line' };
  const resumed = await prepareSwarmHistory(swarm, own, true, continuation('agent-archive'), () => 'unused', terminalHistoryClaim, m => notes.push(m));
  assert.equal(resumed.historyKey, 'unused', 'a different historyOwner forks, as before');
  assert.equal(resumed.archiveId, 'agent-archive', 'seeded from its own line');
  assert.equal(owners.get('agent-line'), 'swarm:S1');
  pass('A Swarm agent never resumes a line a Space holds, even with the same id');
}

{
  fresh();
  const cards = [{ id: 't1', projectId: 'B1', title: 'one' }, { id: 't2', projectId: 'B2', title: 'two' }];
  assert.equal(acceptOwnedRecord('board', 'B1', cards[0], 'board tasks', undefined, 'projectId'), true);
  assert.equal(acceptOwnedRecord('board', 'B1', cards[1], 'board tasks', undefined, 'projectId'), false);
  assert.ok(logs.some(l => l.startsWith('refused board:B1 at board tasks')));
  pass('A Board shows only cards filed under its own id');
}

{
  const root = path.resolve(__dirname, '..');
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const wired: Array<[string, RegExp, string]> = [
    ['src/renderer/stores/enhanced-workspace-store.ts', /acceptOwnedRecord\('space', id, cached, 'recovery cache'\)/, 'Saved history / sidebar open: recovery cache'],
    ['src/renderer/stores/enhanced-workspace-store.ts', /ownedSpaceRecordOrNull\(id, loaded/, 'Saved history / sidebar open: saved record'],
    ['src/renderer/stores/enhanced-workspace-store.ts', /ownedSpaceRecordOrNull\(loaded\.id, loaded, 'recent list'\)/, 'recent list'],
    ['src/renderer/stores/enhanced-workspace-store.ts', /acceptOwnedRecord\('space', workspaceId, loaded, 'restart restore'/, 'restart identity'],
    ['src/renderer/stores/enhanced-workspace-store.ts', /acceptOwnedRecord\('space', id, data, 'restart recovery'\)/, 'restart recovery import'],
    ['src/renderer/App.tsx', /claimTerminalHistory\('space', workspace\.currentWorkspaceId, terminals, 'restore'/, 'every terminal restore'],
    ['src/renderer/stores/swarm-store.ts', /acceptOwnedRecord\('swarm', id, s, 'resident snapshot'/, 'swarm snapshot after restart'],
    ['src/renderer/stores/swarm-store.ts', /acceptOwnedRecord\('swarm',workspaceId,shown,'open saved swarm'/, 'Saved swarms open'],
    ['src/renderer/lib/swarm/history.ts', /assertOwnSwarmHistory\(record\.workspaceId/, 'swarm history load'],
    ['src/renderer/lib/swarm/history.ts', /'a message belongs to another swarm','saved history page'/, 'Saved swarm history pages (SwarmHistoryArchive)'],
    ['src/renderer/components/swarm/SwarmHistoryArchive.tsx', /full\.workspaceId !== swarm\.workspaceId/, 'one saved swarm message'],
    ['src/renderer/components/swarm/SwarmView.tsx', /foreignHistoryKeys\(entityOwnerKey\('swarm', ws\)/, 'saved agent terminals'],
    ['src/renderer/lib/swarm/session-continuity.ts', /foreignHistoryKeys\(owner, \[agent\.historyKey\]/, 'agent resume'],
    ['src/renderer/lib/automation-extended.ts', /acceptOwnedRecord\('space',a\.id,row,'automation'\)/, 'automation Space reads'],
    ['src/renderer/lib/automation.ts', /acceptOwnedRecord\('swarm',a\.workspaceId,s,'automation'/, 'automation Swarm reads'],
    ['src/renderer/components/panels/BoardPanel.tsx', /acceptOwnedRecord\('board', projectId, task, 'board tasks'/, 'Board cards'],
  ];
  for (const [file, pattern, what] of wired) assert.match(read(file), pattern, `${what} (${file})`);
  pass(`Every history/restore/reopen path is gated (${wired.length} paths)`);
}
console.log(`\n${passed} entity isolation checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
