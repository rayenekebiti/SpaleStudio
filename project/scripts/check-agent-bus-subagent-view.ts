import assert from 'node:assert/strict';
import { agentViewOnScreen, busyOnScreen, watchBusy } from '../src/renderer/lib/agent-bus-hold';

type Row = { isWrapped: boolean; translateToString: () => string; getCell: () => undefined };
function screen(rows: string[]) {
  const lines: Row[] = rows.map(text => ({ isWrapped: false, translateToString: () => text, getCell: () => undefined }));
  return { rows: rows.length, buffer: { active: { baseY: 0, cursorX: 2, cursorY: rows.length - 3, getLine: (at: number) => lines[at] } } } as never;
}
const height = 20;
const rule = '─'.repeat(70);
const banner = (text: string) => `${'─'.repeat(70 - text.length - 3)} ${text} ─`;
const footer = '  ⏵⏵ auto mode on (shift+tab to cycle)';
const tile = (box: string[], above: string[] = ['● Working on the bridge…']) =>
  screen([' ▐▛███▛█   Claude Code v2.1.316', ...above, ...Array(Math.max(0, height - 1 - above.length - box.length)).fill(''), ...box]);

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`PASS ${name}`); };

check('the main conversation: a plain rule above "❯" is not a subagent', () => {
  assert.equal(agentViewOnScreen(tile([rule, '❯ ', rule, footer])), false);
  assert.equal(busyOnScreen(tile([rule, '❯ draft for the main conversation', rule, footer])), undefined);
});

check('a named subagent: "@name" in the top rule', () => {
  assert.equal(agentViewOnScreen(tile([banner('@Explore'), '❯ ', rule, footer], ['  Explore · searching src-tauri…'])), true);
  assert.equal(busyOnScreen(tile([banner('@reviewer-2'), '❯ check the diff', rule, footer])), 'agent');
});

check('an unnamed subagent: its description in the top rule', () => {
  assert.equal(busyOnScreen(tile([banner('Find the bus delivery code'), '❯ ', rule, footer])), 'agent');
});

check('the fast-mode tag beside the banner', () => {
  assert.equal(busyOnScreen(tile([`${'─'.repeat(50)} ↯  @Explore ─`, '❯ ', rule, footer])), 'agent');
});

check('the flag-gated layout: the agent\'s name where "❯" stands', () => {
  assert.equal(busyOnScreen(tile([rule, '@Explore ', rule, footer])), 'agent');
  assert.equal(busyOnScreen(tile([rule, 'Find the bus delivery what next?', rule, footer])), 'agent');
  assert.equal(busyOnScreen(tile([rule, '❯ ', rule, footer])), undefined);
});

check('a narrow tile wraps the draft under the banner; the box still closes below', () => {
  assert.equal(busyOnScreen(tile([banner('@Explore'), '❯ a long draft that the tile', '  wraps onto a second and', '  a third row', rule, footer])), 'agent');
});

check('a question Claude asks still reads as a question first', () => {
  assert.equal(busyOnScreen(tile(['Which size?', '', '❯ 1. Small', '  2. Large', '', 'Enter to select · Esc to cancel'])), 'question');
});

check('/btw in the main conversation is still /btw', () => {
  assert.equal(busyOnScreen(tile([rule, '❯ /btw what is 6 times 7?', rule, footer])), 'btw');
});

check('a heading drawn as a rule in the transcript is not the input box', () => {
  assert.equal(agentViewOnScreen(tile([rule, '❯ ', rule, footer], [`${'─'.repeat(20)} Summary ${'─'.repeat(20)}`, '  all checks passed'])), false);
});

check('LIMIT, by design: a main conversation with a title in its rule holds (false hold, never a wrong target)', () => {
  assert.equal(busyOnScreen(tile([banner('bridge-routing'), '❯ ', rule, footer])), 'agent');
});

check('LIMIT: a subagent view with no input box on screen is not seen', () => {
  assert.equal(agentViewOnScreen(tile(['  Explore · 12 tool uses', '  ⎿ Read src-tauri/src/agentbus.rs'])), false);
});


type Call = [string, boolean, string];
const calls: Call[] = [];
(globalThis as Record<string, unknown>).window = { spalestudio: { agentBusHold: async (id: string, on: boolean, why: string) => { calls.push([id, on, why]); return { ok: true }; } } };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function liveTerm(initial: string[]) {
  let rows = initial;
  let parsed: (() => void) | undefined;
  const term = {
    get rows() { return rows.length; },
    buffer: { active: { baseY: 0, cursorX: 2, cursorY: rows.length - 3, getLine: (at: number) => ({ isWrapped: false, translateToString: () => rows[at] ?? '', getCell: () => undefined }) } },
    onWriteParsed: (cb: () => void) => { parsed = cb; return { dispose: () => { parsed = undefined; } }; },
  };
  const draw = (next: string[]) => { rows = next; parsed?.(); };
  return { term: term as never, draw };
}
const mainBox = [' ▐▛███▛█   Claude Code v2.1.316', ...Array(15).fill(''), rule, '❯ ', rule, footer];
const agentBox = [' ▐▛███▛█   Claude Code v2.1.316', ...Array(15).fill(''), banner('@Explore'), '❯ ', rule, footer];

async function main() {
  await (async () => {
    const { term, draw } = liveTerm(mainBox);
    const stop = watchBusy('t-root', term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [], 'a first "free" waits for the main box to stand');
    await wait(800);
    assert.deepEqual(calls.splice(0), [['t-root', false, '']], 'then a mounted tile says "not held"');
    draw(agentBox);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-root', true, 'agent']], 'the switch to a subagent is reported');
    draw(mainBox);
    await wait(150);
    assert.deepEqual(calls.splice(0), [], 'back in main: the screen must stay free a moment first');
    await wait(800);
    assert.deepEqual(calls.splice(0), [['t-root', false, '']], 'then the hold is released');
    draw(agentBox);
    await wait(150);
    calls.splice(0);
    stop();
    draw(mainBox);
    await wait(900);
    assert.deepEqual(calls.splice(0), [], 'an unmounted tile says nothing more; the shell keeps its "agent" hold');
    passed++; console.log('PASS the watcher reports the switch, the return (after settling) and goes quiet on unmount');
  })();

  await (async () => {
    const still = liveTerm(agentBox);
    const stopStill = watchBusy('t-reload', still.term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-reload', true, 'agent']]);
    stopStill();
    const back = liveTerm(mainBox);
    const stopBack = watchBusy('t-reload', back.term, () => true);
    await wait(1000);
    assert.deepEqual(calls.splice(0), [['t-reload', false, '']]);
    stopBack();
    passed++; console.log('PASS a remounted tile re-asserts or lifts the hold on its first look');
  })();

  await (async () => {
    const other = liveTerm(agentBox);
    const stop = watchBusy('t-codex', other.term, () => false);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-codex', false, '']]);
    stop();
    passed++; console.log('PASS a terminal the hold does not apply to is never held');
  })();

  const blank = Array(20).fill('');
  const noBox = [' ▐▛███▛█   Claude Code v2.1.316', '  Explore · 12 tool uses', '  ⎿ Read src-tauri/src/agentbus.rs', ...Array(17).fill('')];
  const cutBox = [' ▐▛███▛█   Claude Code v2.1.316', ...Array(17).fill(''), banner('@Explore'), '❯ '];
  const question = [' ▐▛███▛█   Claude Code v2.1.316', ...Array(12).fill(''), 'Which size?', '', '❯ 1. Small', '  2. Large', '', 'Enter to select · Esc to cancel', '', ''];

  const scenario = async (name: string, id: string, steps: Array<[string[] | 'stop', Call[]]>, first: string[] = agentBox, firstCalls: Call[] = [[id, true, 'agent']]) => {
    const { term, draw } = liveTerm(first);
    const stop = watchBusy(id, term, () => true);
    await wait(1000);
    assert.deepEqual(calls.splice(0), firstCalls, `${name}: first look`);
    let stopped = false;
    for (const [i, [screenRows, expected]] of steps.entries()) {
      if (screenRows === 'stop') { stop(); stopped = true; continue; }
      draw(screenRows);
      await wait(1000);
      assert.deepEqual(calls.splice(0), expected, `${name}: step ${i + 1}`);
    }
    if (!stopped) stop();
    passed++; console.log(`PASS ${name}`);
  };

  await scenario('a known subagent stays held through an empty redraw (no return to main)', 't-blank',
    [[blank, []], [noBox, []], [cutBox, []]]);
  await scenario('subagent -> question -> unknown: the question never replaces the subagent fact, nothing is lifted', 't-q',
    [[question, []], [blank, []], [mainBox, [['t-q', false, '']]]]);
  {
    const { term, draw } = liveTerm(agentBox);
    const stop = watchBusy('t-flash2', term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-flash2', true, 'agent']]);
    draw(mainBox);
    await wait(300);
    draw(blank);
    await wait(1000);
    assert.deepEqual(calls.splice(0), [], 'lifting needs the main box at the settle look too');
    stop();
    passed++; console.log('PASS the main box seen once, then nothing: still held');
  }
  await scenario('a fresh mount on an unreadable screen says nothing (a fresh unknown is not main)', 't-fresh',
    [[noBox, []], [mainBox, [['t-fresh', false, '']]]], blank, []);
  await scenario('a fresh mount on a question reports the question; the main box lifts it', 't-fresh-q',
    [[mainBox, [['t-fresh-q', false, '']]]], question, [['t-fresh-q', true, 'question']]);
  await scenario('known main stays free through unknown frames and still catches the switch', 't-main',
    [[blank, []], [agentBox, [['t-main', true, 'agent']]], [blank, []]], mainBox, [['t-main', false, '']]);
  await scenario('unmounted while held: nothing more is said, whatever is drawn after', 't-unmount',
    [['stop', []], [mainBox, []]]);

  {
    const first = liveTerm(agentBox);
    const stopFirst = watchBusy('t-remount', first.term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-remount', true, 'agent']]);
    stopFirst();
    const again = liveTerm(mainBox);
    const stopAgain = watchBusy('t-remount', again.term, () => true);
    await wait(150);
    again.draw(blank);
    await wait(1000);
    assert.deepEqual(calls.splice(0), [], 'a main box that only flashed does not lift what the earlier mount reported');
    stopAgain();
    passed++; console.log('PASS remount: a main box that flashes and goes is not a return to main (the earlier "agent" stands)');
  }
  {
    const first = liveTerm(agentBox);
    const stopFirst = watchBusy('t-remount-main', first.term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [['t-remount-main', true, 'agent']]);
    stopFirst();
    const again = liveTerm(mainBox);
    const stopAgain = watchBusy('t-remount-main', again.term, () => true);
    await wait(150);
    assert.deepEqual(calls.splice(0), [], 'not yet: the main box must stand');
    await wait(800);
    assert.deepEqual(calls.splice(0), [['t-remount-main', false, '']], 'the main box stood: the hold is lifted');
    stopAgain();
    passed++; console.log('PASS remount: a main box that stands lifts the earlier "agent" hold');
  }

  console.log(`\n${passed} passed; 0 failed`);
}

main().catch(error => { console.error(error); process.exit(1); });
