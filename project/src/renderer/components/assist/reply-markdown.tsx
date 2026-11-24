import React from 'react';

const FENCE = /```([a-zA-Z0-9+#-]*)\n?([\s\S]*?)```/g;

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__)/g;

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  return text.split(INLINE).filter(Boolean).map((part, i) => {
    const key = `${keyBase}-${i}`;
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={key} className="sa-code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('__') && part.endsWith('__')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

function renderProse(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const blocks = text.split(/\n{2,}/);

  blocks.forEach((block, bi) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    const lines = trimmed.split('\n');
    const isList = lines.every((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l));

    if (isList) {
      const ordered = /^\s*\d+[.)]\s+/.test(lines[0]);
      const items = lines.map((l, li) => (
        <li key={`${keyBase}-b${bi}-i${li}`}>
          {renderInline(l.replace(/^\s*([-*+]|\d+[.)])\s+/, ''), `${keyBase}-b${bi}-i${li}`)}
        </li>
      ));
      out.push(
        ordered
          ? <ol key={`${keyBase}-b${bi}`} className="sa-list">{items}</ol>
          : <ul key={`${keyBase}-b${bi}`} className="sa-list">{items}</ul>,
      );
      return;
    }

    out.push(
      <p key={`${keyBase}-b${bi}`} className="sa-para">
        {lines.map((line, li) => (
          <React.Fragment key={`${keyBase}-b${bi}-l${li}`}>
            {li > 0 && <br />}
            {renderInline(line, `${keyBase}-b${bi}-l${li}`)}
          </React.Fragment>
        ))}
      </p>,
    );
  });

  return out;
}

export function renderReply(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let block = 0;

  FENCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE.exec(text))) {
    if (m.index > last) out.push(...renderProse(text.slice(last, m.index), `p${block}`));
    const lang = m[1];
    out.push(
      <pre key={`f${block}`} className="sa-block">
        {lang && <span className="sa-block-lang">{lang}</span>}
        <code>{m[2].replace(/\n$/, '')}</code>
      </pre>,
    );
    last = m.index + m[0].length;
    block++;
  }
  if (last < text.length) out.push(...renderProse(text.slice(last), `p${block}`));
  return out;
}
