import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { stageKnowledge, rebindKnowledgeSources, cleanupStagedKnowledge } from '../src/renderer/lib/swarm/mailbox';
import { swarmPaths } from '../src/renderer/lib/swarm/scope';

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spale-knowledge-check-'));
  const scope = '0123456789abcd';
  const p = swarmPaths(root, scope);
  const temp = path.join(root, '.spalecontest', '.tmp-knowledge');
  const writes: string[] = [], removals: string[] = [];
  let failWrite = '', failCopy = false, changeAfterManifest: string | null = null;
  const allowed = (name: string) => { const full = path.resolve(name); assert.ok(full.startsWith(root + path.sep), full); return full; };
  const read = async (name: string) => { try { return await fs.readFile(allowed(name), 'utf8'); } catch (e: any) { if (e.code === 'ENOENT') return null; throw e; } };
  const put = async (name: string, body: string | Buffer) => { allowed(name); await fs.mkdir(path.dirname(name), { recursive: true }); await fs.writeFile(name, body); };
  (globalThis as any).window = { spalestudio: {
    async fsStat(name: string) { try { const s = await fs.stat(allowed(name)); return { exists: true, isDirectory: s.isDirectory(), size: s.size, modifiedAt: s.mtimeMs }; } catch (e: any) { if (e.code === 'ENOENT') return { exists: false }; throw e; } },
    async fsReadFile(name: string) { const b = await fs.readFile(allowed(name)); return { content: name.endsWith('.png') ? b.toString('base64') : b.toString('utf8'), encoding: name.endsWith('.png') ? 'base64' : 'utf-8', size: b.length, isBinary: name.endsWith('.png') }; },
    async swarmReadFiles(names: string[]) { return Promise.all(names.map(read)); },
    async swarmListDir(name: string) { try { const entries = await fs.readdir(allowed(name), { withFileTypes: true }); return entries.map(e => ({ name: e.name, isDirectory: e.isDirectory() })); } catch (e: any) { if (e.code === 'ENOENT') return []; throw e; } },
    async swarmMkdirAll(name: string) { await fs.mkdir(allowed(name), { recursive: true }); return { success: true }; },
    async swarmCopyFile(src: string, dst: string) { if (failCopy) return { success: false, error: 'injected copy failure' }; await fs.copyFile(allowed(src), allowed(dst)); return { success: true }; },
    async swarmWriteFile(name: string, text: string) { if (name.endsWith(failWrite) && failWrite) return { success: false, error: 'injected publication failure' }; await put(name, text); writes.push(path.basename(name)); if (name.endsWith('knowledge-manifest.json') && changeAfterManifest) { await put(changeAfterManifest, Buffer.from([9, 8, 7])); changeAfterManifest = null; } return { success: true }; },
    async swarmRemove(name: string) { assert.equal(path.dirname(allowed(name)), temp, 'only exact temporary files may be removed'); assert.ok(writes.includes('knowledge-manifest.json') && writes.includes('KNOWLEDGE.md') && writes.includes('knowledge-source-redirects.json'), 'publish both references before deletion'); await fs.unlink(name); removals.push(name); return { success: true }; },
  } };
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 128, 9]);
  const exists = async (name: string) => fs.stat(name).then(() => true, () => false);

  try {
    const source = path.join(temp, 'original.png'); const picked = path.join(root, 'user.png');
    await put(source, bytes); await put(picked, bytes);
    const input = [{ sourcePath: source, fileName: 'original.png' }, { sourcePath: picked, fileName: 'user.png' }];
    const result = await stageKnowledge(p, 'fixture', input);
    assert.equal(await exists(source), false); assert.equal(await exists(picked), true);
    assert.equal(result[0].sourcePath, result[0].stagedPath); assert.equal(result[1].sourcePath, picked);
    assert.ok((await fs.readFile(result[0].sourcePath)).equals(bytes));
    const note = path.join(p.knowledge, 'user-note.md'); await put(note, 'Do not remove my note.');
    const count = (await fs.readdir(p.knowledge)).length;
    await stageKnowledge(p, 'fixture', result);
    assert.equal((await fs.readdir(p.knowledge)).length, count, 'restaging does not create new copies');
    assert.equal(await read(note), 'Do not remove my note.');
    const recovered = await rebindKnowledgeSources(root, input);
    assert.equal(recovered[0].sourcePath, result[0].sourcePath, 'old snapshots resolve after cleanup');
    await stageKnowledge(p, 'fixture', input);
    const next = await stageKnowledge(swarmPaths(root, '00000000000002'), 'next run', input);
    assert.ok((await fs.readFile(next[0].sourcePath)).equals(bytes), 'old drafts can create another scope');
    for (const failure of ['copy', 'knowledge-manifest.json', 'KNOWLEDGE.md', 'knowledge-source-redirects.json']) {
      const src = path.join(temp, failure.replaceAll('.', '-') + '.png'); await put(src, bytes);
      failCopy = failure === 'copy'; failWrite = failCopy ? '' : failure;
      await assert.rejects(stageKnowledge(p, 'failure', [{ sourcePath: src, fileName: path.basename(src) }]));
      assert.ok(await exists(src), failure + ' retains the source'); assert.equal(await read(note), 'Do not remove my note.');
      failCopy = false; failWrite = '';
    }
    const changed = path.join(temp, 'changed.png'); await put(changed, bytes); changeAfterManifest = changed;
    await stageKnowledge(p, 'changed', [{ sourcePath: changed, fileName: 'changed.png' }]);
    assert.deepEqual(await fs.readFile(changed), Buffer.from([9, 8, 7]), 'changed source survives verification');
    const lossy = path.join(temp, 'invalid.txt'); await put(lossy, Buffer.from([0xff, 0xfe]));
    await stageKnowledge(p, 'lossy', [{ sourcePath: lossy, fileName: 'invalid.txt' }]); assert.ok(await exists(lossy));
    const twoPhase = path.join(temp, 'two-phase.png'); await put(twoPhase, bytes);
    const prepared = await stageKnowledge(p, 'two phase', [{sourcePath:twoPhase,fileName:'two-phase.png'}], false);
    assert.ok(await exists(twoPhase), 'prepare-only leaves the live source in place');
    await put(path.join(p.knowledge, 'knowledge-manifest.json'), '[]');
    await assert.rejects(cleanupStagedKnowledge(p, prepared)); assert.ok(await exists(twoPhase), 'changed references block cleanup');
    await put(path.join(p.knowledge, 'knowledge-manifest.json'), JSON.stringify(prepared));
    assert.deepEqual(await cleanupStagedKnowledge(p, prepared), [twoPhase]);
    const older = await rebindKnowledgeSources(root, input);
    assert.equal(older[0].sourcePath, result[0].sourcePath, 'changing the active manifest retains old source redirects');
    console.log('PASS knowledge: byte integrity, durable rebind, same-scope restage, stale snapshot/new scope recovery, user-file retention, copy/manifest/index failure safety, changed and lossy source retention.');
  } finally {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'spale-knowledge-check-')));
    await fs.rm(root, { recursive: true, force: true });
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
