import { classifyMessageLink, isMessagePath } from './message-links';

export interface MarkupTask {
  id: string;
  title: string;
  status?: string;
}

export interface MarkupContext {
  tasks?: readonly MarkupTask[];
  agents?: readonly string[];
}

export type Span =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; spans: Span[] }
  | { kind: 'em'; spans: Span[] }
  | { kind: 'code'; text: string }
  | { kind: 'path'; text: string }
  | { kind: 'link'; text: string; url: string }
  | { kind: 'task'; id: string; text: string; status?: string; resolved: boolean }
  | { kind: 'mention'; label: string; known: boolean };

export type Block =
  | { kind: 'headline'; spans: Span[] }
  | { kind: 'para'; spans: Span[] }
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'list'; ordered: boolean; items: Span[][] };

export function shortTaskId(id: string): string {
  const m = /^(task)-([a-z0-9]+)-([a-z0-9]+)$/i.exec(id);
  return m ? `${m[1]}-${m[3]}` : id;
}

const TASK_RE = /\btask-[a-z0-9]{4,}(?:-[a-z0-9]{4,})?\b/gi;
const TASK_HERE = /task-[a-z0-9]{4,}(?:-[a-z0-9]{4,})?\b/iy;
const CODE_RE = /`([^`\n]+)`/g;
const STRONG_RE = /\*\*([^\n]+?)\*\*|__([^\n_]+?)__/g;
const EM_RE = /(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/g;
const EM_HERE = /\*([^\s*][^*\n]*?)\*(?![\w*])/y;
const MENTION_HERE = /@[A-Za-z][\w.-]*/y;
const PATH_RE = /(?:[A-Za-z]:[\\/]|[\\/]{1,2})?(?:[\w.@~-]{1,64}[\\/]){1,16}[\w.@-]{1,64}(?::\d{1,9}(?::\d{1,9})?)?/g;
const ABS_PATH_RE = /[A-Za-z]:[\\/][^\s<>"'`*|?]{0,1024}/g;
const UNC_PATH_RE = /[\\/]{2}[^\s<>"'`]{1,4096}/g;
const QUOTED_PATH_RE = /(["'])([^\n"']{1,4096})\1/g;
const URL_RE = /https?:\/\/[^\s<>"'`]{1,2048}/gi;
const FILE_EXT = 'tsx?|jsx?|mjs|cjs|json|md|css|scss|py|rs|toml|ya?ml|html|sh|ps1|bat|txt|lock|sql|png|jpe?g|webp|gif|bmp|svg|pdf';
const FILE_RE = new RegExp(`\\b[\\w-]+\\.(?:${FILE_EXT})\\b(?::\\d{1,9}(?::\\d{1,9})?)?`, 'gi');
const FILE_HERE = new RegExp(`\\w[\\w-]*\\.(?:${FILE_EXT})\\b(?::\\d{1,9}(?::\\d{1,9})?)?`, 'iy');
const ADDRESSES = new Set(['all', 'operator', 'everyone']);

function looksLikePath(text: string): boolean {
  const seps = (text.match(/[\\/]/g) ?? []).length;
  const last = text.split(/[\\/]/).pop() ?? '';
  return isMessagePath(text) || seps >= 2 || (seps >= 1 && last.includes('.'));
}

function trimUrl(text: string): string {
  let value = text.replace(/[.,;:!?]+$/, '');
  for (const [open, close] of [['(', ')'], ['[', ']']]) {
    while (value.endsWith(close) && value.split(close).length > value.split(open).length) value = value.slice(0, -1);
  }
  return value;
}

function literalSpan(text: string): Span {
  const link = classifyMessageLink(text);
  if (link?.kind === 'url') return { kind: 'link', text, url: link.url };
  return isMessagePath(text) ? { kind: 'path', text } : { kind: 'code', text };
}

function trimTail(text: string): { text: string; tail: string } {
  let cut = text.length;
  while (cut > 0 && '.,;:!?)]}\''.includes(text[cut - 1])) cut -= 1;
  return { text: text.slice(0, cut), tail: text.slice(cut) };
}

interface Hit {
  at: number;
  len: number;
  span: Span;
}

function forward(re: RegExp, text: string): (pos: number) => RegExpExecArray | null {
  let m: RegExpExecArray | null = null;
  let from = -1;
  return (pos: number): RegExpExecArray | null => {
    if (from >= 0 && (m === null ? from <= pos : m.index >= pos)) return m;
    re.lastIndex = pos;
    m = re.exec(text);
    from = pos;
    return m;
  };
}

function here(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

function mentionAt(text: string, at: number, labels: readonly string[]): Hit | null {
  const m = here(MENTION_HERE, text, at);
  if (!m) return null;
  const label = labels.find((a) => text.slice(at + 1, at + 1 + a.length).toLowerCase() === a.toLowerCase());
  if (label) return { at, len: 1 + label.length, span: { kind: 'mention', label, known: true } };
  const bare = trimTail(m[0].slice(1));
  if (!bare.text) return null;
  return { at, len: 1 + bare.text.length, span: { kind: 'mention', label: bare.text, known: ADDRESSES.has(bare.text.toLowerCase()) } };
}

function forwardMention(text: string, agents: readonly string[]): (pos: number) => Hit | null {
  const labels = [...agents].sort((a, b) => b.length - a.length);
  let hit: Hit | null = null;
  let from = -1;
  return (pos: number): Hit | null => {
    if (from >= 0 && (hit === null ? from <= pos : hit.at >= pos)) return hit;
    hit = null;
    for (let k = text.indexOf('@', pos); k >= 0; k = text.indexOf('@', k + 1)) {
      const found = mentionAt(text, k, labels);
      if (found) { hit = found; break; }
    }
    from = pos;
    return hit;
  };
}

function taskSpan(id: string, ctx: MarkupContext): Span {
  const found = (ctx.tasks ?? []).find((t) => t.id.toLowerCase() === id.toLowerCase());
  if (found && found.title.trim()) return { kind: 'task', id: found.id, text: found.title.trim(), status: found.status, resolved: true };
  return { kind: 'task', id, text: shortTaskId(id), resolved: false };
}

const MAX_DEPTH = 4;

export function parseSpans(text: string, ctx: MarkupContext = {}, depth = 0): Span[] {
  const out: Span[] = [];
  const push = (s: Span): void => {
    const last = out[out.length - 1];
    if (s.kind === 'text' && last && last.kind === 'text') last.text += s.text;
    else out.push(s);
  };
  const nextCode = forward(CODE_RE, text);
  const nextStrong = forward(STRONG_RE, text);
  const nextEm = forward(EM_RE, text);
  const nextTask = forward(TASK_RE, text);
  const nextMention = forwardMention(text, ctx.agents ?? []);
  const nextPath = /[\\/]/.test(text) ? forward(PATH_RE, text) : () => null;
  const nextAbsolute = forward(ABS_PATH_RE, text);
  const nextUnc = forward(UNC_PATH_RE, text);
  const nextQuoted = forward(QUOTED_PATH_RE, text);
  const nextUrl = forward(URL_RE, text);
  const nextFile = forward(FILE_RE, text);

  let pos = 0;
  while (pos < text.length) {
    const hits: Hit[] = [];

    const code = nextCode(pos);
    if (code) hits.push({ at: code.index, len: code[0].length, span: literalSpan(code[1]) });

    const url = nextUrl(pos);
    if (url) {
      const value = trimUrl(url[0]);
      const link = classifyMessageLink(value);
      if (link?.kind === 'url') hits.push({ at: url.index, len: value.length, span: { kind: 'link', text: value, url: link.url } });
    }
    const quoted = nextQuoted(pos);
    if (quoted && isMessagePath(quoted[2])) hits.push({ at: quoted.index, len: quoted[0].length, span: { kind: 'path', text: quoted[2] } });
    const absolute = nextAbsolute(pos);
    if (absolute) {
      const value = trimTail(absolute[0]).text;
      hits.push({ at: absolute.index, len: value.length, span: { kind: 'path', text: value } });
    }
    const unc = nextUnc(pos);
    if (unc) {
      const value = trimTail(unc[0]).text;
      hits.push({ at: unc.index, len: value.length, span: { kind: 'path', text: value } });
    }

    if (depth < MAX_DEPTH) {
      const strong = nextStrong(pos);
      if (strong) hits.push({ at: strong.index, len: strong[0].length, span: { kind: 'strong', spans: parseSpans(strong[1] ?? strong[2] ?? '', ctx, depth + 1) } });
      const em = here(EM_HERE, text, pos) ?? nextEm(pos);
      if (em) hits.push({ at: em.index, len: em[0].length, span: { kind: 'em', spans: parseSpans(em[1], ctx, depth + 1) } });
    }

    const task = here(TASK_HERE, text, pos) ?? nextTask(pos);
    if (task) hits.push({ at: task.index, len: task[0].length, span: taskSpan(task[0], ctx) });

    const mention = nextMention(pos);
    if (mention) hits.push(mention);

    const path = nextPath(pos);
    if (path) {
      const t = trimTail(path[0]);
      if (t.text && looksLikePath(t.text)) hits.push({ at: path.index, len: t.text.length, span: { kind: 'path', text: t.text } });
    }
    const file = here(FILE_HERE, text, pos) ?? nextFile(pos);
    if (file) hits.push({ at: file.index, len: file[0].length, span: { kind: 'path', text: file[0] } });

    if (hits.length === 0) { push({ kind: 'text', text: text.slice(pos) }); break; }
    hits.sort((a, b) => a.at - b.at || b.len - a.len);
    const hit = hits[0];
    if (hit.at > pos) push({ kind: 'text', text: text.slice(pos, hit.at) });
    push(hit.span);
    pos = hit.at + hit.len;
  }
  return out;
}

function headlineOf(line: string): string | null {
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
  if (heading) return heading[1];
  const bold = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*[.:]?\s*$/.exec(line);
  return bold && bold[1].trim() ? bold[1].trim() : null;
}

const FENCE_RE = /^\s*(?:```|~~~)\s*([\w+-]*)\s*$/;
const RULE_RE = /^\s*(?:-{3,}|_{3,}|\*{3,})\s*$/;
const UL_RE = /^\s*[-*+]\s+(.+)$/;
const OL_RE = /^\s*(\d{1,3})[.)]\s+(.+)$/;

export function parseMessage(raw: string, ctx: MarkupContext = {}): Block[] {
  const text = raw.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').trim();
  if (!text) return [];
  const lines = text.split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushList = (): void => {
    if (!list) return;
    out.push({ kind: 'list', ordered: list.ordered, items: list.items.map((i) => parseSpans(i, ctx)) });
    list = null;
  };
  const flushPara = (): void => {
    if (para.length === 0) return;
    const body = para.join('\n').trim();
    para = [];
    if (!body) return;
    const nl = body.indexOf('\n');
    const first = nl === -1 ? body : body.slice(0, nl);
    const head = out.length === 0 ? headlineOf(first) : null;
    if (head !== null) {
      out.push({ kind: 'headline', spans: parseSpans(head, ctx) });
      const rest = nl === -1 ? '' : body.slice(nl + 1).trim();
      if (rest) out.push({ kind: 'para', spans: parseSpans(rest, ctx) });
      return;
    }
    out.push({ kind: 'para', spans: parseSpans(body, ctx) });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = FENCE_RE.exec(line);
    if (fence) {
      flushList();
      flushPara();
      const body: string[] = [];
      i += 1;
      for (; i < lines.length && !FENCE_RE.test(lines[i]); i += 1) body.push(lines[i]);
      const code = body.join('\n').replace(/\n+$/, '');
      if (code.trim()) out.push({ kind: 'code', text: code, ...(fence[1] ? { lang: fence[1] } : {}) });
      continue;
    }
    if (!line.trim() || RULE_RE.test(line)) { flushList(); flushPara(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+/.test(line);
    if (heading) {
      flushList();
      flushPara();
      out.push({ kind: 'headline', spans: parseSpans(headlineOf(line) ?? line, ctx) });
      continue;
    }
    const ul = UL_RE.exec(line);
    const ol = ul ? null : OL_RE.exec(line);
    if (ul || ol) {
      flushPara();
      const ordered = !!ol;
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((ul ? ul[1] : ol![2]).trim());
      continue;
    }
    flushList();
    para.push(line);
  }
  flushList();
  flushPara();
  return out;
}

export function spansToText(spans: readonly Span[]): string {
  return spans.map((s) => {
    switch (s.kind) {
      case 'text': return s.text;
      case 'code': return s.text;
      case 'path': return s.text;
      case 'link': return s.text;
      case 'task': return s.text;
      case 'mention': return `@${s.label}`;
      default: return spansToText(s.spans);
    }
  }).join('');
}
