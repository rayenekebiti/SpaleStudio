import { create } from 'zustand';
import type { Terminal } from '@xterm/xterm';

export const PREFERRED_AGENT_KEY = 'spale.preferred-agent';
export const COPY_LINES_KEY = 'spale.terminal.copy-lines';

export const DEFAULT_PREFERRED_AGENT = 'claude';
export const DEFAULT_COPY_LINES = 200;
export const COPY_LINE_CHOICES: Array<{ lines: number; label: string }> = [
  { lines: 100, label: 'Last 100 lines' },
  { lines: 200, label: 'Last 200 lines' },
  { lines: 500, label: 'Last 500 lines' },
  { lines: 1000, label: 'Last 1000 lines' },
  { lines: 0, label: 'All output' },
];

function readString(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function readLines(): number {
  const raw = readString(COPY_LINES_KEY, '');
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_COPY_LINES;
  return COPY_LINE_CHOICES.some((c) => c.lines === n) ? n : DEFAULT_COPY_LINES;
}

function write(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { }
}

interface MenuPrefs {
  preferredAgent: string;
  copyLines: number;
  setPreferredAgent: (id: string) => void;
  setCopyLines: (n: number) => void;
}

export const useMenuPrefs = create<MenuPrefs>((set) => ({
  preferredAgent: readString(PREFERRED_AGENT_KEY, DEFAULT_PREFERRED_AGENT),
  copyLines: readLines(),
  setPreferredAgent: (id) => {
    write(PREFERRED_AGENT_KEY, id);
    set({ preferredAgent: id });
  },
  setCopyLines: (n) => {
    write(COPY_LINES_KEY, String(n));
    set({ copyLines: n });
  },
}));

export function copyLinesBadge(n: number): string {
  return n === 0 ? 'All' : String(n);
}

export function bufferLines(term: Terminal, lines = 0): string[] {
  const buf = term.buffer.active;
  const rows: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    rows.push(buf.getLine(i)?.translateToString(true) ?? '');
  }
  while (rows.length && rows[rows.length - 1].trim() === '') rows.pop();
  return lines > 0 ? rows.slice(-lines) : rows;
}

export function copyBufferLines(term: Terminal, lines: number): number {
  const rows = bufferLines(term, lines);
  window.spalestudio.clipboardWriteText(rows.join('\n'));
  return rows.length;
}
