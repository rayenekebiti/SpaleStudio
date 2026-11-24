import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { browserTarget, openUrl } from '../../lib/browser/open-url';
import { browserWebUrl } from '../../lib/browser/web-url';
import { renderMarkdown } from '../../lib/sanitize-html';
import { useDestinationStore } from '../../stores/destination-store';
import { workAreaEmpty } from '../../stores/open-workspaces-store';
import {
  changesWords, dayWords, clockWords, nextWords, problemAdvice, problemKind, scheduleHasEnded,
  type FolderChanges,
} from './agenda';
import { ROUTINE_PROMPT_MAX, cadenceWords, statusWords, targetWords, type Routine } from './cadence';
import { NO_FOLLOW_UP, setFollowUp, settleFollowUp, useFollowUps } from './follow-ups';
import { RUNS_KEPT, runsFor, type RunLine, type RunRecord } from './run-log';
import {
  canMarkReviewed, lineWords, resultNote, resultTitle, runPhase, waitingRuns,
  type RunPhase,
} from './run-signal';


const COMMITS_READ = 50;

async function readChanges(folder: string, sinceMs: number): Promise<FolderChanges | null> {
  const api = window.spalestudio;
  const [status, log] = await Promise.all([api.gitGetStatus(folder), api.gitGetLog(folder, COMMITS_READ)]);
  if (!status || !Array.isArray(status.files) || !Array.isArray(log)) return null;
  const commits = log.filter((c) => Date.parse(c.date) >= sinceMs).length;
  return { commits, commitsCapped: commits >= COMMITS_READ, uncommitted: status.files.length };
}

function useFolderChanges(folder: string, sinceMs: number | null): FolderChanges | null {
  const [changes, setChanges] = useState<FolderChanges | null>(null);
  useEffect(() => {
    setChanges(null);
    if (!folder || sinceMs === null) return undefined;
    let current = true;
    const read = () => {
      readChanges(folder, sinceMs).then(
        (next) => { if (current) setChanges(next); },
        () => { if (current) setChanges(null); },
      );
    };
    read();
    window.addEventListener('focus', read);
    return () => { current = false; window.removeEventListener('focus', read); };
  }, [folder, sinceMs]);
  return changes;
}

const RunRow: React.FC<{
  line: RunLine;
  phase: RunPhase;
  now: number;
  open: boolean;
  waiting: boolean;
  isTerminalOpen: (line: RunLine) => boolean;
  busy: boolean;
  onRead: () => void;
  onOpenTerminal: (id: string) => void;
  onOpenSwarm: (workspaceId: string) => void;
}> = ({ line, phase, now, open, waiting, isTerminalOpen, busy, onRead, onOpenTerminal, onOpenSwarm }) => {
  const nothingRan = line.outcome === 'missed' || line.outcome === 'skipped';
  const heldBack = !!line.heldFor;
  const trouble = line.outcome === 'failed' || (nothingRan && !heldBack) || phase === 'stopped' || phase === 'gone';
  const terminal = line.sessionId;
  const day = dayWords(line.atMs, now);
  const when = `${nothingRan && !heldBack ? `Seen ${/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day}` : day} ${clockWords(line.atMs, false)}`;
  return (
    <li className={`rt-run${open ? ' rt-run-open' : ''}`}>
      <span className="rt-run-when" title={`${day} at ${clockWords(line.atMs)}`}>{when}</span>
      <span className={`rt-run-what${trouble ? ' rt-run-trouble' : ''}`}>{lineWords(line, phase)}</span>
      <span className="rt-run-links">
        {waiting ? <span className="rt-run-waiting">To review</span> : null}
        {phase !== 'none' && !open ? <button type="button" className="rt-link" onClick={onRead}>Read</button> : null}
        {nothingRan ? null : terminal ? (
          isTerminalOpen(line)
            ? <button type="button" className="rt-link" disabled={busy} onClick={() => onOpenTerminal(terminal)}>Open terminal</button>
            : <span className="rt-run-gone">Terminal closed</span>
        ) : line.workspaceId ? (
          <button type="button" className="rt-link" disabled={busy} onClick={() => onOpenSwarm(line.workspaceId as string)}>Open swarm</button>
        ) : null}
      </span>
    </li>
  );
};

function openResultLink(href: string): void {
  if (!browserWebUrl(href)) return;
  const inApp = browserTarget() === 'app' && !workAreaEmpty();
  if (inApp) useDestinationStore.getState().close();
  openUrl(href, inApp ? 'app' : 'system');
}

const ResultText: React.FC<{ text: string }> = ({ text }) => {
  const html = useMemo(() => renderMarkdown(text, { localFiles: true, inert: true }), [text]);
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const link = (e.target as Element).closest('a');
    if (!link) return;
    e.preventDefault();
    openResultLink(link.getAttribute('href') ?? '');
  };
  return <div className="rt-result-text" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
};

interface FollowUpState {
  text: string;
  sending: boolean;
  error: string | null;
  setText: (text: string) => void;
  send: () => void;
}

const FollowUp: React.FC<{ state: FollowUpState; disabled: boolean }> = ({ state, disabled }) => {
  const { text, sending, error, setText, send } = state;
  return (
    <form className="rt-followup" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <textarea
        className="rt-control rt-textarea" rows={2} aria-label="Follow-up" placeholder="Send a follow-up"
        value={text} disabled={disabled || sending} maxLength={ROUTINE_PROMPT_MAX}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }}
      />
      <button type="submit" className="rt-btn" disabled={disabled || sending || !text.trim()}>
        {sending ? 'Sending…' : 'Send'}
      </button>
      {error ? <p className="rt-note rt-schedule-error" role="alert">{error}</p> : null}
    </form>
  );
};

const RunResult: React.FC<{
  line: RunLine;
  phase: RunPhase;
  now: number;
  note: string;
  alive: boolean;
  others: number;
  busy: boolean;
  onReviewed: () => void;
  onAllReviewed: () => void;
  followUp: FollowUpState;
  onOpenTerminal: (id: string) => void;
  onOpenSwarm: (workspaceId: string) => void;
  isTerminalOpen: (line: RunLine) => boolean;
  sectionRef: React.RefObject<HTMLElement>;
}> = ({ line, phase, now, note, alive, others, busy, onReviewed, onAllReviewed, followUp, onOpenTerminal, onOpenSwarm, isTerminalOpen, sectionRef }) => {
  const text = line.end?.text ?? null;
  const at = line.end?.atMs ?? line.atMs;
  const running = phase === 'running';
  const terminal = line.sessionId;
  return (
    <section ref={sectionRef} tabIndex={-1} className="rt-result" aria-label={resultTitle(phase)}>
      <header className="rt-result-head">
        <h3 className="rt-section-title">{resultTitle(phase)}</h3>
        <span className="rt-result-when">
          {`${dayWords(at, now)} ${clockWords(at, false)}${line.end?.from ? ` · ${line.end.from}` : ''}`}
        </span>
        {terminal && isTerminalOpen(line) ? (
          <button type="button" className="rt-link" disabled={busy} onClick={() => onOpenTerminal(terminal)}>Open terminal</button>
        ) : line.workspaceId ? (
          <button type="button" className="rt-link" disabled={busy} onClick={() => onOpenSwarm(line.workspaceId as string)}>Open swarm</button>
        ) : null}
        {canMarkReviewed(line, phase) ? (
          <button type="button" className="rt-btn rt-btn-primary" onClick={onReviewed}>Mark reviewed</button>
        ) : line.reviewedAtMs ? <span className="rt-result-reviewed">Reviewed</span> : null}
      </header>
      {line.asked ? <p className="rt-result-asked">{`You asked: ${line.asked}`}</p> : null}
      {text ? <ResultText text={text} /> : <p className="rt-result-note">{note}</p>}
      {line.end?.cut ? <p className="rt-note">Only the start of this result was kept.</p> : null}
      {line.report && line.end?.kind !== 'finished' ? (
        <div className="rt-result-report">
          <p className="rt-result-note">{`Latest from ${line.report.from}, ${clockWords(line.report.atMs, false)}`}</p>
          <ResultText text={line.report.text} />
          {line.report.cut ? <p className="rt-note">Only the start of this report was kept.</p> : null}
        </div>
      ) : null}
      {others > 0 ? (
        <p className="rt-note">
          {others === 1 ? '1 more run is waiting.' : `${others} more runs are waiting.`}
          <button type="button" className="rt-link rt-link-inline" onClick={onAllReviewed}>Mark all reviewed</button>
        </p>
      ) : null}
      {running ? null : alive ? (
        <FollowUp state={followUp} disabled={busy} />
      ) : (
        <p className="rt-note">
          {line.workspaceId ? 'The swarm is not running' : 'Its terminal is closed'}, so a follow-up has nowhere to go. Run now starts a new run.
        </p>
      )}
    </section>
  );
};

interface Props {
  routine: Routine;
  now: number;
  resolvedTarget: string | null;
  mark?: React.ReactNode;
  picture?: React.ReactNode;
  role?: string;
  settings?: string | null;
  cliName: string;
  cliNameOf: (cli: string) => string;
  signalNote?: string | null;
  folder: string;
  runs: readonly RunRecord[];
  busy: boolean;
  starting: boolean;
  isTerminalOpen: (line: RunLine) => boolean;
  isAlive: (line: RunLine) => boolean;
  onBack: () => void;
  onToggle: (enabled: boolean) => void;
  onRun: () => void;
  onOpenTerminal: (id: string) => void;
  onOpenSwarm: (workspaceId: string) => void;
  onMarkReviewed: (ids: string[]) => void;
  onFollowUp: (line: RunLine, text: string) => Promise<string | null>;
  onEdit: () => void;
  onDelete: () => void;
}

export const RoutineSheet: React.FC<Props> = ({
  routine, now, resolvedTarget, mark, picture, role, settings, cliName, cliNameOf, signalNote, folder, runs, busy, starting, isTerminalOpen, isAlive,
  onBack, onToggle, onRun, onOpenTerminal, onOpenSwarm, onMarkReviewed, onFollowUp, onEdit, onDelete,
}) => {
  const status = statusWords(routine, now);
  const stateWords = starting ? 'Starting…' : status.tone === 'error' || (routine.enabled && status.tone === 'plain') ? null : status.text;
  const kind = problemKind(routine.lastError);
  const advice = problemAdvice(kind);
  const endedOnce = scheduleHasEnded(routine, now);
  const lines = useMemo(() => runsFor(routine, runs, resolvedTarget), [routine, runs, resolvedTarget]);
  const read = lines.map((line) => ({ line, phase: runPhase(line, isAlive(line), now) }));
  const waiting = waitingRuns(read);
  const ranAtMs = lines.find((line) => line.outcome !== 'skipped' && line.outcome !== 'missed')?.atMs ?? null;
  const changes = useFolderChanges(folder, ranAtMs);
  const target = routine.target;
  const lost = lines.reduce((total, line) => total + (line.lost ?? 0), 0);

  const followUp = useFollowUps((all) => all[routine.id]) ?? NO_FOLLOW_UP;

  const [chosenId, setChosenId] = useState<string | null>(followUp.lineId);
  const shown = read.find(({ line }) => line.id === chosenId)
    ?? waiting[0]
    ?? read.find(({ phase }) => phase !== 'none')
    ?? null;
  const others = shown ? waiting.filter(({ line }) => line.id !== shown.line.id) : [];
  const shownNote = shown ? resultNote(shown.line, shown.phase, !shown.line.workspaceId && shown.line.cli ? cliNameOf(shown.line.cli) : cliName, now) : '';

  const resultRef = useRef<HTMLElement>(null);
  const focusAfter = useRef<'result' | 'composer' | null>(null);
  useEffect(() => {
    const where = focusAfter.current;
    if (!where) return;
    focusAfter.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const composer = where === 'composer' ? resultRef.current?.querySelector('textarea') : null;
    (composer ?? resultRef.current)?.focus();
  });

  const write = (line: RunLine, text: string) => {
    setChosenId(line.id);
    setFollowUp(routine.id, { text, lineId: line.id });
  };
  const send = async (line: RunLine) => {
    const { text, sending } = followUp;
    if (sending || !text.trim()) return;
    setFollowUp(routine.id, { sending: true, error: null });
    setChosenId(null);
    const problem = await onFollowUp(line, text);
    focusAfter.current = 'composer';
    settleFollowUp(routine.id, { sending: false, error: problem, text: problem ? text : '', lineId: problem ? line.id : null });
    if (problem) setChosenId(line.id);
  };

  return (
    <article className="rt-sheet" aria-label={routine.name}>
      <div className="rt-sheet-body">
        <button type="button" className="rt-back" data-rt-keep="back" onClick={onBack}>
          <ArrowLeft size={13} aria-hidden="true" />
          All Buds
        </button>

        <div className="rt-sheet-who">
          {picture}
          <div className="rt-sheet-names">
            <div className="rt-sheet-name">
              {mark ? <span className="rt-mark">{mark}</span> : null}
              <h2 className="rt-sheet-title">{routine.name}</h2>
            </div>
            {role ? <p className="rt-sheet-role">{role}</p> : null}
          </div>
        </div>
        {stateWords ? <p className="rt-sheet-state">{stateWords}</p> : null}
        {routine.lastError ? (
          <div className="rt-problem">
            <strong>{routine.lastError}</strong>
            {advice ? <span>{advice}</span> : null}
          </div>
        ) : null}

        {shown ? (
          <RunResult
            key={shown.line.id} line={shown.line} phase={shown.phase} now={now} note={shownNote}
            alive={isAlive(shown.line)} others={others.length} busy={busy} isTerminalOpen={isTerminalOpen} sectionRef={resultRef}
            onReviewed={() => { focusAfter.current = 'result'; setChosenId(shown.line.id); onMarkReviewed([shown.line.id]); }}
            onAllReviewed={() => { focusAfter.current = 'result'; setChosenId(shown.line.id); onMarkReviewed(waiting.map(({ line }) => line.id)); }}
            followUp={{
              text: followUp.text, sending: followUp.sending, error: followUp.error,
              setText: (text) => write(shown.line, text), send: () => { void send(shown.line); },
            }}
            onOpenTerminal={onOpenTerminal} onOpenSwarm={onOpenSwarm}
          />
        ) : null}

        <dl className="rt-facts">
          <dt>Brief</dt>
          <dd><p className="rt-prompt">{routine.prompt}</p></dd>
          <dt>Next</dt>
          <dd>{nextWords(routine, now)}</dd>
          <dt>Schedule</dt>
          <dd>{cadenceWords(routine.cadence)}</dd>
          <dt>Runs with</dt>
          <dd>
            {target.kind === 'space' ? cliName : targetWords(target, resolvedTarget)}
            {target.kind === 'swarm' ? (
              <button type="button" className="rt-link rt-link-inline" disabled={busy} onClick={() => onOpenSwarm(target.workspaceId)}>Open swarm</button>
            ) : null}
            {signalNote && signalNote !== shownNote ? <span className="rt-fact-note">{signalNote}</span> : null}
          </dd>
          <dt>Works in</dt>
          <dd><span className="rt-path rt-path-only">{folder || 'Wherever a new terminal starts.'}</span></dd>
          {settings ? (
            <>
              <dt>Set to</dt>
              <dd>{settings}</dd>
            </>
          ) : null}
        </dl>

        <section className="rt-runs" aria-label="Runs">
          <h3 className="rt-section-title">Runs</h3>
          {lines.length === 0 ? (
            <p className="rt-note">It has not run yet.</p>
          ) : (
            <ul className="rt-run-list">
              {read.map((entry) => (
                <RunRow
                  key={entry.line.id} line={entry.line} phase={entry.phase} now={now} busy={busy}
                  open={entry.line.id === shown?.line.id} waiting={waiting.includes(entry)} isTerminalOpen={isTerminalOpen}
                  onRead={() => { focusAfter.current = 'result'; setChosenId(entry.line.id); }}
                  onOpenTerminal={onOpenTerminal} onOpenSwarm={onOpenSwarm}
                />
              ))}
            </ul>
          )}
          {changes ? (
            <p className="rt-changes" title={folder}>
              <span>In its folder since the last run started:</span> {changesWords(changes)}
            </p>
          ) : null}
          <p className="rt-note">
            {changes ? 'Folder counts include any other work done there. ' : ''}
            {`This computer keeps the last ${RUNS_KEPT} runs and the results you have not reviewed.`}
          </p>
          {lost > 0 ? (
            <p className="rt-note" role="note">
              {lost === 1 ? '1 older result was dropped before you read it.' : `${lost} older results were dropped before you read them.`}
            </p>
          ) : null}
        </section>
      </div>

      <footer className="rt-sheet-foot">
        <button
          type="button" className="rt-btn rt-btn-primary" disabled={busy} aria-busy={starting || undefined} data-rt-keep="sheet:run"
          title="Runs once now. The schedule stays as it is." onClick={onRun}
        >
          {starting ? 'Starting…' : 'Run now'}
        </button>
        <button
          type="button" className="rt-btn" disabled={busy || endedOnce} data-rt-keep="sheet:toggle"
          title={endedOnce ? 'Edit the Bud to choose a future date.' : undefined}
          onClick={() => onToggle(!routine.enabled)}
        >
          {routine.enabled ? 'Pause' : 'Resume'}
        </button>
        <button type="button" className="rt-btn" disabled={busy} data-rt-keep="sheet:edit" onClick={onEdit}>Edit</button>
        <button type="button" className="rt-btn rt-btn-danger" disabled={busy} data-rt-keep="sheet:delete" onClick={onDelete}>Delete…</button>
      </footer>
    </article>
  );
};
