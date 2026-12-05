import { create } from 'zustand';
import type { AgentCliCapabilities } from '../../shared/types';
import { getAgentCli } from '../../shared/agent-clis';

interface CliCapsState {
  caps: Record<string, AgentCliCapabilities>;
  ensure: (cliId: string) => void;
  refresh: (cliId: string) => void;
  ensureLoaded: (cliId: string, timeoutMs?: number, opts?: { final?: boolean }) => Promise<AgentCliCapabilities | null>;
}

let subscribed = false;
const asked = new Set<string>();
const askedAt = new Map<string, number>();
const FRESH_MS = 10 * 60 * 1000;

const CAPS_CACHE_KEY = 'spale.cli-caps.v1';
function loadCachedCaps(): Record<string, AgentCliCapabilities> {
  try {
    const raw = localStorage.getItem(CAPS_CACHE_KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return {};
    const out: Record<string, AgentCliCapabilities> = {};
    for (const [id, cap] of Object.entries(value as Record<string, AgentCliCapabilities>))
      if (cap && typeof cap === 'object' && cap.cli === id && !cap.pending) out[id] = cap;
    return out;
  } catch { return {}; }
}
let capsSaveTimer: ReturnType<typeof setTimeout> | undefined;
function saveCachedCaps(caps: Record<string, AgentCliCapabilities>): void {
  clearTimeout(capsSaveTimer);
  capsSaveTimer = setTimeout(() => {
    try {
      const keep: Record<string, AgentCliCapabilities> = {};
      for (const [id, cap] of Object.entries(caps)) if (cap && !cap.pending) keep[id] = cap;
      const text = JSON.stringify(keep);
      if (text.length <= 256 * 1024) localStorage.setItem(CAPS_CACHE_KEY, text);
    } catch { }
  }, 400);
}

function listen(set: (fn: (s: CliCapsState) => Partial<CliCapsState>) => void): void {
  if (subscribed) return;
  subscribed = true;
  try {
    window.spalestudio.onCliCapabilities?.((caps) => {
      if (!caps || !caps.cli) return;
      set((s) => ({ caps: { ...s.caps, [caps.cli]: caps } }));
    });
  } catch {
  }
}

export const useCliCapsStore = create<CliCapsState>((set, get) => {
  const ask = (cliId: string, force: boolean) => {
    listen(set);
    const cli = getAgentCli(cliId);
    if (!cli) return;
    const bridge = window.spalestudio.cliCapabilities;
    if (typeof bridge !== 'function') return;
    bridge(cliId, cli.bin, force)
      .then((caps) => {
        if (!caps || !caps.cli) return;
        if (caps.pending && get().caps[caps.cli]) return;
        set((s) => ({ caps: { ...s.caps, [caps.cli]: caps } }));
      })
      .catch(() => {
        asked.delete(cliId);
      });
  };
  return {
    caps: loadCachedCaps(),
    ensure: (cliId) => {
      if (asked.has(cliId)) {
        const have = get().caps[cliId];
        const at = have?.checkedAt ?? 0;
        if (have && (have.pending || Date.now() - at < FRESH_MS)) return;
        if (Date.now() - (askedAt.get(cliId) ?? 0) < FRESH_MS) return;
      }
      asked.add(cliId);
      askedAt.set(cliId, Date.now());
      ask(cliId, false);
    },
    refresh: (cliId) => {
      asked.add(cliId);
      askedAt.set(cliId, Date.now());
      ask(cliId, true);
    },
    ensureLoaded: (cliId, timeoutMs = 12_000, opts) => {
      get().ensure(cliId);
      const ready = (c: AgentCliCapabilities | undefined) => !!c && !c.pending && !(opts?.final && c.partial);
      if (ready(get().caps[cliId])) return Promise.resolve(get().caps[cliId]);
      return new Promise((resolve) => {
        let done = false;
        const finish = (v: AgentCliCapabilities | null) => { if (done) return; done = true; clearTimeout(t); off(); resolve(v); };
        const off = useCliCapsStore.subscribe((s) => { const c = s.caps[cliId]; if (ready(c)) finish(c!); });
        const t = setTimeout(() => finish(get().caps[cliId] ?? null), timeoutMs);
      });
    },
  };
});

useCliCapsStore.subscribe((state, prev) => { if (state.caps !== prev.caps) saveCachedCaps(state.caps); });

export function useCliCaps(cliId: string): AgentCliCapabilities | undefined {
  const caps = useCliCapsStore((s) => s.caps[cliId]);
  const ensure = useCliCapsStore((s) => s.ensure);
  ensure(cliId);
  return caps;
}
