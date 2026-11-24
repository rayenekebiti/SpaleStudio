import { acquireTerminalScreen, installAgentFocusRecorder, guessAgentFile, guessAgentLocation, recentAgentTarget, pathsInLine, recentTerminalLines, recordTerminalLines, recordTerminalScreen, forgetTerminalLines, watchAgentFocus, watchAgentLocation, resolveFocusAgent, type AgentFocusTarget, type FocusAgent } from '../src/renderer/lib/swarm/agent-focus';

async function main() {
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}
const ROOT = 'D:\\examples\\demo';
const screen = ['* editor(D:\\examples\\demo\\test7.txt)', '  1 - propulsion console found a slow leak', '  1 + propulsion console found a leak in', 'Thinking... next I will Read another.txt'];
recordTerminalScreen('screen', screen, 1000);
check('interpreted screen keeps the edited file rather than later prose', recentAgentTarget('screen', ROOT)?.path === ROOT + '\\test7.txt');
check('interpreted screen retains the added diff phrase', recentAgentTarget('screen', ROOT)?.excerpt === 'propulsion console found a leak in');
recordTerminalScreen('screen', [...screen, 'Thinking...'], 2000);
check('spinner redraw does not revive an old writer', recentAgentTarget('screen', ROOT)?.at === 1000);
recordTerminalScreen('screen', [screen[0], '1 + propulsion console now works'], 3000);
check('another edit in the same physical row updates the writer', recentAgentTarget('screen', ROOT)?.at === 3000);
check('Cline ellipsis before an absolute path is presentation only', guessAgentLocation(['* read_files(.../D:\\examples\\demo\\test7.txt, start_line=1)'], ROOT)?.path === ROOT + '\\test7.txt');
forgetTerminalLines('screen');

check('a Claude tool line names its file', pathsInLine('⏺ Read(src/app/main.ts)')[0] === 'src/app/main.ts');
check('an Edit with a Windows path', pathsInLine('⏺ Edit(D:\\examples\\demo\\lib\\x.rs)')[0] === 'D:\\examples\\demo\\lib\\x.rs');
check('a shell cat names its file', pathsInLine('$ cat README.md | head')[0] === 'README.md');
check('a bare path in prose counts when nothing else does', pathsInLine('Looking at package.json and the lockfile next')[0] === 'package.json');
check('a version number is not a file', pathsInLine('Node 25.9.0 is installed').length === 0);
check('a dot-file is a file', pathsInLine('⏺ Read(.mcp.json)')[0] === '.mcp.json');
check('a dot-folder path is a file', pathsInLine('⏺ Read(.spalecontest/swarms/abc/board.md)')[0] === '.spalecontest/swarms/abc/board.md');
check('a url is not a file', pathsInLine('see https://example.com/docs/index.html').length === 0);
check('a word with no code extension is not a file', pathsInLine('Reading the board').length === 0);

const lines = [
  '⏺ Read(scripts/check-swarm.ts)',
  '  ⎿  Read 40 lines',
  '⏺ Bash(npm test)',
  '  ⎿  ok',
  '⏺ Write(hello.txt)',
  '  ⎿  Wrote 1 line to hello.txt',
  'Thinking…',
];
check('the newest file wins, joined under the root', guessAgentFile(lines, ROOT) === 'D:\\examples\\demo\\hello.txt');
check('an absolute path stays absolute', guessAgentFile(['⏺ Read(C:\\Users\\x\\notes.md)'], ROOT) === 'C:\\Users\\x\\notes.md');
check('nothing named is null', guessAgentFile(['Working…', 'esc to interrupt'], ROOT) === null);
check('depth is honoured', guessAgentFile(['⏺ Read(a.ts)', ...Array.from({ length: 100 }, () => 'noise')], ROOT, 80) === null);

recordTerminalLines('s1', '⏺ Read(src/a.ts)\n  ⎿  Read 12 lines\n⏺ Wri');
recordTerminalLines('s1', 'te(hello.txt)\n  ⎿  Wrote 1 line\nThink');
check('chunks are joined into lines', recentTerminalLines('s1').length === 4 && recentTerminalLines('s1')[2] === '⏺ Write(hello.txt)');
let handed: string | null = null;
const off = watchAgentFocus('s1', ROOT, () => () => {}, (d) => d, (p) => { handed = p; });
check('a follow that starts late lands on the last file named', handed === 'D:\\examples\\demo\\hello.txt', handed);
off();
forgetTerminalLines('s1');
check('a forgotten session has no lines', recentTerminalLines('s1').length === 0);

check('the brief handed to the agent is not where it looks',
  guessAgentFile(['Follow every instruction in .spalecontest\\swarms\\abc\\prompt-Builder_1-1.md from top to bottom and start at once.'], 'D:/p') === null);
check('the file it went on to write is', guessAgentFile(['⏺ Read(.spalecontest/swarms/abc/board.md)', '⏺ Write(hello.txt)'], 'D:/p') === 'D:/p/hello.txt');
check('and the memory hub is bookkeeping too', guessAgentFile(['⏺ Write(.spalecontestmemory/Swarm- test.md)'], 'D:/p') === null);
check('an explicitly written extensionless task file is followed', guessAgentFile(['Write(test12)'], 'D:/p') === 'D:/p/test12');
check('an explicitly read extensionless file is followed', guessAgentFile(['Read LICENSE'], 'D:/p') === 'D:/p/LICENSE');
check('a zero-depth lookup has no target', guessAgentFile(['Read(a.ts)'], 'D:/p', 0) === null);
check('a directory is never a tool-file candidate', pathsInLine('Read(D:\\examples\\demo-probes\\)').length === 0);
check('prose after Read does not invent an extensionless file', guessAgentFile(['Read and follow the instructions'], 'D:/p') === null);
check('Cline read_files keeps its actual wrapped Windows path',
  guessAgentFile(['* read_files(D:\\examples\\demo-probes\\         test7.txt, start_line=undefined,             end_line=undefined)'], ROOT) === 'D:\\examples\\demo-probes\\test7.txt');
check('Cline editor joins a filename extension split by the TUI',
  guessAgentFile(['* editor(D:\\examples\\demo-probes\\test7.       txt)'], ROOT) === 'D:\\examples\\demo-probes\\test7.txt');
check('Cline tool paths spanning physical lines remain one file',
  guessAgentFile(['* read_files(D:\\examples\\demo-probes\\', '         test7.txt, start_line=undefined,', '             end_line=undefined)'], ROOT) === 'D:\\examples\\demo-probes\\test7.txt');
recordTerminalLines('cline-wrap', '* editor(D:\\examples\\demo-probes\\test7.\n', 1000);
check('an incomplete Cline tool does not report a directory or partial filename', recentAgentTarget('cline-wrap', ROOT) === null);
recordTerminalLines('cline-wrap', '     txt)', 2000);
check('the continued Cline tool path publishes after its closing parenthesis', recentAgentTarget('cline-wrap', ROOT)?.path === 'D:\\examples\\demo-probes\\test7.txt');
forgetTerminalLines('cline-wrap');

const locations: Array<[string, string[], string, number, number | undefined]> = [
  ['Claude read offset', ['⏺ Read(src/a.ts, offset=90, limit=20)'], 'src/a.ts', 90, undefined],
  ['OpenCode tool source coordinates', ['→ Read src/b.ts:142:7'], 'src/b.ts', 142, 7],
  ['Cline read_file input', ['read_file({"path":"src/b.ts","start_line":210,"column":3})'], 'src/b.ts', 210, 3],
  ['source link line and column', ['src/a.ts#L142C7'], 'src/a.ts', 142, 7],
  ['Codex apply_patch hunk', ['*** Update File: src/a.ts', '@@ -23,2 +27,4 @@'], 'src/a.ts', 27, undefined],
  ['Claude numbered edit', ['⏺ Edit(src/a.ts)', '  320 +  const next = true;'], 'src/a.ts', 320, undefined],
  ['OpenCode numbered output', ['→ Read src/a.ts', '142 │   return next;'], 'src/a.ts', 142, undefined],
];
for (const [name, input, relative, line, column] of locations) {
  const target = guessAgentLocation(input, 'D:/p');
  check(name, target?.path === `D:/p/${relative}` && target.line === line && target.column === column, target);
}
check('token and progress counters do not fabricate source coordinates',
  guessAgentLocation(['Read(src/a.ts)', '1234 tokens · 20s'], ROOT)?.line === undefined);
check('numbered output is not attributed to an unrelated prose path',
  guessAgentLocation(['Looking at README.md', '123 | test output'], ROOT)?.line === undefined);
check('internal-tool output cannot move a source-file cursor',
  guessAgentLocation(['Read(src/a.ts:15)', 'Read(.spalecontest/board.md)', '123 | task list'], ROOT)?.line === 15);

recordTerminalLines('location', 'Read(src/a.ts:90:2)', 1000);
check('a TUI tool location without trailing newline is visible immediately', recentAgentTarget('location', 'D:/p')?.line === 90);
recordTerminalLines('location', '\rRead(src/a.ts:90:2)\r', 2000);
check('an identical TUI redraw retains original observation time', recentAgentTarget('location', 'D:/p')?.at === 1000);
recordTerminalLines('location', 'Read(src/a.ts:140:8)\r', 3000);
check('new source coordinates in the same file advance the location', recentAgentTarget('location', 'D:/p')?.line === 140 && recentAgentTarget('location', 'D:/p')?.at === 3000);
recordTerminalLines('location', 'Read(src/a.ts)\n140 │ same line\n', 4000);
check('a numbered tool-card repaint retains its location timestamp', recentAgentTarget('location', 'D:/p')?.line === 140 && recentAgentTarget('location', 'D:/p')?.at === 3000, recentAgentTarget('location', 'D:/p'));
let deliver: ((data: string) => void) | undefined;
const delivered: AgentFocusTarget[] = [];
const offLocation = watchAgentLocation('location', 'D:/p', (_id, cb) => { deliver = cb; return () => {}; }, x => x, t => delivered.push(t));
deliver?.('Read(src/b.ts:24:4)\n');
deliver?.('Read(src/b.ts:40:3)\n');
deliver?.('Read(src/b.ts:40:3)\n');
check('follow emits file switches and same-file movement once', delivered.length === 3 && delivered[1].path === 'D:/p/src/b.ts' && delivered[2].line === 40, delivered);
offLocation();
forgetTerminalLines('location');

const feeds = new Set<(id: string, data: string) => void>();
installAgentFocusRecorder(listener => { feeds.add(listener); return () => feeds.delete(listener); }, text => text);
const originalNow = Date.now;
let now = 10_000;
const emitRaw = (id: string, data: string) => { now += 100; for (const feed of feeds) feed(id, data); };
try {
  Date.now = () => now;
  emitRaw('remount', 'Edit(before.ts:3)\n');
  const followed: AgentFocusTarget[] = [];
  const stopFollowing = watchAgentLocation('remount', ROOT, (id, listener) => {
    const feed = (sid: string, data: string) => { if (sid === id) listener(data); };
    feeds.add(feed);
    return () => feeds.delete(feed);
  }, text => text, target => followed.push(target));
  const releaseScreen = acquireTerminalScreen('remount');
  recordTerminalScreen('remount', ['Edit(screen.ts)', '12 + screen change']);
  const screenAt = recentAgentTarget('remount', ROOT)?.at;
  emitRaw('remount', 'Edit(stale-paint.ts:88)\n');
  check('an owned screen suppresses raw TUI fragments', recentAgentTarget('remount', ROOT)?.path === ROOT + '\\screen.ts');
  releaseScreen();
  check('releasing a panel preserves its last target and timestamp', recentAgentTarget('remount', ROOT)?.at === screenAt);
  emitRaw('remount', '90 + background change\n');
  check('the raw recorder advances after the screen source releases',
    recentAgentTarget('remount', ROOT)?.path === ROOT + '\\screen.ts' && recentAgentTarget('remount', ROOT)?.line === 90
      && recentAgentTarget('remount', ROOT)!.at > screenAt!);
  check('an active follow continues a raw diff under the latest screen file',
    followed.at(-1)?.path === ROOT + '\\screen.ts' && followed.at(-1)?.line === 90, followed.at(-1));
  check('unmounted output remains in the ring for a late follow', recentTerminalLines('remount').includes('90 + background change'));
  const remounted = acquireTerminalScreen('remount');
  emitRaw('remount', 'Edit(raw-while-mounted.ts:100)\n');
  check('a remounted panel suppresses raw output again', recentAgentTarget('remount', ROOT)?.line === 90);
  recordTerminalScreen('remount', ['Edit(remounted.ts:120)']);
  check('the remounted screen advances the same active follow', followed.at(-1)?.path === ROOT + '\\remounted.ts' && followed.at(-1)?.line === 120);
  remounted();
  emitRaw('remount', '140 + after the second release\n');
  check('a second release returns recording and following to raw input', recentAgentTarget('remount', ROOT)?.line === 140 && followed.at(-1)?.line === 140);
  stopFollowing();
  forgetTerminalLines('remount');

  const firstPanel = acquireTerminalScreen('move');
  const secondPanel = acquireTerminalScreen('move');
  recordTerminalScreen('move', ['Edit(shared.ts:10)']);
  firstPanel();
  firstPanel();
  emitRaw('move', 'Edit(ignored.ts:20)\n');
  check('an old panel cleanup cannot release an overlapping replacement', recentAgentTarget('move', ROOT)?.line === 10);
  secondPanel();
  emitRaw('move', 'Edit(background.ts:30)\n');
  check('raw recording resumes after the final screen owner releases', recentAgentTarget('move', ROOT)?.line === 30);
  const oldOwner = acquireTerminalScreen('move');
  forgetTerminalLines('move');
  const newOwner = acquireTerminalScreen('move');
  recordTerminalScreen('move', ['Edit(new-session.ts:40)']);
  oldOwner();
  emitRaw('move', 'Edit(ignored.ts:50)\n');
  check('cleanup from a forgotten screen cannot release a newer owner', recentAgentTarget('move', ROOT)?.line === 40);
  newOwner();
  forgetTerminalLines('move');
} finally {
  Date.now = originalNow;
}

const { useTerminalStore: terminals } = await import('../src/renderer/stores/terminal-store');
const savedTerminals = terminals.getState();
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
try {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { spalestudio: { terminalClose: () => {} } } });
  const session = { id: 'store-close', name: 'Recorder check', type: 'terminal' as const, cwd: '', shell: 'cmd.exe', createdAt: 1, isActive: false };
  terminals.setState({ sessions: [session], layout: null, activeId: null });
  const release = acquireTerminalScreen(session.id);
  recordTerminalScreen(session.id, ['Edit(closing.ts:7)']);
  terminals.getState().removeSession(session.id);
  check('the terminal close action forgets its recorded lines and target', recentTerminalLines(session.id).length === 0 && recentAgentTarget(session.id, ROOT) === null);
  release();
  terminals.setState({ sessions: [{ ...session, id: 'store-reset' }] });
  recordTerminalLines('store-reset', 'Edit(reset.ts:8)\n');
  terminals.setState(state => ({ sessions: state.sessions.map(s => ({ ...s, background: true })) }));
  check('parking a session preserves its recorded target', recentAgentTarget('store-reset', ROOT)?.line === 8);
  terminals.setState({ sessions: [] });
  check('a bulk session reset also forgets its recorded target', recentAgentTarget('store-reset', ROOT) === null && recentTerminalLines('store-reset').length === 0);
} finally {
  terminals.setState(savedTerminals, true);
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
  else Reflect.deleteProperty(globalThis, 'window');
}

const { presenceWatchDirs } = await import('../src/renderer/lib/presence/watch-dirs');
const directoryTree: Record<string, string[]> = {
  'D:/p': ['src', 'node_modules', 'target', '.spalecontest'],
  'D:/p/src': ['renderer'], 'D:/p/src/renderer': ['components'],
  'D:/p/src/renderer/components': ['editor'],
};
const scanned: string[] = [];
const watched = await presenceWatchDirs('D:/p', async path => {
  scanned.push(path);
  return (directoryTree[path] ?? []).map(name => ({ path: path + '/' + name, name, isDirectory: true }));
});
check('closed deep source folders remain watched', watched.includes('D:/p/src/renderer/components/editor'), watched);
check('presence does not traverse dependency, build, or bookkeeping trees', scanned.every(path => !/node_modules|target|\.spalecontest/.test(path)), scanned);
const bounded = await presenceWatchDirs('D:/p', async path => Array.from({ length: 20 }, (_, i) => ({ path: path + '/' + i, name: String(i), isDirectory: true })), 25);
check('source-directory discovery has a hard budget', bounded.length === 25, bounded.length);

const roster: FocusAgent[] = [
  { sessionId: 'idle', root: 'D:/p', label: 'Eve', accent: '', active: true },
  { sessionId: 'busy', root: 'D:/p', label: 'Sage', accent: '', active: true },
];
const seen = (at: number, writing = false): AgentFocusTarget => ({ path: 'D:/p/a.ts', at, source: 'tool', writing });
check('global focus names nobody before any agent names a file', resolveFocusAgent(roster, new Map(), null, 'writer', false) === null);
check('global focus follows the agent announcing a write before its save is elected',
  resolveFocusAgent(roster, new Map([['busy', seen(5_000, true)]]), null, 'writer', false) === 'busy');
check('an idle tile with an old line is not chosen after the writer hands off',
  resolveFocusAgent(roster, new Map([['idle', seen(1_000)]]), null, 'writer', false, 2_000) === null);
check('a newer reader is still chosen after the hand-off',
  resolveFocusAgent(roster, new Map([['idle', seen(1_000)], ['busy', seen(3_000)]]), null, 'writer', false, 2_000) === 'busy');
check('a stopped agent is not chosen for its location',
  resolveFocusAgent([{ ...roster[1], active: false }], new Map([['busy', seen(3_000)]]), null, 'writer', false) === null);
check('the presence writer wins over any reader', resolveFocusAgent(roster, new Map([['busy', seen(3_000)]]), 'idle', 'writer', false) === 'idle');

if (failures) { console.log(`\n${failures} agent-focus check(s) failed.`); process.exit(1); }
console.log('\nAll agent-focus checks passed.');
}
void main().catch(error => { console.error(error); process.exit(1); });
