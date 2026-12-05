import type { IBuffer, IBufferCell, IBufferLine, IDisposable, IMarker, Terminal } from '@xterm/xterm';
import { plainTerminalText, type GuiArchiveRecord } from './agent-session-gui-model';
import { ANSI_RGB } from './terminal-palette';


export const Ink = { bold: 1, dim: 2, italic: 4, underline: 8 } as const;

export interface StyledRun {
  t: string;
  f?: number;
  b?: number;
  m?: number;
}

export interface ReplayedMessage {
  key: number;
  kind: 'input' | 'output';
  text: string;
  lines?: StyledRun[][];
  cols: number;
  screen: boolean;
  truncated?: boolean;
}

const runText = (runs: StyledRun[]): string => runs.map(run => run.t).join('');
const sameInk = (a: StyledRun, b: StyledRun): boolean => a.f === b.f && a.b === b.b && a.m === b.m;

function readRuns(line: IBufferLine, cell: IBufferCell): StyledRun[] {
  const runs: StyledRun[] = [];
  for (let column = 0; column < line.length; column += 1) {
    if (!line.getCell(column, cell)) continue;
    if (cell.getWidth() === 0) continue;
    const text = cell.getChars() || ' ';
    const inverse = !!cell.isInverse();
    const foreground = cell.isFgDefault() ? undefined : cell.isFgRGB() ? ANSI_RGB + cell.getFgColor() : cell.getFgColor();
    const background = cell.isBgDefault() ? undefined : cell.isBgRGB() ? ANSI_RGB + cell.getBgColor() : cell.getBgColor();
    const run: StyledRun = { t: text };
    const f = inverse ? background : foreground;
    const b = inverse ? foreground : background;
    if (f !== undefined) run.f = f;
    if (b !== undefined) run.b = b;
    const ink = (cell.isBold() ? Ink.bold : 0) | (cell.isDim() ? Ink.dim : 0)
      | (cell.isItalic() ? Ink.italic : 0) | (cell.isUnderline() ? Ink.underline : 0);
    if (ink) run.m = ink;
    const last = runs[runs.length - 1];
    if (last && sameInk(last, run)) last.t += text; else runs.push(run);
  }
  return runs;
}

function trimRuns(runs: StyledRun[]): StyledRun[] {
  const kept = [...runs];
  while (kept.length) {
    const last = kept[kept.length - 1];
    if (last.b !== undefined || last.t.trim()) break;
    kept.pop();
  }
  const last = kept[kept.length - 1];
  if (last && last.b === undefined) last.t = last.t.replace(/\s+$/, '');
  return kept.filter(run => run.t);
}

const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 30;
const REPLAY_SCROLLBACK = 4000;
export const REPLAY_CLOSED_BYTES = 128 * 1024;
export const REPLAY_MESSAGE_LIMIT = 200;
const RULE = /[─━═╌┄┈╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝▀▄█]{6,}/;
const FRAMED = /^\s*[│┃║].*[│┃║]\s*$/;
const COLUMNED = /\S {3,}\S/;
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/g;

export function lineColumns(line: string): number {
  const wide = line.match(WIDE)?.length ?? 0;
  return line.length + wide;
}

function trimEdges(lines: StyledRun[][]): StyledRun[][] {
  const blank = (line: StyledRun[]) => !runText(line).trim();
  let start = 0;
  let end = lines.length;
  while (start < end && blank(lines[start])) start += 1;
  while (end > start && blank(lines[end - 1])) end -= 1;
  const kept: StyledRun[][] = [];
  let blanks = 0;
  for (const line of lines.slice(start, end)) {
    if (blank(line)) { blanks += 1; if (blanks > 1) continue; } else blanks = 0;
    kept.push(line);
  }
  return kept;
}

function screenLines(buffer: IBuffer, cell: IBufferCell): StyledRun[][] {
  const lines: StyledRun[][] = [];
  for (let row = 0; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    lines.push(line ? trimRuns(readRuns(line, cell)) : []);
  }
  return trimEdges(lines);
}

function flowLines(buffer: IBuffer, mark: number, cell: IBufferCell): StyledRun[][] {
  const lines: StyledRun[][] = [];
  for (let row = Math.max(0, Math.min(mark, buffer.length)); row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    if (line.isWrapped && lines.length) lines[lines.length - 1].push(...readRuns(line, cell));
    else lines.push(readRuns(line, cell));
  }
  return trimEdges(lines.map(trimRuns));
}

function looksDrawn(lines: string[]): boolean {
  let framed = 0;
  let columned = 0;
  for (const line of lines) {
    if (RULE.test(line)) return true;
    if (FRAMED.test(line)) framed += 1;
    const gap = /\S {3,}\S/.exec(line);
    if (COLUMNED.test(line) && gap && gap.index > 24) columned += 1;
    if (framed >= 3 || columned >= 3) return true;
  }
  return false;
}

function widest(lines: string[]): number {
  let cols = 0;
  for (const line of lines) cols = Math.max(cols, lineColumns(line));
  return cols;
}

function writeParsed(term: Terminal, data: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { resolve(false); return; }
    let settled = false;
    const finish = (parsed: boolean, error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(parsed);
    };
    const abort = () => finish(false);
    const timer = setTimeout(() => finish(false, new Error('The terminal parser did not acknowledge the saved output')), 15_000);
    signal.addEventListener('abort', abort, { once: true });
    try { term.write(data, () => finish(true)); } catch (error) { finish(false, error); }
  });
}

interface OpenGroup {
  key: number;
  index: number;
  marker?: IMarker;
  normalStart: number;
  retained: StyledRun[][];
  lastNormal: StyledRun[][];
  prefix: StyledRun[][];
  truncated?: boolean;
}

function lineIdentity(runs: StyledRun[]): string {
  const merged: StyledRun[] = [];
  for (const run of trimRuns(runs.map(run => ({ ...run })))) {
    const last = merged[merged.length - 1];
    if (last && sameInk(last, run)) last.t += run.t;
    else merged.push({ t: run.t, ...(run.f !== undefined ? { f: run.f } : {}),
      ...(run.b !== undefined ? { b: run.b } : {}), ...(run.m ? { m: run.m } : {}) });
  }
  return JSON.stringify(merged);
}

export class ArchiveReplay {
  private term: Terminal | undefined;
  private messages: ReplayedMessage[] = [];
  private open: OpenGroup | null = null;
  private firstSeq = 0;
  private lastSeq = 0;
  private cols = DEFAULT_COLS;
  private rows = DEFAULT_ROWS;
  private pending = '';
  private generation = 0;
  private continuationKey = -1;
  private parserHooks: IDisposable[] = [];
  private writes = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();

  dispose(): void { this.generation += 1; this.reset(); }

  private reset(): void {
    this.writes.abort();
    for (const hook of this.parserHooks) hook.dispose();
    this.parserHooks = [];
    this.continuationKey = -1;
    this.open?.marker?.dispose();
    this.term?.dispose();
    this.term = undefined;
    this.writes = new AbortController();
    this.messages = []; this.open = null; this.firstSeq = 0; this.lastSeq = 0; this.pending = '';
    this.cols = DEFAULT_COLS; this.rows = DEFAULT_ROWS;
  }

  private extends(records: GuiArchiveRecord[]): boolean {
    return !!this.term && !!this.lastSeq && !!records.length
      && records[0].seq === this.firstSeq && records[records.length - 1].seq >= this.lastSeq;
  }

  apply(records: GuiArchiveRecord[], cancelled: () => boolean): Promise<ReplayedMessage[]> {
    return this.enqueue(records, cancelled, false);
  }

  append(records: GuiArchiveRecord[], cancelled: () => boolean): Promise<ReplayedMessage[]> {
    return this.enqueue(records, cancelled, true);
  }

  private async enqueue(records: GuiArchiveRecord[], cancelled: () => boolean, append: boolean): Promise<ReplayedMessage[]> {
    const generation = this.generation;
    const stopped = () => cancelled() || generation !== this.generation;
    const parse = async () => {
      if (stopped()) return [];
      try {
        const messages = await this.parse(records, stopped, append);
        if (stopped()) return [];
        if (append) { this.boundClosedMessages(); return this.messages; }
        return messages;
      }
      catch (error) {
        if (generation === this.generation) this.reset();
        if (stopped()) return [];
        throw error;
      } finally {
        if (cancelled() && generation === this.generation) this.reset();
      }
    };
    const run = this.queue.then(parse, parse);
    this.queue = run.catch(() => {});
    return run;
  }

  private async parse(records: GuiArchiveRecord[], stopped: () => boolean, append: boolean): Promise<ReplayedMessage[]> {
    if (!records.length) { if (!append) this.reset(); return this.messages; }
    const incremental = append ? !!this.term : this.extends(records);
    if (!incremental) {
      this.reset();
      this.firstSeq = records[0].seq;
      const size = records.find(record => record.cols && record.rows);
      this.cols = Math.min(400, Math.max(20, size?.cols ?? DEFAULT_COLS));
      this.rows = Math.min(200, Math.max(4, size?.rows ?? DEFAULT_ROWS));
      const { Terminal } = await import('@xterm/xterm');
      if (stopped()) return [];
      this.term = new Terminal({ cols: this.cols, rows: this.rows, scrollback: REPLAY_SCROLLBACK, allowProposedApi: true });
      this.watchScreenTransitions(this.term);
    }
    const term = this.term!;
    for (const record of records) {
      if (record.seq <= this.lastSeq && incremental) continue;
      if (stopped() || this.term !== term) return [];
      const value = record.data ?? record.text ?? '';
      if (record.kind === 'output') {
        if (!this.open) this.openGroup(record.seq);
        this.pending += value;
        if (this.pending.length >= 64 * 1024 && !await this.flush(term, stopped)) return [];
      } else if (record.kind === 'input') {
        const text = plainTerminalText(value).trim();
        if (text) {
          if (!await this.closeGroup(stopped)) return [];
          this.messages.push({ key: record.seq, kind: 'input', text, cols: lineColumns(text), screen: false });
        }
      } else if (record.kind === 'resize' || record.kind === 'start') {
        if (record.cols && record.rows) {
          const cols = Math.min(400, Math.max(20, record.cols));
          const rows = Math.min(200, Math.max(4, record.rows));
          if (cols !== this.cols || rows !== this.rows) {
            if (!await this.readOpenGroup(stopped)) return [];
            if (stopped() || this.term !== term) return [];
            this.cols = cols; this.rows = rows;
            term.resize(cols, rows);
            this.captureGroup(term);
          }
        }
      }
      if (stopped() || this.term !== term) return [];
      this.lastSeq = record.seq;
    }
    if (!await this.readOpenGroup(stopped)) return [];
    return this.messages;
  }

  private watchScreenTransitions(term: Terminal): void {
    this.parserHooks.push(term.parser.registerCsiHandler({ final: 'J' }, params => {
      if (this.term === term && term.buffer.active.type === 'alternate' && params[0] === 2) {
        this.captureGroup(term);
      }
      return false;
    }));
    this.parserHooks.push(term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, params => {
      if (this.term === term && term.buffer.active.type === 'alternate'
        && params.some(mode => mode === 47 || mode === 1047 || mode === 1049)) {
        this.captureGroup(term);
        this.finishGroup();
        this.openGroup(this.continuationKey--);
      }
      return false;
    }));
  }

  private boundClosedMessages(): void {
    const openIndex = this.open?.index ?? -1;
    let bytes = 0;
    let count = openIndex >= 0 ? 1 : 0;
    let keepFrom = this.messages.length;
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      if (index === openIndex) { keepFrom = index; continue; }
      const size = JSON.stringify(this.messages[index]).length * 2;
      if (count >= REPLAY_MESSAGE_LIMIT || bytes + size > REPLAY_CLOSED_BYTES) break;
      bytes += size; count += 1; keepFrom = index;
    }
    if (keepFrom > 0) {
      this.messages = this.messages.slice(keepFrom);
      if (this.open) this.open.index -= keepFrom;
    }
  }

  private openGroup(seq: number): void {
    const term = this.term!;
    const normal = term.buffer.normal;
    this.open = {
      key: seq, index: this.messages.length, normalStart: normal.baseY + normal.cursorY,
      marker: term.buffer.active.type === 'normal' ? term.registerMarker(0) : undefined,
      retained: [], lastNormal: [], prefix: [],
    };
    this.messages.push({ key: seq, kind: 'output', text: '', cols: this.cols, screen: false });
  }

  private captureGroup(term: Terminal): void {
    const group = this.open;
    if (!group || this.term !== term) return;
    const active = term.buffer.active;
    const alternate = active.type === 'alternate';
    const cell = active.getNullCell();
    let lines: StyledRun[][];
    if (alternate) {
      lines = screenLines(active, cell);
      if (!lines.length && this.messages[group.index]?.screen && this.messages[group.index].text.trim()) return;
    } else {
      const normal = term.buffer.normal;
      if (group.marker?.isDisposed) {
        if (!looksDrawn(group.lastNormal.map(runText))) group.retained.push(...group.lastNormal);
        let start = 0;
        while (start < group.prefix.length && start < normal.length) {
          const row = normal.getLine(start);
          const runs = row ? trimRuns(readRuns(row, cell)) : [];
          if (lineIdentity(runs) !== lineIdentity(group.prefix[start])) break;
          start += 1;
        }
        group.normalStart = start;
        group.marker = undefined;
      }
      if (!group.marker) {
        const start = Math.max(0, Math.min(group.normalStart, normal.length - 1));
        group.marker = term.registerMarker(start - normal.baseY - normal.cursorY);
      }
      const mark = group.marker?.line ?? group.normalStart;
      group.lastNormal = flowLines(normal, mark, cell);
      if (group.lastNormal.length > REPLAY_SCROLLBACK) {
        group.lastNormal = group.lastNormal.slice(-REPLAY_SCROLLBACK);
        group.truncated = true;
      }
      const retainedRows = Math.max(0, REPLAY_SCROLLBACK - group.lastNormal.length);
      if (group.retained.length > retainedRows) {
        group.retained = retainedRows ? group.retained.slice(-retainedRows) : [];
        group.truncated = true;
      }
      let retainedBytes = 0;
      let keepRetained = group.retained.length;
      for (let row = group.retained.length - 1; row >= 0; row -= 1) {
        const bytes = JSON.stringify(group.retained[row]).length * 2;
        if (retainedBytes + bytes > REPLAY_CLOSED_BYTES) break;
        retainedBytes += bytes;
        keepRetained = row;
      }
      if (keepRetained > 0) {
        group.retained = group.retained.slice(keepRetained);
        group.truncated = true;
      }
      group.prefix = [];
      for (let row = 0; row < mark; row += 1) {
        const line = normal.getLine(row);
        group.prefix.push(line ? trimRuns(readRuns(line, cell)) : []);
      }
      lines = trimEdges([...group.retained, ...group.lastNormal]);
    }
    const texts = lines.map(runText);
    this.messages[group.index] = {
      key: group.key, kind: 'output', text: texts.join('\n'), lines,
      cols: Math.max(20, Math.min(this.cols, widest(texts))), screen: alternate || looksDrawn(texts),
      ...(group.truncated ? { truncated: true } : {}),
    };
  }

  private async flush(term: Terminal, stopped: () => boolean): Promise<boolean> {
    if (stopped() || this.term !== term) return false;
    if (this.pending) {
      this.captureGroup(term);
      const pending = this.pending;
      this.pending = '';
      if (!await writeParsed(term, pending, this.writes.signal)) return false;
    }
    return !stopped() && this.term === term;
  }

  private async readOpenGroup(stopped: () => boolean): Promise<boolean> {
    const term = this.term;
    if (!term || !this.open) return !stopped();
    if (!await this.flush(term, stopped)) return false;
    this.captureGroup(term);
    return true;
  }

  private async closeGroup(stopped: () => boolean): Promise<boolean> {
    if (!await this.readOpenGroup(stopped)) return false;
    this.finishGroup();
    return true;
  }

  private finishGroup(): void {
    const group = this.open;
    if (group) {
      if (!this.messages[group.index].text.trim()) this.messages.splice(group.index, 1);
      group.marker?.dispose();
    }
    this.open = null;
  }
}

function substantiveLines(message: ReplayedMessage): string[] {
  const lines = message.lines ?? message.text.split('\n').map(t => [{ t }]);
  return lines.filter(line => runText(line).trim()).map(lineIdentity);
}

export function withoutRepeats(messages: ReplayedMessage[]): ReplayedMessage[] {
  const visible = messages.filter(message => message.text.trim());
  const outputs = visible.map((message, index) => message.kind === 'output' ? index : -1).filter(index => index >= 0);
  const dropped = new Set<number>();
  for (let position = 0; position < outputs.length - 1; position += 1) {
    const index = outputs[position];
    const next = outputs[position + 1];
    if (!visible[index].screen || !visible[next].screen) continue;
    const earlier = substantiveLines(visible[index]);
    const later = substantiveLines(visible[next]);
    let matched = 0;
    for (const line of later) {
      if (line === earlier[matched]) matched += 1;
      if (matched === earlier.length) break;
    }
    if (earlier.length && matched === earlier.length) dropped.add(index);
  }
  return visible.filter((_, index) => !dropped.has(index));
}
