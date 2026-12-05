import { create } from 'zustand';
import { onTerminalData, onTerminalExit } from '../../lib/swarm/terminal-feed';
import { recentOutput, recentOutputAt } from '../../lib/terminal-io';
import { useTerminalStore } from '../../stores/terminal-store';
import { useNotificationStore } from '../../stores/notification-store';
import {
  informativeLines, isDashboardSpaceSession, lastInformativeLine, type DashSpaceLive,
} from './dashboard-model';

const BURST_MS = 400;
const ECHO_BYTES = 2;
const LINES_KEPT = 4;

interface SpaceLiveState {
  bySession: Record<string, DashSpaceLive>;
  asks: Record<string, string>;
}

export const useSpaceLiveStore = create<SpaceLiveState>(() => ({
  bySession: {},
  asks: {},
}));

function isAgentSession(id: string): boolean {
  const s = useTerminalStore.getState().sessions.find((x) => x.id === id);
  return !!s && isDashboardSpaceSession(s);
}

function seedFromKeptTails(): void {
  const seeded: Record<string, DashSpaceLive> = {};
  for (const s of useTerminalStore.getState().sessions) {
    if (!isDashboardSpaceSession(s)) continue;
    const tail = recentOutput(s.id);
    const text = lastInformativeLine(tail);
    const at = recentOutputAt(s.id);
    const lines = informativeLines(tail, LINES_KEPT);
    if (text || at !== undefined) seeded[s.id] = lines.length > 0 ? { text, at, lines } : { text, at };
  }
  const cur = useSpaceLiveStore.getState().bySession;
  useSpaceLiveStore.setState({ bySession: { ...seeded, ...cur } });
}

function askLines(): Record<string, string> {
  const { notifications } = useNotificationStore.getState();
  const out: Record<string, { text: string; at: number }> = {};
  for (const n of notifications) {
    if (!n.sessionId) continue;
    if (!n.prompt && n.type !== 'permission-request') continue;
    const text = (n.predicate ?? n.title ?? '').trim();
    if (!text) continue;
    const prev = out[n.sessionId];
    if (prev && prev.at >= n.timestamp) continue;
    out[n.sessionId] = { text: text.charAt(0).toUpperCase() + text.slice(1), at: n.timestamp };
  }
  const flat: Record<string, string> = {};
  for (const [id, v] of Object.entries(out)) flat[id] = v.text;
  return flat;
}

function sameAsks(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => a[k] === b[k]);
}


let consumers = 0;
let offData: (() => void) | null = null;
let offExit: (() => void) | null = null;
let offNotify: (() => void) | null = null;
let offSessions: (() => void) | null = null;
const burst = new Map<string, string>();
const burstTimer = new Map<string, ReturnType<typeof setTimeout>>();

function flushBurst(id: string): void {
  burstTimer.delete(id);
  const chunk = burst.get(id) ?? '';
  burst.delete(id);
  if (!chunk) return;
  const st = useSpaceLiveStore.getState();
  const prev = st.bySession[id];
  const text = lastInformativeLine(chunk) ?? prev?.text;
  const lines: string[] = [];
  for (const line of [...(prev?.lines ?? []), ...informativeLines(chunk, LINES_KEPT)]) {
    if (lines[lines.length - 1] !== line) lines.push(line);
  }
  const kept = lines.slice(-LINES_KEPT);
  useSpaceLiveStore.setState({
    bySession: {
      ...st.bySession,
      [id]: kept.length > 0 ? { text, at: Date.now(), lines: kept } : { text, at: Date.now() },
    },
  });
}

function onData(id: string, data: string): void {
  if (data.length <= ECHO_BYTES) return;
  if (!isAgentSession(id)) return;
  burst.set(id, ((burst.get(id) ?? '') + data).slice(-8192));
  if (!burstTimer.has(id)) {
    burstTimer.set(id, setTimeout(() => flushBurst(id), BURST_MS));
  }
}

function onExit(id: string): void {
  const t = burstTimer.get(id);
  if (t) { clearTimeout(t); burstTimer.delete(id); }
  burst.delete(id);
  const st = useSpaceLiveStore.getState();
  if (!(id in st.bySession)) return;
  const bySession = { ...st.bySession };
  delete bySession[id];
  useSpaceLiveStore.setState({ bySession });
}

export function acquireSpaceLive(): () => void {
  consumers++;
  if (consumers === 1) {
    seedFromKeptTails();
    useSpaceLiveStore.setState({ asks: askLines() });
    offData = onTerminalData(onData);
    offExit = onTerminalExit((id) => onExit(id));
    offNotify = useNotificationStore.subscribe(() => {
      const next = askLines();
      if (!sameAsks(useSpaceLiveStore.getState().asks, next)) {
        useSpaceLiveStore.setState({ asks: next });
      }
    });
    offSessions = useTerminalStore.subscribe((s, prev) => {
      if (s.sessions !== prev.sessions) seedFromKeptTails();
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    consumers--;
    if (consumers > 0) return;
    offData?.(); offData = null;
    offExit?.(); offExit = null;
    offNotify?.(); offNotify = null;
    offSessions?.(); offSessions = null;
    for (const t of burstTimer.values()) clearTimeout(t);
    burstTimer.clear();
    burst.clear();
    useSpaceLiveStore.setState({ bySession: {}, asks: {} });
  };
}
