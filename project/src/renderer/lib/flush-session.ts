export const FLUSH_SESSION_EVENT = 'spalestudio:flush-session';
export interface SessionFlushRequest { complete(ok: boolean): void }

export function flushSessionSnapshot(): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    const complete = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve(ok);
    };
    const timeout = window.setTimeout(() => complete(false), 15_000);
    window.dispatchEvent(new CustomEvent<SessionFlushRequest>(FLUSH_SESSION_EVENT, {detail:{complete}}));
  });
}
