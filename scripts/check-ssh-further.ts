// An agent a step further than its terminal's ssh went. When the person went on with an `ssh` typed on the other
// computer, a file from the chat is sent to that second computer through the first, and that ssh's own password
// question is the one far-side question whose answer is kept (in memory, natively). When they went on any other
// way (su, a container, an ssh that could not be read), sending says so plainly: before, the file went to the
// first computer and the agent was handed a path that names nothing where it runs. The native half is tested in
// src-tauri/src/term.rs (`visit_inner_with`, `inner_reach`) and src-tauri/src/sshremote.rs (`keys_known_there`).
import type { TerminalRemote, TerminalRuntimeSnapshot } from '../src/shared/types';

async function main() {
  const asked: Array<{ id: string; process: string; line: string }> = [];
  const uploads: unknown[][] = [];
  const wentOn: unknown[][] = [];
  let runtime: TerminalRuntimeSnapshot[] = [];
  const api: Record<string, unknown> = {
    terminalSshAsked: async (id: string, process: string, line: string) => { asked.push({ id, process, line }); return true; },
    terminalRuntimeStates: async () => runtime,
    terminalSshInner: async (...args: unknown[]) => { wentOn.push(args); return true; },
    terminalSshUpload: async (...args: unknown[]) => { uploads.push(args); return { paths: ['/home/there/sent.txt'] }; },
  };
  (globalThis as { window?: unknown }).window = {
    spalestudio: new Proxy(api, { get: (target, key) => (key in target ? target[key as string] : typeof key === 'string' && key.startsWith('on') ? () => () => { } : async () => null) }),
    setTimeout, clearTimeout,
    addEventListener() { }, removeEventListener() { },
    matchMedia: () => ({ matches: false, addEventListener() { }, removeEventListener() { } }),
  };
  const Module = await import('node:module');
  const loader = Module.default as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = loader._load;
  const inert: unknown = new Proxy(function () { }, { get: (_target, key) => (key === 'then' ? undefined : key === '__esModule' ? true : inert), apply: () => inert });
  loader._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === 'flexlayout-react' ? inert : realLoad.call(this, request, ...rest); };

  const { observeTerminalRemotes, terminalRemote } = await import('../src/renderer/stores/terminal-remote-store');
  const { trackTerminalCwd, asksForInner } = await import('../src/renderer/components/terminal/menu/cwd-tracker');
  const { sendToRemote } = await import('../src/renderer/lib/ssh-upload');
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  check('ssh\'s own question for that computer', asksForInner("root@inner-pc's password:", 'inner-pc'));
  check('whatever the case of its name', asksForInner("root@INNER-PC's password: ", 'inner-pc'));
  check('asked by the server in its own words', asksForInner('(root@inner-pc) Password:', 'inner-pc'));
  check('an address in brackets', asksForInner("me@[fe80::7]'s password:", 'fe80::7'));
  check('another computer\'s is not', !asksForInner("root@other-pc's password:", 'inner-pc'));
  check('a bare question is not', !asksForInner('Password:', 'inner-pc') && !asksForInner("inner-pc's password:", 'inner-pc'));
  check('with no ssh typed there, none is', !asksForInner("root@inner-pc's password:", undefined));

  useTerminalStore.setState({ sessions: [{ id: 't1', name: 'Terminal', cwd: 'C:\\work', type: 'terminal', isActive: true, createdAt: 1 }] } as never);
  const lines: string[] = [''];
  const parsed: Array<() => void> = [];
  const typed: Array<(data: string) => void> = [];
  const none = { dispose() { } };
  const term = {
    buffer: { active: {
      type: 'normal', baseY: 0,
      get cursorY() { return lines.length - 1; },
      get cursorX() { return lines[lines.length - 1].length; },
      getLine: (y: number) => (lines[y] === undefined ? undefined : {
        translateToString: (trim?: boolean, start = 0, end?: number) => { const text = lines[y].slice(start, end); return trim ? text.replace(/\s+$/, '') : text; },
        isWrapped: false,
      }),
    } },
    onWriteParsed: (cb: () => void) => { parsed.push(cb); return { dispose: () => { parsed.splice(parsed.indexOf(cb), 1); } }; },
    onTitleChange: () => none,
    onData: (cb: (data: string) => void) => { typed.push(cb); return { dispose: () => { typed.splice(typed.indexOf(cb), 1); } }; },
    parser: { registerOscHandler: () => none, registerCsiHandler: () => none },
  };
  const show = (line: string) => { lines.push(line); for (const cb of parsed) cb(); };
  const key = (data: string) => { for (const cb of typed) cb(data); };
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const read = () => wait(700);
  runtime = [{ id: 't1', state: 'shell', remote: { kind: 'ssh', processId: '100:1', host: 'lab-pc', user: 'me' } as TerminalRemote } as TerminalRuntimeSnapshot];
  observeTerminalRemotes(runtime, ['t1']);
  trackTerminalCwd('t1', term as never);
  const entry = () => terminalRemote('t1');
  const sent = async () => { uploads.length = 0; try { await sendToRemote('t1', ['C:\\work\\notes.txt']); return uploads[0] ?? null; } catch (error) { return `refused: ${(error as Error).message}`; } };

  // Signed in on the first computer.
  show('me@lab-pc:~$ ');
  await read();
  check('where the ssh went is read from its first prompt', same(entry()?.first, { host: 'lab-pc', user: 'me' }) && !entry()?.elsewhere, entry());
  check('a file goes to the computer the ssh went to', same(await sent(), ['t1', '', '', ['C:\\work\\notes.txt']]), uploads);
  show("root@inner-pc's password: ");
  await wait(30);
  check('a question from the far side, with no ssh typed there, is not told', asked.length === 0, asked);

  // An ssh typed there, and its own question.
  show('me@lab-pc:~$ ssh root@inner-pc -p 2200');
  key('\r');
  check('an ssh typed at that prompt says where the person goes on to', same(entry()?.inner, { host: 'inner-pc', user: 'root', port: 2200 }), entry());
  check('the native side hears of it at that Enter, before any question', same(wentOn, [['t1', '100:1', 'inner-pc']]), wentOn);
  show("someone@other-pc's password: ");
  show('Password: ');
  await wait(30);
  check('a question for another computer, or a bare one, is still not told', asked.length === 0, asked);
  show("root@inner-pc's password: ");
  await wait(30);
  for (const cb of parsed) cb();
  await wait(30);
  check('that ssh\'s question for its own computer is told to the native side, once', same(asked, [{ id: 't1', process: '100:1', line: "root@inner-pc's password:" }]), asked);
  show('root@inner-pc:~# ');
  await read();
  check('its prompt shows the person is elsewhere', entry()?.elsewhere === true && entry()?.inner?.host === 'inner-pc', entry());
  check('a file for the agent there goes to that computer, through the first', same(await sent(), ['t1', '', '', ['C:\\work\\notes.txt'], { host: 'inner-pc', user: 'root', port: 2200 }]), uploads);

  // Back on the first computer.
  show('me@lab-pc:~$ ');
  await read();
  check('back at the first prompt that ssh is over', entry()?.elsewhere === false && entry()?.inner === undefined, entry());
  check('and the native side hears that too', same(wentOn, [['t1', '100:1', 'inner-pc'], ['t1', '100:1', '']]), wentOn);
  check('and a file goes to the first computer again', same(await sent(), ['t1', '', '', ['C:\\work\\notes.txt']]), uploads);

  // On from there another way: nothing the app can follow.
  show('me@lab-pc:~$ su - root');
  key('\r');
  show('root@lab-pc:~# ');
  await read();
  check('su leaves no computer to go through', entry()?.elsewhere === true && entry()?.inner === undefined, entry());
  const refused = await sent();
  check('a file is not sent to the wrong place: it says why', typeof refused === 'string' && refused.includes('a step further than this terminal’s ssh went') && uploads.length === 0, refused);
  show('me@lab-pc:~$ ');
  await read();
  show('me@lab-pc:~$ ssh -J gate-pc root@inner-pc');
  key('\r');
  check('an ssh typed with more than a port is not guessed at', entry()?.inner === undefined, entry());
  show('root@inner-pc:~# ');
  await read();
  const unread = await sent();
  check('and a file is refused there too, rather than sent to the first computer', typeof unread === 'string' && unread.startsWith('refused:') && uploads.length === 0, unread);

  if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
  console.log('\nall passed');
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
