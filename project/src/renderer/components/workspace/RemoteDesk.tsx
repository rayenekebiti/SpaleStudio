import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, ExternalLink, Maximize2, Minimize2, Monitor, MonitorPlay, MousePointer2, Pause, Play, RefreshCw, Search, X } from 'lucide-react';
import {
  inputSaid, installedShown, isOlderThere, keyToSend, monitorLabel, openPrograms, programLine, saidThere, screenFrame, screenPoint, wheelNotches,
  type InstalledProgram, type OpenProgram, type ScreenFrame,
} from '../../lib/remote-desk-model';
import { LiveError, openLive, type LiveProblem } from '../../lib/remote-live';

type Call = (method: string, params?: Record<string, unknown>) => Promise<any>;
const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');

const PROGRAMS_EVERY_MS = 5000;
const SCREEN_MOST_FPS = 20;
const SCREEN_AT_ONCE = 2;
const DRAG_FROM_PX = 5;
const INPUT_WAITING_MOST = 40;
const TYPED_TOGETHER_MOST = 200;
type Input = Record<string, unknown> & { action: string };
const SCREEN_AGAIN_MS = 3000;
const SCREEN_WIDTH = 1280;
const SCREEN_WIDTH_BIG = 1920;
const clock = () => { const now = new Date(); return [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };

export const RemotePrograms: React.FC<{ computer: string; call: Call }> = ({ computer, call }) => {
  const [open, setOpen] = useState<OpenProgram[] | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ rows: InstalledProgram[]; more: number } | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [older, setOlder] = useState(false);
  const later = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const fail = useCallback((failure: unknown) => {
    const said = reason(failure);
    if (isOlderThere(said)) setOlder(true);
    setError(saidThere(said, computer));
  }, [computer]);
  const read = useCallback(async () => {
    try { setOpen(openPrograms(await call('programs.list'))); setError(''); } catch (failure) { fail(failure); }
  }, [call, fail]);
  const readSoon = useCallback(() => { later.current.push(setTimeout(() => void read(), 1200), setTimeout(() => void read(), 3500)); }, [read]);

  useEffect(() => {
    if (older) return undefined;
    void read();
    const timer = setInterval(() => void read(), PROGRAMS_EVERY_MS);
    return () => clearInterval(timer);
  }, [read, older]);
  useEffect(() => () => { later.current.forEach(clearTimeout); }, []);
  useEffect(() => {
    if (older) return undefined;
    const timer = setTimeout(() => {
      void call('programs.installed', { query: query.trim() }).then((answer) => setFound(installedShown(answer, query)), fail);
    }, query ? 220 : 0);
    return () => clearTimeout(timer);
  }, [call, fail, query, older]);

  const launch = async (program: InstalledProgram) => {
    setBusy(`open ${program.path}`); setError(''); setNote('');
    try {
      await call('programs.launch', { path: program.path });
      setNote(`Opened ${program.name} on ${computer}.`);
      readSoon();
    } catch (failure) { fail(failure); } finally { setBusy(''); }
  };
  const close = async (program: OpenProgram) => {
    setBusy(`close ${program.pid}`); setError(''); setNote('');
    try {
      const done = await call('programs.close', { pid: program.pid });
      setNote(done?.asked
        ? `Asked ${program.name} to close. If it stays open, it is asking something on ${computer}, such as whether to save.`
        : `${program.name} has no window left to close.`);
      readSoon();
    } catch (failure) { fail(failure); } finally { setBusy(''); }
  };

  return (
    <div className="rst-detail">
      <div className="rst-detail-hd">
        <AppWindow size={14} /><b>Programs on {computer}</b>
        <i>{older ? '' : open ? `${open.length} open` : 'reading…'}</i>
        <span className="rst-grow" />
        <button type="button" className="rst-icon" onClick={() => void read()} disabled={older} aria-label="Read again"><RefreshCw size={14} /></button>
      </div>
      {error && <p className="rst-error" role="alert">{error}</p>}
      {note && !error && <p className="rst-note" role="status">{note}</p>}
      {!older && (
        <div className="rst-desk-cols">
          <section className="rst-desk-col">
            <h5>Open now</h5>
            <ul className="rst-rows">
              {open && open.length === 0 && <li className="rst-quiet">No program has a window open on {computer}.</li>}
              {(open ?? []).map((program) => (
                <li key={program.pid}>
                  <span className="rst-row-txt"><b>{program.name}</b><i>{programLine(program)}</i></span>
                  {program.self
                    ? <i className="rst-tag">This is SpaleStudio there</i>
                    : (
                      <button type="button" className="rst-btn" disabled={busy === `close ${program.pid}`} onClick={() => void close(program)} aria-label={`Close ${program.name} on ${computer}`}>
                        <X size={13} />Close
                      </button>
                    )}
                </li>
              ))}
            </ul>
          </section>
          <section className="rst-desk-col">
            <h5>Open a program</h5>
            <label className="rst-search">
              <Search size={13} aria-hidden="true" />
              <input value={query} placeholder={`Search ${computer}’s Start menu`} spellCheck={false} onChange={(e) => setQuery(e.target.value)} aria-label={`Search ${computer}’s Start menu`} />
            </label>
            <ul className="rst-rows">
              {found && found.rows.length === 0 && <li className="rst-quiet">{query.trim() ? `Nothing in ${computer}’s Start menu is called that.` : `${computer}’s Start menu is empty.`}</li>}
              {(found?.rows ?? []).map((program) => (
                <li key={program.path}>
                  <span className="rst-row-txt"><b>{program.name}</b></span>
                  <button type="button" className="rst-btn" disabled={busy === `open ${program.path}`} onClick={() => void launch(program)} aria-label={`Open ${program.name} on ${computer}`}>
                    <Play size={13} />Open
                  </button>
                </li>
              ))}
              {found && found.more > 0 && <li className="rst-quiet">{found.more} more. Type some of its name.</li>}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
};

export const RemoteScreen: React.FC<{ computer: string; host: string; call: Call; big: boolean; onBig: (big: boolean) => void }> = ({ computer, host, call, big, onBig }) => {
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const [liveStep, setLiveStep] = useState('');
  const [liveDone, setLiveDone] = useState('');
  const [liveProblem, setLiveProblem] = useState<LiveProblem | null>(null);
  const live = async () => {
    if (liveStep) return;
    setLiveProblem(null); setLiveDone(''); setLiveStep(`Asking ${computer}`);
    try {
      await openLive({ name: computer, host }, call, setLiveStep);
      setLiveDone(`${computer} is open in Moonlight, in its own window. The pictures here are paused while you use it.`);
      setPaused(true);
    } catch (failure) {
      setLiveProblem(failure instanceof LiveError ? failure.problem : { text: reason(failure) });
    } finally { setLiveStep(''); }
  };
  const [monitor, setMonitor] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [at, setAt] = useState('');
  const [fps, setFps] = useState(0);

  const [control, setControl] = useState(false);
  const [inputError, setInputError] = useState('');
  const [noDrag, setNoDrag] = useState(false);
  const screen = useRef<HTMLDivElement | null>(null);
  const picture = useRef<HTMLImageElement | null>(null);
  const waiting = useRef<Input[]>([]);
  const sending = useRef(false);
  const press = useRef<{ x: number; y: number; clientX: number; clientY: number; dragging: boolean } | null>(null);
  const wheel = useRef(0);
  const shown = useRef<ScreenFrame | null>(null);
  shown.current = frame;

  const send = useCallback((input: Input) => {
    const list = waiting.current;
    const last = list[list.length - 1];
    if (input.action === 'move' && last?.action === 'move') list[list.length - 1] = input;
    else if (input.action === 'type' && last?.action === 'type' && `${last.text}${input.text}`.length <= TYPED_TOGETHER_MOST) list[list.length - 1] = { ...last, text: `${last.text}${input.text}` };
    else list.push(input);
    if (list.length > INPUT_WAITING_MOST) waiting.current = list.filter((one, index) => one.action !== 'move' || index === list.length - 1);
    if (sending.current) return;
    sending.current = true;
    void (async () => {
      try {
        while (waiting.current.length) {
          const next = waiting.current.shift()!;
          try { await call('screen.input', next); setInputError(''); } catch (failure) {
            const said = inputSaid(reason(failure), computer);
            if (said.noDrag) {
              setNoDrag(true); setInputError(said.text);
              if (next.action === 'up') waiting.current.unshift({ ...next, action: 'click' });
              continue;
            }
            waiting.current = [];
            setInputError(said.text);
            if (said.older) setControl(false);
          }
        }
      } finally { sending.current = false; }
    })();
  }, [call, computer]);

  const pointAt = (event: { clientX: number; clientY: number }, clamp = false) => {
    const [img, now] = [picture.current, shown.current];
    return img && now ? screenPoint(img.getBoundingClientRect(), now, event.clientX, event.clientY, clamp) : null;
  };
  const there = (point: { x: number; y: number }) => ({ monitor: shown.current?.monitor ?? 0, x: point.x, y: point.y });

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!control) return;
    screen.current?.focus();
    if (event.button !== 0) return;
    const point = pointAt(event);
    if (!point) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { }
    press.current = { ...point, clientX: event.clientX, clientY: event.clientY, dragging: false };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!control) return;
    const held = press.current;
    if (held && !held.dragging && !noDrag && Math.hypot(event.clientX - held.clientX, event.clientY - held.clientY) >= DRAG_FROM_PX) {
      held.dragging = true;
      send({ action: 'down', ...there(held) });
    }
    const point = pointAt(event, !!held?.dragging);
    if (point) send({ action: 'move', ...there(point) });
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const held = press.current;
    if (!control || !held || event.button !== 0) return;
    press.current = null;
    send(held.dragging ? { action: 'up', ...there(pointAt(event, true) ?? held) } : { action: 'click', ...there(pointAt(event) ?? held) });
  };
  const onPointerCancel = () => {
    const held = press.current;
    press.current = null;
    if (held?.dragging) send({ action: 'up' });
  };
  const onContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!control) return;
    event.preventDefault();
    const point = pointAt(event);
    if (point) send({ action: 'right', ...there(point) });
  };
  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!control) return;
    const point = pointAt(event);
    if (!point) return;
    wheel.current += event.deltaMode === 1 ? event.deltaY * (100 / 3) : event.deltaY;
    const { notches, rest } = wheelNotches(wheel.current);
    wheel.current = rest;
    if (notches) send({ action: 'scroll', amount: notches, ...there(point) });
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!control || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    const what = keyToSend(event);
    if (what) send('text' in what ? { action: 'type', text: what.text } : { action: 'key', keys: what.keys });
  };
  const pressKeys = (keys: string) => { send({ action: 'key', keys }); screen.current?.focus(); };
  const letGo = useCallback(() => {
    const held = press.current;
    press.current = null;
    wheel.current = 0;
    waiting.current = waiting.current.filter((one) => one.action !== 'move');
    if (held?.dragging) send({ action: 'up' });
  }, [send]);
  useEffect(() => { if (control) screen.current?.focus(); else letGo(); }, [control, letGo]);
  useEffect(() => { if (paused) setControl(false); }, [paused]);
  useEffect(() => () => letGo(), []);

  useEffect(() => {
    if (paused) return undefined;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let out = 0;
    let asked = 0;
    let number = 0;
    let newest = 0;
    let older = false;
    let notBefore = 0;
    let shownAt: number[] = [];
    let counted = 0;
    const every = 1000 / SCREEN_MOST_FPS;
    const ask = () => {
      if (!live || older || out >= SCREEN_AT_ONCE) return;
      const wait = Math.max(asked + every, notBefore) - Date.now();
      if (wait > 0) {
        if (!timer) timer = setTimeout(() => { timer = null; ask(); }, wait);
        return;
      }
      asked = Date.now();
      out += 1;
      const mine = ++number;
      call('screen.capture', { maxWidth: big ? SCREEN_WIDTH_BIG : SCREEN_WIDTH, ...(monitor === null ? {} : { monitor }) }).then((answer) => {
        if (!live) return;
        const got = screenFrame(answer);
        if (!got || mine < newest) return;
        newest = mine;
        setFrame(got); setError('');
        const now = Date.now();
        shownAt = [...shownAt.filter((when) => now - when < 1000), now];
        if (now - counted >= 500) { counted = now; setFps(shownAt.length); setAt(clock()); }
      }, (failure) => {
        if (!live) return;
        const said = reason(failure);
        setError(saidThere(said, computer));
        if (isOlderThere(said)) older = true; else notBefore = Date.now() + SCREEN_AGAIN_MS;
      }).then(() => { out -= 1; ask(); });
      ask();
    };
    ask();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [call, computer, monitor, paused, big]);
  useEffect(() => () => onBig(false), []);

  const monitors = frame?.monitors ?? [];
  return (
    <div className="rst-detail">
      <div className="rst-detail-hd">
        <Monitor size={14} /><b>Screen of {computer}</b>
        <i>{!frame ? (error ? '' : `asking ${computer} for its screen…`) : paused ? `paused at ${at}` : `live · ${at}${fps ? ` · ${fps} fps` : ''}`}</i>
        <span className="rst-grow" />
        {monitors.length > 1 && (
          <select className="rst-pick" value={frame?.monitor ?? 0} onChange={(e) => setMonitor(Number(e.target.value))} aria-label={`Which of ${computer}’s screens`}>
            {monitors.map((one) => <option key={one.index} value={one.index}>{monitorLabel(one)}</option>)}
          </select>
        )}
        <button type="button" className={`rst-btn${control ? ' is-on' : ''}`} onClick={() => { setInputError(''); setControl((now) => !now); }} disabled={!frame || paused} aria-pressed={control}
          title={control ? `Stop using ${computer}’s mouse and keyboard from here` : `Use ${computer}’s mouse and keyboard from here`}>
          <MousePointer2 size={13} />{control ? 'Controlling' : 'Control'}
        </button>
        <button type="button" className="rst-btn" onClick={() => setPaused((now) => !now)} disabled={!frame}>
          {paused ? <Play size={13} /> : <Pause size={13} />}{paused ? 'Go on' : 'Pause'}
        </button>
        <button type="button" className="rst-btn" onClick={() => onBig(!big)} aria-pressed={big}>
          {big ? <Minimize2 size={13} /> : <Maximize2 size={13} />}{big ? 'Smaller' : 'Bigger'}
        </button>
        <button type="button" className="rst-btn is-primary" onClick={() => void live()} disabled={!!liveStep}
          title={`${computer}’s screen as video, with mouse and keyboard, in Moonlight on this computer`}>
          <MonitorPlay size={13} />Live in Moonlight
        </button>
      </div>
      {error && <p className="rst-error" role="alert">{error}</p>}
      {inputError && <p className="rst-error" role="alert">{inputError}</p>}
      {control && !inputError && (
        <p className="rst-note" role="status">
          The mouse on the picture and the keys you press go to {computer}. Click outside the picture to type here again.
          <button type="button" className="rst-link" onClick={() => pressKeys('win')}>Windows key</button>
          <button type="button" className="rst-link" onClick={() => pressKeys('alt+tab')}>Alt+Tab</button>
        </p>
      )}
      {liveStep && <p className="rst-note" role="status"><RefreshCw size={13} className="rst-spin" aria-hidden="true" />{liveStep}…</p>}
      {!liveStep && liveDone && <p className="rst-note" role="status">{liveDone}</p>}
      {!liveStep && liveProblem && (
        <p className="rst-error" role="alert">
          {liveProblem.text}
          {liveProblem.link && (
            <button type="button" className="rst-link" onClick={() => void window.spalestudio.openExternalUrl(liveProblem.link!.url)}>
              <ExternalLink size={12} aria-hidden="true" />{liveProblem.link.label}
            </button>
          )}
        </p>
      )}
      <div ref={screen} className={`rst-screen${control ? ' is-controlled' : ''}`} tabIndex={control ? 0 : -1}
        aria-label={control ? `${computer}’s screen: the mouse and the keys go to it` : undefined}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
        onContextMenu={onContextMenu} onWheel={onWheel} onKeyDown={onKeyDown}>
        {frame && <img ref={picture} src={`data:image/jpeg;base64,${frame.jpeg}`} alt={`What ${computer}’s screen shows`} draggable={false} />}
      </div>
    </div>
  );
};
