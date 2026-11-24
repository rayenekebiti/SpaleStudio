import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  SWARM_CHAT_SUMMARY_MIME, beginConversationDrag, endConversationDrag,
  hasConversationDrag, takeConversationDrag, buildConversationSummarySource,
  SummaryDropRequest, summaryTextFromResult,
} from '../src/renderer/lib/swarm-chat-summary';
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

let checks = 0;
function check(name: string, run: () => void): void { run(); checks++; console.log('PASS ' + name); }
function transfer(): DataTransfer {
  const data = new Map<string, string>();
  return { get types() { return [...data.keys()]; }, effectAllowed: 'none',
    setData: (type: string, value: string) => { data.set(type, value); },
    getData: (type: string) => data.get(type) ?? '',
  } as unknown as DataTransfer;
}
function deferred<T>() {
  let resolve!: (result: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const source = { sourceLabel: 'Builder 1', text: 'The build passed.' };
function fixture() {
  const request = new SummaryDropRequest();
  const model = deferred<unknown>();
  let calls = 0, identity: string | null = 'terminal:archive-a:pid-10', draft = 'Existing draft', inserts = 0;
  const ports = { current: () => identity, summarize: async () => { calls++; return model.promise; },
    insert: (text: string) => { inserts++; draft += '\n' + text; return true; } };
  return { request, model, ports, calls: () => calls, draft: () => draft, inserts: () => inserts,
    setIdentity: (value: string | null) => { identity = value; }, type: (text: string) => { draft += text; } };
}

async function main() {
  check('drag exposes an opaque token without conversation text or ordinary text payload', () => {
    const dt = transfer(); beginConversationDrag(dt, source);
    assert(hasConversationDrag(dt)); assert.deepEqual(dt.types, [SWARM_CHAT_SUMMARY_MIME]);
    assert.match(dt.getData(SWARM_CHAT_SUMMARY_MIME), /^[a-f0-9-]{36}$/);
    assert(!dt.getData(SWARM_CHAT_SUMMARY_MIME).includes(source.text));
    assert.equal(dt.getData('text/plain'), ''); assert.equal(dt.effectAllowed, 'copy'); endConversationDrag();
  });
  check('only the current in-memory token can be consumed, once', () => {
    const dt = transfer(), forged = transfer(); beginConversationDrag(dt, source);
    forged.setData(SWARM_CHAT_SUMMARY_MIME, 'forged'); assert.equal(takeConversationDrag(forged), null);
    assert.deepEqual(takeConversationDrag(dt), source); assert.equal(takeConversationDrag(dt), null);
  });
  check('a new drag replaces the old token and ending a drag erases its snapshot', () => {
    const a = transfer(), b = transfer(); beginConversationDrag(a, source); beginConversationDrag(b, source);
    assert.equal(takeConversationDrag(a), null); endConversationDrag(); assert.equal(takeConversationDrag(b), null);
  });
  check('retained snapshot is independent of later source changes and capped', () => {
    const dt = transfer(), mutable = { ...source, text: 'x'.repeat(40_000) + 'LATEST' };
    beginConversationDrag(dt, mutable); mutable.text = 'changed';
    const saved = takeConversationDrag(dt)!; assert(saved.text.length <= 20_000);
    assert(saved.text.startsWith('[Partial conversation:')); assert(saved.text.endsWith('LATEST'));
  });
  check('blank drag clears prior data ownership', () => {
    const a = transfer(); beginConversationDrag(a, source); beginConversationDrag(transfer(), { ...source, text: ' \x00 ' });
    assert.equal(takeConversationDrag(a), null);
    const blank = transfer(); beginConversationDrag(blank, { ...source, text: ' '.repeat(40_000) });
    assert.equal(takeConversationDrag(blank), null);
  });
  check('message snapshot preserves addressing and order without attachment metadata', () => {
    const messages = [{ fromAgentLabel: 'Operator', toAgentLabel: 'Builder', content: 'Please check.', attachmentPath: 'NEVER-READ-THIS' },
      { fromAgentLabel: 'Builder', content: 'Checked.' }];
    const value = buildConversationSummarySource('Chosen messages', messages);
    assert.equal(value.text, 'Operator -> Builder:\nPlease check.\n\nBuilder:\nChecked.');
    assert(!value.text.includes('NEVER-READ-THIS'));
  });
  check('large message histories retain recent content with a partial marker and strict cap', () => {
    const value = buildConversationSummarySource('run', [{ fromAgentLabel: 'old', content: 'OLDEST' },
      { fromAgentLabel: 'Builder', content: 'x'.repeat(40_000) + 'NEWEST' }]);
    assert(value.text.length <= 20_000); assert(value.text.startsWith('[Partial conversation:'));
    assert(value.text.endsWith('NEWEST')); assert(!value.text.includes('OLDEST'));
  });
  check('archived history stubs are explicitly described as partial', () => {
    const value = buildConversationSummarySource('run', [{ fromAgentLabel: 'Builder', content: 'Available excerpt', historyLarge: true }]);
    assert(value.text.startsWith('[Partial conversation:')); assert(value.text.includes('Available excerpt'));
  });
  check('source labels and content cannot retain C0/C1 controls', () => {
    const value = buildConversationSummarySource('label\n\x07second', [{ fromAgentLabel: 'Builder', content: 'a\r\nb\x1b[201~\x85c' }]);
    assert.equal(value.sourceLabel, 'label second'); assert(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value.text));
    assert(value.text.includes('a\nb'));
  });
  check('native success and legacy actual summaries are accepted', () => {
    assert.equal(summaryTextFromResult({ ok: true, text: ' A real summary. ' }), 'A real summary.');
    assert.equal(summaryTextFromResult({ kind: 'summary', text: 'Legacy summary.' }), 'Legacy summary.');
  });
  check('handoff prompts, failed results, malformed and blank responses are rejected', () => {
    for (const value of [null, 'text', {}, { text: 'untyped' }, { ok: true, text: 42 }, { ok: false, text: 'error' },
      { kind: 'handoff', prompt: 'Summarize this' }, { kind: 'handoff', ok: true, text: 'Not a summary' },
      { kind: 'summary', ok: false, text: 'failed' }, { ok: true, text: ' \x00\x1b ' }]) assert.equal(summaryTextFromResult(value), null);
  });
  check('summary byte budget includes UTF8 bytes and rejects oversize payloads', () => {
    assert.equal(summaryTextFromResult({ ok: true, text: 'x'.repeat(12_000) })?.length, 12_000);
    assert.equal(summaryTextFromResult({ ok: true, text: 'x'.repeat(12_001) }), null);
    assert.equal(summaryTextFromResult({ ok: true, text: String.fromCodePoint(0x754c).repeat(4_001) }), null);
    assert.equal(summaryTextFromResult({ ok: true, text: String.fromCodePoint(0x754c).repeat(4_000) })?.length, 4_000);
  });
  check('finished summary strips control bytes before passing to draft insertion', () => {
    assert.equal(summaryTextFromResult({ ok: true, text: 'a\r\nb\x1b[201~\x00' }), 'a\nb[201~');
  });

  let f = fixture();
  let pending = f.request.run(source, f.ports);
  assert.equal(f.calls(), 1); assert.equal(f.request.busy, true); assert.equal(f.inserts(), 0);
  assert.equal(await f.request.run(source, f.ports), 'busy'); assert.equal(f.calls(), 1);
  checks++; console.log('PASS overlapping drops make exactly one model call');
  f.type(' plus typing while pending'); f.model.resolve({ ok: true, text: 'The summary.' });
  assert.equal(await pending, 'inserted'); assert.equal(f.draft(), 'Existing draft plus typing while pending\nThe summary.');
  assert.equal(f.inserts(), 1); assert.equal(f.request.busy, false);
  checks++; console.log('PASS pending request preserves the draft and later edits until inserting once');

  f = fixture(); pending = f.request.run(source, f.ports); f.request.cancel();
  assert.equal(f.request.busy, true); assert.equal(await f.request.run(source, f.ports), 'busy');
  f.model.resolve({ ok: true, text: 'Late summary.' }); assert.equal(await pending, 'stale');
  assert.equal(f.inserts(), 0); assert.equal(f.draft(), 'Existing draft'); assert.equal(f.request.busy, false);
  checks++; console.log('PASS cancel discards the result and retains the active call slot until it settles');

  for (const identity of [null, 'terminal:archive-b:pid-10', 'terminal:archive-a:pid-11']) {
    f = fixture(); pending = f.request.run(source, f.ports); f.setIdentity(identity); f.model.resolve({ ok: true, text: 'Stale summary.' });
    assert.equal(await pending, 'stale'); assert.equal(f.inserts(), 0);
  }
  checks++; console.log('PASS closed, switched and replaced targets never receive stale summaries');

  f = fixture(); f.setIdentity(null); assert.equal(await f.request.run(source, f.ports), 'stale'); assert.equal(f.calls(), 0);
  assert.equal(f.request.busy, false); checks++; console.log('PASS unavailable target performs no model work');

  f = fixture(); assert.equal(await f.request.run({ ...source, text: ' ' }, f.ports), 'rejected'); assert.equal(f.calls(), 0);
  checks++; console.log('PASS empty source performs no model work');

  for (const result of [{ ok: false, reason: 'No provider' }, { kind: 'handoff', prompt: 'Ask the target' }, { ok: true, text: ' ' }]) {
    f = fixture(); pending = f.request.run(source, f.ports); f.model.resolve(result);
    assert.equal(await pending, 'rejected'); assert.equal(f.inserts(), 0); assert.equal(f.draft(), 'Existing draft');
  }
  checks++; console.log('PASS provider failures and handoff fallbacks leave the draft untouched');

  f = fixture(); pending = f.request.run(source, f.ports); f.model.reject(new Error('Model failed'));
  assert.equal(await pending, 'error'); assert.equal(f.inserts(), 0); assert.equal(f.request.busy, false);
  checks++; console.log('PASS model rejection unlocks the request without an unhandled rejection');

  f = fixture(); pending = f.request.run(source, f.ports); f.request.cancel(); f.model.reject(new Error('Late failure'));
  assert.equal(await pending, 'stale'); assert.equal(f.request.busy, false);
  checks++; console.log('PASS failure after cancellation stays stale');

  f = fixture(); pending = f.request.run(source, { ...f.ports, insert: () => false }); f.model.resolve({ ok: true, text: 'No room' });
  assert.equal(await pending, 'rejected'); assert.equal(f.draft(), 'Existing draft');
  checks++; console.log('PASS destination can refuse insertion without overwriting an existing draft');

  const request = new SummaryDropRequest(); let calls = 0, inserts = 0;
  const ports = { current: () => 'same-target', summarize: async () => { calls++; return { ok: true, text: 'Summary' }; }, insert: () => { inserts++; return true; } };
  assert.equal(await request.run(source, ports), 'inserted'); assert.equal(await request.run(source, ports), 'inserted');
  assert.equal(calls, 2); assert.equal(inserts, 2);
  checks++; console.log('PASS a later explicit drop is allowed after the previous result settles');
  console.log('All ' + checks + ' conversation summary checks passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
