import React from 'react';
import { ExternalLink, Pencil, Play, Trash2 } from 'lucide-react';
import { agendaClock, scheduleHasEnded } from './agenda';
import { cadenceWords, statusWords, targetWords, type Routine } from './cadence';
import type { AgentFace } from './run-signal';


interface Props {
  routine: Routine;
  now: number;
  resolvedTarget: string | null;
  busy: boolean;
  starting: boolean;
  mark?: React.ReactNode;
  picture?: React.ReactNode;
  face?: AgentFace;
  selected?: boolean;
  showDay?: boolean;
  onOpen?: () => void;
  onToggle: (enabled: boolean) => void;
  onRun: () => void;
  onOpenLast: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export const RoutineRow: React.FC<Props> = ({
  routine, now, resolvedTarget, busy, starting, mark, picture, face, selected = false, showDay = false,
  onOpen, onToggle, onRun, onOpenLast, onEdit, onDelete,
}) => {
  const status = statusWords(routine, now);
  const endedOnce = scheduleHasEnded(routine, now);
  const detail = `${targetWords(routine.target, resolvedTarget)} · ${cadenceWords(routine.cadence)}`;
  const error = status.tone === 'error' ? status.text : null;
  const word = starting ? 'Starting…' : face?.status ?? (error ? null : status.text);
  const waiting = !starting && !!face?.waiting.length;
  const tone = waiting ? 'waiting' : starting || face?.status ? 'plain' : status.tone;
  const when = agendaClock(routine, now);
  const brief = routine.prompt.replace(/\s+/g, ' ').trim();
  const resting = !waiting && !starting && !face?.running;

  return (
    <li className={`rt-row${selected ? ' rt-row-selected' : ''}`}>
      <button
        type="button" className={`rt-row-open${picture ? ' rt-row-open-bud' : ''}`} disabled={!onOpen} onClick={onOpen} data-rt-keep={`open:${routine.id}`}
        aria-current={selected ? 'true' : undefined}
        aria-label={[`${routine.name}, ${detail}.`, word, error, face?.last].filter(Boolean).join(' ')}
      >
        <span className="rt-row-time">
          {when ? when.time : null}
          {when && showDay ? <small>{when.day}</small> : null}
        </span>
        {picture ? <span className={`rt-row-bud${resting ? ' rt-row-bud-rest' : ''}`}>{picture}</span> : null}
        <span className="rt-row-text">
          <span className="rt-row-who">
            {mark ? <span className="rt-mark">{mark}</span> : null}
            <strong title={routine.name}>{routine.name}</strong>
          </span>
          {word ? <span className={`rt-status rt-status-${tone}`}>{word}</span> : null}
          <span className="rt-row-brief" title={brief}>{brief}</span>
          {face ? <span className="rt-row-detail" title={face.last}>{face.last}</span> : null}
          {error ? <span className="rt-status rt-status-error">{error}</span> : null}
        </span>
      </button>

      <button
        type="button"
        role="switch"
        aria-checked={routine.enabled}
        aria-label={endedOnce ? `Schedule ended for ${routine.name}` : routine.enabled ? `Pause ${routine.name}` : `Resume ${routine.name}`}
        title={endedOnce ? 'Edit the Bud to choose a future date.' : undefined}
        className="rt-switch"
        data-rt-keep={`switch:${routine.id}`}
        disabled={busy || endedOnce}
        onClick={() => onToggle(!routine.enabled)}
      >
        <span aria-hidden="true" />
      </button>

      <div className="rt-actions">
        <button
          type="button" className="rt-icon-btn" disabled={busy} data-rt-keep={`run:${routine.id}`}
          aria-label={`Run ${routine.name} now`} aria-busy={starting || undefined}
          title={starting ? 'Starting…' : 'Run now'} onClick={onRun}
        >
          <Play size={12} aria-hidden="true" />
        </button>
        {routine.lastSessionId ? (
          <button
            type="button" className="rt-icon-btn" disabled={busy} data-rt-keep={`last:${routine.id}`}
            aria-label={`Open the last run of ${routine.name}`} title="Open last run" onClick={onOpenLast}
          >
            <ExternalLink size={12} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button" className="rt-icon-btn" disabled={busy} data-rt-keep={`edit:${routine.id}`}
          aria-label={`Edit ${routine.name}`} title="Edit Bud" onClick={onEdit}
        >
          <Pencil size={12} aria-hidden="true" />
        </button>
        <button
          type="button" className="rt-icon-btn rt-icon-danger" disabled={busy} data-rt-keep={`delete:${routine.id}`}
          aria-label={`Delete ${routine.name}…`} title="Delete Bud" onClick={onDelete}
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
};
