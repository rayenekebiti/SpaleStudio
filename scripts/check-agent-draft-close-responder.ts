import assert from 'node:assert/strict';
import { startAgentDraftCloseResponder, freezeAgentWindowInput, installAgentDraftCloseResponder } from '../src/renderer/lib/agent-draft-close';
import { registerSwarmDraftWriter, saveSwarmDraft, loadSwarmDraft, hasPendingSwarmDrafts } from '../src/renderer/lib/swarm-wizard-drafts';
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

async function run() {
  const registration = deferred();
  let prepare!: (request: { requestId: string }) => void;
  let release!: (request: { requestId: string; error?: string }) => void;
  let locked = false, dirty = false, released = 0;
  const root = { inert: false } as HTMLElement;
  let flush = async () => {};
  const acknowledgements: Array<{ id: string; ok: boolean; error?: string }> = [];
  const errors: string[] = [];
  const stop = startAgentDraftCloseResponder({
    agentDraftRegister: () => registration.promise,
    agentDraftCloseAck: async (id, ok, error) => { acknowledgements.push({ id, ok, error }); },
    onAgentDraftPrepareClose: callback => { prepare = callback; return () => { released++; }; },
    onAgentDraftReleaseClose: callback => { release = callback; return () => { released++; }; },
  }, { lock: value => { locked = value; }, flush: () => flush(), dirty: () => dirty, error: message => { errors.push(message); }, freeze: () => freezeAgentWindowInput(root) });
  assert.equal(locked, true, 'No edits before native registration');
  assert.equal(root.inert, false, 'Initial registration does not freeze the whole application');
  registration.resolve(); await tick(); assert.equal(locked, false);
  const save = deferred(); flush = () => save.promise;
  prepare({ requestId: 'close-1' }); assert.equal(locked, true, 'Prepare lock is synchronous');
  assert.equal(root.inert, true, 'Whole app freezes before other windows begin flushing');
  await tick(); assert.equal(acknowledgements.length, 0, 'No approval before disk flush finishes');
  save.resolve(); await tick(); assert.deepEqual(acknowledgements.at(-1), { id: 'close-1', ok: true, error: undefined });
  assert.equal(locked, true, 'Successful ACK keeps edits locked until native finishes');
  release({ requestId: 'unrelated' }); assert.equal(locked, true, 'Stale release cannot unlock another close');
  release({ requestId: 'close-1' }); assert.equal(locked, false); assert.equal(root.inert, false);
  flush = async () => { throw new Error('Disk full'); };
  prepare({ requestId: 'close-2' }); await tick();
  assert.equal(acknowledgements.at(-1)?.ok, false); assert.match(acknowledgements.at(-1)?.error ?? '', /Disk full/);
  release({ requestId: 'close-2', error: 'Drafts could not be saved' }); assert.equal(locked, false); assert.equal(errors.length, 1);
  flush = async () => {}; dirty = true;
  prepare({ requestId: 'close-3' }); await tick();
  assert.equal(acknowledgements.at(-1)?.ok, false, 'A newly dirty draft cannot slip behind flush');
  release({ requestId: 'close-3' }); dirty = false;
  const oldSave = deferred(); flush = () => oldSave.promise;
  prepare({ requestId: 'old' });
  release({ requestId: 'old' });
  const newSave = deferred(); flush = () => newSave.promise;
  prepare({ requestId: 'new' });
  oldSave.resolve(); await tick();
  assert.equal(acknowledgements.some(item => item.id === 'old'), false, 'Late old flush cannot ACK a replacement close');
  release({ requestId: 'old' }); assert.equal(locked, true);
  newSave.resolve(); await tick(); assert.equal(acknowledgements.at(-1)?.id, 'new');
  stop(); assert.equal(released, 2, 'Both native subscriptions are disposed');
  assert.equal(root.inert, false, 'Cleanup restores whole-window input');
  root.inert = true; const restore = freezeAgentWindowInput(root); restore();
  assert.equal(root.inert, true, 'An earlier owner of inert is preserved');
  release({ requestId: 'new' }); assert.equal(locked, true, 'Disposed callback cannot change ownership');
  const local = new Map<string, string>();
  let storageBlocked = true;
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => { if (storageBlocked) throw new Error('Disk quota'); local.set(key, value); },
      removeItem: (key: string) => local.delete(key),
    },
    document: { getElementById: () => root },
    window: { spalestudio: {
      agentDraftRegister: async () => {},
      agentDraftCloseAck: async (id: string, ok: boolean, error?: string) => { acknowledgements.push({ id, ok, error }); },
      onAgentDraftPrepareClose: (callback: typeof prepare) => { prepare = callback; return () => {}; },
      onAgentDraftReleaseClose: (callback: typeof release) => { release = callback; return () => {}; },
    } },
  });
  const draftKey = 'fixture:swarm-close';
  const unregister = registerSwarmDraftWriter(() => { saveSwarmDraft(draftKey, 1, 'fixture-project', { goal: 'Latest unsaved mission' }); });
  installAgentDraftCloseResponder(); await tick();
  prepare({ requestId: 'wizard-blocked' }); await tick();
  assert.equal(acknowledgements.at(-1)?.ok, false, 'Actual native responder refuses failed wizard durability');
  assert.equal(hasPendingSwarmDrafts(), true);
  assert.equal(loadSwarmDraft<{ goal: string }>(draftKey, 1, 'fixture-project')?.goal, 'Latest unsaved mission', 'Failed write remains pinned');
  release({ requestId: 'wizard-blocked' });
  storageBlocked = false;
  prepare({ requestId: 'wizard-retry' }); await tick();
  assert.equal(acknowledgements.at(-1)?.ok, true, 'Recovered storage permits close');
  assert.equal(hasPendingSwarmDrafts(), false);
  assert.equal(JSON.parse(local.get(draftKey)!).value.goal, 'Latest unsaved mission', 'Pre-debounce edit reached storage');
  release({ requestId: 'wizard-retry' }); unregister();
  console.log('PASS agent draft close responder: registration lock, flush ACK, disk failure, dirty recheck, stale nonce/late completion and listener cleanup');
}
void run().catch(error => { console.error(error); process.exitCode = 1; });
