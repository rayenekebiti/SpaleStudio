import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import JSZip from 'jszip';
import { ArchivePreviewCache, loadArchivePreview, extractZipPreview, safeEntryPath, type ArchiveSource } from '../src/renderer/lib/archive-preview-cache';

async function main() {
  let checks = 0;
  const check = async (name: string, run: () => void | Promise<void>) => { await run(); checks++; console.log('PASS ' + name); };
  const bytes = new Uint8Array([0, 255, 128, 1, 2, 137, 80, 78, 71]);
  const zip = new JSZip(); zip.file('folder/image.bin', bytes); zip.file('hello.txt', 'Hello');
  const source: ArchiveSource = { path: 'D:/fixtures/test.zip', content: await zip.generateAsync({ type: 'base64' }), modifiedAt: 1 };
  let parses = 0, lists = 0;
  const cache = new ArchivePreviewCache(async file => {
    parses++;
    return loadArchivePreview(file, async () => { lists++; return [{ name:'hello',path:'hello',size:5,compressed:5,isDir:false,modified:'' }]; });
  });
  await check('Concurrent reads share one ZIP parse and no filesystem extraction', async () => {
    const first = cache.get(source), second = cache.get(source);
    assert.equal(first, second); await first; assert.equal(parses, 1); assert.equal(lists, 0);
  });
  await check('Repeated entry access shares decompression and preserves binary bytes', async () => {
    const preview = await cache.get(source);
    const first = preview.readBase64!('folder/image.bin');
    assert.equal(first, preview.readBase64!('folder/image.bin'));
    assert.deepEqual(new Uint8Array(Buffer.from(await first, 'base64')), bytes);
  });
  await check('Tab switches retain the open archive, including Windows path aliases', async () => {
    cache.retain([source, { path:'other.txt',content:'other',modifiedAt:2 }]);
    await cache.get({ ...source, path:'d:\\fixtures\\TEST.zip' }); assert.equal(parses, 1);
  });
  await check('Closing the last file owner releases decoded data and reparses only on reopen', async () => {
    const preview = await cache.get(source), first = preview.readBase64!('folder/image.bin');
    cache.retain([]); await Promise.resolve();
    assert.notEqual(preview.readBase64!('folder/image.bin'), first);
    await cache.get(source); assert.equal(parses, 2);
  });
  await check('Changed archive bytes and timestamps invalidate old previews', async () => {
    const updated = { ...source, modifiedAt:2 }; cache.retain([updated]); await cache.get(updated);
    const different = new JSZip(); different.file('new.txt', 'Changed');
    const changed = { ...updated, content:await different.generateAsync({type:'base64'}) };
    const preview = await cache.get(changed); assert.equal(preview.entries[0].name,'new.txt'); assert.equal(parses,4);
  });
  await check('Non-ZIP listings are reused and released without extracting files', async () => {
    const rar = { ...source,path:'D:/fixtures/test.rar',content:'' };
    await cache.get(rar); await cache.get(rar); assert.equal(lists,1);
    cache.retain([]); await cache.get(rar); assert.equal(lists,2);
  });
  await check('Closing during a read cannot resurrect the cache', async () => {
    let done!: (value: any) => void, released = 0;
    const pendingCache = new ArchivePreviewCache(() => new Promise(resolve => { done = resolve; }));
    const pending = pendingCache.get(source); await Promise.resolve(); pendingCache.clear();
    done({entries:[],release:()=>released++}); await pending; await Promise.resolve(); assert.equal(released,1);
    assert.notEqual(pendingCache.get(source),pending); pendingCache.clear();
  });
  await check('Failures are retryable without stale promises or leftover entries', async () => {
    let attempts=0;const retry=new ArchivePreviewCache(async()=>{if(++attempts===1)throw Error('read failed');return{entries:[],release(){}}});
    await assert.rejects(retry.get(source),/read failed/); await retry.get(source); assert.equal(attempts,2); retry.clear();
  });
  await check('Cache evicts old archives when count or compressed-data budgets are reached', async () => {
    let released=0;const bounded=new ArchivePreviewCache(async()=>({entries:[],release:()=>released++}),2,source.content.length*2);
    await bounded.get(source);await bounded.get({...source,path:'two.zip'});await bounded.get({...source,path:'three.zip'});
    await Promise.resolve();assert.equal(released,1);bounded.clear();await Promise.resolve();assert.equal(released,3);
  });
  await check('Traversal and absolute ZIP entry paths cannot escape the selected destination', () => {
    for(const name of ['../x','/absolute','C:\\x','dir\\..\\x','\\\\server\\x','x\0y']) assert.throws(()=>safeEntryPath(name));
    assert.equal(safeEntryPath('folder\\nested/file.txt'),'folder/nested/file.txt');
  });
  await check('Repeated explicit extraction uses the same directory and exact binary bytes', async () => {
    const folders = new Set<string>(), files = new Map<string,string>();
    const io = {
      archiveExtractFile: async (_archive:string, entry:string, destination:string) => {folders.add(destination+'/'+entry);return{success:true}},
      fsWriteFileBase64: async (path:string, data:string) => {files.set(path,data);return{success:true}},
    };
    const preview = await cache.get(source);
    await extractZipPreview(source.path,preview,'D:/output',null,io);
    await extractZipPreview(source.path,preview,'D:/output',null,io);
    assert.equal(folders.size,1);assert.equal(files.size,2);
    assert.deepEqual(new Uint8Array(Buffer.from(files.get('D:/output/folder/image.bin')!,'base64')),bytes);
    cache.clear();await Promise.resolve();assert.equal(files.size,2,'Closing preview never deletes user extractions');
  });
  await check('Extraction failures are reported and unsafe batches write nothing', async () => {
    const preview=await cache.get(source);let writes=0;
    const io={archiveExtractFile:async()=>({success:true}),fsWriteFileBase64:async()=>{writes++;return{success:false,error:'disk full'}}};
    await assert.rejects(extractZipPreview(source.path,preview,'D:/output','hello.txt',io),/disk full/);
    const before=writes;
    await assert.rejects(extractZipPreview(source.path,{...preview,entries:[...preview.entries,{name:'bad',path:'../bad',isDir:false,size:1,compressed:1,modified:''}]},'D:/output',null,io),/unsafe/);
    assert.equal(writes,before);
  });
  await check('Production subscription clears close-all, replacement and project-switch caches', () => {
    const code=fs.readFileSync('src/renderer/lib/archive-previews.ts','utf8');
    const ast=ts.createSourceFile('archive-previews.ts',code,ts.ScriptTarget.Latest,true);
    const body=ast.statements.filter(n=>!ts.isImportDeclaration(n)).map(n=>n.getText(ast)).join('\n').replaceAll('import.meta.hot','undefined');
    let subscriber!: (state:any,previous:any)=>void;const retained:any[]=[];
    class FakeCache { retain(files:any){retained.push(files)} }
    vm.runInNewContext(ts.transpileModule(body,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{
      exports:{},ArchivePreviewCache:FakeCache,loadArchivePreview(){},useFileExplorerStore:{subscribe(fn:any){subscriber=fn;return()=>{}}},
    });
    for(const files of [[],[source],[{...source,modifiedAt:3}]]) subscriber({openFiles:files},{openFiles:[source]});
    assert.equal(retained.length,3);assert.equal(retained[0].length,0);
    const unchanged=[source];subscriber({openFiles:unchanged},{openFiles:unchanged});assert.equal(retained.length,3);
  });
  cache.clear();
  console.log(`${checks} archive preview checks passed; no archive extraction or user files touched.`);
}
main().catch(error=>{console.error(error);process.exitCode=1});
