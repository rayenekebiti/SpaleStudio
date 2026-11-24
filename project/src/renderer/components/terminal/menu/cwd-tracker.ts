import { create } from 'zustand';
import type { Terminal } from '@xterm/xterm';
import { terminalInstances, useTerminalStore } from '../../../stores/terminal-store';
import { noteRemoteSeen, observeTerminalRemotes, terminalRemote, useTerminalRemoteStore } from '../../../stores/terminal-remote-store';
import { cliFromCommand, remoteCommand, remoteFromPrompt, remoteFromTitle, type RemoteSeen } from '../../../lib/terminal-remote';
import { nameTileForRemote, noteRemoteAgent, remoteAgentEnded, sshLaunchLostSight, sshLaunchPending, sshLaunchSettled } from '../../../lib/ssh-launch';
import { writeTerminal } from '../../../lib/terminal-input';

interface CwdState {
  cwds: Record<string, string>;
  set: (id: string, cwd: string) => void;
  forget: (id: string) => void;
}

export const useCwdStore = create<CwdState>((set, get) => ({
  cwds: {},
  set: (id, cwd) => {
    if (!cwd || get().cwds[id] === cwd) return;
    set({ cwds: { ...get().cwds, [id]: cwd } });
    useTerminalStore.getState().setSessionCwd(id, cwd);
  },
  forget: (id) => {
    const next = { ...get().cwds };
    delete next[id];
    set({ cwds: next });
  },
}));

export function knownCwd(id: string): string {
  return useCwdStore.getState().cwds[id]
    || useTerminalStore.getState().sessions.find((s) => s.id === id)?.cwd
    || '';
}

export async function refreshCwd(id: string, force: boolean): Promise<string> {
  try {
    const cwd = await window.spalestudio.terminalGetCwd(id, force);
    if (typeof cwd === 'string' && cwd) {
      useCwdStore.getState().set(id, cwd);
      return cwd;
    }
  } catch { }
  return knownCwd(id);
}

const WIN_DRIVE = /^\/[A-Za-z]:/;

export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/([^/]*)(\/.*)$/i.exec(data.trim());
  if (!m) return null;
  let p: string;
  try { p = decodeURIComponent(m[2]); } catch { p = m[2]; }
  if (WIN_DRIVE.test(p)) p = p.slice(1).replace(/\//g, '\\');
  return p || null;
}

export function parseOsc9(data: string): string | null {
  const m = /^9;(.*)$/s.exec(data);
  if (!m) return null;
  const p = m[1].trim().replace(/^"(.*)"$/, '$1');
  return p || null;
}

interface Tracked {
  term: Terminal;
  dispose: () => void;
}
const tracked = new Map<string, Tracked>();

function announce(id: string, cwd: string): void {
  useCwdStore.getState().set(id, cwd);
  try {
    void window.spalestudio.terminalSetCwdHint(id, cwd).catch(() => {});
  } catch { }
}

const ENTER_DEBOUNCE_MS = 250;

const REMOTE_SETTLE_MS = 500;

function cursorLine(term: Terminal): string {
  const buffer = term.buffer.active;
  let y = buffer.baseY + buffer.cursorY;
  let text = buffer.getLine(y)?.translateToString(true) ?? '';
  for (let rows = 0; rows < 4 && y > 0 && buffer.getLine(y)?.isWrapped; rows++) {
    y--;
    text = (buffer.getLine(y)?.translateToString(false) ?? '') + text;
  }
  return text;
}

export function trackTerminalCwd(id: string, term: Terminal): void {
  const existing = tracked.get(id);
  if (existing?.term === term) return;
  existing?.dispose();

  const disposables: Array<{ dispose: () => void }> = [];

  let said: RemoteSeen = {};
  let titled: RemoteSeen | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;
  let heardSinceEnter: string | null = null;

  const readRemote = async () => {
    const entry = terminalRemote(id);
    const line = entry && term.buffer.active.type === 'normal' ? cursorLine(term) : '';
    if (entry) sshLaunchSettled(id, line);
    const prompt = line ? remoteFromPrompt(line) : null;
    if (prompt && !sshLaunchPending(id)) remoteAgentEnded(id);
    const seen: RemoteSeen = { ...titled, ...prompt, ...said };
    said = {};
    titled = null;
    if (!entry) return;
    const known = entry.seen;
    if ((seen.folder ?? known.folder) === known.folder && (seen.host ?? known.host) === known.host
      && (seen.user ?? known.user) === known.user) { nameTileForRemote(id); return; }
    try {
      const snapshots = await window.spalestudio.terminalRuntimeStates?.();
      if (!Array.isArray(snapshots)) return;
      observeTerminalRemotes(snapshots, useTerminalStore.getState().sessions.map((session) => session.id));
    } catch { return; }
    noteRemoteSeen(id, entry.remote.processId, seen);
    nameTileForRemote(id);
  };
  const arm = () => {
    if (settle) clearTimeout(settle);
    settle = setTimeout(() => { settle = null; void readRemote(); }, REMOTE_SETTLE_MS);
  };
  const heard = (cwd: string) => {
    if (terminalRemote(id)) { said = { ...said, folder: cwd }; return; }
    heardSinceEnter = cwd;
    announce(id, cwd);
  };
  disposables.push(term.onWriteParsed(() => { if (terminalRemote(id)) arm(); }));
  disposables.push(term.onTitleChange((title) => { if (terminalRemote(id)) titled = remoteFromTitle(title); }));
  let connection = terminalRemote(id)?.remote.processId;
  disposables.push({ dispose: useTerminalRemoteStore.subscribe((state) => {
    const now = state.byId[id]?.remote.processId;
    if (now === connection) return;
    connection = now;
    said = {};
    titled = null;
    if (now) {
      if (heardSinceEnter) noteRemoteSeen(id, now, { folder: heardSinceEnter });
      arm();
    } else sshLaunchLostSight(id);
    heardSinceEnter = null;
    void refreshCwd(id, true);
  }) });
  if (connection) arm();

  disposables.push(term.parser.registerOscHandler(7, (data) => {
    const cwd = parseOsc7(data);
    if (cwd) heard(cwd);
    return false;
  }));
  disposables.push(term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => {
    try { writeTerminal(id, '\u001bP>|SpaleStudio(1.7.0)\u001b\\'); } catch { }
    return true;
  }));
  disposables.push(term.parser.registerOscHandler(9, (data) => {
    const cwd = parseOsc9(data);
    if (cwd) heard(cwd);
    return false;
  }));

  let timer: ReturnType<typeof setTimeout> | null = null;
  disposables.push(term.onData((data) => {
    if (!data.includes('\r')) return;
    heardSinceEnter = null;
    if (terminalRemote(id) && term.buffer.active.type === 'normal') {
      const line = cursorLine(term);
      const before = remoteCommand(line) ?? (remoteFromPrompt(line) ? '' : null);
      const sent = data.slice(0, data.indexOf('\r'));
      const command = before === null ? null : `${before}${/^[\x20-\x7e]*$/.test(sent) ? sent : ''}`.trim();
      const cli = command ? cliFromCommand(command) : null;
      if (cli) noteRemoteAgent(id, cli);
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void refreshCwd(id, true);
    }, ENTER_DEBOUNCE_MS);
  }));

  tracked.set(id, {
    term,
    dispose: () => {
      if (timer) clearTimeout(timer);
      if (settle) clearTimeout(settle);
      for (const d of disposables) d.dispose();
      if (tracked.get(id)?.term === term) tracked.delete(id);
    },
  });
}

export function untrackTerminalCwd(id: string): void {
  tracked.get(id)?.dispose();
  tracked.delete(id);
  useCwdStore.getState().forget(id);
}

export function trackWhenReady(id: string): () => void {
  let cancelled = false;
  let tries = 0;
  const tick = () => {
    if (cancelled) return;
    const term = terminalInstances.get(id);
    if (term) {
      trackTerminalCwd(id, term);
      return;
    }
    if (++tries < 60) setTimeout(tick, 100);
  };
  tick();
  return () => { cancelled = true; };
}
