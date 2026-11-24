import assert from 'node:assert/strict';

async function main() {
  (globalThis as unknown as { self: unknown }).self = globalThis;
  const { Terminal } = await import('@xterm/xterm');
  const records = new Map(['closed-one', 'active-two', 'closed-three'].map(id => [id, [
    { kind: 'start', seq: 1, cols: 80, rows: 24, endCursor: 100 },
    { kind: 'output', seq: 2, data: `${id} saved context\r\n\x1b[6n`, endCursor: 200 },
  ]]));
  let emit: (...args: any[]) => void = () => {};
  let savedCheckpoint: { historyArchiveIds?: string[] } | undefined;
  let active = true;
  let corrupt = false;
  const reads: string[] = [];
  (globalThis as unknown as { window: unknown }).window = { spalestudio: {
    onTerminalData(callback: typeof emit) { emit = callback; return () => {}; },
    async terminalArchiveCheckpoint(value: typeof savedCheckpoint) { savedCheckpoint = value; return { ok: true }; },
    async terminalArchiveRestore(id: string) { return { archiveId: id, data: '', seq: 0, cursor: 0, cols: 80, rows: 24, historyArchiveIds: active && id === 'closed-three' ? ['active-two'] : [] }; },
    async terminalArchiveFlush(id: string) { return { archiveId: id, writtenSeq: 2, durableSeq: 2, writtenBytes: 200, writerActive: id === 'active-two' && active, closed: !(id === 'active-two' && active), error: corrupt && id === 'closed-three' ? 'Archive integrity failure' : null }; },
    async terminalArchiveRead(id: string) { reads.push(id); return { records: records.get(id), nextCursor: 200, eof: true }; },
  } };
  const io = await import('../src/renderer/lib/terminal-io');
  const history = await import('../src/renderer/lib/terminal-history');
  const ids = ['closed-one', 'active-two', 'closed-three'];
  let term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
  const epoch = io.beginTerminalIO('live');io.attachTerminalSink('live', term, epoch);
  history.registerTerminalAncestors('live', ids);
  await history.writeParsed(term, 'CURRENT LIVE PROMPT');
  let replies = 0; term.onData(() => { replies++; });
  const output = () => Array.from({length:term.buffer.normal.length},(_,index)=>term.buffer.normal.getLine(index)?.translateToString(true)).join('\n');
  try {
    await history.restoreTerminalHistory('live', term, 500, () => {});
    assert(output().includes('closed-one saved context'));
    assert(output().includes('closed-three saved context'));
    assert(output().includes('CURRENT LIVE PROMPT'));
    assert(!reads.includes('active-two'), 'automatic preview must not replay another active writer');
    assert.deepEqual(history.retainedTerminalAncestors('live'), ids, 'deferred archive identity stays available');
    assert.equal(replies, 0, 'historical queries cannot reach the live CLI');
    emit('live', ' new live output', { archiveId: 'live-archive', seq: 1, cursor: 100 });
    await history.writeParsed(term, '');
    await history.checkpointTerminal('live', term, () => 'synthetic checkpoint');
    assert(savedCheckpoint?.historyArchiveIds?.includes('closed-one'));
    assert(!savedCheckpoint?.historyArchiveIds?.includes('active-two'), 'a closed checkpoint cannot claim a deferred active writer was fully included');
    history.forgetTerminalArchive('live');history.registerTerminalAncestors('live', ids);

    active = false;
    io.releaseTerminalView('live', term, epoch);term.dispose();
    term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
    term.onData(() => { replies++; });
    io.attachTerminalSink('live', term);
    await history.writeParsed(term, 'CURRENT LIVE PROMPT');
    await history.restoreTerminalHistory('live', term, 500, () => {});
    assert(output().includes('active-two saved context'), 'a deferred archive loads after its writer closes');
    assert.equal((output().match(/closed-one saved context/g) || []).length, 1, 'retry must not duplicate prior context');
    assert.equal(replies, 0);
    corrupt = true;
    const other = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    io.beginTerminalIO('corrupt');history.registerTerminalAncestors('corrupt', ['closed-three']);
    try { await assert.rejects(history.restoreTerminalHistory('corrupt', other, 500, () => {}), /Archive integrity failure/); }
    finally { io.endTerminalIO('corrupt');other.dispose(); }
    console.log('PASS ancestor history: defer active writers, restore closed generations, retain/retry IDs, preserve live prompt, no duplicate context or historical replies, report integrity failures');
  } finally { io.endTerminalIO('live');history.forgetTerminalArchive('live');term.dispose(); }
}
void main().catch(error => { console.error(error);process.exitCode = 1; });
