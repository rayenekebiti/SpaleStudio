import React, { useCallback, useEffect, useState } from 'react';
import { isSwarmMemoryNotesEnabled, setSwarmMemoryNotesEnabled } from '../../lib/swarm/memory-keeper';
import { isSwarmDebugEnabled, setSwarmDebugEnabled } from '../../lib/swarm/debug-log';
import {
  BUDGET_CHOICES, getBudgetMinutes, setBudgetMinutes,
  isAutoCompleteEnabled, setAutoCompleteEnabled,
  isStuckAutoStopEnabled, setStuckAutoStopEnabled,
  isRespawnOnMailEnabled, setRespawnOnMailEnabled,
  isLazyWorkersEnabled, setLazyWorkersEnabled,
  loadMemoryDistillationMode, saveMemoryDistillationMode, memoryDistillationMode,
  type MemoryDistillationMode,
} from '../../lib/swarm/guardrails';


function budgetLabel(minutes: number): string {
  if (minutes === 0) return 'Unlimited';
  if (minutes < 60) return `${minutes} min`;
  const h = minutes / 60;
  return `${h % 1 === 0 ? h : h.toFixed(1)} h`;
}

export const SwarmGuardrailsSection: React.FC = () => {
  const [budget, setBudget] = useState(getBudgetMinutes);
  const [autoComplete, setAutoComplete] = useState(isAutoCompleteEnabled);
  const [stuckStop, setStuckStop] = useState(isStuckAutoStopEnabled);
  const [respawn, setRespawn] = useState(isRespawnOnMailEnabled);
  const [lazy, setLazy] = useState(isLazyWorkersEnabled);
  const [debug, setDebug] = useState(isSwarmDebugEnabled);
  const [memoryNotes, setMemoryNotes] = useState(isSwarmMemoryNotesEnabled);
  const [distillation, setDistillation] = useState<MemoryDistillationMode>('off');
  const [memorySettingsBusy, setMemorySettingsBusy] = useState(true);
  const [memorySettingsError, setMemorySettingsError] = useState('');

  useEffect(() => {
    let cancelled = false;
    loadMemoryDistillationMode().then((mode) => {
      if (!cancelled) setDistillation(mode);
    }).catch((error: unknown) => {
      if (!cancelled) setMemorySettingsError(`Could not read the memory setting: ${String(error)}`);
    }).finally(() => { if (!cancelled) setMemorySettingsBusy(false); });
    return () => { cancelled = true; };
  }, []);

  const pickDistillation = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = memoryDistillationMode(e.target.value);
    setMemorySettingsBusy(true);
    setMemorySettingsError('');
    try {
      await saveMemoryDistillationMode(next);
      setDistillation(next);
    } catch (error) {
      setMemorySettingsError(`Could not save the memory setting: ${String(error)}`);
    } finally { setMemorySettingsBusy(false); }
  };

  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith('spale.swarm.')) return;
      setBudget(getBudgetMinutes());
      setAutoComplete(isAutoCompleteEnabled());
      setStuckStop(isStuckAutoStopEnabled());
      setRespawn(isRespawnOnMailEnabled());
      setLazy(isLazyWorkersEnabled());
      setDebug(isSwarmDebugEnabled());
      setMemoryNotes(isSwarmMemoryNotesEnabled());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const pickBudget = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const n = Number(e.target.value);
    setBudgetMinutes(n);
    setBudget(n);
  }, []);

  const toggle = (
    label: string, desc: string, on: boolean, set: (v: boolean) => void, persist: (v: boolean) => void, aria: string,
  ) => (
    <div className="settings-row">
      <div>
        <div className="settings-row-label">{label}</div>
        <div className="settings-row-desc">{desc}</div>
      </div>
      <button
        className={`toggle ${on ? 'active' : ''}`}
        onClick={() => { persist(!on); set(!on); }}
        role="switch"
        aria-checked={on}
        aria-label={aria}
      />
    </div>
  );

  return (
    <>
      <div className="settings-group-label">Swarm rules</div>
      <p className="settings-page-note">
        These apply while agents work, and you can change any of them during a run.
      </p>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Run time limit</div>
          <div className="settings-row-desc">
            No limit unless you pick one: a swarm runs until its work is done or you stop it. With a limit, the coordinator hears at 75 %, every agent at 90 %, and when the time is up the agents finish what they are writing and close.
          </div>
        </div>
        <select
          className="settings-select"
          value={String(BUDGET_CHOICES.includes(budget) ? budget : 0)}
          onChange={pickBudget}
          aria-label="Run time limit"
        >
          {BUDGET_CHOICES.map((m) => <option key={m} value={String(m)}>{budgetLabel(m)}</option>)}
        </select>
      </div>

      {toggle(
        'Open workers only when they get work',
        'Builders, reviewers and custom workers wait on standby until they have a task, which keeps memory free. Off by default: every agent CLI opens at launch and waits for its work.',
        lazy, setLazy, setLazyWorkersEnabled, 'Toggle opening workers only when they get work',
      )}
      {toggle(
        'Finish the swarm when the work is done',
        'Once all tasks are done and the agents are quiet, Studio checks with the coordinator one time and closes the mission. Terminals stay open for your next message.',
        autoComplete, setAutoComplete, setAutoCompleteEnabled, 'Toggle finishing the swarm when the work is done',
      )}
      {toggle(
        'Close agents that go silent',
        'A worker that holds a task and prints nothing through three reminders is closed, and the task can go to another agent. Off: Studio tells you instead.',
        stuckStop, setStuckStop, setStuckAutoStopEnabled, 'Toggle closing agents that go silent',
      )}
      {toggle(
        'Reopen closed agents when mail arrives',
        'Mail for an agent whose CLI has exited starts it again and, where the CLI allows, picks up its conversation. Agents still open read it in their own terminal. Two tries at most without progress.',
        respawn, setRespawn, setRespawnOnMailEnabled, 'Toggle reopening closed agents when mail arrives',
      )}
      {toggle(
        'Write each run into SpaleMemory',
        'One note per run, written from facts only: the goal, each finished task with the sentence its worker sent, mission updates, escalations and the outcome. It links to the project\'s note. No model, no tokens, nothing written until there is something to say, and never a second copy.',
        memoryNotes, setMemoryNotes, setSwarmMemoryNotesEnabled, 'Toggle writing each run into SpaleMemory',
      )}
      {toggle(
        'Save a debug log',
        'Keeps local diagnostics in .spalecontest/swarms/<scope>/debug.log: wake attempts, resource slots, status changes and failures, with agent names and times. It never holds chat, prompts, terminal text or file contents. Starts at once.',
        debug, setDebug, setSwarmDebugEnabled, 'Toggle saving a debug log',
      )}
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Distill memory with a model</div>
          <div className="settings-row-desc">
            Off by default: swarm notes and a linked index of Raw notes are saved without spending model tokens.
            Your original notes stay in every mode, and Distill now runs the model whenever you ask.
          </div>
          {memorySettingsError && <div role="alert" className="settings-row-desc">{memorySettingsError}</div>}
        </div>
        <select className="settings-select" value={distillation} onChange={pickDistillation}
          disabled={memorySettingsBusy} aria-label="Distill memory with a model">
          <option value="off">Off (no model tokens)</option>
          <option value="swarm-end">Only when a swarm ends</option>
          <option value="always">After sessions and swarms</option>
        </select>
      </div>
    </>
  );
};
