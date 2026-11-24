import type { Register, EngineInterface } from 'claude-code';
import type { SpaleRootInboxRecord } from '../types';

const PLUGIN = 'spale-root-inbox';
const RECORDS = { plugin: 'spale-root-inbox', key: 'records' } as const;
export const MAX_RECORDS = 500;

export type Outcome = 'submit-resolved' | 'refused' | 'uncertain';
export type Offered = { id: string; text: string; sha256: string };
export type Bus = { url: string; token: string; agent: string };

export type Engine = {
  env: { get: (name: string) => Promise<string | undefined> };
  clock: { every: (ms: number, fn: () => void) => unknown };
  http: { fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text: string }> };
  state: {
    get: (ref: typeof RECORDS) => Promise<{ value: Record<string, SpaleRootInboxRecord> | undefined; version: number }>;
    set: (ref: typeof RECORDS, value: Record<string, SpaleRootInboxRecord>, options?: { ifVersion?: number }) => Promise<{ isSet: boolean; version: number }>;
  };
  prompt: { submit: (args: { text: string }) => Promise<unknown> };
};

type Assert<T extends true> = T;
export type EngineFits = Assert<EngineInterface extends Engine ? true : false>;

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const result = await next(e);
    await start({
      env: { get: (name) => name === 'SPALE_BUS_URL' ? $.env.get('SPALE_BUS_URL')
        : name === 'SPALE_BUS_TOKEN' ? $.env.get('SPALE_BUS_TOKEN')
          : name === 'SPALE_AGENT_ID' ? $.env.get('SPALE_AGENT_ID') : Promise.resolve(undefined) },
      clock: { every: (ms, fn) => $.clock.every(ms, fn) },
      http: { fetch: (url, init) => $.http.fetch(url, init) },
      state: {
        get: () => $.state.get({ plugin: 'spale-root-inbox', key: 'records' }),
        set: (_ref, value, options) => $.state.set({ plugin: 'spale-root-inbox', key: 'records' }, value, options),
      },
      prompt: { submit: (args) => $.prompt.submit(args) },
    });
    return result;
  });
};

export type ModState = { stopped: boolean; lane: boolean; inFlight: string | undefined };
export const fresh = (): ModState => ({ stopped: false, lane: false, inFlight: undefined });

export async function start(api: Engine): Promise<boolean> {
  const [url, token, agent] = await Promise.all(['SPALE_BUS_URL', 'SPALE_BUS_TOKEN', 'SPALE_AGENT_ID'].map(name => api.env.get(name)));
  if (!url || !token || !agent || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) return false;
  const bus: Bus = { url, token, agent };
  const mod = fresh();
  api.clock.every(1000, () => { void tick(api, bus, mod).catch(() => {}); });
  return true;
}

const authFailed = (status: number) => status === 401 || status === 403 || status === 404;

export async function tick(api: Engine, bus: Bus, mod: ModState): Promise<void> {
  if (mod.stopped) return;
  const beat = heartbeat(api, bus, mod);
  if (mod.lane) { await beat; return; }
  mod.lane = true;
  try {
    await pollAndDeliver(api, bus, mod);
  } finally {
    mod.lane = false;
    mod.inFlight = undefined;
  }
  await beat;
}

async function heartbeat(api: Engine, bus: Bus, mod: ModState, extra: Record<string, unknown> = {}): Promise<void> {
  const answer = await send(api, bus, '/root-inbox/heartbeat', { inFlight: mod.inFlight ?? null, ...extra });
  if (answer && authFailed(answer.status)) mod.stopped = true;
}

async function pollAndDeliver(api: Engine, bus: Bus, mod: ModState): Promise<void> {
  const answer = await api.http.fetch(`${bus.url}/root-inbox/poll`, { method: 'GET', headers: headers(bus) }).catch(() => undefined);
  if (!answer) return;
  if (authFailed(answer.status)) { mod.stopped = true; return; }
  if (mod.stopped || !answer.ok) return;
  const offered = parseOffer(answer.text);
  if (offered === 'none') return;
  if (offered === 'protocol-error') { await heartbeat(api, bus, mod, { protocolError: 'the offer was not exactly one message' }); return; }
  mod.inFlight = offered.id;
  const { outcome, reason } = await deliverOne(api, offered, () => !mod.stopped);
  const report = await send(api, bus, '/root-inbox/ack', { id: offered.id, sha256: offered.sha256, outcome, reason });
  if (report && authFailed(report.status)) mod.stopped = true;
}

export function parseOffer(text: string): Offered | 'none' | 'protocol-error' {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return 'protocol-error'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'protocol-error';
  if ('messages' in parsed) return 'protocol-error';
  const message = (parsed as { message?: unknown }).message;
  if (message === null || message === undefined) return 'none';
  if (typeof message !== 'object' || Array.isArray(message)) return 'protocol-error';
  const m = message as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id || typeof m.text !== 'string' || typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)) return 'protocol-error';
  return { id: m.id, text: m.text, sha256: m.sha256 };
}

const headers = (bus: Bus) => ({ 'x-spale-token': bus.token, 'x-spale-agent': bus.agent, 'content-type': 'application/json' });
const send = (api: Engine, bus: Bus, route: string, body: unknown) =>
  api.http.fetch(`${bus.url}${route}`, { method: 'POST', headers: headers(bus), body: JSON.stringify(body) }).catch(() => undefined);

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const ORIGIN_KINDS = new Set(['composer', 'bridge', 'sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message',
  'projects-relay', 'channel', 'coordinator', 'observer', 'observer-activity', 'auto-continuation', 'unclassified', 'slack-ping', 'plugin']);
export function isPromptOrigin(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const o = value as Record<string, unknown>;
  if (typeof o.kind !== 'string' || !ORIGIN_KINDS.has(o.kind)) return false;
  if (o.kind === 'channel') return typeof o.server === 'string';
  if (o.kind === 'plugin') return typeof o.name === 'string' && (o.asUser === undefined || o.asUser === true);
  return true;
}

const KEYS = new Set(['text', 'context', 'origin', 'drop']);
export function readResult(result: unknown): { kind: 'entered' } | { kind: 'drop'; reason: string } | { kind: 'unknown' } {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { kind: 'unknown' };
  const r = result as Record<string, unknown>;
  if (Object.keys(r).some(k => !KEYS.has(k))) return { kind: 'unknown' };
  if (r.drop !== undefined) {
    return typeof r.drop === 'string' && r.text === undefined && r.context === undefined && r.origin === undefined
      ? { kind: 'drop', reason: r.drop } : { kind: 'unknown' };
  }
  if (typeof r.text !== 'string') return { kind: 'unknown' };
  if (r.context !== undefined && !(Array.isArray(r.context) && r.context.every(c => typeof c === 'string'))) return { kind: 'unknown' };
  if (r.origin !== undefined) {
    if (!isPromptOrigin(r.origin)) return { kind: 'unknown' };
    const o = r.origin as Record<string, unknown>;
    if (o.kind !== 'plugin' || o.name !== PLUGIN || o.asUser !== undefined) return { kind: 'unknown' };
  }
  return { kind: 'entered' };
}

export async function deliverOne(api: Engine, message: Offered, live: () => boolean = () => true): Promise<{ outcome: Outcome; reason?: string }> {
  const stoppedBefore = { outcome: 'uncertain' as const, reason: 'stopped before submitting: the bus no longer knows this process; nothing was submitted' };
  if (!live()) return stoppedBefore;
  const held = await api.state.get(RECORDS);
  if (!live()) return stoppedBefore;
  const records = held.value ?? {};
  const prior = records[message.id];
  if (prior) {
    return prior.outcome === 'accepted' ? { outcome: 'submit-resolved', reason: 'offered again; not resubmitted' }
      : prior.outcome === 'refused' ? { outcome: 'refused', reason: prior.reason }
      : { outcome: 'uncertain', reason: 'an earlier attempt did not finish' };
  }
  const text = message.text;
  const digest = await sha256Hex(text);
  if (!live()) return stoppedBefore;
  if (digest !== message.sha256) return { outcome: 'refused', reason: 'payload-mismatch: the text is not the one the bus hashed' };
  if (!text.trim() || text.trimStart().startsWith('/')) {
    return { outcome: 'refused', reason: 'not a prompt the main conversation can take' };
  }
  const attempt = await api.state.set(RECORDS, prune({ ...records, [message.id]: { outcome: 'attempting', at: Date.now() } }), { ifVersion: held.version });
  if (!attempt.isSet) return { outcome: 'uncertain', reason: 'the record changed underneath; not submitted' };
  if (!live()) return stoppedBefore;
  let result: unknown;
  try {
    result = await api.prompt.submit({ text });
  } catch {
    return { outcome: 'uncertain', reason: 'the submission failed without saying whether it entered' };
  }
  const read = readResult(result);
  if (read.kind === 'unknown') {
    return { outcome: 'uncertain', reason: 'the submission returned a result of no declared shape' };
  }
  if (read.kind === 'drop') {
    await finish(api, message.id, { outcome: 'refused', at: Date.now(), reason: read.reason });
    return { outcome: 'refused', reason: read.reason };
  }
  await finish(api, message.id, { outcome: 'accepted', at: Date.now() });
  return { outcome: 'submit-resolved' };
}

async function finish(api: Engine, id: string, record: SpaleRootInboxRecord): Promise<void> {
  for (let tries = 0; tries < 3; tries++) {
    const held = await api.state.get(RECORDS).catch(() => undefined);
    if (!held) return;
    const wrote = await api.state.set(RECORDS, prune({ ...(held.value ?? {}), [id]: record }), { ifVersion: held.version }).catch(() => undefined);
    if (!wrote || wrote.isSet) return;
  }
}

function prune(records: Record<string, SpaleRootInboxRecord>): Record<string, SpaleRootInboxRecord> {
  const entries = Object.entries(records);
  if (entries.length <= MAX_RECORDS) return records;
  return Object.fromEntries(entries.sort((a, b) => a[1].at - b[1].at).slice(-MAX_RECORDS));
}
