import { MAX_ACTIVITY_ENTRIES, type ActivityEntry } from '../src/renderer/lib/swarm/activity-log';
import { SWARM_MEMORY_MAX, type SwarmMemoryEntry } from '../src/renderer/lib/swarm/memory-feed';
import type { SwarmRecord } from '../src/renderer/lib/swarm/types';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

const files = new Map<string, string>();
const writesTo: string[] = [];
let writeFails = false;
(globalThis as unknown as { window: unknown }).window = {
  spalestudio: {
    swarmWriteFile: async (path: string, content: string) => {
      writesTo.push(path);
      if (writeFails) return { success: false, error: 'disk full' };
      files.set(path, content);
      return { success: true };
    },
    swarmReadFiles: async (paths: string[]) => paths.map((p) => files.get(p) ?? null),
  },
};

async function main(): Promise<void> {
  const store = await import('../src/renderer/lib/swarm/activity-store');
  const { activityLogPath, parseActivityLog, serializeActivityLog, loadSavedActivity, saveActivity, flushActivity } = store;

  const swarm = (workspaceId: string, rootPath: string): Pick<SwarmRecord, 'workspaceId' | 'rootPath' | 'agents'> =>
    ({ workspaceId, rootPath, agents: [] as SwarmRecord['agents'] });
  const entry = (id: string, at: number, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({
    id, at, kind: 'working', tone: 'role', actorLabel: 'Builder 1', role: 'builder', actor: 'agent',
    predicate: 'is working', ...extra,
  });

  const a = swarm('swarm-a', 'D:/project-one');
  const b = swarm('swarm-b', 'D:/project-one');
  const elsewhere = swarm('swarm-a', 'D:/project-two');
  check('a swarm timeline lives under its own scope inside the project',
    activityLogPath(a).startsWith('D:/project-one') && /[\\/]\.spalecontest[\\/]swarms[\\/][0-9a-f]{14}[\\/]activity\.jsonl$/.test(activityLogPath(a)), activityLogPath(a));
  check('two swarms in one project never share a timeline', activityLogPath(a) !== activityLogPath(b));
  check('the same swarm id in another project is another timeline', activityLogPath(a) !== activityLogPath(elsewhere));
  check('a swarm with no folder has no timeline to write', activityLogPath(swarm('swarm-c', '')) === '' && activityLogPath(swarm('swarm-c', '   ')) === '');
  const adopted = { ...a, workspaceId: 'adopted', agents: [{ swarmScopeId: 'abcdef01234567' }] as SwarmRecord['agents'] };
  check('an adopted swarm keeps writing to the scope its agents carry', activityLogPath(adopted).includes('abcdef01234567'));

  const full: ActivityEntry = entry('e1', 10, {
    kind: 'task', tone: 'good', agentId: 'ag-1', object: 'Ship the fix', detail: 'two files',
    link: { kind: 'agent', agentId: 'ag-1' }, collapse: { key: 'working', label: '{n} progress lines' },
  });
  const back = parseActivityLog(serializeActivityLog([full]));
  check('an entry survives a round trip with every field it had', JSON.stringify(back) === JSON.stringify([full]), back);
  check('an empty log serialises to an empty file, not a blank line', serializeActivityLog([]) === '');

  const hostile = [
    JSON.stringify(entry('good-1', 5)),
    '{ this is not json',
    '',
    JSON.stringify({ ...entry('bad-kind', 6), kind: 'explode' }),
    JSON.stringify({ ...entry('bad-tone', 7), tone: 'neon' }),
    JSON.stringify({ ...entry('bad-role', 8), role: 'overlord' }),
    JSON.stringify({ ...entry('bad-actor', 9), actor: 'ghost' }),
    JSON.stringify({ ...entry('no-time', 10), at: 'yesterday' }),
    JSON.stringify({ ...entry('', 11) }),
    JSON.stringify({ ...entry('good-1', 12), predicate: 'duplicate id' }),
    JSON.stringify(entry('long', 13, { detail: 'x'.repeat(9_000), object: 'y'.repeat(2_000), predicate: 'p'.repeat(900) })),
    JSON.stringify(entry('link-junk', 14, { link: { kind: 'tab', tab: 'settings' } as unknown as ActivityEntry['link'] })),
    JSON.stringify(entry('early', 1)),
  ].join('\n');
  const read = parseActivityLog(hostile);
  check('a corrupt or unknown line costs that line and nothing else', read.map((e) => e.id).join(',') === 'early,good-1,long,link-junk', read.map((e) => e.id));
  check('the first line with an id wins; a second one cannot rewrite it', read.find((e) => e.id === 'good-1')?.predicate === 'is working');
  const long = read.find((e) => e.id === 'long')!;
  check('every saved string is bounded before it reaches the pane', long.detail!.length === 2_000 && long.object!.length === 400 && long.predicate.length === 200);
  check('a link to somewhere that does not exist is dropped, not followed', read.find((e) => e.id === 'link-junk')?.link === undefined);
  check('a saved timeline is ordered by time regardless of how it was written', read[0].id === 'early');
  check('an unreadable file is an empty timeline', parseActivityLog(null).length === 0 && parseActivityLog('').length === 0);

  const many = Array.from({ length: MAX_ACTIVITY_ENTRIES + 40 }, (_, i) => entry(`m${i}`, i));
  const capped = parseActivityLog(serializeActivityLog(many));
  check('the newest entries are what is kept at the cap', capped.length === MAX_ACTIVITY_ENTRIES && capped[capped.length - 1].id === `m${many.length - 1}`, capped.length);
  check('the oldest entries are the ones dropped', capped[0].id === `m${many.length - MAX_ACTIVITY_ENTRIES}`);

  saveActivity(a, [entry('w1', 1)]);
  saveActivity(a, [entry('w1', 1), entry('w2', 2)]);
  saveActivity(a, [entry('w1', 1), entry('w2', 2), entry('w3', 3)]);
  check('a burst of lines does not become a burst of writes', writesTo.length === 0, writesTo);
  await flushActivity();
  check('the flush writes once, and writes the newest log', writesTo.length === 1 && parseActivityLog(files.get(activityLogPath(a))!).length === 3, writesTo);
  saveActivity(a, [entry('w1', 1), entry('w2', 2), entry('w3', 3)]);
  await flushActivity();
  check('saving an unchanged timeline writes nothing', writesTo.length === 1);

  const restored = await loadSavedActivity(a);
  check('what was saved for this swarm is what comes back', restored.map((e) => e.id).join(',') === 'w1,w2,w3', restored);
  check('another swarm in the same project reads nothing of it', (await loadSavedActivity(b)).length === 0);
  check('a swarm with no folder reads nothing and touches no file', (await loadSavedActivity(swarm('swarm-c', ''))).length === 0);

  writeFails = true;
  saveActivity(b, [entry('x1', 1)]);
  let threw = false;
  try { await flushActivity(); } catch { threw = true; }
  check('a failed write is survived rather than thrown at the pane', !threw && files.get(activityLogPath(b)) === undefined);
  writeFails = false;
  saveActivity(b, [entry('x1', 1)]);
  await flushActivity();
  check('the next save after a failure writes the file', parseActivityLog(files.get(activityLogPath(b))!).length === 1);

  const memory = await import('../src/renderer/lib/swarm/memory-store');
  const { memoryLogPath, parseMemoryLog, serializeMemoryLog, loadSavedMemory, saveMemory } = memory;
  const note = (key: string, when: number, extra: Partial<SwarmMemoryEntry> = {}): SwarmMemoryEntry => ({
    key, when, at: '2026-09-09 12:00:00', hub: 'D:/project-one/MEMORY.md', title: 'android', kind: 'created',
    by: 'Builder 1', agentId: 'ag-1', agentLabel: 'Builder 1', verb: 'added a memory',
    summary: 'what it wrote', detail: 'what it wrote', links: ['Swarm: finish the spaleboard'], ...extra,
  });
  check('Activity and Memory keep separate files in one swarm folder', memoryLogPath(a) !== activityLogPath(a) && memoryLogPath(a).endsWith('memory.jsonl'));
  check('two swarms in one project never share their memories', memoryLogPath(a) !== memoryLogPath(b));
  const oneNote = note('n1', 100);
  check('a memory row survives a round trip with every field it had', JSON.stringify(parseMemoryLog(serializeMemoryLog([oneNote]))) === JSON.stringify([oneNote]));
  const badNotes = [
    JSON.stringify(note('keep', 50)),
    JSON.stringify({ ...note('bad-kind', 60), kind: 'invented' }),
    JSON.stringify({ ...note('no-title', 70), title: '' }),
    JSON.stringify({ ...note('no-when', 80), when: null }),
    JSON.stringify(note('bounded', 90, { summary: 's'.repeat(9_000), links: Array.from({ length: 60 }, (_, i) => `link ${i}`) })),
    'not json at all',
  ].join('\n');
  const readNotes = parseMemoryLog(badNotes);
  check('a corrupt memory line costs that line and nothing else', readNotes.map((e) => e.key).join(',') === 'bounded,keep', readNotes.map((e) => e.key));
  check('a memory row is bounded before it reaches the pane', readNotes[0].summary.length === 2_000 && readNotes[0].links.length === 24);
  check('memory rows come back newest first, the way the pane holds them', readNotes[0].when > readNotes[1].when);
  const manyNotes = Array.from({ length: SWARM_MEMORY_MAX + 20 }, (_, i) => note(`k${i}`, i));
  const cappedNotes = parseMemoryLog(serializeMemoryLog(manyNotes));
  check('the newest memories are what is kept at the cap', cappedNotes.length === SWARM_MEMORY_MAX && cappedNotes[0].key === `k${manyNotes.length - 1}`, cappedNotes.length);
  const writesBefore = writesTo.length;
  saveMemory(a, [note('m1', 10)]);
  saveMemory(a, [note('m2', 20), note('m1', 10)]);
  check('a burst of memories does not become a burst of writes', writesTo.length === writesBefore);
  await flushActivity();
  check('the flush writes the memories once, beside the timeline', writesTo.length === writesBefore + 1 && writesTo[writesTo.length - 1] === memoryLogPath(a));
  const savedNotes = await loadSavedMemory(a);
  check('what this swarm wrote comes back however old the hub page is', savedNotes.map((e) => e.key).join(',') === 'm2,m1', savedNotes);
  check('another swarm reads none of it', (await loadSavedMemory(b)).length === 0);
  check('the timeline is untouched by a memory save', parseActivityLog(files.get(activityLogPath(a))!).length === 3);

  console.log(failures === 0 ? 'All swarm pane history checks passed.' : `${failures} failing check(s).`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
