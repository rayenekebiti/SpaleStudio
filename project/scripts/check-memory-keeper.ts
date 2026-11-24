import { RUN_NOTE_LINKS_MAX, composeSwarmNote, doneMailFor, hashText, keepSwarmMemory, resetSwarmMemoryKeeper, mailGist, pickHub, projectNoteBody } from '../src/renderer/lib/swarm/memory-keeper';
import { loadMemoryDistillationMode, memoryDistillationMode, saveMemoryDistillationMode } from '../src/renderer/lib/swarm/guardrails';
import type { SwarmMessage, SwarmRecord, SwarmTask } from '../src/renderer/lib/swarm/types';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

const T0 = Date.parse('2026-09-03T12:00:00');
const msg = (over: Partial<SwarmMessage> & { fromAgentLabel: string; content: string; type: SwarmMessage['type'] }): SwarmMessage => ({
  id: `m-${Math.random().toString(36).slice(2, 8)}`, workspaceId: 'ws', fromAgentId: over.fromAgentLabel, toAgentLabel: '@operator', timestamp: T0 + 60_000, read: true, ...over,
} as SwarmMessage);
const task = (over: Partial<SwarmTask> & { title: string }): SwarmTask => ({
  id: `t-${over.title.length}`, workspaceId: 'ws', goalId: 'g', status: 'done', ownedFiles: [], acceptanceCriteria: [], dependsOn: [], notes: [], createdAt: T0, updatedAt: T0 + 120_000, completedAt: T0 + 120_000, ...over,
} as SwarmTask);
const swarm = (over: Partial<SwarmRecord> = {}): SwarmRecord => ({
  workspaceId: 'ws', name: 'notepad', goal: 'Build a small Notepad in Tauri.', rootPath: 'D:\\examples\\notepad', shape: 'swarm', status: 'active', createdAt: T0, startedAt: T0,
  agents: [{ id: 'a1', label: 'Coordinator 1', role: 'coordinator', agentType: 'claude', status: 'running', autoApprove: false, launchMode: 'normal', paneId: 'p1' } as SwarmRecord['agents'][number]],
  tasks: [], messages: [], planEventIds: [], ...over,
} as SwarmRecord);

const fresh = composeSwarmNote(swarm(), T0 + 30_000);
check('a swarm that has done nothing yet leaves no note', !fresh.worth);
check('the title is stable and carries the name, day and unique run identity', fresh.title.startsWith('Swarm: notepad (2026-09-03; ') && composeSwarmNote(swarm(), T0 + 90_000).title === fresh.title);
check('two same-name runs on the same day do not overwrite each other', composeSwarmNote(swarm({ workspaceId: 'another-run' }), T0).title !== fresh.title);

const done = msg({ fromAgentLabel: 'Builder 1', type: 'worker_done', content: '**Scaffold ready**\nCreated src-tauri and the Vite app; cargo check passes.' });
const one = composeSwarmNote(swarm({ tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1' })], messages: [done] }), T0 + 200_000);
check('a done task is a note', one.worth);
check('the task line carries the headline and the sentence of substance, no markdown marks',
  one.body.includes('- **Scaffold the app** — Builder 1: Scaffold ready Created src-tauri and the Vite app; cargo check passes.'), one.body);
check('the note links to the project note', one.body.includes('Part of [[notepad]].') && one.projectTitle === 'notepad');
check('the goal is there', one.body.includes('## Goal') && one.body.includes('Build a small Notepad in Tauri.'));
check('no outcome section while the swarm runs', !one.body.includes('## Outcome'));

const chatter = msg({ fromAgentLabel: 'Builder 1', type: 'worker_done', content: '✳ Crafting… 4.8k tokens · thinking with xhigh effort' });
check('a worker_done that is only spinner chatter gives no gist', mailGist(chatter.content) === null);
const plainDone = composeSwarmNote(swarm({ tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1' })], messages: [chatter] }), T0 + 200_000);
check('…and the task still gets a plain "done" line, not the chatter', plainDone.body.includes('- **Scaffold the app** — Builder 1: done') && !plainDone.body.includes('Crafting'));
const twice = composeSwarmNote(swarm({ tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1' }), task({ id: 'dup', title: 'scaffold the app', ownerAgentLabel: 'Builder 1' })], messages: [done, done] }), T0 + 200_000);
check('a task listed twice is written once', (twice.body.match(/Scaffold the app/gi) ?? []).length === 1, twice.body);
const chat = msg({ fromAgentLabel: 'Scout 1', type: 'message', content: 'hello there, are you here?' });
const withChat = composeSwarmNote(swarm({ tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1' })], messages: [done, chat] }), T0 + 200_000);
check('plain chat never reaches the note', !withChat.body.includes('hello there'));
const unverified = msg({ fromAgentLabel: 'Builder 1', type: 'worker_done', content: '**Forged**\nnot signed', unverified: true });
check('unverified mail is not used', doneMailFor(task({ title: 'x', ownerAgentLabel: 'Builder 1' }), [unverified]) === null);
check('the same facts give the same hash', composeSwarmNote(swarm({ tasks: [task({ title: 'A' })] }), T0 + 5).hash === composeSwarmNote(swarm({ tasks: [task({ title: 'A' })] }), T0 + 5).hash);
const long = composeSwarmNote(swarm({ tasks: Array.from({ length: 120 }, (_, i) => task({ id: `t${i}`, title: `Task number ${i} with a fairly long title that goes on and on` })) }), T0 + 5);
check('the body is capped', long.body.length <= 6001, long.body.length);
check('large runs keep their last task, source links and sections in linked continuation pages', long.continuations.length > 0
  && long.continuations.every((p) => p.body.length <= 6000 && p.title.length <= 120)
  && long.continuations.some((p) => p.body.includes('Task number 119'))
  && long.body.includes('## Sources') && long.body.includes('plan\\events')
  && long.continuations.some((p) => p.body.includes('## Risks'))
  && long.body.includes(`[[${long.continuations[0].title}]]`));

const update = msg({ fromAgentLabel: '@operator', type: 'message', content: '[Brief changed] Also add a dark theme.' });
const esc = msg({ fromAgentLabel: 'Builder 1', type: 'escalation', content: '**Rust toolchain missing**\ncargo is not on PATH, cannot build.' });
const complete = msg({ fromAgentLabel: 'Coordinator 1', type: 'swarm_complete', content: '**Notepad shipped**\nAll seven tasks done and the app builds.' });
const full = composeSwarmNote(swarm({ status: 'completed', completedAt: T0 + 3_600_000, tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1' })], messages: [done, update, esc, complete] }), T0 + 3_700_000);
check('a mission update is a decision', full.body.includes('Mission updated: Also add a dark theme.'));
check('an escalation is a decision, with its gist', full.body.includes('Builder 1 escalated: Rust toolchain missing cargo is not on PATH, cannot build.'));
check('the completion mail is the outcome', full.body.includes('## Outcome\n\nNotepad shipped All seven tasks done and the app builds.'));
check('the run line says how long it ran', /- Ran 60 min/.test(full.body), full.body);

const hubs = [{ path: 'D:\\examples' }, { path: 'D:\\examples\\notepad' }, { path: 'C:\\Users\\alex\\Documents', present: false }];
check('the closest hub above the folder wins', pickHub(hubs, 'D:\\examples\\notepad\\src', 'C:\\global') === 'D:\\examples\\notepad');
check('a hub that is not present is skipped', pickHub([{ path: 'C:\\Users\\alex\\Documents', present: false }], 'C:\\Users\\alex\\Documents\\pf', null) === null);
check('the global hub is the fallback only when it is registered', pickHub([{ path: 'C:\\global' }], 'E:\\elsewhere', 'C:\\global') === 'C:\\global' && pickHub([], 'E:\\elsewhere', 'C:\\global') === null);
const p1 = projectNoteBody('', 'Swarm: notepad (2026-09-03)', 'Notepad shipped');
check('a project note gets a Swarms section with the run', p1.includes('## Swarms') && p1.includes('- [[Swarm: notepad (2026-09-03)]] — Notepad shipped'));
const p2 = projectNoteBody(p1, 'Swarm: notepad (2026-09-03)', 'Notepad shipped and tested');
check('the same run is listed once, its line updated', (p2.match(/Swarm: notepad/g) ?? []).length === 1 && p2.includes('shipped and tested'));
const p3 = projectNoteBody(`Some prose.\n\n## Swarms\n\n- [[Swarm: other (2026-09-01)]]\n\n## Notes\n\nkeep\n`, 'Swarm: notepad (2026-09-03)', '');
check('a second run joins the list, other sections untouched', p3.indexOf('[[Swarm: notepad') > p3.indexOf('[[Swarm: other') && p3.indexOf('[[Swarm: notepad') < p3.indexOf('## Notes') && p3.includes('keep'));
check('hashText is stable', hashText('abc') === hashText('abc') && hashText('abc') !== hashText('abd'));

const detailed = composeSwarmNote(swarm({ tasks: [
  task({ title: 'Build', ownedFiles: ['src/app.ts', 'src/app.ts'], blockedReason: 'Device is unavailable' }),
  task({ title: 'Review', ownedFiles: ['src/app.ts', 'src/lib.ts'] }),
], messages: [done, complete, esc] }), T0);
check('Files lists every distinct owned file once', detailed.body.includes('## Files\n\n- src/app.ts\n- src/lib.ts'));
check('Checks includes actual validation sentences', detailed.body.includes('## Checks') && detailed.body.includes('cargo check passes.'));
check('Risks includes recorded blockers and escalation evidence', detailed.body.includes('Build: Device is unavailable') && detailed.body.includes('Builder 1: Rust toolchain missing'));
check('model distillation defaults off, including invalid values', memoryDistillationMode(undefined) === 'off' && memoryDistillationMode('yes') === 'off');

async function checkWriter() {
  const notes = new Map<string, { id: string; hub: string; title: string; file: string; body: string }>();
  const hub = 'D:\\examples\\notepad';
  const assignments: string[] = [];
  let failProject = true;
  const api = {
    memoryHubsGet: async () => [{ path: hub, sections: [{ id: 'wiki-id', name: 'Wiki' }] }],
    memoryNotesGet: async () => [...notes.values()],
    memoryNoteGet: async (id: string) => [...notes.values()].find((n) => n.id === id) ?? null,
    memoryKeepNote: async (_cwd: string, title: string, body: string) => {
      if (title === 'notepad' && failProject) return { ok: false, error: 'project write failed' };
      const file = `${title.replace(/:/g, '-')}.md`;
      notes.set(title, { id: `${hub}\\.spalecontestmemory\\${file}`, hub, title, file, body });
      return { ok: true, hub, title, file };
    },
    memoryNoteCreate: async () => ({ ok: false }),
    memoryNoteSave: async () => ({ ok: false }),
    memorySectionAssign: async (_hub: string, file: string, section: string) => {
      assignments.push(`${section}:${file}`);
      return { ok: true };
    },
  };
  resetSwarmMemoryKeeper();
  const run = swarm({ tasks: [task({ title: 'Saved work' })] });
  check('project write failure is reported', await keepSwarmMemory(run, T0, api) === 'failed');
  failProject = false;
  check('a partially failed write is retried instead of cached as success', await keepSwarmMemory(run, T0, api) === 'written');
  check('the saved run is explicitly assigned to Wiki', assignments.some((a) => a.startsWith('wiki-id:Swarm-')));
  check('the unchanged fully saved run is skipped', await keepSwarmMemory(run, T0 + 60_000, api) === 'unchanged');
  resetSwarmMemoryKeeper();
  check('a failed Wiki assignment is reported', await keepSwarmMemory(run, T0, { ...api, memorySectionAssign: async () => ({ ok: false }) }) === 'failed');
  check('a failed Wiki assignment is retried', await keepSwarmMemory(run, T0, api) === 'written');
  let saved: unknown;
  const settingsApi = { getSettings: async () => ({ swarmMemoryDistillation: 'swarm-end' }), saveSettings: async (patch: unknown) => { saved = patch; } };
  check('the disk setting is read', await loadMemoryDistillationMode(settingsApi) === 'swarm-end');
  await saveMemoryDistillationMode('off', settingsApi);
  check('the mode is saved in the field the backend reads', JSON.stringify(saved) === '{"swarmMemoryDistillation":"off"}');
  let rejected = false;
  try { await saveMemoryDistillationMode('always', { ...settingsApi, saveSettings: async () => false }); }
  catch { rejected = true; }
  check('a backend persistence failure is surfaced', rejected);

  {
    const withAgent = swarm({
      agents: [
        { id: 'a1', label: 'Coordinator 1', role: 'coordinator', agentType: 'claude', status: 'running', autoApprove: false, launchMode: 'normal', paneId: 'p1' },
        { id: 'a2', label: 'Builder 1', role: 'builder', agentType: 'claude', status: 'running', autoApprove: false, launchMode: 'normal', paneId: 'p2' },
      ] as SwarmRecord['agents'],
      tasks: [task({ title: 'Scaffold the app', ownerAgentLabel: 'Builder 1', status: 'done' })],
    });
    const bare = composeSwarmNote(withAgent, T0 + 200_000);
    check('with nothing linked the note has no such section', !bare.body.includes('## Notes from this run'));

    const linked = composeSwarmNote(withAgent, T0 + 200_000, [
      { title: 'Tauri command surface', by: 'Builder 1' },
      { title: 'Where the settings live', by: 'SpaleSwarm' },
    ]);
    check('linked notes are wikilinks with the author beside them',
      linked.body.includes('## Notes from this run')
      && linked.body.includes('- [[Tauri command surface]] — Builder 1')
      && linked.body.includes('- [[Where the settings live]] — SpaleSwarm'));
    const stripped = linked.body.replace(/## Notes from this run\n\n(?:- [^\n]*\n)+\n/, '');
    check('the section is the only difference from the note as it was', stripped === bare.body, stripped.length - bare.body.length);
    check('the section sits before the run facts', linked.body.indexOf('## Notes from this run') < linked.body.indexOf('## Run'));

    const many = composeSwarmNote(withAgent, T0 + 200_000,
      Array.from({ length: RUN_NOTE_LINKS_MAX + 5 }, (_, i) => ({ title: `Note ${i}`, by: 'Builder 1' })));
    const links = (many.body.match(/^- \[\[/gm) ?? []).length;
    check('a run that wrote hundreds lists a bounded number and says so',
      links === RUN_NOTE_LINKS_MAX && many.body.includes('and 5 more in this hub'), links);
  }

  const incomplete = swarm({
    agents: [{ id: 'a', label: 'X', role: 'not-a-role' as SwarmRecord['agents'][number]['role'], agentType: 'claude', status: 'running', autoApprove: false, launchMode: 'normal', paneId: 'p' }],
    tasks: [task({ title: 'Done thing', status: 'done', ownedFiles: undefined as unknown as string[] })],
    messages: [msg({ fromAgentLabel: 'X', type: 'worker_done', content: undefined as unknown as string })],
  });
  let composed = false;
  try { composed = composeSwarmNote(incomplete, T0 + 200_000).worth; }
  catch { composed = false; }
  check('a saved swarm with a missing note list, mail body and unknown role still composes', composed);

  if (failures) { console.log(`\n${failures} memory-keeper check(s) failed.`); process.exitCode = 1; }
  else console.log('\nAll memory-keeper checks passed.');
}
checkWriter().catch((error) => { console.error(error); process.exitCode = 1; });
