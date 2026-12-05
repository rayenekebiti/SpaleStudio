let emit: (id: string, data: string) => void = () => {};
const written: Array<{ id: string; data: string }> = [];
let onWrite: ((id: string, data: string) => void) | null = null;

(globalThis as unknown as { window: unknown }).window = {
  spalestudio: {
    onTerminalData(cb: (id: string, data: string) => void) {
      emit = cb;
      return () => { };
    },
    terminalWrite(id: string, data: string) {
      written.push({ id, data });
      onWrite?.(id, data);
    },
  },
};

async function main() {
const { beginTerminalIO, attachTerminalSink, recentOutput } = await import('../src/renderer/lib/terminal-io');
const { readAgentMode, setAgentMode, supportsAgentMode } = await import('../src/renderer/lib/agent-mode');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

function open(id: string): void {
  beginTerminalIO(id);
  void attachTerminalSink;
}

const MANUAL = '\x1b[2m⏸ \x1b[0mmanual mode on · ? for shortcuts\r\n';
const AUTO = '\x1b[38;5;10m⏵⏵ \x1b[0mauto mode on (shift+tab to cycle) · ← 1 agent\r\n';
const PLAN = '\x1b[34m⏸ \x1b[0mplan mode on (shift+tab to cycle)\r\n';

{
  open('s-read');
  emit('s-read', 'Welcome to Claude Code\r\n');
  check('a CLI with no mode of its own says so',
    readAgentMode('s-read', 'aider') === 'unsupported', readAgentMode('s-read', 'aider'));
  check('...and one with a mode, before it has said anything, is unknown',
    readAgentMode('s-read', 'claude') === 'unknown', readAgentMode('s-read', 'claude'));

  emit('s-read', MANUAL);
  check('manual in the footer reads as off', readAgentMode('s-read', 'claude') === 'off');

  emit('s-read', AUTO);
  check('the LAST footer wins, not the first', readAgentMode('s-read', 'claude') === 'on',
    readAgentMode('s-read', 'claude'));

  emit('s-read', MANUAL);
  check('...and back again', readAgentMode('s-read', 'claude') === 'off');

  check('the escape codes are stripped out of what is read',
    !recentOutput('s-read').includes('\x1b'), recentOutput('s-read').slice(0, 40));
}

{
  open('s-cycle');
  emit('s-cycle', MANUAL);
  const order = [PLAN, AUTO, MANUAL];
  let step = 0;
  onWrite = (id, data) => {
    if (id !== 's-cycle' || data !== '\x1b[Z') return;
    emit(id, order[step % order.length]);
    step += 1;
  };
  written.length = 0;

  const got = await setAgentMode('s-cycle', 'claude', 'on');
  onWrite = null;
  check('it walks past plan mode and lands on auto', got === 'on', got);
  check('...in two presses, not by luck', written.length === 2, written.map((w) => w.data));
  check('...and the key it sent is shift+tab',
    written.every((w) => w.data === '\x1b[Z'), written.map((w) => w.data));
}

{
  open('s-noop');
  emit('s-noop', AUTO);
  written.length = 0;
  const got = await setAgentMode('s-noop', 'claude', 'on');
  check('a CLI already in auto mode is left alone', got === 'on' && written.length === 0, {
    got, presses: written.length,
  });
}

{
  open('s-mute');
  emit('s-mute', 'some output with no mode line in it at all\r\n');
  written.length = 0;
  const got = await setAgentMode('s-mute', 'claude', 'on');
  check('an unreadable CLI is reported as unknown, not as success', got === 'unknown', got);
  check('...after ONE press, not a barrage of blind ones', written.length === 1, written.length);
}

{
  open('s-other');
  emit('s-other', 'aider> ');
  written.length = 0;
  const got = await setAgentMode('s-other', 'aider', 'on');
  check('a CLI with no known mode gets no keys at all', got === 'unsupported' && written.length === 0, {
    got, presses: written.length,
  });
  check('supportsAgentMode agrees', !supportsAgentMode('aider') && supportsAgentMode('claude'));
}

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
