import React, { useEffect, useMemo, useState } from 'react';
import type { ChatItem, ChatToolCode } from '../../../shared/chat-types';
import { looksLikeDiff, readOutputCode, toolInputCode } from './tool-code';

// The inside of an opened tool row: what the call ran or wrote as code (coloured, with Copy and Wrap, like a code
// block in an answer), an edit as a diff, a file it read, and then its output.

const MAX_COLOURED = 40 * 1024;
const COPIED_MS = 1600;
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch', 'edit', 'write', 'create_file', 'str_replace_editor', 'str_replace_based_edit_tool']);

function useColoured(text: string, language: string): string | null {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!language || language === 'diff' || !text || text.length > MAX_COLOURED) return undefined;
    let live = true;
    void import('./chat-highlight').then(({ highlightCode }) => { if (live) setHtml(highlightCode(text, language)); }).catch(() => { });
    return () => { live = false; };
  }, [text, language]);
  return html;
}

const DiffLines: React.FC<{ text: string }> = ({ text }) => (
  <code>{text.split(/\r?\n/).map((line, index) => {
    const kind = /^(?:\*\*\*|@@|\+\+\+ |--- )/.test(line) ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'same';
    return <span key={index} className={`chat-diff-line chat-diff-line--${kind}`}>{line || ' '}</span>;
  })}</code>
);

export const ToolCodeBlock: React.FC<{ code: ChatToolCode; start?: number }> = ({ code, start }) => {
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const html = useColoured(code.text, code.language);
  const diff = code.language === 'diff';
  const label = code.name || (diff ? 'diff' : code.language || 'text');
  const copy = () => {
    void navigator.clipboard.writeText(code.text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), COPIED_MS); }).catch(() => { });
  };
  return (
    <div className="chat-code chat-code--tool" data-wrap={wrap ? 'true' : undefined}>
      <div className="chat-code__head">
        <span className="chat-code__name">{label}{start && start > 1 ? <em>from line {start}</em> : null}{code.cut ? <em>shortened</em> : null}</span>
        <span className="chat-code__actions">
          <button type="button" aria-label="Wrap long lines" aria-pressed={wrap} onClick={() => setWrap(value => !value)}>Wrap</button>
          <button type="button" aria-label="Copy code" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </span>
      </div>
      <pre className={diff ? 'chat-code__diff' : undefined}>
        {diff ? <DiffLines text={code.text} /> : html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{code.text}</code>}
      </pre>
    </div>
  );
};

/** What an opened tool row shows. `null` when the row has nothing to open. */
export function toolBody(item: ChatItem): { code?: ChatToolCode & { start?: number }; output: string } | null {
  const edit = EDITS.has(item.title ?? '');
  // SpaleChat keeps a file tool's input as its row's text (`chat_providers/claude.rs`, `shows_input`).
  const input = !item.code && edit && /^\s*\{/.test(item.text) ? toolInputCode(item.title ?? '', item.text) : undefined;
  const given = item.code ?? input;
  const read = given ? undefined : readOutputCode(item.title, item.detail, item.text);
  const diff = !given && !read && edit && looksLikeDiff(item.text) ? { language: 'diff', text: item.text.replace(/\s+$/, '') } : undefined;
  const code = given ?? read ?? diff;
  // An edit's own words ("The file … has been updated successfully.") say less than its diff; a failure says more.
  const output = read || diff || input || (item.code && edit && item.status !== 'failed') ? '' : item.text;
  return code || output ? { ...(code ? { code } : {}), output } : null;
}

export const ToolBody: React.FC<{ item: ChatItem }> = ({ item }) => {
  const body = useMemo(() => toolBody(item), [item]);
  if (!body) return null;
  return (
    <div className="chat-tool-body">
      {body.code && <ToolCodeBlock code={body.code} start={body.code.start} />}
      {body.output && <pre className={body.code ? 'chat-tool-output' : undefined}>{body.output}</pre>}
    </div>
  );
};
