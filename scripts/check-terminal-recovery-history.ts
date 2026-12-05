import assert from 'node:assert/strict';

async function main() {
  (globalThis as any).self = globalThis;
  const { Terminal } = await import('@xterm/xterm');
  const { SerializeAddon } = await import('@xterm/addon-serialize');
  let emit: (...args: any[]) => void = () => {};
  let state: any;
  const flush = (id: string) => ({ archiveId: id, writtenSeq: state.records[id].length, durableSeq: state.records[id].length, writtenBytes: state.records[id].length * 100, writerActive: id === 'B', closed: id !== 'B', error: null });
  const gate = async () => { state.gated = true; state.reached(); await state.wait; };
  (globalThis as any).window = { spalestudio: {
    onTerminalData(fn: typeof emit) { emit = fn; return () => {}; },
    async terminalArchiveRestore(id: string) { if (id === 'A' && state.mode === 'restore' && !state.gated) await gate(); return { ...state.checkpoints[id] }; },
    async terminalArchiveFlush(id: string) { state.flushes[id] = (state.flushes[id] || 0) + 1; if (id === 'A' && state.mode === 'final-flush' && state.flushes[id] === 2) await gate(); return flush(id); },
    async terminalArchiveRead(id: string, cursor: number) { return { records: state.records[id].filter((r: any) => r.endCursor > cursor), nextCursor: state.records[id].length * 100, eof: true }; },
    async terminalArchiveCheckpoint(value: any) { state.checkpoints[value.archiveId] = { ...value }; state.saved.push(value); return { ok: true }; },
  } };
  const io = await import('../src/renderer/lib/terminal-io');
  const history = await import('../src/renderer/lib/terminal-history');
  const output = (term: any) => Array.from({ length: term.buffer.normal.length }, (_, i) => term.buffer.normal.getLine(i)?.translateToString(true)).join('\n');
  let checks = 0;
  for (const mode of ['restore', 'final-flush', 'closed'] as const) {
    let release!: () => void, reached!: () => void;
    const wait = new Promise<void>(r => release = r), ready = new Promise<void>(r => reached = r);
    state = { mode: mode === 'closed' ? 'restore' : mode, wait, reached, gated: false, flushes: {}, saved: [], records: {
      A: [{ kind: 'start', seq: 1, cols: 80, rows: 24, endCursor: 100 }, { kind: 'output', seq: 2, data: 'OLD VISIBLE\r\n', endCursor: 200 }, { kind: 'output', seq: 3, data: 'OLD REMAINING\r\n\x1b[6n', endCursor: 300 }],
      B: [{ kind: 'start', seq: 1, cols: 80, rows: 24, endCursor: 100 }, { kind: 'output', seq: 2, data: 'SHELL READY> \x1b[6n', endCursor: 200 }],
    }, checkpoints: Object.fromEntries(['A', 'B'].map(id => [id, { archiveId: id, data: '', seq: 0, cursor: 0, cols: 80, rows: 24, historyArchiveIds: [] }])) };
    const id = 'recovery-' + mode;
    let term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
    let epoch = io.beginTerminalIO(id); io.attachTerminalSink(id, term, epoch);
    let replies = 0; term.onData(() => replies++);
    emit(id, state.records.A[1].data, { archiveId: 'A', seq: 2, cursor: 200 }); await history.writeParsed(term, '');
    history.registerTerminalArchive(id, 'A');
    let suppressed = false;
    const replay = history.restoreTerminalHistory(id, term, 500, value => suppressed = value, undefined, true);
    const rejected = assert.rejects(replay, (error: any) => error.name === 'AbortError');
    await ready;
    if (mode === 'closed') {
      io.endTerminalIO(id); history.forgetTerminalArchive(id); release(); await rejected;
      assert.equal(io.terminalIOResources().some(x => x.id === id), false, 'canceled replay cannot resurrect a closed IO owner');
      assert.equal(suppressed, false); term.dispose(); checks++; console.log('PASS closing during replay does not resurrect its session'); continue;
    }
    history.registerTerminalAncestors(id, ['A']); history.registerTerminalArchive(id, 'B'); io.rebindTerminalArchive(id, 'B');
    emit(id, state.records.B[1].data, { archiveId: 'B', seq: 2, cursor: 200 });
    release(); await rejected; await history.writeParsed(term, '');
    assert.equal(suppressed, false); assert.equal(io.terminalIOEpochIsCurrent(id, epoch), true);
    assert.equal(history.retainedTerminalArchive(id), 'B'); assert.deepEqual(history.retainedTerminalAncestors(id), ['A']);
    assert(output(term).includes('OLD VISIBLE')); assert(output(term).includes('SHELL READY>'));
    assert.equal((output(term).match(/SHELL READY>/g) || []).length, 1); assert.equal(replies, 1, 'only the live shell query receives a reply');
    assert.equal(io.appliedTerminalPosition(id)?.archiveId, 'B'); assert.equal(io.pendingBytesFor(id), 0);
    await history.checkpointTerminal(id, term, () => { throw new Error('A partial mixed viewport must not become a checkpoint'); });
    assert.equal(state.saved.length, 0, 'recovery retains the native B archive until full ancestor replay');
    io.releaseTerminalView(id, term, epoch); term.dispose();
    term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true }); term.onData(() => replies++);
    const serializer = new SerializeAddon(); term.loadAddon(serializer);
    epoch = io.beginTerminalIO(id); io.attachTerminalSink(id, term, epoch);
    await history.restoreTerminalHistory(id, term, 500, () => {}, undefined, true);
    for (const text of ['OLD VISIBLE', 'OLD REMAINING', 'SHELL READY>']) assert.equal((output(term).match(new RegExp(text, 'g')) || []).length, 1, text + ' restored exactly once');
    assert.equal(replies, 1, 'ancestor and checkpoint replay never answer archived queries');
    await history.checkpointTerminal(id, term, () => serializer.serialize());
    assert.deepEqual(state.saved.at(-1).historyArchiveIds, ['A'], 'only completed ancestor replay becomes checkpoint lineage');
    io.releaseTerminalView(id, term, epoch); term.dispose();
    term = new Terminal({ cols: 80, rows: 24, scrollback: 500, allowProposedApi: true });
    epoch = io.beginTerminalIO(id); io.attachTerminalSink(id, term, epoch);
    await history.restoreTerminalHistory(id, term, 500, () => {}, undefined, true);
    assert.equal((output(term).match(/OLD VISIBLE/g) || []).length, 1, 'saved mixed checkpoint must not prepend its ancestor twice');
    assert.equal((output(term).match(/SHELL READY>/g) || []).length, 1);
    io.endTerminalIO(id); history.forgetTerminalArchive(id); term.dispose(); checks++;
    console.log('PASS recovery during ' + mode + ': canceled old replay, same sink, new prompt, no duplicate ancestry, native checkpoint preserved');
  }
  console.log(`Recovery archive history: ${checks} real-parser scenarios passed; all native storage and processes were mocked.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
