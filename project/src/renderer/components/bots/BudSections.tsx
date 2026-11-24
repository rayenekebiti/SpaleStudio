import React, { useEffect, useMemo, useState } from 'react';
import { Pause, Play, RotateCw, X } from 'lucide-react';
import { addNote, addRoutine, adoptRoutine, forgetNote, removeRoutine, runRoutineNow, toggleRoutine } from '../../lib/bots/bots';
import { whenWords } from '../../lib/bots/routine-model';
import { NOTE_MAX, type Bot } from '../../lib/bots/bot-model';
import { useRoutinesStore } from '../routines/routines-store';
import { cadenceWords, type Routine } from '../routines/cadence';
import './bots.css';


const nextWords = (at: number): string => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

export const BudRoutines: React.FC<{ bot: Bot }> = ({ bot }) => {
  const [when, setWhen] = useState('');
  const [what, setWhat] = useState('');
  const [error, setError] = useState('');
  const olderAll = useRoutinesStore((s) => s.collection?.routines);
  const older = useMemo<Routine[]>(() => (olderAll ?? []).filter((routine) => routine.enabled && routine.prompt.trim()), [olderAll]);
  useEffect(() => { void Promise.resolve().then(() => useRoutinesStore.getState().refresh()).catch(() => { }); }, [bot.id]);
  const takeOver = async (routineId: string) => {
    const old = older.find((routine) => routine.id === routineId);
    if (!old) return;
    const problem = adoptRoutine(bot.id, old);
    setError(problem ?? '');
    if (!problem) await useRoutinesStore.getState().setEnabled(old.id, false).catch(() => false);
  };
  const add = () => {
    const problem = addRoutine(bot.id, when, what);
    setError(problem ?? '');
    if (!problem) { setWhen(''); setWhat(''); }
  };
  return (
    <div className="bot-field bot-routines" data-bot-routines>
      <span>Routines</span>
      {bot.routines.length === 0
        ? <small>None yet. Ask {bot.name} in the chat ("every weekday at 8, tell me what changed"), or add one here.</small>
        : <ul>{bot.routines.map((routine) => (
          <li key={routine.id} className={routine.enabled ? undefined : 'is-paused'} data-routine={routine.name}>
            <div><b>{routine.instruction}</b>
              <small>{whenWords(routine.when)}{!routine.enabled ? ', paused' : routine.nextAt ? `, next ${nextWords(routine.nextAt)}` : ''}</small></div>
            <button type="button" aria-label={`Run now: ${routine.name}`} title="Run it now, in the chat" onClick={() => { void runRoutineNow(bot.id, routine.id); }}><Play size={12} /></button>
            <button type="button" aria-label={`${routine.enabled ? 'Pause' : 'Resume'}: ${routine.name}`} title={routine.enabled ? 'Pause' : 'Resume from now'} onClick={() => toggleRoutine(bot.id, routine.id)}>{routine.enabled ? <Pause size={12} /> : <RotateCw size={12} />}</button>
            <button type="button" aria-label={`Delete routine: ${routine.name}`} title="Delete this routine" onClick={() => removeRoutine(bot.id, routine.id)}><X size={12} /></button>
          </li>
        ))}</ul>}
      <div className="bot-routine-add">
        <input className="bot-routine-when" value={when} placeholder="weekdays 08:00" aria-label="When the routine runs" spellCheck={false}
          onChange={(event) => { setWhen(event.target.value); setError(''); }} />
        <input value={what} placeholder="What it should do" aria-label="What the routine does"
          onChange={(event) => { setWhat(event.target.value); setError(''); }}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} />
        <button type="button" disabled={!when.trim() || !what.trim()} onClick={add}>Add</button>
      </div>
      {older.length > 0 && (
        <label className="bot-routine-older">
          <span>Hand over one from Routines</span>
          <select value="" aria-label="Hand over a routine" onChange={(event) => { if (event.target.value) void takeOver(event.target.value); }}>
            <option value="">Choose a routine…</option>
            {older.map((routine) => <option key={routine.id} value={routine.id}>{routine.name}, {cadenceWords(routine.cadence)}</option>)}
          </select>
          <small>{bot.name} runs it here from now on, and the old one is paused in Routines.</small>
        </label>
      )}
      {error
        ? <small className="bot-routine-error" role="alert">{error}</small>
        : <small>When: daily 08:00, weekdays 08:00, weekly mon 09:00, monthly 1 09:00, every 2h, once 2026-11-14 15:30, or in 20m.</small>}
    </div>
  );
};

export const BudMemory: React.FC<{ bot: Bot }> = ({ bot }) => {
  const [note, setNote] = useState('');
  const add = () => { if (note.trim()) { addNote(bot.id, note); setNote(''); } };
  return (
    <div className="bot-field bot-memory" data-bot-memory>
      <span>Memory</span>
      {bot.notes.length === 0
        ? <small>Nothing yet. {bot.name} writes things down as you work, and you can add one here.</small>
        : <ul>{bot.notes.map((entry) => (
          <li key={entry.id}><span>{entry.text}</span>
            <button type="button" aria-label={`Forget: ${entry.text}`} title="Forget this" onClick={() => forgetNote(bot.id, entry.id)}><X size={12} /></button></li>
        ))}</ul>}
      <div className="bot-note-add">
        <input value={note} maxLength={NOTE_MAX} placeholder={`Something ${bot.name} should always know`} aria-label="Add to memory"
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} />
        <button type="button" disabled={!note.trim()} onClick={add}>Add</button>
      </div>
    </div>
  );
};
