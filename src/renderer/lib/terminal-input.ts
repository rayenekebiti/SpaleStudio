type Job = { run: () => unknown; settle: (answer: Promise<unknown>) => void };
type Lane = { busy: boolean; queue: Job[] };

const lanes = new Map<string, Lane>();

function inOrder<T>(sessionId: string, run: () => T | Promise<T>): Promise<T> {
  let settle!: (answer: Promise<unknown>) => void;
  const result = new Promise<unknown>((resolve) => { settle = resolve; }) as Promise<T>;
  result.catch(() => undefined);
  let lane = lanes.get(sessionId);
  if (!lane) {
    lane = { busy: false, queue: [] };
    lanes.set(sessionId, lane);
  }
  lane.queue.push({ run, settle });
  send(sessionId, lane);
  return result;
}

function send(sessionId: string, lane: Lane): void {
  if (lane.busy) return;
  const job = lane.queue.shift();
  if (!job) {
    lanes.delete(sessionId);
    return;
  }
  lane.busy = true;
  let answer: Promise<unknown>;
  try {
    answer = Promise.resolve(job.run());
  } catch (error) {
    answer = Promise.reject(error);
  }
  job.settle(answer);
  void answer.catch(() => undefined).then(() => {
    lane.busy = false;
    send(sessionId, lane);
  });
}

export function writeTerminal(sessionId: string, data: string): Promise<void> {
  return inOrder(sessionId, () => window.spalestudio.terminalWrite(sessionId, data));
}

export function pasteTerminal(sessionId: string, data: string, operatorPrefix?: string): Promise<boolean> {
  return inOrder(sessionId, () => operatorPrefix === undefined
    ? window.spalestudio.terminalPaste(sessionId, data)
    : window.spalestudio.terminalPaste(sessionId, data, operatorPrefix));
}

export async function pasteThenSubmit(sessionId: string, text: string): Promise<void> {
  await pasteTerminal(sessionId, text.replace(/\r?\n/g, '\r'));
  await new Promise<void>(resolve => setTimeout(resolve, text.length >= 1024 ? 2000 : 500));
  await writeTerminal(sessionId, '\r');
}
