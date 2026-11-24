import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePairStore } from '../../stores/pair-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { pairController } from '../../lib/pair/controller';
import { beginPairActivity } from '../../lib/pair/interjection-owner';
import type { SpacePair } from '../../lib/pair/types';
import { PAIR_MAX_MESSAGE } from '../../lib/pair/types';
import { parseMessage } from '../../lib/swarm/message-markup';
import { Blocks } from '../common/Markup';
import { ensureSwarmStyles } from '../swarm/swarm-styles';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import { openFileInRightPanel } from '../right-panel/right-panel-store';
import { ensureReviewStyles } from './review-styles';
import { absPath, armedBySentence, buildReviewModel, type PairNames, type ReviewRoundView } from './review-model';


type InterjectTo = 'reviewer' | 'main' | 'both';

interface Interjection {
  at: number;
  to: InterjectTo;
  text: string;
}

const TO_WORD: Record<InterjectTo, string> = {
  reviewer: 'to the reviewer',
  main: 'to the main agent',
  both: 'to both',
};

function useNames(pair: SpacePair | null): PairNames {
  const names = useCliNames();
  const sessions = useTerminalStore((s) => s.sessions);
  return useMemo(() => {
    const nameOf = (sessionId: string, fallback: string): string => {
      const t = sessions.find((x) => x.id === sessionId);
      if (!t) return fallback;
      if (t.type === 'agent' && t.cliId) return cliDisplayName(t.cliId, names);
      return t.name || fallback;
    };
    return {
      main: pair ? nameOf(pair.mainSessionId, 'The main agent') : 'The main agent',
      reviewer: pair ? nameOf(pair.reviewerSessionId, 'the reviewer') : 'the reviewer',
    };
  }, [pair, sessions, names]);
}

const Round: React.FC<{
  round: ReviewRoundView;
  cwd: string;
  onRecordVerdict: ((verdict: 'approve' | 'changes') => void) | null;
}> = ({ round, cwd, onRecordVerdict }) => (
  <section className="rvp-round">
    <div className="rvp-round-line">
      <span>{round.line}</span>
      {round.verdict && (
        <em className="rvp-verdict" data-tone={round.verdict.tone ?? undefined}>{round.verdict.word}</em>
      )}
    </div>

    <div className="rvp-entry">
      <span className="rvp-label">Sent</span>
      <div className="rvp-entry-body">
        {round.summary && <p className="rvp-said">{round.summary}</p>}
        {round.files.map((f) => (
          <button
            key={f.path}
            type="button"
            className="rvp-file"
            title={`Open ${f.path}`}
            onClick={() => openFileInRightPanel(absPath(cwd, f.path), cwd)}
          >
            <span className="rvp-path">{f.path}</span>
            <em>{f.word}</em>
          </button>
        ))}
        {round.moreFiles > 0 && <p className="rvp-more">…and {round.moreFiles} more — the patch lists them all</p>}
      </div>
    </div>

    {(round.verdictNote || round.noVerdict) && (
      <div className="rvp-entry">
        <span className="rvp-label">Reviewer</span>
        <div className="rvp-entry-body rvp-note">
          {round.verdictNote
            ? <Blocks blocks={parseMessage(round.verdictNote, { tasks: [], agents: [] })} />
            : <p className="rvp-quiet">reviewed, no verdict recorded</p>}
          {round.noVerdict && !round.verdict && onRecordVerdict && (
            <div className="rvp-controls">
              <button type="button" className="rvp-link" onClick={() => onRecordVerdict('approve')}>Mark approved</button>
              <button type="button" className="rvp-link" onClick={() => onRecordVerdict('changes')}>Mark changes requested</button>
            </div>
          )}
        </div>
      </div>
    )}

    {round.mainResponse && (
      <div className="rvp-entry">
        <span className="rvp-label">Main</span>
        <div className="rvp-entry-body">
          <p className="rvp-said">{round.mainResponse}</p>
        </div>
      </div>
    )}
  </section>
);

export const ReviewPane: React.FC<{ workspaceId: string | null }> = ({ workspaceId }) => {
  useEffect(() => { ensureReviewStyles(); ensureSwarmStyles(); }, []);

  const key = workspaceId ?? 'default';
  useEffect(() => { usePairStore.getState().loadWorkspace(key); }, [key]);
  const pair = usePairStore((s) => s.pairs[key] ?? null);
  const names = useNames(pair);

  const [text, setText] = useState('');
  const [to, setTo] = useState<InterjectTo>('reviewer');
  const [sent, setSent] = useState<Interjection[]>([]);
  const [footNote, setFootNote] = useState<string | null>(null);

  const model = useMemo(() => (pair ? buildReviewModel(pair, names) : null), [pair, names]);
  const lastRound = pair?.rounds.length ? pair.rounds[pair.rounds.length - 1] : undefined;
  const armed = armedBySentence(lastRound);

  const send = useCallback(async () => {
    const body = text.trim();
    if (!body || !pair) return;
    const release = beginPairActivity(pair.workspaceId);
    if (!release) { setFootNote('A reviewed Pair interjection is being delivered. Your text is kept.'); return; }
    try {
    const targets = to === 'both'
      ? [pair.reviewerSessionId, pair.mainSessionId]
      : to === 'main' ? [pair.mainSessionId] : [pair.reviewerSessionId];
    let delivered = 0;
    for (const id of targets) {
      try {
        const r = await window.spalestudio.agentBusSend(id, body);
        if (r?.ok) delivered += 1;
        else if (r?.error) console.warn('[review] bus refused:', r.error);
      } catch (e) {
        console.warn('[review] agent bus unavailable:', e);
      }
    }
    if (delivered > 0) {
      setSent((l) => [...l, { at: Date.now(), to, text: body }]);
      setText('');
      setFootNote(delivered < targets.length ? 'One of the two could not be reached over the agent bus.' : null);
    } else {
      setFootNote('The agent bus did not take the message - type it in the tile instead.');
    }
    } finally { release(); }
  }, [text, to, pair]);

  if (!pair || !model) {
    return (
      <div className="rvp">
        <div className="rvp-empty">
          <b>No pair here</b>
          <span>
            Launch a workspace with the Pair preset — one agent writes, the
            other reads it back when the first one finishes — and this pane
            holds their review thread.
          </span>
        </div>
      </div>
    );
  }

  const paused = pair.status === 'paused';
  const settled = pair.status === 'approved' || pair.status === 'capped';
  const canAsk = pair.status === 'working' || pair.status === 'changes-requested';

  return (
    <div className="rvp">
      <div className="rvp-scroll">
        <h2 className="rvp-head">{model.head}</h2>
        <p className="rvp-state">{model.state}</p>
        {armed && <p className="rvp-signal">{armed}</p>}
        <div className="rvp-controls">
          {settled ? (
            <button type="button" className="rvp-link" onClick={() => void pairController.rearm(key)}>
              Start another loop
            </button>
          ) : (
            <button
              type="button"
              className="rvp-link"
              onClick={() => (paused ? pairController.resume(key) : pairController.pause(key))}
            >
              {paused ? 'Resume' : 'Pause'}
            </button>
          )}
          <button
            type="button"
            className="rvp-link"
            disabled={!canAsk}
            title={canAsk ? undefined : 'A review is already underway, or the loop is settled'}
            onClick={() => void pairController.requestReviewNow(key)}
          >
            Ask for a review now
          </button>
        </div>

        {model.rounds.map((r) => (
          <Round
            key={r.n}
            round={r}
            cwd={pair.cwd}
            onRecordVerdict={
              pair.status === 'reviewing' && r.n === pair.round
                ? (verdict) => void pairController.recordVerdict(key, verdict, '')
                : null
            }
          />
        ))}

        {sent.map((m) => (
          <div key={m.at} className="rvp-you">
            <span className="rvp-label">You</span>
            <p>{m.text} <em>{TO_WORD[m.to]}</em></p>
          </div>
        ))}
      </div>

      <div className="rvp-foot">
        <input
          className="rvp-input"
          value={text}
          maxLength={PAIR_MAX_MESSAGE}
          placeholder="Say something to the pair…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void send(); }}
        />
        <select
          className="rvp-to"
          value={to}
          aria-label="Who to send it to"
          onChange={(e) => setTo(e.target.value as InterjectTo)}
        >
          <option value="reviewer">to the reviewer</option>
          <option value="main">to the main agent</option>
          <option value="both">to both</option>
        </select>
      </div>
      {footNote && <p className="rvp-foot-note">{footNote}</p>}
    </div>
  );
};
