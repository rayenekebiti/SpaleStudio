import React, { useEffect, useState } from 'react';
import type { SwarmRecord } from '../../lib/swarm/types';
import { ROLE_LABEL } from '../../lib/swarm/types';
import type { SwarmPrepareStep } from '../../lib/swarm/swarm-events';
import { CheckMark, RoleMark, SwarmMark, roleColor } from './SwarmMarks';
import { useSwarmStyles } from './swarm-styles';


export type LaunchStepState = 'pending' | 'running' | 'done' | 'failed';

export interface LaunchProgress {
  startedAt: number;
  steps: Partial<Record<SwarmPrepareStep, { state: LaunchStepState; detail?: string }>>;
  spawn: Record<string, { label: string; state: LaunchStepState; detail?: string }>;
  createDone: boolean;
  createDoneAt?: number;
  failed?: string;
  failedAt?: number;
}

const STEP_WORDS: Record<Exclude<SwarmPrepareStep, 'spawn'>, { title: string; doing: string; done: string; failed: string }> = {
  folder: { title: 'Working folder', doing: 'mailbox, scripts, board…', done: 'in place', failed: 'not prepared' },
  trust: { title: 'Folder trust', doing: 'answer the window…', done: 'trusted', failed: 'not granted' },
  memory: { title: 'SpaleMemory', doing: 'connecting…', done: 'connected', failed: 'not connected' },
};

function agentWord(status: string): string {
  switch (status) {
    case 'spawning': return 'starting…';
    case 'running': return 'answered';
    case 'idle': return 'ready';
    case 'error': return 'could not start';
    case 'done': return 'finished';
    default: return status;
  }
}

const Mark: React.FC<{ state: LaunchStepState | 'standby' }> = ({ state }) => (
  <span className={`ssr-mark is-${state}`} aria-hidden="true">
    {state === 'done' ? <CheckMark size={12} strokeWidth={2} /> : state === 'failed' ? '×' : null}
  </span>
);

export const SwarmLaunchScreen: React.FC<{ swarm: SwarmRecord; progress: LaunchProgress; onOpenAnyway?: () => void }> = ({ swarm, progress, onOpenAnyway }) => {
  useSwarmStyles();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const seconds = Math.max(0, Math.round((now - progress.startedAt) / 1000));

  const stepOrder: Array<Exclude<SwarmPrepareStep, 'spawn'>> = ['folder', ...(progress.steps.trust ? ['trust' as const] : []), 'memory'];
  const launched = swarm.agents.filter((a) => a.status !== 'standby');
  const standby = swarm.agents.filter((a) => a.status === 'standby');
  const stepState = (step: Exclude<SwarmPrepareStep, 'spawn'>): LaunchStepState => {
    const s = progress.steps[step];
    if (!s) return 'pending';
    return s.state === 'start' as string ? 'running' : (s.state as LaunchStepState);
  };
  const agentState = (a: SwarmRecord['agents'][number]): LaunchStepState => {
    const sp = progress.spawn[a.id];
    if (a.status === 'error' || sp?.state === 'failed') return 'failed';
    if (!sp) return 'pending';
    if (a.status === 'running' || a.status === 'idle') return 'done';
    return 'running';
  };

  const units = stepOrder.map(stepState).concat(launched.map(agentState));
  const doneUnits = units.filter((u) => u === 'done').length;
  const percent = units.length === 0 ? 0 : Math.round((doneUnits / units.length) * 100);
  const failed = progress.failed
    ?? stepOrder.map((s) => progress.steps[s]).find((s) => s?.state === 'failed')?.detail
    ?? launched.map((a) => progress.spawn[a.id]).find((s) => s?.state === 'failed')?.detail
    ?? (units.includes('failed') ? 'The launch stopped.' : undefined);
  const phase = failed ? 'The launch stopped.'
    : stepState('folder') !== 'done' ? 'Laying down the working folder…'
      : stepState('trust') === 'running' ? 'Allow the folder in the window that opened…'
        : stepState('memory') !== 'done' ? 'Connecting SpaleMemory…'
          : launched.some((a) => agentState(a) !== 'done') ? 'Starting the agents…'
            : 'Opening the board…';

  return (
    <div className="ssr-frame" role="status" aria-live="polite" aria-label={`Preparing ${swarm.name}`}>
      <div className="ssr-sheet">
        <div className="ssr-head">
          <SwarmMark size={16} strokeWidth={1.6} className="ssr-swarm" />
          <h2 className="ssr-title">Preparing {swarm.name}</h2>
          <span className="ssr-clock">{seconds}s</span>
          <p className="ssr-phase">{phase}</p>
        </div>

        <div className="ssr-tape" role="progressbar" aria-label="Launch progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          {units.map((unit, i) => <i key={i} className={`ssr-cell is-${unit}${failed ? ' is-stopped' : ''}`} />)}
        </div>
        <div className="ssr-tally">
          <span>{doneUnits} of {units.length}</span>
          {onOpenAnyway && !failed && !progress.createDone && seconds >= 60 && stepState('trust') !== 'running' && (
            <button type="button" className="ssr-link" onClick={onOpenAnyway}>The launch is not answering. Open the board</button>
          )}
        </div>

        {failed && <p className="ssr-alert" role="alert">{failed}</p>}

        <ul className="ssr-setup">
          {stepOrder.map((step) => {
            const st = stepState(step);
            const w = STEP_WORDS[step];
            const detail = progress.steps[step]?.detail;
            return (
              <li key={step} className={`ssr-step is-${st}`}>
                <Mark state={st} />
                <span className="ssr-label">{w.title}</span>
                <span className="ssr-cap" title={detail}>{st === 'done' ? w.done : st === 'failed' ? w.failed : st === 'running' ? w.doing : ''}</span>
              </li>
            );
          })}
        </ul>

        <div className="ssr-crew">
          <ul className="ssr-roster">
            {launched.map((a) => {
              const st = agentState(a);
              const sp = progress.spawn[a.id];
              return (
                <li key={a.id} className={`ssr-agent is-${st}`}>
                  <Mark state={st} />
                  <span className="ssr-who"><RoleMark role={a.role} size={13} /><span className="ssr-label">{a.label}</span></span>
                  <span className="ssr-meta">
                    <em className="ssr-role" style={{ color: roleColor(a.role) }}>{ROLE_LABEL[a.role]}</em>
                    <em className="ssr-cli">{a.agentType}</em>
                  </span>
                  <span className="ssr-cap" title={sp?.detail}>{sp?.state === 'failed' && sp.detail ? sp.detail : st === 'pending' ? '' : agentWord(a.status)}</span>
                </li>
              );
            })}
            {standby.map((a) => (
              <li key={a.id} className="ssr-agent is-standby">
                <Mark state="standby" />
                <span className="ssr-who"><RoleMark role={a.role} size={13} /><span className="ssr-label">{a.label}</span></span>
                <span className="ssr-meta">
                  <em className="ssr-role" style={{ color: roleColor(a.role) }}>{ROLE_LABEL[a.role]}</em>
                </span>
                <span className="ssr-cap">on standby</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
};
