import assert from 'node:assert/strict';
import { btwOnScreen, busyOnScreen, questionOnScreen } from '../src/renderer/lib/agent-bus-hold';
import { terminalComposerHasDraft } from '../src/renderer/lib/agent-session-input';

function screen(rows: string[], cursorX: number, cursorY: number) {
  const lines = rows.map(text => ({ isWrapped: false, translateToString: () => text, getCell: () => undefined }));
  return { rows: rows.length, buffer: { active: { baseY: 0, cursorX, cursorY, getLine: (at: number) => lines[at] } } } as never;
}
const pad = (rows: string[], height = 22) => [...rows, ...Array(Math.max(0, height - rows.length)).fill('')];
const rule = '─'.repeat(63);
const fullscreen = (body: string[]) => pad([' ▐▛███▛█   Claude Code v2.1.308', ...Array(22 - 1 - body.length).fill(''), ...body]);

assert.equal(btwOnScreen(screen(fullscreen([rule, '❯ Try "fix typecheck errors"', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']), 2, 19)), false);
assert.equal(btwOnScreen(screen(fullscreen([rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']), 2, 19)), false);

assert.equal(btwOnScreen(screen(fullscreen([
  '  ❯ /btw                     Ask a quick side question',
  '                             without interrupting the main c…',
  rule, '❯ /btw', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']), 6, 19)), true);
assert.equal(btwOnScreen(screen(fullscreen([rule, '❯ /btw what is the capital of France? one word', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']), 47, 19)), true);
assert.equal(btwOnScreen(screen(fullscreen([rule, '❯ /bug the paste went missing', rule, '']), 30, 19)), false);
assert.equal(btwOnScreen(screen(fullscreen([rule, '❯ explain what /btw does', rule, '']), 25, 19)), false);
assert.equal(terminalComposerHasDraft(screen(fullscreen([rule, '❯ /btw', rule, '']), 6, 19)), true, 'the draft reading itself is unchanged');
assert.equal(terminalComposerHasDraft(screen(fullscreen([rule, '❯ Try "fix typecheck errors"', rule, '']), 2, 19)), false);

assert.equal(btwOnScreen(screen(fullscreen([
  '▔'.repeat(63), '', '    /btw what is the capital of France? one word', '', '      Paris', '',
  '    ↑/↓ to scroll · c to copy · f to fork · Esc to close']), 56, 21)), true);
assert.equal(btwOnScreen(screen(fullscreen([
  '    /btw what is the capital of France? one word', '    /btw name three primary colors, comma separated', '',
  '      Red, blue, yellow', '  ', '    ⇧←/→ to browse · c to copy · f to fork · x to clear', '    history · Esc to close']), 4, 21)), true);

const inline = (body: string[]) => pad([' ▐▛███▛█   Claude Code v2.1.309', '', '', '', '', ...body]);
assert.equal(btwOnScreen(screen(inline(['❯ /btw what is 6 times 7? number only', '', '  /btw what is 6 times 7? number only', '  ',
  '    ✶ Answering…', '', '  Esc to close']), 5, 9)), true);
assert.equal(btwOnScreen(screen(inline(['❯ /btw what is 6 times 7? number only', '', '  /btw what is 6 times 7? number only', '',
  '    42', '', '  ↑/↓ to scroll · c to copy · f to fork · Esc to close']), 5, 9)), true);

assert.equal(btwOnScreen(screen(inline(['  Settings', '', '  Theme   dark', '', '  Esc to close']), 2, 9)), false);

const wide = '─'.repeat(98);
const asked = ['❯ Use the AskUserQuestion tool to ask me two questions in one call: question 1 "Which color?"',
  '  (header Color) with options Red and Blue; question 2 "Which size?" (header Size) with options',
  '  Small and Large. After I answer, reply with only my two answers.'];
const claude = (body: string[]) => screen(pad([' ▐▛███▛█   Claude Code v2.1.314', ...Array(Math.max(0, 22 - 1 - body.length)).fill(''), ...body].slice(-22)), 97, 21);
const firstQuestion = [...asked, wide, '←  ☐ Color  ☐ Size  ✔ Submit  →', '', 'Which color?', '',
  '❯ 1. Red', '     Choose red', '  2. Blue', '     Choose blue', '  3. Type something.', wide, '  4. Chat about this', '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'];
assert.equal(busyOnScreen(claude(firstQuestion)), 'question', 'a question is open');
assert.equal(questionOnScreen(claude(firstQuestion.map(row => row.replace('❯ 1. Red', '  1. Red').replace('  4. Chat', '❯ 4. Chat')))), true);
assert.equal(questionOnScreen(claude(firstQuestion.slice(0, -2))), true, 'no footer on screen');
assert.equal(questionOnScreen(claude([...asked, wide, '←  ☒ Color  ☐ Size  ✔ Submit  →', '', 'Which size?', '',
  '❯ 1. Small', '     Choose small', '  2. Large', '     Choose large', '  3. Type something.', wide, '  4. Chat about this', '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel'])), true);
assert.equal(busyOnScreen(claude([...asked, wide, '←  ☒ Color  ☒ Size  ✔ Submit  →', '', 'Review your answers', '',
  ' ● Which color?', '   → Red', ' ● Which size?', '   → Small', '', 'Ready to submit your answers?', '  ',
  '❯ 1. Submit answers', '  2. Cancel'])), 'question');
const composer = [wide, '❯ ', wide, '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt'];
assert.equal(busyOnScreen(claude([...asked, '', "● User answered Claude's questions:", '  ⎿  · Which color? → Red',
  '     · Which size? → Large', '', '✻ Blanching… (4s · ↓ 193 tokens)', '                    ◉ xhigh · /effort', ...composer])), undefined);
assert.equal(questionOnScreen(claude(['❯ 1. fix the build', '  2. then run the tests', '', '● Done.', '', ...composer])), false);
assert.equal(questionOnScreen(claude([wide, '❯ 1. a numbered draft', '  2. second line', wide, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'])), false);
assert.equal(questionOnScreen(claude([wide, ' Bash command', '', '   rm -rf build', '   Remove the build folder', '',
  ' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for rm commands in this folder", '   3. No', '',
  ' Esc to cancel · Tab to amend · ctrl+e to explain'])), true);
assert.equal(questionOnScreen(claude([wide, ' Accessing workspace:', '', ' C:\Users\alex', '',
  " Quick safety check: Is this a project you created or one you trust? (Like your own code, a",
  '', ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'])), true);
assert.equal(busyOnScreen(claude(['▔'.repeat(63), '', '    /btw what is the capital of France? one word', '', '      Paris', '',
  '    ↑/↓ to scroll · c to copy · f to fork · Esc to close'])), 'btw');

console.log('check-agent-bus-hold: OK');
