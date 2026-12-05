import { AGENT_CLIS } from '../../../shared/agent-clis';

const TAIL_BYTES = 8 * 1024;
const MAX_LINES_BACK = 40;

export function createTerminalTextDecoder(onLine?: (line: string) => void): {
  write: (chunk: string) => string;
  read: () => string;
  readLine: () => string;
  takeLines: () => string[];
} {
  type Mode = 'text' | 'escape' | 'csi' | 'string' | 'string-escape' | 'charset';
  let mode: Mode = 'text';
  let osc = false;
  let wasCR = false;
  let selectingG0 = false;
  let lineDrawing = false;
  let parameters = '';
  let column = 0;
  let line: string[] = [];
  const completed: string[] = [];
  let completedSize = 0;
  const moveColumn = (value: number) => { column = Math.max(0, Math.min(TAIL_BYTES, value)); };
  const commitLine = () => {
    const text = line.join('').trimEnd();
    onLine?.(text);
    completed.push(text);
    completedSize += text.length + 1;
    while (completed.length > MAX_LINES_BACK || completedSize > TAIL_BYTES) completedSize -= completed.shift()!.length + 1;
    line = []; column = 0;
  };
  const cursorCommand = (final: string) => {
    if (!/^[0-9;]*$/.test(parameters)) return;
    const values = parameters.split(';').map(Number);
    const count = values[0] || 1;
    if (final === 'G' || final === '`') moveColumn(count - 1);
    else if (final === 'C' || final === 'a') moveColumn(column + count);
    else if (final === 'D') moveColumn(column - count);
    else if (final === 'H' || final === 'f') moveColumn((values[1] || 1) - 1);
    else if (final === 'K') {
      const erase = values[0] || 0;
      if (erase === 0) line.length = Math.min(column, line.length);
      else if (erase === 1) { for (let i = 0; i <= column && i < line.length; i++) line[i] = ' '; }
      else if (erase === 2) line = [];
    }
  };
  const paint = (char: string) => {
    if (wasCR) line = [];
    wasCR = false;
    if (column >= TAIL_BYTES) return;
    while (line.length < column) line.push(' ');
    line[column++] = char;
  };
  const decGraphics: Record<string, string> = { q: '─', x: '│', j: '┘', k: '┐', l: '┌', m: '└', n: '┼', t: '├', u: '┤', v: '┴', w: '┬' };
  return {
    read: () => completed.map((text) => text + '\n').join('') + line.join('').trimEnd(),
    readLine: () => line.join('').trimEnd(),
    takeLines: () => { completedSize = 0; return completed.splice(0); },
    write(chunk) {
    let out = '';
    for (const char of chunk) {
      const code = char.charCodeAt(0);
      if (mode === 'charset') { if (selectingG0) lineDrawing = char === '0'; mode = 'text'; continue; }
      if (mode === 'csi') {
        if (code >= 0x40 && code <= 0x7e) { cursorCommand(char); mode = 'text'; }
        else if (char === '\x1b') mode = 'escape';
        else if (parameters.length < 64) parameters += char;
        continue;
      }
      if (mode === 'string-escape') {
        if (char === '\\' || code === 0x9c || (osc && char === '\x07')) mode = 'text';
        else if (char !== '\x1b') mode = 'string';
        continue;
      }
      if (mode === 'string') {
        if (code === 0x9c || (osc && char === '\x07')) mode = 'text';
        else if (char === '\x1b') mode = 'string-escape';
        continue;
      }
      if (mode === 'escape') {
        if (char === '[') { mode = 'csi'; parameters = ''; }
        else if (']PX^_'.includes(char)) { mode = 'string'; osc = char === ']'; }
        else if ('()*+-./%# '.includes(char)) { selectingG0 = char === '('; mode = 'charset'; }
        else if (char !== '\x1b') mode = 'text';
        continue;
      }
      if (char === '\x1b') { mode = 'escape'; continue; }
      if (code === 0x9b) { mode = 'csi'; parameters = ''; continue; }
      if ([0x90, 0x98, 0x9d, 0x9e, 0x9f].includes(code)) { mode = 'string'; osc = code === 0x9d; continue; }
      if (char === '\r') { out += '\n'; column = 0; wasCR = true; continue; }
      if (char === '\n') { if (!wasCR) out += '\n'; wasCR = false; commitLine(); continue; }
      if (char === '\b') { moveColumn(column - 1); continue; }
      if (char === '\t') { out += char; const stop = Math.min(TAIL_BYTES, (Math.floor(column / 8) + 1) * 8); do { paint(' '); } while (column < stop); continue; }
      if (code >= 0x20 && !(code >= 0x7f && code <= 0x9f)) {
        const visible = lineDrawing ? decGraphics[char] ?? char : char;
        out += visible;
        paint(visible);
      }
    }
    return out;
  } };
}

export function stripTerminalCodes(text: string): string {
  const lines: string[] = [];
  const decoder = createTerminalTextDecoder((line) => lines.push(line + '\n'));
  decoder.write(text);
  return lines.join('') + decoder.readLine();
}

const SPINNER_RE = /^[\s✱✳✶✷✸✹✺✻✼✽✢✦✧⁺●⠁⠂⠃⠄⠅⠆⠇⠈⠉⠊⠋⠌⠍⠎⠏⠐⠑⠒⠓⠔⠕⠖⠗⠘⠙⠚⠛⠜⠝⠞⠟⠠⠡⠢⠣⠤⠥⠦⠧⠨⠩⠪⠫⠬⠭⠮⠯⠰⠱⠲⠳⠴⠵⠶⠷⠸⠹⠺⠻⠼⠽⠾⠿·•*+◐◓◑◒◴◷◶◵⣾⣽⣻⢿⡿⣟⣯⣷|/\\-]+/u;
const STATUS_PHRASE_RE = /^(thinking|pondering|musing|cogitating|brewing|working|processing|reasoning)\b.*(effort|…|\.\.\.|\(esc to interrupt\))/i;

const GLYPH_RE = /[✱✳✶✷✸✹✺✻✼✽✢✦✧⁺●◐◓◑◒◴◷◶◵⠁-⠿⣾⣽⣻⢿⡿⣟⣯⣷]/gu;

export const THINKING_TEXT = 'Thinking…';
export const WORKING_TEXT = 'Working…';

const GLYPH_RUN_RE = /[■□▪▫●○◆◇·•━─═▬▭▮▯░▒▓█]{3,}/g;

export function isGlyphNoise(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (!/\p{L}/u.test(t)) return true;
  const counts = new Map<string, number>();
  for (const ch of t) if (!/[A-Za-z0-9\s]/.test(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let top = 0;
  for (const n of counts.values()) if (n > top) top = n;
  return top >= 8 && top / t.length >= 0.4;
}

function isWorkingProgress(line: string): boolean {
  const flat = line.toLowerCase().replace(GLYPH_RE, '').replace(/\u2026|\.{3,}/g, '').replace(/[\s\d\u00b7\u2022*+|]+/g, '');
  return /^(?:working|workin|worki|work|wor|wo|w|orking|rking|king|ing|ng|g)+$/.test(flat);
}

export function isCliChatter(line: string): boolean {
  if (isWorkingProgress(line)) return true;
  const flat = line.toLowerCase().replace(/\s+/g, '');
  if (!/[a-z]/.test(flat)) return false;
  if (/thinkingwith|thoughtfor|effort\)|\d(?:\.\d+)?ktokens|tokens·|esc(?:to)?interrupt|esc(?:to)?cancel|tabtoamend|forshortcuts|\(\d+m?\d*s[•·]/.test(flat)) return true;
  if (/^[⊞▣◫▪■]?(?:build|plan|general|explore|chat)·/.test(flat)) return true;
  if (/(?:…|\.\.\.)$/.test(flat) && flat.replace(/[^a-z]/g, '').length <= 16 && !/[\\/:]/.test(flat)) return true;
  if (/(?:baked|cooked|brewed|worked|thought)for\d|·done\d{1,2}:\d{2}|shellstillrunning|shellsstillrunning|↓tomanage|←\d*agents?|·\d+agents?·/.test(flat)) return true;
  if (/[a-z]{3,24}ing(?:…|\.\.\.)/.test(flat)) return true;
  const glyphs = (flat.match(GLYPH_RE) ?? []).length;
  if (glyphs >= 2) return true;
  if (glyphs === 1 && flat.replace(/[^a-z0-9]/g, '').length <= 8) return true;
  return false;
}

function chatterWord(line: string): string {
  if (isWorkingProgress(line)) return WORKING_TEXT;
  const flat = line.toLowerCase().replace(/\s+/g, '');
  return /think|thought|effort|tokens|[a-z]{3,24}ing(?:…|\.\.\.)/.test(flat) ? THINKING_TEXT : WORKING_TEXT;
}

const RULE_RE = /^[\s─━┄┅┈┉╌╍═—–_=│┃║╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬╴╵╶╷-]+$/u;

const SHELL_PREAMBLE_RE = /^(?:Microsoft Windows \[Version|\(c\) Microsoft Corporation|Windows PowerShell\b|Copyright \(C\) Microsoft|Install the latest PowerShell|Loading personal and system profiles|PS [A-Za-z]:\\|[A-Za-z]:\\[^>]*>|set "?[A-Z_][A-Z0-9_]*=|\$env:[A-Z_][A-Z0-9_]*\s*=|export [A-Z_][A-Z0-9_]*=|if \(Get-Command|where \S+ >nul|\[SpaleStudio\] ERROR:)/;

const LAUNCH_GUARD_RE = /\[Spale(?:\^|`|"")?Studio\]|\bit, run:|\bInside WSL, run:|\bCLI is not installed\b|\bnot installed\. To\b|\bnot installed in this WSL\b|not installed\."|\bit (?:inside WSL )?with:|\bCLI not found\b|\bnot found\. Install\b|not found\."|-ForegroundColor (?:Red|Yellow)\b|exited abnormally|exited with code [$%]|%\^?errorlevel%|errorlevel%\)|\bcall echo\b|Studio\] (?:ERROR|CLI\b|')|-ErrorAction SilentlyContinue|LASTEXITCODE\b|\bWrite-Host "|\[Spale\b|>\/dev\/null 2>&1; then|\) else \(echo\b|^if exist "|^\s*(?:npm|pnpm|bun|yarn) (?:i|install|add) (?:-g|--global)\b.*\)\s*$/;

function isGuardTail(line: string): boolean {
  const t = line.trim();
  if (!t.endsWith(')') || t.includes('(')) return false;
  const words = t.slice(0, -1).trim().split(/\s+/);
  if (words.length === 1) return /^[\w@./:\\%^-]+$/.test(words[0]);
  return words.length <= 6 && /[@/]|\b(?:npm|pnpm|bun|yarn|pip|pipx|uv|cargo|go|brew|winget|scoop|curl|irm|iwr)\b|(?:^|\s)-g(?:\s|$)|\|\s*(?:sh|bash|iex|pwsh)\b/.test(t);
}

let guardEchoes: string[] | null = null;
function isGuardHintSlice(line: string): boolean {
  const t = line.trim();
  if (t.length < 4) return false;
  guardEchoes ??= AGENT_CLIS.flatMap(cli => cli.installHint ? [
    `ERROR: CLI is not installed. To add it, run: ${cli.installHint})`,
    `ERROR: CLI is not installed in this WSL distro. Inside WSL, run: ${cli.installHint}"; fi`,
    `ERROR: CLI is not installed. To add it, run: ${cli.installHint}"; fi`,
    `To add it, run: ${cli.installHint.replace(/"/g, '`"')}" -ForegroundColor Yellow }`,
  ] : []);
  return guardEchoes.some(echo => echo.includes(t));
}

function meaningful(line: string): boolean {
  if (line === 'No messages') return false;
  if (RULE_RE.test(line)) return false;
  if (SHELL_PREAMBLE_RE.test(line)) return false;
  if (LAUNCH_GUARD_RE.test(line) || isGuardTail(line) || isGuardHintSlice(line)) return false;
  if (/^[│┃║]\s*>?\s*[│┃║]$/u.test(line)) return false;
  if (/^No inbox found for\b/.test(line)) return false;
  if (line === '--- SpaleSwarm Inbox ---' || line === '--- End Inbox ---') return false;
  if (/^Sent to\b/.test(line)) return false;
  const unspun = line.replace(SPINNER_RE, '').trim();
  if (unspun.length === 0) return false;
  if (STATUS_PHRASE_RE.test(unspun)) return false;
  if (/^(?:thinking|working|pondering)(?:[\s\u00b7\u2022]+(?:thinking|working|pondering))+(?:\u2026|\.{3})?$/i.test(unspun)) return false;
  return line.length > 3
    && !/^\$\s/.test(line)
    && !/^>\s*$/.test(line)
    && !/^\[[\]?0-9;T]*$/.test(line)
    && !/^[%#]\s*$/.test(line);
}

function isScrap(text: string): boolean {
  const letters = text.replace(/[^a-z]/gi, '');
  if (letters.length < 3) return true;
  return letters.length <= 8 && !/[aeiouy]/i.test(letters) && !/[\\/.:_-]/.test(text);
}

export function extractActivityText(chunk: string, max = 90): string | null {
  const tail = chunk.length <= TAIL_BYTES ? chunk : chunk.slice(chunk.length - TAIL_BYTES);
  const clean = stripTerminalCodes(tail);
  let end = clean.length;
  let looked = 0;
  let chatter: string | null = null;
  while (end > 0 && looked < MAX_LINES_BACK) {
    const nl = clean.lastIndexOf('\n', end - 1);
    const line = clean.slice(nl + 1, end).replace(GLYPH_RUN_RE, ' ').replace(/\s*\b(?:Thinking|Working|Crafting|Recombobulating)\b\s*(?=[A-Z→])/g, ' ').replace(/\s{2,}/g, ' ').trim();
    looked += 1;
    if (isGlyphNoise(line)) { end = nl; continue; }
    if (isCliChatter(line)) {
      chatter ??= chatterWord(line);
    } else if (meaningful(line)) {
      const cleaned = line.replace(/^\[[\]?0-9;T]*\s*/, '').replace(SPINNER_RE, '').replace(GLYPH_RE, '').replace(/\s+/g, ' ').trim();
      if (!isScrap(cleaned)) {
        if (cleaned.length <= max) return cleaned;
        const head = cleaned.slice(0, Math.max(0, max - 3));
        const boundary = /\s/.test(cleaned[head.length] ?? '') ? head.length : head.lastIndexOf(' ');
        return boundary > 0 ? `${head.slice(0, boundary).trimEnd()}...` : `${head}...`;
      }
    }
    if (nl < 0) break;
    end = nl;
  }
  return chatter;
}

export function activityTextForDisplay(text: string | undefined): string | null {
  return text ? extractActivityText(text) : null;
}

export function createTerminalPreview(lines: number): { push: (chunk: string) => void; read: () => string[] } {
  const decoder = createTerminalTextDecoder();
  const kept: string[] = [];
  return {
    push(chunk) {
      decoder.write(chunk);
      for (const raw of decoder.takeLines()) {
        const clean = extractActivityText(raw, 200);
        if (!clean || kept[kept.length - 1] === clean) continue;
        kept.push(clean);
        if (kept.length > lines) kept.splice(0, kept.length - lines);
      }
    },
    read() {
      const current = extractActivityText(decoder.readLine(), 200);
      return current && current !== kept[kept.length - 1] ? [...kept, current].slice(-lines) : kept.slice();
    },
  };
}

export function plainInk(s: string): string {
  return s.replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}
