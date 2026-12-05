import { lineColumns } from './transcript-replay';

export interface TranscriptSegment {
  id: string;
  kind: 'text' | 'code' | 'screen';
  text: string;
  lines: number;
  cols: number;
  from: number;
  to: number;
  language?: string;
}

export const FOLD_CODE_LINES = 14;
const MIN_CODE_RUN = 8;
const FENCE = /^\s{0,3}(?:```|~~~)\s*([A-Za-z0-9_+#.-]{0,24})\s*$/;
const MARKED = /^\s*(?:@@ |[+-]{1,3}[ \t]|\d+[ \t]*[|│┃]|[│|][ \t]*[+-][ \t])/;
const SYNTAX = /(?:[{};]\s*$|=>|::|\b(?:const|let|var|function|class|def|import|export|return|if|else|for|while|fn|pub|impl|async|await|public|private|static|struct|enum|interface|type|package|using|include)\b)/;

const blank = (line: string): boolean => !line.trim();
const codey = (line: string): boolean => !blank(line) && (MARKED.test(line) || (/^\s{2,}\S/.test(line) && SYNTAX.test(line)) || SYNTAX.test(line));

function widest(lines: string[]): number {
  let cols = 20;
  for (const line of lines) cols = Math.max(cols, lineColumns(line));
  return cols;
}

function segment(id: string, kind: TranscriptSegment['kind'], lines: string[], from: number, to: number, language?: string): TranscriptSegment {
  return { id, kind, text: lines.join('\n'), lines: lines.length, cols: widest(lines), from, to, ...(language ? { language } : {}) };
}

function codeRuns(lines: string[]): Array<[number, number]> {
  const marks = lines.map(codey);
  const runs: Array<[number, number]> = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!marks[index]) continue;
    let end = index;
    for (let scan = index + 1; scan < lines.length; scan += 1) {
      if (marks[scan]) { end = scan; continue; }
      if (scan - end > 2 || !marks.slice(scan + 1, scan + 3).some(Boolean)) break;
    }
    if (end - index + 1 >= MIN_CODE_RUN) runs.push([index, end]);
    index = end;
  }
  return runs;
}

export function segmentMessage(key: number | string, text: string, screen: boolean): TranscriptSegment[] {
  const body = text.replace(/\r\n/g, '\n');
  if (!body.trim()) return [];
  const lines = body.split('\n');
  if (screen) return [segment(`${key}-screen`, 'screen', lines, 0, lines.length)];

  const segments: TranscriptSegment[] = [];
  const pushText = (start: number, stop: number) => {
    let from = start;
    let to = stop;
    while (from < to && blank(lines[from])) from += 1;
    while (to > from && blank(lines[to - 1])) to -= 1;
    if (to > from) segments.push(segment(`${key}-t${segments.length}`, 'text', lines.slice(from, to), from, to));
  };

  const fenced: Array<{ start: number; end: number; language: string }> = [];
  let openFence = -1;
  let openLanguage = '';
  for (let index = 0; index < lines.length; index += 1) {
    const match = FENCE.exec(lines[index]);
    if (!match) continue;
    if (openFence >= 0) { fenced.push({ start: openFence, end: index, language: openLanguage }); openFence = -1; openLanguage = ''; }
    else { openFence = index; openLanguage = match[1] ?? ''; }
  }
  const blocks = fenced.length ? fenced : codeRuns(lines).map(([start, end]) => ({ start, end, language: '' }));

  let cursor = 0;
  for (const block of blocks) {
    pushText(cursor, block.start);
    const from = fenced.length ? block.start + 1 : block.start;
    const to = fenced.length ? block.end : block.end + 1;
    const code = lines.slice(from, to);
    if (code.some(line => line.trim())) segments.push(segment(`${key}-c${segments.length}`, 'code', code, from, to, block.language || undefined));
    cursor = block.end + 1;
  }
  pushText(cursor, lines.length);
  return segments;
}
