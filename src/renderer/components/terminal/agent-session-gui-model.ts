export interface GuiArchiveRecord { seq: number; kind: string; data?: string; text?: string; cols?: number; rows?: number; endCursor?: number; }
export const GUI_PAGE_BYTES = 64 * 1024;
export const GUI_VISIBLE_BYTES = 128 * 1024;
export const GUI_RECORD_OVERHEAD_BYTES = 128;

export function plainTerminalText(text: string): string {
  let state: 'text' | 'escape' | 'csi' | 'string' | 'string-escape' = 'text';
  let result = '';
  for (const char of text.replace(/\r\n/g, '\n')) {
    const code = char.charCodeAt(0);
    if (state === 'string') { if (char === '\x07' || char === '\x9c') state = 'text'; else if (char === '\x1b') state = 'string-escape'; continue; }
    if (state === 'string-escape') { state = char === '\\' ? 'text' : 'string'; continue; }
    if (state === 'csi') { if (code >= 0x40 && code <= 0x7e) state = 'text'; continue; }
    if (state === 'escape') {
      state = char === '[' ? 'csi' : [']', 'P', '^', '_', 'X'].includes(char) ? 'string' : 'text';
      continue;
    }
    if (char === '\x1b') { state = 'escape'; continue; }
    if (char === '\x9b') { state = 'csi'; continue; }
    if (['\x90', '\x9d', '\x9e', '\x9f'].includes(char)) { state = 'string'; continue; }
    if (char === '\r') { result += '\n'; continue; }
    if (char === '\n' || char === '\t' || (code >= 0x20 && !(code >= 0x7f && code <= 0x9f))) result += char;
  }
  return result;
}

function copiedSuffix(text: string, units: number): string {
  let start = Math.max(0, text.length - units);
  if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff
    && text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff) start += 1;
  return JSON.parse(JSON.stringify(text.slice(start))) as string;
}

export function boundedRecords(records: GuiArchiveRecord[]): GuiArchiveRecord[] {
  const retained: GuiArchiveRecord[] = [];
  let bytes = 0;
  for (let index = records.length - 1; index >= 0 && retained.length < 200; index -= 1) {
    const source = records[index];
    const kind = source.kind.slice(0, 32);
    const value = source.data ?? source.text ?? '';
    const overhead = GUI_RECORD_OVERHEAD_BYTES + kind.length * 2;
    const size = overhead + value.length * 2;
    if (bytes + size > GUI_VISIBLE_BYTES && retained.length) break;
    const units = Math.max(0, Math.floor((GUI_VISIBLE_BYTES - bytes - overhead) / 2));
    const data = value.length > units ? copiedSuffix(plainTerminalText(value), units) : value;
    const cols = Number.isInteger(source.cols) ? source.cols : undefined;
    const rows = Number.isInteger(source.rows) ? source.rows : undefined;
    retained.push({ seq: source.seq, kind, ...(data ? { data } : {}), ...(cols && rows ? { cols, rows } : {}) });
    bytes += overhead + data.length * 2;
  }
  return retained.reverse();
}
