import { create } from 'zustand';
import { swarmDebug } from '../lib/swarm/debug-log';

interface BridgeHealthStore {
  dead: boolean;
  since: number | null;
  misses: number;
  note: (answered: boolean, at: number) => void;
}

export const useBridgeHealthStore = create<BridgeHealthStore>((set, get) => ({
  dead: false,
  since: null,
  misses: 0,
  note: (answered, at) => {
    if (answered) {
      if (get().dead || get().misses > 0) {
        logToShell(`bridge answered again at ${new Date(at).toISOString()}, silent since ${new Date(get().since ?? at).toISOString()}`);
        set({ dead: false, since: null, misses: 0 });
      }
      return;
    }
    const misses = get().misses + 1;
    const now = Date.now();
    const pending = [...inflight.values()].filter((c) => now - c.at > 3_000).sort((a, b) => a.at - b.at).slice(0, 12).map((c) => `${c.name} ${Math.round((now - c.at) / 1000)}s`);
    swarmDebug('bridge', { unanswered: misses, sinceMs: at - (get().since ?? at), pending, inflight: inflight.size });
    logToShell(`bridge probe unanswered #${misses} at ${new Date(at).toISOString()}; ${inflight.size} calls out; oldest: ${pending.join(', ') || 'none'}`);
    set({ misses, since: get().since ?? at, dead: misses >= 2 });
  },
}));

export const BRIDGE_PROBE_EVERY_MS = 15_000;
export const BRIDGE_PROBE_LIMIT_MS = 10_000;

let timer: ReturnType<typeof setInterval> | null = null;

const inflight = new Map<number, { name: string; at: number }>();
let callSeq = 0;
let wrapped = false;

function trackBridgeCalls(): void {
  if (wrapped || typeof window === 'undefined') return;
  type Arms = { [name: string]: unknown };
  const api = window.spalestudio as unknown as Arms | undefined;
  if (!api) return;
  wrapped = true;
  for (const name of Object.keys(api)) {
    const fn = api[name];
    if (typeof fn !== 'function' || /^on[A-Z]/.test(name)) continue;
    api[name] = (...args: unknown[]) => {
      const out = (fn as (...a: unknown[]) => unknown).apply(api, args);
      if (!(out instanceof Promise)) return out;
      const id = ++callSeq;
      inflight.set(id, { name, at: Date.now() });
      return out.finally(() => { inflight.delete(id); });
    };
  }
}

function logToShell(message: string): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  void internals?.invoke?.('jslog', { level: 'warn', message })?.catch(() => {});
}

async function probe(): Promise<boolean> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!internals?.invoke) return true;
  return Promise.race([
    internals.invoke('call_summary').then(() => true, () => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), BRIDGE_PROBE_LIMIT_MS)),
  ]);
}

export function startBridgeWatchdog(): void {
  if (timer || typeof window === 'undefined') return;
  trackBridgeCalls();
  const tick = async () => {
    const at = Date.now();
    const ok = await probe();
    useBridgeHealthStore.getState().note(ok, at);
  };
  timer = setInterval(() => { void tick(); }, BRIDGE_PROBE_EVERY_MS);
}
