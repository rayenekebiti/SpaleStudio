import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain, Check, ChevronDown, Clock, Coffee, Flag, Hash, History,
  Minus, Moon, Pause, Play, Plus, RotateCcw, SkipForward, Sliders,
  Target, Timer, Volume2, VolumeX,
} from 'lucide-react';
import {
  useStudyStore, TIMER_PRESETS,
  type TimerMode, type TimerPreset, type StudyConfig, type StudyStore, STUDY_RANGE,
} from '../../stores/study-store';
import type { StudySession } from '../../../shared/types';



const STYLE_ID = 'stp-styles';
const RANGE = STUDY_RANGE;
function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : min;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatSpan(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
  }
  return `${minutes}m`;
}

function parseCompletedAt(raw: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw || '');
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  return new Date(raw);
}

function timeLabel(raw: string): string {
  const d = parseCompletedAt(raw);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayLabel(key: string, todayKey: string, yesterdayKey: string): string {
  if (key === todayKey) return 'Today';
  if (key === yesterdayKey) return 'Yesterday';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}


type IconType = React.ComponentType<{ size?: number | string }>;

const MODE_META: Record<TimerMode, { label: string; Icon: IconType }> = {
  idle: { label: 'Ready', Icon: Timer },
  focus: { label: 'Focus', Icon: Brain },
  'short-break': { label: 'Short break', Icon: Coffee },
  'long-break': { label: 'Long break', Icon: Moon },
};

const SESSION_META: Record<StudySession['type'], { label: string; Icon: IconType }> = {
  focus: { label: 'Focus', Icon: Brain },
  'short-break': { label: 'Short break', Icon: Coffee },
  'long-break': { label: 'Long break', Icon: Moon },
};

type View = 'timer' | 'stopwatch' | 'history';
type HistoryFilter = 'all' | 'focus' | 'break';


export type StudyPanelController=Pick<StudyStore,'mode'|'state'|'completedSessions'|'config'|'configure'|'armedAt'|'elapsedMs'|'sessions'|'stats'|'soundEnabled'|'stopwatchMs'|'stopwatchRunning'|'stopwatchLaps'|'lapStopwatch'|'startFocus'|'startBreak'|'pause'|'resume'|'reset'|'skip'|'startStopwatch'|'pauseStopwatch'|'resetStopwatch'|'loadAll'|'getRemainingMs'|'getProgress'|'getNextMode'>;
export const StudyTimerPanel: React.FC<{controller?:StudyPanelController}> = ({controller}) => {
  const local=useStudyStore();
  const {
    mode, state, completedSessions, config: cfg, configure: patch, armedAt,
    elapsedMs, sessions, stats, soundEnabled,
    stopwatchMs, stopwatchRunning, stopwatchLaps: laps, lapStopwatch,
    startFocus, startBreak, pause, resume, reset, skip,
    startStopwatch, pauseStopwatch, resetStopwatch,
    loadAll,
    getRemainingMs, getProgress, getNextMode,
  } = controller ?? local;

  const [view, setView] = useState<View>('timer');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [showElapsed, setShowElapsed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  useEffect(() => { if (!controller) void loadAll(); }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const segmentMinutes =
    mode === 'focus' ? cfg.focus
      : mode === 'short-break' ? cfg.shortBreak
        : mode === 'long-break' ? cfg.longBreak
          : cfg.focus;

  const progress = getProgress();
  const remaining = getRemainingMs();
  const nextMode = getNextMode();
  const nextMinutes =
    nextMode === 'long-break' ? cfg.longBreak
      : nextMode === 'short-break' ? cfg.shortBreak
        : cfg.focus;

  const displayMs = state === 'idle'
    ? (showElapsed ? 0 : cfg.focus * 60000)
    : (showElapsed ? elapsedMs : remaining);

  const tone = mode === 'idle' ? 'idle' : mode === 'focus' ? 'focus' : 'break';
  const meta = MODE_META[mode];
  const running = state === 'running';

  const todayKey = useMemo(() => dayKey(new Date(now)), [now]);
  const yesterdayKey = useMemo(() => dayKey(new Date(now - 86400000)), [now]);

  const todayMarks = useMemo(
    () => sessions.filter(s => s.date === todayKey).slice().reverse(),
    [sessions, todayKey],
  );

  const dayStreak = useMemo(() => {
    const days = new Set(sessions.filter(s => s.type === 'focus').map(s => s.date));
    if (days.size === 0) return 0;
    const start = days.has(todayKey) ? todayKey : yesterdayKey;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
    if (!m || !days.has(start)) return 0;
    let cursor = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    let streak = 0;
    while (days.has(dayKey(cursor))) {
      streak += 1;
      cursor = new Date(cursor.getTime() - 86400000);
    }
    return streak;
  }, [sessions, todayKey, yesterdayKey]);

  const goalPct = cfg.goal > 0 ? Math.min(100, (stats.todaySessions / cfg.goal) * 100) : 0;
  const goalMet = stats.todaySessions >= cfg.goal;

  const cyclePosition = cfg.interval > 0 ? completedSessions % cfg.interval : 0;

  const groupedHistory = useMemo(() => {
    const kept = sessions.filter(s =>
      historyFilter === 'all' ? true
        : historyFilter === 'focus' ? s.type === 'focus'
          : s.type !== 'focus');
    const map = new Map<string, StudySession[]>();
    for (const s of kept) {
      const key = s.date || (s.completedAt || '').slice(0, 10);
      const bucket = map.get(key);
      if (bucket) bucket.push(s); else map.set(key, [s]);
    }
    return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [sessions, historyFilter]);


  const beginFocus = useCallback(() => {
    startFocus();
  }, [startFocus]);

  const beginBreak = useCallback((long: boolean) => {
    startBreak(long);
  }, [startBreak]);

  const handleSkip = useCallback(() => {
    if (mode === 'idle') return;
    skip();
  }, [mode, skip]);

  const handleReset = useCallback(() => {
    reset();
  }, [reset]);

  const handleResume = useCallback(() => {
    resume();
  }, [resume]);

  const primaryAction = useCallback(() => {
    if (view === 'stopwatch') {
      if (stopwatchRunning) pauseStopwatch(); else startStopwatch();
      return;
    }
    if (state === 'running') { pause(); return; }
    if (state === 'paused') { handleResume(); return; }
    beginFocus();
  }, [view, stopwatchRunning, state, pauseStopwatch, startStopwatch, pause, handleResume, beginFocus]);

  const addLap = useCallback(() => {
    if (!stopwatchRunning) return;
    lapStopwatch();
  }, [stopwatchRunning, lapStopwatch]);

  const clearStopwatch = useCallback(() => {
    resetStopwatch();
  }, [resetStopwatch]);

  const applyPreset = useCallback((p: TimerPreset) => {
    patch({
      presetId: p.id,
      presetName: p.name,
      focus: p.focusMinutes,
      shortBreak: p.shortBreakMinutes,
      longBreak: p.longBreakMinutes,
      interval: p.sessionsBeforeLong,
    });
  }, [patch]);

  const editDuration = useCallback((key: 'focus' | 'shortBreak' | 'longBreak' | 'interval', value: number) => {
    const bounds = RANGE[key];
    patch({ [key]: clamp(value, bounds.min, bounds.max), presetId: 'custom', presetName: 'Custom' } as Partial<StudyConfig>);
  }, [patch]);


  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
      || target.tagName === 'SELECT' || target.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const key = e.key.toLowerCase();
    const onControl = !!target && (target.tagName === 'BUTTON' || target.tagName === 'A');
    if (key === ' ' || key === 'spacebar' || key === 'k') {
      if (onControl && key !== 'k') return;
      e.preventDefault();
      primaryAction();
      return;
    }
    if (key === 'r') { e.preventDefault(); if (view === 'stopwatch') clearStopwatch(); else handleReset(); return; }
    if (key === 'n') { e.preventDefault(); handleSkip(); return; }
    if (key === 'l') { e.preventDefault(); addLap(); return; }
    if (key === 'm') { e.preventDefault(); patch({ sound: !cfg.sound }); return; }
    if (key === 'a') { e.preventDefault(); patch({ autoStart: !cfg.autoStart }); return; }
    if (key === '1') { e.preventDefault(); setView('timer'); return; }
    if (key === '2') { e.preventDefault(); setView('stopwatch'); return; }
    if (key === '3') { e.preventDefault(); setView('history'); return; }
  }, [primaryAction, view, clearStopwatch, handleReset, handleSkip, addLap, patch, cfg.sound, cfg.autoStart]);


  const RADIUS = 86;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const dashOffset = state === 'idle'
    ? CIRCUMFERENCE
    : CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, progress)));

  const primaryLabel = view === 'stopwatch'
    ? (stopwatchRunning ? 'Pause' : stopwatchMs > 0 ? 'Resume' : 'Start')
    : running ? 'Pause'
      : state === 'paused' ? (armedAt !== null ? `Start ${meta.label.toLowerCase()}` : 'Resume')
        : 'Start focus';

  return (
    <div
      ref={rootRef}
      className="stp"
      data-tone={tone}
      data-state={state}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label="Study timer"
    >
      <header className="stp-head">
        <div className="stp-seg" role="tablist" aria-label="Study timer views">
          {([
            ['timer', 'Timer', Timer],
            ['stopwatch', 'Stopwatch', Clock],
            ['history', 'History', History],
          ] as Array<[View, string, IconType]>).map(([id, label, Icon]) => (
            <button
              key={id}
              role="tab"
              aria-selected={view === id}
              className="stp-seg-btn"
              onClick={() => setView(id)}
            >
              <Icon size={12} />
              <span className="stp-seg-label">{label}</span>
            </button>
          ))}
        </div>

        <div className="stp-head-right">
          {(state !== 'idle' || stopwatchRunning) && (
            <span className="stp-live" title={running ? 'Running' : 'Paused'}>
              <span className={`stp-dot ${running || stopwatchRunning ? 'beat' : ''}`} />
              <span className="stp-live-time">
                {state === 'idle' ? formatClock(stopwatchMs) : formatClock(remaining)}
              </span>
            </span>
          )}
          <button
            className="stp-icon-btn"
            onClick={() => patch({ sound: !cfg.sound })}
            title={`${soundEnabled ? 'Mute' : 'Unmute'} the end-of-segment cue  (M)`}
            aria-pressed={soundEnabled}
          >
            {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          <button
            className="stp-icon-btn"
            onClick={() => { setView('timer'); patch({ setupOpen: !cfg.setupOpen }); }}
            title="Session setup"
            aria-pressed={cfg.setupOpen}
          >
            <Sliders size={14} />
          </button>
        </div>
      </header>

      <div className="stp-scroll">
        {view === 'timer' && (
          <div className="stp-body">
            <section className="stp-stage">
              <div className="stp-tag">
                <Hash size={12} />
                <input
                  value={cfg.label}
                  onChange={e => patch({ label: e.target.value.slice(0, 60) })}
                  placeholder="What are you working on?"
                  aria-label="Session subject"
                  spellCheck={false}
                />
              </div>

              <div className="stp-dial">
                <svg className="stp-svg" viewBox="0 0 200 200" aria-hidden="true">
                  <circle className="stp-track" cx="100" cy="100" r={RADIUS} />
                  <circle
                    className="stp-arc"
                    cx="100" cy="100" r={RADIUS}
                    style={{ strokeDasharray: CIRCUMFERENCE, strokeDashoffset: dashOffset }}
                  />
                </svg>

                <div className="stp-face">
                  <span className="stp-mode">
                    <meta.Icon size={11} />
                    {state === 'paused' ? (armedAt !== null ? `${meta.label} ready` : 'Paused') : meta.label}
                  </span>

                  <button
                    className="stp-time"
                    onClick={() => setShowElapsed(v => !v)}
                    title={showElapsed ? 'Showing elapsed — click for remaining' : 'Showing remaining — click for elapsed'}
                    aria-live="off"
                  >
                    {formatClock(displayMs)}
                  </button>

                  <span className="stp-sub">
                    {state === 'idle'
                      ? `${formatSpan(cfg.focus)} focus · ${cfg.presetName}`
                      : `${showElapsed ? 'elapsed' : 'left'} of ${formatSpan(segmentMinutes)}`}
                  </span>
                </div>
              </div>

              <div className="stp-cycle" title={`Long break after ${cfg.interval} focus sessions`}>
                {Array.from({ length: cfg.interval }, (_, i) => (
                  <span
                    key={i}
                    className={`stp-pip ${i < cyclePosition ? 'done' : ''} ${i === cyclePosition && mode === 'focus' ? 'now' : ''}`}
                  />
                ))}
                <Moon className="stp-cycle-end" size={11} />
              </div>

              {armedAt !== null && state === 'paused' && (
                <div className={`stp-armed ${now - armedAt >= 60000 ? 'over' : ''}`}>
                  <Flag size={11} />
                  waiting {formatClock(now - armedAt)}
                </div>
              )}

              <div className="stp-ctrls">
                <button className={`stp-go ${running ? 'quiet' : ''}`} onClick={primaryAction}>
                  {running ? <Pause size={15} /> : <Play size={15} />}
                  {primaryLabel}
                </button>

                {state === 'idle' ? (
                  <>
                    <button className="stp-ghost" onClick={() => beginBreak(false)} title="Start a short break now">
                      <Coffee size={14} /> {formatSpan(cfg.shortBreak)}
                    </button>
                    <button className="stp-ghost" onClick={() => beginBreak(true)} title="Start a long break now">
                      <Moon size={14} /> {formatSpan(cfg.longBreak)}
                    </button>
                  </>
                ) : (
                  <>
                    <button className="stp-ghost" onClick={handleSkip} title={`Skip to ${MODE_META[nextMode].label.toLowerCase()}  (N)`}>
                      <SkipForward size={14} />
                      <span className="stp-ghost-label">Next</span>
                    </button>
                    <button className="stp-ghost danger" onClick={handleReset} title="Discard this segment  (R)">
                      <RotateCcw size={14} />
                      <span className="stp-ghost-label">Reset</span>
                    </button>
                  </>
                )}
              </div>

              <p className="stp-next">
                {state === 'idle'
                  ? `${formatSpan(cfg.focus)} focus, then ${formatSpan(cfg.shortBreak)} off · long break every ${cfg.interval}`
                  : `Up next · ${MODE_META[nextMode].label} · ${formatSpan(nextMinutes)}${cfg.autoStart ? '' : ' · waits for you'}`}
              </p>
            </section>

            <section className="stp-card">
              <div className="stp-card-head">
                <Target size={12} />
                <span className="stp-card-title">Today</span>
                <span className="stp-card-value">
                  {stats.todaySessions}<span className="stp-card-of">/{cfg.goal}</span>
                </span>
                {goalMet && <Check className="stp-met" size={13} />}
                {dayStreak >= 2 && (
                  <span className="stp-streak" title="Consecutive days with a focus session">
                    {dayStreak}-day streak
                  </span>
                )}
              </div>

              <div className="stp-bar" role="progressbar" aria-valuenow={stats.todaySessions} aria-valuemin={0} aria-valuemax={cfg.goal}>
                <div className={`stp-bar-fill ${goalMet ? 'met' : ''}`} style={{ width: `${goalPct}%` }} />
              </div>

              {todayMarks.length > 0 ? (
                <div className="stp-marks">
                  {todayMarks.map(s => (
                    <span
                      key={s.id}
                      className={`stp-mark ${s.type === 'focus' ? 'focus' : 'rest'}`}
                      title={`${SESSION_META[s.type].label} · ${formatSpan(Math.max(1, Math.round(s.actualMs / 60000)))} · ${timeLabel(s.completedAt)}`}
                    />
                  ))}
                </div>
              ) : (
                <p className="stp-hint">
                  No sessions logged yet today — press <kbd className="stp-kbd">Space</kbd> to start the first one.
                </p>
              )}

              <div className="stp-stats">
                <Stat value={String(stats.todaySessions)} label="Sessions" />
                <Stat value={formatSpan(stats.todayMinutes)} label="Focused" />
                <Stat value={String(stats.weekSessions)} label="This week" />
                <Stat value={formatSpan(stats.totalMinutes)} label="All time" />
              </div>
            </section>

            <section className="stp-sec">
              <button
                className="stp-sec-head"
                onClick={() => patch({ setupOpen: !cfg.setupOpen })}
                aria-expanded={cfg.setupOpen}
              >
                <Sliders size={12} />
                <span className="stp-sec-title">Session setup</span>
                <span className="stp-sec-note">
                  {formatSpan(cfg.focus)} · {formatSpan(cfg.shortBreak)} · {formatSpan(cfg.longBreak)}
                </span>
                <ChevronDown className={`stp-chevron ${cfg.setupOpen ? 'open' : ''}`} size={14} />
              </button>

              {cfg.setupOpen && (
                <div className="stp-sec-body">
                  <div className="stp-chips">
                    {TIMER_PRESETS.map(p => (
                      <button
                        key={p.id}
                        className="stp-chip"
                        aria-pressed={cfg.presetId === p.id}
                        onClick={() => applyPreset(p)}
                        title={`${p.focusMinutes}m focus · ${p.shortBreakMinutes}m short · ${p.longBreakMinutes}m long · every ${p.sessionsBeforeLong}`}
                      >
                        {p.name}
                      </button>
                    ))}
                    <button className="stp-chip" aria-pressed={cfg.presetId === 'custom'} disabled={cfg.presetId !== 'custom'}>
                      Custom
                    </button>
                  </div>

                  <div className="stp-grid">
                    <Stepper
                      label="Focus" unit="min" value={cfg.focus} step={5}
                      min={RANGE.focus.min} max={RANGE.focus.max}
                      onChange={v => editDuration('focus', v)}
                    />
                    <Stepper
                      label="Short break" unit="min" value={cfg.shortBreak} step={1}
                      min={RANGE.shortBreak.min} max={RANGE.shortBreak.max}
                      onChange={v => editDuration('shortBreak', v)}
                    />
                    <Stepper
                      label="Long break" unit="min" value={cfg.longBreak} step={5}
                      min={RANGE.longBreak.min} max={RANGE.longBreak.max}
                      onChange={v => editDuration('longBreak', v)}
                    />
                    <Stepper
                      label="Long break every" unit="sessions" value={cfg.interval} step={1}
                      min={RANGE.interval.min} max={RANGE.interval.max}
                      onChange={v => editDuration('interval', v)}
                    />
                    <Stepper
                      label="Daily goal" unit="sessions" value={cfg.goal} step={1}
                      min={RANGE.goal.min} max={RANGE.goal.max}
                      onChange={v => patch({ goal: clamp(v, RANGE.goal.min, RANGE.goal.max) })}
                    />
                  </div>

                  <Toggle
                    checked={cfg.autoStart}
                    onChange={() => patch({ autoStart: !cfg.autoStart })}
                    name="Auto-start next segment"
                    desc={cfg.autoStart ? 'Breaks and focus roll straight on' : 'The next segment waits for Space'}
                  />
                  <Toggle
                    checked={cfg.sound}
                    onChange={() => patch({ sound: !cfg.sound })}
                    name="Sound cue"
                    desc="A short tone when a segment ends"
                  />
                </div>
              )}
            </section>

            <div className="stp-keys">
              <span><kbd className="stp-kbd">Space</kbd> start / pause</span>
              <span><kbd className="stp-kbd">N</kbd> next</span>
              <span><kbd className="stp-kbd">R</kbd> reset</span>
              <span><kbd className="stp-kbd">A</kbd> auto-start</span>
              <span><kbd className="stp-kbd">M</kbd> mute</span>
              <span><kbd className="stp-kbd">1</kbd>–<kbd className="stp-kbd">3</kbd> views</span>
            </div>
          </div>
        )}

        {view === 'stopwatch' && (
          <div className="stp-body">
            <section className="stp-sw-view">
              <div className="stp-sw-time">
                {formatClock(stopwatchMs)}
                <span className="stp-sw-frac">.{Math.floor((stopwatchMs % 1000) / 100)}</span>
              </div>

              <div className="stp-ctrls">
                <button className={`stp-go ${stopwatchRunning ? 'quiet' : ''}`} onClick={primaryAction}>
                  {stopwatchRunning ? <Pause size={15} /> : <Play size={15} />}
                  {primaryLabel}
                </button>
                <button className="stp-ghost" onClick={addLap} disabled={!stopwatchRunning} title="Record a lap  (L)">
                  <Flag size={14} />
                  <span className="stp-ghost-label">Lap</span>
                </button>
                <button className="stp-ghost danger" onClick={clearStopwatch} disabled={stopwatchMs === 0 && laps.length === 0} title="Reset  (R)">
                  <RotateCcw size={14} />
                  <span className="stp-ghost-label">Reset</span>
                </button>
              </div>

              {state !== 'idle' && (
                <p className="stp-warn">Starting the stopwatch clears the active focus timer.</p>
              )}

              {laps.length > 0 ? (
                <div className="stp-laps">
                  {laps.map((total, i) => (
                    <div className="stp-lap" key={i}>
                      <span className="stp-lap-n">{pad(i + 1)}</span>
                      <span className="stp-lap-split">+{formatClock(total - (laps[i - 1] ?? 0))}</span>
                      <span className="stp-lap-total">{formatClock(total)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="stp-hint">Laps you record land here — press <kbd className="stp-kbd">L</kbd> while running.</p>
              )}
            </section>
          </div>
        )}

        {view === 'history' && (
          <div className="stp-body">
            <div className="stp-chips">
              {([['all', 'All'], ['focus', 'Focus'], ['break', 'Breaks']] as Array<[HistoryFilter, string]>).map(([id, label]) => (
                <button
                  key={id}
                  className="stp-chip"
                  aria-pressed={historyFilter === id}
                  onClick={() => setHistoryFilter(id)}
                >
                  {label}
                </button>
              ))}
              <span className="stp-hist-count">
                {stats.totalSessions} focus session{stats.totalSessions === 1 ? '' : 's'} · {formatSpan(stats.totalMinutes)}
              </span>
            </div>

            {groupedHistory.length === 0 ? (
              <div className="stp-empty">
                <span className="stp-empty-icon"><History size={20} /></span>
                <span className="stp-empty-title">Run your first focus session</span>
                <span className="stp-empty-desc">
                  Finished segments land here, grouped by day, so you can see where the hours actually went.
                </span>
                <button className="stp-go" onClick={() => { setView('timer'); beginFocus(); }}>
                  <Play size={15} /> Start {formatSpan(cfg.focus)} of focus
                </button>
              </div>
            ) : (
              <div className="stp-hist">
                {groupedHistory.map(([key, rows]) => {
                  const focusRows = rows.filter(r => r.type === 'focus');
                  const minutes = Math.round(focusRows.reduce((sum, r) => sum + r.actualMs, 0) / 60000);
                  return (
                    <div className="stp-day" key={key}>
                      <div className="stp-day-head">
                        <span className="stp-day-name">{dayLabel(key, todayKey, yesterdayKey)}</span>
                        <span className="stp-day-meta">
                          {focusRows.length} focus · {formatSpan(minutes)}
                        </span>
                      </div>
                      {rows.map(s => {
                        const Meta = SESSION_META[s.type];
                        const planned = Math.round(s.durationMs / 60000);
                        const actual = Math.round(s.actualMs / 60000);
                        return (
                          <div className={`stp-row ${s.type === 'focus' ? 'is-focus' : ''}`} key={s.id}>
                            <span className="stp-row-name">
                              <Meta.Icon size={13} />
                              <span className="stp-row-label">{Meta.label}</span>
                              {s.category ? <span className="stp-row-cat">{s.category}</span> : null}
                            </span>
                            <span className="stp-row-dur" title={`${actual} of ${planned} planned minutes`}>
                              {formatSpan(Math.max(1, actual))}
                              {actual < planned && <span className="stp-row-short">/{planned}m</span>}
                            </span>
                            <span className="stp-row-time">{timeLabel(s.completedAt)}</span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};


const Stat: React.FC<{ value: string; label: string }> = ({ value, label }) => (
  <div className="stp-stat">
    <span className="stp-stat-value">{value}</span>
    <span className="stp-stat-label">{label}</span>
  </div>
);

const Stepper: React.FC<{
  label: string; unit: string; value: number; step: number;
  min: number; max: number; onChange: (value: number) => void;
}> = ({ label, unit, value, step, min, max, onChange }) => (
  <label className="stp-field">
    <span className="stp-field-label">{label}</span>
    <span className="stp-stepper">
      <button
        type="button" className="stp-nudge" disabled={value <= min}
        onClick={() => onChange(value - step)} aria-label={`Decrease ${label}`}
      >
        <Minus size={12} />
      </button>
      <input
        className="stp-num" type="number" inputMode="numeric"
        value={value} min={min} max={max} step={step}
        onChange={e => {
          const raw = e.target.value;
          if (raw === '') return;
          const n = Number(raw);
          if (Number.isFinite(n)) onChange(n);
        }}
        aria-label={`${label} in ${unit}`}
      />
      <span className="stp-unit">{unit}</span>
      <button
        type="button" className="stp-nudge" disabled={value >= max}
        onClick={() => onChange(value + step)} aria-label={`Increase ${label}`}
      >
        <Plus size={12} />
      </button>
    </span>
  </label>
);

const Toggle: React.FC<{
  checked: boolean; onChange: () => void; name: string; desc: string;
}> = ({ checked, onChange, name, desc }) => (
  <button type="button" className="stp-toggle" role="switch" aria-checked={checked} onClick={onChange}>
    <span className="stp-toggle-text">
      <span className="stp-toggle-name">{name}</span>
      <span className="stp-toggle-desc">{desc}</span>
    </span>
    <span className="stp-sw" />
  </button>
);


const stylesheet = `
@keyframes stp-beat { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
@keyframes stp-in { from { opacity: 0; transform: translate3d(0, 4px, 0); } to { opacity: 1; transform: none; } }

.stp {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-base);
  container-type: inline-size;
  outline: none;
}
.stp:focus-visible { outline: 2px solid var(--border-focus); outline-offset: -2px; box-shadow: inset 0 0 0 2px var(--bg-active); }


.stp-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 0 0 auto;
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-secondary);
}
.stp-seg {
  display: flex;
  gap: 2px;
  padding: 2px;
  min-width: 0;
  background: var(--bg-hover);
  border-radius: var(--radius-md);
}
.stp-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  font: inherit;
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    color var(--dur-fast) var(--ease-soft);
}
.stp-seg-btn:hover { color: var(--text-secondary); }
.stp-seg-btn[aria-selected='true'] {
  background: var(--bg-surface);
  border-color: var(--border-secondary);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}
.stp-seg-btn:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }

.stp-head-right {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-left: auto;
  min-width: 0;
}
.stp-live { display: inline-flex; align-items: center; gap: var(--space-2); padding-right: var(--space-1); }
.stp-live-time {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-sm);
  color: var(--text-secondary);
}
.stp-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: var(--radius-full);
  background: var(--text-quaternary);
  transition: background-color var(--dur-fast) var(--ease-soft);
}
.stp-dot.beat { animation: stp-beat 2s var(--ease-soft) infinite; }
.stp[data-tone='focus'] .stp-dot { background: var(--accent); }
.stp[data-tone='break'] .stp-dot { background: var(--success); }
.stp[data-state='paused'] .stp-dot { background: var(--warning); animation: none; }

.stp-icon-btn {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    color var(--dur-fast) var(--ease-soft);
}
.stp-icon-btn:hover { background: var(--bg-hover); color: var(--text-primary); }
.stp-icon-btn[aria-pressed='false'] { color: var(--text-quaternary); }
.stp-icon-btn:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }


.stp-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.stp-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  padding: var(--space-4) var(--space-4) var(--space-6);
  animation: stp-in var(--dur-quick) var(--ease-soft) both;
}


.stp-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.stp-tag {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  max-width: 300px;
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  color: var(--text-quaternary);
  transition: border-color var(--dur-fast) var(--ease-soft), box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-tag:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.stp-tag input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: var(--text-sm);
  outline: none;
}
.stp-tag input::placeholder { color: var(--input-placeholder); }

.stp-dial { position: relative; width: min(100%, 236px); aspect-ratio: 1 / 1; }
.stp-svg { display: block; width: 100%; height: 100%; }
.stp-track { fill: none; stroke: var(--border-primary); stroke-width: 6; }
.stp-arc {
  fill: none;
  stroke: var(--text-quaternary);
  stroke-width: 7;
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: center;
  transform-box: fill-box;
  transition:
    stroke-dashoffset var(--dur-normal) var(--ease-soft),
    stroke var(--dur-normal) var(--ease-soft);
}
.stp[data-tone='focus'] .stp-arc { stroke: var(--accent); }
.stp[data-tone='break'] .stp-arc { stroke: var(--success); }
.stp[data-state='paused'] .stp-arc { stroke: var(--warning); }

.stp-face {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: 0 var(--space-5);
  text-align: center;
}
.stp-mode {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-tertiary);
  transition: color var(--dur-normal) var(--ease-soft);
}
.stp[data-tone='focus'] .stp-mode { color: var(--text-accent); }
.stp[data-tone='break'] .stp-mode { color: var(--success); }
.stp[data-state='paused'] .stp-mode { color: var(--warning); }

.stp-time {
  padding: 0;
  border: none;
  background: none;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: clamp(28px, 13cqi, 42px);
  line-height: var(--leading-tight);
  letter-spacing: var(--track-tight);
  cursor: pointer;
  outline: none;
  border-radius: var(--radius-sm);
  transition: color var(--dur-fast) var(--ease-soft), box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-time:hover { color: var(--text-secondary); }
.stp-time:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 3px; box-shadow: 0 0 0 2px var(--bg-active); }

.stp-sub { font-size: var(--text-2xs); color: var(--text-quaternary); font-variant-numeric: tabular-nums; }

.stp-cycle { display: flex; align-items: center; gap: 5px; }
.stp-pip {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  border: 1px solid var(--border-strong);
  background: transparent;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-pip.done { background: var(--accent); border-color: var(--accent); }
.stp-pip.now { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.stp-cycle-end { color: var(--text-quaternary); margin-left: 2px; }

.stp-armed {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-2xs);
  font-variant-numeric: tabular-nums;
  color: var(--warning);
  transition: color var(--dur-fast) var(--ease-soft);
}
.stp-armed.over { color: var(--danger); }

.stp-ctrls {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}
.stp-go {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 32px;
  padding: 0 var(--space-4);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--accent);
  color: var(--text-on-accent);
  font: inherit;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    color var(--dur-fast) var(--ease-soft),
    box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-go:hover { background: var(--accent-hover); }
.stp-go:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 3px; box-shadow: 0 0 0 2px var(--bg-active); }
.stp-go.quiet {
  background: var(--bg-active);
  border-color: var(--accent-muted);
  color: var(--text-accent);
}
.stp-go.quiet:hover { background: var(--bg-selected); }

.stp-ghost {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    color var(--dur-fast) var(--ease-soft),
    box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-ghost:hover:not(:disabled) { background: var(--bg-press); color: var(--text-primary); }
.stp-ghost:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.stp-ghost:disabled { color: var(--text-disabled); cursor: default; }
.stp-ghost.danger:hover:not(:disabled) {
  background: var(--danger-subtle);
  border-color: var(--border-danger);
  color: var(--danger);
}

.stp-next {
  margin: 0;
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  text-align: center;
  font-variant-numeric: tabular-nums;
}


.stp-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-3);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
}
.stp-card-head { display: flex; align-items: center; gap: var(--space-2); min-width: 0; color: var(--text-quaternary); }
.stp-card-title {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-quaternary);
}
.stp-card-value {
  margin-left: auto;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-md);
  color: var(--text-primary);
}
.stp-card-of { color: var(--text-quaternary); font-size: var(--text-sm); }
.stp-met { color: var(--success); flex: none; }
.stp-streak {
  flex: none;
  padding: 1px var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  font-size: var(--text-2xs);
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}

.stp-bar {
  height: 5px;
  border-radius: var(--radius-full);
  background: var(--bg-press);
  overflow: hidden;
}
.stp-bar-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition:
    width var(--dur-normal) var(--ease-soft),
    background-color var(--dur-normal) var(--ease-soft);
}
.stp-bar-fill.met { background: var(--success); }

.stp-marks { display: flex; flex-wrap: wrap; gap: 4px; }
.stp-mark { width: 4px; height: 14px; border-radius: var(--radius-xs); background: var(--border-strong); }
.stp-mark.focus { background: var(--accent); }

.stp-hint { margin: 0; font-size: var(--text-2xs); color: var(--text-quaternary); line-height: var(--leading-relaxed); }
.stp-warn { margin: 0; font-size: var(--text-2xs); color: var(--warning); text-align: center; }

.stp-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(74px, 1fr)); gap: var(--space-2); }
.stp-stat {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
}
.stp-stat-value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-md);
  color: var(--text-primary);
}
.stp-stat-label {
  font-size: var(--text-2xs);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-quaternary);
}


.stp-sec {
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-lg);
  background: var(--bg-secondary);
  overflow: hidden;
  min-width: 0;
}
.stp-sec-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  outline: none;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.stp-sec-head:hover { background: var(--bg-hover); color: var(--text-secondary); }
.stp-sec-head:focus-visible { outline: 2px solid var(--border-focus); outline-offset: -2px; box-shadow: inset 0 0 0 2px var(--bg-active); }
.stp-sec-title {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
}
.stp-sec-note {
  margin-left: auto;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stp-chevron { flex: none; transition: transform var(--dur-fast) var(--ease-soft); }
.stp-chevron.open { transform: rotate(180deg); }
.stp-sec-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-1) var(--space-3) var(--space-3);
  animation: stp-in var(--dur-quick) var(--ease-soft) both;
}

.stp-chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); min-width: 0; }
.stp-chip {
  padding: 3px var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-full);
  background: var(--bg-hover);
  color: var(--text-tertiary);
  font: inherit;
  font-size: var(--text-xs);
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    color var(--dur-fast) var(--ease-soft);
}
.stp-chip:hover:not(:disabled) { background: var(--bg-press); color: var(--text-primary); }
.stp-chip[aria-pressed='true'] { background: var(--bg-active); border-color: var(--accent-muted); color: var(--text-accent); }
.stp-chip:disabled { cursor: default; color: var(--text-disabled); }
.stp-chip:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }

.stp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(136px, 1fr)); gap: var(--space-2); }
.stp-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.stp-field-label {
  font-size: var(--text-2xs);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-quaternary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stp-stepper {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  padding: 2px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-input);
  transition: border-color var(--dur-fast) var(--ease-soft), box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-stepper:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.stp-nudge {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  outline: none;
  transition: background-color var(--dur-fast) var(--ease-soft), color var(--dur-fast) var(--ease-soft);
}
.stp-nudge:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
.stp-nudge:disabled { color: var(--text-disabled); cursor: default; }
.stp-nudge:focus-visible { outline: 2px solid var(--border-focus); outline-offset: -2px; box-shadow: inset 0 0 0 2px var(--bg-active); }
.stp-num {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-base);
  text-align: center;
  outline: none;
  -moz-appearance: textfield;
  appearance: textfield;
}
.stp-num::-webkit-outer-spin-button,
.stp-num::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.stp-unit { flex: none; font-size: var(--text-2xs); color: var(--text-quaternary); }

.stp-toggle {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  color: var(--text-secondary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--dur-fast) var(--ease-soft),
    border-color var(--dur-fast) var(--ease-soft),
    box-shadow var(--dur-fast) var(--ease-soft);
}
.stp-toggle:hover { background: var(--bg-press); }
.stp-toggle:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 2px var(--bg-active); }
.stp-toggle-text { display: flex; flex-direction: column; gap: 1px; flex: 1 1 auto; min-width: 0; }
.stp-toggle-name { font-size: var(--text-sm); color: var(--text-primary); }
.stp-toggle-desc { font-size: var(--text-2xs); color: var(--text-quaternary); }
.stp-sw {
  position: relative;
  flex: none;
  width: 30px;
  height: 17px;
  border-radius: var(--radius-full);
  background: var(--bg-press);
  transition: background-color var(--dur-fast) var(--ease-soft);
}
.stp-sw::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: var(--radius-full);
  background: var(--text-tertiary);
  transition: transform var(--dur-fast) var(--ease-soft), background-color var(--dur-fast) var(--ease-soft);
}
.stp-toggle[aria-checked='true'] .stp-sw { background: var(--accent); }
.stp-toggle[aria-checked='true'] .stp-sw::after {
  background: var(--text-on-accent);
  transform: translate3d(13px, 0, 0);
}

.stp-keys {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-3);
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
}
.stp-kbd {
  font-family: var(--font-mono);
  font-size: var(--text-2xs);
  padding: 0 5px;
  border: 1px solid var(--border-secondary);
  border-bottom-width: 2px;
  border-radius: var(--radius-xs);
  background: var(--bg-hover);
  color: var(--text-tertiary);
}


.stp-sw-view {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  min-width: 0;
  padding-top: var(--space-6);
}
.stp-sw-time {
  display: flex;
  align-items: baseline;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: clamp(34px, 16cqi, 54px);
  line-height: var(--leading-tight);
  letter-spacing: var(--track-tight);
  color: var(--text-primary);
}
.stp-sw-frac { font-size: 0.44em; color: var(--text-tertiary); }
.stp-laps { display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0; }
.stp-lap {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-sm);
}
.stp-lap-n { color: var(--text-quaternary); }
.stp-lap-split { color: var(--text-secondary); }
.stp-lap-total { color: var(--text-primary); }


.stp-hist-count {
  margin-left: auto;
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stp-hist { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
.stp-day { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.stp-day-head {
  position: sticky;
  top: 0;
  z-index: var(--z-raised);
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-1) 0 var(--space-2);
  background: var(--bg-primary);
  border-bottom: 1px solid var(--border-secondary);
  margin-bottom: var(--space-1);
}
.stp-day-name {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-secondary);
}
.stp-day-meta {
  margin-left: auto;
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.stp-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-2);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  transition: background-color var(--dur-fast) var(--ease-soft), border-color var(--dur-fast) var(--ease-soft);
}
.stp-row:hover { background: var(--bg-hover); border-color: var(--border-primary); }
.stp-row-name {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  color: var(--text-tertiary);
  font-size: var(--text-sm);
}
.stp-row.is-focus .stp-row-name { color: var(--text-secondary); }
.stp-row-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stp-row-cat {
  flex: 0 1 auto;
  min-width: 0;
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  background: var(--bg-hover);
  color: var(--text-quaternary);
  font-size: var(--text-2xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stp-row-dur {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-sm);
  color: var(--text-primary);
  white-space: nowrap;
}
.stp-row-short { color: var(--text-quaternary); }
.stp-row-time {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--text-2xs);
  color: var(--text-quaternary);
  white-space: nowrap;
}

.stp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-10) var(--space-5);
  text-align: center;
}
.stp-empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-lg);
  background: var(--bg-hover);
  color: var(--text-quaternary);
}
.stp-empty-title { font-size: var(--text-md); font-weight: var(--weight-semibold); color: var(--text-secondary); }
.stp-empty-desc { max-width: 34ch; font-size: var(--text-sm); line-height: var(--leading-relaxed); color: var(--text-quaternary); }


@container (max-width: 320px) {
  .stp-dial { width: min(100%, 176px); }
  .stp-seg-label { display: none; }
  .stp-ghost-label { display: none; }
  .stp-body { padding: var(--space-3) var(--space-3) var(--space-5); }
}

@media (prefers-reduced-motion: reduce) {
  .stp-dot.beat { animation: none; }
  .stp-body,
  .stp-sec-body { animation: none; }
}
`;
