import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as Source from '../claude-mod/spale-root-inbox/hooks/register';
import type { Engine, Bus, Offered } from '../claude-mod/spale-root-inbox/hooks/register';

type Mod = typeof Source;
let start: Mod['start'], tick: Mod['tick'], fresh: Mod['fresh'], register: Mod['register'], deliverOne: Mod['deliverOne'],
  parseOffer: Mod['parseOffer'], readResult: Mod['readResult'], isPromptOrigin: Mod['isPromptOrigin'], MAX_RECORDS: Mod['MAX_RECORDS'];
async function load() {
  const target = process.env.INBOX_MOD_MODULE;
  const mod: Mod = target ? await import(pathToFileURL(target).href) : Source;
  ({ start, tick, fresh, register, deliverOne, parseOffer, readResult, isPromptOrigin, MAX_RECORDS } = mod);
  console.log(`module: ${target ?? 'source claude-mod/spale-root-inbox/hooks/register.ts'}`);
}

type Rec = { outcome: 'attempting' | 'accepted' | 'refused'; at: number; reason?: string };
type Ack = { id: string; outcome: string; reason?: string; sha256?: string };
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const offer = (id: string, text: string): Offered => ({ id, text, sha256: hash(text) });
type Gate = { wait: Promise<void>; open: () => void };
const gate = (): Gate => { let open = () => {}; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; };

class StubBus {
  queue: Offered[] = [];
  offered = new Set<string>();
  acks: Ack[] = [];
  beats: Array<{ inFlight: string | null; protocolError?: string }> = [];
  gets = 0;
  reoffer = false;
  denied: 0 | 401 | 403 | 404 = 0;
  raw: string | undefined;
  getGate: Gate | undefined;
  beatGate: Gate | undefined;
  fetch = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    assert.equal(init?.headers?.['x-spale-agent'], 'stamp-of-this-generation');
    if (url.endsWith('/root-inbox/heartbeat')) {
      const held = this.beatGate; this.beatGate = undefined;
      if (held) await held.wait;
      if (this.denied) return { ok: false, status: this.denied, text: '{}' };
      this.beats.push(JSON.parse(init?.body ?? '{}'));
      return { ok: true, status: 200, text: '{}' };
    }
    if (url.endsWith('/root-inbox/poll') && init?.method === 'GET') {
      this.gets++;
      const next = this.denied ? undefined : this.queue.find(m => this.reoffer || !this.offered.has(m.id));
      if (next) { this.offered.add(next.id); if (!this.reoffer) this.queue = this.queue.filter(m => m !== next); }
      const held = this.getGate; this.getGate = undefined;
      if (held) await held.wait;
      if (this.raw !== undefined) return { ok: true, status: 200, text: this.raw };
      return { ok: true, status: 200, text: JSON.stringify({ message: next ?? null }) };
    }
    if (url.endsWith('/root-inbox/ack')) {
      if (this.denied) return { ok: false, status: this.denied, text: '{}' };
      this.acks.push(JSON.parse(init?.body ?? '{}')); return { ok: true, status: 200, text: '{}' };
    }
    return { ok: false, status: 404, text: '' };
  };
}

function stub(bus: StubBus) {
  let records: Record<string, Rec> | undefined;
  let version = 0;
  const submitted: string[] = [];
  const control = {
    result: (text: string): unknown => ({ text }),
    hang: false,
    release: undefined as (() => void) | undefined,
    throws: false,
    setGate: undefined as Gate | undefined,
  };
  const $: Engine = {
    env: { get: async name => ({ SPALE_BUS_URL: 'http://127.0.0.1:50002', SPALE_BUS_TOKEN: 'token', SPALE_AGENT_ID: 'stamp-of-this-generation' } as Record<string, string>)[name] },
    clock: { every: () => ({}) },
    http: { fetch: bus.fetch },
    state: {
      get: async () => ({ value: records ? structuredClone(records) : undefined, version }),
      set: async (_ref, value, options) => {
        const held = control.setGate; control.setGate = undefined;
        if (held) await held.wait;
        if (options?.ifVersion !== undefined && options.ifVersion !== version) return { isSet: false, version };
        records = structuredClone(value); version++;
        return { isSet: true, version };
      },
    },
    prompt: {
      submit: async ({ text }) => {
        submitted.push(text);
        if (control.throws) throw new Error('engine error');
        if (control.hang) await new Promise<void>(resolve => { control.release = resolve; });
        return control.result(text);
      },
    },
  };
  return { $, submitted, control, records: () => records, seed: (r: Record<string, Rec>) => { records = r; version++; } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const BUS: Bus = { url: 'http://127.0.0.1:50002', token: 'token', agent: 'stamp-of-this-generation' };

let passed = 0;
const check = async (name: string, fn: () => Promise<void>) => { await fn(); passed++; console.log(`PASS ${name}`); };

async function main() {
  await load();
  await check('not a SpaleStudio tile (no loopback bus in the environment): nothing starts', async () => {
    const s = stub(new StubBus());
    s.$.env.get = async () => undefined;
    assert.equal(await start(s.$), false);
  });

  await check('one message per tick, in order; each acked with its hash', async () => {
    const bus = new StubBus();
    bus.queue = [offer('m1', 'first'), offer('m2', 'second\nwith a second line')];
    const s = stub(bus);
    const mod = fresh();
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, ['first'], 'one offer, one submit');
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, ['first', 'second\nwith a second line'], 'exact text, in order');
    assert.deepEqual(bus.acks.map(a => [a.id, a.outcome, a.sha256 === hash(a.id === 'm1' ? 'first' : 'second\nwith a second line')]),
      [['m1', 'submit-resolved', true], ['m2', 'submit-resolved', true]]);
  });

  await check('NEG busy main: heartbeats go on every tick while a submit waits; no second poll, no ack yet', async () => {
    const bus = new StubBus();
    bus.queue = [offer('b1', 'while busy'), offer('b2', 'behind it')];
    const s = stub(bus);
    s.control.hang = true;
    const mod = fresh();
    const pending = tick(s.$, BUS, mod);
    await settle();
    for (let i = 0; i < 20; i++) await tick(s.$, BUS, mod);
    assert.equal(bus.beats.length, 21, 'a heartbeat for each of the 21 ticks');
    assert.ok(bus.beats.slice(1).every(b => b.inFlight === 'b1'), 'each says what is in flight');
    assert.equal(bus.gets, 1, 'b2 is not asked for while b1 is in flight');
    assert.equal(bus.acks.length, 0);
    s.control.hang = false;
    s.control.release?.();
    await pending;
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, ['while busy', 'behind it']);
  });

  await check('NEG overlapping ticks while a GET is still out: one GET, heartbeats on each tick', async () => {
    const bus = new StubBus();
    bus.queue = [offer('o1', 'only once')];
    const s = stub(bus);
    const mod = fresh();
    bus.getGate = gate();
    const held = bus.getGate;
    const first = tick(s.$, BUS, mod);
    await settle();
    const more = [tick(s.$, BUS, mod), tick(s.$, BUS, mod)];
    await settle();
    assert.equal(bus.gets, 1, 'the lane was taken before the GET went out');
    assert.equal(bus.beats.length, 3);
    held.open();
    await Promise.all([first, ...more]);
    assert.deepEqual(s.submitted, ['only once']);
  });

  await check('NEG a slow heartbeat does not hold the poll back', async () => {
    const bus = new StubBus();
    bus.queue = [offer('h1', 'not behind the heartbeat')];
    const s = stub(bus);
    bus.beatGate = gate();
    const held = bus.beatGate;
    const pending = tick(s.$, BUS, fresh());
    await settle();
    assert.deepEqual(s.submitted, ['not behind the heartbeat']);
    held.open();
    await pending;
  });

  await check('NEG a GET answered after another route got 401: zero submits', async () => {
    const bus = new StubBus();
    bus.queue = [offer('l1', 'late-after-stop')];
    const s = stub(bus);
    const mod = fresh();
    bus.getGate = gate();
    const held = bus.getGate;
    const first = tick(s.$, BUS, mod);
    await settle();
    bus.denied = 401;
    await tick(s.$, BUS, mod);
    assert.equal(mod.stopped, true);
    held.open();
    await first;
    assert.deepEqual(s.submitted, []);
    bus.denied = 0;
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, [], 'and never after');
  });

  await check('NEG an offer whose "attempting" record is slow, a 403 meanwhile: zero submits', async () => {
    const bus = new StubBus();
    bus.queue = [offer('w1', 'state-wait-after-stop')];
    const s = stub(bus);
    const mod = fresh();
    s.control.setGate = gate();
    const held = s.control.setGate;
    const first = tick(s.$, BUS, mod);
    await settle();
    bus.denied = 403;
    await tick(s.$, BUS, mod);
    assert.equal(mod.stopped, true);
    held.open();
    await first;
    assert.deepEqual(s.submitted, [], 'the last look before the submit sees the stop');
    assert.equal(s.records()?.w1?.outcome, 'attempting', 'what it leaves reads as uncertain later, never resubmitted');
  });

  await check('NEG a submit already made when the stop comes is not undone; it is reported, and nothing follows', async () => {
    const bus = new StubBus();
    bus.queue = [offer('u1', 'already submitted'), offer('u2', 'never')];
    const s = stub(bus);
    const mod = fresh();
    s.control.hang = true;
    const first = tick(s.$, BUS, mod);
    await settle();
    bus.denied = 401;
    await tick(s.$, BUS, mod);
    s.control.hang = false;
    s.control.release?.();
    await first;
    bus.denied = 0;
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, ['already submitted'], 'one, the one already made');
    assert.equal(bus.acks.length, 0, 'its report met 401 too: the bus counts it uncertain (or late), never re-offers');
  });

  await check('NEG a 401/403 on the report stops the mod as on any other route', async () => {
    const bus = new StubBus();
    bus.queue = [offer('a1', 'reported into a 401'), offer('a2', 'never')];
    const s = stub(bus);
    const mod = fresh();
    const realFetch = bus.fetch;
    s.$.http.fetch = async (url, init) => url.endsWith('/root-inbox/ack') ? { ok: false, status: 401, text: '{}' } : realFetch(url, init);
    await tick(s.$, BUS, mod);
    assert.equal(mod.stopped, true);
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, ['reported into a 401']);
  });

  await check('NEG results outside the declared arms are uncertain, never a receipt', async () => {
    const own = { kind: 'plugin', name: 'spale-root-inbox' };
    const bad: unknown[] = [{}, null, 'text', [], { text: 5 }, { drop: 'x', text: 'y' },
      { drop: 'x', context: [1] }, { drop: 'x', context: ['c'] }, { drop: 'x', origin: own },
      { text: 'x', origin: 5 }, { text: 'x', origin: { kind: 'composer' } }, { text: 'x', origin: { kind: 'plugin', name: 'another' } },
      { text: 'x', origin: { ...own, asUser: true } }, { text: 'x', context: [1] }, { text: 'x', extra: 1 }, { drop: 5 }];
    for (const result of bad) assert.equal(readResult(result).kind, 'unknown', JSON.stringify(result));
    assert.equal(readResult({ text: 'x' }).kind, 'entered');
    assert.equal(readResult({ text: 'x', context: ['c'], origin: own }).kind, 'entered');
    assert.deepEqual(readResult({ drop: 'blocked' }), { kind: 'drop', reason: 'blocked' });
    assert.equal(isPromptOrigin({ kind: 'channel' }), false);
    assert.equal(isPromptOrigin({ kind: 'channel', server: 's' }), true);
    assert.equal(isPromptOrigin({ kind: 'plugin' }), false);
    assert.equal(isPromptOrigin({ kind: 'nonsense' }), false);
    const s = stub(new StubBus());
    for (const [i, result] of bad.entries()) {
      s.control.result = () => result;
      assert.equal((await deliverOne(s.$, offer(`bad${i}`, `odd result ${i}`))).outcome, 'uncertain', JSON.stringify(result));
    }
  });

  await check('NEG a same-text MAIN turn proves nothing: the mod has no turn observation, the receipt stays submit-resolved', async () => {
    const events: string[] = [];
    (register as unknown as (on: (event: string) => void, options: unknown) => void)((event: string) => { events.push(event); }, {});
    assert.deepEqual(events, ['session.start'], 'no turn.start hook: nothing ties a turn to this submission');
    const s = stub(new StubBus());
    s.control.result = (text: string) => ({ text });
    assert.equal((await deliverOne(s.$, offer('t1', 'same text as the person typed'))).outcome, 'submit-resolved');
  });

  await check(`NEG LIMIT the mod's record is a bounded second guard (${MAX_RECORDS}): only the bus's once-only offer stops an older id`, async () => {
    const s = stub(new StubBus());
    for (let i = 0; i <= MAX_RECORDS; i++) await deliverOne(s.$, offer(`m${i}`, `message ${i}`));
    await deliverOne(s.$, offer('m0', 'message 0'));
    assert.equal(s.submitted.filter(t => t === 'message 0').length, 2, 'a broken bus re-offering past the bound gets a second submit');
    await deliverOne(s.$, offer(`m${MAX_RECORDS}`, `message ${MAX_RECORDS}`));
    assert.equal(s.submitted.filter(t => t === `message ${MAX_RECORDS}`).length, 1, 'within the bound a re-offer is caught');
    const kept = new StubBus();
    kept.queue = [offer('k0', 'once')];
    const k = stub(kept);
    const mod = fresh();
    for (let i = 0; i < 3; i++) await tick(k.$, BUS, mod);
    assert.deepEqual(k.submitted, ['once'], 'a bus that keeps the contract never offers twice');
  });

  await check('a drop is refused with its reason', async () => {
    const s = stub(new StubBus());
    s.control.result = () => ({ drop: 'a hook dropped it' });
    assert.deepEqual(await deliverOne(s.$, offer('d1', 'dropped')), { outcome: 'refused', reason: 'a hook dropped it' });
  });

  await check('NEG a text that is not the one the bus hashed is never submitted', async () => {
    const s = stub(new StubBus());
    const r = await deliverOne(s.$, { id: 'p1', text: 'changed on the way', sha256: hash('the original') });
    assert.equal(r.outcome, 'refused');
    assert.match(r.reason ?? '', /payload-mismatch/);
    assert.deepEqual(s.submitted, []);
  });

  await check('NEG an offer of several messages, or a malformed one, submits nothing', async () => {
    assert.equal(parseOffer(JSON.stringify({ messages: [offer('a', 'a'), offer('b', 'b')] })), 'protocol-error', 'a batch is not an offer');
    assert.equal(parseOffer(JSON.stringify({ message: null })), 'none');
    for (const raw of ['[1]', '{"message":[{"id":"a"}]}', '{"message":{"id":"a","text":"a"}}', 'not json', '{"message":{"id":"","text":"a","sha256":"' + hash('a') + '"}}']) {
      assert.equal(parseOffer(raw), 'protocol-error', raw);
    }
    const bus = new StubBus();
    bus.raw = '{"message":{"id":"a","text":"a"}}';
    const s = stub(bus);
    await tick(s.$, BUS, fresh());
    assert.deepEqual(s.submitted, []);
    assert.equal(bus.beats.at(-1)?.protocolError, 'the offer was not exactly one message');
  });

  await check('NEG a slash command or an empty text is never submitted', async () => {
    const s = stub(new StubBus());
    for (const text of ['/clear', '   ', '  /model x']) assert.equal((await deliverOne(s.$, offer(`x${text.length}`, text))).outcome, 'refused');
    assert.deepEqual(s.submitted, []);
  });

  await check('NEG a submit that throws is uncertain and, offered again by a broken bus, not resubmitted', async () => {
    const s = stub(new StubBus());
    s.control.throws = true;
    assert.equal((await deliverOne(s.$, offer('t1', 'maybe entered'))).outcome, 'uncertain');
    s.control.throws = false;
    assert.equal((await deliverOne(s.$, offer('t1', 'maybe entered'))).outcome, 'uncertain');
    assert.deepEqual(s.submitted, ['maybe entered']);
  });

  await check('NEG a crash between the "attempting" record and the submit: uncertain, nothing submitted', async () => {
    const s = stub(new StubBus());
    s.seed({ c1: { outcome: 'attempting', at: 1 } });
    assert.equal((await deliverOne(s.$, offer('c1', 'lost or not'))).outcome, 'uncertain');
    assert.deepEqual(s.submitted, []);
  });

  await check('NEG a record changed underneath (another copy): uncertain, not submitted', async () => {
    const s = stub(new StubBus());
    const realSet = s.$.state.set;
    s.$.state.set = async (ref, value) => realSet(ref, value, { ifVersion: -1 });
    assert.equal((await deliverOne(s.$, offer('v1', 'contended'))).outcome, 'uncertain');
    assert.deepEqual(s.submitted, []);
  });

  await check('NEG a stamp the bus no longer knows stops the mod for good', async () => {
    const bus = new StubBus();
    bus.queue = [offer('s1', 'for the old process')];
    bus.denied = 401;
    const s = stub(bus);
    const mod = fresh();
    await tick(s.$, BUS, mod);
    assert.equal(mod.stopped, true);
    bus.denied = 0;
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, [], 'never submits after that, even if the bus answers again');
  });

  await check('NEG the privacy 404 of a bus that no longer knows the token (restart, rotation) stops the mod for good', async () => {
    const bus = new StubBus();
    bus.queue = [offer('r1', 'for the old token')];
    bus.denied = 404;
    const s = stub(bus);
    const mod = fresh();
    await tick(s.$, BUS, mod);
    assert.equal(mod.stopped, true);
    bus.denied = 0;
    await tick(s.$, BUS, mod);
    assert.deepEqual(s.submitted, [], 'never submits after a 404 on the root protocol');
  });

  console.log(`\n${passed} passed; 0 failed`);
  console.log('NOT SHOWN HERE: that Claude Code routes a plugin submit to the main agent (an engine reading, see the');
  console.log('contract), that "submit-resolved" means the prompt entered, the root identity (open), the real loader or CLI.');
}

main().catch(error => { console.error(error); process.exit(1); });
