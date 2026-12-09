import assert from 'node:assert/strict';
import { mergeEntries, recallDown, recalledText, recallList, recallUp, sentEntries } from '../src/renderer/lib/terminal-recall-list';
import { terminalComposerAt } from '../src/renderer/lib/agent-session-input';

// What the arrows of an agent's terminal walk: only what was sent in that terminal, whole, newest last.
const SHORTENED = '\n[Preview shortened; full content remains in the CLI history.]';
const sent = sentEntries([
  { id: 'u1', role: 'user', text: 'fix the login page' },
  { id: 'a1', role: 'assistant', text: 'Fixed.' },
  { id: 'u2', role: 'user', text: 'x'.repeat(40) + SHORTENED },
  { id: 'u3', role: 'user', text: '<system-reminder>injected</system-reminder>' },
  { id: 'u4', role: 'user', text: '  run the tests  ' },
]);
assert.deepEqual(sent, [{ id: 'u1', text: 'fix the login page' }, { id: 'u4', text: 'run the tests' }],
  'a shortened message and text the CLI injected are never offered again');

const kept = mergeEntries([{ id: 'old', text: 'from before the resume' }], sent);
assert.deepEqual(kept.map(e => e.id), ['old', 'u1', 'u4'], 'what was kept stays first, the new follows in order');
assert.deepEqual(mergeEntries(kept, sent).map(e => e.id), ['old', 'u1', 'u4'], 'reading the same messages again adds nothing');
const many = mergeEntries([], Array.from({ length: 150 }, (_, n) => ({ id: 'm' + n, text: 'message ' + n })));
assert.equal(many.length, 100); assert.equal(many[0].id, 'm50'); assert.equal(many[99].id, 'm149');
const big = mergeEntries([], Array.from({ length: 5 }, (_, n) => ({ id: 'b' + n, text: String(n).repeat(60 * 1024) })));
assert.deepEqual(big.map(e => e.id), ['b3', 'b4'], 'the newest are kept within the size limit');

const list = recallList([{ id: '1', text: 'a' }, { id: '2', text: 'b' }, { id: '3', text: 'b' }, { id: '4', text: 'a' }]);
assert.deepEqual(list, ['a', 'b', 'a'], 'the same message twice in a row is one step; apart, both stay');
assert.equal(recalledText(list, 0), 'a'); assert.equal(recalledText(list, 1), 'b'); assert.equal(recalledText(list, -1), null);
assert.equal(recallUp(2, 3), 2, 'Up stops at the oldest'); assert.equal(recallDown(-1), -1, 'Down stops at the draft');

function screen(rows: string[], cursorX: number, cursorY: number) {
  const lines = rows.map(text => ({ isWrapped: false, translateToString: () => text, getCell: () => undefined }));
  return { buffer: { active: { baseY: 0, cursorX, cursorY, getLine: (at: number) => lines[at] } } } as never;
}
const rule = '─'.repeat(40);
assert.deepEqual(terminalComposerAt(screen([rule, '❯ ', rule], 2, 1)), { text: '', row: 1, column: 2 }, 'an empty input line is found');
assert.deepEqual(terminalComposerAt(screen([rule, '❯ draft', rule], 7, 1)), { text: 'draft', row: 1, column: 2 });
assert.equal(terminalComposerAt(screen(['  Esc to cancel', '    2. No'], 4, 1)), null, 'no input line under the cursor');
console.log('terminal recall: ok');
