import assert from 'node:assert/strict';
import type { TerminalArchivePosition, TerminalArchiveCheckpoint } from '../src/shared/resource-types';

async function main() {
  (globalThis as unknown as { self: unknown }).self = globalThis;
  const { Terminal } = await import('@xterm/xterm');
  const { SerializeAddon } = await import('@xterm/addon-serialize');
  let emit!: (id: string, data: string, position: TerminalArchivePosition) => void;
  const records: Array<{ seq: number; kind: string; data?: string; cols?: number; rows?: number; cursor: number }> = [];
  let checkpoint!: TerminalArchiveCheckpoint;
  let failCheckpoint = false;
  let inconsistentFlush = false;
  let archiveReads = 0;
  let listReads = 0;
  let inject: (() => void) | undefined;
  let flushCount = 0;
  let injectOnFinalFlush: (() => void) | undefined;
  function record(kind: string, data?: string, cols?: number, rows?: number) {
    const seq = records.length + 1;
    const cursor = (records.at(-1)?.cursor ?? 0) + 100 + (data?.length ?? 0);
    const item = { seq, kind, data, cols, rows, cursor }; records.push(item); return item;
  }
  const status = () => ({ archiveId: 'archive', writtenSeq: records.length, durableSeq: records.length, writtenBytes: records.at(-1)?.cursor ?? 0, error: null });
  (globalThis as unknown as { window: unknown }).window = { spalestudio: {
    onTerminalData(callback: typeof emit) { emit = callback; return () => {}; },
    async terminalList() { listReads++; return [{ id: 'silent-completed', archiveId: 'silent-archive', isActive: false }]; },
    async terminalArchiveCheckpoint(value: TerminalArchiveCheckpoint) { if (failCheckpoint) throw new Error('Disk full'); checkpoint = { ...value }; return { ok: true }; },
    async terminalArchiveRestore() { return checkpoint; },
    async terminalArchiveFlush() {
      flushCount++;
      if (flushCount === 2 && injectOnFinalFlush) { const fn = injectOnFinalFlush; injectOnFinalFlush = undefined; fn(); }
      return inconsistentFlush ? { ...status(), durableSeq: records.length - 1 } : status();
    },
    async terminalArchiveRead(_id: string, cursor: number) {
      archiveReads++;
      const items = records.filter(item => item.cursor > cursor).slice(0, 10);
      if (inject) { const fn = inject; inject = undefined; fn(); }
      return { records: items.map(item => ({...item, endCursor:item.cursor})), nextCursor: items.at(-1)?.cursor ?? cursor, eof: true };
    },
  } };
  const io = await import('../src/renderer/lib/terminal-io');
  const history = await import('../src/renderer/lib/terminal-history');
  assert.equal(await history.discoverTerminalArchive('silent-completed'), 'silent-archive');
  assert.equal(listReads, 1, 'silent completed session discovers the archive created after terminalCreate');
  history.registerTerminalArchive('silent-completed', 'silent-archive');
  assert.equal(await history.discoverTerminalArchive('silent-completed'), 'silent-archive');
  assert.equal(listReads, 1, 'known identity never polls the native session list');
  history.forgetTerminalArchive('silent-completed');
  const term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
  const hot = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
  const serialize = new SerializeAddon(); term.loadAddon(serialize);
  const hotSerialize = new SerializeAddon(); hot.loadAddon(hotSerialize);
  let suppressed = false;
  let responses = 0;
  let cancelOnResponse: AbortController | undefined;
  term.onData(() => {
    if (suppressed) return;
    responses++;
    const cancel = cancelOnResponse; cancelOnResponse = undefined; cancel?.abort();
  });
  const epoch = io.beginTerminalIO('session'); io.attachTerminalSink('session', term, epoch);
  record('start', undefined, 80, 24);
  emit('session', 'legacy pending\r\n', {} as TerminalArchivePosition); hot.write('legacy pending\r\n');
  await history.writeParsed(term, '');
  assert.equal(io.appliedTerminalPosition('session'), undefined, 'legacy partial metadata cannot poison the archive sequence');
  const output = (data: string) => {
    const item = record('output', data);
    emit('session', data, { archiveId: 'archive', seq: item.seq, cursor: item.cursor });
    hot.write(data);
    return item;
  };
  output(Array.from({ length: 100 }, (_, n) => `original ${n}\r\n`).join(''));
  await history.writeParsed(hot, '');
  await history.checkpointTerminal('session', term, () => serialize.serialize());
  assert.equal(checkpoint.cols, 80);
  assert.equal(checkpoint.seq, records.length, 'valid output after legacy replay acquires a real archive position');
  term.options.scrollback = 10;
  output(Array.from({ length: 50 }, (_, n) => `background ${n}\r\n`).join(''));
  output('\x1b[31mred\x1b[0m\r\n\x1b[6n');
  await history.writeParsed(term, ''); await history.writeParsed(hot, '');
  const originalCheckpoint = checkpoint.data;
  const originalCheckpointSeq = checkpoint.seq;
  const screenState = (terminal: typeof term) => ({ cursorX: terminal.buffer.active.cursorX, cursorY: terminal.buffer.active.cursorY,
    lines: Array.from({length:terminal.rows},(_,row)=>terminal.buffer.active.getLine(terminal.buffer.active.baseY+row)?.translateToString(false)) });
  for (let cycle = 0; cycle < 6; cycle++) {
    term.options.scrollback = 10;
    output(`\x1b[32mcycle ${cycle}\x1b[0m\r\n\x1b[6n`);
    await history.writeParsed(term, ''); await history.writeParsed(hot, '');
    const frame = screenState(term);
    const before = responses;
    history.activateWarmTerminal(term, 500);
    assert.deepEqual(screenState(term), frame, 'warm activation keeps ANSI frame and cursor without reset/replay');
    assert.equal(responses, before, 'warm activation sends no input or historical device replies');
    await history.checkpointTerminal('session', term, () => { throw new Error('Must not overwrite the full checkpoint with the warm tail'); });
    assert.equal(checkpoint.data, originalCheckpoint);
    assert.equal(checkpoint.seq, originalCheckpointSeq);
    assert.equal(archiveReads, 0, 'normal warm activation/cycles do not read an arbitrarily long archive');
  }
  const responseCount = responses;
  record('resize', undefined, 100, 30); term.resize(100, 30); hot.resize(100, 30);
  output('after resize\r\n');
  await history.writeParsed(term, ''); await history.writeParsed(hot, '');
  inconsistentFlush = true;
  const beforeBadFlush = serialize.serialize();
  await assert.rejects(history.restoreTerminalHistory('session', term, 500, value => { suppressed = value; }), /boundary|acknowledgement/);
  assert.equal(serialize.serialize(), beforeBadFlush, 'inconsistent flush sequence/byte boundary cannot modify the live parser or skip bytes');
  inconsistentFlush = false;
  inject = () => { output('arrived during history read\r\n'); };
  await history.restoreTerminalHistory('session', term, 500, value => { suppressed = value; });
  await history.writeParsed(hot, '');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'warm restore preserves full scrollback, ANSI and resize ordering with concurrent output');
  assert.equal(responses, responseCount, 'replaying historical device queries never sends them back to the live process');
  const last = records.at(-1)!;
  emit('session', last.data ?? '', { archiveId: 'archive', seq: last.seq, cursor: last.cursor });
  await history.writeParsed(term, '');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'late IPC bytes covered by archive replay are not duplicated');
  history.registerTerminalArchive('session', 'archive');
  const delayed = record('output', 'archive before IPC\r\n\x1b[6n');
  hot.write(delayed.data!);
  const beforeDelayed = responses;
  await history.restoreTerminalHistory('session', term, 500, value => { suppressed = value; });
  await history.writeParsed(hot, '');
  assert.equal(responses, beforeDelayed + 1, 'archive bytes ahead of IPC still reach the real protocol parser once');
  emit('session', delayed.data!, { archiveId: 'archive', seq: delayed.seq, cursor: delayed.cursor });
  await history.writeParsed(term, '');
  assert.equal(responses, beforeDelayed + 1, 'late IPC delivery does not repeat an already answered query');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'archive catch-up does not duplicate visible output');

  history.registerTerminalArchive('session', 'archive');
  const cancelled = new AbortController();
  cancelOnResponse = cancelled;
  flushCount = 0;
  injectOnFinalFlush = () => { output('query during frozen handoff\r\n\x1b[6n'); };
  const beforeCancel = responses;
  await assert.rejects(history.restoreTerminalHistory('session', term, 500, value => { suppressed = value; }, cancelled.signal), /cancelled/);
  await history.writeParsed(term, ''); await history.writeParsed(hot, '');
  assert.equal(responses, beforeCancel + 1, 'cancelling after a reply never replays that queued query');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'cancelled catch-up preserves the live frame');
  await history.restoreTerminalHistory('session', term, 500, value => { suppressed = value; });
  assert.equal(responses, beforeCancel + 1, 'retry stages already answered device queries silently');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'retry after cancellation restores history exactly once');
  failCheckpoint = true;
  await assert.rejects(history.checkpointTerminal('session', term, () => serialize.serialize()), /Disk full/);
  output('still live after disk failure\r\n');
  await history.writeParsed(term, ''); await history.writeParsed(hot, '');
  assert.equal(serialize.serialize(), hotSerialize.serialize(), 'checkpoint failure keeps the original parser attached and history intact');
  failCheckpoint = false;
  await history.checkpointTerminal('session', term, () => serialize.serialize());
  io.detachTerminalSink('session', term); term.dispose();
  const cold = new Terminal({ cols: 60, rows: 20, scrollback: 500, allowProposedApi: true });
  const coldSerialize = new SerializeAddon(); cold.loadAddon(coldSerialize);
  io.beginTerminalIO('session');
  let coldResponses = 0;
  cold.onData(() => { coldResponses++; });
  output('query queued while detached\r\n\x1b[6n');
  flushCount = 0;
  injectOnFinalFlush = () => { output('query during remount freeze\r\n\x1b[6n'); };
  await history.restoreTerminalHistory('session', cold, 500, () => {}, undefined, true);
  await history.writeParsed(hot, '');
  assert.equal(coldResponses, 2, 'detached and final-freeze queries each reach the real parser exactly once');
  assert.equal(coldSerialize.serialize(), hotSerialize.serialize(), 'cold remount restores exact checkpoint geometry and contents with live queries');
  io.endTerminalIO('session'); cold.dispose(); hot.dispose();
  console.log('PASS terminal history: parser barrier, durable checkpoint failure, warm/full restore, ANSI queries, resizes, atomic archive boundaries, immediate warm cycles, live handoff, delayed IPC/frozen cursor queries, cancellation and cold restore');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
