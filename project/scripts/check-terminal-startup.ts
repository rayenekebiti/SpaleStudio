import assert from 'node:assert/strict';
import { terminalStartupSettled } from '../src/renderer/lib/terminal-startup';

const OSC_IDLE = '\u001b]7501;state=idle:app=opencode\u001b\\';
const HOME = '\u001b[22;27H\u001b[38;2;128;128;128m\u001b[48;2;30;30;30mAsk anything\u2026 "Fix broken tests"\u001b[0m'
  + '\u001b[26;84H\u001b[38;2;238;238;238mctrl+p \u001b[0m\u001b[26;91H\u001b[38;2;128;128;128mcommands\u001b[0m';
const LOGO = '\u001b[1;1H\u2584 \u2588\u2580\u2580\u2588 \u2588\u2580\u2580\u2588 \u2588\u2580\u2580\u2588\u001b[0m';

assert.equal(terminalStartupSettled(LOGO + OSC_IDLE, 'opencode'), true);
assert.equal(terminalStartupSettled('\u001b]7501;state=working:app=opencode\u0007', 'opencode'), true);
assert.equal(terminalStartupSettled(HOME, 'opencode'), true);
assert.equal(terminalStartupSettled(LOGO, 'opencode'), false);
assert.equal(terminalStartupSettled(LOGO + '\u001b]7501;?\u001b\\', 'opencode'), false);
assert.equal(terminalStartupSettled('PS F:\\examples> opencode --prompt "Ask anything"\r\n', 'opencode'), false);
assert.equal(terminalStartupSettled(LOGO + '\u001b]7501;state=idle:app=codex\u001b\\', 'codex'), false);

console.log('terminal startup: OpenCode 2.x clears its starting badge');
