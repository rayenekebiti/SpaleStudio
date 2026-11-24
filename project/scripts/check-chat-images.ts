#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { chatImageBody, chatImageFileName, chatImagePaths, draftChatImage, MAX_CHAT_IMAGE_BYTES, saveChatImages, validateChatImages } from '../src/renderer/lib/swarm/chat-images';
import { swarmScopeId, swarmScopeOf } from '../src/renderer/lib/swarm/scope';
import type { SwarmRecord } from '../src/renderer/lib/swarm/types';

async function main() {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const image = draftChatImage(new File([bytes], 'screen.png', { type: 'image/png' }));
  const other = draftChatImage(new File([bytes], 'screen.png', { type: 'image/png' }));
  assert.match(chatImageFileName(image), /^pasted-\d+-[\w-]+\.png$/);
  assert.notEqual(chatImageFileName(image), chatImageFileName(other));
  assert.throws(() => chatImageFileName({ id: '../escape', mime: 'image/png' }));
  assert.throws(() => validateChatImages(Array.from({ length: 11 }, () => image)));
  assert.throws(() => validateChatImages([{ size: MAX_CHAT_IMAGE_BYTES + 1 }]));
  assert.throws(() => validateChatImages([{ size: 0 }]));
  validateChatImages([{ size: MAX_CHAT_IMAGE_BYTES }]);
  assert.throws(() => draftChatImage(new File(['text'], 'script.exe')));
  const swarm = { workspaceId: 'new-ws', rootPath: 'D:\\My Project', agents: [{ swarmScopeId: '1234567890abcd' }] } as SwarmRecord;
  assert.equal(swarmScopeOf(swarm), '1234567890abcd');
  assert.equal(swarmScopeOf({ workspaceId: 'new-ws', agents: [] }), swarmScopeId('new-ws'));
  const writes = new Map<string, string>();
  globalThis.window = { spalestudio: {
    fsWriteFileBase64: async (path: string, data: string) => { writes.set(path, data); return { success: true, path }; },
  } } as unknown as Window & typeof globalThis;
  const paths = await saveChatImages(swarm, [image]);
  assert(paths[0].startsWith('D:\\My Project\\.spalecontest\\swarms\\1234567890abcd\\images\\pasted-'));
  assert.deepEqual(Buffer.from(writes.get(paths[0])!, 'base64'), Buffer.from(bytes), 'byte preserving upload');
  assert.deepEqual(await saveChatImages(swarm, [image]), paths, 'delivery retry reuses its draft filename');
  assert.equal(writes.size, 1);
  const body = chatImageBody(paths, '');
  assert(body.startsWith('Slika: D:'), 'image-only delivery has an explicit path');
  assert(chatImageBody(paths, 'Read this').endsWith('\nRead this'));
  assert.deepEqual(chatImagePaths(body), [paths[0].replace(/\\/g, '/')]);
  assert.deepEqual(chatImagePaths('Slika: https://a.test/p.png\nSlika: \\\\server\\share\\p.png\nSlika: relative.png\nSlika: C:/a.png:4'), []);
  assert.deepEqual(chatImagePaths('Slika: "D:/My Project/a.png"\nSlika: D:/My Project/a.png'), ['D:/My Project/a.png']);
  window.spalestudio.fsWriteFileBase64 = async path => ({ success: false, error: 'Disk full', path });
  await assert.rejects(() => saveChatImages(swarm, [image]), /Disk full/);
  console.log('All chat image checks passed (limits, names, scopes, bytes, image-only body, detection and write failures).');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
