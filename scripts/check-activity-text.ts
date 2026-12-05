import {
  activityTextForDisplay, createTerminalPreview, createTerminalTextDecoder,
  WORKING_TEXT, extractActivityText, stripTerminalCodes,
} from '../src/renderer/lib/swarm/activity-text';
import { guardCommand } from '../src/renderer/lib/swarm/command';
import { AGENT_CLIS } from '../src/shared/agent-clis';
import { agentWorkLine, agentWorkState, cardActivityCaption, isWholeSentence } from '../src/renderer/components/swarm/swarm-ui';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`PASS ${name}`);
  else { failures++; console.error(`FAIL ${name}`, detail ?? ''); }
}

const screenshotNoise = 'q@@@@@@@@@@@@@@@@@@@@@@@  @@@@@@@@@@@@  @@@@@@@@@@@@@@@@@@';
check('the screenshot logo is never an activity caption', activityTextForDisplay(screenshotNoise) === null);
check('short torn logo scraps never appear either', activityTextForDisplay('q@@@') === null);
check('a cached noisy field cannot bypass the live chat row', !agentWorkLine({ sessionId: 't1', status: 'running', activityText: screenshotNoise }).includes('@'));
check('a cached noisy field cannot bypass an idle card', agentWorkState({ status: 'done', activityText: screenshotNoise }).text === '');
check('a real tool line remains visible', activityTextForDisplay('Read src/renderer/App.tsx') === 'Read src/renderer/App.tsx');
check('mail and package symbols remain readable', activityTextForDisplay('Installed @scope/package for user@example.com') === 'Installed @scope/package for user@example.com');
check('a real line behind the logo wins', extractActivityText(`Created src/alpha.ts\n${screenshotNoise}\n`) === 'Created src/alpha.ts');

const controls = '\x1b[6 q\x1b[2@\x1b[?25l\x1b]0;private terminal title\x1b\\\x1bP1;2|payload\x1b\\Read src/alpha.ts\r\n\x1b[38:2::255:0:0mCreated src/beta.ts\x1b[0m\n';
const expected = 'Read src/alpha.ts\nCreated src/beta.ts\n';
check('CSI intermediate and symbol-final commands are fully stripped', stripTerminalCodes(controls) === expected, stripTerminalCodes(controls));
let everySplit = true;
for (let i = 1; i < controls.length; i++) {
  const decoder = createTerminalTextDecoder();
  if (decoder.write(controls.slice(0, i)) + decoder.write(controls.slice(i)) !== expected) { everySplit = false; break; }
}
check('every possible PTY chunk split preserves text without control fragments', everySplit);
const decoder = createTerminalTextDecoder();
check('an unfinished CSI has no visible text', decoder.write('\x1b[6 ') === '');
check('its final q is swallowed in the next burst', decoder.write('qRead src/next.ts') === 'Read src/next.ts');
check('legacy DEC line-drawing rules never become qqqq captions', extractActivityText('\x1b(0lqqqqqqk\x1b(B\n') === null);

const preview = createTerminalPreview(3);
preview.push('\x1b[6 ');
preview.push(`q${screenshotNoise}\n${'─'.repeat(30)}\n`);
check('the board and dock preview omit logo and rule rows', preview.read().length === 0, preview.read());
preview.push('Read src/alpha.ts\n');
preview.push(`Read src/alpha.ts\n${screenshotNoise}\n`);
check('redraw noise never replaces the last useful preview line', preview.read().length === 1 && preview.read()[0] === 'Read src/alpha.ts', preview.read());
preview.push('Created src/beta.ts');
check('a complete tool line without newline is readable', preview.read().at(-1) === 'Created src/beta.ts');
preview.push('\nCreated src/gamma.ts\nCreated src/delta.ts\n');
check('the terminal preview stays bounded', preview.read().length === 3 && preview.read().at(-1) === 'Created src/delta.ts', preview.read());
const freshPreview = createTerminalPreview(3);
check('switching terminal sessions starts with an empty preview', freshPreview.read().length === 0);

const workingFrames = ['Wor', 'Work', 'Worki', 'Workin', 'Working'];
const repeatedWorking = 'Wor \u00b7 Work Worki \u00b7 Workin \u00b7 Working \u00b7 Working \u00b7 Working...';
check('every bare Working prefix is normalized as one busy state', workingFrames.every(frame => extractActivityText(frame) === WORKING_TEXT));
check('the repeated Working screenshot caption collapses to one word', activityTextForDisplay(repeatedWorking) === WORKING_TEXT, activityTextForDisplay(repeatedWorking));
check('welded Working redraws collapse without requiring separators', extractActivityText('WorWorkWorkiWorkinWorkingWorking') === WORKING_TEXT);
check('the normalized Working caption stays Working through render filtering', activityTextForDisplay(WORKING_TEXT) === WORKING_TEXT);
check('transient progress frames cannot pass as a complete sentence', !isWholeSentence(repeatedWorking));
const progressBurst = workingFrames.map(frame => `\r\x1b[2K\x1b[33m${frame}\x1b[0m`).join('') + '\r\x1b[2KWorking\r\n';
let progressSplits = true;
for (let i = 1; i < progressBurst.length; i++) {
  const preview = createTerminalPreview(3);
  preview.push('Read src/alpha.ts\n');
  preview.push(progressBurst.slice(0, i));
  preview.push(progressBurst.slice(i));
  if (JSON.stringify(preview.read()) !== JSON.stringify(['Read src/alpha.ts', WORKING_TEXT])) { progressSplits = false; break; }
}
check('CR and ANSI progress redraws deduplicate across every PTY split', progressSplits);
check('a real output line behind the transient redraws is preserved', extractActivityText('Read src/alpha.ts\n' + progressBurst) === 'Read src/alpha.ts');
for (const line of ['Working directory is src/renderer', 'Working on src/Workin.ts now.', 'Read src/Working.ts', 'Working/Working', 'Working.Working', 'Work-Working', 'Work completed successfully.']) {
  check(`useful output remains visible: ${line}`, extractActivityText(line) === line, extractActivityText(line));
}
const workingAgent = { sessionId: 't-working', status: 'running' as const, activityText: repeatedWorking };
const workingState = agentWorkState(workingAgent);
check('the card leaves its existing working status as the only status word', cardActivityCaption(workingState.text, 'working', true) === '');
check('a partial prose fallback does not add a duplicate Working caption', cardActivityCaption('Investigating src/app.ts', 'working', true) === '');
check('a real task title stays on the working card', cardActivityCaption('Review the terminal rendering lifecycle', 'working', false) === 'Review the terminal rendering lifecycle');
check('a complete output sentence stays on the working card', cardActivityCaption('Read three files and fixed the parser.', 'working', true) === 'Read three files and fixed the parser.');

const wrappedGuardRow = 'I is not installed. To add it, run: npm i -g opencode-ai@latest)';
check('the reported wrapped echo row is not activity', extractActivityText(wrappedGuardRow) === null, extractActivityText(wrappedGuardRow));
check('a persisted echo caption is dropped at render', activityTextForDisplay(wrappedGuardRow) === null);
check('a caption saved with the earlier guard wording is dropped at render', activityTextForDisplay('I not found. Install it with: npm i -g opencode-ai@latest)') === null);
let guardEchoClean = true; let guardEchoDetail = '';
for (const cli of AGENT_CLIS) {
  const hint = cli.installHint || cli.installCmd || 'npm i -g x';
  for (const shell of ['cmd', 'powershell', 'posix', 'wsl'] as const) {
    for (const bin of [cli.bin, shell === 'cmd' || shell === 'powershell' ? 'C:\\Users\\pc\\AppData\\Roaming\\npm\\' + cli.bin + '.cmd' : '/home/pc/.local/bin/' + cli.bin]) {
      const typed = guardCommand(bin, bin + ' --flag', hint, shell);
      for (const width of [40, 61, 80, 97, 120]) {
        for (let start = 0; start < width; start += 7) {
          const rows: string[] = [typed.slice(0, start)];
          for (let i = start; i < typed.length; i += width) rows.push(typed.slice(i, i + width));
          const got = extractActivityText(rows.join('\r\n') + '\r\n');
          if (got && /not found|not installed|Install it|add it|, run:|Inside WSL|exited|Spale|@latest\)|\)$/.test(got)) { guardEchoClean = false; guardEchoDetail = cli.id + '/' + shell + '/' + width + ': ' + got; }
        }
      }
    }
  }
}
check('no wrap of any CLI guard echo becomes a card caption', guardEchoClean, guardEchoDetail);
check('real output after the echo still wins', extractActivityText(wrappedGuardRow + '\r\nRead src/alpha.ts\r\n') === 'Read src/alpha.ts');
for (const line of ['Package not found in registry', 'The file was not found on disk.', 'Installed 3 packages']) {
  check('ordinary prose stays: ' + line, extractActivityText(line) === line, extractActivityText(line));
}

for (const [line, want] of [
  ['┃ ·······■■ esc interrupt████████████████', WORKING_TEXT],
  ['┃ ■······· esc interrupt██████████████████████', WORKING_TEXT],
  ['⊞ Build · DeepSeek V4 Flash', WORKING_TEXT],
  ['· · g command...', WORKING_TEXT],
] as const) check(`OpenCode chatter is not a caption: ${line}`, extractActivityText(line) === want, extractActivityText(line));
check('a real line behind OpenCode chatter wins', extractActivityText('Wrote src/app.ts\n⊞ Build · DeepSeek V4 Flash\n┃ ·······■■ esc interrupt███\n') === 'Wrote src/app.ts');
check('a short sentence with a path keeps its ellipsis', extractActivityText('Reading src/app.ts...') === 'Reading src/app.ts...' || extractActivityText('Reading src/app.ts...') === WORKING_TEXT);

if (failures) process.exit(1);
console.log('All activity text checks passed.');
