type PendingSize = { cols: number; rows: number; keep: boolean };
type Lane = { busy: boolean; queue: PendingSize[] };

const lanes = new Map<string, Lane>();
const SETTLE_LIMIT_MS = 1000;

export function resizePty(sessionId: string, cols: number, rows: number, keep = false): void {
  let lane = lanes.get(sessionId);
  if (!lane) {
    lane = { busy: false, queue: [] };
    lanes.set(sessionId, lane);
  }
  const last = lane.queue[lane.queue.length - 1];
  if (last && !last.keep && !keep) {
    last.cols = cols;
    last.rows = rows;
  } else {
    lane.queue.push({ cols, rows, keep });
  }
  send(sessionId, lane);
}

function send(sessionId: string, lane: Lane): void {
  if (lane.busy) return;
  const next = lane.queue.shift();
  if (!next) {
    lanes.delete(sessionId);
    return;
  }
  lane.busy = true;
  let answer: unknown;
  try {
    answer = window.spalestudio.terminalResize(sessionId, next.cols, next.rows);
  } catch {
    answer = undefined;
  }
  let limit: ReturnType<typeof setTimeout> | undefined;
  const settled = Promise.race([
    Promise.resolve(answer).catch(() => undefined),
    new Promise<void>((resolve) => { limit = setTimeout(resolve, SETTLE_LIMIT_MS); }),
  ]);
  void settled.then(() => {
    if (limit) clearTimeout(limit);
    lane.busy = false;
    send(sessionId, lane);
  });
}
