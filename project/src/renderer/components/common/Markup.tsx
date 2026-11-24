import React, { useContext, useEffect, useState } from 'react';
import type { Block, MarkupTask, Span } from '../../lib/swarm/message-markup';
import type { SwarmRole } from '../../lib/swarm/types';
import { roleColor } from '../swarm/SwarmMarks';
import { TASK_META } from '../swarm/swarm-ui';
import { classifyMessageLink } from '../../lib/swarm/message-links';
import { openUrl } from '../../lib/browser/open-url';
import { openFileInRightPanel } from '../right-panel/right-panel-store';
import { useToastStore } from '../../stores/toast-store';
import type { FileStatResult } from '../../../shared/types';


export interface MarkupCtx {
  tasks: readonly MarkupTask[];
  agents: readonly string[];
  roleOf: (label: string) => SwarmRole | undefined;
  onOpenTask?: (taskId: string) => void;
  rootPath?: string;
}

export const MarkupContext = React.createContext<MarkupCtx>({ tasks: [], agents: [], roleOf: () => undefined });

export function pathParts(text: string): React.ReactNode[] {
  const parts = text.split(/(?<=[\\/])/);
  return parts.map((p, j) => (
    <React.Fragment key={j}>{p}{j < parts.length - 1 && <wbr />}</React.Fragment>
  ));
}

function toneVar(tone: string): React.CSSProperties {
  return { ['--span-tone' as string]: tone };
}

const pathStats = new Map<string, { at: number; result: Promise<FileStatResult> }>();
function statPath(path: string, fresh = false): Promise<FileStatResult> {
  const normalised = path.replace(/\\/g, '/');
  const key = /^[A-Za-z]:/.test(normalised) ? normalised.toLowerCase() : normalised;
  const cached = pathStats.get(key);
  if (!fresh && cached && Date.now() - cached.at < 15_000) return cached.result;
  const result = window.spalestudio.fsStat(path);
  pathStats.set(key, { at: Date.now(), result });
  if (pathStats.size > 256) pathStats.delete(pathStats.keys().next().value!);
  void result.catch(() => { if (pathStats.get(key)?.result === result) pathStats.delete(key); });
  return result;
}

const PathSpan: React.FC<{ text: string }> = ({ text }) => {
  const { rootPath } = useContext(MarkupContext);
  const link = classifyMessageLink(text, rootPath);
  const path = link?.kind === 'path' ? link.path : undefined;
  const [exists, setExists] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    setExists(undefined);
    setError(undefined);
    if (path) void statPath(path).then((stat) => {
      if (alive && stat.exists) setExists(path);
    }).catch((err: unknown) => {
      if (alive) setError(`Cannot check path: ${String(err)}`);
    });
    return () => { alive = false; };
  }, [path]);
  if (!path || exists !== path) return <span className="ssc-path" title={error}>{pathParts(text)}</span>;
  const open = async () => {
    try {
      const stat = await statPath(path, true);
      if (!stat.exists) { setExists(undefined); throw new Error(`Path no longer exists: ${path}`); }
      if (stat.isDirectory) window.spalestudio.fsReveal(path);
      else openFileInRightPanel(path, rootPath);
    } catch (err) { useToastStore.getState().addToast('error', `Could not open path: ${String(err)}`); }
  };
  return <button type="button" className="ssc-path ssc-link" title={text} onClick={() => { void open(); }}>{pathParts(text)}</button>;
};

export const Spans: React.FC<{ spans: readonly Span[] }> = ({ spans }) => {
  const ctx = useContext(MarkupContext);
  return (
    <>
      {spans.map((s, i) => {
        switch (s.kind) {
          case 'text': return <React.Fragment key={i}>{s.text}</React.Fragment>;
          case 'strong': return <strong key={i}><Spans spans={s.spans} /></strong>;
          case 'em': return <em key={i}><Spans spans={s.spans} /></em>;
          case 'code': return <code key={i} className="ssc-tick">{s.text}</code>;
          case 'path': return <PathSpan key={i} text={s.text} />;
          case 'link': return <button key={i} type="button" className="ssc-link" onClick={() => openUrl(s.url)}>{s.text}</button>;
          case 'mention': {
            const role = s.known ? ctx.roleOf(s.label) : undefined;
            return <span key={i} className="ssc-at" style={role ? toneVar(roleColor(role)) : undefined}>@{s.label}</span>;
          }
          case 'task': {
            const tone = s.status && s.status in TASK_META ? TASK_META[s.status as keyof typeof TASK_META].tone : 'var(--text-secondary)';
            const title = s.resolved ? `${s.text} · ${s.id}` : s.id;
            const settled = s.status === 'done' || s.status === 'cancelled' ? '' : undefined;
            if (!ctx.onOpenTask) return <span key={i} className="ssc-task" data-settled={settled} style={toneVar(tone)} title={title}>{s.text}</span>;
            return (
              <button key={i} type="button" className="ssc-task" data-settled={settled} style={toneVar(tone)} title={title} onClick={() => ctx.onOpenTask?.(s.id)}>{s.text}</button>
            );
          }
          default: return null;
        }
      })}
    </>
  );
};

export const Blocks: React.FC<{ blocks: readonly Block[] }> = ({ blocks }) => (
  <>
    {blocks.map((b, i) => {
      switch (b.kind) {
        case 'headline': return <p key={i} className="ssc-lede"><Spans spans={b.spans} /></p>;
        case 'para': return <p key={i}><Spans spans={b.spans} /></p>;
        case 'code': return <pre key={i} className="ssc-code">{b.text}</pre>;
        case 'list': return b.ordered
          ? <ol key={i} className="ssc-items">{b.items.map((it, j) => <li key={j}><Spans spans={it} /></li>)}</ol>
          : <ul key={i} className="ssc-items">{b.items.map((it, j) => <li key={j}><Spans spans={it} /></li>)}</ul>;
        default: return null;
      }
    })}
  </>
);
