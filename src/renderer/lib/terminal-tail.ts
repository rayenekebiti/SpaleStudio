import type { IBufferCell, IBufferLine, IMarker, Terminal } from '@xterm/xterm';


const HIDE_FROM = 8;
const SETTLE_MS = 2500;
const RETRY_MS = 500;

interface Tail {
  hidden: number;
  marker?: IMarker;
  blank: number;
  blankAt: number;
  timer?: ReturnType<typeof setTimeout>;
  rows: number;
  grown: number;
  trimmed: number;
  cleared: boolean;
  sgr: boolean;
  pixels: boolean;
  held: boolean;
  self: boolean;
  queued: boolean;
  frame: number;
  disposed: boolean;
}

const tails = new WeakMap<Terminal, Tail>();
let probe: IBufferCell | undefined;

const BAR_STEP = 4;

function drawn(line: IBufferLine | undefined, cols: number): boolean {
  if (!line) return false;
  if (line.translateToString(true).trim().length > 0) return true;
  const coloured = (x: number) => {
    probe = line.getCell(x, probe);
    return !!probe && (!probe.isBgDefault() || !!probe.isInverse());
  };
  for (let x = 0; x < cols; x += BAR_STEP) if (coloured(x)) return true;
  return coloured(cols - 1);
}

function blankRows(term: Terminal): number {
  const buffer = term.buffer.active;
  const last = term.rows - 1;
  let row = last;
  while (row > buffer.cursorY && !drawn(buffer.getLine(buffer.baseY + row), term.cols)) row--;
  return last - row;
}

function blankTail(term: Terminal, tail: Tail): number {
  const rows = blankRows(term);
  if (rows === 0) tail.cleared = false;
  const mouse = term.modes.mouseTrackingMode !== 'none';
  return tail.cleared || (mouse && (!tail.sgr || tail.pixels)) ? 0 : rows;
}

function tailLine(term: Terminal, tail: Tail | undefined): number {
  const buffer = term.buffer.active;
  if (!tail || tail.hidden === 0 || buffer.type !== 'normal') return buffer.baseY;
  const marker = tail.marker;
  const kept = marker && !marker.isDisposed && marker.line >= 0 ? marker.line : buffer.baseY - tail.hidden;
  return Math.max(0, Math.min(buffer.baseY, kept));
}

function trim(term: Terminal, tail: Tail): void {
  tail.trimmed = tail.hidden;
  const area = term.element?.querySelector<HTMLElement>('.xterm-scroll-area');
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!area || !screen) return;
  const rowHeight = term.rows > 0 ? screen.getBoundingClientRect().height / term.rows : 0;
  const cut = Math.floor(tail.hidden * rowHeight);
  const value = cut > 0 ? `-${cut}px` : '';
  if (area.style.marginTop !== value) area.style.marginTop = value;
}

function place(term: Terminal, tail: Tail, hidden: number, scroll: boolean): void {
  const buffer = term.buffer.active;
  const rows = Math.max(0, Math.min(hidden, buffer.baseY));
  const line = buffer.baseY - rows;
  const marker = tail.marker;
  if (tail.hidden !== rows || (rows > 0 && (!marker || marker.isDisposed || marker.line !== line))) {
    marker?.dispose();
    tail.marker = rows > 0 ? term.registerMarker(line - buffer.baseY - buffer.cursorY) : undefined;
    tail.hidden = rows;
  }
  if (rows < tail.trimmed) trim(term, tail);
  if (scroll && buffer.viewportY !== line) {
    tail.self = true;
    try { term.scrollToLine(line); } finally { tail.self = false; }
  }
  if (rows !== tail.trimmed) trim(term, tail);
}

function settle(term: Terminal, tail: Tail, arrive = false): void {
  if (tail.disposed) return;
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return;
  const now = Date.now();
  const blank = Math.min(blankTail(term, tail), buffer.baseY);
  if (blank !== tail.blank) { tail.blank = blank; tail.blankAt = now; }
  const reading = !arrive && buffer.viewportY < tailLine(term, tail);
  let hidden = Math.min(tail.hidden + tail.grown, blank);
  tail.grown = 0;
  const grew = hidden < tail.hidden;
  const idle = !tail.held && !term.hasSelection();
  if (!reading && blank - hidden >= HIDE_FROM && (arrive || (idle && now - tail.blankAt >= SETTLE_MS))) hidden = blank;
  place(term, tail, hidden, !reading && (arrive || grew || !tail.held));
  if (tail.timer) { clearTimeout(tail.timer); tail.timer = undefined; }
  if (!reading && tail.blank - tail.hidden >= HIDE_FROM) {
    const wait = tail.blankAt + SETTLE_MS - now;
    tail.timer = setTimeout(() => { tail.timer = undefined; settle(term, tail); }, wait > 0 ? wait : RETRY_MS);
  }
}

const SGR_MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;

export function tailMouseReport(term: Terminal, data: string): string | null {
  const buffer = term.buffer.active;
  const above = buffer.type === 'normal' ? buffer.baseY - buffer.viewportY : 0;
  if (above <= 0 || data.length > 32 || data.charCodeAt(0) !== 27) return data;
  const report = SGR_MOUSE.exec(data);
  if (!report) return data;
  const row = Number(report[3]) - above;
  return row >= 1 ? `\x1b[<${report[1]};${report[2]};${row}${report[4]}` : null;
}

export function terminalAtTail(term: Terminal): boolean {
  return term.buffer.active.viewportY >= tailLine(term, tails.get(term));
}

export function showTerminalTail(term: Terminal): void {
  const tail = tails.get(term);
  if (!tail || tail.disposed || term.buffer.active.type !== 'normal') { term.scrollToBottom(); return; }
  settle(term, tail, true);
}

export function followTerminalTail(term: Terminal, host: HTMLElement): () => void {
  const tail: Tail = {
    hidden: 0, blank: 0, blankAt: Date.now(), rows: term.rows, grown: 0, trimmed: 0, cleared: false,
    sgr: false, pixels: false, held: false,
    self: false, queued: false, frame: 0, disposed: false,
  };
  tails.set(term, tail);
  const view = host.ownerDocument.defaultView ?? window;
  const soon = () => {
    if (tail.queued || tail.disposed) return;
    tail.queued = true;
    queueMicrotask(() => { tail.queued = false; settle(term, tail); });
  };
  const nextFrame = () => {
    if (tail.frame || tail.disposed) return;
    tail.frame = view.requestAnimationFrame(() => { tail.frame = 0; settle(term, tail); });
  };
  const mouseModes = (on: boolean) => (params: (number | number[])[]) => {
    if (params.includes(1006)) tail.sgr = on;
    if (params.includes(1016)) tail.pixels = on;
    return false;
  };
  const onPress = () => { tail.held = true; };
  const onRelease = () => { if (tail.held) { tail.held = false; nextFrame(); } };
  const listeners = [
    term.onWriteParsed(() => settle(term, tail)),
    term.onScroll(() => { if (!tail.self) soon(); }),
    term.onResize(({ rows }) => {
      if (rows > tail.rows && term.buffer.active.type === 'normal') tail.grown += rows - tail.rows;
      tail.rows = rows;
      tail.trimmed = -1;
      soon();
    }),
    term.buffer.onBufferChange(soon),
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (term.buffer.active.type === 'normal' && (params[0] === 2 || params[0] === 3)) tail.cleared = true;
      return false;
    }),
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, mouseModes(true)),
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, mouseModes(false)),
    term.parser.registerEscHandler({ final: 'c' }, () => { tail.sgr = false; tail.pixels = false; return false; }),
  ];
  host.addEventListener('scroll', nextFrame, true);
  host.addEventListener('pointerdown', onPress, true);
  view.addEventListener('pointerup', onRelease, true);
  view.addEventListener('pointercancel', onRelease, true);
  return () => {
    tail.disposed = true;
    if (tail.timer) clearTimeout(tail.timer);
    if (tail.frame) view.cancelAnimationFrame(tail.frame);
    for (const listener of listeners) listener.dispose();
    tail.marker?.dispose();
    tail.hidden = 0;
    trim(term, tail);
    host.removeEventListener('scroll', nextFrame, true);
    host.removeEventListener('pointerdown', onPress, true);
    view.removeEventListener('pointerup', onRelease, true);
    view.removeEventListener('pointercancel', onRelease, true);
    if (tails.get(term) === tail) tails.delete(term);
  };
}
