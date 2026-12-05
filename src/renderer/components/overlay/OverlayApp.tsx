import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Clock, Terminal as TerminalIcon } from 'lucide-react';
import { stripAnsi, permissionPatternFor, idlePatternFor } from '../../../shared/agent-clis';
import { parseAgentPrompt } from '../../../shared/agent-prompt';
import type { BusAgent } from '../../../shared/types';


const TAIL = 4;
const QUIET_MS = 2500;

interface AgentView {
  id: string;
  name: string;
  cliId?: string;
  cwd: string;
  lines: string[];
  lastAt: number;
  question: string | null;
}

export const OverlayApp: React.FC = () => {
  const [now, setNow] = useState(() => new Date());
  const [agents, setAgents] = useState<BusAgent[]>([]);
  const [interactive, setInteractive] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const buffers = useRef<Map<string, { lines: string[]; lastAt: number; question: string | null }>>(new Map());
  const [, bump] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void window.spalestudio.agentBusList?.()
        .then((list) => { if (alive) setAgents(list ?? []); })
        .catch(() => { });
    };
    load();
    const t = setInterval(load, 4000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  useEffect(() => {
    const off = window.spalestudio.onTerminalData?.((id: string, data: string) => {
      const clean = stripAnsi(data);
      if (!clean.trim()) return;

      const entry = buffers.current.get(id) ?? { lines: [], lastAt: 0, question: null };
      const incoming = clean.split(/\r?\n/).filter((l) => l.trim());
      entry.lines = [...entry.lines, ...incoming].slice(-TAIL);
      entry.lastAt = Date.now();

      const recent = entry.lines.join('\n');
      const cli = agents.find((a) => a.id === id)?.cliId;
      entry.question = permissionPatternFor(cli).test(recent)
        ? (parseAgentPrompt(recent)?.question ?? 'Waiting for your answer')
        : null;

      buffers.current.set(id, entry);
      return undefined;
    });
    return off;
  }, [agents]);

  useEffect(() => {
    const t = setInterval(() => bump((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => window.spalestudio.onOverlayInteractive?.((next: boolean) => setInteractive(next)), []);
  useEffect(() => window.spalestudio.onOverlayHint?.((accelerator) => setHint(accelerator)), []);

  const views: AgentView[] = useMemo(() => agents.map((a) => {
    const buf = buffers.current.get(a.id);
    return {
      id: a.id,
      name: a.name,
      cliId: a.cliId,
      cwd: a.cwd,
      lines: buf?.lines ?? [],
      lastAt: buf?.lastAt ?? 0,
      question: buf?.question ?? null,
    };
  }), [agents, now]);

  const waiting = views.filter((v) => v.question).length;

  if (hint) {
    return (
      <div className="ov ov--hint">
        <div className="ov-hint">
          <span className="ov-hint-mark">S</span>
          <span className="ov-hint-text">
            Press <kbd>{hint}</kbd> for the SpaleStudio overlay
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={`ov${interactive ? ' ov--interactive' : ''}`}>
      <div className="ov-head">
        <span className="ov-clock">
          <Clock size={13} />
          {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
        <span className="ov-mark">SpaleStudio</span>
        {interactive && (
          <span className="ov-back">
            Back to your game
            {hint && <small>{hint}</small>}
          </span>
        )}
      </div>

      <div className={interactive ? 'ov-body' : 'ov-loose'}>
      {waiting > 0 && (
        <div className="ov-alert">
          <AlertCircle size={13} />
          {waiting === 1 ? 'One agent is waiting on you' : `${waiting} agents are waiting on you`}
        </div>
      )}

      {!views.length && (
        <div className="ov-empty">
          <TerminalIcon size={14} /> No agents running
        </div>
      )}

      <ul className="ov-list">
        {views.map((v) => {
          const idle = !v.lastAt || Date.now() - v.lastAt > QUIET_MS;
          const state = v.question ? 'waiting' : idle ? 'idle' : 'working';
          return (
            <li className={`ov-agent ov-agent--${state}`} key={v.id}>
              <div className="ov-agent-head">
                <span className="ov-dot" />
                <span className="ov-name">{v.name}</span>
                <span className="ov-state">{state}</span>
              </div>
              {v.question ? (
                <div className="ov-question">{v.question}</div>
              ) : (
                <div className="ov-lines">
                  {v.lines.length
                    ? v.lines.map((l, i) => <div className="ov-line" key={i}>{l.slice(0, 120)}</div>)
                    : <div className="ov-line ov-line--quiet">…</div>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      </div>
    </div>
  );
};

export default OverlayApp;
