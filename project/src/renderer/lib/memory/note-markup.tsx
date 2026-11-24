import React from 'react';
import { stripBrackets } from './changes';

export { stripBrackets };



const INLINE = new RegExp([
  '`[^`\\n]+`',
  '\\[\\[[^\\]\\n]+?\\]\\]',
  '\\[[^\\]\\n]*\\]\\([^)\\s]*\\)',
  '\\*\\*[^*\\n]+\\*\\*',
  '__[^_\\n]+__',
  '~~[^~\\n]+~~',
  '\\*[^*\\n]+\\*',
].map((s) => `(?:${s})`).join('|'), 'g');

function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (!href) return null;
  if (/^(https?:|mailto:)/i.test(href)) return href;
  return null;
}

export interface LinkableNote {
  id: string;
  hub: string;
  title: string;
}

export function resolveLinkTitle(
  all: readonly LinkableNote[],
  fromHub: string | null | undefined,
  title: string,
): string | null {
  const want = title.trim().toLowerCase();
  if (!want) return null;
  const home = fromHub
    ? all.find((n) => n.hub === fromHub && n.title.trim().toLowerCase() === want)
    : undefined;
  const hit = home ?? all.find((n) => n.title.trim().toLowerCase() === want);
  return hit ? hit.id : null;
}

export interface WikilinkTarget {
  id: string | null;
  title: string;
}

export interface NoteMarkupOptions {
  resolve: (title: string) => string | null;
  onOpen?: (target: WikilinkTarget) => void;
}

function wikilink(
  raw: string, key: string, opts: NoteMarkupOptions,
): React.ReactNode {
  const inner = raw.slice(2, -2).trim();
  const pipe = inner.indexOf('|');
  const title = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
  const shown = (pipe >= 0 ? inner.slice(pipe + 1).trim() : '') || title;
  if (!title) return <React.Fragment key={key}>{raw}</React.Fragment>;
  const id = opts.resolve(title);
  return (
    <a
      key={key}
      className={`sm-wl${id ? '' : ' sm-dangling'}`}
      role="button"
      tabIndex={0}
      title={id ? `Open ${title}` : `${title} — no memory yet (click to create)`}
      onClick={() => opts.onOpen?.({ id, title })}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onOpen?.({ id, title }); } }}
    >
      {shown}
    </a>
  );
}

export function renderInline(text: string, keyBase: string, opts: NoteMarkupOptions): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  INLINE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) out.push(<React.Fragment key={`${keyBase}-t${n}`}>{text.slice(last, m.index)}</React.Fragment>);
    const part = m[0];
    const key = `${keyBase}-m${n}`;
    if (part.startsWith('`')) {
      out.push(<code key={key}>{part.slice(1, -1)}</code>);
    } else if (part.startsWith('[[')) {
      out.push(wikilink(part, key, opts));
    } else if (part.startsWith('[')) {
      const cut = part.indexOf('](');
      const label = part.slice(1, cut);
      const href = safeHref(part.slice(cut + 2, -1));
      out.push(href
        ? <a key={key} href={href} target="_blank" rel="noreferrer noopener">{label || href}</a>
        : <React.Fragment key={key}>{part}</React.Fragment>);
    } else if (part.startsWith('**') || part.startsWith('__')) {
      out.push(<strong key={key}>{part.slice(2, -2)}</strong>);
    } else if (part.startsWith('~~')) {
      out.push(<s key={key}>{part.slice(2, -2)}</s>);
    } else {
      out.push(<em key={key}>{part.slice(1, -1)}</em>);
    }
    last = m.index + part.length;
    n++;
  }
  if (last < text.length) out.push(<React.Fragment key={`${keyBase}-t${n}`}>{text.slice(last)}</React.Fragment>);
  return out;
}


const FENCE = /^\s*(?:```|~~~)\s*([A-Za-z0-9+#._-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const NUMBER = /^(\s*)(\d+)[.)]\s+(.*)$/;

function lines(block: string[], keyBase: string, opts: NoteMarkupOptions): React.ReactNode[] {
  return block.map((line, i) => (
    <React.Fragment key={`${keyBase}-l${i}`}>
      {i > 0 && <br />}
      {renderInline(line, `${keyBase}-l${i}`, opts)}
    </React.Fragment>
  ));
}

export function renderNoteBody(body: string, opts: NoteMarkupOptions): React.ReactNode[] {
  const src = (body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: React.ReactNode[] = [];
  let i = 0;
  let b = 0;

  while (i < src.length) {
    const line = src[i];

    if (!line.trim()) { i++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const lang = fence[1];
      const body2: string[] = [];
      i++;
      while (i < src.length && !FENCE.test(src[i])) { body2.push(src[i]); i++; }
      if (i < src.length) i++;
      out.push(
        <pre key={`b${b++}`} data-lang={lang || undefined}>
          <code>{body2.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const head = HEADING.exec(line);
    if (head) {
      const depth = Math.min(3, head[1].length);
      const key = `b${b++}`;
      const inner = renderInline(head[2].trim(), key, opts);
      out.push(depth === 1 ? <h1 key={key}>{inner}</h1> : depth === 2 ? <h2 key={key}>{inner}</h2> : <h3 key={key}>{inner}</h3>);
      i++;
      continue;
    }

    if (RULE.test(line)) { out.push(<hr key={`b${b++}`} />); i++; continue; }

    if (QUOTE.test(line)) {
      const held: string[] = [];
      while (i < src.length && QUOTE.test(src[i])) { held.push((QUOTE.exec(src[i]) as RegExpExecArray)[1]); i++; }
      const key = `b${b++}`;
      out.push(<blockquote key={key}>{lines(held, key, opts)}</blockquote>);
      continue;
    }

    if (BULLET.test(line) || NUMBER.test(line)) {
      const ordered = NUMBER.test(line);
      const items: string[] = [];
      while (i < src.length) {
        const m = ordered ? NUMBER.exec(src[i]) : BULLET.exec(src[i]);
        if (!m) {
          if (items.length > 0 && src[i].trim() && !BULLET.test(src[i]) && !NUMBER.test(src[i]) && /^\s+/.test(src[i])) {
            items[items.length - 1] += ` ${src[i].trim()}`;
            i++;
            continue;
          }
          break;
        }
        items.push(m[3]);
        i++;
      }
      const key = `b${b++}`;
      const li = items.map((t, n) => <li key={`${key}-i${n}`}>{renderInline(t, `${key}-i${n}`, opts)}</li>);
      out.push(ordered ? <ol key={key}>{li}</ol> : <ul key={key}>{li}</ul>);
      continue;
    }

    const para: string[] = [];
    while (i < src.length && src[i].trim()
      && !FENCE.test(src[i]) && !HEADING.test(src[i]) && !RULE.test(src[i])
      && !QUOTE.test(src[i]) && !BULLET.test(src[i]) && !NUMBER.test(src[i])) {
      para.push(src[i]);
      i++;
    }
    if (para.length === 0) { i++; continue; }
    const key = `b${b++}`;
    out.push(<p key={key}>{lines(para, key, opts)}</p>);
  }

  return out;
}
