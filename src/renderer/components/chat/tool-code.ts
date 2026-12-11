import type { ChatToolCode } from '../../../shared/chat-types';

// What a tool call's row shows as code when it is opened: the command it ran, the file it wrote, its edit as a
// diff, or a file it read. Pure, so the tile chat, SpaleChat, Swarm and the web page draw the same thing from it.

const MAX_CODE = 64 * 1024;
const SHORTENED = '\n[Preview shortened; full content remains in the CLI history.]';

const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyw: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', ino: 'cpp', cs: 'csharp',
  css: 'css', scss: 'css', less: 'css', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', xaml: 'xml', vue: 'xml',
  json: 'json', jsonc: 'json', json5: 'json', md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml',
  toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell',
  psm1: 'powershell', sql: 'sql', diff: 'diff', patch: 'diff',
};

/** The language a file's name says it is written in, or '' when it says none this chat colours. */
export function languageOfPath(path: string | null | undefined): string {
  const name = (path ?? '').trim().split(/[\\/]/).pop() ?? '';
  if (/^dockerfile$/i.test(name)) return 'bash';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? '' : '';
}

const leaf = (path: string): string => path.split(/[\\/]/).pop() || path;

/** A string field of a tool's input, also from input the history shortened mid-string. */
function field(body: string, input: Record<string, unknown> | null, key: string): { text: string; cut: boolean } | undefined {
  if (input) return typeof input[key] === 'string' ? { text: input[key] as string, cut: false } : undefined;
  const at = new RegExp(`"${key}"\\s*:\\s*"`).exec(body);
  if (!at) return undefined;
  let out = '';
  for (let i = at.index + at[0].length; i < body.length;) {
    const c = body[i];
    if (c === '"') return { text: out, cut: false };
    if (c !== '\\') { out += c; i += 1; continue; }
    const next = body[i + 1];
    if (next === undefined) break;
    if (next === 'u') {
      const hex = body.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 6;
      continue;
    }
    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[next] ?? next;
    i += 2;
  }
  return { text: out, cut: true };
}

/** One edit as diff lines: the lines both sides share at the start and end are kept as context. */
function diffLines(before: string, after: string): string[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [
    ...a.slice(0, start).map(line => ` ${line}`),
    ...a.slice(start, a.length - end).map(line => `-${line}`),
    ...b.slice(start, b.length - end).map(line => `+${line}`),
    ...a.slice(a.length - end).map(line => ` ${line}`),
  ];
}

const clipCode = (code: ChatToolCode): ChatToolCode =>
  code.text.length > MAX_CODE ? { ...code, text: code.text.slice(0, MAX_CODE), cut: true } : code;

const COMMANDS = new Set(['Bash', 'PowerShell', 'shell', 'shell_command', 'exec_command', 'exec', 'local_shell', 'container.exec', 'unified_exec']);
const EDITS = new Set(['Edit', 'MultiEdit', 'str_replace_editor', 'str_replace_based_edit_tool', 'edit']);
const WRITES = new Set(['Write', 'write', 'create_file']);

/**
 * The code a tool call carries in its input, from the call's name and its input as the history gave it (JSON, or
 * a patch's text). `command` is the command line already read from it, for a command tool.
 */
export function toolInputCode(name: string, body: string, command?: string): ChatToolCode | undefined {
  const cut = body.endsWith(SHORTENED);
  const raw = cut ? body.slice(0, -SHORTENED.length) : body;
  if (name === 'apply_patch' || /^\*\*\* Begin Patch/m.test(raw.slice(0, 200))) {
    const patch = /^\s*\{/.test(raw) ? field(raw, null, 'input')?.text ?? field(raw, null, 'patch')?.text ?? '' : raw;
    return patch.trim() ? clipCode({ language: 'diff', text: patch.replace(/\s+$/, ''), ...(cut ? { cut } : {}) }) : undefined;
  }
  let input: Record<string, unknown> | null = null;
  try { const parsed = JSON.parse(raw); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>; } catch { }
  const shortened = (part?: { cut: boolean }) => cut || !!part?.cut;
  if (COMMANDS.has(name)) {
    // A one-line command is already whole in the row's header; a script or a long line opens as code.
    if (!command?.trim() || (!/\n/.test(command.trim()) && command.trim().length <= 160)) return undefined;
    return clipCode({ language: name === 'PowerShell' ? 'powershell' : 'bash', text: command.replace(/\s+$/, ''), ...(cut ? { cut } : {}) });
  }
  const path = field(raw, input, 'file_path')?.text ?? field(raw, input, 'path')?.text ?? field(raw, input, 'notebook_path')?.text ?? '';
  const named = path ? { name: leaf(path) } : {};
  if (WRITES.has(name)) {
    const content = field(raw, input, 'content') ?? field(raw, input, 'file_text');
    if (!content) return undefined;
    return clipCode({ language: languageOfPath(path), text: content.text, ...named, ...(shortened(content) ? { cut: true } : {}) });
  }
  if (EDITS.has(name)) {
    const pairs: { old_string?: unknown; new_string?: unknown; old_str?: unknown; new_str?: unknown }[] =
      input && Array.isArray(input.edits) ? input.edits as never[] : input ? [input] : [];
    const lines: string[] = [];
    if (pairs.length) {
      for (const pair of pairs) {
        const before = pair?.old_string ?? pair?.old_str;
        const after = pair?.new_string ?? pair?.new_str;
        if (typeof before !== 'string' || typeof after !== 'string') continue;
        if (lines.length) lines.push('@@');
        lines.push(...diffLines(before, after));
      }
    } else {
      const before = field(raw, null, 'old_string') ?? field(raw, null, 'old_str');
      const after = field(raw, null, 'new_string') ?? field(raw, null, 'new_str');
      if (before) lines.push(...diffLines(before.text, after?.text ?? ''));
    }
    if (!lines.length) return undefined;
    return clipCode({ language: 'diff', text: lines.join('\n'), ...named, ...(cut ? { cut } : {}) });
  }
  if (name === 'NotebookEdit') {
    const source = field(raw, input, 'new_source');
    return source ? clipCode({ language: 'python', text: source.text, ...named, ...(shortened(source) ? { cut: true } : {}) }) : undefined;
  }
  return undefined;
}

const NUMBERED = /^\s*(\d+)(?:\t|→)/;
const READS = new Set(['Read', 'read', 'read_file', 'view', 'NotebookRead']);

/**
 * A file a tool read, shown as code: its output without the line numbers the CLI put before each line. `start` is
 * the number of its first line.
 */
export function readOutputCode(title: string | null | undefined, path: string | null | undefined, output: string): (ChatToolCode & { start: number }) | undefined {
  if (!READS.has(title ?? '') || !output.trim()) return undefined;
  const cut = output.endsWith(SHORTENED);
  const lines = (cut ? output.slice(0, -SHORTENED.length) : output).replace(/\s+$/, '').split(/\r?\n/);
  const numbered = lines.filter(line => NUMBERED.test(line)).length;
  if (numbered < Math.max(1, lines.length * 0.8)) return undefined;
  const start = Number(NUMBERED.exec(lines.find(line => NUMBERED.test(line)) ?? '')?.[1] ?? 1);
  const text = lines.map(line => line.replace(NUMBERED, '')).join('\n');
  return { language: languageOfPath(path), text, start, ...(path ? { name: leaf(path) } : {}), ...(cut ? { cut } : {}) };
}

/** An edit's output that is itself a diff (Codex's file changes in SpaleChat), so it is drawn as one. */
export function looksLikeDiff(text: string): boolean {
  const lines = text.split(/\r?\n/);
  return lines.some(line => /^@@ /.test(line) || /^\*\*\* (?:Update|Add|Delete) File:/.test(line))
    && lines.some(line => /^[+-](?![+-]{2})/.test(line));
}
