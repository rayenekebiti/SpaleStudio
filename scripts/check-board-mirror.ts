import { BOARD_STATUS, boardTitleFor, boardDesiredFor, syncPlanBoard, boardSourceKey, movePlanBoardCard, boardPlacementNote, type BoardSyncApi, type BoardDesiredTask, type BoardSyncRecord } from '../src/renderer/lib/swarm/board-mirror';
import { applyPlanEvents, applyPlanEvent, isSupersededPlanEvent, type PlanState } from '../src/renderer/lib/swarm/plan-fold';
import type { SwarmTask, SwarmPlanEvent } from '../src/renderer/lib/swarm/types';
import type { BoardTask } from '../src/shared/types';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

const card = (id: string, title: string, status: BoardTask['status']): BoardTask => ({ id, projectId: 'b', title, status, sortOrder: 0, createdAt: '', updatedAt: '' } as BoardTask);
check('every plan state has a column', (['open', 'assigned', 'planning', 'building', 'review', 'done', 'blocked', 'cancelled'] as const).every((s) => BOARD_STATUS[s] !== undefined));
check('blocked stays in Doing with its title saying so', BOARD_STATUS.blocked === 'doing' && boardTitleFor({ title: 'Ship it', status: 'blocked' }) === 'Ship it — blocked');
check('a title is cut where the board cuts it', [...boardTitleFor({ title: 'x'.repeat(300), status: 'open' })].length === 200);

async function verifySourceSync(): Promise<void> {
  const task: SwarmTask = { id: 'stable-task', workspaceId: 'w', goalId: 'g', title: 'Build', status: 'building',
    createdAt: 10, updatedAt: 20, ownerAgentLabel: 'Builder 1', description: 'Keep this context',
    ownedFiles: ['a.ts'], acceptanceCriteria: ['Checks pass'], dependsOn: ['foundation'],
    notes: [{ id: 'n1', text: 'Waiting for review', timestamp: 20, agentLabel: 'Builder 1' }] };
  const record: BoardSyncRecord = { workspaceId: 'w', agents: [], tasks: [task], boardTaskIds: {} };
  const writes: Array<{ projectId: string; sourceKey: string; taskId: string; desired: BoardDesiredTask; legacy?: string }> = [];
  const removals: string[] = [];
  const api: BoardSyncApi = {
    boardTaskSync: async (projectId, sourceKey, taskId, desired, legacy) => {
      writes.push({ projectId, sourceKey, taskId, desired, legacy });
      return { ok: true, changed: writes.length === 1, task: card('persisted-card', 'My edited title', 'review') };
    },
    boardTaskRemoveSource: async (_projectId, _sourceKey, taskId) => { removals.push(taskId); return { ok: true, changed: false }; },
  };
  const synced = await syncPlanBoard(record, 'b', api);
  check('the renderer uses one native source transaction and persists its returned identity', writes.length === 1 && synced.map['stable-task'] === 'persisted-card');
  check('assignment, dependencies, notes and progress are carried by the existing structured plan',
    writes[0].desired.ownerAgentLabel === 'Builder 1' && writes[0].desired.dependsOn[0] === 'foundation'
      && writes[0].desired.notes[0].text === 'Waiting for review' && writes[0].desired.planStatus === 'building');
  check('manual title and status returned by storage are never overwritten by a second renderer operation', writes.length === 1 && synced.changedCardIds[0] === 'persisted-card');
  const resumed = JSON.parse(JSON.stringify({ ...record, tasks: [task, task] })) as BoardSyncRecord;
  const replay = await syncPlanBoard(resumed, 'b', api);
  check('snapshot loss and duplicate plan entries retry the same durable source identity once', writes.length === 2
    && writes[0].sourceKey === writes[1].sourceKey && writes[0].taskId === writes[1].taskId && replay.map['stable-task'] === synced.map['stable-task']);
  check('replayed plans retain their real revision and report no changed cards', writes[0].desired.updatedAt === 20
    && JSON.stringify(writes[0].desired) === JSON.stringify(writes[1].desired) && !replay.changed && replay.changedCardIds.length === 0);
  const scope = '123456789abcde';
  const scoped = { ...record, agents: [{ swarmScopeId: scope }] as BoardSyncRecord['agents'] };
  check('source identity survives workspace adoption', boardSourceKey(scoped) === boardSourceKey({ ...scoped, workspaceId: 'adopted-workspace' }));
  const removed = await syncPlanBoard({ ...record, boardTaskIds: synced.map, removedTaskIds: [task.id, task.id] }, 'b', api);
  check('removal uses the source command once and suppresses a stale task create', removals.length === 1 && writes.length === 2 && !(task.id in removed.map));
  const deleted = await syncPlanBoard({ ...record, boardTaskIds: synced.map }, 'b', { ...api, boardTaskSync: async () => ({ ok: true, deleted: true, changed: false }) });
  check('a native manual-deletion tombstone removes only the local mapping', !(task.id in deleted.map) && !deleted.changed);
  const before = JSON.stringify(record);
  let failedWrite = false;
  try { await syncPlanBoard(record, 'b', { ...api, boardTaskSync: async () => ({ ok: false, error: 'disk full' }) }); }
  catch (error) { failedWrite = error instanceof Error && error.message === 'disk full'; }
  check('failed persistence is explicit and does not publish or mutate a task map', failedWrite && JSON.stringify(record) === before);
  let missingApi = false;
  try { await syncPlanBoard(record, 'b', {}); } catch (error) { missingApi = String(error).includes('does not support'); }
  check('an older shell cannot silently fall back to unsafe title matching', missingApi);

  const placements: Array<{ id: string; status: string }> = [];
  const userApi = { boardTaskMove: async (id: string, status: BoardTask['status']) => { placements.push({ id, status }); return { ok: true }; } };
  const moved = await movePlanBoardCard('b', card('persisted-card', 'My edited title', 'doing'), 'done', userApi);
  check('an Operator move writes one field on the existing card and records its attribution', placements.length === 1
    && placements[0].id === 'persisted-card' && placements[0].status === 'done' && moved.card.operatorStatus === 'done');
  const repeatMove = await movePlanBoardCard('b', moved.card, 'done', userApi);
  check('replaying the same placement writes nothing and cannot create a second card', placements.length === 1 && !repeatMove.changed);
  check('manual Complete is visibly distinct from verified task completion', boardPlacementNote(moved.card, task) === 'Marked complete by Operator; plan: building' && task.status === 'building');
  check('Operator attribution survives a serialized board restart', boardPlacementNote(JSON.parse(JSON.stringify(moved.card)), { ...task, status: 'done' }) === 'Marked complete by Operator');
  const nextPlan = await syncPlanBoard(record, 'b', { ...api, boardTaskSync: async () => ({ ok: true, changed: false, task: moved.card }) });
  check('sync respects a native user-placement result without issuing a compensating move', nextPlan.map[task.id] === moved.card.id && placements.length === 1);
  let crossProject = false;
  try { await movePlanBoardCard('other', moved.card, 'review', userApi); } catch { crossProject = true; }
  check('a stale card from another project is refused before any write', crossProject && placements.length === 1);
  let moveFailed = false;
  try { await movePlanBoardCard('b', moved.card, 'review', { boardTaskMove: async () => ({ ok: false, error: 'disk full' }) }); }
  catch (error) { moveFailed = String(error).includes('disk full'); }
  check('failed user movement keeps the original card and exposes the persistence error', moveFailed && moved.card.status === 'done');
  const pinned = await movePlanBoardCard('b', card('automatic-card', 'Keep here', 'todo'), 'todo', userApi);
  check('choosing the current automatic lane persists explicit Operator intent', placements.length === 2
    && placements[1].id === 'automatic-card' && pinned.changed && pinned.card.operatorStatus === 'todo');

  const event = (id: string, type: SwarmPlanEvent['type'], timestamp: number, fields: Partial<SwarmPlanEvent>): SwarmPlanEvent =>
    ({ id, type, timestamp, workspaceId: 'w', actorLabel: 'Builder 1', ...fields });
  const events = [event('create-removed', 'task_created', 1, { task: { id: 'removed', title: 'Remove me' } }),
    event('create-kept', 'task_created', 2, { task: { id: 'kept', title: 'Keep me' } }),
    event('remove', 'task_removed', 3, { taskId: 'removed' }),
    event('update-kept', 'task_updated', 4, { task: { id: 'kept', status: 'building' } }),
    event('note-kept', 'task_note_added', 5, { taskId: 'kept', note: { id: 'n', text: 'Checked', timestamp: 5, agentLabel: 'Builder 1' } }),
    event('late-removed', 'task_updated', 6, { task: { id: 'removed', status: 'done' } })];
  const folded = applyPlanEvents({ goals: [], tasks: [] }, events);
  check('removed tasks stay removed after unrelated task updates, notes, restart and full replay', folded.tasks.length === 1
    && folded.tasks[0].id === 'kept' && folded.removed?.[0] === 'removed'
    && JSON.stringify(applyPlanEvents(JSON.parse(JSON.stringify(folded)), events)) === JSON.stringify(folded));

  const create = event('create', 'task_created', 100, { task: { id: 'ordered', title: 'Task', status: 'open' } });
  const progress = event('progress', 'task_updated', 300, { task: { id: 'ordered', status: 'building' } });
  const assignment = event('assignment', 'task_updated', 200, { task: { id: 'ordered', ownerAgentLabel: 'Builder 2' } });
  const fresh = (state: PlanState, change: SwarmPlanEvent) => isSupersededPlanEvent(state, change) ? state : applyPlanEvent(state, change);
  const chronological = [create, assignment, progress].reduce(fresh, { goals: [], tasks: [] });
  const reordered = [create, progress, assignment].reduce(fresh, { goals: [], tasks: [] });
  check('the store predicate admits a delayed assignment without undoing newer progress', reordered.tasks[0].ownerAgentLabel === 'Builder 2'
    && reordered.tasks[0].status === 'building' && reordered.tasks[0].updatedAt === 300);
  check('disjoint event order produces the same serialized task and field provenance', JSON.stringify(chronological) === JSON.stringify(reordered));
  const olderTitle = event('title-a', 'task_updated', 400, { task: { id: 'ordered', title: 'A' } });
  const newerTitle = event('title-b', 'task_updated', 400, { task: { id: 'ordered', title: 'B' } });
  const forward = [olderTitle, newerTitle].reduce(fresh, reordered);
  const reverse = [newerTitle, olderTitle].reduce(fresh, reordered);
  check('equal timestamps resolve by event ID in either delivery order', forward.tasks[0].title === 'B'
    && JSON.stringify(forward) === JSON.stringify(reverse));
  const delayedNote = event('note-late', 'task_note_added', 250, { taskId: 'ordered', note: { id: 'late-note', text: 'A delayed observation', timestamp: 250, agentLabel: 'Builder 2' } });
  const noted = fresh(reverse, delayedNote);
  check('an unseen delayed note survives a newer unrelated task update', noted.tasks[0].notes[0].id === 'late-note' && noted.tasks[0].updatedAt === 400);
  const restarted = JSON.parse(JSON.stringify(noted));
  check('field provenance and note identity make replay inert after restart', JSON.stringify([create, progress, assignment, olderTitle, newerTitle, delayedNote].reduce(fresh, restarted)) === JSON.stringify(noted));
  const noteFirst = [delayedNote, progress, create, assignment, newerTitle, olderTitle].reduce(fresh, { goals: [], tasks: [] });
  check('a note observed before task creation is retained when the creation arrives', JSON.stringify(noteFirst) === JSON.stringify(noted));
  const legacy = { ...reordered, tasks: reordered.tasks.map(t => { const { fieldVersions, ...saved } = t; return saved; }) };
  check('a legacy snapshot still refuses an old replay without field provenance', isSupersededPlanEvent(legacy, create)
    && fresh(legacy, create).tasks[0].status === 'building');
  const block = event('block', 'task_updated', 500, { task: { id: 'ordered', status: 'blocked', blockedReason: 'Dependency' } });
  const resume = event('resume', 'task_updated', 600, { task: { id: 'ordered', status: 'building' } });
  const unblocked = [block, resume, block].reduce(fresh, noted);
  check('a newer status clears its blocker and an old blocked event cannot restore it', unblocked.tasks[0].status === 'building' && !unblocked.tasks[0].blockedReason);
  const desired = boardDesiredFor(noted.tasks[0]);
  check('native sync gets raw fields and event stamps rather than a retry-generated revision', desired.planTitle === 'B'
    && desired.fieldVersions?.title.eventId === 'title-b' && desired.fieldVersions.ownerAgentLabel.timestamp === 200
    && desired.updatedAt === 400 && desired.notes[0].id === 'late-note');
  check('an old note replay leaves a legacy snapshot unchanged', isSupersededPlanEvent(legacy, delayedNote)
    && JSON.stringify(fresh(legacy, delayedNote)) === JSON.stringify(legacy));
  const freshNote = event('note-fresh', 'task_note_added', 350, { taskId: 'ordered', note: { id: 'fresh-note', text: 'A new observation', timestamp: 350, agentLabel: 'Builder 2' } });
  const migrated = fresh(legacy, freshNote);
  check('a fresh legacy note establishes merge provenance and advances its display time', !!boardDesiredFor(migrated.tasks[0]).fieldVersions
    && migrated.tasks[0].updatedAt === 350 && migrated.tasks[0].notes[0].id === 'fresh-note');
  const migratedDelayed = fresh(migrated, delayedNote);
  check('a migrated task accepts an independent delayed note without lowering its display time', migratedDelayed.tasks[0].updatedAt === 350
    && migratedDelayed.tasks[0].notes.map(note => note.id).join(',') === 'late-note,fresh-note');
  check('migrated note identities make replay inert after restart', JSON.stringify([freshNote, delayedNote].reduce(fresh,
    JSON.parse(JSON.stringify(migratedDelayed)))) === JSON.stringify(migratedDelayed));
}

void verifySourceSync().then(() => {
  if (failures) { console.log(`\n${failures} board-mirror check(s) failed.`); process.exitCode = 1; }
  else console.log('\nAll board-mirror checks passed.');
}).catch(error => { console.error(error); process.exitCode = 1; });
