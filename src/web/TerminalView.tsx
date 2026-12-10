import React, { useEffect, useRef, useState } from 'react';
import { CornerDownLeft } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { TERMINAL_THEMES, TERMINAL_THEME_FOR_APP } from '../shared/constants';
import { reason, type Push } from './link';
import { onPush, onReady, webCall } from './store';

// The real screen of an agent's terminal on that computer, drawn with xterm the way a watched terminal is drawn in
// another SpaleStudio (RemoteStudio's LiveTerminal): the first push is the whole screen, the ones after it are what
// the terminal printed since, and the watch is renewed before it runs out there.

const RENEW_MS = 20_000;
const BASE_FONT = 13;
const SMALLEST_FONT = 6;
// The terminals are on a Windows computer whatever browser shows them, so xterm reads their output as ConPTY's.
const WINDOWS_PTY = { backend: 'conpty' as const, buildNumber: 21376 };
const KEYS: Array<{ label: string; hint: string; data: string }> = [
  { label: 'Esc', hint: 'Escape', data: '\x1b' },
  { label: 'Tab', hint: 'Tab', data: '\t' },
  { label: 'Shift+Tab', hint: 'Shift and Tab', data: '\x1b[Z' },
  { label: 'Ctrl+C', hint: 'Control and C', data: '\x03' },
  { label: '↑', hint: 'Up arrow', data: '\x1b[A' },
  { label: '↓', hint: 'Down arrow', data: '\x1b[B' },
  { label: '←', hint: 'Left arrow', data: '\x1b[D' },
  { label: '→', hint: 'Right arrow', data: '\x1b[C' },
  { label: 'Enter', hint: 'Enter', data: '\r' },
];

interface ScreenPush { kind: 'terminal' | 'terminal-data'; sessionId: string; screen?: string; data?: string; cols?: number; rows?: number }

function palette() {
  const theme = document.documentElement.getAttribute('data-theme') ?? 'dark';
  return TERMINAL_THEMES[TERMINAL_THEME_FOR_APP[theme] ?? 'spale-dark'] ?? TERMINAL_THEMES['spale-dark'];
}

export const TerminalView: React.FC<{ sessionId: string; name: string; running: boolean; computer: string }> = ({ sessionId, name, running, computer }) => {
  const box = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const send = useRef<(data: string) => void>(() => undefined);
  const [live, setLive] = useState(false);
  const [size, setSize] = useState('');
  const [problem, setProblem] = useState('');
  const [line, setLine] = useState('');

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
    const term = new Terminal({
      fontFamily: mono, fontSize: BASE_FONT, lineHeight: 1.2, customGlyphs: true, cursorStyle: 'bar', cursorBlink: false,
      scrollback: 5000, windowsPty: WINDOWS_PTY, theme: palette(), minimumContrastRatio: 4.5, allowProposedApi: true,
    });
    terminal.current = term;
    term.open(el);
    // A screen sent again holds the questions the program once asked its terminal; answering them here would type
    // into the agent on that computer.
    const quiet = () => true;
    const parser = [
      term.parser.registerCsiHandler({ final: 'n' }, quiet),
      term.parser.registerCsiHandler({ prefix: '?', final: 'n' }, quiet),
      term.parser.registerCsiHandler({ final: 'c' }, quiet),
      term.parser.registerCsiHandler({ prefix: '>', final: 'c' }, quiet),
      term.parser.registerCsiHandler({ prefix: '=', final: 'c' }, quiet),
      term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, quiet),
      term.parser.registerCsiHandler({ final: 't' }, quiet),
      term.parser.registerCsiHandler({ intermediates: '$', final: 'p' }, quiet),
      term.parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, quiet),
      term.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, quiet),
      ...[4, 10, 11, 12, 104].map((code) => term.parser.registerOscHandler(code, (data) => data.includes('?'))),
    ];

    // The terminal keeps the size it has on that computer; the page fits it by its letters, not by resizing it there.
    const fit = () => {
      const screen = el.querySelector<HTMLElement>('.xterm-screen');
      const holder = el.parentElement;
      if (!screen || !holder || !screen.offsetWidth || !screen.offsetHeight) return;
      const now = term.options.fontSize ?? BASE_FONT;
      const ratio = Math.min((holder.clientWidth - 8) / screen.offsetWidth, (holder.clientHeight - 8) / screen.offsetHeight);
      const next = Math.max(SMALLEST_FONT, Math.min(BASE_FONT, Math.floor(now * ratio * 4) / 4));
      if (Math.abs(next - now) >= 0.25) term.options.fontSize = next;
    };
    const resize = (cols?: number, rows?: number) => {
      if (!cols || !rows || (cols === term.cols && rows === term.rows)) return;
      term.resize(cols, rows);
      setSize(`${cols}×${rows}`);
      requestAnimationFrame(fit);
    };
    const observer = new ResizeObserver(() => requestAnimationFrame(fit));
    if (el.parentElement) observer.observe(el.parentElement);

    let started = false;
    const offPush = onPush((push: Push) => {
      const event = push as unknown as ScreenPush;
      if ((event.kind !== 'terminal' && event.kind !== 'terminal-data') || event.sessionId !== sessionId) return;
      if (event.kind === 'terminal') {
        started = true;
        term.reset();
        resize(event.cols, event.rows);
        term.write(event.screen ?? '', () => term.scrollToBottom());
        setLive(true);
        requestAnimationFrame(fit);
      } else if (started) {
        resize(event.cols, event.rows);
        if (event.data) term.write(event.data);
      }
    });

    let pending = '';
    let sending = false;
    const flush = async () => {
      if (sending || !pending) return;
      sending = true;
      const data = pending;
      pending = '';
      try { await webCall('terminal.write', { sessionId, data }); setProblem(''); } catch (failure) { setProblem(reason(failure)); }
      finally { sending = false; if (pending) void flush(); }
    };
    const type = (data: string) => {
      if (data === '\x1b[I' || data === '\x1b[O') return;
      pending += data;
      void flush();
    };
    send.current = type;
    const input = [term.onData(type), term.onBinary(type)];

    const watch = () => webCall('terminal.watch', { sessionId });
    void watch().catch((failure) => setProblem(reason(failure)));
    const renew = setInterval(() => { void watch().catch(() => undefined); }, RENEW_MS);
    // After the link comes back the other side has forgotten this watch and sends the whole screen again.
    const offReady = onReady(() => { started = false; void watch().catch((failure) => setProblem(reason(failure))); });
    return () => {
      clearInterval(renew);
      offReady();
      offPush();
      void webCall('terminal.unwatch', { sessionId }).catch(() => undefined);
      observer.disconnect();
      input.forEach((d) => d.dispose());
      parser.forEach((d) => d.dispose());
      send.current = () => undefined;
      term.dispose();
      terminal.current = null;
    };
  }, [sessionId]);

  const submitLine = () => {
    send.current(`${line}\r`);
    setLine('');
  };

  return (
    <div className="web-terminal">
      <div className="web-terminal-head">
        <span className="web-quiet">{live ? `Live from ${computer || 'that computer'}` : 'Asking for the screen…'}</span>
        {live && size && <span className="web-quiet">{size}</span>}
        <span className="web-grow" />
        <span className="web-quiet web-terminal-hint">{running ? 'Click the screen and type; the keys go there.' : 'This terminal has ended.'}</span>
      </div>
      {problem && <p className="web-problem" role="alert">{problem}</p>}
      <div className="web-terminal-screen" style={{ background: palette().background }} onMouseDown={() => terminal.current?.focus()}>
        <div ref={box} className="web-terminal-box" aria-label={`${name}'s terminal`} />
      </div>
      <div className="web-terminal-keys" role="group" aria-label="Keys to send">
        {KEYS.map((key) => (
          <button key={key.label} type="button" className="web-key" disabled={!running} aria-label={key.hint} title={key.hint} onClick={() => send.current(key.data)}>{key.label}</button>
        ))}
      </div>
      <form className="web-terminal-line" onSubmit={(event) => { event.preventDefault(); submitLine(); }}>
        <input value={line} onChange={(event) => setLine(event.target.value)} disabled={!running} placeholder="Type a line to send" aria-label="Line to send to the terminal"
          autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send" />
        <button type="submit" className="web-button" disabled={!running} aria-label="Send the line and Enter"><CornerDownLeft size={13} aria-hidden="true" />Send</button>
      </form>
    </div>
  );
};
