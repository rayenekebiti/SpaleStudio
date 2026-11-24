export const PROBE_WINDOW_MS = 700;
export const PROBE_POLL_MS = 50;
export const PROBE_SILENT_COOLDOWN_MS = 5000;
const MIN_JIGGLE_COLS = 20;
const MAX_PTY_COLS = 500, MIN_PTY_ROWS = 5, MAX_PTY_ROWS = 200;

export function ptyGeometry(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Math.min(MAX_PTY_COLS, Math.max(MIN_JIGGLE_COLS, Math.round(cols))),
    rows: Math.min(MAX_PTY_ROWS, Math.max(MIN_PTY_ROWS, Math.round(rows))),
  };
}

export function jiggleColumns(cols: number): number {
  return cols > MIN_JIGGLE_COLS ? cols - 1 : cols + 1;
}

export interface WitnessProbeIo {
  witnessed(sessionId: string): boolean;
  size(sessionId: string): { cols: number; rows: number } | null;
  resize(sessionId: string, cols: number, rows: number): void;
  wait?(ms: number): Promise<void>;
  now?(): number;
}

export type ProbeOutcome = 'witnessed' | 'silent';

export interface WitnessProbe {
  probe(sessionId: string): Promise<ProbeOutcome>;
}

export function createWitnessProbe(io: WitnessProbeIo): WitnessProbe {
  const wait = io.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = io.now ?? Date.now;
  const inflight = new Map<string, Promise<ProbeOutcome>>();
  const silentUntil = new Map<string, number>();

  const run = async (sessionId: string): Promise<ProbeOutcome> => {
    const measured = io.size(sessionId);
    if (!measured) {
      return 'silent';
    }
    const s = ptyGeometry(measured.cols, measured.rows);
    io.resize(sessionId, jiggleColumns(s.cols), s.rows);
    io.resize(sessionId, s.cols, s.rows);
    for (let waited = 0; waited < PROBE_WINDOW_MS; waited += PROBE_POLL_MS) {
      await wait(PROBE_POLL_MS);
      if (io.witnessed(sessionId)) return 'witnessed';
    }
    silentUntil.set(sessionId, now() + PROBE_SILENT_COOLDOWN_MS);
    return 'silent';
  };

  return {
    probe(sessionId: string): Promise<ProbeOutcome> {
      if (io.witnessed(sessionId)) return Promise.resolve('witnessed');
      const running = inflight.get(sessionId);
      if (running) return running;
      if (now() < (silentUntil.get(sessionId) ?? 0)) return Promise.resolve('silent');
      const p = run(sessionId).finally(() => inflight.delete(sessionId));
      inflight.set(sessionId, p);
      return p;
    },
  };
}
