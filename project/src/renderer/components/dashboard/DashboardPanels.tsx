import React, { useEffect, useId, useMemo } from 'react';
import { CalendarDays, Gauge, Plus, Search, X } from 'lucide-react';
import type { UsageLimits, UsageWindow } from '../../../shared/types';
import { KindMark } from '../layout/home-marks';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { SURFACES, openSurface, type SurfaceKind } from '../../lib/surfaces';
import { LIMIT_CLIS, limitEntries, type LimitEntry } from '../../lib/swarm/limit-entries';
import { elapsedShare, formatDuration, headline as limitWindows, isExhausted, resetsIn, toneOf, type LimitTone } from '../../lib/usage-limits';
import { accountName, chosenAccount, useCliAccountsStore } from '../../stores/cli-accounts-store';
import { useDestinationStore } from '../../stores/destination-store';
import { useUsageLimits, useUsageLimitsStore } from '../../stores/usage-limits-store';
import { BudPicture } from '../routines/BudPicture';
import { budById, budFromName, type BudId } from '../routines/buds';
import { momentWords, problemKind } from '../routines/agenda';
import { cadenceWords, untilWords, type Routine } from '../routines/cadence';
import { useRoutinesStore } from '../routines/routines-store';
import type { BoardRow, MemoryRow, UsageStripModel } from './dashboard-model';
import type { RosterFilter, RosterSummary } from './dashboard-roster';
import '../chat/usage-limits.css';
import './dashboard-panels.css';


export interface RailAgent {
  id: string;
  label: string;
  cli: string;
  busy: boolean;
  scope?: string;
}

const ARRIVAL = { hero: 0, limits: 1, board: 3, memory: 4, buds: 5, week: 6 } as const;

const BUDS_HUE = 20;

type Vars = React.CSSProperties & Record<`--${string}`, string | number>;

const agentsWord = (n: number): string => (n === 1 ? '1 agent' : `${n} agents`);

function listWords(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}


const Card: React.FC<{
  sec: string;
  hue?: number;
  className?: string;
  mark: React.ReactNode;
  title: string;
  note?: React.ReactNode;
  onOpen?: () => void;
  attrs?: Record<string, string>;
  children: React.ReactNode;
}> = ({ sec, hue, className, mark, title, note, onOpen, attrs, children }) => {
  const titleId = useId();
  const style: Vars = { '--i': ARRIVAL[sec as keyof typeof ARRIVAL] ?? 0 };
  if (hue !== undefined) style['--card-hue'] = hue;
  return (
    <section
      className={`dsh-card dsh-panel dsh-rise${className ? ` ${className}` : ''}`}
      data-sec={sec}
      aria-labelledby={titleId}
      style={style}
      {...attrs}
    >
      <span className="dsh-card-edge" aria-hidden="true" />
      <div className="dsh-card-head">
        <span className="dsh-card-mark" aria-hidden="true">{mark}</span>
        <h2 className="dsh-card-title" id={titleId}>{title}</h2>
        {note}
        {onOpen ? <button type="button" className="dsh-card-open" data-open={sec} onClick={onOpen}>Open</button> : null}
      </div>
      <div className="dsh-card-body">{children}</div>
    </section>
  );
};


const FILTERS: Array<{ id: RosterFilter; label: string; tone: string }> = [
  { id: 'all', label: 'All', tone: 'all' },
  { id: 'needs', label: 'Needs you', tone: 'ask' },
  { id: 'working', label: 'Working', tone: 'running' },
  { id: 'waiting', label: 'Waiting', tone: 'waiting' },
  { id: 'finished', label: 'Finished', tone: 'done' },
];

function fleetTone(s: RosterSummary): string {
  if (s.total === 0) return 'stopped';
  if (s.needs > 0) return 'ask';
  if (s.working > 0) return 'running';
  if (s.waiting > 0) return 'waiting';
  return 'done';
}

function fleetLine(s: RosterSummary): string {
  if (s.total === 0) return 'No agent is at work right now. Choose how to start the next piece of work.';
  const parts: string[] = [];
  if (s.needs > 0) parts.push(`${s.needs} ${s.needs === 1 ? 'needs' : 'need'} you`);
  if (s.working > 0) parts.push(`${s.working} working`);
  if (s.waiting > 0) parts.push(`${s.waiting} waiting`);
  if (s.finished > 0) parts.push(`${s.finished} finished`);
  const one = s.total === 1;
  if (parts.length === 1) {
    if (s.needs > 0) return one ? 'Open its card below to see what it needs.' : 'Open their cards below to see what each one needs.';
    if (s.working > 0) return one ? 'It is the only agent open, and it does not need you.' : 'Every agent open is busy, and none of them needs you.';
    if (s.waiting > 0) return one ? 'It is open, waiting for its next task.' : 'They are open, each waiting for its next task.';
    return one ? 'It has finished, and nothing else is running.' : 'Every one of them has finished, and nothing else is running.';
  }
  return `${agentsWord(s.total)} open: ${listWords(parts)}.${s.needs === 0 ? ' None of them needs you.' : ''}`;
}

const STARTS: SurfaceKind[] = ['space', 'swarm', 'chat'];
const PLACES: Array<{ id: 'plugins' | 'skills'; label: string }> = [
  { id: 'plugins', label: 'Plugins' },
  { id: 'skills', label: 'Addons' },
];

const Doors: React.FC<{ large: boolean }> = ({ large }) => (
  <div className="dsh-doors">
    {STARTS.map((kind) => {
      const s = SURFACES.find((x) => x.id === kind);
      if (!s) return null;
      return (
        <button
          key={kind}
          type="button"
          className="dsh-start"
          data-start={kind}
          style={{ '--card-hue': s.hue } as Vars}
          title={s.desc || undefined}
          onClick={() => openSurface(kind, { newWorkspace: true })}
        >
          <span className="dsh-start-edge" aria-hidden="true" />
          <span className="dsh-start-mark" aria-hidden="true"><KindMark kind={s.mark} size={large ? 28 : 22} /></span>
          <span className="dsh-start-words">
            <span className="dsh-start-name">New {s.label.toLowerCase()}</span>
            <span className="dsh-start-line">{s.tagline}</span>
          </span>
          <Plus className="dsh-start-plus" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      );
    })}
    <div className="dsh-places" role="group" aria-label="Add to SpaleStudio">
      {PLACES.map((p) => (
        <button key={p.id} type="button" className="dsh-place" data-place={p.id} onClick={() => useDestinationStore.getState().show(p.id)}>
          <span className="dsh-place-mark" aria-hidden="true"><KindMark kind={p.id} size={17} /></span>
          <span>{p.label}</span>
        </button>
      ))}
    </div>
  </div>
);

export const DashboardHero: React.FC<{
  headline: string;
  summary: RosterSummary;
  filter: RosterFilter;
  onFilter: (next: RosterFilter) => void;
  query: string;
  onQuery: (next: string) => void;
  findRef: React.RefObject<HTMLInputElement | null>;
}> = ({ headline, summary, filter, onFilter, query, onQuery, findRef }) => {
  const quiet = summary.total === 0;
  const shown = FILTERS.filter((f) => f.id === 'all' || summary[f.id] > 0);

  const onFilterKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = shown.findIndex((f) => f.id === filter);
    const next = shown[(at + step + shown.length) % shown.length];
    onFilter(next.id);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-filter="${next.id}"]`)?.focus();
  };

  return (
    <section
      className={`dsh-card dsh-hero dsh-rise${quiet ? ' is-quiet' : ''}`}
      data-tone={fleetTone(summary)}
      aria-label="How things stand"
      style={{ '--i': ARRIVAL.hero } as Vars}
    >
      <span className="dsh-card-edge" aria-hidden="true" />
      <div className="dsh-hero-head">
        <div className="dsh-hero-title">
          {quiet ? null : <span className="dsh-lamp dsh-hero-lamp" data-tone={fleetTone(summary)} aria-hidden="true" />}
          <h1 className={`dsh-headline${summary.needs > 0 ? ' is-needs' : ''}`} aria-live="polite">{headline}</h1>
        </div>
        <p className="dsh-hero-line">{fleetLine(summary)}</p>
      </div>

      {!quiet && (
        <div className="dsh-hero-tools">
          <div className="dsh-filters" role="radiogroup" aria-label="Show agents" onKeyDown={onFilterKey}>
            {shown.map((f) => {
              const on = filter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={on ? 0 : -1}
                  className={`dsh-filter${on ? ' is-on' : ''}`}
                  data-filter={f.id}
                  onClick={() => onFilter(f.id)}
                >
                  <span className="dsh-lamp dsh-filter-lamp" data-tone={f.tone} aria-hidden="true" />
                  <span className="dsh-filter-word">{f.label}</span>
                  <span className="dsh-filter-count dsh-num">{f.id === 'all' ? summary.total : summary[f.id]}</span>
                </button>
              );
            })}
          </div>
          {summary.total > 6 && (
            <label className="dsh-find">
              <Search size={15} aria-hidden="true" />
              <input
                ref={findRef as React.RefObject<HTMLInputElement>}
                className="dsh-find-input"
                type="text"
                value={query}
                placeholder="Filter agents"
                aria-label="Filter agents"
                spellCheck={false}
                onChange={(e) => onQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); onQuery(''); } }}
              />
              {query
                ? (
                  <button type="button" className="dsh-find-clear" aria-label="Clear the filter" onClick={() => { onQuery(''); findRef.current?.focus(); }}>
                    <X size={14} aria-hidden="true" />
                  </button>
                )
                : <kbd className="dsh-find-key" aria-hidden="true">/</kbd>}
            </label>
          )}
        </div>
      )}

      <Doors large={quiet} />
    </section>
  );
};


const SHORT_WHY: Record<string, string> = {
  apiKey: 'API key, billed per token',
  signedOut: 'Not signed in',
  none: 'No plan limit',
  failed: 'Could not be read',
};

const TONE_RANK: Record<LimitTone, number> = { calm: 0, near: 1, out: 2 };

const LimitWindow: React.FC<{ window: UsageWindow; now: number }> = ({ window, now }) => {
  const out = isExhausted(window, now);
  const tone = toneOf(window, now);
  const elapsed = elapsedShare(window, now);
  const left = window.resetsAt !== undefined && window.resetsAt > now ? formatDuration(window.resetsAt - now) : null;
  return (
    <div className="dsh-limit-win" title={resetsIn(window, now) ?? undefined}>
      <span className="dsh-limit-label">{window.label}</span>
      <span className="limit-meter" data-tone={tone}>
        <span className="limit-meter-fill" style={{ width: `${Math.max(0, Math.min(100, window.usedPercent))}%` }} />
        {elapsed !== null && <span className="limit-meter-pace" style={{ left: `${elapsed * 100}%` }} />}
      </span>
      <b className="dsh-limit-pct dsh-num" data-tone={tone}>{out ? 'Full' : `${Math.round(window.usedPercent)}%`}</b>
      <span className="dsh-limit-reset dsh-num">{left ? `in ${left}` : ''}</span>
    </div>
  );
};

const LimitReader: React.FC<{ entry: LimitEntry; ready: boolean }> = ({ entry, ready }) => {
  useUsageLimits(entry.cli, entry.account ?? 'own', entry.busy, ready, true);
  return null;
};

const LimitRow: React.FC<{ entry: LimitEntry; name: string; limits: UsageLimits | undefined; now: number }> = ({ entry, name, limits, now }) => {
  const used = entry.agents.length;
  const ok = limits?.status === 'ok' && limits.windows.length > 0;
  if (!ok && used === 0) return null;
  return (
    <div className="dsh-limit" data-limit={entry.key}>
      <div className="dsh-limit-head">
        <span className="dsh-limit-logo" aria-hidden="true"><OpenMark kind={openMarkKind(entry.cli)} size={18} /></span>
        <span className="dsh-limit-name" title={name}>{name}</span>
        {ok && limits?.plan ? <span className="dsh-limit-plan">{limits.plan}</span> : null}
        {used > 0 ? (
          <span className="dsh-limit-users dsh-num" title={entry.agents.join(', ')}>
            <span className="dsh-lamp" data-tone={entry.busy ? 'running' : 'waiting'} aria-hidden="true" />
            {agentsWord(used)}
          </span>
        ) : null}
      </div>
      {ok
        ? <div className="dsh-limit-wins">{limitWindows(limits!.windows, false).map((w) => <LimitWindow key={w.id} window={w} now={now} />)}</div>
        : <p className="dsh-quiet">{limits ? (SHORT_WHY[limits.status] ?? 'No plan limit') : 'Reading…'}</p>}
    </div>
  );
};

export const PlanLimitsCard: React.FC<{ agents: readonly RailAgent[]; now: number }> = ({ agents, now }) => {
  const accounts = useCliAccountsStore();
  const load = accounts.load;
  useEffect(() => { void load().catch(() => { }); }, [load]);
  const known = useUsageLimitsStore((s) => s.limits);

  const entries = useMemo(() => {
    const scopes = new Map(agents.map((a) => [a.id, a.scope] as const));
    const list = limitEntries(
      agents.filter((a) => LIMIT_CLIS.has(a.cli)).map((a) => ({ id: a.id, label: a.label, agentType: a.cli, busy: a.busy })),
      (agent) => chosenAccount(accounts, agent.agentType, scopes.get(agent.id)),
    );
    for (const cli of LIMIT_CLIS) {
      if (list.some((e) => e.cli === cli)) continue;
      const account = chosenAccount(accounts, cli);
      list.push({ key: `${cli}:${account}`, cli, account, agents: [], busy: false, models: [] });
    }
    return list;
  }, [agents, accounts]);

  const limitsOf = (e: LimitEntry) => known[`${e.cli}:${e.account ?? 'own'}`];
  const nameOf = (e: LimitEntry) => accountName(accounts, e.cli, e.account ?? 'own');

  let worst: { tone: LimitTone; name: string } | null = null;
  for (const e of entries) {
    const limits = limitsOf(e);
    if (limits?.status !== 'ok') continue;
    for (const w of limitWindows(limits.windows, false)) {
      const tone = toneOf(w, now);
      if (!worst || TONE_RANK[tone] > TONE_RANK[worst.tone]) worst = { tone, name: nameOf(e) };
    }
  }

  const shown = entries.some((e) => e.agents.length > 0 || limitsOf(e)?.status === 'ok');
  const readers = entries.map((e) => <LimitReader key={e.key} entry={e} ready={accounts.loaded} />);
  if (!shown) return <>{readers}{null}</>;

  const note = worst === null ? null
    : worst.tone === 'out' ? <span className="dsh-card-note is-out">{worst.name} has hit its limit</span>
      : worst.tone === 'near' ? <span className="dsh-card-note is-near">{worst.name} is close to its limit</span>
        : <span className="dsh-card-note">Room to keep going</span>;

  return (
    <>
      {readers}
      <Card
        sec="limits"
        className="dsh-limits"
        mark={<Gauge size={17} strokeWidth={1.8} />}
        title="Plan limits"
        note={note}
        attrs={{ 'data-worst': worst?.tone ?? 'calm' }}
      >
        {entries.map((e) => <LimitRow key={e.key} entry={e} name={nameOf(e)} limits={limitsOf(e)} now={now} />)}
        {worst !== null && <p className="dsh-foot">The tick on a bar is how far into that window you are.</p>}
      </Card>
    </>
  );
};


export const BoardCard: React.FC<{
  tasks: BoardRow[] | null;
  openWord: string;
  onOpenBoard: (projectId: string) => void;
}> = ({ tasks, openWord, onOpenBoard }) => {
  if (tasks === null) return null;
  return (
    <Card
      sec="board"
      hue={158}
      mark={<KindMark kind="board" size={17} />}
      title="Board"
      note={openWord ? <span className="dsh-card-note dsh-num">{openWord}</span> : undefined}
      onOpen={() => openSurface('board')}
    >
      {tasks.length > 0 ? (
        <div className="dsh-items">
          {tasks.map((t) => (
            <button key={t.id} type="button" className={`dsh-item dsh-task dsh-task-${t.status}`} data-task={t.id} onClick={() => onOpenBoard(t.projectId)}>
              <span className="dsh-item-title">{t.title}</span>
              <span className="dsh-item-sub">{t.project}</span>
              <span className="dsh-task-state">{t.statusWord}</span>
            </button>
          ))}
        </div>
      ) : <p className="dsh-quiet">Nothing open on the board.</p>}
    </Card>
  );
};


export const MemoryCard: React.FC<{
  memories: MemoryRow[] | null;
  showHub: boolean;
  onOpenMemory: (hub: string, title: string) => void;
}> = ({ memories, showHub, onOpenMemory }) => {
  if (memories === null) return null;
  return (
    <Card
      sec="memory"
      hue={42}
      mark={<KindMark kind="memory" size={17} />}
      title="Memory"
      note={<span className="dsh-card-note">Recently written</span>}
      onOpen={() => openSurface('memory')}
    >
      {memories.length > 0 ? (
        <div className="dsh-items">
          {memories.map((m) => (
            <button key={m.id} type="button" className="dsh-item" data-memory={m.id} onClick={() => onOpenMemory(m.hub, m.title)}>
              <span className="dsh-item-title">{m.title}</span>
              <span className="dsh-item-sub">{showHub && m.hubName ? m.hubName : m.preview}</span>
              {m.when ? <span className="dsh-item-when dsh-num">{m.when}</span> : null}
            </button>
          ))}
        </div>
      ) : <p className="dsh-quiet">Nothing written down yet.</p>}
    </Card>
  );
};


const BudFace: React.FC<{ bud: BudId }> = ({ bud }) => (
  <span className="dsh-bud-face" style={{ '--bud': budById(bud).tone } as Vars} aria-hidden="true">
    <BudPicture bud={bud} className="dsh-bud-pic" />
  </span>
);

const BudRow: React.FC<{ routine: Routine; now: number; next: boolean; onOpen: () => void }> = ({ routine: r, now, next, onOpen }) => {
  const bud = budFromName(r.name);
  return (
    <button
      type="button"
      className={`dsh-item dsh-bud${next ? ' is-next' : ''}`}
      data-bud={r.id}
      style={{ '--bud': budById(bud).tone } as Vars}
      onClick={onOpen}
    >
      <BudFace bud={bud} />
      <span className="dsh-item-title">{r.name}</span>
      <span className="dsh-item-sub">{cadenceWords(r.cadence)}</span>
      <span className="dsh-item-when dsh-num">{untilWords(r.nextRunAtMs, now)}</span>
      {next ? <span className="dsh-bud-at dsh-num">{momentWords(r.nextRunAtMs, now, false)}</span> : null}
      {next && r.prompt.trim() ? <span className="dsh-bud-brief">{r.prompt.trim()}</span> : null}
    </button>
  );
};

export const BudsCard: React.FC<{ now: number }> = ({ now }) => {
  const collection = useRoutinesStore((s) => s.collection);
  const unsupported = useRoutinesStore((s) => s.unsupported);
  const refresh = useRoutinesStore((s) => s.refresh);
  useEffect(() => { void refresh().catch(() => { }); }, [refresh]);
  if (unsupported || !collection) return null;
  const list = collection.routines;
  const on = list.filter((r) => r.enabled).length;
  const coming = list
    .filter((r) => r.enabled && r.nextRunAtMs > 0)
    .sort((a, b) => a.nextRunAtMs - b.nextRunAtMs)
    .slice(0, 3);
  const trouble = list.filter((r) => problemKind(r.lastError) === 'failed').length;
  const open = () => useDestinationStore.getState().show('routines');
  return (
    <Card
      sec="buds"
      hue={BUDS_HUE}
      mark={<KindMark kind="routines" size={17} />}
      title="Buds"
      note={trouble > 0
        ? <span className="dsh-card-note is-near dsh-num">{trouble === 1 ? '1 failed' : `${trouble} failed`}</span>
        : on > 0 ? <span className="dsh-card-note dsh-num">{on} scheduled</span> : undefined}
      onOpen={open}
    >
      {coming.length > 0 ? (
        <div className="dsh-items dsh-buds">
          {coming.map((r, n) => <BudRow key={r.id} routine={r} now={now} next={n === 0} onOpen={open} />)}
        </div>
      ) : (
        <div className="dsh-buds-none">
          <BudFace bud="postie" />
          <p className="dsh-quiet">
            {list.length === 0
              ? 'A Bud does one job for you on a schedule, like a summary every morning. Open Buds to give one its first job.'
              : 'Nothing is scheduled to run. Open Buds to switch one back on.'}
          </p>
        </div>
      )}
    </Card>
  );
};


export const WeekCard: React.FC<{ strip: UsageStripModel }> = ({ strip }) => {
  if (strip.figures.length === 0) return null;
  return (
    <Card sec="week" className="dsh-week" mark={<CalendarDays size={17} strokeWidth={1.8} />} title="Last seven days">
      <dl className="dsh-figures" data-count={strip.figures.length}>
        {strip.figures.map((f) => (
          <div className="dsh-figure" key={f.id} data-figure={f.id}>
            <dt className="dsh-figure-label">{f.label}</dt>
            <dd className="dsh-figure-value dsh-num">{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="dsh-foot">{strip.footnote}</p>
    </Card>
  );
};
