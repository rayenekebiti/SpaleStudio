import assert from 'node:assert/strict';
import type { TerminalArchiveCheckpoint, TerminalArchivePosition } from '../src/shared/resource-types';

async function main() {
  (globalThis as any).self = globalThis;
  const { Terminal } = await import('@xterm/xterm');
  const { SerializeAddon } = await import('@xterm/addon-serialize');
  type Record = { seq: number; endCursor: number; kind: 'start' | 'output'; data?: string; cols?: number; rows?: number };
  const runs = new Map<string, { records: Record[]; checkpoint: TerminalArchiveCheckpoint; closed: boolean; writerActive?: boolean; huge?: boolean }>();
  function add(id: string, text: string, closed = true, inherited: string[] = []) {
    const records: Record[] = [{ seq: 1, endCursor: 100, kind: 'start', cols: 80, rows: 8 }, { seq: 2, endCursor: 200, kind: 'output', data: text }];
    const checkpoint = { archiveId: id, seq: 0, cursor: 0, cols: 80, rows: 8, data: '', historyArchiveIds: inherited };
    runs.set(id, { records, checkpoint, closed }); return runs.get(id)!;
  }
  add('old-a', 'OLD_A\r\n\x1b[6n');
  const b = add('old-b', 'OLD_B\r\n\x1b[6n');
  b.checkpoint = { ...b.checkpoint, data: 'OLD_A\r\nOLD_B\r\n', seq: 2, cursor: 200, historyArchiveIds: ['old-a'] };
  const current = add('current', 'NEW_RUN\r\n\x1b[6n', false);
  let emit!: (id: string, data: string, position: TerminalArchivePosition) => void;
  const reads: Array<{ id: string; cursor: number; bytes: number }> = [];
  let tailReads = 0;
  (globalThis as any).window = { spalestudio: {
    onTerminalData(fn: typeof emit) { emit = fn; return () => {}; },
    async terminalArchiveRestore(id: string) { if (!runs.has(id)) throw new Error('missing ancestor'); return runs.get(id)!.checkpoint; },
    async terminalArchiveFlush(id: string) { const r = runs.get(id)!; return { archiveId: id, writtenSeq: 2, durableSeq: 2, writtenBytes: r.huge ? 300 * 1024 * 1024 : 200, closed: r.closed, writerActive: r.writerActive }; },
    async terminalArchiveRead(id: string, cursor: number, bytes: number) { reads.push({ id, cursor, bytes }); const records = runs.get(id)!.records.filter(r => r.endCursor > cursor); return { records, nextCursor: records.at(-1)?.endCursor ?? cursor, eof: true }; },
    async terminalArchiveCheckpoint(checkpoint: TerminalArchiveCheckpoint) { runs.get(checkpoint.archiveId)!.checkpoint = checkpoint; return { ok: true }; },
    async agentSessionHistory(op: string, input: any) { assert.equal(op, 'read'); assert.equal(input.tail, true); assert.ok(input.maxBytes <= 256 * 1024); tailReads++; return { records: [{ kind: 'output', data: 'HUGE_TAIL\r\n\x1b[6n' }] }; },
  } };
  const io = await import('../src/renderer/lib/terminal-io');
  const history = await import('../src/renderer/lib/terminal-history');
  const term = new Terminal({ cols: 80, rows: 8, scrollback: 100, allowProposedApi: true });
  const serializer = new SerializeAddon(); term.loadAddon(serializer);
  let suppressed = false, replies = 0;
  term.onData(() => { if (!suppressed) replies++; });
  const epoch = io.beginTerminalIO('session'); io.attachTerminalSink('session', term, epoch);
  emit('session', current.records[1].data!, { archiveId: 'current', seq: 2, cursor: 200 });
  await history.writeParsed(term, '');
  const originalReplies = replies;
  history.registerTerminalAncestors('session', ['old-a', 'old-b', 'old-b']);
  history.registerTerminalArchive('session', 'current');
  const text = (terminal: typeof term) => Array.from({ length: terminal.buffer.normal.length }, (_, n) => terminal.buffer.normal.getLine(n)?.translateToString(true) ?? '').join('\n');
  await history.restoreTerminalHistory('session', term, 100, value => { suppressed = value; });
  assert.equal(replies, originalReplies, 'old queries are silent and live startup query is not duplicated');
  for (const label of ['OLD_A', 'OLD_B', 'NEW_RUN']) assert.equal(text(term).split(label).length - 1, 1, `${label} appears exactly once`);
  assert.equal(io.terminalArchiveId('session'), 'current');
  assert.deepEqual(io.appliedTerminalPosition('session'), { archiveId: 'current', seq: 2, cursor: 200 }, 'ancestor sequences never cover the live archive');
  assert.equal(reads.some(r => r.id === 'old-a'), false, 'explicit checkpoint ancestry avoids duplicate replay');
  assert.ok(reads.every(r => r.bytes <= 256 * 1024));
  assert.equal(await history.restoreTerminalHistory('session', term, 100, () => {}), false, 'successful full restore is not prepended again on the same parser');
  await history.checkpointTerminal('session', term, () => serializer.serialize());
  assert.deepEqual(current.checkpoint.historyArchiveIds, ['old-a', 'old-b']);
  io.detachTerminalSink('session', term); term.dispose();
  const cold = new Terminal({ cols: 80, rows: 8, scrollback: 100, allowProposedApi: true });
  io.beginTerminalIO('session');
  const readCount = reads.length;
  await history.restoreTerminalHistory('session', cold, 100, () => {}, undefined, true);
  for (const label of ['OLD_A', 'OLD_B', 'NEW_RUN']) assert.equal(text(cold).split(label).length - 1, 1, `${label} survives cold restore once`);
  assert.equal(reads.length, readCount, 'checkpointed current run does not reread its ancestors or raw history');
  io.endTerminalIO('session'); cold.dispose(); history.forgetTerminalArchive('session');

  const huge = add('huge', 'UNREAD_FULL_STREAM'); huge.huge = true;
  const fresh = new Terminal({ cols: 80, rows: 8, scrollback: 20, allowProposedApi: true });
  let freshReplies = 0, freshSuppressed = false;
  fresh.onData(() => { if (!freshSuppressed) freshReplies++; });
  io.beginTerminalIO('fresh'); history.registerTerminalAncestors('fresh', ['huge']);
  await history.restoreTerminalHistory('fresh', fresh, 20, value => { freshSuppressed = value; }, undefined, true);
  assert.equal(tailReads, 1, '300MB archive uses one bounded tail request');
  assert.ok(text(fresh).includes('HUGE_TAIL'));
  assert.ok(text(fresh).includes('Open History for earlier output'));
  assert.equal(freshReplies, 0); assert.equal(io.terminalArchiveId('fresh'), undefined);
  assert.equal(io.appliedTerminalPosition('fresh'), undefined, 'ancestor-only restore cannot manufacture a live watermark');
  assert.ok(fresh.buffer.normal.length <= 28, 'viewport RAM remains bounded');
  assert.equal(await history.restoreTerminalHistory('fresh', fresh, 20, () => {}), false, 'same live parser does not duplicate inherited rows');
  const beforeLegacy = freshReplies;
  await history.restoreLegacyTerminalBuffer('fresh', fresh, 'LEGACY_CACHE\r\n\x1b[6n', value => { freshSuppressed = value; });
  assert.equal(freshReplies, beforeLegacy, 'legacy scrollback queries are silent');
  emit('fresh', 'LIVE_AFTER_LEGACY\r\n\x1b[6n', { archiveId: 'new-live', seq: 2, cursor: 200 });
  await history.writeParsed(fresh, '');
  assert.equal(freshReplies, beforeLegacy + 1, 'live parser replies resume after the legacy barrier');
  io.endTerminalIO('fresh'); fresh.dispose(); history.forgetTerminalArchive('fresh');
  for (const active of [false,true]) {
    const id=active?'still-running':'crash-ended',run=add(id,'BEFORE_CRASH\r\n',false);run.writerActive=active;
    const replay=new Terminal({cols:80,rows:8,scrollback:20,allowProposedApi:true});
    io.beginTerminalIO(id);history.registerTerminalAncestors(id,[id]);
    if(active){
      await history.restoreTerminalHistory(id,replay,20,()=>{},undefined,true);
      assert.ok(text(replay).includes('An earlier terminal is still running'),'a running predecessor is announced');
      assert.equal(text(replay).includes('BEFORE_CRASH'),false,'a running predecessor is never replayed');
      assert.deepEqual(history.retainedTerminalAncestors(id),[id],'the deferred predecessor stays registered for the next restore');
      const liveSerializer=new SerializeAddon();replay.loadAddon(liveSerializer);
      add('after-running','AFTER_RUNNING\r\n',false);
      emit(id,'AFTER_RUNNING\r\n',{archiveId:'after-running',seq:2,cursor:200});
      await history.writeParsed(replay,'');
      await history.checkpointTerminal(id,replay,()=>liveSerializer.serialize());
      assert.equal(runs.get('after-running')!.checkpoint.historyArchiveIds?.includes(id)??false,false,'a deferred predecessor is never claimed as included');
    }
    else {await history.restoreTerminalHistory(id,replay,20,()=>{},undefined,true);assert.ok(text(replay).includes('BEFORE_CRASH'));}
    io.endTerminalIO(id);replay.dispose();history.forgetTerminalArchive(id);
  }
  const missing = new Terminal({ cols: 80, rows: 8, allowProposedApi: true });
  io.beginTerminalIO('missing'); history.registerTerminalAncestors('missing', ['does-not-exist']);
  await assert.rejects(history.restoreTerminalHistory('missing', missing, 20, () => {}), /missing ancestor/);
  const missingSerializer = new SerializeAddon(); missing.loadAddon(missingSerializer);
  add('after-failure', 'NEW_AFTER_FAILURE\r\n', false);
  emit('missing', 'NEW_AFTER_FAILURE\r\n', { archiveId: 'after-failure', seq: 2, cursor: 200 });
  await history.writeParsed(missing, '');
  await history.checkpointTerminal('missing', missing, () => missingSerializer.serialize());
  assert.deepEqual(runs.get('after-failure')!.checkpoint.historyArchiveIds, [], 'failed ancestor restore cannot claim ancestry in the next checkpoint');
  io.endTerminalIO('missing'); missing.dispose(); history.forgetTerminalArchive('missing');
  console.log('PASS ancestor history: isolated queries, checkpoint ancestry, cold restore, live watermark, bounded 300MB tail, first mount, deduplication, visible errors');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });