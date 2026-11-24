#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { memoryHubResolution, resolveMemoryHub } from '../src/renderer/lib/memory/changes';
import { pickHub } from '../src/renderer/lib/swarm/memory-keeper';
import { swarmMemoryEmptyLine } from '../src/renderer/lib/swarm/memory-feed';

async function main() {
  const globalPath = 'C:\\Users\\alex\\SpaleMemory';
  let hubs: Array<{ path: string; present?: boolean }> = [{ path: 'D:\\project' }, { path: 'D:/project/nested' }, { path: globalPath }];
  let global = { ok: true, registered: true, path: globalPath, error: '' };
  let reads = 0, globalReads = 0;
  let now = 1_000_000;
  const realNow = Date.now;
  Date.now = () => now;
  globalThis.window = { spalestudio: {
    memoryHubsGet: async () => { reads++; return hubs; },
    memoryGlobalHubState: async () => { globalReads++; return global; },
  } } as unknown as Window & typeof globalThis;
  try {
    assert.equal(pickHub(hubs, 'd:/PROJECT/nested/src', globalPath), 'D:/project/nested');
    const [first, second] = await Promise.all([resolveMemoryHub('D:/project/nested/src'), resolveMemoryHub('D:\\project\\src')]);
    assert.equal(first, 'D:/project/nested');
    assert.equal(second, 'D:\\project');
    assert.equal(reads, 1, 'concurrent surfaces share the registry request');
    assert.equal(globalReads, 0, 'a project hub does not depend on the global service');
    assert.equal(await resolveMemoryHub('D:/project-sibling'), globalPath, 'ancestor boundaries are respected');
    assert.equal(await resolveMemoryHub('D:/android'), globalPath);
    assert.equal(globalReads, 1, 'global state is shared in the same cache window');
    now += 30_001;
    hubs = [{ path: 'D:/android', present: false }, { path: globalPath }];
    assert.equal(await resolveMemoryHub('D:/android/src'), globalPath, 'unavailable project falls back');
    now += 30_001;
    global.registered = false;
    assert.equal(await resolveMemoryHub('D:/android'), null, 'unregistered global is not a fallback');
    now += 30_001;
    global.registered = true;
    hubs = [];
    assert.equal(await resolveMemoryHub('D:/android'), null, 'global must also be in the registry');
    now += 30_001;
    hubs = [{ path: globalPath, present: false }];
    assert.equal(await resolveMemoryHub('D:/android'), null, 'unavailable global is not a fallback');
    now += 30_001;
    hubs = [{ path: globalPath }];
    const watch = memoryHubResolution('D:/android');
    assert.equal(watch.getSnapshot().loading, true);
    let off = () => {};
    await new Promise<void>(resolve => { off = watch.subscribe(() => { if (!watch.getSnapshot().loading) resolve(); }); });
    off();
    assert.equal(watch.getSnapshot().hub, globalPath);
    assert.equal(memoryHubResolution('d:\\ANDROID'), watch, 'a remount gets the resolved state, not another loading phase');
    assert.equal(memoryHubResolution('d:\\ANDROID').getSnapshot().loading, false);
    now += 30_001;
    global = { ...global, ok: false, error: 'Registry offline' };
    await assert.rejects(() => resolveMemoryHub('D:/elsewhere', true), /Registry offline/);
    await new Promise<void>(resolve => { off = watch.subscribe(() => { if (watch.getSnapshot().error) resolve(); }); });
    off();
    assert.equal(watch.getSnapshot().hub, globalPath, 'a transient error preserves the previous subscription');
    assert.equal(watch.getSnapshot().error, 'Registry offline');
    assert(swarmMemoryEmptyLine(false).includes('global memory hub'));
    console.log('All memory hub checks passed (nearest ancestor, global registration, unavailable hubs, shared cache, remount and errors).');
  } finally { Date.now = realNow; }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
