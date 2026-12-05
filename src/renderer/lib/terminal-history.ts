import type { IBuffer, IBufferCell, Terminal } from '@xterm/xterm';
import type { TerminalArchiveCheckpoint, TerminalArchivePosition, TerminalArchiveStatus } from '../../shared/resource-types';
import { appliedTerminalPosition, attachTerminalSink, captureTerminalViewport, coverTerminalArchive, freezeTerminalIO, preserveTerminalViewport, restoreTerminalViewport, terminalIOEpochIsCurrent, terminalArchiveId, terminalArchiveGeneration, terminalArchiveGenerationIsCurrent } from './terminal-io';

const archives = new Map<string, string>();
const ancestors = new Map<string, readonly string[]>();
const displayedAncestors = new WeakMap<Terminal, readonly string[]>();
export function registerTerminalAncestors(sessionId: string, archiveIds: readonly string[]): void {
  const ids = [...new Set(archiveIds.filter(id => typeof id === 'string' && id.length > 0))];
  if (ids.length) ancestors.set(sessionId, ids); else ancestors.delete(sessionId);
}
export const retainedTerminalAncestors = (sessionId: string): readonly string[] => ancestors.get(sessionId) ?? [];
export const registerTerminalArchive = (sessionId: string, archiveId: string): void => { archives.set(sessionId, archiveId); };
export const forgetTerminalArchive = (sessionId: string): void => { archives.delete(sessionId); ancestors.delete(sessionId); };
export const retainedTerminalArchive = (sessionId: string): string | undefined => archives.get(sessionId);
export async function discoverTerminalArchive(sessionId: string, descriptorArchive?: string, signal?: AbortSignal): Promise<string | undefined> {
  const known = descriptorArchive || terminalArchiveId(sessionId) || archives.get(sessionId);
  if (known) return known;
  const list = await window.spalestudio.terminalList?.();
  check(signal);
  const id = list?.find(session => session.id === sessionId)?.archiveId;
  return typeof id === 'string' && id ? id : undefined;
}
const abortError = () => new DOMException('Terminal history operation cancelled', 'AbortError');
function check(signal?: AbortSignal): void { if (signal?.aborted) throw abortError(); }
function historyOwner(sessionId: string, signal?: AbortSignal): (checkAbort?: boolean) => void {
  const generation = terminalArchiveGeneration(sessionId), retained = archives.get(sessionId);
  return (checkAbort = true) => {
    if (checkAbort) check(signal);
    if (!terminalArchiveGenerationIsCurrent(sessionId, generation) || archives.get(sessionId) !== retained) throw abortError();
  };
}
export function writeParsed(term: Terminal, data: string, signal?: AbortSignal): Promise<void> {
  check(signal);
  return new Promise((resolve, reject) => {
    let complete = false;
    const finish = (error?: unknown) => {
      if (complete) return; complete = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve();
    };
    const abort = () => finish(abortError());
    const timer = setTimeout(() => finish(new Error('Terminal parser did not acknowledge the history operation')), 15_000);
    signal?.addEventListener('abort', abort, { once: true });
    try { term.write(data, () => finish()); } catch (error) { finish(error); }
  });
}
export async function restoreLegacyTerminalBuffer(sessionId: string, term: Terminal, data: string, suppressInput: (value: boolean) => void, signal?: AbortSignal): Promise<void> {
  const checkOwner = historyOwner(sessionId, signal);
  const epoch = freezeTerminalIO(sessionId, term, true);
  try {
    await writeParsed(term, '', signal);
    checkOwner();
    if (!terminalIOEpochIsCurrent(sessionId, epoch)) throw abortError();
    suppressInput(true);
    await writeParsed(term, data, signal);
  } finally {
    suppressInput(false);
    if (terminalIOEpochIsCurrent(sessionId, epoch)) attachTerminalSink(sessionId, term, epoch);
  }
}
export function activateWarmTerminal(term: Terminal, scrollback: number): void {
  term.options.scrollback = scrollback;
}

export async function checkpointTerminal(sessionId: string, term: Terminal, serialize: () => string, signal?: AbortSignal): Promise<void> {
  const checkOwner = historyOwner(sessionId, signal);
  const retained = archives.get(sessionId);
  if (retained) {
    const status = await window.spalestudio.terminalArchiveFlush(retained);
    checkOwner();
    if (status.error || status.durableSeq === null) throw new Error(status.error || 'Terminal history is not durable');
    return;
  }
  const epoch = freezeTerminalIO(sessionId, term);
  try {
    await writeParsed(term, '', signal);
    checkOwner();
    const position = appliedTerminalPosition(sessionId);
    if (!position?.archiveId || !position.seq || !position.cursor || position.archiveError) throw new Error(position?.archiveError || 'This terminal has no acknowledged archive position yet');
    const cols = Math.min(500, Math.max(20, term.cols)), rows = Math.min(200, Math.max(5, term.rows));
    const result = await window.spalestudio.terminalArchiveCheckpoint({ ...position, cols, rows, data: serialize(), historyArchiveIds: [...(displayedAncestors.get(term) ?? [])].filter(id => id !== position.archiveId) });
    checkOwner();
    if (!result.ok || !terminalIOEpochIsCurrent(sessionId, epoch)) throw new Error('Terminal ownership changed while saving history');
    registerTerminalArchive(sessionId, position.archiveId);
  } finally { if (terminalIOEpochIsCurrent(sessionId, epoch)) attachTerminalSink(sessionId, term, epoch); }
}
async function replayThrough(
  archiveId: string, cursor: number, previousSeq: number, target: TerminalArchiveStatus, term: Terminal,
  signal?: AbortSignal, parsed?: (position: TerminalArchivePosition) => void, assertOwner?: () => void,
): Promise<number> {
  if (target.error) throw new Error(target.error);
  const targetSeq = target.durableSeq;
  if (targetSeq === null || targetSeq === undefined) throw new Error('Terminal history has no durable sequence acknowledgement');
  while (cursor < target.writtenBytes) {
    check(signal);
    const page = await window.spalestudio.terminalArchiveRead(archiveId, cursor, 256 * 1024);
    assertOwner?.();
    if (page.nextCursor <= cursor) throw new Error('Terminal history ended before its acknowledged boundary');
    const beforePage = cursor;
    let output = '';
    const commitParsed = async () => {
      assertOwner?.();
      if (output) { await writeParsed(term, output, parsed ? undefined : signal); output = ''; }
      if (previousSeq > 0 && cursor > 0) parsed?.({ archiveId, seq: previousSeq, cursor });
      assertOwner?.();
      check(signal);
    };
    for (const record of page.records) {
      if (record.seq > targetSeq) {
        if (cursor !== target.writtenBytes) throw new Error('Terminal archive sequence and byte acknowledgement disagree');
        break;
      }
      const end = record.endCursor;
      if (!Number.isSafeInteger(end) || end! <= cursor || end! > target.writtenBytes
        || end! > page.nextCursor || record.seq !== previousSeq + 1) {
        throw new Error('Terminal archive record is outside its durable boundary');
      }
      if (record.kind === 'output') output += record.data ?? '';
      else if ((record.kind === 'resize' || record.kind === 'start') && record.cols && record.rows) {
        await commitParsed();
        if (parsed) preserveTerminalViewport(term, () => term.resize(record.cols!, record.rows!));
        else term.resize(record.cols, record.rows);
      }
      cursor = end!; previousSeq = record.seq;
    }
    if (cursor === beforePage) throw new Error('Terminal archive page made no progress');
    await commitParsed();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  if (cursor !== target.writtenBytes || previousSeq !== targetSeq) throw new Error('Terminal archive did not reach its durable boundary');
  return cursor;
}
async function stageAncestors(ids: readonly string[], cols: number, rows: number, scrollback: number, signal?: AbortSignal) {
  const [{ Terminal }, { SerializeAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-serialize')]);
  check(signal);
  const prefix = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const serializer = new SerializeAddon(); prefix.loadAddon(serializer);
  try {
    const entries: Array<{ id: string; checkpoint: TerminalArchiveCheckpoint; status: TerminalArchiveStatus; tail: boolean }> = [];
    const deferred = new Set<string>();
    for (const id of ids.slice(-8)) {
      check(signal);
      const checkpoint = await window.spalestudio.terminalArchiveRestore(id);
      const status = await window.spalestudio.terminalArchiveFlush(id);
      if (status.error) throw new Error(status.error);
      if (status.writerActive === true || (status.writerActive == null && status.closed === false)) { deferred.add(id); continue; }
      entries.push({ id, checkpoint, status, tail: status.writtenBytes - checkpoint.cursor > 1024 * 1024 });
    }
    const included = new Set<string>();
    const needed = entries.filter((_, index) => {
      const entry = entries[index];
      return !entries.slice(index + 1).some(later => !later.tail && later.checkpoint.historyArchiveIds?.includes(entry.id));
    });
    if (ids.length > 8) await writeParsed(prefix, 'Recent sessions shown. Open History for earlier sessions.\r\n', signal);
    if (deferred.size) await writeParsed(prefix, 'An earlier terminal is still running. Its output remains available in History.\r\n', signal);
    for (const { id, checkpoint, status, tail } of needed) {
      check(signal);
      const prior = new Terminal({ cols: checkpoint.cols, rows: checkpoint.rows, scrollback, allowProposedApi: true });
      try {
        if (tail) {
          const api = (window.spalestudio as unknown as { agentSessionHistory?: (op: string, input: Record<string, unknown>) => Promise<unknown> }).agentSessionHistory;
          if (!api) throw new Error('Open History to load this large previous terminal session');
          const page = await api('read', { id, tail: true, maxBytes: 256 * 1024 }) as { error?: string; requiredBytes?: number; records?: Array<{ kind: string; data?: string }> };
          check(signal);
          if (page.error || !page.records || page.requiredBytes) throw new Error(page.error || 'Previous terminal preview is unavailable; open History for the full output');
          for (const record of page.records) if (record.kind === 'output' && typeof record.data === 'string') await writeParsed(prior, record.data, signal);
          await writeParsed(prefix, '\r\nRecent saved output. Open History for earlier output.\r\n', signal);
        } else {
          await writeParsed(prior, checkpoint.data, signal);
          await replayThrough(id, checkpoint.cursor, checkpoint.seq, status, prior, signal);
        }
        included.add(id);
        if (!tail) for (const inherited of checkpoint.historyArchiveIds ?? []) included.add(inherited);
        await writeParsed(prefix, '\r\n--- Previous terminal session ---\r\n', signal);
        const buffers = prior.buffer.active === prior.buffer.normal ? [prior.buffer.normal] : [prior.buffer.normal, prior.buffer.active];
        for (const buffer of buffers) {
          let end = buffer.length;
          while (end > 0 && !buffer.getLine(end - 1)?.translateToString(true)) end--;
          let chunk = '';
          for (let line = 0; line < end; line++) {
            chunk += (buffer.getLine(line)?.translateToString(true) ?? '') + '\r\n';
            if (chunk.length >= 16 * 1024) { await writeParsed(prefix, chunk, signal); chunk = ''; }
          }
          if (chunk) await writeParsed(prefix, chunk, signal);
        }
      } finally { prior.dispose(); }
    }
    return { term: prefix, serializer, historyArchiveIds: [...new Set([...ids, ...included])].filter(id => included.has(id) && !deferred.has(id)) };
  } catch (error) { prefix.dispose(); throw error; }
}

async function joinHistory(prefix: Awaited<ReturnType<typeof stageAncestors>>, liveData: string, cols: number, rows: number, signal?: AbortSignal): Promise<string> {
  prefix.term.resize(cols, rows);
  await writeParsed(prefix.term, '\r\n--- Current terminal session ---' + '\r\n'.repeat(rows) + '\x1b[H' + liveData, signal);
  return prefix.serializer.serialize();
}

async function restoreAncestorsOnly(sessionId: string, term: Terminal, ids: readonly string[], scrollback: number, suppressInput: (value: boolean) => void, signal?: AbortSignal): Promise<boolean> {
  if (displayedAncestors.has(term)) return false;
  const checkOwner = historyOwner(sessionId, signal);
  let epoch = freezeTerminalIO(sessionId, term, true);
  attachTerminalSink(sessionId, term, epoch);
  const prefix = await stageAncestors(ids, term.cols, term.rows, scrollback, signal);
  let liveSerializer: import('@xterm/addon-serialize').SerializeAddon | undefined;
  try {
    checkOwner();
    if (!terminalIOEpochIsCurrent(sessionId, epoch)) throw abortError();
    epoch = freezeTerminalIO(sessionId, term);
    await writeParsed(term, '', signal);
    checkOwner();
    const { SerializeAddon } = await import('@xterm/addon-serialize');
    liveSerializer = new SerializeAddon(); term.loadAddon(liveSerializer);
    const data = await joinHistory(prefix, liveSerializer.serialize(), term.cols, term.rows, signal);
    checkOwner();
    if (!terminalIOEpochIsCurrent(sessionId, epoch)) throw abortError();
    const viewport = captureTerminalViewport(term);
    suppressInput(true);
    await writeParsed(term, '\x1bc' + data, signal);
    checkOwner();
    restoreTerminalViewport(term, viewport);
    displayedAncestors.set(term, prefix.historyArchiveIds);
    return true;
  } finally {
    liveSerializer?.dispose(); prefix.term.dispose(); suppressInput(false);
    if (terminalIOEpochIsCurrent(sessionId, epoch)) attachTerminalSink(sessionId, term, epoch);
  }
}
function savedScreenRows(buffer: IBuffer, cols: number): string {
  const cell = buffer.getNullCell();
  const style = (cell: IBufferCell): string => {
    const sgr = [0];
    if (cell.isBold()) sgr.push(1);
    if (cell.isDim()) sgr.push(2);
    if (cell.isItalic()) sgr.push(3);
    if (cell.isUnderline()) sgr.push(4);
    if (cell.isBlink()) sgr.push(5);
    if (cell.isInverse()) sgr.push(7);
    if (cell.isInvisible()) sgr.push(8);
    if (cell.isStrikethrough()) sgr.push(9);
    if (cell.isOverline()) sgr.push(53);
    const color = (code: number, value: number, rgb: boolean, palette: boolean) => {
      if (rgb) sgr.push(code, 2, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
      else if (palette) sgr.push(code, 5, value);
    };
    color(38, cell.getFgColor(), cell.isFgRGB(), cell.isFgPalette());
    color(48, cell.getBgColor(), cell.isBgRGB(), cell.isBgPalette());
    return '\x1b[' + sgr.join(';') + 'm';
  };
  const rows: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    let end = Math.min(cols, line.length);
    while (end > 0) {
      line.getCell(end - 1, cell);
      if (cell.getChars() || !cell.isAttributeDefault() || cell.getWidth() === 0) break;
      end--;
    }
    let row = '', previousStyle = '';
    for (let x = 0; x < end; x++) {
      line.getCell(x, cell);
      if (cell.getWidth() === 0) continue;
      const nextStyle = style(cell);
      if (nextStyle !== previousStyle) { row += nextStyle; previousStyle = nextStyle; }
      row += cell.getChars() || ' ';
    }
    rows.push(row);
  }
  while (rows.length && !rows.at(-1)) rows.pop();
  return rows.map(row => row + '\x1b[0m\r\n').join('');
}

function watchAlternateExit(stage: Terminal, capture: (screen: string) => void): { dispose(): void } {
  return stage.parser.registerCsiHandler({ prefix: '?', final: 'l' }, params => {
    if (stage.buffer.active.type === 'alternate'
      && params.some(param => param === 47 || param === 1047 || param === 1049)) {
      const screen = savedScreenRows(stage.buffer.alternate, stage.cols);
      if (screen) capture(screen);
    }
    return false;
  });
}

async function prepareReadOnlyHistory(stage: Terminal, serializer: import('@xterm/addon-serialize').SerializeAddon, lastAlternateScreen: string, signal?: AbortSignal): Promise<void> {
  let reading = serializer.serialize({ excludeModes: true, excludeAltBuffer: true });
  const screen = stage.buffer.active.type === 'alternate'
    ? savedScreenRows(stage.buffer.alternate, stage.cols) : lastAlternateScreen;
  if (screen) {
    reading += '\x1b[0m\x1b[' + stage.rows + ';1H\r\n--- Last saved screen ---\r\n' + screen;
  }
  await writeParsed(stage, '\x1bc' + reading, signal);
}

export async function restoreTerminalHistory(
  sessionId: string, term: Terminal, scrollback: number, suppressInput: (value: boolean) => void,
  signal?: AbortSignal, initiallyDetached = false, options?: { readOnly?: boolean },
): Promise<boolean> {
  const archiveId = archives.get(sessionId);
  const ancestorIds = retainedTerminalAncestors(sessionId).filter(id => id !== archiveId);
  if (!archiveId) return ancestorIds.length ? restoreAncestorsOnly(sessionId, term, ancestorIds, scrollback, suppressInput, signal) : false;
  check(signal);
  let epoch: number | undefined;
  let stage: Terminal | undefined;
  let captureAlternateExit: { dispose(): void } | undefined;
  let lastAlternateScreen = '';
  let prefix: Awaited<ReturnType<typeof stageAncestors>> | undefined;
  const checkGeneration = historyOwner(sessionId, signal);
  const checkOwner = (checkAbort = true) => {
    checkGeneration(checkAbort);
    if (epoch !== undefined && !terminalIOEpochIsCurrent(sessionId, epoch)) throw abortError();
  };
  try {
    if (initiallyDetached) {
      epoch = freezeTerminalIO(sessionId, term, true);
      attachTerminalSink(sessionId, term, epoch);
      await writeParsed(term, '', signal);
      checkOwner();
    }
    const checkpoint = await window.spalestudio.terminalArchiveRestore(archiveId);
    checkOwner();
    const missingAncestors = ancestorIds.filter(id => !checkpoint.historyArchiveIds?.includes(id));
    if (missingAncestors.length) prefix = await stageAncestors(missingAncestors, term.cols, term.rows, scrollback, signal);
    checkOwner();
    const [{ Terminal }, { SerializeAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-serialize')]);
    checkOwner();
    stage = new Terminal({ cols: checkpoint.cols, rows: checkpoint.rows, scrollback, allowProposedApi: true });
    const serializer = new SerializeAddon(); stage.loadAddon(serializer);
    if (options?.readOnly) {
      captureAlternateExit = watchAlternateExit(stage, screen => { lastAlternateScreen = screen; });
    }
    await writeParsed(stage, checkpoint.data, signal);
    const first = await window.spalestudio.terminalArchiveFlush(archiveId);
    let cursor = await replayThrough(archiveId, checkpoint.cursor, checkpoint.seq, first, stage, signal);
    checkOwner();
    epoch = freezeTerminalIO(sessionId, term);
    await writeParsed(term, '', signal);
    checkOwner();
    const applied = appliedTerminalPosition(sessionId);
    const parsed = applied?.archiveId === archiveId && applied.seq > checkpoint.seq ? applied : checkpoint;
    const last = await window.spalestudio.terminalArchiveFlush(archiveId);
    cursor = await replayThrough(archiveId, cursor, first.durableSeq!, last, stage, signal);
    checkOwner();
    if (!options?.readOnly) await replayThrough(archiveId, parsed.cursor, parsed.seq, last, term, signal, position => {
      checkOwner(false);
      coverTerminalArchive(sessionId, position);
    }, checkOwner);
    checkOwner();
    const seq = last.durableSeq;
    if (seq === null) throw new Error('Terminal history is not durable');
    captureAlternateExit?.dispose(); captureAlternateExit = undefined;
    if (options?.readOnly && stage.buffer.active.type === 'normal' && !lastAlternateScreen && checkpoint.seq > 1) {
      const probe = new Terminal({ cols: checkpoint.cols, rows: checkpoint.rows, scrollback: 0, allowProposedApi: true });
      const capture = watchAlternateExit(probe, screen => { lastAlternateScreen = screen; });
      try {
        await replayThrough(archiveId, 0, 0, { ...last, durableSeq: checkpoint.seq, writtenBytes: checkpoint.cursor }, probe, signal, undefined, checkOwner);
        checkOwner();
      } finally { capture.dispose(); probe.dispose(); }
    }
    if (options?.readOnly) await prepareReadOnlyHistory(stage, serializer, lastAlternateScreen, signal);
    checkOwner();
    stage.resize(term.cols, term.rows);
    const viewport = captureTerminalViewport(term);
    suppressInput(true);
    term.options.scrollback = scrollback;
    const replacement = prefix ? await joinHistory(prefix, serializer.serialize(), term.cols, term.rows, signal) : serializer.serialize();
    checkOwner();
    await writeParsed(term, '\x1bc' + replacement, signal);
    checkOwner();
    restoreTerminalViewport(term, viewport);
    coverTerminalArchive(sessionId, { archiveId, seq, cursor });
    suppressInput(false);
    attachTerminalSink(sessionId, term, epoch);
    await writeParsed(term, '', signal);
    checkOwner();
    const includedIds = new Set([...(checkpoint.historyArchiveIds ?? []), ...(prefix?.historyArchiveIds ?? [])]);
    if (includedIds.size) displayedAncestors.set(term, [...new Set([...ancestorIds, ...includedIds])].filter(id => includedIds.has(id)));
    if (!options?.readOnly && archives.get(sessionId) === archiveId) archives.delete(sessionId);
    return true;
  } finally {
    suppressInput(false);
    if (epoch !== undefined && terminalIOEpochIsCurrent(sessionId, epoch)) attachTerminalSink(sessionId, term, epoch);
    captureAlternateExit?.dispose();
    stage?.dispose(); prefix?.term.dispose();
  }
}
