// The page's side of the web link (Contract 2): the key from the link, one WebSocket to /link, a proof with that key,
// then the protocol the other clients of SpaleStudio speak: requests answered by id, pushes without one.

export const KEY_STORE = 'spale.web.key';
export const REFUSED_CODE = 4401;
const KEY = /^[0-9a-f]{64}$/i;
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
const ANSWER_MS = 60_000;
const SLOW_ANSWER_MS = 10 * 60_000;
const SLOW_METHODS = new Set(['git.push', 'git.pull', 'git.fetch', 'session.create', 'agent.attach']);

export type LinkPhase = 'no-key' | 'connecting' | 'ready' | 'lost' | 'refused';
export interface LinkState { phase: LinkPhase; problem: string; computer: string; user: string; version: string; attempts: number }
export type Push = { kind: string; [key: string]: unknown };

/** What the link in the address bar carries, and what this browser kept from an earlier one. */
export function keyFromAddress(hash: string, kept: string | null): { key: string | null; fresh: boolean; broken: boolean } {
  const given = /^#(?:.*&)?k=([^&]*)/.exec(hash)?.[1];
  if (given !== undefined) {
    const key = decodeURIComponent(given).trim();
    if (KEY.test(key)) return { key: key.toLowerCase(), fresh: true, broken: false };
    return { key: kept && KEY.test(kept) ? kept : null, fresh: false, broken: true };
  }
  return { key: kept && KEY.test(kept) ? kept : null, fresh: false, broken: false };
}

/** Takes the key from the address, keeps it in this browser and takes it out of the address bar. */
export function takeKey(): { key: string | null; broken: boolean } {
  let kept: string | null = null;
  try { kept = localStorage.getItem(KEY_STORE); } catch { kept = null; }
  const found = keyFromAddress(location.hash, kept);
  if (found.fresh && found.key) { try { localStorage.setItem(KEY_STORE, found.key); } catch { /* a browser that keeps nothing still works for this visit */ } }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  return { key: found.key, broken: found.broken };
}

export function linkAddress(where: { protocol: string; host: string }): string {
  return `${where.protocol === 'https:' ? 'wss' : 'ws'}://${where.host}/link`;
}

interface Waiting { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

export class WebLink {
  state: LinkState = { phase: 'connecting', problem: '', computer: '', user: '', version: '', attempts: 0 };
  private socket: WebSocket | null = null;
  private proved = false;
  private next = 1;
  private waiting = new Map<number, Waiting>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stateListeners = new Set<(state: LinkState) => void>();
  private pushListeners = new Set<(push: Push) => void>();
  private readyListeners = new Set<() => void>();

  constructor(private key: string | null, private address: string, private retryMs: readonly number[] = RETRY_MS) {
    if (!key) this.state = { ...this.state, phase: 'no-key' };
  }

  start(): void {
    if (!this.key || this.socket) return;
    this.open();
  }

  /** After a refusal nothing is tried by itself: a wrong key sent again and again would close the link for everyone. */
  tryAgain(): void {
    if (!this.key || this.state.phase === 'ready' || this.state.phase === 'connecting') return;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    this.open();
  }

  onState(listener: (state: LinkState) => void): () => void { this.stateListeners.add(listener); return () => { this.stateListeners.delete(listener); }; }
  onPush(listener: (push: Push) => void): () => void { this.pushListeners.add(listener); return () => { this.pushListeners.delete(listener); }; }
  /** Called each time the link is proved: first and after every reconnection, so watches are made again. */
  onReady(listener: () => void): () => void { this.readyListeners.add(listener); return () => { this.readyListeners.delete(listener); }; }

  call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const socket = this.socket;
    if (!socket || !this.proved || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Not connected to SpaleStudio.'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error('SpaleStudio did not answer in time.'));
      }, SLOW_METHODS.has(method) ? SLOW_ANSWER_MS : ANSWER_MS);
      this.waiting.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  private set(next: Partial<LinkState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of [...this.stateListeners]) listener(this.state);
  }

  private open(): void {
    this.proved = false;
    this.set({ phase: this.state.phase === 'lost' ? 'lost' : 'connecting', problem: this.state.phase === 'lost' ? this.state.problem : '' });
    let socket: WebSocket;
    try { socket = new WebSocket(this.address); } catch { this.lost(); return; }
    this.socket = socket;
    socket.onopen = () => { socket.send(JSON.stringify({ token: this.key })); };
    socket.onmessage = (event) => { if (this.socket === socket) this.receive(typeof event.data === 'string' ? event.data : ''); };
    socket.onclose = (event) => { if (this.socket === socket) this.closed(event.code); };
    socket.onerror = () => { /* onclose follows and says what happens next */ };
  }

  private receive(text: string): void {
    let message: any;
    try { message = JSON.parse(text); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (!this.proved) {
      if (message.ok === true) {
        this.proved = true;
        this.set({ phase: 'ready', problem: '', attempts: 0, computer: str(message.computer), user: str(message.user), version: str(message.version) });
        for (const listener of [...this.readyListeners]) listener();
      } else if (message.ok === false) {
        this.set({ phase: 'refused', problem: str(message.error) || 'SpaleStudio refused this link.' });
      }
      return;
    }
    if (message.id !== undefined && message.id !== null) {
      const waiting = this.waiting.get(message.id);
      if (!waiting) return;
      this.waiting.delete(message.id);
      clearTimeout(waiting.timer);
      if ('error' in message && message.error !== undefined && message.error !== null) waiting.reject(new Error(errorText(message.error)));
      else waiting.resolve(message.result ?? null);
      return;
    }
    const push = message.event && typeof message.event === 'object' ? message.event : message;
    if (typeof push.kind !== 'string') return;
    for (const listener of [...this.pushListeners]) listener(push as Push);
  }

  private dropWaiting(): void {
    for (const [, waiting] of this.waiting) { clearTimeout(waiting.timer); waiting.reject(new Error('Connection lost.')); }
    this.waiting.clear();
  }

  private closed(code: number): void {
    this.socket = null;
    this.proved = false;
    this.dropWaiting();
    if (code === REFUSED_CODE || this.state.phase === 'refused') {
      this.set({ phase: 'refused', problem: this.state.problem || 'SpaleStudio refused this link.' });
      return;
    }
    this.lost();
  }

  private lost(): void {
    this.socket = null;
    const attempts = this.state.attempts + 1;
    this.set({ phase: 'lost', problem: 'Connection lost. Trying again.', attempts });
    const wait = this.retryMs[Math.min(attempts - 1, this.retryMs.length - 1)];
    this.retry = setTimeout(() => { this.retry = null; this.open(); }, wait);
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
export const errorText = (error: unknown): string => (typeof error === 'string' ? error : str((error as { message?: unknown })?.message) || 'SpaleStudio could not do that.').replace(/^Error:\s*/, '');
export const reason = (failure: unknown): string => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');
