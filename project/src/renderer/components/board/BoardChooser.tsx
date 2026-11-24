import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import { useSavedListStyles } from '../common/saved-list-styles';
import { Check, ChevronRight } from 'lucide-react';
import type { BoardProject } from '../../../shared/types';
import { KindMark } from '../layout/home-marks';
import { SavedList, SavedListRow } from '../common/SavedList';
import { ago } from '../swarm/swarm-ui';
import { useBoardChooserStyles } from './board-chooser-styles';
import { resolveProjectBoard, type BoardProjectContext, type BoardProjectResolution } from '../../lib/board/open-project';
import { entityNameError, freeEntityName } from '../../../shared/entity-names';
import { NameTaken } from '../common/NameTaken';


interface BoardChooserProps {
  onOpen: (projectId: string) => void;
  projectContext?: BoardProjectContext;
  resolution?: BoardProjectResolution;
  onContextChange?: (context: BoardProjectContext) => void;
}

type Step = 'start' | 'name' | 'launch';
const STEPS: Step[] = ['start', 'name', 'launch'];
const STEP_LABEL: Record<Step, string> = { start: 'Start', name: 'Name', launch: 'Launch' };

type Source = 'new' | 'saved';

type ListState = 'loading' | 'ready' | 'failed';

const READ_TIMEOUT_MS = 6000;

const HUE_NEW = 158;
const HUE_SAVED = 268;

const NewMark: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 5.5 L12 18.5" />
    <path d="M5.5 12 L18.5 12" />
  </svg>
);

function madeAt(p: BoardProject): number | null {
  const t = Date.parse(p.lastOpenedAt || p.createdAt);
  return Number.isFinite(t) ? t : null;
}

function whenLabel(p: BoardProject): string {
  const t = madeAt(p);
  return t === null ? '' : ago(t);
}

function byNewest(list: BoardProject[]): BoardProject[] {
  return [...list].sort((a, b) => (madeAt(b) ?? 0) - (madeAt(a) ?? 0));
}

const SavedRow: React.FC<{
  project: BoardProject;
  picked: boolean;
  busy: boolean;
  onPick: () => void;
  onDelete: () => void;
}> = ({ project, picked, busy, onPick, onDelete }) => {
  const tasks = project.taskCount;
  return (
    <SavedListRow
      mark={<KindMark kind="board" size={17} />}
      name={project.name}
      tag={picked ? 'chosen' : undefined}
      when={whenLabel(project)}
      line={tasks ? `${tasks} task${tasks === 1 ? '' : 's'} filed under it` : 'Nothing filed under it yet'}
      lineEmpty={tasks === 0}
      selected={picked}
      busy={busy}
      openLabel="Choose"
      openTitle={`Choose ${project.name}`}
      onOpen={onPick}
      onDelete={onDelete}
      deleteTitle={`Delete ${project.name}`}
    />
  );
};

export const BoardChooser: React.FC<BoardChooserProps> = ({ onOpen, projectContext, resolution, onContextChange }) => {
  useBoardChooserStyles();
  useSavedListStyles();

  const [projects, setProjects] = useState<BoardProject[]>([]);
  const [step, setStep] = useState<Step>('start');
  const [source, setSource] = useState<Source>('new');
  const [name, setName] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listState, setListState] = useState<ListState>('loading');
  usePanelLifecycleBlocker(name.trim()||busy||opening?'Finish or cancel the Board form/action before closing or moving this view.':null);
  const nameRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setListState((prev) => (prev === 'ready' ? prev : 'loading'));
    try {
      const list = await Promise.race([
        window.spalestudio.boardProjectsGet(),
        new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('the board did not answer')), READ_TIMEOUT_MS); }),
      ]);
      setProjects(list);
      setListState('ready');
    } catch {
      setProjects([]);
      setListState('failed');
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener('spalestudio:board-history-changed', refresh);
    return () => window.removeEventListener('spalestudio:board-history-changed', refresh);
  }, [load]);

  const saved = useMemo(() => byNewest(projects), [projects]);
  const QUICK_ROWS = 5;
  const quick = useMemo(() => saved.slice(0, QUICK_ROWS), [saved]);
  const picked = useMemo(() => saved.find((p) => p.id === pickedId) ?? null, [saved, pickedId]);

  useEffect(() => {
    if (pickedId && !projects.some((p) => p.id === pickedId)) setPickedId(null);
  }, [projects, pickedId]);

  useEffect(() => {
    if (step === 'name' && source === 'saved' && saved.length === 0) setStep('start');
  }, [step, source, saved.length]);

  useEffect(() => {
    if (step !== 'name' || source !== 'new') return;
    const t = setTimeout(() => nameRef.current?.focus(), 120);
    return () => clearTimeout(t);
  }, [step, source]);

  useEffect(() => { setError(null); }, [step]);

  const trimmed = name.trim();
  const taken = useMemo(
    () => (source === 'new' && trimmed.length > 0 ? entityNameError('board', projects, trimmed) : null),
    [source, trimmed, projects],
  );

  const stepIndex = STEPS.indexOf(step);
  const ready = source === 'new' ? trimmed.length > 0 && !taken : !!picked;

  const startNew = useCallback(() => { setSource('new'); setStep('name'); }, []);
  const startSaved = useCallback(() => { setSource('saved'); setStep('name'); }, []);

  const pick = useCallback((id: string) => { setPickedId(id); setStep('launch'); }, []);

  const remove = useCallback(async (p: BoardProject) => {
    if (busy) return;
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete board',
      `Delete "${p.name}" and its ${p.taskCount} task${p.taskCount === 1 ? '' : 's'}? This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    setBusy(p.id);
    try {
      await window.spalestudio.boardProjectDelete(p.id);
      await load();
    } finally {
      setBusy(null);
    }
  }, [busy, load]);

  const launch = useCallback(async () => {
    if (opening) return;
    setError(null);
    if (source === 'saved') {
      if (!picked) return;
      onOpen(picked.id);
      return;
    }
    if (!trimmed) return;
    setOpening(true);
    try {
      const res = await window.spalestudio.boardProjectCreate(trimmed);
      if (!res.ok || !res.project) {
        setError(res.error ?? 'Could not create the board.');
        return;
      }
      onOpen(res.project.id);
    } catch {
      setError('Could not create the board.');
    } finally {
      setOpening(false);
    }
  }, [opening, source, picked, trimmed, onOpen]);

  const chooseProjectBoard = useCallback(async (boardId?: string) => {
    if (!projectContext || opening) return;
    setOpening(true);
    setError(null);
    try {
      const result = await resolveProjectBoard({ ...projectContext, boardId });
      if (result.ok && result.project) onOpen(result.project.id);
      else setError(result.error ?? 'Could not resolve the project board.');
    } catch (err) {
      setError(`Could not resolve the project board: ${String(err)}`);
    } finally { setOpening(false); }
  }, [projectContext, opening, onOpen]);

  const chooseFolder = useCallback(async () => {
    try {
      const rootPath = await window.spalestudio.selectDirectory();
      if (rootPath) onContextChange?.({ rootPath });
    } catch (err) { setError(`Could not choose a project folder: ${String(err)}`); }
  }, [onContextChange]);

  const back = useCallback(() => {
    const i = STEPS.indexOf(step) - 1;
    if (i >= 0) setStep(STEPS[i]);
  }, [step]);

  const summaryName = source === 'new' ? (trimmed || '—') : (picked?.name ?? '—');

  if (projectContext) return (
    <div className="sbc-root">
      <div className="sbc-scroll"><div className="sbc-col sbc-page">
        <header className="sbc-hero">
          <h2>Choose the project <em>board</em></h2>
          <p className="sbc-project-path">{projectContext.rootPath}</p>
        </header>
        <p role="alert">{error ?? resolution?.error ?? 'Select the board for this project, or correct the project folder.'}</p>
        <SavedList label="Matching project boards" empty="No matching saved boards.">
          {(resolution?.candidates ?? []).map((project) => (
            <SavedListRow key={project.id} name={project.name} line={`${project.taskCount} task${project.taskCount === 1 ? '' : 's'}`}
              mark={<KindMark kind="board" size={17} />} openTitle={`Use ${project.name}`}
              onDelete={null} deleteTitle="Choose a board here; manage it after opening."
              busy={opening} openLabel="Use this board" onOpen={() => void chooseProjectBoard(project.id)} />
          ))}
        </SavedList>
        <div className="sbc-project-actions">
          <button type="button" className="btn btn-secondary" disabled={opening} onClick={() => void chooseFolder()}>Choose project folder</button>
          <button type="button" className="btn btn-primary" disabled={opening} onClick={() => void chooseProjectBoard()}>{opening ? 'Opening…' : 'Retry project detection'}</button>
        </div>
      </div></div>
    </div>
  );

  return (
    <div className="sbc-root">
      <div className="sbc-grid" aria-hidden />
      <div className="sbc-scroll">
        <div className="sbc-col">
          <div className="sbc-steps" role="group" aria-label="Board setup steps">
            {STEPS.map((s, i) => (
              <React.Fragment key={s}>
                {i > 0 && <span className={`sbc-step-line${i <= stepIndex ? ' is-done' : ''}`} />}
                {i < stepIndex ? (
                  <button type="button" className="sbc-step is-done" onClick={() => setStep(s)} title={`Back to ${STEP_LABEL[s]}`}>
                    <Check size={12} />{STEP_LABEL[s]}
                  </button>
                ) : (
                  <span className={`sbc-step${i === stepIndex ? ' is-on' : ''}`} aria-current={i === stepIndex ? 'step' : undefined}>
                    <span className="sbc-step-n">{i + 1}</span>{STEP_LABEL[s]}
                  </span>
                )}
              </React.Fragment>
            ))}
          </div>

          {step === 'start' && (
            <div className="sbc-page">
              <header className="sbc-hero">
                <span className="sbc-hero-mark"><KindMark kind="board" size={26} /></span>
                <h2>Open <em>SpaleBoard</em></h2>
                <p>Pick how you want to start. Nothing opens until you choose.</p>
              </header>

              <div className="sbc-cards">
                <button
                  type="button"
                  className="sbc-card"
                  style={{ '--card-hue': HUE_NEW } as React.CSSProperties}
                  onClick={startNew}
                  aria-label="New board"
                >
                  <span className="sbc-card-edge" aria-hidden />
                  <span className="sbc-card-top">
                    <span className="sbc-card-mark"><NewMark size={19} /></span>
                  </span>
                  <span className="sbc-card-id">
                    <b>New board</b>
                    <span className="sbc-card-desc">Give it a name, then open it. Nothing is written until the last step.</span>
                  </span>
                  <span className="sbc-card-go">Continue<ChevronRight size={13} /></span>
                </button>

                {saved.length > 0 ? (
                  <button
                    type="button"
                    className="sbc-card"
                    style={{ '--card-hue': HUE_SAVED } as React.CSSProperties}
                    onClick={startSaved}
                    aria-label={`Saved boards — ${saved.length} saved`}
                  >
                    <span className="sbc-card-edge" aria-hidden />
                    <span className="sbc-card-top">
                      <span className="sbc-card-mark"><KindMark kind="board" size={19} /></span>
                      <span className="sbc-badge">{saved.length} saved</span>
                    </span>
                    <span className="sbc-card-id">
                      <b>Saved boards</b>
                      <span className="sbc-card-desc">Every board you have made, with the work filed under it. Opening one brings its tasks back.</span>
                    </span>
                    <span className="sbc-card-go">Open a saved board<ChevronRight size={13} /></span>
                  </button>
                ) : (
                  <div className="sbc-card is-quiet" style={{ '--card-hue': HUE_SAVED } as React.CSSProperties}>
                    <span className="sbc-card-edge" aria-hidden />
                    <span className="sbc-card-top">
                      <span className="sbc-card-mark"><KindMark kind="board" size={19} /></span>
                    </span>
                    <span className="sbc-card-id">
                      <b>Saved boards</b>
                      <span className="sbc-card-desc">
                        {listState === 'failed'
                          ? 'The board did not answer, so what you have saved cannot be listed. New board still works.'
                          : 'A board is saved the moment you make it and stays here until you delete it.'}
                      </span>
                    </span>
                    <span className="sbc-card-go is-off">
                      {listState === 'loading' ? 'Reading saved boards' : listState === 'failed' ? 'Could not be read' : 'Nothing saved yet'}
                    </span>
                  </div>
                )}
              </div>

              {quick.map((board) => (
                <div className="sbc-quick-row" key={board.id}>
                  <div className="svl-last">
                    <button type="button" className="svl-last-main" onClick={() => onOpen(board.id)} title={`Open ${board.name}`}>
                      <b>{board.name}</b>
                      {whenLabel(board) && <span>{whenLabel(board)}</span>}
                    </button>
                    <span className="svl-acts">
                      <button type="button" className="svl-act is-open" onClick={() => onOpen(board.id)}>Open</button>
                      <button type="button" className="svl-act is-danger" onClick={() => { void remove(board); }} title={`Delete ${board.name}`}>Delete</button>
                    </span>
                  </div>
                </div>
              ))}
              {saved.length > quick.length && (
                <button type="button" className="sbc-quick-more" onClick={startSaved}>
                  {saved.length - quick.length} more saved {saved.length - quick.length === 1 ? 'board' : 'boards'}
                </button>
              )}
            </div>
          )}

          {step === 'name' && source === 'new' && (
            <div
              className="sbc-page"
              onKeyDown={(e) => { if (e.key === 'Enter' && ready) { e.preventDefault(); setStep('launch'); } }}
            >
              <header className="sbc-hero">
                <span className="sbc-hero-mark"><KindMark kind="board" size={26} /></span>
                <h2>Name your <em>board</em></h2>
                <p>One name is all this step asks for. The board itself is made when you open it.</p>
              </header>
              <section className="sbc-block">
                <label className="sbc-label" htmlFor="sbc-board-name">Board name</label>
                <input
                  id="sbc-board-name"
                  ref={nameRef}
                  className="sbc-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. release-1.7"
                  aria-label="Board name"
                  aria-invalid={!!taken || undefined}
                  aria-describedby={taken ? 'sbc-name-taken' : undefined}
                />
                <NameTaken id="sbc-name-taken" message={taken} suggestion={taken ? freeEntityName(projects, trimmed, null, 'Board') : null} onUse={setName} />
              </section>
              <p className="svl-note">Nothing is created yet. The board appears when you open it on the last step.</p>
            </div>
          )}

          {step === 'name' && source === 'saved' && (
            <div className="sbc-page">
              <header className="sbc-hero">
                <span className="sbc-hero-mark"><KindMark kind="board" size={26} /></span>
                <h2>Pick a <em>saved board</em></h2>
                <p>Choose the one you want. It opens on the next step, not before.</p>
              </header>
              <section className="sbc-block">
                <div className="sbc-label-row">
                  <span className="sbc-label">Saved boards</span>
                  <span className="sbc-pill">{saved.length} saved</span>
                </div>
                <SavedList label="Saved boards" empty="No boards saved yet.">
                  {saved.map((p) => (
                    <SavedRow
                      key={p.id}
                      project={p}
                      picked={p.id === pickedId}
                      busy={busy === p.id}
                      onPick={() => pick(p.id)}
                      onDelete={() => { void remove(p); }}
                    />
                  ))}
                </SavedList>
              </section>
              <p className="svl-note">Choosing a board only selects it. It opens when you say so.</p>
            </div>
          )}

          {step === 'launch' && (
            <div className="sbc-page">
              <header className="sbc-hero">
                <span className="sbc-hero-mark"><KindMark kind="board" size={26} /></span>
                <h2>Ready to <em>open</em></h2>
                <p>Check the name, then open the board.</p>
              </header>
              <section className="sbc-block sbc-summary">
                <div className="sbc-summary-row"><span>Board</span><p>{summaryName}</p></div>
                <div className="sbc-summary-row">
                  <span>Source</span>
                  <p>{source === 'new' ? 'New board — created when you open it' : 'Saved board'}</p>
                </div>
                <div className="sbc-summary-row">
                  <span>Tasks</span>
                  <p>
                    {source === 'new'
                      ? 'None yet — the five columns start empty'
                      : `${picked?.taskCount ?? 0} task${(picked?.taskCount ?? 0) === 1 ? '' : 's'}`}
                  </p>
                </div>
                {source === 'saved' && picked && whenLabel(picked) && (
                  <div className="sbc-summary-row"><span>Made</span><p>{whenLabel(picked)}</p></div>
                )}
                {error && <div className="sbc-field-warn strong">{error}</div>}
              </section>
              <p className="svl-note">
                {source === 'new'
                  ? 'Opening it creates the board and puts you on it.'
                  : 'Opening it brings the board back exactly as you left it.'}
              </p>
            </div>
          )}
        </div>
      </div>

      {step !== 'start' && (
        <footer className="sbc-foot">
          <button type="button" className="btn btn-secondary" onClick={back}>← Back</button>
          <span className="sbc-foot-status">
            Step {stepIndex + 1} of {STEPS.length}
            {summaryName !== '—' ? ` · ${summaryName}` : ''}
          </span>
          {step === 'launch' ? (
            <button type="button" className="btn btn-primary sbc-launch" disabled={!ready || opening} onClick={() => void launch()}>
              {opening ? 'Opening…' : source === 'new' ? 'Create and open' : 'Open board'}
            </button>
          ) : (
            <button type="button" className="btn btn-primary sbc-launch" disabled={!ready} onClick={() => setStep('launch')}>Next →</button>
          )}
        </footer>
      )}
    </div>
  );
};
