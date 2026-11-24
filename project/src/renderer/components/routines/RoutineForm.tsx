import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentCliCapabilities } from '../../../shared/types';
import { effortOptions, modelOptions, permissionOptions, type BudOption } from './bud-launch';
import { MARKS } from './worlds/marks';
import { Mark, WorldStage } from './worlds/WorldStage';
import { CREW, budById, budFromName, freeName, nameKey, type BudChoice, type BudId, type BudTell } from './buds';
import {
  CADENCE_PRESETS, ROUTINE_NAME_MAX, ROUTINE_PROMPT_MAX,
  cadenceWords, cadenceError, canSave, matchingPreset, nextRun, plainLabel, sameCadence, weekAhead,
  type Cadence, type Routine, type RoutineTarget,
} from './cadence';
import type { RoutineDraft } from './routines-bridge';
import { CustomSchedule } from './CustomSchedule';
import { cadenceFromScheduleDraft, scheduleDraftFromCadence } from './custom-schedule';
import type { FormValues, HeldDraft } from './form-draft';
import { swarmElsewhere } from './swarm-place';


export interface SwarmChoice {
  workspaceId: string;
  name: string;
  rootPath?: string;
}

export interface CliChoice {
  id: string;
  name: string;
}

interface Props {
  editing: Routine | null;
  swarms: SwarmChoice[];
  clis: CliChoice[];
  defaultCwd: string;
  defaultCwdLabel: string;
  signalNoteFor?: (cli: string) => string | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (draft: RoutineDraft, choice: BudChoice) => void;
  start?: { bud?: BudId; brief?: string } | null;
  choice?: BudChoice;
  caps?: Readonly<Record<string, AgentCliCapabilities>>;
  onCli?: (cli: string) => void;
  takenNames?: readonly string[];
  left?: HeldDraft | null;
  onDraft?: (draft: HeldDraft | null) => void;
}

function folderLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return (cut >= 0 ? trimmed.slice(cut + 1) : trimmed) || trimmed;
}

function whenWords(atMs: number, seconds: boolean): string {
  try {
    return new Date(atMs).toLocaleString('en', {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false,
    });
  } catch {
    return new Date(atMs).toISOString();
  }
}

const Tile: React.FC<{ kind: keyof typeof MARKS.tiles; label: string; note?: React.ReactNode; children: React.ReactNode }> = ({ kind, label, note, children }) => (
  <div className={`tile t-${kind}`} role="group" aria-label={label}>
    <span className="t-l"><Mark svg={MARKS.tiles[kind]} />{label}</span>
    <div className="t-v">{children}</div>
    {note}
  </div>
);

const dayWords = (startMs: number, today: boolean) => (
  today ? 'Today' : new Date(startMs).toLocaleDateString('en', { weekday: 'short' })
);

const hourWords = (atMs: number) => new Date(atMs).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false });

const WeekAhead: React.FC<{ cadence: Cadence; now: number }> = ({ cadence, now }) => {
  const days = weekAhead(cadence, now);
  const nextDay = days.findIndex((day) => day.runs.length > 0);
  return (
    <ol className="week" aria-label="The next seven days">
      {days.map((day, i) => {
        const runs = day.runs.length;
        return (
          <li key={day.startMs} data-on={runs > 0 ? 'true' : undefined} data-next={i === nextDay ? 'true' : undefined}>
            <span>{dayWords(day.startMs, i === 0)}</span>
            <b>{new Date(day.startMs).getDate()}</b>
            <span>{runs === 0 ? 'No run' : runs === 1 ? hourWords(day.runs[0]) : `${runs} runs`}</span>
          </li>
        );
      })}
    </ol>
  );
};

function Choices<T extends string>({ options, value, disabled, onChange }: {
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  disabled: boolean;
  onChange: (id: T) => void;
}): React.ReactElement {
  return (
    <div className="chips seg" role="group">
      {options.map((o) => (
        <button key={o.id} type="button" className="chip" aria-pressed={o.id === value} disabled={disabled} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const withCurrent = (options: BudOption[], value: string): BudOption[] => (
  !value || options.some((o) => o.id === value) ? options : [...options, { id: value, label: value }]
);

const TELL_OPTIONS: ReadonlyArray<{ id: BudTell | ''; label: string }> = [
  { id: '', label: 'Always' },
  { id: 'problems', label: 'Only problems' },
  { id: 'never', label: 'Never' },
];

const NONE_TAKEN: readonly string[] = [];

function freshValues({ editing, swarms, clis, defaultCwd, start, choice, takenNames }: Pick<Props, 'editing' | 'swarms' | 'clis' | 'defaultCwd' | 'start' | 'choice'> & { takenNames: readonly string[] }): FormValues {
  const budId = editing ? choice?.bud ?? budFromName(editing.name) : start?.bud ?? CREW[0].id;
  const bud = budById(budId);
  const cadence = editing?.cadence ?? CADENCE_PRESETS[1].cadence;
  const customDraft = scheduleDraftFromCadence(cadence, Date.now());
  return {
    budId,
    kind: editing?.target.kind ?? 'space',
    swarmId: editing?.target.kind === 'swarm' ? editing.target.workspaceId : swarms[0]?.workspaceId ?? '',
    cli: editing?.target.kind === 'space' ? editing.target.cli : clis[0]?.id ?? '',
    cwd: editing?.target.kind === 'space' ? editing.target.cwd : defaultCwd,
    name: editing?.name ?? freeName(bud.name, takenNames),
    prompt: editing ? editing.prompt : start?.brief ?? bud.brief,
    namedByHand: !!editing,
    briefByHand: false,
    model: choice?.model ?? '',
    effort: choice?.effort ?? '',
    permissions: choice?.permissions ?? '',
    tell: choice?.tell ?? '',
    cadence,
    custom: !!editing && matchingPreset(editing.cadence) === null && editing.cadence.kind !== 'interval',
    initialCustomDraft: customDraft,
    customDraft,
  };
}

export const RoutineForm: React.FC<Props> = ({
  editing, swarms, clis, defaultCwd, defaultCwdLabel, signalNoteFor, busy, error, onCancel, onSubmit,
  start, choice, caps, onCli, takenNames = NONE_TAKEN, left, onDraft,
}) => {
  const [first] = useState<FormValues>(() => left?.values ?? freshValues({ editing, swarms, clis, defaultCwd, start, choice, takenNames }));
  const [budId, setBudId] = useState(first.budId);
  const bud = budById(budId);
  const [kind, setKind] = useState(first.kind);
  const [swarmId, setSwarmId] = useState(first.swarmId);
  const [cli, setCli] = useState(first.cli);
  const [cwd, setCwd] = useState(first.cwd);
  const [name, setName] = useState(first.name);
  const [prompt, setPrompt] = useState(first.prompt);
  const [namedByHand, setNamedByHand] = useState(first.namedByHand);
  const [briefByHand, setBriefByHand] = useState(first.briefByHand);
  const [model, setModel] = useState(first.model);
  const [effort, setEffort] = useState(first.effort);
  const [permissions, setPermissions] = useState(first.permissions);
  const [tell, setTell] = useState(first.tell);
  const [cadence, setCadence] = useState(first.cadence);
  const [custom, setCustom] = useState(first.custom);
  const [initialCustomDraft] = useState(first.initialCustomDraft);
  const [customDraft, setCustomDraft] = useState(first.customDraft);
  const [now, setNow] = useState(Date.now);

  const values: FormValues = {
    budId, kind, swarmId, cli, cwd, name, prompt, namedByHand, briefByHand, model, effort, permissions, tell, cadence, custom, initialCustomDraft, customDraft,
  };
  const written = JSON.stringify(values);
  const base = useRef(left?.base ?? written);
  useEffect(() => {
    onDraft?.(written === base.current ? null : { routine: editing, base: base.current, values });
  }, [written]);

  const nameField = useRef<HTMLInputElement>(null);
  const briefField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { nameField.current?.focus(); }, []);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(timer); }, []);
  const customResult = cadenceFromScheduleDraft(customDraft, now);
  let selectedCadence = custom ? customResult.cadence : cadence;
  if (custom && editing?.cadence.kind === 'clock' && !editing.cadence.startDate
    && selectedCadence?.kind === 'clock' && customDraft.date === initialCustomDraft.date) {
    const { startDate: _startDate, ...unchangedStart } = selectedCadence;
    selectedCadence = unchangedStart;
  }
  const unchangedOnce = editing?.cadence.kind === 'once' && selectedCadence?.kind === 'once' && sameCadence(editing.cadence, selectedCadence);
  const scheduleError = unchangedOnce ? null : custom ? customResult.error : cadenceError(cadence, now);

  const savedSwarm = editing?.target.kind === 'swarm' ? editing.target : null;
  const missingSwarm = savedSwarm && !swarms.some((s) => s.workspaceId === savedSwarm.workspaceId) ? savedSwarm : null;
  const onMissingSwarm = !!missingSwarm && swarmId === missingSwarm.workspaceId;
  const missingId = missingSwarm?.workspaceId;
  const elsewhere = useMemo(() => !!missingId && swarmElsewhere(missingId), [missingId]);

  const target = useMemo<RoutineTarget | null>(() => {
    if (kind === 'swarm') {
      if (onMissingSwarm) return missingSwarm;
      const found = swarms.find((s) => s.workspaceId === swarmId);
      if (!found) return null;
      return { kind: 'swarm', workspaceId: found.workspaceId, label: found.name };
    }
    if (!cli) return null;
    const label = cwd.trim() ? folderLabel(cwd) : defaultCwdLabel;
    return { kind: 'space', cli, cwd: cwd.trim(), label: `${clis.find((c) => c.id === cli)?.name ?? cli} · ${label}` };
  }, [kind, swarmId, swarms, onMissingSwarm, missingSwarm, cli, cwd, clis, defaultCwdLabel]);

  const preset = matchingPreset(cadence);
  const standInName = editing?.name ?? freeName(bud.name, takenNames);
  const savedName = name.trim() || standInName;
  const nameClash = takenNames.some((taken) => nameKey(taken) === nameKey(savedName));
  const ready = !busy && !!selectedCadence && !scheduleError && !nameClash && canSave({ name: savedName, prompt, target });
  const preview = selectedCadence && !scheduleError ? nextRun(selectedCadence, now) : 0;
  const moving = selectedCadence?.kind === 'interval';
  const nextWords = preview > 0
    ? `${editing && !editing.enabled ? 'When enabled: next run' : 'Next run'} ${whenWords(preview, !moving)}, on this computer's clock (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`
    : null;
  const swarmFolder = swarms.find((s) => s.workspaceId === swarmId)?.rootPath ?? '';
  const signalNote = kind === 'space' && cli ? signalNoteFor?.(cli) ?? null : null;

  useEffect(() => { if (kind === 'space' && cli) onCli?.(cli); }, [kind, cli, onCli]);
  const cliCaps = kind === 'space' ? caps?.[cli] : undefined;
  const models = withCurrent(modelOptions(cliCaps), model);
  const efforts = withCurrent(effortOptions(cliCaps, model), effort);
  const permissionRows = kind === 'space' && cli ? permissionOptions(cli) : [];

  function chooseCli(next: string): void {
    setCli(next);
    setModel('');
    setEffort('');
    setPermissions('');
  }

  function chooseModel(next: string): void {
    setModel(next);
    if (!effortOptions(cliCaps, next).some((o) => o.id === effort)) setEffort('');
  }

  function pickBud(id: BudId): void {
    setBudId(id);
    const next = budById(id);
    if (!namedByHand) setName(freeName(next.name, takenNames));
    if (!editing && !briefByHand) setPrompt(next.brief);
  }

  function trySuggestion(text: string): void {
    const line = `${text}.`;
    const typed = briefByHand && !!prompt.trim();
    if (typed && prompt.split('\n').includes(line)) return;
    const field = briefField.current;
    field?.focus();
    if (typed) field?.setSelectionRange(prompt.length, prompt.length);
    else field?.select();
    const words = typed ? `${prompt.endsWith('\n') ? '' : '\n'}${line}` : line;
    if (!field || !document.execCommand('insertText', false, words)) setPrompt(typed ? `${prompt}${words}`.slice(0, ROUTINE_PROMPT_MAX) : line);
    setBriefByHand(typed);
  }

  const scheduleWords = selectedCadence && !scheduleError ? cadenceWords(selectedCadence) : 'once its time is set';
  const swarmName = onMissingSwarm && missingSwarm ? plainLabel(missingSwarm.label) : swarms.find((s) => s.workspaceId === swarmId)?.name;
  const runsWith = kind === 'swarm' ? `the swarm ${swarmName ?? ''}`.trim() : clis.find((c) => c.id === cli)?.name ?? cli;
  const place = kind === 'space' && cwd.trim() ? ` in ${folderLabel(cwd)}` : '';

  async function chooseFolder(): Promise<void> {
    try {
      const picked = await window.spalestudio.selectDirectory();
      if (picked) setCwd(picked);
    } catch { }
  }

  const briefNote = kind === 'space'
    ? 'Used on every run. An untrusted folder asks first.'
    : swarms.length > 0 && !onMissingSwarm ? 'Used on every run. A stopped swarm stays off.' : 'Used on every run.';

  const tries = (
    <div className="d-tries">
      {bud.tries.map((text, place) => (
        <button key={text} type="button" className="d-try" disabled={busy} onClick={() => trySuggestion(text)}>
          <Mark svg={MARKS.tries[budId][place]} />
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
  const briefArea = (
    <textarea
      ref={briefField} id="routine-prompt" className="d-area" rows={3} value={prompt} disabled={busy} spellCheck={false}
      maxLength={ROUTINE_PROMPT_MAX}
      onChange={(e) => {
        setPrompt(e.currentTarget.value);
        if (!(e.nativeEvent as InputEvent).inputType?.startsWith('history')) setBriefByHand(true);
      }}
    />
  );
  const triesFirst = budId === 'scoot' || budId === 'miumiu';
  const briefPart = (
    <section className="d-brief">
      <label className="d-q" htmlFor="routine-prompt">What should it do?</label>
      {triesFirst ? tries : briefArea}
      {triesFirst ? briefArea : tries}
      <p className="d-note">{briefNote}</p>
      {error ? (
        <div className="rt-feedback rt-feedback-error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
    </section>
  );

  const whenPart = (
    <section className="d-when" aria-label="When">
      <div className="d-whenhead">
        <span className="d-q">When</span>
        <div className="chips" role="group">
          {preset === null && cadence.kind === 'interval' ? (
            <button type="button" className="chip" aria-pressed={!custom} disabled={busy} onClick={() => setCustom(false)}>
              {`Current: ${cadenceWords(cadence)}`}
            </button>
          ) : null}
          {CADENCE_PRESETS.map((p) => (
            <button
              key={p.id} type="button" className="chip"
              aria-pressed={!custom && sameCadence(p.cadence, cadence)} disabled={busy}
              onClick={() => { setCadence(p.cadence); setCustomDraft(scheduleDraftFromCadence(p.cadence, now)); setCustom(false); }}
            >
              {p.title}
            </button>
          ))}
          <button type="button" className="chip" aria-pressed={custom} disabled={busy} onClick={() => setCustom(true)}>Custom</button>
        </div>
      </div>
      <div className="d-custom" id="dcustom" hidden={!custom}>
        {custom ? <CustomSchedule value={customDraft} onChange={setCustomDraft} disabled={busy} /> : null}
      </div>
      {scheduleError ? <p className="d-note rt-schedule-error" role="alert">{scheduleError}</p>
        : !nextWords ? <p className="d-note" role="status">This one-time schedule has ended. Choose a future date to schedule it again.</p> : null}
      {selectedCadence && !scheduleError ? <WeekAhead cadence={selectedCadence} now={now} /> : null}
    </section>
  );

  const swarmNote = kind === 'swarm' ? (
    swarms.length === 0 && !missingSwarm ? (
      <p className="t-note">No swarm has been created yet, so there is nothing to send to.</p>
    ) : onMissingSwarm ? (
      <p className="t-note" role="note">
        {elsewhere
          ? 'That swarm is in another project. This Bud runs while that project is open.'
          : `That swarm was deleted, so this Bud cannot run. ${swarms.length > 0 ? 'Choose another swarm or One CLI.' : 'Move it to One CLI.'}`}
      </p>
    ) : null
  ) : signalNote ? <p className="t-note" role="note">{signalNote}</p> : null;

  const setPart = (
    <section className="d-set" aria-label="How it runs">
      <Tile kind="runs" label="Runs with" note={swarmNote}>
        <div className="chips" role="group">
          <button type="button" className="chip" aria-pressed={kind === 'space'} disabled={busy} onClick={() => setKind('space')}>
            One CLI
          </button>
          <button
            type="button" className="chip" aria-pressed={kind === 'swarm'}
            disabled={busy || (swarms.length === 0 && !missingSwarm)} onClick={() => setKind('swarm')}
          >
            A swarm
          </button>
        </div>
        {kind === 'space' ? (
          <select className="t-select" value={cli} disabled={busy} aria-label="Which CLI" onChange={(e) => chooseCli(e.target.value)}>
            {clis.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        ) : swarms.length > 0 || missingSwarm ? (
          <select className="t-select" value={swarmId} disabled={busy} aria-label="Which swarm" onChange={(e) => setSwarmId(e.target.value)}>
            {missingSwarm ? (
              <option value={missingSwarm.workspaceId}>{`${plainLabel(missingSwarm.label)} (${elsewhere ? 'another project' : 'deleted'})`}</option>
            ) : null}
            {swarms.map((s) => (
              <option key={s.workspaceId} value={s.workspaceId}>{s.name}</option>
            ))}
          </select>
        ) : null}
      </Tile>

      {models.length > 0 ? (
        <Tile kind="model" label="Model">
          <select className="t-select" value={model} disabled={busy} aria-label="Model" onChange={(e) => chooseModel(e.target.value)}>
            <option value="">CLI default</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </Tile>
      ) : null}

      {efforts.length > 0 ? (
        <Tile kind="effort" label="Effort">
          <Choices options={[{ id: '', label: 'Default' }, ...efforts]} value={effort} disabled={busy} onChange={setEffort} />
        </Tile>
      ) : null}

      {permissionRows.length > 1 ? (
        <Tile kind="perm" label="Permissions" note={permissions === 'full' ? <p className="t-note" id="pnote" role="note">It acts without asking on every run, with nobody watching.</p> : null}>
          <Choices options={permissionRows} value={permissions} disabled={busy} onChange={setPermissions} />
        </Tile>
      ) : null}

      <Tile kind="folder" label="Folder">
        {kind === 'swarm' ? (
          <p className="t-note">{swarmFolder || 'The folder of the swarm.'}</p>
        ) : (
          <button type="button" className="t-path" disabled={busy} onClick={() => void chooseFolder()}>
            <span>{cwd.trim() || 'Where a new terminal would start'}</span>
            <i>{cwd.trim() ? 'Change' : 'Choose'}</i>
          </button>
        )}
      </Tile>

      <Tile kind="tell" label="Tell me">
        <Choices options={TELL_OPTIONS} value={tell} disabled={busy} onChange={setTell} />
      </Tile>
      <Mark svg={MARKS.trail} />
    </section>
  );

  return (
    <form
      className="rt-form rt-form-world"
      aria-label={editing ? `Edit ${editing.name}` : 'New Bud'}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || !target || !selectedCadence || (!unchangedOnce && cadenceError(selectedCadence, Date.now()))) return;
        onSubmit(
          { name: savedName, prompt: prompt.trim(), cadence: selectedCadence, target, enabled: editing?.enabled ?? true },
          {
            bud: budId,
            ...(kind === 'space' && model ? { model } : {}),
            ...(kind === 'space' && effort ? { effort } : {}),
            ...(kind === 'space' && permissions ? { permissions } : {}),
            ...(tell ? { tell } : {}),
          },
        );
      }}
    >
      <WorldStage
        bud={budId} screen="form" onBud={(id) => { if (!busy) pickBud(id); }}
        go={(
          <>
            <button type="button" className="cancel" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="submit" className="start" disabled={!ready}>
              <span>{busy ? 'Saving…' : editing ? 'Save Bud' : `Create ${savedName}`}</span>
              <Mark svg={MARKS.go} />
            </button>
          </>
        )}
      >
        <div className="fixed who">
          <div className="who-plate">
            <label className="who-name" data-v={name || standInName}>
              <input
                ref={nameField} id="routine-name" aria-label="Name" autoComplete="off" spellCheck={false}
                value={name} disabled={busy} maxLength={Math.max(ROUTINE_NAME_MAX, name.length)} placeholder={standInName}
                onChange={(e) => { setName(e.currentTarget.value); setNamedByHand(true); }}
              />
            </label>
            <Mark svg={MARKS.pencil} />
            <p className="who-role">{bud.role}</p>
            {nameClash ? <p className="who-line" role="alert">There is already a Bud with that name.</p> : null}
          </div>
        </div>
        <div className="fixed desk">
          {budId === 'snooze' ? whenPart : briefPart}
          {budId === 'snooze' ? briefPart : budId === 'cappy' ? setPart : whenPart}
          {budId === 'cappy' ? whenPart : setPart}
          <p className="d-sum">
            <b>{savedName}</b>{` runs ${scheduleWords} with ${runsWith}${place}.`}
            {prompt.trim() ? (
              <>
                {nextWords ? <strong role={moving ? undefined : 'status'}>{` ${nextWords}`}</strong> : null}
                {editing ? ' Changes apply to the next scheduled run.' : null}
              </>
            ) : <span role="status"> Write what it should do first.</span>}
          </p>
        </div>
      </WorldStage>
    </form>
  );
};
