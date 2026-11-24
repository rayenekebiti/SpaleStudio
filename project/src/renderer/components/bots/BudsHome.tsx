import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, CircleAlert, FolderOpen } from 'lucide-react';
import { CHAT_MODE_LABEL } from '../../../shared/chat-types';
import { chatCapable, useChatStore } from '../../stores/chat-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { botList, createBot, openBot, startBot, useBots } from '../../lib/bots/bots';
import { ABOUT_MAX, JOB_MAX, NAME_MAX, uniqueName } from '../../lib/bots/bot-model';
import { CREW, budById, nextBud, type BudId } from '../routines/buds';
import { BudPicture } from '../routines/BudPicture';
import { AUTO_DETAIL, BUD_APPROVALS, BUD_MODES, BUD_MODE_WORD, modeOf, type BudApprovals } from './bud-approvals';
import './bud-identity.css';
import './buds-page.css';


export const FitText: React.FC<{ tag?: 'h2' | 'span'; className: string; text: string; min: number }> = ({ tag: Tag = 'span', className, text, min }) => {
  const ref = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let live = true;
    const fit = () => {
      if (!live) return;
      el.style.fontSize = '';
      const room = el.clientWidth;
      const wide = el.scrollWidth;
      if (room > 0 && wide > room) el.style.fontSize = `${Math.max(min, Math.floor(parseFloat(getComputedStyle(el).fontSize) * room / wide))}px`;
    };
    fit();
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    if (el.parentElement) watcher?.observe(el.parentElement);
    const fonts = document.fonts;
    void fonts?.ready.then(fit).catch(() => { });
    fonts?.addEventListener?.('loadingdone', fit);
    return () => { live = false; watcher?.disconnect(); fonts?.removeEventListener?.('loadingdone', fit); };
  }, [text, min]);
  return <Tag ref={(node: HTMLElement | null) => { ref.current = node; }} className={`${className} bud-fit`} data-fit>{text}</Tag>;
};

const Crew: React.FC<{ at: BudId; taken: readonly BudId[]; onPick: (id: BudId) => void }> = ({ at, taken, onPick }) => {
  const onKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    const row = event.currentTarget;
    const next = CREW[(CREW.findIndex((member) => member.id === at) + by + CREW.length) % CREW.length].id;
    onPick(next);
    window.requestAnimationFrame(() => row.querySelector<HTMLElement>(`[data-bud="${next}"]`)?.focus());
  };
  return (
    <div className="bud-crew" role="radiogroup" aria-label="Choose a Bud" data-bud-crew onKeyDown={onKey}>
      {CREW.map((member) => (
        <button key={member.id} type="button" role="radio" aria-checked={member.id === at} tabIndex={member.id === at ? 0 : -1}
          className={`bud-tile bud-id${member.id === at ? ' is-on' : ''}`} data-bud={member.id} title={member.line} onClick={() => onPick(member.id)}>
          <FitText className="bud-tile-name" text={member.name} min={14} />
          <span className="bud-tile-role">{member.role}</span>
          {taken.includes(member.id) && <span className="bud-tile-yours">on your crew</span>}
          <BudPicture bud={member.id} className="bud-tile-art" />
        </button>
      ))}
    </div>
  );
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const folderName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

export const BudsHome: React.FC = () => {
  const bots = useBots((s) => s.bots);
  const order = useBots((s) => s.order);
  const mine = useMemo(() => order.map((id) => bots[id]).filter(Boolean), [bots, order]);
  const taken = useMemo(() => mine.map((bot) => bot.bud), [mine]);
  const first = mine.length === 0;

  const [at, setAt] = useState<BudId>(() => nextBud(botList().map((bot) => bot.bud)));
  const made = useRef(taken.length);
  useEffect(() => {
    if (taken.length > made.current) setAt(nextBud(taken));
    made.current = taken.length;
  }, [taken]);
  const bud = budById(at);

  const [own, setOwn] = useState<string | null>(null);
  const [preset, setPreset] = useState(-1);
  const job = own ?? (preset < 0 ? bud.brief : bud.tries[preset] ?? bud.brief);
  const pick = (id: BudId) => { if (id !== at) { setAt(id); setPreset(-1); } };
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [provider, setProvider] = useState('');
  const [cwd, setCwd] = useState(() => useFileExplorerStore.getState().rootPath ?? botList().at(-1)?.cwd ?? '');
  const [approvals, setApprovals] = useState<BudApprovals>('ask');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const providers = useChatStore((s) => s.providers);
  const capable = useMemo(() => providers.filter(chatCapable), [providers]);
  useEffect(() => { void useChatStore.getState().loadProviders().catch(() => { }); }, []);
  const chosen = capable.find((p) => p.provider === provider) ?? capable[0];
  const modes = BUD_MODES.filter((candidate) => !chosen || chosen.modes.includes(candidate));
  const offered = BUD_APPROVALS.filter((candidate) => modes.includes(modeOf(candidate)));
  const mode = modeOf(approvals);
  const called = uniqueName(name.trim() || bud.name, mine.map((bot) => bot.name));

  const start = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (!cwd) throw new Error('Choose the folder this Bud works in.');
      const kept = modes.includes(mode) ? mode : modes[0] ?? 'ask';
      const bot = await createBot({ name: name.trim() || bud.name, bud: at, job, about: about.trim() || bud.line, provider: chosen?.provider ?? '', cwd, mode: kept, auto: approvals === 'auto' && kept === 'ask' });
      setName(''); setAbout(''); setOwn(null); setPreset(-1);
      await openBot(bot.id);
      void startBot(bot.id);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const chooseFolder = async () => {
    try { const picked = await window.spalestudio.selectDirectory(); if (picked) { setCwd(picked); setError(''); } } catch (failure) { setError(errorText(failure)); }
  };

  return (
    <div className="bud-page-scroll" data-buds-home>
      <header className="bud-home-head">
        <h1>{first ? 'Choose your first Bud' : 'Add a Bud'}</h1>
        <p>{first
          ? 'A Bud is a teammate that stays: one conversation, a job and a memory of its own. Add more later, and put them in groups.'
          : 'Pick who joins your crew, and say what it is for.'}</p>
      </header>
      <div className="bud-pick">
        <Crew at={at} taken={taken} onPick={pick} />
        <section className="bud-stage bud-id" data-bud={at} data-bud-stage aria-label={`${bud.name}, ${bud.role}`}>
          <div className="bud-stage-in">
            <div className="bud-stage-who" key={at}>
              <p className="bud-stage-role">{bud.role}</p>
              <FitText tag="h2" className="bud-stage-name" text={bud.name} min={34} />
              <p className="bud-stage-line">{bud.line}</p>
            </div>
            <div className="bud-stage-figure" aria-hidden="true" key={`${at}:art`}>
              <i className="bud-disc" />
              <i className="bud-disc bud-disc--ring" />
              <BudPicture bud={at} moving className="bud-stage-art" />
            </div>
            <form className="bud-set" data-bud-setup onSubmit={(event) => { event.preventDefault(); void start(); }}>
              <label className="bud-set-field">
                <span>Its job</span>
                <textarea value={job} maxLength={JOB_MAX} rows={3} placeholder="Say what it is for, in your own words. Or leave this empty: it will ask."
                  onChange={(event) => setOwn(event.target.value)} />
              </label>
              <div className="bud-set-picks" role="group" aria-label={`What ${bud.name} is good at`}>
                {bud.tries.map((words, index) => (
                  <button key={words} type="button" aria-pressed={own === null && preset === index} onClick={() => { setOwn(null); setPreset(index); }}>{words}</button>
                ))}
              </div>
              <div className="bud-set-row">
                <div className="bud-set-field">
                  <span id="bud-set-folder">Works in</span>
                  <button type="button" className="bud-set-control bud-set-folder" aria-labelledby="bud-set-folder" data-bud-folder onClick={() => { void chooseFolder(); }} title={cwd || 'Choose the folder it works in'}>
                    <FolderOpen size={16} aria-hidden="true" /><em>{cwd ? folderName(cwd) : 'Choose a folder'}</em><ChevronRight size={16} aria-hidden="true" />
                  </button>
                </div>
                <label className="bud-set-field">
                  <span>Runs on</span>
                  <span className="bud-set-select">
                    <select className="bud-set-control" value={chosen?.provider ?? ''} onChange={(event) => setProvider(event.target.value)} disabled={!capable.length}>
                      {!capable.length && <option value="">No agent installed</option>}
                      {capable.map((p) => <option key={p.provider} value={p.provider}>{p.label}</option>)}
                    </select>
                    <ChevronDown size={16} aria-hidden="true" />
                  </span>
                </label>
              </div>
              {more && (
                <div className="bud-set-more-body" data-bud-more>
                  <div className="bud-set-row">
                    <label className="bud-set-field">
                      <span>Name</span>
                      <input className="bud-set-control" value={name} maxLength={NAME_MAX} placeholder={called} spellCheck={false} onChange={(event) => setName(event.target.value)} />
                    </label>
                    <label className="bud-set-field">
                      <span>How other Buds see it</span>
                      <input className="bud-set-control" value={about} maxLength={ABOUT_MAX} placeholder={bud.line} onChange={(event) => setAbout(event.target.value)} />
                    </label>
                  </div>
                  <div className="bud-set-field">
                    <span id="bud-set-approvals">Before it changes something</span>
                    <div className="bud-set-modes" role="radiogroup" aria-labelledby="bud-set-approvals">
                      {offered.map((candidate) => (
                        <button key={candidate} type="button" role="radio" aria-checked={candidate === approvals} className={candidate === approvals ? 'is-on' : undefined}
                          title={candidate === 'auto' ? AUTO_DETAIL : CHAT_MODE_LABEL[modeOf(candidate)]?.detail} onClick={() => setApprovals(candidate)}>{BUD_MODE_WORD[candidate]}</button>
                      ))}
                    </div>
                    <small>{approvals === 'auto' ? AUTO_DETAIL : CHAT_MODE_LABEL[mode]?.detail}. The same holds when a routine runs and when another Bud asks it something.</small>
                  </div>
                </div>
              )}
              {!capable.length && providers.length > 0 && <p className="bud-set-note">No agent that can chat is installed yet. Install one (Claude Code, Codex, …) and it shows here.</p>}
              {error && <p className="bud-set-note bud-set-error" role="alert"><CircleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
              <div className="bud-set-foot">
                <button type="submit" className="bud-go" data-bud-start disabled={busy}>
                  <span>{busy ? 'Starting…' : first ? `Start with ${called}` : `Add ${called}`}</span><ArrowRight size={16} aria-hidden="true" />
                </button>
                <button type="button" className="bud-set-more" aria-expanded={more} data-bud-more-toggle
                  onClick={(event) => {
                    const foot = event.currentTarget.parentElement;
                    setMore((open) => !open);
                    window.requestAnimationFrame(() => foot?.scrollIntoView({ block: 'nearest' }));
                  }}>
                  <span>{more ? 'Fewer settings' : 'Name and approvals'}</span><ChevronDown size={15} aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
};
